import { afterEach, describe, expect, it, vi } from "vitest";
import { createAdcWorkspaceService } from "../apps/runtime/src/adc-workspace-service.mjs";
import { createAdcWorkspaceHttpHandler } from "../apps/runtime/src/adc-workspace-http-handler.mjs";
import { createAdcWorkspaceBrowser } from "../src/runtime/adc-workspace-client.mjs";
import { createAdcFileProvider } from "../src/runtime/adc-file-provider.mjs";
import { adcHash } from "../apps/runtime/src/adc-invocation-store.mjs";
import { filePreviews, openFilePreview } from "../extensions/dev.tools/file-preview.js";

afterEach(() => { filePreviews.clear(); delete window.zion; });
const fileHash = content => `sha256:${adcHash(content)}`;

function fixture({ writable = false } = {}) {
  const call = { principal: { kind: "account", user: { id: "alice" }, space: { id: "personal" } } };
  const target = { provider: "adc", resourceBindingId: "erb_files", providerNodeId: "node_device",
    rootId: "root_workspace", connectionGeneration: 1, revision: 1 };
  const resource = { ...target, id: target.resourceBindingId, rootPath: "/workspace", platform: "linux", state: "active" };
  let generation = 1, authorized = true, afterDispatch = () => {}, corrupted = false;
  const state = { generation: 1, connection: {}, workspaces: { sessions: {}, terminals: {}, consents: {} } };
  let content = "hello from device";
  const names = ["file.list", "file.read", ...(writable ? ["file.write"] : [])];
  const discovery = { accountId: "account", tools: names.map(name => ({ name })),
    devices: [{ nodeId: target.providerNodeId, online: true, platform: "linux",
      roots: [{ rootId: target.rootId, path: resource.rootPath, writable }],
      tools: names.map(name => ({ name, version: "0.2.0" })) }] };
  const authorize = async () => {
    if (!authorized) throw Object.assign(new Error("authorization revoked"), { statusCode: 403 });
    if (generation !== 1) throw Object.assign(new Error("connection changed"), { statusCode: 409 });
    return { target, binding: resource, discovery };
  };
  const invoke = vi.fn(async input => {
    if (input.tool === "file.write" && !input.idempotencyKey) throw new Error("idempotencyKey is required for side-effecting tools");
    if (input.tool === "file.write" && input.args.expectedHash !== fileHash(content))
      return { invocationId: input.invocationId, status: "failed", error: { code: "conflict", message: "resource version changed" } };
    if (input.tool === "file.write") content = input.args.content;
    const output = input.tool === "file.list" ? { entries: ["docs/", "README.md"], truncated: false }
      : input.tool === "file.write" ? { bytesWritten: Buffer.byteLength(content), created: false }
      : { content, contentHash: fileHash(content), bytes: Buffer.byteLength(content), truncated: false };
    const result = { invocationId: input.invocationId, status: "succeeded", output,
      receipt: { invocationId: input.invocationId, nodeId: target.providerNodeId, tool: input.tool,
        argsHash: `sha256:${adcHash(input.args)}`, terminalStatus: "succeeded", receiptId: "receipt" } };
    afterDispatch();
    if (corrupted) result.receipt.nodeId = "another-device";
    return result;
  });
  const workspace = vi.fn(async () => { throw Object.assign(new Error("control plane returned HTTP 404"),
    { statusCode: 404, error: { code: "internal" } }); });
  const connection = { origin: "https://adc.test", workspace, read: async () => ({ ...state, generation }),
    mutate: async (_call, operation) => operation({ read: async () => ({ ...state, generation }),
      write: async next => Object.assign(state, next) }),
    discover: async () => discovery,
    normalizeArgs: (_tool, args) => ({ args, argsHash: `sha256:${adcHash(args)}` }),
    withTransport: async (_call, fn) => fn({ invoke }) };
  const service = createAdcWorkspaceService({ enabled: true, connection,
    authorize, store: { get: async () => resource, list: async () => [resource] },
    router: { resolveTarget: async () => (await authorize()).target, resolveContext: authorize } });
  const handler = createAdcWorkspaceHttpHandler({ service });
  const browser = createAdcWorkspaceBrowser({ runtimeBaseUrl: "https://runtime.test",
    sdkFactory: () => { throw new Error("Unsupported WebSocket must not be opened"); },
    fetchImpl: async (url, init = {}) => {
      let response, status;
      const request = { url: String(url), method: init.method, zionPrincipal: call.principal,
        headers: {}, async *[Symbol.asyncIterator]() { if (init.body) yield Buffer.from(init.body); } };
      try {
        await handler(request, { writeHead(code) { status = code; }, end(body) { response = body; } });
        return new Response(response, { status, headers: { "content-type": "application/json" } });
      } catch (error) { return Response.json({ error: error.message, code: error.code }, { status: error.statusCode || error.status || 500 }); }
    } });
  return { browser, service, call, target, invoke, workspace, state,
    setOnline(value) { discovery.devices[0].online = value; },
    setContent(value) { content = value; },
    removeWriteGrant() { discovery.tools = discovery.tools.filter(tool => tool.name !== "file.write"); },
    readOnlyRoot() { discovery.devices[0].roots[0].writable = false; },
    oldWriteTool() { discovery.devices[0].tools.find(tool => tool.name === "file.write").version = "0.1.0"; },
    removeFileRead() { discovery.tools = discovery.tools.filter(tool => tool.name !== "file.read"); },
    revokeAfterDispatch() { afterDispatch = () => { authorized = false; }; },
    replace() { generation++; }, corrupt() { corrupted = true; } };
}

describe("file opening on ADC services without Workspace endpoints", () => {
  it("opens the original file provider and reads without terminal creation or WebSocket", async () => {
    const f = fixture();
    const opened = await f.browser.open({ resourceBindingId: f.target.resourceBindingId, mode: "read-only", terminal: false });
    const provider = createAdcFileProvider(opened.metadata, `adc:${opened.metadata.id}`, { browser: f.browser });
    const [root] = await provider.listRoots(), page = await provider.listChildren(root);
    expect(page.children.map(n => [n.name, n.kind])).toEqual([["docs", "directory"], ["README.md", "file"]]);
    expect(await provider.readFile(page.children[1])).toMatchObject({ kind: "text", content: "hello from device", writable: false });
    expect(f.state.workspaces.terminals).toEqual({});
    expect(f.invoke.mock.calls.map(([input]) => input.tool)).toEqual(["file.list", "file.read"]);
    await expect(provider.writeFile(page.children[1], "changed", { version: "v" })).rejects.toThrow("只读");
    provider.dispose();
    await f.browser.close(opened.metadata.id);
    expect(f.workspace).toHaveBeenCalledTimes(1);
    f.browser.dispose();
  });
  it.each(["authorization", "receipt", "connection"])("withholds file bytes after %s changes", async change => {
    const f = fixture();
    const opened = await f.service.open(f.call, { resourceBindingId: f.target.resourceBindingId, mode: "read-only", terminal: false });
    if (change === "authorization") f.revokeAfterDispatch();
    if (change === "receipt") f.corrupt();
    if (change === "connection") f.replace();
    await expect(f.service.file(f.call, opened.metadata.id, { operation: "read", path: "README.md" })).rejects.toThrow();
    if (change === "connection") expect(f.invoke).not.toHaveBeenCalled();
    f.browser.dispose();
  });
  it("never falls back after authorization denial and never accepts traversal", async () => {
    const f = fixture(), input = { resourceBindingId: f.target.resourceBindingId, mode: "read-only", terminal: false };
    f.workspace.mockRejectedValueOnce(Object.assign(new Error("denied"), { status: 403, error: { code: "denied" } }));
    await expect(f.service.open(f.call, input)).rejects.toThrow("denied");
    expect(f.invoke).not.toHaveBeenCalled();
    const opened = await f.service.open(f.call, input);
    for (const path of ["../secret", "/etc/passwd", "docs/../secret", "docs\\secret", "docs//secret"])
      await expect(f.service.file(f.call, opened.metadata.id, { operation: "read", path })).rejects.toThrow("路径");
    expect(f.invoke).not.toHaveBeenCalled();
    f.browser.dispose();
  });
  it("keeps native terminal and safe write requirements explicit", async () => {
    const f = fixture();
    await expect(f.service.open(f.call, { resourceBindingId: f.target.resourceBindingId, terminal: true, mode: "read-write" }))
      .rejects.toMatchObject({ code: "adc_workspace_upgrade_required" });
    await expect(f.service.open(f.call, { resourceBindingId: f.target.resourceBindingId, terminal: false, mode: "read-write" }))
      .rejects.toMatchObject({ code: "adc_file_write_unavailable" });
    expect(f.state.workspaces.sessions).toEqual({});
    f.browser.dispose();
  });
  it("reads and reopens an online device through its file tools when the independent Workspace socket is offline", async () => {
    const f = fixture();
    f.workspace.mockRejectedValue(Object.assign(new Error("Device Workspace is offline."), {
      statusCode: 503, error: { code: "offline", message: "Device Workspace is offline.", retryable: true }
    }));
    const opened = await f.browser.open({ resourceBindingId: f.target.resourceBindingId, mode: "read-only", terminal: false });
    expect(opened.metadata.transport).toBe("file-tools");
    const provider = createAdcFileProvider(opened.metadata, `adc:${opened.metadata.id}`, { browser: f.browser });
    const file = { name: "README.md", path: "/workspace/README.md" };
    expect(await provider.readFile(file)).toMatchObject({ kind: "text", content: "hello from device" });
    provider.dispose();
    // Refreshing a page can attach a fresh connection to the saved session.
    const reused = await f.browser.reuse(f.target.resourceBindingId);
    const again = createAdcFileProvider(reused.metadata, `adc:${reused.metadata.id}`, { browser: f.browser });
    expect(await again.readFile(file)).toMatchObject({ content: "hello from device" });
    expect(f.workspace).toHaveBeenCalledTimes(1);
    expect(f.invoke.mock.calls.map(([input]) => input.tool)).toEqual(["file.read", "file.read"]);
    expect(f.state.workspaces.terminals).toEqual({});
    again.dispose();
    f.browser.dispose();
  });
  it.each(["device-offline", "missing-file-grant", "terminal", "editing", "wrong-error"])(
    "does not substitute a file connection for %s", async scenario => {
      const f = fixture();
      const offline = Object.assign(new Error("Device Workspace is offline."), {
        statusCode: 503, error: { code: "offline", message: "Device Workspace is offline." }
      });
      f.workspace.mockRejectedValue(scenario === "wrong-error"
        ? Object.assign(new Error("Device unavailable"), { statusCode: 503, error: { code: "internal" } }) : offline);
      if (scenario === "device-offline") f.setOnline(false);
      if (scenario === "missing-file-grant") f.removeFileRead();
      await expect(f.service.open(f.call, { resourceBindingId: f.target.resourceBindingId,
        mode: scenario === "editing" || scenario === "terminal" ? "read-write" : "read-only",
        terminal: scenario === "terminal" })).rejects.toThrow();
      expect(f.state.workspaces.sessions).toEqual({});
      expect(f.invoke).not.toHaveBeenCalled();
      f.browser.dispose();
    });
  it.each(["missing-endpoint", "workspace-offline"])(
    "edits from the preview button, saves with expectedHash and retains a conflicting draft when %s", async scenario => {
      const f = fixture({ writable: true }), items = new Map(), providers = new Map();
      if (scenario === "workspace-offline") f.workspace.mockRejectedValue(Object.assign(new Error("Device Workspace is offline."), {
        statusCode: 503, error: { code: "offline", message: "Device Workspace is offline." }
      }));
      window.zion = { inspector: {
        open(item) { items.set(item.id, item); },
        update(id, item) { if (!items.has(id)) return false; items.set(id, item); return true; },
        getItems: () => [...items.values()]
      } };
      const openWorkspace = async (resourceBindingId, { mode }) => {
        const opened = await f.browser.open({ resourceBindingId, mode, terminal: false });
        providers.set(`adc:${opened.metadata.id}`, createAdcFileProvider(opened.metadata, "", { browser: f.browser }));
        return opened;
      };
      const opened = await openWorkspace(f.target.resourceBindingId, { mode: "read-only" });
      const provider = providers.get(`adc:${opened.metadata.id}`);
      const [root] = await provider.listRoots(), { children } = await provider.listChildren(root);
      const id = await openFilePreview(children[1], {
        providerFor: source => providers.get(source), openWorkspace,
        assert: () => f.browser.assert(), languageFromFilename: () => "markdown"
      });
      expect(items.get(id).editable).toBe(false);
      await items.get(id).actions.find(action => action.id === "edit").run();
      expect(items.get(id).editable).toBe(true);
      const originalVersion = fileHash("hello from device");
      // Exercise the HTTP endpoint beyond its old 64 KB limit.
      const draft = "已修改的文本\n".repeat(6000);
      items.get(id).onChange(draft);
      await items.get(id).onSave();
      expect(filePreviews.get(id).dirty).toBe(false);
      const write = f.invoke.mock.calls.map(([input]) => input).find(input => input.tool === "file.write");
      expect(write.args).toEqual({ rootId: f.target.rootId, path: "README.md", content: draft, expectedHash: originalVersion });
      expect(write.idempotencyKey).toBe(write.invocationId);
      expect(filePreviews.get(id).file.version).toBe(fileHash(draft));
      items.get(id).onChange("next draft"); f.setContent("external content");
      await items.get(id).onSave();
      expect(filePreviews.get(id)).toMatchObject({ dirty: true, conflict: true, file: { content: "next draft" } });
      await items.get(id).actions.find(action => action.id === "compare").run();
      expect(items.get(`${id}:comparison`).file.content).toBe("external content");
      items.get(id).actions.find(action => action.id === "use-version").run();
      await items.get(id).onSave();
      expect(filePreviews.get(id).dirty).toBe(false);
      expect(f.invoke.mock.calls.at(-1)[0].args.expectedHash).toBe(fileHash("external content"));
      expect(f.state.workspaces.terminals).toEqual({});
      for (const p of providers.values()) p.dispose();
      f.browser.dispose();
    });
  it.each(["removeWriteGrant", "readOnlyRoot", "oldWriteTool"])("rejects editing with %s", async change => {
    const f = fixture({ writable: true }); f[change]();
    await expect(f.service.open(f.call, { resourceBindingId: f.target.resourceBindingId, mode: "read-write", terminal: false }))
      .rejects.toThrow();
    expect(f.state.workspaces.sessions).toEqual({});
    expect(f.invoke).not.toHaveBeenCalled();
    f.browser.dispose();
  });
  it("rechecks write authority before dispatch and never permits writes on a read-only connection", async () => {
    const f = fixture({ writable: true });
    const input = { resourceBindingId: f.target.resourceBindingId, mode: "read-only", terminal: false };
    const read = await f.service.open(f.call, input);
    const write = { operation: "write", path: "README.md", content: "new", version: fileHash("hello from device") };
    await expect(f.service.file(f.call, read.metadata.id, write)).rejects.toMatchObject({ code: "adc_file_read_only" });
    const edit = await f.service.open(f.call, { ...input, mode: "read-write" });
    f.removeWriteGrant();
    await expect(f.service.file(f.call, edit.metadata.id, write)).rejects.toMatchObject({ code: "adc_file_write_unavailable" });
    expect(f.invoke).not.toHaveBeenCalled();
    f.browser.dispose();
  });
  it("keeps normalized or redacted native read content read-only despite a write grant", async () => {
    const f = fixture({ writable: true });
    const opened = await f.browser.open({ resourceBindingId: f.target.resourceBindingId, mode: "read-write", terminal: false });
    f.invoke.mockImplementationOnce(async input => ({ invocationId: input.invocationId, status: "succeeded",
      output: { content: "redacted", bytes: 8, contentHash: fileHash("original private content"), truncated: false },
      receipt: { invocationId: input.invocationId, nodeId: f.target.providerNodeId, tool: input.tool,
        argsHash: `sha256:${adcHash(input.args)}`, terminalStatus: "succeeded", receiptId: "receipt" } }));
    const provider = createAdcFileProvider(opened.metadata, "", { browser: f.browser });
    expect(await provider.readFile({ name: "README.md", path: "/workspace/README.md" }))
      .toMatchObject({ content: "redacted", writable: false });
    provider.dispose(); f.browser.dispose();
  });
});
