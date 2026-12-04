import { createHash, randomUUID } from "node:crypto";
import { normalizeDevelopmentBuild, buildFilePath } from "../../../packages/runtime-client/src/development-build.mjs";
import { normalizePluginManifest } from "../../../packages/plugin-sdk/src/manifest.mjs";
import { artifactStoreFromEnvironment } from "./marketplace/artifact-store.mjs";
import { readDevelopmentRegistry, saveDevelopmentRegistry } from "./marketplace/development.mjs";

const failure = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const registryKey = userId => `runtime.plugins.development.private.${createHash("sha256").update(userId).digest("hex")}`;

function normalizeRecord(input) {
  if (!input || typeof input !== "object") throw failure(400, "invalid_source", "Development source is required");
  const record = {};
  for (const [key, max] of Object.entries({ pluginId: 128, name: 256, version: 64, nodeId: 256, devId: 128, directory: 4096 })) {
    const value = input[key];
    if (typeof value !== "string" || !value.trim() || value.length > max || /[\0\r\n]/.test(value))
      throw failure(400, "invalid_source", `Invalid development ${key}`);
    record[key] = value.trim();
  }
  if (!/^[a-zA-Z0-9._-]+$/.test(record.pluginId) || !/^dev-[a-zA-Z0-9_-]+$/.test(record.devId))
    throw failure(400, "invalid_source", "Invalid development identifier");
  if (!record.directory.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(record.directory))
    throw failure(400, "invalid_source", "Development directory must be absolute on its source Node");
  return record;
}

/** Application-owned registry and builds, shared by HTTP and headless tools. */
export function createPluginDevelopmentService({ store, artifactStore, marketplace, localMode = false,
  platformNodeIds = [], adcAdapter = null, authorizeAdcSource = null }) {
  let objects = artifactStore;
  const contentStore = () => objects ||= artifactStoreFromEnvironment();
  const adapter = () => typeof adcAdapter === "function" ? adcAdapter() : adcAdapter;
  const userFor = context => {
    const principal = context?.principal;
    const id = principal?.kind === "account" ? principal.user?.id : localMode && !principal ? "local-development" : "";
    if (!id) throw failure(401, "account_required", "Plugin development requires an account");
    return id;
  };
  async function registry(context) {
    const userId = userFor(context), key = registryKey(userId);
    const stored = await store.readKV(key);
    const legacy = async () => (await store.readKV(key))?.value;
    const authoritative = marketplace ? (await marketplace.account(userId)).development : null;
    const clearLegacy = async () => {
      if (stored && store.deleteKV) await store.deleteKV(key, { expectedValue: stored.value }).catch(() => {});
    };
    if (authoritative) await clearLegacy();
    const current = authoritative || (marketplace ? await readDevelopmentRegistry(marketplace, userId, legacy)
      : stored?.value || { schemaVersion: 1, revision: 0, entries: [] });
    return { current, async save(next) {
      if (marketplace) {
        const saved = await saveDevelopmentRegistry(marketplace, userId, next, legacy);
        await clearLegacy();
        return saved;
      }
      await store.writeKV(key, next, { expectedValue: stored?.value ?? null });
      return next;
    } };
  }
  const checkRevision = (current, expected) => {
    if (!Number.isSafeInteger(expected) || expected !== current.revision)
      throw failure(409, "revision_conflict", "Development registration changed; read the current revision");
  };
  async function discover(context, source) {
    userFor(context);
    if (!adapter() || !/^adc:erb_[a-f0-9]{32}$/.test(source?.nodeId || "") || typeof source?.directory !== "string")
      throw failure(422, "adc_resource_required", "Select a registered ADC workspace");
    await authorizeAdcSource?.(context.principal, source);
    return adapter().operation(source.nodeId, { ...context, runId: context.runId || "development:discover",
      invocationId: context.invocationId || `development:${randomUUID()}` },
    "development_snapshot", source.directory, {}, { nonce: randomUUID() });
  }
  async function register(context, input, expectedRevision) {
    const { current, save } = await registry(context);
    checkRevision(current, expectedRevision);
    const record = normalizeRecord(input);
    if (record.nodeId.startsWith("adc:")) {
      if (!adapter()) throw failure(422, "adc_resource_required", "ADC Provider is unavailable");
      await authorizeAdcSource?.(context.principal, record);
      record.target = (await adapter().context(record.nodeId, context)).call.target;
    }
    if (platformNodeIds.includes(record.nodeId))
      throw failure(403, "platform_node_execution_denied", "Platform Nodes cannot host user development sources");
    const previous = current.entries.find(entry => entry.pluginId === record.pluginId);
    const entries = [...current.entries.filter(entry => entry.pluginId !== record.pluginId),
      { ...record, ...(previous?.build ? { build: previous.build, builds: previous.builds || [] } : {}) }];
    if (entries.length > 64) throw failure(400, "source_limit", "At most 64 development plugins can be registered");
    return save({ schemaVersion: 1, revision: current.revision + 1, entries });
  }
  async function commitBuild(state, record, input, { generation, sourceHash } = {}) {
    const { current, save } = state;
    const packed = normalizeDevelopmentBuild(input), plugin = normalizePluginManifest(packed.manifest);
    if (plugin.id !== record.pluginId) throw failure(422, "build_identity_mismatch", "Build identity changed");
    const ref = await contentStore().put(packed);
    const build = { generation, digest: ref.digest, ref, publishedAt: Date.now(),
      hasWorkbench: Boolean(plugin.entries.workbench), ...(sourceHash ? { sourceHash } : {}) };
    const nextRecord = { ...record, name: plugin.name, version: plugin.version, build,
      builds: record.build ? [record.build, ...(record.builds || [])].slice(0, 7) : [] };
    const saved = await save({ ...current, revision: current.revision + 1,
      entries: current.entries.map(entry => entry.pluginId === record.pluginId ? nextRecord : entry) });
    return { ...saved, build, backend: saved.entries.find(entry => entry.pluginId === record.pluginId)?.backend };
  }
  async function sourceOperation(context, pluginId, operation, body = {}) {
    if (!["snapshot", "build", "watch-start", "watch-next", "watch-stop"].includes(operation))
      throw failure(400, "invalid_operation", "Unsupported development operation");
    const state = await registry(context), { current } = state;
    const record = current.entries.find(entry => entry.pluginId === pluginId);
    if (!record?.nodeId.startsWith("adc:") || !adapter())
      throw failure(404, "adc_development_source_unavailable", "Registered ADC source is unavailable");
    if (operation === "build") checkRevision(current, body.expectedRevision);
    await authorizeAdcSource?.(context.principal, record);
    // A Run cannot select a different registered resource by naming a plugin.
    if (context.target && record.target?.resourceBindingId !== context.target.resourceBindingId)
      throw failure(403, "extension_run_resource_mismatch", "Development source conflicts with the requested target");
    const call = { ...context, runId: context.runId || `development:${pluginId}`,
      ...(record.target ? { target: record.target } : {}),
      invocationId: context.invocationId || `development:${randomUUID()}`,
      policy: context.policy || { preset: "trusted-automation", allowedTools: ["write", "Bash"], fileRoots: [record.directory] } };
    if (operation === "watch-start") await adapter().router.resolveTarget(call, { admission: true });
    const value = await adapter().operation(record.nodeId, call,
      operation === "build" ? "development_snapshot" : `development_${operation.replaceAll("-", "_")}`,
      record.directory, { expectedHash: body.expectedHash }, { nonce: body.requestId || randomUUID() });
    if (operation !== "build") return value;
    if (record.build?.sourceHash === value.hash) return { ...current, build: record.build };
    return commitBuild(state, record, value.build, { generation: (record.build?.generation || 0) + 1, sourceHash: value.hash });
  }
  async function remove(context, pluginId, expectedRevision) {
    const { current, save } = await registry(context);
    checkRevision(current, expectedRevision);
    if (!current.entries.some(entry => entry.pluginId === pluginId))
      throw failure(404, "source_not_found", "Development registration not found");
    return save({ schemaVersion: 1, revision: current.revision + 1,
      entries: current.entries.filter(entry => entry.pluginId !== pluginId) });
  }
  return Object.freeze({
    userFor, discover, register, sourceOperation, remove,
    async snapshot(context) { return (await registry(context)).current; },
    async publish(context, pluginId, body) {
      const state = await registry(context), { current } = state;
      const record = current.entries.find(entry => entry.pluginId === pluginId);
      if (!record) throw failure(404, "source_not_found", "Development registration not found");
      checkRevision(current, body.expectedRevision);
      if (!Number.isSafeInteger(body.generation) || body.generation !== (record.build?.generation || 0) + 1)
        throw failure(409, "revision_conflict", "Build generation changed");
      return commitBuild(state, record, body.build, { generation: body.generation });
    },
    async readBuild(context, pluginId, digest, path) {
      const { current } = await registry(context);
      const record = current.entries.find(entry => entry.pluginId === pluginId);
      if (!record) throw failure(404, "source_not_found", "Development registration not found");
      const build = [record.build, ...(record.builds || [])].find(value => value?.digest === digest);
      if (!build) throw failure(404, "build_not_found", "Successful build not found");
      const loaded = await contentStore().get(build.ref);
      const content = path === "manifest.json" ? JSON.stringify(loaded.manifest)
        : path === "__revision" ? JSON.stringify({ revision: build.digest }) : loaded.files[buildFilePath(path)];
      if (typeof content !== "string") throw failure(404, "build_file_not_found", "Build file not found");
      return content;
    },
    async start(context, directory, nodeId) {
      const current = (await registry(context)).current;
      const source = await discover(context, { nodeId, directory });
      const plugin = normalizePluginManifest(source.build.manifest);
      const record = { pluginId: plugin.id, name: plugin.name, version: plugin.version, nodeId, devId: "dev-adc", directory };
      const registered = await register(context, record, current.revision);
      const built = await sourceOperation(context, plugin.id, "build", { expectedRevision: registered.revision });
      return { ...built, source: record, registration: "account", buildStatus: "available" };
    }
  });
}
