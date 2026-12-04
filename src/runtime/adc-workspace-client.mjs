import { createWorkspaceConnection } from "./adc-workspace-sdk.mjs";
import { createRequestSignal } from "../../packages/runtime-client/src/request-signal.mjs";
import { adcErrorMessage } from "./adc-error-message.mjs";

/** SDK transport shared by desktop and mobile. Callers provide the Runtime URL
 * and identity; OAuth tokens remain on the Runtime. */
export function createAdcWorkspaceBrowser({ runtimeBaseUrl, fetchImpl = globalThis.fetch,
  WebSocketImpl = globalThis.WebSocket, identity = () => "", sdkFactory = createWorkspaceConnection,
  onSessionClosed = () => {} } = {}) {
  const snapshot = identity(), connections = new Set(), sessions = new Map(), sessionOwners = new Map(), consumers = new Map();
  let disposed = false;
  const terminalCreations = new Map();
  const assert = () => { if (disposed || identity() !== snapshot) { dispose(); throw new Error("账户或 ADC 连接已变化，请重新打开目录。"); } };
  async function api(path, body, method = body === undefined ? "GET" : "POST") {
    assert();
    const timeout = createRequestSignal(undefined, 45_000);
    try {
    const response = await fetchImpl(`${runtimeBaseUrl.replace(/\/$/, "")}${path}`, { method,
      credentials: "include", redirect: "error", headers: { "content-type": "application/json" },
      signal: timeout.signal, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const value = await response.json().catch(() => ({})); assert();
    if (!response.ok) throw Object.assign(new Error(adcErrorMessage({ ...value, status: response.status })), {
      status: response.status, code: value.code || value.error?.details?.reason || value.error?.code
    });
    return value;
    } finally { timeout.dispose(); }
  }
  function fileToolConnection(value) {
    let closed = false;
    const listeners = new Set();
    const check = () => { assert(); if (closed) throw new Error("文件连接已关闭，请重新打开目录。"); };
    const request = async input => {
      check();
      const result = await api(`/v1/adc-workspaces/sessions/${encodeURIComponent(value.metadata.id)}/files`, input);
      check();
      return result;
    };
    return {
      feature: { maxFileChunkBytes: 1048576 },
      connect: async () => check(),
      list: (path, options = {}) => request({ operation: "list", path, ...options }),
      readText: (path, maxBytes) => request({ operation: "read", path, maxBytes }),
      writeText: (path, content, { ifMatch, createOnly = false } = {}) => {
        if (createOnly) throw new Error("此文本编辑连接仅支持保存已有文件。");
        return request({ operation: "write", path, content, version: ifMatch });
      },
      onClose(listener) { listeners.add(listener); return () => listeners.delete(listener); },
      close() { if (closed) return; closed = true; for (const listener of listeners) listener(); listeners.clear(); }
    };
  }
  async function attach(value) {
    assert();
    const connection = value.metadata?.transport === "file-tools" ? fileToolConnection(value) : sdkFactory(value.origin, { session: value.session, ticket: value.ticket,
      protocol: value.protocol, websocketPath: value.websocketPath }, WebSocketImpl);
    connections.add(connection);
    sessionOwners.set(value.session.sessionId, connection);
    connection.onClose(() => {
      if (sessionOwners.get(value.session.sessionId) === connection) {
        sessions.delete(value.session.sessionId); sessionOwners.delete(value.session.sessionId);
      }
      connections.delete(connection);
    });
    try { await connection.connect(); assert(); return { connection, metadata: value.metadata }; }
    catch (error) { connection.close(); connections.delete(connection); throw error; }
  }
  function dispose() { disposed = true; for (const connection of connections) connection.close(); connections.clear(); sessions.clear(); sessionOwners.clear(); consumers.clear(); }
  return {
    api, dispose, assert,
    retain(id, kind = "files") {
      assert();
      const owner = { kind };
      if (!consumers.has(id)) consumers.set(id, new Set());
      consumers.get(id).add(owner);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        consumers.get(id)?.delete(owner);
        if (!consumers.get(id)?.size) {
          consumers.delete(id);
          const connection = sessionOwners.get(id);
          connection?.close();
          const pending = sessions.get(id);
          if (!connection) pending?.then(opened => { if (!consumers.has(id)) opened.connection.close(); }).catch(() => {});
          sessions.delete(id);
        }
      };
    },
    consumers: id => [...(consumers.get(id) || [])].map(c => c.kind),
    async open(input) {
      assert();
      if (sessions.size >= 16) throw new Error("请先关闭一些 ADC 工作区。");
      const value = await api("/v1/adc-workspaces/sessions", input);
      const promise = attach(value); sessions.set(value.session.sessionId, promise);
      try { return await promise; }
      catch (error) { sessions.delete(value.session.sessionId); throw error; }
    },
    consent: input => api("/v1/adc-workspaces/consents", input),
    async exchange(consentId) {
      const value = await api(`/v1/adc-workspaces/consents/${encodeURIComponent(consentId)}/exchange`, {});
      const promise = attach(value); sessions.set(value.session.sessionId, promise);
      try { return await promise; } catch (error) { sessions.delete(value.session.sessionId); throw error; }
    },
    async ticket(id) {
      assert();
      if (!sessions.has(id)) {
        if (sessions.size >= 16) throw new Error("请先关闭一些 ADC 工作区。");
        const promise = api(`/v1/adc-workspaces/sessions/${encodeURIComponent(id)}/ticket`, {}).then(attach);
        sessions.set(id, promise);
        promise.catch(() => { if (sessions.get(id) === promise) sessions.delete(id); });
      }
      return sessions.get(id);
    },
    async reuse(resourceBindingId, { mode = "read-only", terminal = false } = {}) {
      const listed = await api("/v1/adc-workspaces");
      const occupied = new Set((listed.terminals || []).map(t => t.workspaceSessionId));
      const candidates = (listed.sessions || []).filter(s => s.resourceBindingId === resourceBindingId
        && Number(s.expiresAt) > Date.now() && (mode === "read-only" || s.mode === "read-write")
        && (terminal ? s.terminal && !occupied.has(s.id) : !s.terminal));
      for (const candidate of candidates) {
        // ticket revalidates server authority, expiry and device generation.
        // A cached live connection already belongs to this identity snapshot.
        try { return await this.ticket(candidate.id); }
        catch (error) { if (![403, 404, 409].includes(error.status)) throw error; }
      }
      return null;
    },
    async close(id) {
      const value = await api(`/v1/adc-workspaces/sessions/${encodeURIComponent(id)}`, undefined, "DELETE");
      const pending = sessions.get(id);
      sessionOwners.get(id)?.close();
      pending?.then(opened => opened.connection.close()).catch(() => {});
      sessions.delete(id); consumers.delete(id); onSessionClosed(id); return value;
    },
    createTerminal(workspace, options = {}) {
      assert();
      const id = workspace.metadata.id, fingerprint = JSON.stringify(options);
      const existing = terminalCreations.get(id);
      if (existing) {
        if (existing.fingerprint !== fingerprint) throw new Error("正在此目录创建终端，请稍候。");
        return existing.promise;
      }
      const promise = (async () => {
      const terminal = await workspace.connection.createTerminal(options); assert();
      try {
        return (await api(`/v1/adc-workspaces/sessions/${workspace.metadata.id}/terminals`, {
          terminalId: terminal.terminalId, generation: terminal.generation || workspace.metadata.generation, cwd: options.cwd || ""
        })).session;
      } catch (error) {
        await workspace.connection.closeTerminal(terminal.terminalId).catch(() => {}); throw error;
      } })();
      terminalCreations.set(id, { fingerprint, promise });
      promise.finally(() => { if (terminalCreations.get(id)?.promise === promise) terminalCreations.delete(id); }).catch(() => {});
      return promise;
    },
    connectTerminal(session, columns = 80, rows = 24, afterSequence = 0) {
      let connection, disposed = false, connected = false, inputUncertain = false, sequence = afterSequence, buffered = [], bufferedBytes = 0;
      let dataHandler, errorHandler = () => {}, closeHandler = () => {};
      const release = this.retain(session.workspaceSessionId, "terminal");
      const decoder = new TextDecoder();
      let inputTail = Promise.resolve(), ws;
      const listeners = [];
      const ready = (async () => {
        const opened = await this.ticket(session.workspaceSessionId);
        connection = opened.connection;
        if (disposed) return;
        if (opened.metadata.generation !== session.workspaceGeneration) throw new Error("设备已重启，请重新创建终端。");
        listeners.push(connection.onClose(error => { connected = false; if (!disposed) { errorHandler(error); closeHandler(); } }));
        listeners.push(connection.onTerminalOutput(event => {
          if (disposed || event.terminalId !== session.terminalId || event.sequence <= sequence) return;
          sequence = event.sequence;
          const text = decoder.decode(event.data, { stream: true });
          if (dataHandler) dataHandler(text);
          else { buffered.push(text); bufferedBytes += text.length; if (bufferedBytes > 262144) { buffered.shift(); bufferedBytes = buffered.reduce((n, s) => n + s.length, 0); } }
        }));
        listeners.push(connection.onTerminalExit(event => { if (event.terminalId === session.terminalId && !disposed) { connected = false; closeHandler(); } }));
        const replay = await connection.attachTerminal(session.terminalId, afterSequence);
        if (replay?.generation !== session.generation) throw new Error("终端后端已重启，请重新创建终端。");
        if (replay?.outputGap) {
          const notice = "\r\n[断线期间部分输出已超出回放范围]\r\n";
          if (dataHandler) dataHandler(notice); else buffered.push(notice);
        }
        await connection.resizeTerminal(session.terminalId, columns, rows);
        connected = true;
      })().catch(error => {
        for (const off of listeners.splice(0)) off();
        release();
        if (!disposed) errorHandler(error);
        throw error;
      });
      // Panel installs its rejection handler after connectTerminal returns.
      ready.catch(() => {});
      ws = { get readyState() { return !disposed && connected ? 1 : 3; } };
      return {
        transport: "adc", ready, ws, get lastSequence() { return sequence; },
        send(data) {
          if (disposed || !connected || inputUncertain) return;
          const bytes = new TextEncoder().encode(String(data));
          inputTail = inputTail.then(async () => {
            assert();
            if (disposed || inputUncertain || !connected) return;
            const limit = connection.feature.maxTerminalFrameBytes;
            for (let offset = 0; offset < bytes.length; offset += limit) {
              await connection.terminalInput(session.terminalId, bytes.subarray(offset, offset + limit));
            }
          }).catch(error => { inputUncertain = true; errorHandler(new Error(`输入结果尚未确认，请检查终端状态。${error.message}`)); });
        },
        resize(c, r) { if (connection && !disposed) void connection.resizeTerminal(session.terminalId, c, r).catch(errorHandler); },
        onData(handler) { dataHandler = handler; for (const text of buffered) handler(text); buffered = []; bufferedBytes = 0; },
        onError(handler) { errorHandler = handler; },
        onClose(handler) { closeHandler = handler; },
        dispose() { disposed = true; for (const off of listeners) off(); release(); }
      };
    }
  };
}
