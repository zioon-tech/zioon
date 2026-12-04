import { createHash, randomUUID } from "node:crypto";
import { constants, watch } from "node:fs";
import { open, readFile, realpath } from "node:fs/promises";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { ExtensionHost } from "../../../packages/device-runtime/src/extension-host.mjs";
import { prepareSkillWorkspace } from "../../runtime/src/skill-workspace-node.mjs";
import { operateInstallationWorkspace } from "../../runtime/src/marketplace/installation-workspace-node.mjs";
import { buildFilePath, collectDevelopmentBuild } from "../../../packages/runtime-client/src/development-build.mjs";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = code => { throw Object.assign(new Error(code), { code }); };
const inside = (root, path) => {
  const part = relative(root, path);
  return !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
};
const actions = ["ensure", "refresh", "invoke", "poll", "cancel", "dispose"];
const schema = {
  type: "object", properties: {
    rootId: { type: "string" }, path: { type: "string" },
    request: { type: "object", additionalProperties: true }
  }, required: ["rootId", "path", "request"], additionalProperties: false
};
const extensionSchema = {
  ...schema,
  properties: {
    ...schema.properties,
    request: {
      type: "object",
      properties: { artifactJson: { type: "string", maxLength: 200000 } },
      additionalProperties: true
    }
  }
};
export const ZIOON_PROVIDER_TOOLS = [
  { name: "extension_stream", description: "Start or continuously read an extension invocation.",
    inputSchema: extensionSchema, _meta: { "adc/output": 1 } },
  { name: "resource_epoch", description: "Read this registered provider's process generation.", inputSchema: schema },
  ...actions.map(action => ({ name: `extension_${action}`,
    description: `Account-scoped extension host ${action}; executable capability.`, inputSchema: extensionSchema })),
  ...["probe", "chunk", "commit", "cleanup"].map(action => ({ name: `skill_${action}`,
    description: `Verify or stage a content-addressed Skill: ${action}.`, inputSchema: schema })),
  ...["read", "write"].map(action => ({ name: `installation_${action}`,
    description: `Read or edit a registered installation with content version checks: ${action}.`, inputSchema: schema })),
  ...["snapshot", "watch_start", "watch_next", "watch_stop"].map(action => ({ name: `development_${action}`,
    description: `Bounded development source operation: ${action}.`, inputSchema: schema }))
];
export class ZioonAdcProvider {
  constructor({ roots = null, supportDirectory = null } = {}) {
    this.roots = roots;
    this.generation = `provider:${randomUUID()}`;
    this.host = new ExtensionHost({ supportDirectory });
    this.watchers = new Map();
    this.janitor = setInterval(() => {
      for (const [key, entry] of this.watchers)
        if (Date.now() - entry.touchedAt > 300000) { entry.watcher.close(); this.watchers.delete(key); }
    }, 30000);
    this.janitor.unref();
  }
  async execute(name, args, signal, onOutput) {
    if (!ZIOON_PROVIDER_TOOLS.some(tool => tool.name === name)) fail("provider_operation_denied");
    const identity = args?._adcContext;
    if (identity?.version !== 1 || !identity.accountId || !identity.actor?.id)
      fail("provider_verified_identity_required");
    // ADC supplies this context after checking the current device access policy.
    // An optional old root list can only narrow it; new installations have no
    // second directory configuration to become stale after an ADC access edit.
    const root = identity.root;
    if (!root || root.rootId !== args.rootId || !root.writable ||
      typeof root.path !== "string" || !isAbsolute(root.path))
      fail("provider_root_changed");
    if (this.roots && !this.roots.some(entry =>
      entry.rootId === root.rootId && entry.path === root.path && entry.writable))
      fail("provider_root_changed");
    if (!root || typeof args.path !== "string" || isAbsolute(args.path)
      || args.path.split(/[\\/]/).includes("..")) fail("provider_root_denied");
    const canonicalRoot = await realpath(root.path);
    if (canonicalRoot !== resolve(root.path)) fail("provider_root_changed");
    const path = resolve(canonicalRoot, args.path);
    if (!inside(canonicalRoot, path)) fail("provider_path_denied");
    if (identity.delegation) {
      const scope = identity.delegation.scope;
      if (scope.execution === "read-only" || !scope.roots.some(entry =>
        entry.rootId === root.rootId && entry.path === root.path && entry.writable))
        fail("provider_delegation_denied");
    }
    if (name === "resource_epoch") return { generation: this.generation, streamStart: "invoke" };
    const request = structuredClone(args.request);
    if (name.startsWith("development_")) {
      if (await realpath(path) !== path) fail("provider_symlink_denied");
      const key = hash([identity.accountId, identity.actor.id, path]);
      if (name === "development_watch_stop") {
        this.watchers.get(key)?.watcher.close(); this.watchers.delete(key);
        return { stopped: true, generation: this.generation };
      }
      if (name === "development_watch_start" && !this.watchers.has(key)) {
        if (this.watchers.size >= 16) fail("provider_watcher_capacity");
        const entry = { sequence: 0, touchedAt: Date.now(), watcher: null };
        entry.watcher = watch(path, { recursive: true }, () => { entry.sequence++; });
        entry.watcher.on("error", () => { entry.watcher.close(); this.watchers.delete(key); });
        this.watchers.set(key, entry);
      }
      if (name.startsWith("development_watch_")) {
        const entry = this.watchers.get(key);
        if (!entry) fail("provider_watcher_unavailable");
        entry.touchedAt = Date.now();
        return { generation: this.generation, sequence: entry.sequence };
      }
      const read = async name => {
        if (name === "__revision") throw Object.assign(new Error("revision unavailable"), { statusCode: 404 });
        const file = resolve(path, buildFilePath(name));
        if (!inside(path, file) || await realpath(file) !== file) fail("provider_symlink_denied");
        const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.size > 250000) fail("provider_source_limit");
          return new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile());
        } finally { await handle.close(); }
      };
      const build = await collectDevelopmentBuild(read);
      const digest = hash(build);
      if (request.expectedHash && request.expectedHash !== digest) fail("development_source_changed");
      return { build, hash: digest, generation: this.generation };
    }
    if (name.startsWith("extension_")) {
      const action = name.slice("extension_".length);
      if (request.artifactJson !== undefined) {
        if (request.artifact !== undefined || typeof request.artifactJson !== "string"
          || Buffer.byteLength(request.artifactJson) > 200000) fail("extension_artifact_invalid");
        try { request.artifact = JSON.parse(request.artifactJson); }
        catch { fail("extension_artifact_invalid"); }
        delete request.artifactJson;
      }
      if (request.binding?.resourceEpoch !== this.generation) fail("extension_resource_stale");
      if (await realpath(request.binding.config.workspaceRoot) !== path)
        fail("provider_workspace_mismatch");
      const credentials = request.binding.config.credentialsFile;
      if (credentials && !inside(canonicalRoot, await realpath(credentials))) fail("provider_credentials_denied");
      request.action = action;
      request.binding.authorityScope = `adc:${hash([identity.accountId, identity.actor.id])}`;
      const controller = {
        get cancelled() { return signal?.aborted || false; },
        throwIfCancelled() { signal?.throwIfAborted(); },
        onCancel(callback) {
          const listener = () => callback("cancelled");
          signal?.addEventListener("abort", listener, { once: true });
          return { dispose: () => signal?.removeEventListener("abort", listener) };
        }
      };
      if (action === "stream") {
        if (!onOutput) fail("extension_output_transport_required");
        if (request.start === "invoke") {
          const started = await this.host.invoke({ ...request, action: "invoke" },
            controller, { principal: { userId: request.binding.accountId } });
          if (!started.ok) fail(started.failureCode);
        }
        let ack = request.ack ?? -1;
        for (;;) {
          controller.throwIfCancelled();
          const result = await this.host.invoke({ ...request, action: "poll", ack, waitMs: 1000 },
            controller, { principal: { userId: request.binding.accountId } });
          if (!result.ok) fail(result.failureCode);
          const page = JSON.parse(result.content);
          if (page.events.length) {
            await onOutput({ ...page, done: false, result: undefined, notifications: undefined });
            ack = page.events.at(-1).sequence;
          } else if (!page.done) {
            await onOutput({ hostEpoch: page.hostEpoch, invocationId: page.invocationId,
              events: [], done: false });
          }
          if (page.done) return { ...page, events: [], lastSequence: ack };
        }
      }
      const result = await this.host.invoke(request, controller,
        { principal: { userId: request.binding.accountId } });
      if (!result.ok) fail(result.failureCode);
      return JSON.parse(result.content);
    }
    if (!inside(path, resolve(request.directory))) fail("provider_skill_path_denied");
    // Check existing parents before the shared stage helper touches the disk.
    let parent = dirname(resolve(request.directory));
    while (inside(canonicalRoot, parent)) {
      try { if (!inside(canonicalRoot, await realpath(parent))) fail("provider_symlink_denied"); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      if (parent === canonicalRoot) break;
      parent = dirname(parent);
    }
    const value = name.startsWith("installation_")
      ? await operateInstallationWorkspace({ ...request, action: name.slice("installation_".length) })
      : await prepareSkillWorkspace({ ...request, action: name.slice("skill_".length) });
    if (!value.ok) fail(value.code);
    return value;
  }
  close() {
    clearInterval(this.janitor);
    for (const entry of this.watchers.values()) entry.watcher.close();
    this.watchers.clear();
    return this.host.close();
  }
}

// The root manifest contains only public folder IDs/paths; never Node credentials.
if (process.argv.includes("--stdio") || process.argv.includes("--roots-manifest")) {
  let roots = null;
  if (process.argv.includes("--roots-manifest")) {
    const index = process.argv.indexOf("--roots-manifest");
    const manifest = JSON.parse(await readFile(process.argv[index + 1], "utf8"));
    if (!Array.isArray(manifest.roots) || manifest.roots.length > 64) fail("provider_manifest_invalid");
    roots = manifest.roots;
  }
  const provider = new ZioonAdcProvider({ roots,
    supportDirectory: fileURLToPath(new URL("../support/", import.meta.url)) });
  const server = new Server({ name: "zioon-device-provider", version: "1.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: ZIOON_PROVIDER_TOOLS }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    try {
      let sequence = 0;
      const token = request.params._meta?.progressToken;
      const value = await provider.execute(request.params.name, request.params.arguments, extra.signal,
        token !== undefined ? payload => extra.sendNotification({
          method: "notifications/progress", params: {
            progressToken: token, progress: sequence++, message: JSON.stringify(payload)
          }
        }) : undefined);
      return { content: [{ type: "text", text: JSON.stringify(value) }], structuredContent: value };
    } catch (error) {
      return { isError: true, content: [{ type: "text", text: error.code || "provider_execution_failed" }] };
    }
  });
  const shutdown = async () => { await provider.close(); await server.close(); };
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGINT", () => void shutdown());
  server.onclose = () => void provider.close();
  await server.connect(new StdioServerTransport());
}
