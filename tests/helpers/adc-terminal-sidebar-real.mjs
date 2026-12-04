import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { JSDOM } from "jsdom";
import WebSocket from "ws";
import { createAdcConnectionService } from "../../apps/runtime/src/adc-connection-service.mjs";
import { createAdcConnectionHttpHandler } from "../../apps/runtime/src/adc-connection-http-handler.mjs";
import { createPostgresTestDatabase } from "../../apps/runtime/tests/helpers/postgres-test-database.mjs";
import { ExecutionResourceStore } from "../../apps/runtime/src/execution-resource-store.mjs";
import { ExecutionResourceRouter } from "../../apps/runtime/src/execution-resource-router.mjs";
import { ExecutionResourceService } from "../../apps/runtime/src/execution-resource-service.mjs";
import { createExecutionResourceHttpHandler } from "../../apps/runtime/src/execution-resource-http-handler.mjs";
import { canReadPersonalAdcDeviceSummary, createAdcWorkspaceService } from "../../apps/runtime/src/adc-workspace-service.mjs";
import { createAdcWorkspaceHttpHandler } from "../../apps/runtime/src/adc-workspace-http-handler.mjs";
import { createTerminalManagementService } from "../../apps/runtime/src/terminal-management-service.mjs";
import { LocalToolsTerminalInventoryContextProvider } from "../../extensions/dev.terminal-manager/runtime.js";
import { workbenchAdcConnection } from "../../src/runtime/workbench-adc-connection.mjs";
import { workbenchAdcWorkspace, resetWorkbenchAdcWorkspace } from "../../src/runtime/workbench-adc-workspace.mjs";
import { mountTerminalManagerSidebarViewInto } from "../../extensions/dev.terminal-manager/session-tools.js";
import { openAdcWorkspace } from "../../src/runtime/workbench-adc-workspace.mjs";
import { createAdcFileProvider, enableAdcFileEditing } from "../../src/runtime/adc-file-provider.mjs";
import { createAdcSkillFilesystem } from "../../extensions/dev.skills/adc-skill-filesystem.js";
import { scanSkillSources, loadSkillBody } from "../../extensions/dev.skills/main.js";
import { SKILLS_RUNTIME_KV_KEY } from "../../extensions/dev.skills/skills-runtime-shared.js";
import { SkillBundleService } from "../../apps/runtime/src/skill-bundle-service.mjs";
import { createLocalArtifactStore } from "../../apps/runtime/src/marketplace/artifact-store.mjs";
import { createSkillsCatalogHttpHandler } from "../../apps/runtime/src/skills-catalog-http-handler.mjs";
import { PostgresWorkbenchStateStore } from "../../apps/runtime/src/postgres-workbench-state-store.mjs";
import { AdcExtensionHostAdapter } from "../../apps/runtime/src/adc-extension-host-adapter.mjs";
import { AdcInvocationStore } from "../../apps/runtime/src/adc-invocation-store.mjs";
import { normalizeExtensionPackage } from "../../packages/runtime-client/src/extension-package.mjs";
import { createFileVerificationRunStore, verifyContextFiles } from "./adc-context-files-real.mjs";

async function eventually(check, label, timeout = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (await check()) return;
    await new Promise(done => setTimeout(done, 25));
  }
  throw new Error(`Timed out: ${label}`);
}

/** Runs DOM click handlers against real Runtime handlers, official OAuth,
 * real ADC + Node WebSocket, and a native PTY. Only Zioon account middleware
 * is supplied by the isolated fixture. Never uses the preview user's login. */
export async function verifyTerminalSidebar({ adcOrigin, ownerCookie, grantId, nodeId, rootId, rootPath, enableDirectOrigin, providerId }) {
  const cleanups = [], saved = new Map();
  const saveGlobal = (key, value) => {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  };
  const nativeFetch = globalThis.fetch;
  const database = await createPostgresTestDatabase("sidebar_real");
  cleanups.push(() => database.close());
  const user = await database.accounts.resolveIdentity({
    issuer: "https://sidebar-test.example", subject: "sidebar-owner", name: "Sidebar owner"
  });
  const actor = { kind: "account", space: await database.accounts.ensurePersonalSpace(user), user };
  const credential = randomBytes(32).toString("hex"), values = new Map();
  const connection = createAdcConnectionService({ serviceUrl: adcOrigin,
    stateStore: { readKV: async key => ({ value: structuredClone(values.get(key)) }),
      writeKV: async (key, value) => values.set(key, structuredClone(value)) }
  });
  const commands = connection.command;
  cleanups.push(() => connection.dispose());
  const connectionHttp = createAdcConnectionHttpHandler({ connection, accessControl: { requireScope: async () => {} } });
  const store = new ExecutionResourceStore(database.pool);
  const router = new ExecutionResourceRouter({ store, connection, enabled: true, delegated: {} });
  const resourceService = new ExecutionResourceService({ store, router, connection, authorize: async () => {} });
  const workspaceService = createAdcWorkspaceService({ store, router, connection, enabled: true, authorize: async () => {},
    canReadDeviceSummary: call => canReadPersonalAdcDeviceSummary(database.accounts, call) });
  const resourceHttp = createExecutionResourceHttpHandler({ service: resourceService });
  const workspaceHttp = createAdcWorkspaceHttpHandler({ service: workspaceService });
  const stateStore = await new PostgresWorkbenchStateStore(database.pool, { spaceId: actor.space.id }).initialize();
  const fileRuns = createFileVerificationRunStore(database, actor);
  const bundles = new SkillBundleService({ artifactStore: createLocalArtifactStore(join(rootPath, "fixture-artifacts")), scopeId: actor.space.id });
  const skillsHttp = createSkillsCatalogHttpHandler({ store: stateStore, bundles });
  const calls = [], confirmations = [];
  let runtimeOrigin, mounted, dom, panels = 0;
  const server = createServer(async (request, response) => {
    try {
      assert.equal(request.headers.cookie, `runtime_fixture=${credential}`);
      request.zionPrincipal = actor;
      request.headers.origin = runtimeOrigin;
      const path = new URL(request.url, "http://runtime").pathname;
      calls.push({ path, method: request.method });
      if (await connectionHttp(request, response) || await resourceHttp(request, response) || await workspaceHttp(request, response)
        || await skillsHttp(request, response, new URL(request.url, "http://runtime"))) return;
      let value;
      if (path.endsWith("/local-tools/sessions") && request.method === "GET") value = await workspaceService.inventory({ principal: actor });
      else if (path.endsWith("/machines")) value = { machines: [] };
      else if (/^\/v1\/runs\/[^/]+\/events$/.test(path)) {
        const runId = decodeURIComponent(path.split("/")[3]);
        value = { runId, events: await fileRuns.getEvents(runId) };
      }
      else throw new Error(`Unexpected Runtime route ${request.method} ${path}`);
      response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify(value));
    } catch (error) {
      response.writeHead(error.statusCode || 500, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: error.code, error: error.message }));
    }
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  runtimeOrigin = `http://127.0.0.1:${server.address().port}`;
  enableDirectOrigin(runtimeOrigin);
  cleanups.push(() => new Promise(done => server.close(done)));
  try {
    const runtimeFetch = async (input, options = {}) => {
      const url = new URL(String(input));
      const response = await nativeFetch(input, { ...options,
        headers: { ...options.headers, ...(url.origin === runtimeOrigin ? { cookie: `runtime_fixture=${credential}` } : {}),
          ...(url.origin === adcOrigin ? { origin: runtimeOrigin } : {}) } });
      if (url.origin === runtimeOrigin && url.pathname.includes("/consents")) confirmations.push(url.pathname);
      return response;
    };
    dom = new JSDOM("<!doctype html><body><aside></aside></body>", { url: `${runtimeOrigin}/?zionSession=sidebar-real` });
    saveGlobal("window", dom.window); saveGlobal("document", dom.window.document);
    saveGlobal("localStorage", dom.window.localStorage); saveGlobal("location", dom.window.location);
    saveGlobal("WebSocket", WebSocket); saveGlobal("fetch", runtimeFetch);
    saveGlobal("requestAnimationFrame", fn => setTimeout(fn, 0));
    saveGlobal("cancelAnimationFrame", id => clearTimeout(id));
    window.requestAnimationFrame = globalThis.requestAnimationFrame;
    window.cancelAnimationFrame = globalThis.cancelAnimationFrame;
    const values = new Map([["runtime.mode", "runtime"], ["runtime.baseUrl", runtimeOrigin]]), listeners = new Map();
    const commandHandlers = new Map();
    window.zion = {
      state: { get: key => values.get(key), set(key, value) { values.set(key, value);
        for (const action of listeners.get(key) || []) action(value); },
        onDidChange(key, action) { if (!listeners.has(key)) listeners.set(key, new Set());
          listeners.get(key).add(action); return { dispose: () => listeners.get(key).delete(action) }; } },
      commands: { executeCommand(id, ...args) { if (id === "terminal.openPanel") panels++;
          return commandHandlers.get(id)?.(...args); },
        registerCommand(id, handler) { commandHandlers.set(id, handler);
          return { dispose: () => commandHandlers.delete(id) }; } },
      events: { emit() {}, on: () => ({ dispose() {} }) }, i18n: { t: key => key },
      notification: { show(message, options) {
        const notification = document.createElement("div");
        notification.setAttribute("role", "status"); notification.dataset.type = options.type;
        notification.textContent = message; document.body.append(notification);
      } }
    };
    window.open = () => { throw new Error("Owner access must not open a consent page"); };
    const adcRequest = (path, body) => nativeFetch(`${adcOrigin}${path}`, {
      method: body === undefined ? "GET" : "POST", redirect: "manual",
      headers: { cookie: ownerCookie, origin: adcOrigin, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    // The installed official Runtime plugin handles DCR, PKCE and token storage.
    const runCommand = args => commands(args, { principal: actor, origin: runtimeOrigin });
    async function authorize(begin) {
      const clientId = new URL(begin.authorizeUrl).searchParams.get("client_id");
      const authorization = await nativeFetch(begin.authorizeUrl, { headers: { cookie: ownerCookie }, redirect: "manual" });
      assert.ok([200, 302].includes(authorization.status), await authorization.clone().text());
      const consentURL = new URL(authorization.status === 302 ? authorization.headers.get("location") : (await authorization.json()).url, adcOrigin);
      assert.equal((await adcRequest("/api/v1/oauth/bindings", { clientId, grantId })).status, 200);
      const consent = await adcRequest("/api/auth/oauth2/consent", { accept: true, oauth_query: consentURL.search.slice(1) });
      assert.equal(consent.status, 200, await consent.clone().text());
      const callback = new URL((await consent.json()).url);
      return { action: "finish", code: callback.searchParams.get("code"), state: callback.searchParams.get("state") };
    }
    const returnPage = `${runtimeOrigin}/?space=space%3Asidebar&zionSession=sidebar-real`;
    const begin = await runCommand({ action: "connect", redirectUri: returnPage });
    await runCommand(await authorize(begin));
    const call = { principal: actor };
    const policy = { preset: "read-only", allowedTools: ["terminalInventory"] };
    const principal = await database.accounts.issueGrant(user.id, policy, { spaceId: actor.space.id });
    const manager = createTerminalManagementService({ nodeBroker: { registeredTargets: () => [] } });
    manager.setAdcWorkspace(workspaceService);
    const tool = new LocalToolsTerminalInventoryContextProvider({ service: manager });
    const inventory = JSON.parse((await tool.invokeInventoryTool({}, { principal, policy })).content);
    assert.deepEqual(inventory.adcDevices, { status: "connected", total: 1, online: 1 });
    assert.deepEqual(inventory.sessions, []);
    assert.deepEqual(inventory.machines, []);
    let binding = await resourceService.register(call, { provider: "adc", providerNodeId: nodeId, rootId });
    assert.equal(binding.rootPath, rootPath);
    const fileProof = await verifyContextFiles({ database, actor, stateStore, runs: fileRuns, router,
      connection, binding, workspaceService, values, rootPath, eventually, renewAuthorization: async () => {
        const before = await workbenchAdcConnection().refresh();
        const renewal = await runCommand({ action: "connect", redirectUri: returnPage, closeWorkspaces: true,
          expectedGeneration: before.generation });
        await runCommand(await authorize(renewal));
        const after = await workbenchAdcConnection().refresh();
        assert.equal(after.generation, before.generation + 1);
        binding = await resourceService.register(call, { provider: "adc", providerNodeId: nodeId, rootId });
      } });
    const skillText = "---\nname: real-reviewer\ndescription: 真实设备技能扫描\n---\n\nRead references/check.md.\n";
    await mkdir(join(rootPath, "fixture-skills/reviewer/references"), { recursive: true });
    await writeFile(join(rootPath, "fixture-skills/reviewer/SKILL.md"), skillText);
    await writeFile(join(rootPath, "fixture-skills/reviewer/references/check.md"), "检查连接恢复与中文文件。");
    values.set("skills.paths", [join(rootPath, "fixture-skills")]);
    values.set("skills.pathSources", [{ path: join(rootPath, "fixture-skills"), nodeId: `adc:${binding.id}` }]);
    const fs = createAdcSkillFilesystem();
    let catalog;
    try {
      catalog = await scanSkillSources(window.zion.state, fs);
      assert.equal(catalog.length, 1);
      assert.equal(catalog[0].body, skillText);
      assert.equal(catalog[0].runtimeCached, true);
      assert.deepEqual({ ...await bundles.files(catalog[0], catalog[0].contentHash) },
        { "SKILL.md": skillText, "references/check.md": "检查连接恢复与中文文件。" });
      await stateStore.writeKV(SKILLS_RUNTIME_KV_KEY, { catalog });
    } finally { fs.dispose(); }
    assert.equal(await loadSkillBody({ ...catalog[0], body: undefined }), skillText);
    let packagedProviderVerified = false;
    if (providerId) {
      const adapter = new AdcExtensionHostAdapter({ router, connection, providerId, invocations: new AdcInvocationStore(database.pool) });
      assert.equal((await adapter.readiness(`adc:${binding.id}`, actor)).status, "available");
      const context = { principal: actor, runId: "fixture-provider", invocationId: "fixture-tool" };
      const operation = (name, request) => adapter.operation(`adc:${binding.id}`, context, name, rootPath, request);
      const { generation } = await operation("resource_epoch", {});
      const artifact = normalizeExtensionPackage({ schemaVersion: 1, kind: "mcp",
        manifest: { slug: "oauth-mcp", name: "OAuth MCP", summary: "Real isolated test", version: "1.0.0", category: "开发", license: "MIT" },
        mcp: { transport: "stdio", command: "node", args: ["server.mjs"], envKeys: [] },
        files: { "server.mjs": `import {createInterface} from "node:readline";
for await(const line of createInterface({input:process.stdin})){
 const r=JSON.parse(line);if(r.id===undefined)continue;
 const result=r.method==="initialize"?{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"oauth",version:"1"}}:
 r.method==="tools/list"?{tools:[{name:"hello",inputSchema:{type:"object"}}]}:{content:[{type:"text",text:"real-packaged-provider-ok"}]};
 process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:r.id,result})+"\\n");
}` } });
      const executionBinding = { accountId: actor.user.id, listingId: "oauth-mcp", epoch: "fixture:1",
        digest: artifact.digest, resourceEpoch: generation, config: { nodeId: `adc:${binding.id}`, workspaceRoot: rootPath } };
      const request = { protocolVersion: 1, binding: executionBinding };
      const description = await operation("extension_ensure", { ...request, artifact });
      await operation("extension_invoke", { ...request, hostEpoch: description.hostEpoch,
        handle: description.handlers[0].handle, invocationId: "oauth-nested", input: {}, context: { invocationId: "oauth-nested" } });
      const output = await operation("extension_poll", { ...request, hostEpoch: description.hostEpoch, invocationId: "oauth-nested" });
      assert.equal(output.result.content[0].text, "real-packaged-provider-ok");
      await operation("extension_dispose", { ...request, hostEpoch: description.hostEpoch });
      packagedProviderVerified = true;
    }
    // ADC-authorized directories work without any account or directory rollout setup.
    const container = document.querySelector("aside");
    mounted = mountTerminalManagerSidebarViewInto(container);
    await eventually(() => container.querySelector('[data-kind="machine"]'), "ADC device with zero terminals");
    const plus = () => container.querySelector('.zion-terminal-manager-toolbar [aria-label="新建终端"]').click();
    const submit = () => container.querySelector(".zion-terminal-manager-form .is-primary").click();
    plus(); submit();
    await eventually(() => panels === 1, "sidebar creation and panel open");
    const first = (await workspaceService.list(call)).terminals[0];
    assert.equal(first.resourceBindingId, binding.id); assert.equal(first.cwd, rootPath);
    assert.equal(values.get("terminal.activeSessionId"), first.id);
    const stream = workbenchAdcWorkspace().connectTerminal(first, 101, 37), output = [];
    stream.onData(data => output.push(data));
    await stream.ready;
    stream.send("test -t 0 && printf '\\n%s%s\\n' SIDEBAR_ REAL_PTY; stty size; pwd; printf 'sidebar-proof' > sidebar-proof.txt\n");
    await eventually(async () => /\r?\nSIDEBAR_REAL_PTY\r?\n/.test(output.join(""))
      && /\r?\n37 101\r?\n/.test(output.join(""))
      && await readFile(join(rootPath, "sidebar-proof.txt"), "utf8").then(t => t === "sidebar-proof").catch(() => false), "real terminal output and file");
    assert.ok(output.join("").includes(rootPath));
    stream.dispose();
    // Directory menu is a second distinct PTY and also opens the panel.
    container.querySelector('[data-kind="machine"] .zion-terminal-manager-tree-main').click();
    container.querySelector('[data-kind="workspace"] .zion-terminal-manager-more').click();
    [...container.querySelectorAll('[data-kind="workspace"] button')].find(b => b.textContent === "新建终端").click();
    await eventually(() => panels === 2, "directory-menu creation and panel open");
    const terminals = (await workspaceService.list(call)).terminals;
    assert.equal(terminals.length, 2);
    assert.notEqual(terminals[0].terminalId, terminals[1].terminalId);
    assert.ok(terminals.every(t => t.resourceBindingId === binding.id && t.cwd === rootPath));
    assert.equal(confirmations.length, 0);
    assert.ok(!calls.some(c => c.method === "POST" && c.path.endsWith("/local-tools/sessions")));
    assert.ok(!calls.some(c => c.path.endsWith("/rollout")));
    await workspaceService.close(call, first.workspaceSessionId);
    const remaining = (await workspaceService.list(call)).terminals;
    assert.equal(remaining.length, 1);
    const readWorkspace = await openAdcWorkspace(binding.id);
    const readProvider = createAdcFileProvider(readWorkspace.metadata, `adc:${readWorkspace.metadata.id}`);
    const readNode = { provider: "adc", sourceId: `adc:${readWorkspace.metadata.id}`,
      workspaceSessionId: readWorkspace.metadata.id, resourceBindingId: binding.id,
      generation: readWorkspace.metadata.generation, path: join(rootPath, "original.txt"), name: "original.txt" };
    const original = await readProvider.readFile(readNode);
    assert.equal(original.content, "real-login-file"); assert.equal(original.writable, false);
    let writeProvider;
    const edited = await enableAdcFileEditing({ node: readNode, file: original, dirty: false }, {
      openWorkspace: openAdcWorkspace, providerFor: sourceId => {
        const metadata = values.get("adc.workspaces").find(s => `adc:${s.id}` === sourceId);
        return writeProvider = createAdcFileProvider(metadata, sourceId);
      }
    });
    assert.equal(edited.file.writable, true);
    await writeProvider.writeFile(edited.node, "owner-direct-edit", { version: edited.file.version });
    assert.equal(await readFile(join(rootPath, "original.txt"), "utf8"), "owner-direct-edit");
    await assert.rejects(() => writeProvider.writeFile(edited.node, "stale-edit", { version: edited.file.version }), { code: "conflict" });
    assert.equal(confirmations.length, 0);
    const live = workbenchAdcWorkspace().connectTerminal(remaining[0]);
    const kept = [];
    let terminalClosed = false, fileClosed = false;
    live.onData(chunk => kept.push(chunk)); live.onClose(() => { terminalClosed = true; });
    readWorkspace.connection.onClose(() => { fileClosed = true; });
    await live.ready;
    const prior = await runCommand({ action: "status" });
    assert.deepEqual(prior.workspaceImpact, { terminals: 1, files: 2 });
    const switchArgs = { action: "connect", redirectUri: returnPage, closeWorkspaces: true, expectedGeneration: prior.generation };
    const attempt = await runCommand(switchArgs);
    await assert.rejects(() => runCommand({ action: "finish", code: "rejected",
      state: new URL(attempt.authorizeUrl).searchParams.get("state") }), /connection request failed/i);
    assert.equal((await runCommand({ action: "status" })).generation, prior.generation);
    live.send("printf '\\n%s%s\\n' OLD_PTY_ STILL_OPEN\n");
    await eventually(() => /\r?\nOLD_PTY_STILL_OPEN\r?\n/.test(kept.join("")), "terminal works after failed OAuth");
    assert.equal(fileClosed, false);
    const replacement = await runCommand(switchArgs);
    const result = await runCommand(await authorize(replacement));
    assert.deepEqual(result, { connected: true });
    await eventually(() => terminalClosed && fileClosed, "old terminal and file close after successful OAuth");
    live.dispose();
    const current = await runCommand({ action: "status" });
    assert.equal(current.generation, prior.generation + 1);
    assert.deepEqual(current.workspaceImpact, { terminals: 0, files: 0 });
    assert.equal((await workspaceService.list(call)).terminals.length, 0);
    readProvider.dispose(); writeProvider.dispose();
    const successor = await resourceService.register(call, { provider: "adc", providerNodeId: nodeId, rootId });
    const extra = await workspaceService.open(call, { resourceBindingId: successor.id, terminal: false, mode: "read-only" });
    assert.equal(extra.metadata.resourceBindingId, successor.id);
    await assert.rejects(() => runCommand({ action: "disconnect", expectedGeneration: current.generation }), /确认后重试/);
    assert.ok((await workspaceService.list(call)).sessions.some(s => s.id === extra.metadata.id));
    assert.deepEqual(await runCommand({ action: "disconnect", closeWorkspaces: true, expectedGeneration: current.generation }), { connected: false });
    assert.equal((await runCommand({ action: "status" })).connected, false);
    return { realOAuth: true, realPty: true, inventoryWithoutDirectory: inventory.adcDevices.total, sidebarEntries: 2, terminalsCreated: 2,
      directAdmissionVerified: true, legacyFallbacks: 0, nativeFileVerified: true, connectionChangeVerified: true,
      nativeSkillsScanVerified: true, packagedProviderVerified, ...fileProof };
  } finally {
    mounted?.dispose();
    if (dom) { workbenchAdcConnection().invalidate(); resetWorkbenchAdcWorkspace(); dom.window.close(); }
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
}
