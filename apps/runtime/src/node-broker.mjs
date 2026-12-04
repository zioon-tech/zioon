import { clearTimeout, setTimeout } from "node:timers";
import { posix } from "node:path";
import { RECEIPT_CACHE_MAX_BYTES } from "./receipt-bodies.mjs";
import {
  DEVICE_PROTOCOL_VERSION,
  normalizeNodeRegistration,
  normalizeToolResult
} from "../../../packages/node-protocol/src/index.mjs";
import {
  resolveToolExecutionTimeoutMs
} from "../../../packages/plugin-sdk/src/tool-execution.mjs";
import {
  isResourceReference,
  parseTerminalReference
} from "../../../packages/node-protocol/src/resource-references.mjs";
import {
  isInteractiveDeviceRead,
  invocationReference,
  scopeServiceResult,
  translateInvocation
} from "./node-service-routing.mjs";

const INTERNAL_CAPABILITY_PREFIX = "zion.internal.";
const SINGLE_FILE_TOOLS = new Set(["read", "write", "edit"]);
const MAX_TIMER_DELAY_MS = 2_147_000_000;
const INTERACTIVE_READ_PREFIX = "device-read:";
const INTERACTIVE_DEVICE_READ_RECEIPT = {
  ok: false,
  content: "Device read completed. Its response is no longer retained.",
  failureCode: "device_read_result_not_retained",
  retryable: false
};

function absoluteFilePath(value) {
  return typeof value === "string" && value.length <= 4096 && value.startsWith("/")
    && !/[\\\0\r\n]/.test(value) ? posix.normalize(value) : "";
}

function receivedFileLocation(result, pending, nodeId, instanceId) {
  const call = pending.command.invocation.toolCall;
  const resourceId = pending.resource?.resourceId;
  if (!pending.command.invocation.principal || !result.ok || result.error || !SINGLE_FILE_TOOLS.has(call.name)
    || !resourceId || pending.instanceId !== instanceId) return null;
  let path = absoluteFilePath(call.arguments?.path);
  if (!path) {
    try { path = absoluteFilePath(JSON.parse(result.content)?.path); } catch { /* no resolved path */ }
  }
  return path ? { nodeId, instanceId, resourceId, path } : null;
}

// Only receipts persisted by this broker may restore broker-owned metadata.
// Incoming device results always use the wire normalizer below.
function normalizeStoredResult(value) {
  const result = normalizeToolResult(value);
  const file = value.legacyFileLocation;
  if (result.ok && !result.error && file?.nodeId && file.instanceId && file.resourceId
    && absoluteFilePath(file.path) === file.path) result.legacyFileLocation = file;
  return result;
}

function successfulServiceResponse(result) {
  if (!result.ok || result.error || result.artifactIds?.length) return false;
  try {
    const envelope = JSON.parse(result.content);
    return Number.isInteger(envelope?.status) && envelope.status >= 200
      && envelope.status < 300 && typeof envelope.bodyBase64 === "string";
  } catch {
    return false;
  }
}

function statusError(statusCode, message, failureCode, retryable) {
  const error = new Error(message);
  error.statusCode = statusCode;
  if (failureCode) error.failureCode = failureCode;
  if (typeof retryable === "boolean") error.retryable = retryable;
  return error;
}

function mapMaybePromise(value, mapper) {
  return value && typeof value.then === "function"
    ? value.then(mapper)
    : mapper(value);
}

function removeQueuedInvocation(node, invocationId) {
  node.commands = node.commands.filter((command) =>
    command.invocationId !== invocationId
  );
}

function projectBindingKey(binding) {
  return `${binding.projectId}\0${binding.nodeId}\0${binding.resourceId}`;
}

function scopedToolDescription(description, policy = {}) {
  const lines = [String(description || "").trim()].filter(Boolean);
  const roots = Array.isArray(policy.fileRoots)
    ? [...new Set(policy.fileRoots.map(String).filter(Boolean))]
    : [];
  const sessionIds = Array.isArray(policy.allowedTerminalSessionIds)
    ? [...new Set(
        policy.allowedTerminalSessionIds.map(String).filter(Boolean)
      )]
    : [];
  if (roots.length) {
    lines.push(`Allowed absolute file roots for this Run: ${roots.join(", ")}`);
  }
  if (sessionIds.length) {
    lines.push(
      `Allowed session_id values for this Run: ${sessionIds.join(", ")}`
    );
  }
  return lines.join("\n");
}

function defaultScheduleTimeout(callback, timeoutMs) {
  const timer = setTimeout(callback, timeoutMs);
  return { dispose: () => clearTimeout(timer) };
}

function routedToolSchema(capability) {
  const schema = capability.inputSchema || { type: "object" };
  if (capability.name.startsWith(INTERNAL_CAPABILITY_PREFIX)) return schema;
  return {
    ...schema,
    properties: {
      ...(schema.properties || {}),
      node_id: {
        type: "string",
        description: "Execution Node ID from terminalInventory. Required when multiple Nodes exist and no global session_id selects the target."
      }
    }
  };
}

function expiredExecutionResult(invocationId, execution) {
  if (execution.idempotency === "safe") {
    const message = [
      `Device execution timed out: ${invocationId}.`,
      "This capability is declared safe to retry with a new invocation."
    ].join(" ");
    return {
      ok: false,
      content: message,
      error: message,
      failureCode: "timeout",
      retryable: true
    };
  }
  const message = [
    `Device execution outcome is unknown: ${invocationId}.`,
    "The Device accepted the operation, but no result arrived before its lease expired.",
    "It may still be running or may already have completed.",
    "Do not retry it until you have inspected its effects."
  ].join(" ");
  return {
    ok: false,
    content: message,
    error: message,
    failureCode: "execution_outcome_unknown",
    retryable: false
  };
}

export class NodeBroker {
  constructor({
    now = () => Date.now(),
    offlineAfterMs = 60_000,
    presencePersistenceMs = 10_000,
    maxReceipts = 1_000,
    maxReceiptBytes = RECEIPT_CACHE_MAX_BYTES,
    invocationLeaseMs = 120_000,
    invocationDeliveryGraceMs = 30_000,
    scheduleTimeout = defaultScheduleTimeout,
    stateStore = null,
    authorizeTarget = null
  } = {}) {
    if (!Number.isSafeInteger(invocationLeaseMs) || invocationLeaseMs <= 0) {
      throw new Error("Invocation lease duration must be a positive integer");
    }
    if (
      !Number.isSafeInteger(invocationDeliveryGraceMs)
      || invocationDeliveryGraceMs < 0
    ) {
      throw new Error("Invocation delivery grace must be a non-negative integer");
    }
    this.now = now;
    this.offlineAfterMs = offlineAfterMs;
    this.presencePersistenceMs = presencePersistenceMs;
    this.maxReceipts = maxReceipts;
    this.maxReceiptBytes = Number.isSafeInteger(maxReceiptBytes) && maxReceiptBytes >= 0
      ? maxReceiptBytes : RECEIPT_CACHE_MAX_BYTES;
    this.invocationLeaseMs = invocationLeaseMs;
    this.invocationDeliveryGraceMs = invocationDeliveryGraceMs;
    this.scheduleTimeout = scheduleTimeout;
    this.stateStore = stateStore;
    this.authorizeTarget = authorizeTarget;
    this.nodes = new Map();
    this.projectBindings = new Map();
    this.pending = new Map();
    this.receipts = new Map();
    this.receiptSizes = new Map();
    this.receiptBytes = 0;
    this.receiptPins = new Set();
    this.receiptPersistenceFlights = new Set();
    this.receiptPersistenceFailures = 0;
    this.durableReceiptCount = 0;
    this.closed = false;

    const restored = this.stateStore?.loadState?.({
      receiptLimit: this.maxReceipts,
      receiptMaxBytes: this.maxReceiptBytes
    });
    this.initialization = restored && typeof restored.then === "function"
      ? restored.then((state) => this.restoreState(state))
      : Promise.resolve();
    if (!restored || typeof restored.then !== "function") {
      this.restoreState(restored);
    }
    const receiptCount = this.stateStore?.countReceipts?.();
    if (receiptCount && typeof receiptCount.then === "function") {
      this.initialization = this.initialization.then(async () => {
        this.durableReceiptCount = Number(await receiptCount) || 0;
      });
    } else if (receiptCount != null) {
      this.durableReceiptCount = Number(receiptCount) || 0;
    }
  }

  async initialize() {
    await this.initialization;
    return this;
  }

  restoreState(restored) {
    for (const item of restored?.nodes || []) {
      const registration = normalizeNodeRegistration(item.registration);
      this.nodes.set(registration.nodeId, {
        registration,
        lastSeenAt: Number(item.lastSeenAt) || 0,
        persistedLastSeenAt: Number(item.lastSeenAt) || 0,
        connected: false,
        commands: [],
        waiter: null
      });
    }
    for (const binding of restored?.projectBindings || []) {
      const normalized = {
        projectId: String(binding.projectId),
        nodeId: String(binding.nodeId),
        resourceId: String(binding.resourceId),
        updatedAt: Number(binding.updatedAt) || 0
      };
      this.projectBindings.set(projectBindingKey(normalized), normalized);
    }
    for (const receipt of restored?.receipts || []) {
      this.rememberReceipt(
        String(receipt.invocationId),
        normalizeStoredResult(receipt.result),
        { durable: true }
      );
    }
  }

  registerNode(input) {
    if (this.closed) throw statusError(503, "Node Broker is closed");
    const registration = normalizeNodeRegistration(input);
    const previous = this.nodes.get(registration.nodeId);
    const reconnected = !!previous
      && (
        !previous.connected
        || previous.registration.instanceId !== registration.instanceId
      );
    const node = previous || {
      connected: false,
      persistedLastSeenAt: 0,
      commands: [],
      waiter: null
    };
    const observedAt = this.now();

    const finish = () => {
      const receiptWrites = [];
      if (reconnected) {
        this.resolveWaiter(node, null);
        for (const pending of this.pending.values()) {
          if (
            pending.nodeId === registration.nodeId
            && previous.registration.instanceId !== registration.instanceId
            && (
              pending.referenceBound
              || pending.execution.idempotency !== "safe"
            )
          ) {
            // #region debug-point E:instance-replacement
            if (process.env.DEBUG_SESSION_ID === "terminal-session-churn") void fetch(process.env.DEBUG_SERVER_URL || "http://127.0.0.1:7778/event", { method: "POST", body: JSON.stringify({ sessionId: "terminal-session-churn", runId: process.env.DEBUG_RUN_ID || "pre-fix", hypothesisId: "E", location: "node-broker:registerNode", msg: "[DEBUG] Instance replacement interrupts invocation", data: { invocationId: pending.invocationId, state: pending.state, referenceBound: pending.referenceBound, idempotency: pending.execution.idempotency }, ts: Date.now() }) }).catch(() => {});
            // #endregion
            this.pending.delete(pending.invocationId);
            removeQueuedInvocation(node, pending.invocationId);
            pending.cancellation.dispose();
            pending.lease.dispose();
            const delivered = pending.state === "delivered";
            const message = delivered
              ? "Node instance changed; refresh terminalInventory. Execution outcome is unknown. The previous operation may have executed; do not blindly retry."
              : "Node instance changed; refresh terminalInventory. This invocation was not dispatched and did not execute.";
            const result = {
              ok: false,
              content: message,
              error: message,
              failureCode: delivered ? "execution_outcome_unknown" : "stale_terminal_reference",
              retryable: false
            };
            this.rememberReceipt(pending.invocationId, result);
            if (this.stateStore?.saveReceipt) {
              receiptWrites.push(mapMaybePromise(this.trackReceiptWrite(this.stateStore.saveReceipt({
                invocationId: pending.invocationId,
                nodeId: pending.nodeId,
                result,
                completedAt: observedAt
              })), receipt => {
                this.rememberReceipt(pending.invocationId, normalizeStoredResult(receipt.result), { durable: true });
                if (!receipt.duplicate) this.durableReceiptCount += 1;
                return receipt;
              }));
            }
            pending.reject(statusError(409, message, result.failureCode, false));
            continue;
          }
          if (
            pending.nodeId === registration.nodeId
            && pending.state === "delivered"
          ) {
            pending.state = "queued";
            removeQueuedInvocation(node, pending.invocationId);
            node.commands.push(pending.command);
          }
        }
      }

      node.registration = registration;
      node.lastSeenAt = observedAt;
      node.persistedLastSeenAt = observedAt;
      node.connected = true;
      this.nodes.set(registration.nodeId, node);
      this.syncProjectBindings(registration, observedAt);
      this.flushWaiter(node);
      if (receiptWrites.length) {
        return Promise.all(receiptWrites).then(() => this.nodeSummary(node));
      }
      return this.nodeSummary(node);
    };
    return mapMaybePromise(
      this.stateStore?.registerNode?.(registration, observedAt),
      finish
    );
  }

  heartbeat(nodeId, instanceId) {
    const node = this.requireConnection(nodeId, instanceId);
    return mapMaybePromise(this.observeNode(node), () => this.nodeSummary(node));
  }

  disconnectNode(nodeId, instanceId) {
    const node = this.nodes.get(String(nodeId));
    if (
      !node
      || (
        instanceId
        && node.registration.instanceId !== String(instanceId)
      )
    ) {
      return false;
    }
    this.resolveWaiter(node, null);
    node.connected = false;
    return true;
  }

  async nextCommand(nodeId, instanceId, waitMs = 0) {
    const node = this.requireConnection(nodeId, instanceId);
    await this.observeNode(node);
    const immediate = this.takeCommand(node);
    if (immediate || waitMs <= 0) return immediate;

    this.resolveWaiter(node, null);
    return await new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (node.waiter?.resolve === resolve) node.waiter = null;
        resolve(null);
      }, Math.max(1, waitMs));
      node.waiter = { resolve, timer, instanceId };
    });
  }

  completeInvocation(nodeId, instanceId, invocationId, input) {
    this.requireConnection(nodeId, instanceId);
    // A live invocation has already checked durable replay before dispatch.
    // Its INSERT still arbitrates competing writers; don't read it again here.
    const receipt = this.receipts.get(invocationId)
      || (this.pending.has(invocationId) ? null : this.findReceipt(invocationId));
    return mapMaybePromise(receipt, (existing) => {
      if (existing) {
        return { accepted: true, duplicate: true, result: existing };
      }

      const pending = this.pending.get(invocationId);
      if (!pending && invocationId.startsWith(INTERACTIVE_READ_PREFIX)) {
        // Successful UI reads have no durable identity. Late delivery after
        // eviction/restart only needs an ACK, and must never dispatch a tool.
        return { accepted: true, duplicate: true, result: INTERACTIVE_DEVICE_READ_RECEIPT };
      }
      if (!pending || pending.nodeId !== nodeId) {
        throw statusError(404, `Invocation not found: ${invocationId}`);
      }
      if (pending.writingReceipt) {
        return pending.writingReceipt.then(receipt => ({ ...receipt, duplicate: true }));
      }

      let result;
      try {
        result = scopeServiceResult(
          normalizeToolResult(input),
          pending.command.invocation,
          { node: pending.node, resource: pending.resource }
        );
      } catch (error) {
        result = {
          ok: false,
          content: "Invalid Device resource response",
          error: String(error?.message || error)
        };
      }
      const location = receivedFileLocation(result, pending, nodeId, instanceId);
      if (location) result.legacyFileLocation = location;
      const finish = (receipt = null) => {
        const persistedResult = receipt ? normalizeStoredResult(receipt.result) : result;
        const duplicate = receipt?.duplicate === true;
        if (receipt && !duplicate) this.durableReceiptCount += 1;
        pending.cancellation.dispose();
        pending.lease.dispose();
        this.pending.delete(invocationId);
        this.rememberReceipt(invocationId, persistedResult, {
          durable: !!receipt, ephemeral: pending.ephemeralRead && !receipt
        });
        pending.resolve(persistedResult);
        return { accepted: true, duplicate, result: persistedResult };
      };
      if (pending.ephemeralRead && successfulServiceResponse(result)) return finish();
      if (!this.stateStore?.saveReceipt) return finish();
      const writing = this.trackReceiptWrite(this.stateStore.saveReceipt({
        invocationId, nodeId, result,
        completedAt: this.now()
      }));
      if (!writing || typeof writing.then !== "function") return finish(writing);
      pending.writingReceipt = writing.then(finish).finally(() => {
        pending.writingReceipt = null;
      });
      return pending.writingReceipt;
    });
  }

  async listTools(request = {}) {
    const allowed = new Set(request.policy?.allowedTools || []);
    const tools = new Map();
    const requestedNodeId = String(request.target?.nodeId || "");
    const registered = this.registeredTargets(request.projectId)
      .filter(({ node }) =>
        !requestedNodeId || node.registration.nodeId === requestedNodeId
      );
    if (requestedNodeId && !registered.length) {
      throw statusError(404, "Node is not registered for this project");
    }
    if (
      requestedNodeId
      && !registered.some(({ node }) => this.isOnline(node))
    ) {
      throw statusError(503, `Node ${requestedNodeId} is offline`);
    }
    for (const target of registered.filter(({ node }) => this.isOnline(node))) {
      try {
        if (this.authorizeTarget) await this.authorizeExecutionTarget(request, target);
      } catch (error) {
        if (requestedNodeId || error?.code !== "platform_node_execution_denied") throw error;
        continue;
      }
      for (const capability of target.node.registration.capabilities) {
        if (!allowed.has(capability.name) || tools.has(capability.name)) continue;
        tools.set(capability.name, {
          name: capability.name,
          description: scopedToolDescription(
            capability.description,
            request.policy
          ),
          inputSchema: routedToolSchema(capability),
          hostKinds: [capability.hostKind],
          execution: { ...capability.execution }
        });
      }
    }
    return [...tools.values()];
  }

  get supportedToolNames() {
    return this.getToolDefinitions().map((tool) => tool.name);
  }

  getToolDefinitions() {
    const tools = new Map();
    for (const { node } of this.availableTargets()) {
      for (const capability of node.registration.capabilities) {
        if (capability.name.startsWith(INTERNAL_CAPABILITY_PREFIX)) continue;
        if (tools.has(capability.name)) continue;
        tools.set(capability.name, {
          name: capability.name,
          description: capability.description,
          inputSchema: routedToolSchema(capability),
          hostKinds: [capability.hostKind],
          risk: capability.risk,
          execution: { ...capability.execution }
        });
      }
    }
    return [...tools.values()].sort((left, right) =>
      left.name.localeCompare(right.name)
    );
  }

  invokeInteractiveRead(invocation, signal) {
    if (!isInteractiveDeviceRead(invocation)) return this.invoke(invocation, signal);
    const invocationId = invocation.invocationId.startsWith(INTERACTIVE_READ_PREFIX)
      ? invocation.invocationId : `${INTERACTIVE_READ_PREFIX}${invocation.invocationId}`;
    return this.invoke({ ...invocation, invocationId }, signal, { interactiveRead: true });
  }

  async invoke(invocation, signal, { interactiveRead = false } = {}) {
    if (this.closed) throw new Error("Node Broker is closed");
    signal.throwIfCancelled();
    const ephemeralRead = invocation.invocationId.startsWith(INTERACTIVE_READ_PREFIX);
    if (ephemeralRead && (!interactiveRead || !isInteractiveDeviceRead(invocation))) {
      throw statusError(400, "Device read identities are reserved for interactive reads");
    }
    let receipt = ephemeralRead
      ? this.receipts.get(invocation.invocationId) : this.findReceipt(invocation.invocationId);
    if (receipt && typeof receipt.then === "function") receipt = await receipt;
    if (receipt) return receipt;
    const duplicate = this.pending.get(invocation.invocationId);
    if (duplicate) return await duplicate.completion;

    const toolName = String(invocation.toolCall?.name || "");
    if (!invocation.policy?.allowedTools?.includes(toolName)) {
      throw new Error("tool is not allowed by capability policy");
    }
    let reference = invocationReference(invocation);
    if (!reference.terminal && !reference.machine && !reference.sessionId) {
      const allowedReferences = (
        invocation.policy?.allowedTerminalSessionIds || []
      ).map((value) => ({
        value: String(value),
        terminal: parseTerminalReference(value)
      })).filter((item) => item.terminal);
      if (allowedReferences.length === 1) {
        reference = {
          ...reference,
          sessionId: allowedReferences[0].value,
          terminal: allowedReferences[0].terminal
        };
      }
    }
    const argumentNodeId = String(invocation.toolCall?.arguments?.node_id || "");
    if (argumentNodeId && invocation.target?.nodeId && argumentNodeId !== invocation.target.nodeId) {
      throw statusError(403, "node_id conflicts with the requested target");
    }
    const explicit = {
      ...(invocation.target || {}),
      ...(argumentNodeId ? { nodeId: argumentNodeId } : {})
    };
    const referencedTarget = reference.terminal || reference.machine;
    if (
      referencedTarget
      && ["nodeId", "resourceId", "instanceId"].some((key) =>
        explicit[key] && referencedTarget[key] && explicit[key] !== referencedTarget[key]
      )
    ) {
      throw statusError(403, "Resource reference conflicts with the requested target");
    }
    if (
      !referencedTarget
      && !explicit.nodeId
      && !explicit.resourceId
      && this.registeredTargets(invocation.projectId).length > 1
    ) {
      throw statusError(409, "Ambiguous Node/resource target; use a global session_id from terminalInventory");
    }
    const target = this.selectTarget(invocation.projectId, toolName, {
      ...explicit,
      ...(referencedTarget ? {
        nodeId: referencedTarget.nodeId,
        ...(reference.terminal ? {
          instanceId: reference.terminal.instanceId,
          resourceId: reference.terminal.resourceId
        } : {})
      } : {})
    });
    if (!target) {
      throw new Error(
        invocation.projectId
          ? `No online Node provides ${toolName} for project ${invocation.projectId}`
          : `No online Node provides ${toolName}`
      );
    }
    if (this.authorizeTarget) await this.authorizeExecutionTarget(invocation, target);
    await this.authorizeMigrationInvocation?.(invocation, target);
    signal.throwIfCancelled();
    const policy = this.policyForTarget(invocation.policy, target, invocation.projectId);
    const nativeSessionId = reference.terminal?.sessionId || reference.sessionId;
    if (
      nativeSessionId
      && policy.allowedTerminalSessionIds?.length
      && !policy.allowedTerminalSessionIds.includes(nativeSessionId)
    ) {
      throw statusError(403, "Terminal session is outside the active Run policy");
    }
    const routedInvocation = translateInvocation(invocation, reference, policy);
    const capability = target.node.registration.capabilities.find(
      (item) => item.name === toolName
    );
    const execution = capability.execution;
    const executionTimeoutMs = (
      capability.executionDeclared
      || execution.timeoutArgument
    )
      ? resolveToolExecutionTimeoutMs(
          execution,
          routedInvocation.toolCall?.arguments || {}
        )
      : 0;
    const leaseDurationMs = Math.min(
      MAX_TIMER_DELAY_MS,
      Math.max(
        this.invocationLeaseMs,
        executionTimeoutMs > 0
          ? executionTimeoutMs + this.invocationDeliveryGraceMs
          : 0
      )
    );

    let resolveCompletion;
    let rejectCompletion;
    const completion = new Promise((resolve, reject) => {
      resolveCompletion = resolve;
      rejectCompletion = reject;
    });
    const command = {
      schemaVersion: DEVICE_PROTOCOL_VERSION,
      type: "tool.invoke",
      invocationId: invocation.invocationId,
      resourceId: target.resource?.resourceId,
      leaseExpiresAt: this.now() + leaseDurationMs,
      invocation: routedInvocation
    };
    const pending = {
      invocationId: invocation.invocationId,
      nodeId: target.node.registration.nodeId,
      instanceId: target.node.registration.instanceId,
      node: target.node,
      resource: target.resource,
      execution,
      ephemeralRead,
      referenceBound: !!reference.terminal || !!explicit.instanceId,
      state: "queued",
      command,
      completion,
      resolve: resolveCompletion,
      reject: rejectCompletion,
      cancellation: { dispose() {} },
      lease: { dispose() {} }
    };
    this.pending.set(invocation.invocationId, pending);
    pending.cancellation = signal.onCancel((reason) => {
      const active = this.pending.get(invocation.invocationId);
      if (!active) return;
      this.pending.delete(invocation.invocationId);
      removeQueuedInvocation(active.node, invocation.invocationId);
      if (active.state === "delivered") {
        this.enqueueCommand(active.node, {
          schemaVersion: DEVICE_PROTOCOL_VERSION,
          type: "tool.cancel",
          invocationId: invocation.invocationId,
          reason
        });
      }
      active.cancellation.dispose();
      active.lease.dispose();
      active.reject(new Error(`Tool invocation cancelled: ${reason}`));
    });
    pending.lease = this.scheduleTimeout(
      () => this.expireInvocation(invocation.invocationId),
      leaseDurationMs
    );
    this.enqueueCommand(target.node, command);
    return await completion;
  }

  snapshot() {
    return {
      nodes: [...this.nodes.values()]
        .map((node) => this.nodeSummary(node))
        .sort((left, right) => left.nodeId.localeCompare(right.nodeId)),
      projectBindings: [...this.projectBindings.values()]
        .map((binding) => ({ ...binding }))
        .sort((left, right) =>
          projectBindingKey(left).localeCompare(projectBindingKey(right))
        ),
      pendingInvocations: this.pending.size,
      receiptCount: this.receipts.size,
      receiptBytes: this.receiptBytes,
      maxReceiptBytes: this.maxReceiptBytes,
      pinnedReceipts: this.receiptPins.size,
      receiptPersistenceFailures: this.receiptPersistenceFailures,
      durableReceiptCount: this.stateStore
        ? this.durableReceiptCount
        : this.receipts.size
    };
  }

  close(reason = "node-broker-shutdown") {
    if (this.closed) return this.receiptDrain;
    this.closed = true;
    for (const node of this.nodes.values()) {
      this.resolveWaiter(node, null);
      node.connected = false;
    }
    for (const pending of this.pending.values()) {
      pending.cancellation.dispose();
      pending.lease.dispose();
      pending.reject(new Error(`Tool invocation cancelled: ${reason}`));
    }
    this.pending.clear();
    this.receiptDrain = Promise.allSettled([...this.receiptPersistenceFlights]);
    return this.receiptDrain;
  }

  selectTarget(projectId, toolName, requested = {}) {
    const targets = this.registeredTargets(projectId, toolName)
      .filter(({ node, resource }) =>
        (!requested.nodeId || node.registration.nodeId === requested.nodeId)
        && (!requested.resourceId || resource?.resourceId === requested.resourceId)
      );
    if (!targets.length) {
      if (requested.nodeId || requested.resourceId) {
        throw statusError(404, "Node/resource is not registered for this project and capability");
      }
      return null;
    }
    if (targets.length !== 1) {
      throw statusError(409,
        "Ambiguous Node/resource target. Use a global session_id from terminalInventory or select a node_id."
      );
    }
    const target = targets[0];
    if (requested.instanceId && requested.instanceId !== target.node.registration.instanceId) {
      throw statusError(409, "Stale terminal reference; refresh terminalInventory. This invocation was not dispatched and did not execute.", "stale_terminal_reference", false);
    }
    if (!this.isOnline(target.node)) {
      throw statusError(503,
        `Node ${target.node.registration.nodeId} is offline; its resources cannot be used on another Node`
      );
    }
    return target;
  }

  async authorizeExecutionTarget(context, target) {
    await this.authorizeTarget?.(context, target);
  }

  policyForTarget(policy = {}, target, projectId) {
    const requested = Array.isArray(policy.allowedTerminalSessionIds)
      ? policy.allowedTerminalSessionIds.map(String).filter(Boolean)
      : [];
    if (!requested.length) return { ...policy };
    const nativeIds = [];
    for (const value of requested) {
      const ref = parseTerminalReference(value);
      if (ref) {
        if (
          ref.nodeId === target.node.registration.nodeId
          && ref.instanceId === target.node.registration.instanceId
          && ref.resourceId === target.resource?.resourceId
        ) nativeIds.push(ref.sessionId);
      } else if (!isResourceReference(value)) {
        // Native allowlists must never broaden to every Node with the same ID.
        const candidates = this.registeredTargets(projectId);
        if (candidates.length === 1 && candidates[0].node === target.node) nativeIds.push(value);
      }
    }
    if (!nativeIds.length) {
      throw statusError(403, "Node/resource is outside the active terminal policy");
    }
    return { ...policy, allowedTerminalSessionIds: [...new Set(nativeIds)] };
  }

  registeredTargets(projectId, toolName) {
    const targets = projectId
      ? [...this.projectBindings.values()]
        .filter((binding) => binding.projectId === projectId)
        .map((binding) => {
          const node = this.nodes.get(binding.nodeId);
          const resource = node?.registration.resources.find(
            (item) =>
              item.resourceId === binding.resourceId
              && item.projectId === projectId
          );
          return { node, resource };
        })
      : [...this.nodes.values()].flatMap((node) =>
          node.registration.resources.length
            ? node.registration.resources.map((resource) => ({ node, resource }))
            : [{ node, resource: undefined }]
        );
    return targets
      .filter(({ node }) => node)
      .filter(({ node, resource }) =>
        (!projectId || resource)
        && (!toolName || node.registration.capabilities.some(
          (capability) => capability.name === toolName
        ))
      )
      .sort((left, right) =>
        left.node.registration.nodeId.localeCompare(
          right.node.registration.nodeId
        )
      );
  }

  availableTargets(projectId, toolName) {
    return this.registeredTargets(projectId, toolName)
      .filter(({ node }) => this.isOnline(node));
  }

  requireConnection(nodeId, instanceId) {
    const node = this.nodes.get(String(nodeId));
    if (!node) throw statusError(404, `Node not registered: ${nodeId}`);
    if (node.registration.instanceId !== String(instanceId || "")) {
      throw statusError(409, `Node instance is stale: ${nodeId}`);
    }
    if (!node.connected) {
      throw statusError(503, `Node must register after Runtime restart: ${nodeId}`, "node_registration_required", true);
    }
    return node;
  }

  isOnline(node) {
    return node.connected === true
      && !this.closed
      && this.now() - node.lastSeenAt <= this.offlineAfterMs;
  }

  observeNode(node) {
    const observedAt = this.now();
    node.lastSeenAt = observedAt;
    if (
      this.stateStore?.touchNode
      && observedAt - node.persistedLastSeenAt >= this.presencePersistenceMs
    ) {
      return mapMaybePromise(
        this.stateStore.touchNode(node.registration.nodeId, observedAt),
        () => {
          node.persistedLastSeenAt = observedAt;
        }
      );
    }
    return null;
  }

  nodeSummary(node) {
    return {
      protocolVersion: node.registration.protocolVersion,
      nodeId: node.registration.nodeId,
      instanceId: node.registration.instanceId,
      label: node.registration.label,
      platform: node.registration.platform,
      status: this.isOnline(node) ? "online" : "offline",
      lastSeenAt: node.lastSeenAt,
      capabilities: node.registration.capabilities.map((item) => ({
        name: item.name,
        version: item.version,
        risk: item.risk,
        hostKind: item.hostKind,
        execution: { ...item.execution }
      })),
      resources: node.registration.resources.map((item) => ({ ...item }))
    };
  }

  enqueueCommand(node, command) {
    node.commands.push(command);
    this.flushWaiter(node);
  }

  flushWaiter(node) {
    if (!node.waiter || node.waiter.instanceId !== node.registration.instanceId) {
      return;
    }
    const command = this.takeCommand(node);
    if (!command) return;
    this.resolveWaiter(node, command);
  }

  takeCommand(node) {
    const command = node.commands.shift() || null;
    if (command?.type === "tool.invoke") {
      const pending = this.pending.get(command.invocationId);
      if (pending) pending.state = "delivered";
    }
    return command;
  }

  resolveWaiter(node, command) {
    if (!node.waiter) return;
    const { resolve, timer } = node.waiter;
    node.waiter = null;
    clearTimeout(timer);
    resolve(command);
  }

  rememberReceipt(invocationId, result, { durable = false, ephemeral = false } = {}) {
    const previousBytes = this.receiptSizes.get(invocationId) || 0;
    this.receipts.delete(invocationId);
    this.receiptSizes.delete(invocationId);
    this.receiptBytes -= previousBytes;
    this.receiptPins.delete(invocationId);
    const bytes = Buffer.byteLength(JSON.stringify(result));
    // In-memory-only brokers must retain their receipts for replay. Durable
    // brokers can evict bodies and recover the exact value by invocation ID.
    if ((ephemeral || (this.stateStore?.getReceipt && durable)) && bytes > this.maxReceiptBytes) return;
    if (this.stateStore?.getReceipt && !durable && !ephemeral) this.receiptPins.add(invocationId);
    this.receipts.set(invocationId, result);
    this.receiptSizes.set(invocationId, bytes);
    this.receiptBytes += bytes;
    while (this.receipts.size > this.maxReceipts
      || ((ephemeral || this.stateStore?.getReceipt) && this.receiptBytes > this.maxReceiptBytes)) {
      const first = [...this.receipts.keys()].find(key => !this.receiptPins.has(key));
      if (first === undefined) break;
      this.receiptBytes -= this.receiptSizes.get(first) || 0;
      this.receiptSizes.delete(first);
      this.receipts.delete(first);
    }
  }

  trackReceiptWrite(writing) {
    if (!writing || typeof writing.then !== "function") return writing;
    const flight = Promise.resolve(writing);
    this.receiptPersistenceFlights.add(flight);
    // Handle both outcomes without creating a second unhandled rejection.
    flight.then(() => this.receiptPersistenceFlights.delete(flight),
      () => this.receiptPersistenceFlights.delete(flight));
    return flight;
  }

  findReceipt(invocationId) {
    const cached = this.receipts.get(invocationId);
    if (cached) return cached;
    const persisted = this.stateStore?.getReceipt?.(invocationId);
    return mapMaybePromise(persisted, (receipt) => {
      if (!receipt) return null;
      const result = normalizeStoredResult(receipt.result);
      this.rememberReceipt(invocationId, result, { durable: true });
      return result;
    });
  }

  syncProjectBindings(registration, observedAt) {
    for (const [key, binding] of this.projectBindings) {
      if (binding.nodeId === registration.nodeId) {
        this.projectBindings.delete(key);
      }
    }
    for (const resource of registration.resources) {
      if (!resource.projectId) continue;
      const binding = {
        projectId: resource.projectId,
        nodeId: registration.nodeId,
        resourceId: resource.resourceId,
        updatedAt: observedAt
      };
      this.projectBindings.set(projectBindingKey(binding), binding);
    }
  }

  expireInvocation(invocationId) {
    const pending = this.pending.get(invocationId);
    if (!pending) return;
    this.pending.delete(invocationId);
    removeQueuedInvocation(pending.node, invocationId);
    if (pending.state === "delivered") {
      this.enqueueCommand(pending.node, {
        schemaVersion: DEVICE_PROTOCOL_VERSION,
        type: "tool.cancel",
        invocationId,
        reason: "invocation-lease-expired"
      });
    }
    pending.cancellation.dispose();
    pending.lease.dispose();
    if (pending.state === "delivered") {
      const result = expiredExecutionResult(invocationId, pending.execution);
      this.rememberReceipt(invocationId, result);
      if (this.stateStore?.saveReceipt) {
        // Keep cache-only safety facts pinned until the durable write succeeds.
        // A timeout is not proof that an external effect did not happen.
        const flight = Promise.resolve().then(() => this.stateStore.saveReceipt({
          invocationId, nodeId: pending.nodeId, result, completedAt: this.now()
        })).then(receipt => {
          this.rememberReceipt(invocationId, normalizeStoredResult(receipt.result), { durable: true });
          if (!receipt.duplicate) this.durableReceiptCount += 1;
        }).catch(() => {
          this.receiptPersistenceFailures += 1;
        }).finally(() => { this.receiptPersistenceFlights.delete(flight); });
        this.trackReceiptWrite(flight);
      }
      pending.resolve(result);
      return;
    }
    pending.reject(new Error(
      `Tool invocation lease expired before Device execution: ${invocationId}`
    ));
  }
}
