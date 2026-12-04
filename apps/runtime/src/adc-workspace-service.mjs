import { randomBytes } from "node:crypto";
import { resourceError, executionRevision } from "./execution-resource-store.mjs";
import { createAdcFileToolSession, workspaceEndpointMissing, workspaceTransportOffline } from "./adc-file-tool-session.mjs";

const denied = (code = "adc_workspace_unavailable") => { throw resourceError(code); };
const identity = (value) => typeof value === "string" && /^[a-zA-Z0-9_.:-]{1,200}$/.test(value);
const publicSession = (record) => ({
  id: record.id, resourceBindingId: record.target.resourceBindingId, target: record.target,
  rootPath: record.rootPath, label: record.label, mode: record.mode,
  terminal: record.terminal, generation: record.generation, expiresAt: record.expiresAt,
  ...(record.transport ? { transport: record.transport } : {})
});

export async function canReadPersonalAdcDeviceSummary(accounts, call) {
  if (!accounts) return false;
  const { principal, scopes } = await accounts.validateGrant(call.principal, call.policy);
  if (principal.kind !== "user" || principal.contentScope || !scopes.includes("runtime.read")) return false;
  const personal = await accounts.personalSpace(principal.userId);
  return personal?.kind === "personal" && personal.id === principal.spaceId;
}

/** Metadata belongs to the official per-user connection; bearer tickets never
 * enter durable state. A panel selection never changes an existing session. */
export function createAdcWorkspaceService({ connection, router, store, authorize, canReadDeviceSummary, enabled = false }) {
  const fileTools = createAdcFileToolSession({ connection, router });
  const fileSession = record => ({ origin: connection.origin, metadata: publicSession(record),
    session: { sessionId: record.id, nodeId: record.target.providerNodeId, rootId: record.target.rootId,
      mode: record.mode, terminal: false, generation: record.generation, expiresAt: new Date(record.expiresAt).toISOString() } });
  async function human(call) {
    if (!enabled) denied("adc_workspace_disabled");
    if (call.principal?.kind !== "account") denied("adc_workspace_human_required");
    await authorize(call);
  }
  async function binding(call, resourceBindingId, target) {
    await human(call);
    const resolved = await router.resolveTarget({ ...call, target: target || { resourceBindingId } },
      { admission: !target, capability: "workspace" });
    return { target: resolved, resource: await store.get(call.principal, resolved.resourceBindingId) };
  }
  async function readSession(call, id, { remote = true } = {}) {
    await human(call);
    const state = await connection.read(call), record = state.workspaces?.sessions?.[id];
    if (!record || record.expiresAt <= Date.now() || record.target.connectionGeneration !== (state.generation ?? 1)) denied();
    if (remote) await binding(call, record.target.resourceBindingId, record.target);
    return record;
  }
  async function change(call, operation) {
    return connection.mutate(call, async (stateStore) => {
      const state = await stateStore.read();
      const workspaces = structuredClone(state.workspaces || { consents: {}, sessions: {}, terminals: {} });
      const result = await operation(workspaces, state);
      await stateStore.write({ ...state, workspaces });
      return result;
    });
  }
  async function inventory(call) {
    if (!enabled) return { sessions: [], machines: [], nodes: [] };
    // Model inventory describes only its admitted target. Human Workspace
    // consent/tickets remain account-only and are never created by inventory.
    const model = call.principal?.kind !== "account";
    let resolved;
    if (model) {
      if (call.target?.provider !== "adc") denied("adc_inventory_target_required");
      resolved = await router.resolveTarget(call);
    } else await human(call);
    const [resources, state] = await Promise.all([
      model ? store.get(call.principal, resolved.resourceBindingId).then(r => r ? [r] : [])
        : store.list(call.principal),
      connection.read(call)
    ]);
    if (!model && !state.connection) return { sessions: [], machines: [], nodes: [] };
    const available = [];
    for (const resource of resources) {
      if (resource.state === "disabled" || resource.connectionGeneration !== (state.generation ?? 1)) continue;
      if (!model) {
        try {
          await router.resolveTarget({ ...call, target: { resourceBindingId: resource.id } }, { admission: true });
        } catch { continue; }
      }
      available.push(resource);
    }
    const discovery = await connection.discover(call);
    if (model) await router.resolveTarget(call);
    const visible = available.filter(r => discovery.devices.some(n =>
      n.nodeId === r.providerNodeId && n.platform === r.platform
      && n.roots?.some(root => root.rootId === r.rootId && root.path === r.rootPath)));
    const records = state.workspaces?.sessions || {};
    const sessions = Object.values(state.workspaces?.terminals || {}).filter(t => {
      const record = records[t.workspaceSessionId], resource = visible.find(r => r.id === t.resourceBindingId);
      return record && record.expiresAt > Date.now() && resource && executionRevision(resource) === record.target.revision;
    });
    return { sessions: model ? [] : sessions, machines: visible.map(r => ({
      id: `adc-machine:${r.id}`, kind: "local", provider: "adc", name: r.label,
      nodeId: `adc:${r.providerNodeId}`, resourceBindingId: r.id, rootPath: r.rootPath,
      description: "ADC 工作区，可直接使用文件和命令工具；无需先创建交互终端。",
      status: discovery.devices.find(n => n.nodeId === r.providerNodeId)?.online ? "online" : "offline"
    })), nodes: visible.map(r => ({ nodeId: `adc:${r.providerNodeId}`,
      label: r.label, provider: "adc", resourceBindingId: r.id,
      status: discovery.devices.find(n => n.nodeId === r.providerNodeId)?.online ? "online" : "offline" })) };
  }
  return Object.freeze({
    enabled, inventory,
    async deviceSummary(call) {
      // A personal chat may describe its own current connection. Never return
      // IDs, paths, terminals or a new execution target from this lookup.
      if (!enabled || call.target || call.principal?.kind !== "user" || call.principal.contentScope
        || call.policy?.allowedTerminalSessionIds?.length || !await canReadDeviceSummary?.(call)) return undefined;
      const state = await connection.read(call);
      if (!state.connection) return { status: "not_connected" };
      let discovered;
      try { discovered = await connection.discover(call); }
      catch {
        call.signal?.throwIfCancelled?.();
        return { status: "unavailable" };
      }
      const current = await connection.read(call);
      if (!await canReadDeviceSummary(call) || (current.generation ?? 1) !== (state.generation ?? 1)
        || !current.connection) return { status: "unavailable" };
      const devices = [...new Map(discovered.devices.map(device => [device.nodeId, device])).values()];
      return { status: "connected", total: devices.length, online: devices.filter(device => device.online === true).length };
    },
    isSession: id => String(id).startsWith("adc-terminal-"),
    async open(call, input) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(k => !["resourceBindingId", "mode", "terminal"].includes(k))
        || !["read-only", "read-write"].includes(input.mode) || typeof input.terminal !== "boolean")
        denied("adc_workspace_input_invalid");
      const { target, resource } = await binding(call, input.resourceBindingId);
      let result;
      try {
        result = await connection.workspace(call, "open", { nodeId: target.providerNodeId,
          rootId: target.rootId, mode: input.mode, terminal: input.terminal, ttlSeconds: 3600 });
      } catch (error) {
        if ((error.statusCode ?? error.status) === 403 && error.error?.code === "denied"
          && error.error.message === "Workspace requires a user-bound OAuth connection with adc:workspace.")
          throw resourceError("adc_workspace_reauthorization_required", 403);
        const offline = workspaceTransportOffline(error);
        if (!workspaceEndpointMissing(error) && !offline) throw error;
        if (input.terminal) {
          if (offline) throw error;
          throw Object.assign(resourceError("adc_workspace_upgrade_required", 422),
            { message: "当前 ADC 服务尚未提供交互终端，文件浏览与文本编辑可使用原生文件工具。" });
        }
        // Workspace has a separate long-lived socket. A connected device can
        // still serve its authorized file tools while that socket is down.
        const record = await fileTools.open(call, target, resource, { requireOnline: offline, mode: input.mode });
        await change(call, (workspaces, state) => {
          if ((state.generation ?? 1) !== target.connectionGeneration) denied("adc_connection_generation_changed");
          if (Object.values(workspaces.sessions).filter(s => s.expiresAt > Date.now()).length >= 16)
            denied("adc_workspace_quota");
          workspaces.sessions[record.id] = record;
        });
        return fileSession(record);
      }
      const session = result.session, expiresAt = Date.parse(session?.expiresAt);
      if (!session || !identity(session.sessionId) || session.nodeId !== target.providerNodeId
        || session.rootId !== target.rootId || session.mode !== input.mode || session.terminal !== input.terminal
        || !session.generation || !Number.isFinite(expiresAt) || expiresAt <= Date.now())
        denied("adc_workspace_response_invalid");
      const record = { id: session.sessionId, target, rootPath: resource.rootPath, label: resource.label,
        mode: input.mode, terminal: input.terminal, generation: session.generation, expiresAt };
      await change(call, (workspaces, state) => {
        if ((state.generation ?? 1) !== target.connectionGeneration) denied("adc_connection_generation_changed");
        workspaces.sessions[record.id] = record;
      });
      return { origin: connection.origin, ...result, metadata: publicSession(record) };
    },
    async list(call) {
      if (!enabled) return { enabled: false, sessions: [], terminals: [] };
      await human(call);
      const state = await connection.read(call), listed = await inventory(call);
      return { enabled: true, origin: connection.origin,
        sessions: Object.values(state.workspaces?.sessions || {}).filter(r => r.expiresAt > Date.now()
          && r.target.connectionGeneration === (state.generation ?? 1)).map(publicSession), terminals: listed.sessions };
    },
    async consent(call, input) {
      if (Object.keys(input).some(k => !["resourceBindingId", "mode", "terminal"].includes(k))
        || !["read-only", "read-write"].includes(input.mode) || typeof input.terminal !== "boolean") denied("adc_workspace_input_invalid");
      const { target, resource } = await binding(call, input.resourceBindingId);
      const result = await connection.workspace(call, "consent", { nodeId: target.providerNodeId,
        rootId: target.rootId, mode: input.mode, terminal: input.terminal });
      if (!identity(result.consentId) || new URL(result.consentUrl).origin !== connection.origin) denied("adc_workspace_response_invalid");
      await change(call, (workspaces, state) => {
        if ((state.generation ?? 1) !== target.connectionGeneration) denied("adc_connection_generation_changed");
        workspaces.consents = Object.fromEntries(Object.entries(workspaces.consents).filter(([, c]) => c.expiresAt > Date.now()));
        if (Object.keys(workspaces.consents).length >= 16) denied("adc_workspace_quota");
        workspaces.consents[result.consentId] = { target, rootPath: resource.rootPath, label: resource.label,
           mode: input.mode, terminal: input.terminal,
           expiresAt: Number.isFinite(Date.parse(result.expiresAt)) ? Date.parse(result.expiresAt) : Date.now() + 300_000 };
      });
      return result;
    },
    async exchange(call, consentId) {
      await human(call);
      const state = await connection.read(call);
      const previous = Object.values(state.workspaces?.sessions || {}).find(record => record.consentId === consentId);
      if (previous) return this.ticket(call, previous.id);
      const pending = state.workspaces?.consents?.[consentId];
      if (!pending || pending.expiresAt <= Date.now()) denied("adc_workspace_consent_expired");
      await binding(call, pending.target.resourceBindingId, pending.target);
       let result;
       try { result = await connection.workspace(call, "exchange", { consentId }); }
       catch (error) {
         const reason = error.error?.details?.reason;
         if (["pending", "denied", "expired", "identity_changed"].some(s => reason === `adc_workspace_consent_${s}`))
           throw resourceError(reason, 403);
         throw error;
       }
      const session = result.session;
      if (session.nodeId !== pending.target.providerNodeId || session.rootId !== pending.target.rootId
        || session.mode !== pending.mode || session.terminal !== pending.terminal || !session.generation) denied("adc_workspace_response_invalid");
      await change(call, (workspaces, state) => {
        if ((state.generation ?? 1) !== pending.target.connectionGeneration) denied("adc_connection_generation_changed");
        delete workspaces.consents[consentId];
        workspaces.sessions[session.sessionId] = { ...pending, consentId, id: session.sessionId,
          generation: session.generation, expiresAt: Date.parse(session.expiresAt) };
      });
      return { origin: connection.origin, ...result, metadata: publicSession({ ...pending, id: session.sessionId,
        generation: session.generation, expiresAt: Date.parse(session.expiresAt) }) };
    },
    async ticket(call, id) {
      const record = await readSession(call, id);
      if (record.transport === "file-tools") return fileSession(record);
      const result = await connection.workspace(call, "ticket", { sessionId: id });
      if (result.session.generation !== record.generation) denied("adc_workspace_generation_changed");
      return { origin: connection.origin, ...result, metadata: publicSession(record) };
    },
    async file(call, id, input) {
      const record = await readSession(call, id);
      if (record.transport !== "file-tools") denied("adc_file_transport_invalid");
      return fileTools.request(call, record, input);
    },
    async registerTerminal(call, id, input) {
      const record = await readSession(call, id);
      if (!record.terminal || record.mode !== "read-write" || !identity(input.terminalId)
        || typeof input.generation !== "string" || input.generation.length < 16 || input.generation.length > 128
        || typeof input.cwd !== "string"
        || input.cwd.includes("\\") || input.cwd.split("/").some(p => p === ".." || p === ".")
        || input.cwd.startsWith("/")) denied("adc_terminal_reference_invalid");
      return change(call, workspaces => {
        const existing = Object.values(workspaces.terminals).find(t => t.workspaceSessionId === id);
        if (existing) {
          if (existing.terminalId !== input.terminalId) denied("adc_workspace_terminal_quota");
          return existing;
        }
        const terminalId = `adc-terminal-${randomBytes(16).toString("hex")}`;
        const terminal = { id: terminalId, provider: "adc", type: "local", active: true,
          workspaceSessionId: id, terminalId: input.terminalId, generation: input.generation, workspaceGeneration: record.generation,
          resourceBindingId: record.target.resourceBindingId, target: record.target,
          nodeId: `adc:${record.target.providerNodeId}`, nodeLabel: record.label,
          rootPath: record.rootPath, cwd: `${record.rootPath.replace(/\/$/, "")}/${input.cwd}`.replace(/\/$/, "") || "/",
          created_at: Date.now(), last_activity: Date.now() };
        workspaces.terminals[terminalId] = terminal;
        return terminal;
      });
    },
    async getTerminal(call, id) {
      await human(call);
      const terminal = (await connection.read(call)).workspaces?.terminals?.[id];
      if (!terminal) denied("adc_terminal_not_found");
      await readSession(call, terminal.workspaceSessionId);
      return terminal;
    },
    async close(call, id) {
      await human(call);
      // Closing still works after a local resource was disabled or drained.
      const record = (await connection.read(call)).workspaces?.sessions?.[id];
      if (!record) return { closed: true };
      if (record.transport !== "file-tools") await connection.workspace(call, "close", { sessionId: id });
      await change(call, workspaces => {
        delete workspaces.sessions[id];
        workspaces.terminals = Object.fromEntries(Object.entries(workspaces.terminals).filter(([, t]) => t.workspaceSessionId !== id));
      });
      return { closed: true };
    }
  });
}
