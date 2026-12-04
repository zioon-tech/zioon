import { posix } from "node:path";
import { randomUUID } from "node:crypto";
import { adcHash } from "./adc-invocation-store.mjs";
import { resourceError, resourceIdentity } from "./execution-resource-store.mjs";
import { adcTiming, adcTimingRecord } from "./adc-runtime-timings.mjs";
import { CancellationController } from "../../../packages/runtime/dist/index.js";
import { adcConsumerContext } from "./adc-consumption-service.mjs";

export const adcBindingId = nodeId => /^adc:erb_[a-f0-9]{32}$/.test(nodeId || "") ? nodeId.slice(4) : null;
const supportsArtifactJson = tool =>
  tool?.inputSchema?.properties?.request?.properties?.artifactJson?.type === "string";
const timingNumber = value => Number.isFinite(value) && value >= 0 ? value : undefined;
// Persist protocol diagnostics, never request bodies or credentials.
export function adcSubmissionFailure(error) {
  const source = error?.error || error;
  const statusCode = error?.statusCode ?? error?.status;
  const confirmed = error?.name === "AdcClientError"
    && [400, 401, 403, 404, 405, 413, 415, 422].includes(statusCode);
  const code = typeof source?.code === "string" && /^[a-z][a-z0-9_.-]{0,79}$/.test(source.code)
    ? source.code : undefined;
  const issues = Array.isArray(source?.details?.issues) ? source.details.issues.slice(0, 16).map(issue => ({
    code: typeof issue.code === "string" ? issue.code.slice(0, 80) : undefined,
    path: Array.isArray(issue.path) ? issue.path.slice(0, 20).map(part =>
      typeof part === "number" ? part : String(part).slice(0, 80)) : undefined
  })) : undefined;
  const quota = confirmed && code === "invalid_request" && source.message === "Temporary storage quota exceeded";
  const payload = confirmed && code === "invalid_request"
    && source.message === "Invocation payload exceeds storage limit; use file.transfer for large files";
  return { confirmed, code: quota ? "adc_provider_storage_quota_exceeded" : payload
    ? "adc_provider_payload_too_large" : confirmed
      ? "adc_provider_submission_rejected" : "adc_provider_submission_unconfirmed",
    ...(Number.isInteger(statusCode) ? { statusCode } : {}), ...(code ? { providerCode: code } : {}),
    ...(issues ? { issues } : {}) };
}
const submissionError = failure => Object.assign(resourceError(failure.code, failure.confirmed
  ? failure.statusCode : 409), { details: failure });
/** Only registered Zioon Provider capabilities; no URL or device-service proxy. */
export class AdcExtensionHostAdapter {
  constructor({ router, connection, invocations, consumption, providerId = "zioon" }) {
    Object.assign(this, { router, connection, invocations, consumption, providerId });
    this.routes = new Map();
    this.streamTargets = new WeakMap();
    this.streamStarts = new Map();
  }
  async context(nodeId, context, { reuseRoute = false } = {}) {
    const id = adcBindingId(nodeId);
    if (!id) throw resourceError("adc_registered_resource_required");
    if (context.target && context.target.resourceBindingId !== id)
      throw resourceError("extension_run_resource_mismatch");
    const request = {
      ...context, target: context.target || { resourceBindingId: id }
    };
    const options = { admission: !context.target };
    const local = await this.router.resolveBinding(request, options);
    const routeKey = adcHash([resourceIdentity(context.principal), local.target]);
    const previous = reuseRoute && this.routes.get(routeKey);
    // Only routing metadata is cached, never authority. Every dispatch still
    // checks local authority, ADC checks execution authority, and every result
    // is fenced by live discovery below. Older Providers remain compatible.
    const resolved = previous && Date.now() - previous.verifiedAt < 300000
      ? { ...local, discovery: previous.discovery }
      : await this.router.resolveContext({ ...request, target: local.target });
    return { call: { ...context, target: resolved.target },
      binding: resolved.binding, discovery: resolved.discovery, routeKey };
  }
  async authorizeModelHost(nodeId, principal, { reconnect = false, target } = {}) {
    const id = adcBindingId(nodeId);
    if (!id) return false;
    // The model guard checks local account/binding authority. Every actual
    // Provider dispatch independently verifies the live ADC grant and tools.
    if (target && target.resourceBindingId !== id) throw resourceError("extension_run_resource_mismatch");
    return (await this.router.resolveBinding({ principal, target: target || { resourceBindingId: id } },
      { admission: !target, reconnect })).target;
  }
  async has(nodeId, principal) {
    if (!adcBindingId(nodeId)) return false;
    return (await this.readiness(nodeId, principal)).status === "available";
  }
  /** Read-only diagnosis. Installing a Provider remains a local device-owner action. */
  async readiness(nodeId, principal) {
    const binding = await this.router.store.get(principal, adcBindingId(nodeId));
    if (!binding || binding.state !== "active") return { status: "unavailable", reason: "resource_unavailable" };
    const state = await this.connection.read({ principal });
    if ((state.generation ?? 1) !== binding.connectionGeneration)
      return { status: "connection_required", reason: "adc_connection_generation_changed" };
    return this.connection.withTransport({ principal }, async (transport, signal) => {
      const discovery = await transport.discover(signal);
      const accountId = discovery.accountId ?? (await transport.status(signal)).accountId;
      if (accountId !== binding.adcAccountId) return { status: "connection_required", reason: "adc_account_changed" };
      const node = discovery.devices.find(device => device.nodeId === binding.providerNodeId);
      if (!node || node.status === "offline" || node.online === false) return { status: "offline" };
      const root = node.roots?.find(root => root.rootId === binding.rootId);
      if (!root || root.path !== binding.rootPath || node.platform !== binding.platform)
        return { status: "authorization_required", reason: "adc_resource_grant_changed" };
      const all = node.capability?.tools || node.tools || [];
      const tools = all.filter(tool => tool.provider?.providerId === this.providerId);
      const required = ["resource_epoch", "extension_ensure", "extension_refresh", "extension_invoke",
        "extension_poll", "extension_cancel", "extension_dispose"];
      if (required.some(name => tools.filter(tool => tool.provider?.sourceToolName === name).length !== 1))
        return { status: "component_required", providerId: this.providerId };
      if (tools.some(tool => tool.provider.sourceToolName.startsWith("extension_") && !supportsArtifactJson(tool)))
        return { status: "component_required", reason: "adc_component_upgrade_required", providerId: this.providerId };
      const allowed = new Set((discovery.tools || []).map(tool => tool.name));
      if (["task.status", "task.result"].some(name => !allowed.has(name))
        || required.some(name => !tools.some(tool => tool.provider?.sourceToolName === name && allowed.has(tool.name))))
        return { status: "authorization_required", reason: "adc_provider_tools_denied" };
      // A login or grant change while checking must not publish stale readiness.
      if (((await this.connection.read({ principal })).generation ?? 1) !== binding.connectionGeneration)
        return { status: "connection_required", reason: "adc_connection_generation_changed" };
      return { status: "available", providerId: this.providerId };
    });
  }
  toolFor(discovery, binding, operation) {
    const allowed = new Set(discovery.tools.map(tool => tool.name));
    const node = discovery.devices.find(node => node.nodeId === binding.providerNodeId);
    if (node?.roots?.find(root => root.rootId === binding.rootId)?.writable === false)
      throw resourceError("adc_resource_grant_changed");
    const tools = (node?.capability?.tools || node?.tools || []).filter(tool =>
      allowed.has(tool.name) && tool.provider?.providerId === this.providerId
      && tool.provider?.sourceToolName === operation);
    if (tools.length !== 1) {
      const error = resourceError("adc_provider_capability_unavailable", 422);
      error.message = "此设备尚未提供已授权的 Zioon 扩展能力。请在扩展市场检查运行位置并准备设备扩展。";
      throw error;
    }
    if (!(node?.capability?.tools || node?.tools || []).some(tool => tool.name === tools[0].name))
      throw resourceError("adc_provider_node_unavailable", 422);
    return tools[0];
  }
  async operation(nodeId, context, operation, rootPath, request, { signal = context.signal, nonce, onOutput } = {}) {
    const streamKey = adcHash([nodeId, rootPath, request.invocationId]);
    const targets = this.streamTargets.get(context);
    const pinned = ["extension_poll", "extension_stream", "extension_cancel"].includes(operation) && targets?.get(streamKey);
    const { call, binding, discovery, routeKey } = await adcTiming("provider.context", context,
      () => this.context(nodeId, { ...context, signal, ...(pinned ? { target: pinned } : {}) },
        { reuseRoute: operation.startsWith("extension_") }), { operation });
    // Any failed/uncertain operation must force rediscovery on the next call.
    this.routes.delete(routeKey);
    const path = posix.relative(binding.rootPath, rootPath);
    if (path === ".." || path.startsWith("../") || posix.isAbsolute(path))
      throw resourceError("extension_path_denied");
    const tool = this.toolFor(discovery, binding, operation);
    // Hash the wire JSON, including omission of optional undefined fields.
    // ADC canonicalizes object keys for argument hashing. Existing immutable
    // extension packages hash their serialized bytes, so carry those exact
    // bytes in the application protocol rather than rehashing stored releases.
    let wireRequest = request;
    if (operation.startsWith("extension_") && request.artifact) {
      if (!supportsArtifactJson(tool)) {
        const error = resourceError("adc_component_upgrade_required", 422);
        error.message = "请在此设备更新 Zioon 设备扩展，然后重新连接扩展能力。";
        throw error;
      }
      const { artifact, ...rest } = request;
      wireRequest = { ...rest, artifactJson: JSON.stringify(artifact) };
    }
    const args = JSON.parse(JSON.stringify({ rootId: binding.rootId, path, request: wireRequest }));
    const translated = { tool: tool.name, args };
    const id = `adc-provider:${adcHash([context.runId, context.invocationId, call.target, operation, args, nonce])}`;
    const invocation = { ...call, invocationId: id, toolCall: { id, name: operation, arguments: args } };
    let record = await adcTiming("provider.prepare", context,
      () => this.invocations.prepare(invocation, translated), { operation });
    if (this.consumption) record = await this.invocations.update(record, {
      consumerInvocationId: context.consumptionParentInvocationId || context.invocationId,
      ...(context.consumerKind ? { consumerKind: context.consumerKind, consumerTurn: context.turn,
        consumerAttemptId: context.attemptId, consumerTranscriptSpaceId: context.consumerTranscriptSpaceId } : {}),
      consumptionContext: adcConsumerContext(call, binding)
    });
    const result = await adcTiming("provider.execute", context,
      () => this.connection.withTransport(call, async (transport, abort) => {
      let value;
      if (record.providerResult) return record.providerResult;
      if (record.consumedAt) throw resourceError("adc_provider_result_consumed", 410);
      if (record.status === "failed" && record.submissionError?.confirmed)
        throw submissionError(record.submissionError);
      if (record.status !== "prepared") {
        try { value = await transport.task({ invocationId: record.adcInvocationId, waitMs: 0 }, abort); }
        catch (error) { if (error.status !== 404 && error.statusCode !== 404 && error.code !== "not_found") throw error; }
        if (!value) throw submissionError(record.submissionError || {
          confirmed: false, code: "adc_provider_submission_unconfirmed"
        });
      }
      if (!value) {
        record = await this.invocations.update(record, { status: "submitting" });
        try {
          value = await transport.invoke({ ...translated, nodeId: binding.providerNodeId,
            invocationId: record.adcInvocationId, idempotencyKey: record.idempotencyKey,
            executionTimeoutMs: onOutput ? 600000 : 30000, waitMs: onOutput ? 0 : 4000 }, abort);
        } catch (error) {
          const failure = adcSubmissionFailure(error);
          await this.invocations.update(record, { status: failure.confirmed ? "failed" : "unconfirmed",
            submissionError: failure });
          process.stderr.write(`[adc-provider-submission] ${JSON.stringify({
            runId: context.runId, adcInvocationId: record.adcInvocationId, operation, ...failure
          })}\n`);
          throw Object.assign(submissionError(failure), { cause: error });
        }
      }
      if (onOutput) {
        if (operation === "extension_stream" && request.start === "invoke") {
          const next = targets || new Map();
          if (next.size >= 16) next.delete(next.keys().next().value);
          next.set(streamKey, call.target);
          this.streamTargets.set(context, next);
        }
        if (!transport.output) throw resourceError("adc_output_transport_required", 422);
        for await (const event of transport.output(record.adcInvocationId, abort)) {
          signal?.throwIfCancelled?.();
          // Device/root/tool authority is continuously checked by the ADC
          // relay. Keep local Run/binding authority live without rediscovery.
          await this.router.resolveBinding(call);
          if (event.type === "output") await onOutput(event.payload);
          else if (event.type === "result") value = event.result;
        }
      }
      const deadline = Date.now() + 35000;
      while (["queued", "running"].includes(value.status)) {
        if (Date.now() >= deadline) throw resourceError("adc_provider_waiting", 409);
        signal?.throwIfCancelled?.();
        record = await this.invocations.update(record, { status: value.status, ...(value.jobId ? { jobId: value.jobId } : {}) });
        value = await transport.task({ invocationId: record.adcInvocationId, waitMs: 4000 }, abort);
      }
      return value;
    }), { operation });
    const verified = await adcTiming("provider.revalidate", context, async () => {
      const current = await this.router.resolveContext(call);
      if (this.toolFor(current.discovery, current.binding, operation).name !== translated.tool)
        throw resourceError("adc_provider_capability_unavailable", 422);
      return current;
    }, { operation });
    record = await adcTiming("provider.record", context,
      () => this.invocations.update(record, { status: result.status,
        ...(result.jobId ? { jobId: result.jobId } : {}), ...(result.receipt ? { receiptId: result.receipt.receiptId } : {}) }), { operation });
    const normalized = this.connection.normalizeArgs(translated.tool, args);
    if (result.invocationId !== record.adcInvocationId || (result.receipt &&
      (result.receipt.nodeId !== binding.providerNodeId || result.receipt.tool !== translated.tool
      || result.receipt.invocationId !== record.adcInvocationId || result.receipt.argsHash !== normalized.argsHash
      || result.receipt.idempotencyKeyHash !== record.idempotencyKeyHash
      || result.receipt.terminalStatus !== result.status)))
      throw resourceError("adc_provider_receipt_mismatch");
    if (result.output?.isError) {
      const code = result.output.content?.[0]?.text;
      throw resourceError(/^[a-z_]{1,100}$/.test(code || "") ? code : "adc_provider_error", 409);
    }
    if (result.status !== "succeeded") throw resourceError(result.error?.code || `adc_provider_${result.status}`, 409);
    if (!result.receipt || !result.output) throw resourceError("adc_provider_receipt_unavailable", 410);
    const output = result.output;
    if (output.isError) throw resourceError(output.content?.[0]?.text || "adc_provider_error", 409);
    let value;
    if (output.structuredContent) value = output.structuredContent;
    else {
      try { value = JSON.parse(output.content.find(item => item.type === "text").text); }
      catch { throw resourceError("adc_provider_invalid_output", 502); }
    }
    // Recheck local authority after asynchronous receipt storage as well.
    await this.router.resolveBinding(call);
    if (this.consumption) {
      // Control replies must remain replayable after ADC retires its copy.
      // Model/poll/stream replies belong to the durable consumer's own store.
      const control = ["resource_epoch", "extension_ensure", "extension_refresh",
        "extension_cancel", "extension_dispose"].includes(operation);
      if (control) {
        await this.invocations.update(record, { providerResult: result });
        // Mark only this operation, never another in-flight model in the group.
        await this.consumption.complete({ ...call, invocationId: record.invocationId });
      }
    }
    this.routes.delete(routeKey);
    if (this.routes.size >= 128) this.routes.delete(this.routes.keys().next().value);
    this.routes.set(routeKey, { discovery: structuredClone(verified.discovery), verifiedAt: Date.now() });
    // Preserve the admitted binding throughout a stream. A drain can finish
    // existing work; disable/reactivate must never silently admit its old poll.
    if (operation === "extension_invoke" && request.invocationId && !value.done) {
      const next = targets || new Map();
      if (next.size >= 16) next.delete(next.keys().next().value);
      next.set(streamKey, call.target);
      this.streamTargets.set(context, next);
    }
    if (value.done || operation === "extension_cancel") this.streamTargets.get(context)?.delete(streamKey);
    if (operation === "extension_poll") adcTimingRecord("provider.page", context, {
      operation, adcInvocationId: record.adcInvocationId,
      events: value.events?.length || 0, done: value.done === true,
      bufferedBytes: timingNumber(value.timing?.bufferedBytes),
      hostHeadersMs: timingNumber(value.timing?.headersMs), hostFirstChunkMs: timingNumber(value.timing?.firstChunkMs),
      hostCompleteMs: timingNumber(value.timing?.completeMs), hostCreditHeldMs: timingNumber(value.timing?.creditHeldMs),
      workerHeadersMs: timingNumber(value.result?.timing?.headersMs),
      workerFirstChunkMs: timingNumber(value.result?.timing?.firstChunkMs),
      workerCompleteMs: timingNumber(value.result?.timing?.completeMs),
      workerCreditWaitMs: timingNumber(value.result?.timing?.creditWaitMs)
    });
    return value;
  }
  async epoch(binding, context) {
    const nodeId = binding.config.nodeId;
    const value = await this.operation(nodeId, context, "resource_epoch", binding.config.workspaceRoot, {},
      { nonce: randomUUID() });
    if (this.streamStarts.size >= 128) this.streamStarts.delete(this.streamStarts.keys().next().value);
    this.streamStarts.set(nodeId, { generation: value.generation, enabled: value.streamStart === "invoke" });
    return value.generation;
  }
  async canStream(input, context, signal = context.signal) {
    const key = adcHash([input.binding.config.nodeId, input.binding.config.workspaceRoot, input.invocationId]);
    const pinned = this.streamTargets.get(context)?.get(key);
    const { binding, discovery, call } = await this.context(input.binding.config.nodeId,
      { ...context, signal, ...(pinned ? { target: pinned } : {}) }, { reuseRoute: true });
    const node = discovery.devices.find(node => node.nodeId === binding.providerNodeId);
    const tool = (node?.capability?.tools || node?.tools || []).find(tool =>
      tool.provider?.providerId === this.providerId && tool.provider.sourceToolName === "extension_stream"
      && tool.outputStreaming === true && discovery.tools.some(allowed => allowed.name === tool.name));
    if (!tool) return false;
    return this.connection.withTransport(call, (transport, abort) => transport.outputProtocol?.(abort) || false);
  }
  canStartStream(input, context, signal) {
    // Changing a tool's input schema changes its ADC identity and can invalidate
    // existing grants. Negotiate this additive behavior in the epoch response.
    const capability = this.streamStarts.get(input.binding.config.nodeId);
    return capability?.enabled && capability.generation === input.binding.resourceEpoch
      ? this.canStream(input, context, signal) : false;
  }
  async *stream(input, context, options = {}) {
    const controller = new CancellationController();
    const parentSignal = options.signal || context.signal;
    const subscription = parentSignal?.onCancel?.(reason => controller.cancel(reason));
    if (parentSignal?.cancelled) controller.cancel(parentSignal.reason);
    let pending = null, wake, error, finished = false, consumed;
    const notify = () => wake?.();
    const task = this.operation(input.binding.config.nodeId, context, "extension_stream",
      input.binding.config.workspaceRoot, input, { ...options, signal: controller.signal, onOutput: async page => {
        await new Promise(resolve => { pending = page; consumed = resolve; notify(); });
      } }).then(page => { pending = page; finished = true; notify(); },
        cause => { error = cause; finished = true; notify(); });
    try {
      for (;;) {
        if (!pending && !finished) await new Promise(resolve => { wake = resolve; });
        wake = null;
        if (error) throw error;
        if (pending) {
          const page = pending; pending = null;
          yield page;
          consumed?.(); consumed = null;
        }
        if (finished) break;
      }
    } finally {
      controller.cancel("stream-closed");
      subscription?.dispose?.();
      consumed?.();
      // Cancellation belongs to the enclosing bridge, which cancels the
      // original accepted Host operation; never admit a replacement model.
      await task;
    }
  }
  transport(input, context, options = {}) {
    if (!["ensure", "refresh", "invoke", "poll", "cancel", "dispose"].includes(input.action))
      throw resourceError("adc_provider_operation_denied");
    return this.operation(input.binding.config.nodeId, context, `extension_${input.action}`,
      input.binding.config.workspaceRoot, input, { ...options,
        ...(["poll", "refresh"].includes(input.action) ? { nonce: randomUUID() } : {}) });
  }
}
