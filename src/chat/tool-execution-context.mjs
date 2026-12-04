const FILE_TOOLS = new Set(["read", "fsread", "write", "fswrite", "edit", "fsedit", "tree", "glob", "grep", "bash", "sandboxread", "sandboxwrite"]);

export function needsFileExecutionContext(tool) {
  const source = String(tool?.executionContext?.sourceId || "");
  return !!tool?.runId && !tool.fileReference && (!source || source.startsWith("terminal:zterminal1:"))
    && (FILE_TOOLS.has(String(tool.name || "").toLowerCase()) || (!tool.name && tool.kind === "tool"));
}

// The old session ID contains an immutable connector instance and workspace.
// Labels alone are not a device identity. Aliases are written by the migration,
// on the server-owned resource; the registration API cannot set these fields.
export function legacyTerminalIdentity(value) {
  const parts = String(value || "").replace(/^terminal:/, "").split(":");
  if (parts.length !== 5 || parts[0] !== "zterminal1" || !parts[4]) return "";
  try {
    const identity = parts.slice(1, 4).map(decodeURIComponent);
    return identity.every((part, index) => part.startsWith(["node:", "instance:", "workspace:"][index])
      && part.length > ["node:", "instance:", "workspace:"][index].length) ? JSON.stringify(identity) : "";
  } catch { return ""; }
}

function requestFileContext(data, resources) {
  const original = data.executionContext;
  if (original?.sourceId && !original.sourceId.startsWith("terminal:zterminal1:")) return original;
  let args = data.arguments || data.args || {};
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { return null; }
  }
  const identity = legacyTerminalIdentity(args?.session_id || original?.sourceId);
  if (!identity || !FILE_TOOLS.has(String(data.name || "").toLowerCase())) return null;
  const matches = (resources || []).filter(resource => resource.provider === "adc" && resource.state === "active"
    && resource.legacyTerminalIdentities?.includes(identity));
  const identities = new Set(matches.map(resource => JSON.stringify([
    resource.adcAccountId, resource.providerNodeId, resource.rootId, resource.rootPath, resource.platform
  ])));
  if (identities.size !== 1) return null;
  const resource = matches[0];
  if (!resource?.id || !resource.adcAccountId || !resource.providerNodeId || !resource.rootId || !resource.rootPath) return null;
  return { provider: "adc", sourceId: `adc-binding:${resource.id}`,
    legacyTerminalIdentity: identity,
    target: { provider: "adc", resourceBindingId: resource.id },
    adcWorkspace: { resourceBindingId: resource.id, rootPath: resource.rootPath, label: resource.label } };
}

function callId(tool) {
  if (tool.toolCallId) return String(tool.toolCallId);
  const id = String(tool.id || "");
  if (!id.startsWith("tool:")) return id;
  try { return decodeURIComponent(id.split(":").slice(2).join(":")); } catch { return ""; }
}

// A tool call's original Runtime request is authoritative. Paths and the active
// device cannot establish where a historical call ran.
export function restoreToolExecutionContexts(tools, events, { resources = [] } = {}) {
  const requests = new Map();
  const completed = new Map();
  for (const event of events || []) {
    if (event?.type === "tool.completed" && event.runId && event.data?.executionContext?.provider === "sandbox") {
      const key = JSON.stringify([event.runId, event.data.callId]);
      const value = { executionContext: event.data.executionContext,
        ...(event.data.ok === true && event.data.fileReference ? { fileReference: event.data.fileReference } : {}) };
      if (completed.has(key) && JSON.stringify(completed.get(key)) !== JSON.stringify(value)) completed.set(key, null);
      else if (!completed.has(key)) completed.set(key, value);
      continue;
    }
    if (event?.type !== "tool.requested" || !event.runId) continue;
    const data = event.data || {};
    const id = String(data.callId || data.id || "");
    if (!id) continue;
    const key = JSON.stringify([event.runId, id]);
    const value = requestFileContext(data, resources);
    if (!value) continue;
    if (requests.has(key) && (requests.get(key) === null
      || JSON.stringify(requests.get(key)) !== JSON.stringify(value))) {
      requests.set(key, null);
    } else requests.set(key, value);
  }
  return tools.map(tool => {
    if (!needsFileExecutionContext(tool)) return tool;
    const actual = completed.get(JSON.stringify([tool.runId, callId(tool)]));
    if (actual) return { ...tool, ...actual };
    const context = requests.get(JSON.stringify([tool.runId, callId(tool)]));
    return context ? { ...tool, executionContext: context } : tool;
  });
}
