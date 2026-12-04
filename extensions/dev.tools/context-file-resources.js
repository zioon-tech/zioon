import { resolveAdcFileBinding } from "../../src/runtime/adc-file-source-identity.mjs";
import { fileReferencePath, fileReferenceSource, sandboxFileReference } from "../../packages/runtime-client/src/file-reference.mjs";

function text(value) {
  return String(value || "").trim();
}

function terminalSessionId(sourceId, activeSessionId = "") {
  const source = text(sourceId);
  if (source === "terminal:active") return text(activeSessionId);
  return source.startsWith("terminal:") ? source.slice("terminal:".length) : "";
}

function findTerminalSession(sourceId, sessions = [], activeSessionId = "") {
  const id = terminalSessionId(sourceId, activeSessionId);
  if (!id) return null;
  return (Array.isArray(sessions) ? sessions : []).find((session) => text(session?.id) === id) || null;
}

function isAbsolutePath(path) {
  return path.startsWith("/") || /^[A-Za-z]:\//.test(path);
}

function normalizePathSegments(path) {
  const value = text(path).replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!value) return "";
  const drive = /^[A-Za-z]:\//.test(value) ? value.slice(0, 2) : "";
  const absolute = value.startsWith("/") || !!drive;
  const body = drive ? value.slice(2) : value;
  const normalized = [];
  for (const part of body.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (normalized.length && normalized[normalized.length - 1] !== "..") normalized.pop();
      else if (!absolute) normalized.push(part);
      continue;
    }
    normalized.push(part);
  }
  const joined = normalized.join("/");
  if (drive) return joined ? `${drive}/${joined}` : `${drive}/`;
  if (absolute) return joined ? `/${joined}` : "/";
  return joined || (value === "." ? "." : "");
}

function inferHomeDirectory(session) {
  const explicit = text(session?.home || session?.home_dir || session?.homeDirectory);
  if (explicit) return normalizePathSegments(explicit);
  const cwd = normalizePathSegments(session?.cwd || session?.initial_cwd);
  const match = cwd.match(/^(\/Users\/[^/]+|\/home\/[^/]+)(?:\/|$)/);
  if (match) return match[1];
  if (cwd === "/root" || cwd.startsWith("/root/")) return "/root";
  return "";
}

function findAdcWorkspace(sourceId, workspaces = []) {
  const source = text(sourceId);
  return (Array.isArray(workspaces) ? workspaces : []).find(workspace =>
    source === `adc:${workspace.id}` || source === `adc-binding:${workspace.resourceBindingId}`) || null;
}

export function snapshotContextExecutionContext(context, { adcWorkspaces = [], adcDirectories = [] } = {}) {
  if (!context || typeof context !== "object" || context.adcWorkspace) return context || null;
  const workspace = findAdcWorkspace(context.sourceId, [...adcWorkspaces, ...adcDirectories]);
  if (!workspace) return context;
  const { id, resourceBindingId, rootPath, label, generation } = workspace;
  return { ...context, adcWorkspace: { id, resourceBindingId, rootPath, label, generation } };
}

export function normalizeContextResourcePath(path, {
  sourceId = "local",
  terminalSessions = [],
  adcWorkspaces = [],
  adcDirectories = [],
  adcFileBindingAliases = [],
  activeSessionId = ""
} = {}) {
  const observedPath = text(path).replace(/:\d+(?::\d+)?$/, "").replace(/\\/g, "/");
  if (!observedPath) return { observedPath: "", canonicalPath: "", resolved: false };
  const resolvedSource = sourceId.startsWith("adc-binding:")
    ? `adc-binding:${resolveAdcFileBinding(sourceId.slice(12), adcFileBindingAliases)}` : sourceId;
  const session = findAdcWorkspace(resolvedSource, [...adcWorkspaces, ...adcDirectories])
    || findTerminalSession(sourceId, terminalSessions, activeSessionId);
  let candidate = observedPath;
  if (candidate === "~" || candidate.startsWith("~/")) {
    const home = inferHomeDirectory(session);
    if (home) candidate = candidate === "~" ? home : `${home}/${candidate.slice(2)}`;
  }
  if (!isAbsolutePath(candidate) && session) {
    const cwd = normalizePathSegments(session?.rootPath || session?.cwd || session?.initial_cwd);
    if (isAbsolutePath(cwd)) candidate = `${cwd}/${candidate}`;
  }
  const canonicalPath = normalizePathSegments(candidate);
  return {
    observedPath,
    canonicalPath,
    resolved: isAbsolutePath(canonicalPath)
  };
}

export function getContextResourceDeviceKey(sourceId, {
  terminalSessions = [],
  adcWorkspaces = [],
  adcFileBindingAliases = [],
  activeSessionId = ""
} = {}) {
  const source = text(sourceId) || "local";
  if (source === "local") return "local";
  if (source.startsWith("sandbox:")) return source;
  const bindingKey = binding => `adc:${resolveAdcFileBinding(binding, adcFileBindingAliases)}`;
  if (source.startsWith("adc-binding:")) return bindingKey(source.slice("adc-binding:".length));
  if (source.startsWith("adc:")) {
    const workspace = adcWorkspaces.find(workspace => workspace.id === source.slice(4));
    return bindingKey(workspace?.resourceBindingId || source.slice(4));
  }
  const session = findTerminalSession(source, terminalSessions, activeSessionId);
  if (session?.provider === "adc")
    return bindingKey(session.resourceBindingId || session.workspaceSessionId || session.id);
  if (!session) return source.startsWith("terminal:") ? source : "local";
  const type = text(session?.type).toLowerCase();
  const host = text(session?.ssh_host || session?.host || session?.hostname || session?.remote_host);
  const user = text(session?.ssh_user || session?.user || session?.username);
  const port = text(session?.ssh_port || session?.port) || "22";
  if (type === "ssh" || host) return `ssh:${user}@${host}:${port}`;
  return session?.nodeId ? `device:${session.nodeId}` : "local";
}

function sourceScore(item, options) {
  const source = text(item?.sourceId);
  if (source.startsWith("sandbox:")) return item.fileReference ? 50 : 40;
  if (source.startsWith("adc:") || source.startsWith("adc-binding:"))
    return findAdcWorkspace(source, options.adcWorkspaces) ? source.startsWith("adc:") ? 45 : 40 : 20;
  if (source.startsWith("terminal:")) {
    const session = findTerminalSession(source, options.terminalSessions, options.activeSessionId);
    const status = text(session?.connectionStatus || session?.connection_status);
    return session && session.active !== false && (!status || status === "connected") ? 30 : 10;
  }
  return item?.sourceExplicit ? 5 : 0;
}

function preferResourceSource(current, candidate, options) {
  return sourceScore(candidate, options) > sourceScore(current, options) ? candidate : current;
}

function unique(values) {
  return [...new Set(values.map(text).filter(Boolean))];
}

export function createContextFileResource(item, options = {}) {
  const executionSession = item?.executionContext?.terminalSession;
  const terminalSessions = executionSession?.id
    ? [
        executionSession,
        ...(Array.isArray(options.terminalSessions) ? options.terminalSessions : [])
          .filter((session) => text(session?.id) !== text(executionSession.id))
      ]
    : options.terminalSessions;
  const executionWorkspace = item?.executionContext?.adcWorkspace;
  const adcWorkspaces = executionWorkspace
    ? [executionWorkspace, ...(options.adcWorkspaces || []).filter(workspace => workspace.id !== executionWorkspace.id)]
    : options.adcWorkspaces;
  const effectiveOptions = { ...options, terminalSessions, adcWorkspaces };
  const sandboxWorkspace = item?.executionContext?.sandboxWorkspace;
  let reference = item?.fileReference;
  if (!reference && sandboxWorkspace) {
    const observed = text(item?.canonicalPath || item?.path || item?.label).replace(/:\d+(?::\d+)?$/, "");
    const candidate = observed.startsWith("/") ? observed
      : observed === "~" || observed.startsWith("~/") ? `/root${observed.slice(1)}`
        : `${sandboxWorkspace.rootPath || "/workspace"}/${observed}`;
    reference = sandboxFileReference(sandboxWorkspace, candidate);
  }
  const confirmedPath = fileReferencePath(reference);
  const rawSourceId = confirmedPath ? fileReferenceSource(reference)
    : text(item?.sourceId || item?.executionContext?.sourceId) || "local";
  const activeSessionId = text(options.activeSessionId);
  const concreteSourceId = rawSourceId === "terminal:active" && activeSessionId
    ? `terminal:${activeSessionId}`
    : rawSourceId;
  const terminal = findTerminalSession(concreteSourceId, terminalSessions, activeSessionId);
  const persistedBinding = (concreteSourceId.startsWith("terminal:")
    || (concreteSourceId.startsWith("adc:") && !findAdcWorkspace(concreteSourceId, options.adcWorkspaces)))
    && text(item?.deviceKey).startsWith("adc:")
    ? text(item.deviceKey).slice(4) : "";
  const sourceId = terminal?.provider === "adc" && terminal.resourceBindingId
    ? `adc-binding:${terminal.resourceBindingId}`
    : persistedBinding ? `adc-binding:${persistedBinding}` : concreteSourceId;
  const normalized = confirmedPath ? { observedPath: item?.path || reference.relativePath || reference.path, canonicalPath: confirmedPath, resolved: true }
    : normalizeContextResourcePath(item?.canonicalPath || item?.path || item?.label, { ...effectiveOptions, sourceId: concreteSourceId });
  if (!normalized.canonicalPath) return null;
  const kind = item?.kind === "folder" || item?.kind === "directory" ? "folder" : "file";
  const currentDeviceKey = getContextResourceDeviceKey(sourceId, effectiveOptions);
  const deviceKey = currentDeviceKey.startsWith("adc:") ? currentDeviceKey
    : item?.pathResolved && item?.deviceKey ? item.deviceKey : currentDeviceKey;
  const identityPath = normalized.resolved
    ? normalized.canonicalPath
    : `${sourceId}:${normalized.canonicalPath}`;
  const resourceKey = `${kind}:${deviceKey}:${identityPath}`;
  return {
    ...item,
    ...(confirmedPath ? { fileReference: reference } : {}),
    kind,
    path: normalized.canonicalPath,
    canonicalPath: normalized.canonicalPath,
    observedPath: text(item?.observedPath) || normalized.observedPath,
    observedPaths: unique([...(item?.observedPaths || []), item?.observedPath, normalized.observedPath]),
    sourceId,
    sourceIds: unique([concreteSourceId, sourceId, ...(item?.sourceIds || [])]),
    sourceExplicit: !!confirmedPath || (typeof item?.sourceExplicit === "boolean"
      ? item.sourceExplicit : !!text(item?.executionContext?.sourceId || item?.sourceId)),
    sources: unique([...(item?.sources || []), item?.source]),
    deviceKey,
    resourceKey,
    resourceAliases: unique([...(item?.resourceAliases || []), item?.resourceKey, resourceKey]),
    rootPath: confirmedPath ? reference.rootPath || sandboxWorkspace?.rootPath || "/workspace" : text(item?.rootPath || findAdcWorkspace(sourceId.startsWith("adc-binding:")
      ? `adc-binding:${resolveAdcFileBinding(sourceId.slice(12), options.adcFileBindingAliases)}` : sourceId,
    [...(adcWorkspaces || []), ...(options.adcDirectories || [])])?.rootPath
      || executionSession?.cwd || findTerminalSession(sourceId, terminalSessions, activeSessionId)?.cwd),
    pathResolved: normalized.resolved
  };
}

function combineResources(current, candidate, options) {
  const preferred = preferResourceSource(current, candidate, options);
  return {
    ...current, ...candidate, ...preferred,
    fileReference: preferred.fileReference || current.fileReference || candidate.fileReference,
    observedPaths: unique([...(current.observedPaths || []), ...(candidate.observedPaths || [])]),
    sourceIds: unique([...(current.sourceIds || []), ...(candidate.sourceIds || [])]),
    sources: unique([...(current.sources || []), ...(candidate.sources || [])]),
    resourceAliases: unique([...(current.resourceAliases || []), ...(candidate.resourceAliases || [])]),
    resourceKey: current.resourceKey,
    canonicalPath: current.canonicalPath,
    path: current.canonicalPath,
    deviceKey: current.deviceKey,
    pathResolved: current.pathResolved || candidate.pathResolved
  };
}

function relativeAlias(path) {
  const value = normalizePathSegments(path);
  return value && !isAbsolutePath(value) && value !== "." && !value.split("/").includes("..") ? value : "";
}

export function mergeContextFileResources(items, options = {}) {
  const merged = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    const candidate = createContextFileResource(item, options);
    if (!candidate) continue;
    const current = merged.get(candidate.resourceKey);
    if (!current) {
      merged.set(candidate.resourceKey, candidate);
      continue;
    }
    merged.set(candidate.resourceKey, combineResources(current, candidate, options));
  }
  // Only unlocated observations can adopt a peer's identity. Explicit browser,
  // terminal and device sources never cross this boundary.
  const peers = [...merged.values()].filter(item => item.pathResolved && item.sourceExplicit);
  for (const candidate of [...merged.values()]) {
    if (candidate.sourceExplicit || candidate.sourceId !== "local") continue;
    if (candidate.pathResolved) {
      const matches = peers.filter(peer => peer.kind === candidate.kind && peer.canonicalPath === candidate.canonicalPath);
      if (matches.length === 1) {
        const peer = merged.get(matches[0].resourceKey);
        merged.set(peer.resourceKey, combineResources(peer, candidate, options));
        merged.delete(candidate.resourceKey);
      }
      continue;
    }
    const alias = relativeAlias(candidate.canonicalPath);
    if (!alias) continue;
    const sameKind = peers.filter(peer => peer.kind === candidate.kind);
    const exact = sameKind.filter(peer => peer.observedPaths.some(path => relativeAlias(path) === alias));
    const matches = exact.length ? exact : sameKind.filter(peer => alias.includes("/")
      ? peer.canonicalPath.endsWith(`/${alias}`)
      : peer.rootPath && peer.canonicalPath === `${normalizePathSegments(peer.rootPath).replace(/\/$/, "")}/${alias}`);
    if (matches.length !== 1) continue;
    const peer = merged.get(matches[0].resourceKey);
    merged.set(peer.resourceKey, combineResources(peer, candidate, options));
    merged.delete(candidate.resourceKey);
  }
  return [...merged.values()];
}

export function resolveContextFileResource(item, peers = [], options = {}) {
  const candidate = createContextFileResource(item, options);
  if (!candidate) return null;
  const merged = mergeContextFileResources([...peers, candidate], options);
  const unresolved = merged.find(resource => resource.resourceKey === candidate.resourceKey);
  if (unresolved) return unresolved;
  const matches = merged.filter(resource => resource.resourceAliases.includes(candidate.resourceKey));
  return matches.length === 1 ? matches[0] : candidate;
}

export function getContextFileResourceKey(item, options = {}) {
  if (item?.resourceKey) return text(item.resourceKey);
  return createContextFileResource(item, options)?.resourceKey || "";
}

export function isKnownFileToolFailure(result) {
  if (result == null) return false;
  if (typeof result === "object") {
    if (result.ok === true || result.success === true) return false;
    if (result.ok === false || result.success === false) return true;
    if (result.error) return true;
    if (["error", "failed", "failure"].includes(text(result.status).toLowerCase())) return true;
  }
  const value = typeof result === "string" ? result : (() => {
    try { return JSON.stringify(result); } catch { return ""; }
  })();
  const head = text(value).slice(0, 320).toLowerCase();
  if (!head || head.startsWith("// file:")) return false;
  if (/^http\s+[45]\d\d\b/.test(head)) return true;
  if (/^(?:error|read error|write error|edit error|edit failed|write failed|write blocked|tool "[^"]+" (?:failed|error))\s*:/.test(head)) return true;
  if (/^(?:missing|invalid args|unknown tool)\b/.test(head)) return true;
  return /\b(?:enoent|no such file|permission denied|operation not permitted)\b/.test(head)
    || head.includes("execution aborted");
}
