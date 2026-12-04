import { describe, it, expect, vi, afterEach } from "vitest";
import { mountTerminalManagerSidebarViewInto } from "../extensions/dev.terminal-manager/session-tools.js";
import { workbenchAdcConnection } from "../src/runtime/workbench-adc-connection.mjs";
import { finishWorkbenchAdcOAuthCallback } from "../src/runtime/workbench-adc-oauth-callback.mjs";
import { captureExecutionTarget, installExecutionSelector, selectExecutionResource } from "../src/runtime/workbench-execution-selection.js";
import { setAccountSession } from "../packages/account-ui/src/client";

const sdk = vi.hoisted(() => ({ connections: [] }));
vi.mock("../src/runtime/adc-workspace-sdk.mjs", () => ({
  createWorkspaceConnection: () => {
    const connection = { connect: vi.fn(async () => {}), close: vi.fn(), onClose: vi.fn(),
      createTerminal: vi.fn(async options => ({ terminalId: "pty_native", generation: "generation-1234567890", ...options })),
      closeTerminal: vi.fn(async () => {}) };
    sdk.connections.push(connection); return connection;
  }
}));
const cleanup = [];
afterEach(() => {
  cleanup.splice(0).reverse().forEach(dispose => dispose());
  document.body.replaceChildren(); localStorage.clear(); setAccountSession(null); vi.unstubAllGlobals(); delete window.zion;
  vi.restoreAllMocks(); sdk.connections = [];
});
function setup(fetcher, href = "http://127.0.0.1:18866/") {
  const values = new Map([["runtime.mode", "runtime"], ["runtime.baseUrl", "http://127.0.0.1:18866"]]);
  const listeners = new Map(), commands = new Map(), events = new Map();
  vi.stubGlobal("location", { href, origin: new URL(href).origin, assign: vi.fn() });
  vi.stubGlobal("history", { replaceState: vi.fn() });
  vi.stubGlobal("fetch", fetcher);
  window.zion = {
    state: { get: key => values.get(key), set(key, value) { values.set(key, value); (listeners.get(key) || []).forEach(fn => fn(value)); },
      onDidChange(key, fn) { if (!listeners.has(key)) listeners.set(key, new Set()); listeners.get(key).add(fn);
        return { dispose: () => listeners.get(key).delete(fn) }; } },
    commands: { registerCommand(id, action) { commands.set(id, action); return { dispose() { commands.delete(id); } }; },
      executeCommand: vi.fn(async (id, args) => commands.get(id)?.(args)) },
    sideBar: { registerView: vi.fn() }, bottomPanel: { registerView: vi.fn() }, activityBar: { registerItem: vi.fn() },
    events: {
      on(key, fn) { if (!events.has(key)) events.set(key, new Set()); events.get(key).add(fn);
        return { dispose: () => events.get(key).delete(fn) }; },
      emit: vi.fn((key, value) => (events.get(key) || []).forEach(fn => fn(value)))
    }, notification: { error: vi.fn(), show: vi.fn() }
  };
  cleanup.push(() => workbenchAdcConnection().invalidate());
  return { values, commands, zion: window.zion };
}
function mount() {
  const container = document.createElement("aside"); document.body.append(container);
  const mounted = mountTerminalManagerSidebarViewInto(container);
  cleanup.push(() => mounted.dispose());
  return { container, mounted };
}
const ok = result => Response.json(result);
const origin = "http://127.0.0.1:18987";
const disconnected = { connected: false, serviceOrigin: origin, generation: 1, devices: [], tasks: [] };
const connected = { ...disconnected, connected: true, accountId: "acct_alice", access: "My devices",
  devices: [{ nodeId: "node_mac", label: "My Mac", platform: "darwin", online: true,
    roots: [{ rootId: "root_a", path: "/project", writable: true }, { rootId: "root_b", path: "/archive", writable: false }] }] };
it("recovers historical file authority through the current account and the exact original device directory", async () => {
  const original = { id: "old", provider: "adc", state: "active", adcAccountId: "acct_alice",
    connectionGeneration: 1, providerNodeId: "node_mac", rootId: "root_a", rootPath: "/project", platform: "darwin" };
  const current = { ...original, id: "current", connectionGeneration: 4 };
  const fetcher = vi.fn(async url => String(url).endsWith("/adc/connection")
    ? ok({ ...connected, generation: 4 }) : ok({ resources: [original, current] }));
  setup(fetcher);
  expect(await workbenchAdcConnection().recoverFileResource("old")).toEqual(current);
  expect(fetcher.mock.calls.every(([, options]) => options.method === "GET"
    || JSON.parse(options.body).action === "status")).toBe(true);
});

it.each([
  { adcAccountId: "another-account" }, { providerNodeId: "another-device" }, { rootId: "another-root" },
  { rootPath: "/another-directory" }, { platform: "win32" }, { state: "disabled" }
])("rejects historical file recovery when original authority differs: %j", async patch => {
  const original = { id: "old", provider: "adc", state: "active", adcAccountId: "acct_alice",
    connectionGeneration: 1, providerNodeId: "node_mac", rootId: "root_a", rootPath: "/project", platform: "darwin", ...patch };
  const fetcher = vi.fn(async url => String(url).endsWith("/adc/connection")
    ? ok({ ...connected, generation: 4 }) : ok({ resources: [original] }));
  setup(fetcher);
  await expect(workbenchAdcConnection().recoverFileResource("old")).rejects.toThrow("已不在当前授权中");
  expect(fetcher.mock.calls.filter(([, options]) => options.method === "POST")
    .every(([, options]) => JSON.parse(options.body).action === "status")).toBe(true);
});
function response(url, options = {}, status = disconnected) {
  if (String(url).endsWith("/adc/connection")) return ok(status);
  if (String(url).endsWith("/execution-resources")) return ok({ enabled: true, resources: [] });
  if (String(url).endsWith("/machines")) return ok({ machines: [] });
  return ok({ sessions: [], terminals: [], nodes: [] });
}
function terminalFixture({ blocked = false, reauthorize = false } = {}) {
  let current = { ...connected, devices: [{ ...connected.devices[0],
    roots: connected.devices[0].roots.map(root => ({ ...root, writable: true })) }] };
  const calls = [], sessions = [], terminals = [];
  let count = 0, requestedRoot;
  const resources = current.devices[0].roots.map((r, i) => ({
    id: `erb_${String(i + 1).repeat(32)}`, provider: "adc", state: "active",
    adcAccountId: current.accountId, connectionGeneration: current.generation,
    providerNodeId: "node_mac", platform: "darwin", rootId: r.rootId, rootPath: r.path
  }));
  const { zion, values } = setup(async (url, options = {}) => {
    const path = new URL(url).pathname, body = JSON.parse(options.body || "{}");
    calls.push({ path, options, body });
    if (path.endsWith("/adc/connection")) return ok(body.action === "connect"
      ? { serviceOrigin: origin, authorizeUrl: `${origin}/api/auth/oauth2/authorize?state=adc_new_scope` }
      : current);
    if (path === "/v1/execution-resources") return ok({ resources });
    if (path.endsWith("/dry-run")) return ok({ admitted: true });
    if (path.endsWith("/machines")) return ok({ machines: [] });
    if (path.endsWith("/local-tools/sessions")) return ok({ sessions: terminals, nodes: [] });
    if (path === "/v1/adc-workspaces") return ok({ sessions, terminals });
    if (path === "/v1/adc-workspaces/sessions" && options.method === "POST") {
      if (reauthorize) return Response.json({ code: "adc_workspace_reauthorization_required" }, { status: 403 });
      if (blocked) return Response.json({ error: "adc_resource_grant_changed", code: "adc_resource_grant_changed" }, { status: 403 });
      requestedRoot = resources.find(r => r.id === body.resourceBindingId);
      count++;
      const metadata = { id: `wss_${count}`, resourceBindingId: requestedRoot.id, rootPath: requestedRoot.rootPath,
        mode: "read-write", terminal: true, expiresAt: Date.now() + 10000, generation: "generation-1234567890" };
      sessions.push(metadata);
      return ok({ origin, session: { sessionId: metadata.id }, ticket: "fixture-ticket", metadata });
    }
    if (path.endsWith("/terminals") && options.method === "POST") {
      const metadata = sessions.at(-1);
      const terminal = { id: `adc-terminal-${count}`, provider: "adc", type: "local", active: true,
        workspaceSessionId: metadata.id, resourceBindingId: metadata.resourceBindingId,
        nodeId: "adc:node_mac", rootPath: metadata.rootPath,
        cwd: metadata.rootPath + (body.cwd ? `/${body.cwd}` : ""), ...body };
      terminals.push(terminal); return ok({ session: terminal });
    }
    throw new Error(`Unexpected terminal fixture request: ${options.method || "GET"} ${path}`);
  });
  const popup = { closed: false, close: vi.fn() };
  vi.spyOn(window, "open").mockReturnValue(popup);
  return { zion, values, calls, terminals, popup, changeAccount() {
    current = { ...current, accountId: "acct_bob", generation: 2 };
  } };
}
describe("ADC through the Terminal Manager", () => {
  it("offers Zioon account login after disconnect and keeps the existing OAuth return flow", async () => {
    const calls = [];
    setup(async (url, options = {}) => {
      const body = JSON.parse(options.body || "{}"); calls.push(body);
      return body.action === "connect" ? ok({ serviceOrigin: origin,
        authorizeUrl: `${origin}/api/auth/oauth2/authorize?state=adc_shared_login` }) : response(url, options);
    }, "http://127.0.0.1:18866/?zionSession=shared-login");
    setAccountSession({ authenticated: true, mode: "accounts-v1",
      user: { id: "workbench-user", name: "Alice", email: "alice@example.test" },
      space: { id: "workbench-space", name: "Personal" }, scopes: ["runtime.read", "runtime.write"],
      membership: null, sessionId: "workbench-session", expiresAt: Date.now() + 60000 });
    const { container } = mount();
    const login = container.querySelector(".zion-terminal-manager-account button");
    expect(login.textContent).toBe("用 Zioon 账号登录");
    login.click();
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(
      `${origin}/api/auth/oauth2/authorize?state=adc_shared_login`));
    const request = calls.find(call => call.action === "connect");
    expect(request.redirectUri).toBe("http://127.0.0.1:18866/?zionSession=shared-login");
    expect(request).not.toHaveProperty("user");
    expect(request).not.toHaveProperty("email");
    expect(request).not.toHaveProperty("password");
  });
  it("updates the login entry when the Workbench account is signed out", async () => {
    setup(async (url, options) => response(url, options));
    const { container } = mount();
    setAccountSession({ authenticated: true, mode: "accounts-v1",
      user: { id: "workbench-user", name: "Alice", email: "alice@example.test" },
      space: { id: "workbench-space", name: "Personal" }, scopes: ["runtime.read"],
      membership: null, sessionId: "workbench-session", expiresAt: Date.now() + 60000 });
    expect(container.querySelector(".zion-terminal-manager-account button").textContent).toBe("用 Zioon 账号登录");
    setAccountSession(null);
    expect(container.querySelector(".zion-terminal-manager-account button").textContent).toBe("连接 ADC");
  });
  it("uses the directory menu to select or reset one chat without opening a terminal", async () => {
    setAccountSession({ user: { id: "alice" }, space: { id: "personal" }, scopes: [] });
    const { zion, values, calls } = terminalFixture();
    values.set("ui.editorTabs.activeSessionId", "chat-one");
    const selector = installExecutionSelector(zion); cleanup.push(() => selector.dispose());
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('[data-kind="machine"] .zion-terminal-manager-tree-main').click();
    const directory = () => [...container.querySelectorAll('[data-kind="workspace"]')]
      .find(row => row.querySelector(".zion-terminal-manager-tree-main").title === "/project");
    const more = () => directory().querySelector(".zion-terminal-manager-more").click();
    const action = label => [...directory().querySelectorAll("button")].find(b => b.textContent === label);
    expect(directory().textContent).toContain("project");
    expect(directory().textContent).not.toContain("/project");
    expect(directory().querySelector(".zion-terminal-manager-tree-main").title).toBe("/project");
    more(); action("用于这段对话").click();
    await vi.waitFor(() => expect(directory().textContent).toContain("当前对话"));
    expect(calls.filter(c => c.path.endsWith("/dry-run")).map(c => c.body)).toEqual([{ capability: "tools" }]);
    expect(captureExecutionTarget("chat-one")).toEqual({ resourceBindingId: `erb_${"1".repeat(32)}` });
    expect(captureExecutionTarget("chat-two")).toBeNull();
    await vi.waitFor(() => expect(action("恢复默认")).toBeUndefined());
    more(); action("恢复默认").click();
    await vi.waitFor(() => expect(captureExecutionTarget("chat-one")).toBeNull());
    expect(calls.some(c => c.path === "/v1/adc-workspaces/sessions")).toBe(false);
  });
  it("lets a missing directory be explicitly cleared from the same tree", async () => {
    setAccountSession({ user: { id: "alice" }, space: { id: "personal" }, scopes: [] });
    const { zion, values } = terminalFixture();
    values.set("ui.editorTabs.activeSessionId", "chat-one");
    const selector = installExecutionSelector(zion); cleanup.push(() => selector.dispose());
    selectExecutionResource({ id: `erb_${"e".repeat(32)}`, label: "missing" }, "chat-one");
    const { container } = mount();
    const unavailable = () => container.querySelector(".zion-terminal-manager-unavailable");
    await vi.waitFor(() => expect(unavailable().hidden).toBe(false));
    expect(captureExecutionTarget("chat-one")).toEqual({ resourceBindingId: `erb_${"e".repeat(32)}` });
    unavailable().querySelector("button").click();
    await vi.waitFor(() => expect(unavailable().hidden).toBe(true));
    expect(captureExecutionTarget("chat-one")).toBeNull();
  });
  it.each(["更换授权", "切换账号", "断开连接"])("confirms %s once and leaves cleanup to the connection service", async label => {
    const calls = [];
    const { zion } = setup(async (url, options = {}) => {
      const body = JSON.parse(options.body || "{}"); calls.push(body);
      if (body.action === "connect") return ok({ serviceOrigin: origin,
        authorizeUrl: `${origin}/api/auth/oauth2/authorize?state=adc_test` });
      if (body.action === "disconnect") return ok({ connected: false });
      return response(url, options, { ...connected, workspaceImpact: { terminals: 1, files: 1 } });
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-account.is-connected")).toBeTruthy());
    [...container.querySelectorAll(".zion-terminal-manager-account-menu button")].find(b => b.textContent === label).click();
    const action = label === "断开连接" ? "disconnect" : "connect";
    await vi.waitFor(() => expect(calls.some(c => c.action === action && c.closeWorkspaces === true && c.expectedGeneration === 1)).toBe(true));
    expect(confirm).toHaveBeenCalledOnce();
    expect(confirm.mock.calls[0][0]).toContain("关闭 1 个终端");
    expect(confirm.mock.calls[0][0]).toContain("断开文件连接");
    if (label === "切换账号") await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(expect.stringContaining("switch_account=1")));
    if (label === "断开连接") expect(location.assign).not.toHaveBeenCalled();
    expect(container.querySelector(".zion-terminal-manager-message").hidden).toBe(true);
    expect(zion.notification.show).not.toHaveBeenCalled();
  });
  it("does not send a replacement or disconnect command when the user cancels", async () => {
    const calls = [];
    const { zion } = setup(async (url, options = {}) => {
      calls.push(JSON.parse(options.body || "{}").action);
      return response(url, options, { ...connected, workspaceImpact: { terminals: 1, files: 0 } });
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-account.is-connected")).toBeTruthy());
    [...container.querySelectorAll(".zion-terminal-manager-account-menu button")].find(b => b.textContent === "断开连接").click();
    await vi.waitFor(() => expect(confirm).toHaveBeenCalledOnce());
    expect(calls).not.toContain("disconnect");
    expect(zion.notification.show).not.toHaveBeenCalled();
    expect(location.assign).not.toHaveBeenCalled();
  });
  it("creates from the global plus with zero PTYs, honors the selected directory and opens the panel", async () => {
    const { zion, values, calls, terminals } = terminalFixture();
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('.zion-terminal-manager-toolbar [aria-label="新建终端"]').click();
    const directory = container.querySelector('select[aria-label="目录"]');
    expect([...directory.options].map(o => o.textContent)).toEqual(["选择目录", "/project", "/archive"]);
    directory.value = directory.options[2].value; directory.dispatchEvent(new Event("change"));
    container.querySelector('.zion-terminal-manager-field input[placeholder="/"]').value = "/archive/subfolder";
    container.querySelector(".zion-terminal-manager-form .is-primary").click();
    await vi.waitFor(() => expect(terminals).toHaveLength(1));
    expect(calls.find(c => c.path === "/v1/adc-workspaces/sessions").body)
      .toEqual({ resourceBindingId: `erb_${"2".repeat(32)}`, mode: "read-write", terminal: true });
    expect(sdk.connections[0].createTerminal).toHaveBeenCalledWith({ cwd: "subfolder" });
    expect(values.get("terminal.activeSessionId")).toBe(terminals[0].id);
    await vi.waitFor(() => expect(zion.commands.executeCommand).toHaveBeenCalledWith("terminal.openPanel"));
    expect(calls.some(c => c.path.endsWith("/local-tools/sessions") && c.options.method === "POST")).toBe(false);
  });
  it("creates from the directory menu and opens that exact directory in the terminal", async () => {
    const { zion, calls, terminals } = terminalFixture();
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('[data-kind="machine"] .zion-terminal-manager-tree-main').click();
    [...container.querySelectorAll('[data-kind="workspace"]')].find(row => row.textContent.includes("project"))
      .querySelector(".zion-terminal-manager-more").click();
    [...container.querySelectorAll('[data-kind="workspace"] button')].find(b => b.textContent === "新建终端").click();
    await vi.waitFor(() => expect(terminals).toHaveLength(1));
    expect(calls.find(c => c.path === "/v1/adc-workspaces/sessions").body.resourceBindingId)
      .toBe(`erb_${"1".repeat(32)}`);
    expect(sdk.connections[0].createTerminal).toHaveBeenCalledWith({ cwd: "" });
    await vi.waitFor(() => expect(zion.commands.executeCommand).toHaveBeenCalledWith("terminal.openPanel"));
  });
  it("reports revoked ADC directory access without creating a terminal or falling back to legacy", async () => {
    const { calls, popup } = terminalFixture({ blocked: true });
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('.zion-terminal-manager-toolbar [aria-label="新建终端"]').click();
    const directory = container.querySelector('select[aria-label="目录"]');
    directory.value = directory.options[1].value; directory.dispatchEvent(new Event("change"));
    container.querySelector(".zion-terminal-manager-form .is-primary").click();
    await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-message").textContent).toContain("目录授权已变化"));
    expect(sdk.connections).toHaveLength(0);
    expect(popup.close).not.toHaveBeenCalled();
    expect(calls.some(c => c.path.endsWith("/rollout") || c.path.endsWith("/local-tools/sessions") && c.options.method === "POST")).toBe(false);
    expect(calls.some(c => c.body.action === "connect")).toBe(false);
    expect(location.assign).not.toHaveBeenCalled();
  });
  it("starts existing user OAuth when terminal creation encounters a legacy connection", async () => {
    const { calls, terminals } = terminalFixture({ reauthorize: true });
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('.zion-terminal-manager-toolbar [aria-label="新建终端"]').click();
    const directory = container.querySelector('select[aria-label="目录"]');
    directory.value = directory.options[1].value; directory.dispatchEvent(new Event("change"));
    container.querySelector(".zion-terminal-manager-form .is-primary").click();
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(
      `${origin}/api/auth/oauth2/authorize?state=adc_new_scope`));
    expect(calls.filter(c => c.path === "/v1/adc-workspaces/sessions")).toHaveLength(1);
    expect(calls.filter(c => c.body.action === "connect")).toHaveLength(1);
    expect(terminals).toEqual([]);
    expect(sdk.connections).toEqual([]);
    expect(container.querySelector(".zion-terminal-manager-message").textContent).not.toContain("终端已创建");
  });
  it("rejects a form opened under the previous ADC account without sending a creation request", async () => {
    const { calls, changeAccount } = terminalFixture();
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    container.querySelector('.zion-terminal-manager-toolbar [aria-label="新建终端"]').click();
    const directory = container.querySelector('select[aria-label="目录"]');
    directory.value = directory.options[1].value; directory.dispatchEvent(new Event("change"));
    changeAccount(); await workbenchAdcConnection().refresh();
    container.querySelector(".zion-terminal-manager-form .is-primary").click();
    await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-message").classList.contains("is-error")).toBe(true));
    expect(calls.some(c => c.path === "/v1/adc-workspaces/sessions" || c.path.endsWith("/local-tools/sessions") && c.options.method === "POST")).toBe(false);
  });
  it("finishes a callback and updates the manager without loading either ADC frontend plugin", async () => {
    const calls = [];
    const { values, zion } = setup(async (url, options) => {
      calls.push(JSON.parse(options.body || "{}")); return response(url, options, connected);
    }, "http://127.0.0.1:18866/?space=personal&zionSession=chat-one&code=test-code&state=adc_test&iss=issuer#editor");
    history.state = { zionSessionId: "chat-one", panelId: "panel-one" };
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(true);
    const { container } = mount();
    await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-account.is-connected")).toBeTruthy());
    expect(container.querySelector(".zion-terminal-manager-account button").hidden).toBe(true);
    expect(values.get("adc.connection").connected).toBe(true);
    expect(zion.notification.error).not.toHaveBeenCalled();
    expect(calls[0]).toEqual({ action: "finish", code: "test-code", state: "adc_test" });
    expect(history.replaceState).toHaveBeenCalledWith(history.state, "",
      "http://127.0.0.1:18866/?space=personal&zionSession=chat-one#editor");
  });
  it("exchanges a callback once across repeated core startup calls", async () => {
    const calls = [];
    setup(async (url, options) => {
      calls.push(JSON.parse(options.body || "{}")); return response(url, options, connected);
    }, "http://127.0.0.1:18866/?code=test-code&state=adc_test");
    const first = finishWorkbenchAdcOAuthCallback();
    expect(finishWorkbenchAdcOAuthCallback()).toBe(first);
    expect(await first).toBe(true);
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(true);
    expect(calls.filter(call => call.action === "finish")).toHaveLength(1);
    expect(history.replaceState).toHaveBeenCalledOnce();
  });
  it.each([
    ["state=adc_test&error=access_denied&error_description=denied", "ADC 授权已取消，请重新登录。"],
    ["state=adc_test", "ADC 登录未完成，请重新连接。"],
    ["state=adc_test&code=test-code&error=server_error", "ADC 登录未完成，请重新连接。"]
  ])("reports an incomplete callback without exchanging credentials: %s", async (query, message) => {
    const fetcher = vi.fn();
    const { zion } = setup(fetcher, `http://127.0.0.1:18866/?${query}&zionSession=chat-one`);
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(zion.notification.error).toHaveBeenCalledWith(message);
    expect(history.replaceState).toHaveBeenCalledWith(undefined, "",
      "http://127.0.0.1:18866/?zionSession=chat-one");
  });
  it("reports a failed exchange once and leaves the account disconnected", async () => {
    const fetcher = vi.fn(async () => Response.json({ error: "Login state expired." }, { status: 400 }));
    const { zion, values } = setup(fetcher, "http://127.0.0.1:18866/?code=test-code&state=adc_test");
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(false);
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(zion.notification.error).toHaveBeenCalledOnce();
    expect(values.get("adc.connection")?.connected).not.toBe(true);
  });
  it("leaves other OAuth callbacks untouched", async () => {
    const fetcher = vi.fn();
    const { zion } = setup(fetcher, "http://127.0.0.1:18866/?code=account-code&state=account_test");
    expect(await finishWorkbenchAdcOAuthCallback()).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(history.replaceState).not.toHaveBeenCalled();
    expect(zion.notification.error).not.toHaveBeenCalled();
  });
  it("connects from the manager without a Run or terminal and preserves the return page", async () => {
    const calls = [];
    setup(async (url, options = {}) => {
      const body = JSON.parse(options.body || "{}"); calls.push(body);
      return body.action === "connect" ? ok({ serviceOrigin: origin,
        authorizeUrl: `${origin}/api/auth/oauth2/authorize?state=adc_test` }) : response(url, options);
    }, "http://127.0.0.1:18866/?zionSession=session-one");
    const { container } = mount();
    container.querySelector(".zion-terminal-manager-account button").click();
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledWith(`${origin}/api/auth/oauth2/authorize?state=adc_test`));
    expect(calls.find(c => c.action === "connect")).toEqual({ action: "connect",
      redirectUri: "http://127.0.0.1:18866/?zionSession=session-one", expectedGeneration: 1 });
    expect(calls.some(c => c.prompt || c.terminal)).toBe(false);
  });
  it.each(["https://evil.test/api/auth/oauth2/authorize", `${origin}/api/auth/oauth2/authorize#bad`])(
    "rejects a mismatched OAuth destination %s", async authorizeUrl => {
      const { zion } = setup(async (url, options = {}) => JSON.parse(options.body || "{}").action === "connect"
        ? ok({ serviceOrigin: origin, authorizeUrl }) : response(url, options));
      const { container } = mount(); container.querySelector(".zion-terminal-manager-account button").click();
      await vi.waitFor(() => expect(zion.notification.show).toHaveBeenCalledWith("ADC 登录地址无效，请检查服务配置。", { type: "error" }));
      expect(location.assign).not.toHaveBeenCalled();
    });
  it("renders two authorized roots under one online device with zero terminals, without registering on expansion", async () => {
    const calls = [];
    setup(async (url, options = {}) => { calls.push({ url, options }); return response(url, options, connected); });
    const { container, mounted } = mount();
    await vi.waitFor(() => expect(container.querySelector('[data-kind="machine"]')).toBeTruthy());
    expect(container.querySelectorAll('[data-kind="machine"]')).toHaveLength(1);
    expect(container.textContent).toContain("在线");
    container.querySelector('[data-kind="machine"] .zion-terminal-manager-tree-main').click();
    expect(container.querySelectorAll('[data-kind="workspace"]')).toHaveLength(2);
    container.querySelector('[data-kind="workspace"] .zion-terminal-manager-tree-main').click();
    expect(container.querySelectorAll('[data-kind="session"]')).toHaveLength(0);
    expect(calls.filter(c => c.options.method === "POST").every(c => String(c.url).endsWith("/adc/connection"))).toBe(true);
    mounted.dispose();
    const sessions = document.createElement("nav"); sessions.textContent = "会话列表"; container.append(sessions);
    window.dispatchEvent(new Event("focus"));
    expect(container.firstChild).toBe(sessions);
  });
  it("coalesces directory registration and rejects an old directory after connection generation changes", async () => {
    let current = connected, registrations = 0;
    setup(async (url, options = {}) => {
      if (String(url).endsWith("/execution-resources") && options.method === "POST") {
        registrations++; return ok({ id: `erb_${"a".repeat(32)}` });
      }
      return response(url, options, current);
    });
    const adc = workbenchAdcConnection(); await adc.refresh();
    const directory = adc.directories[0];
    await Promise.all([adc.resource(directory), adc.resource(directory)]);
    expect(registrations).toBe(1);
    current = { ...connected, generation: 2, accountId: "acct_bob" };
    await adc.refresh();
    await expect(adc.resource(directory)).rejects.toThrow("连接已变化");
    expect(registrations).toBe(1);
  });
});
