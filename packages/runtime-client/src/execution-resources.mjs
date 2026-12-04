const fail = (message) => { throw Object.assign(new Error(message), { statusCode: 422, code: "invalid_execution_target" }); };
/** Public admission accepts a binding reference, never a client-built snapshot. */
export function normalizeExecutionTarget(value) {
  if (value == null) return undefined;
  if (typeof value !== "object" || Array.isArray(value)) fail("target must be an object");
  const keys = Object.keys(value);
  if (keys.length === 1 && typeof value.resourceBindingId === "string"
    && /^erb_[a-f0-9]{32}$/.test(value.resourceBindingId)) {
    return { resourceBindingId: value.resourceBindingId };
  }
  if (keys.length === 1 && typeof value.nodeId === "string"
    && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value.nodeId)) {
    return { nodeId: value.nodeId };
  }
  fail("Choose one registered resourceBindingId or legacy nodeId");
}

export class ExecutionResourcesClient {
  constructor(request) { this.request = request; }
  list() { return this.request("/v1/execution-resources"); }
  discover() { return this.request("/v1/execution-resources/discover", { method: "POST", body: {} }); }
  register(input) { return this.request("/v1/execution-resources", { method: "POST", body: input }); }
  update(id, input) { return this.request(`/v1/execution-resources/${encodeURIComponent(id)}`, { method: "PATCH", body: input }); }
  delegate(id, input) { return this.request(`/v1/execution-resources/${encodeURIComponent(id)}/delegations`, { method: "POST", body: input }); }
  revokeDelegation(id) { return this.request(`/v1/execution-resources/delegations/${encodeURIComponent(id)}`, { method: "DELETE" }); }
  inspect(id) { return this.request(`/v1/execution-resources/${encodeURIComponent(id)}/inspect`); }
  legacyDrain(id, input) { return this.request(`/v1/execution-resources/${encodeURIComponent(id)}/legacy-drain`,
    { method: "PATCH", body: input }); }
  dryRun(id, capability = "tools") { return this.request(`/v1/execution-resources/${encodeURIComponent(id)}/dry-run`,
    { method: "POST", body: { capability } }); }
}
