import { LOCAL_TOOLS_TOOL_DEFINITIONS } from "../../../packages/local-tools-client/src/index.mjs";
import { ADC_TOOL_MAP, translateAdcTool, projectAdcToolResult } from "./adc-tool-compatibility.mjs";
import { resourceError } from "./execution-resource-store.mjs";
import { adcConsumerContext } from "./adc-consumption-service.mjs";
const descriptions = {
  read: "Read a UTF-8 text file in the selected ADC workspace.",
  glob: "Find files matching a glob pattern in the selected ADC workspace.",
  grep: "Search file contents using a regular expression in the selected ADC workspace.",
  tree: "List directory entries to a bounded depth in the selected ADC workspace.",
  write: "Write a UTF-8 file in the selected ADC workspace.",
  edit: "Replace exact text in a file in the selected ADC workspace.",
  Bash: "Execute a command in the selected ADC workspace. cwd defaults to the workspace root. A timeout may leave the outcome unknown; inspect effects before retrying."
};
export class AdcToolProvider {
  constructor({ router, connection, invocations, consumption, persistResult, readResult }) {
    Object.assign(this, { router, connection, invocations, consumption, persistResult, readResult });
  }
  async listTools(request) {
    const discovery = await this.connection.discover(request);
    const available = new Set(discovery.tools.map((tool) => tool.name));
    return LOCAL_TOOLS_TOOL_DEFINITIONS.filter((tool) => request.policy?.allowedTools?.includes(tool.name)
      && available.has(ADC_TOOL_MAP[tool.name])).map((tool) => {
      const { session_id, type, multiline, ...properties } = tool.inputSchema.properties;
      return {
      ...tool, hostKinds: ["adc"],
      description: `${descriptions[tool.name]} The execution location is fixed for this Run. Paths may be relative to the workspace root. No interactive terminal is required.`,
      execution: { ...tool.execution, idempotency: "reconcile", cancellation: "cooperative" },
      inputSchema: { ...tool.inputSchema, properties: {
        ...properties,
        ...(tool.name === "Bash" ? {
          cwd: { type: "string", description: "Directory inside the selected workspace; defaults to its root." },
          env: { type: "object", additionalProperties: { type: "string" } }
        } : {}),
        ...(tool.name === "grep" ? { glob: { type: "string" } } : {})
      } }
    }; });
  }
  async step(invocation, signal) {
    await this.router.resolveTarget(invocation);
    const binding = await this.router.store.get(invocation.principal, invocation.target.resourceBindingId);
    const translated = translateAdcTool(invocation, binding);
    const normalized = this.connection.normalizeArgs(translated.tool, translated.args);
    translated.args = normalized.args;
    const discovery = await this.connection.discover({ ...invocation, signal });
    const node = discovery.devices.find((node) => node.nodeId === binding.providerNodeId);
    // New options are sent only to Nodes that advertise the matching implementation.
    const capability = (node?.capability?.tools || node?.tools || []).find((tool) => tool.name === translated.tool);
    const needsV2 = translated.tool.startsWith("file.") && translated.tool !== "file.transfer";
    if (needsV2 && !capability?.version?.match(/^0\.[2-9]\.|^[1-9]\d*\./))
      throw resourceError("adc_node_file_capability_upgrade_required", 422);
    if (!discovery.tools.some((tool) => tool.name === translated.tool)) throw resourceError("adc_tool_grant_changed");
    let record = await this.invocations.prepare(invocation, translated), result;
    const call = { ...invocation, signal };
    if (this.consumption) {
      record = await this.invocations.update(record, {
        consumptionContext: adcConsumerContext(invocation, binding)
      });
      const replay = await this.readResult?.(invocation);
      if (replay) return { pending: false, record, result: replay };
      if (record.consumedAt) throw resourceError("adc_receipt_body_unavailable", 410);
    }
    try {
      result = await this.connection.withTransport(call, async (transport, abort) => {
        if (record.status !== "prepared") {
          try { return await transport.task({ invocationId: record.adcInvocationId, waitMs: 0 }, abort); }
          catch (error) {
            if (error.code !== "not_found" && error.status !== 404 && error.statusCode !== 404) throw error;
            // A missing acknowledgement does not prove that the Node never
            // executed. Reconciliation must retain the admitted identity.
            throw resourceError("adc_submission_unconfirmed", 409);
          }
        }
        record = await this.invocations.update(record, { status: "submitting" });
        return transport.invoke({ ...translated, nodeId: binding.providerNodeId, invocationId: record.adcInvocationId,
          idempotencyKey: record.idempotencyKey, waitMs: 0 }, abort);
      });
    } catch (error) {
      await this.invocations.update(record, { status: "unconfirmed" });
      signal?.throwIfCancelled?.();
      return { pending: true, record, reason: "adc_submission_unconfirmed" };
    }
    if (result.invocationId !== record.adcInvocationId) throw resourceError("adc_invocation_identity_mismatch");
    record = await this.invocations.update(record, { status: result.status,
      ...(result.jobId ? { jobId: result.jobId } : {}), ...(result.receipt ? { receiptId: result.receipt.receiptId } : {}) });
    await this.connection.rememberTask(call, result);
    if (["queued", "running", "approval_required", "unknown_outcome"].includes(result.status))
      return { pending: true, record, reason: `adc_${result.status}` };
    await this.router.resolveTarget(invocation);
    const receipt = result.receipt;
    if (result.status === "succeeded" && !receipt) throw resourceError("adc_receipt_unavailable", 410);
    if (result.status === "succeeded" && result.output === undefined) throw resourceError("adc_receipt_body_unavailable", 410);
    if (receipt && (receipt.invocationId !== record.adcInvocationId || receipt.nodeId !== binding.providerNodeId
      || receipt.tool !== translated.tool || receipt.terminalStatus !== result.status
      || receipt.argsHash !== normalized.argsHash
      || (receipt.idempotencyKeyHash && receipt.idempotencyKeyHash !== record.idempotencyKeyHash)))
      throw resourceError("adc_receipt_mismatch");
    const projected = projectAdcToolResult(invocation, result);
    if (projected.ok && ["file.read", "file.write", "file.edit"].includes(translated.tool) && translated.args.path) {
      // The receipt has verified the actual device and the exact authorized
      // root-relative argument. This metadata is independent of tool text.
      projected.fileReference = {
        provider: "adc", resourceBindingId: binding.id, providerNodeId: receipt.nodeId,
        rootId: translated.args.rootId, rootPath: binding.rootPath, relativePath: translated.args.path
      };
    }
    return { pending: false, record, result: projected };
  }
  async invoke(invocation, signal) {
    // Trusted direct consumers (e.g. plugin file service) share the durable
    // identity. Model calls continue through the V1 pause/resume controller.
    const deadline = Date.now() + 35000;
    try {
      while (true) {
        signal?.throwIfCancelled?.();
        const state = await this.step(invocation, signal);
        if (!state.pending) {
          if (this.persistResult) return await this.persistResult(invocation, state.result);
          return state.result;
        }
        if (Date.now() >= deadline) throw resourceError("adc_direct_call_waiting", 409);
        await this.connection.withTransport({ ...invocation, signal }, (transport, abort) =>
          transport.task({ invocationId: state.record.adcInvocationId, waitMs: 1000 }, abort));
      }
    } catch (error) {
      if (signal?.cancelled) await this.cancel(invocation);
      throw error;
    }
  }
  async cancel(invocation) {
    const originSpaceId = invocation.principal?.contentScope?.originSpaceId || invocation.principal.spaceId;
    for (let record of await this.invocations.pending(originSpaceId, invocation.runId)) {
      try {
        await this.connection.withTransport(invocation, async (transport, signal) => {
          const current = await transport.task({ invocationId: record.adcInvocationId, waitMs: 0 }, signal);
          if (!current.jobId) return;
          const cancelled = await transport.task({ jobId: current.jobId, cancel: true }, signal);
          record = await this.invocations.update(record, { status: cancelled.status, jobId: current.jobId });
        });
      } catch {
        await this.invocations.update(record, { status: "cancellation_unconfirmed" });
      }
    }
  }
}
