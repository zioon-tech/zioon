import { resourceError, resourceIdentity, executionRevision } from "./execution-resource-store.mjs";
import { relativeResourcePath } from "./adc-tool-compatibility.mjs";

function legacyFileReference(location, bindings) {
  const identity = JSON.stringify([location.nodeId, location.instanceId, location.resourceId]);
  const matches = bindings.filter(binding => binding.provider === "adc" && binding.state === "active"
    && binding.adcAccountId && binding.providerNodeId && binding.rootId && binding.rootPath
    && binding.legacyTerminalIdentities?.includes(identity));
  // A previously verified identity can span connection reauthorizations,
  // but can never identify different physical devices or directory roots.
  const locations = new Set(matches.map(binding => JSON.stringify([
    binding.adcAccountId, binding.providerNodeId, binding.rootId, binding.rootPath, binding.platform
  ])));
  if (locations.size !== 1) return null;
  const binding = matches[0];
  // The authenticated device already completed the original operation.
  // Reading the file later is independently authorized against this root.
  const relativePath = relativeResourcePath(location.path, binding, { fileRoots: [binding.rootPath] });
  return relativePath ? { provider: "adc", resourceBindingId: binding.id, providerNodeId: binding.providerNodeId,
    rootId: binding.rootId, rootPath: binding.rootPath, relativePath } : null;
}

export class ExecutionResourceRouter {
  constructor({ store, connection, delegated, enabled = false, authorize = null, legacyDrain = null }) {
    Object.assign(this, { store, connection, delegated, enabled, authorize, legacyDrain });
  }
  get supportedToolNames() { return this.delegated.supportedToolNames; }
  getToolDefinitions() { return this.delegated.getToolDefinitions?.() || []; }
  async resolveBinding(request, { admission = false, reconnect = false } = {}) {
    const target = request.target;
    if (!target?.resourceBindingId) {
      if (admission) await this.legacyDrain?.authorizeAdmission(request);
      return { target };
    }
    if (!this.enabled) throw resourceError("adc_resources_disabled");
    resourceIdentity(request.principal);
    let binding = await this.store.get(request.principal, target.resourceBindingId);
    if (!binding || binding.provider !== "adc" || binding.state === "disabled")
      throw resourceError("resource_unavailable");
    if (admission && binding.state !== "active") throw resourceError("resource_draining");
    if ((!admission || target.provider) && (target.provider !== "adc" || executionRevision(binding) !== target.revision
      || binding.providerNodeId !== target.providerNodeId || binding.rootId !== target.rootId
      || binding.connectionGeneration !== target.connectionGeneration)) throw resourceError("resource_binding_changed");
    await this.authorize?.(request, binding);
    const state = await this.connection.read(request);
    if ((state.generation ?? 1) !== binding.connectionGeneration) {
      if (!reconnect || !admission || target.provider || target.serviceDelegationId
        || !["account", "user"].includes(request.principal.kind))
        throw resourceError("adc_connection_generation_changed");
      await this.connection.withTransport(request, async (transport, signal) => {
        const status = await transport.status(signal), discovery = await transport.discover(signal);
        if (status.accountId !== binding.adcAccountId
          || (discovery.accountId && discovery.accountId !== binding.adcAccountId))
          throw resourceError("adc_account_changed");
        const node = discovery.devices.find(device => device.nodeId === binding.providerNodeId);
        const root = node?.roots?.find(root => root.rootId === binding.rootId);
        if (!node || node.platform !== binding.platform || !root
          || root.path !== binding.rootPath || root.writable !== true)
          throw resourceError("adc_resource_grant_changed");
      });
      if (((await this.connection.read(request)).generation ?? 1) !== state.generation)
        throw resourceError("adc_connection_generation_changed");
      binding = await this.store.reconnect(request.principal, binding, state.generation);
      // Fence revocation and another login after discovery and the CAS write.
      return this.resolveBinding({ ...request, target: { ...target, provider: "adc",
        revision: executionRevision(binding), providerNodeId: binding.providerNodeId,
        rootId: binding.rootId, connectionGeneration: binding.connectionGeneration } }, { admission: true });
    }
    return { binding, target: { provider: "adc", resourceBindingId: binding.id, revision: executionRevision(binding),
      providerNodeId: binding.providerNodeId, rootId: binding.rootId,
      connectionGeneration: binding.connectionGeneration,
      ...(target.serviceDelegationId ? { serviceDelegationId: target.serviceDelegationId } : {}) } };
  }
  async resolveContext(request, options) {
    const resolved = await this.resolveBinding(request, options);
    const { binding } = resolved;
    if (!binding) return resolved;
    const discovery = await this.connection.withTransport(request, async (transport, signal) => {
      const discovery = await transport.discover(signal);
      // Older activated integrations do not include the verified account.
      const accountId = discovery.accountId ?? (await transport.status(signal)).accountId;
      if (accountId !== binding.adcAccountId) throw resourceError("adc_account_changed");
      return discovery;
    });
    const node = discovery.devices.find((device) => device.nodeId === binding.providerNodeId);
    const root = node?.roots?.find((root) => root.rootId === binding.rootId);
    if (!node || !root || root.path !== binding.rootPath || node.platform !== binding.platform)
      throw resourceError("adc_resource_grant_changed");
    // Discovery can take time: fence local revocation/revision changes too,
    // not only connection replacement, before returning the remote snapshot.
    await this.resolveBinding({ ...request, target: resolved.target });
    return { ...resolved, discovery };
  }
  async resolveTarget(request, options) {
    return (await this.resolveContext(request, options)).target;
  }
  async admit(request) {
    return { ...request, target: await this.resolveTarget(request, { admission: true }) };
  }
  async resolveInvocation(invocation) {
    if (invocation.target?.resourceBindingId) return { ...invocation, target: await this.resolveTarget(invocation) };
    return this.delegated.resolveInvocation?.(invocation) || invocation;
  }
  async listTools(request) {
    if (!request.target?.resourceBindingId) return this.delegated.listTools(request);
    await this.resolveTarget(request);
    return this.adcTools.listTools(request);
  }
  async invoke(invocation, signal) {
    if (invocation.target?.resourceBindingId) return this.adcTools.invoke(invocation, signal);
    const result = await this.delegated.invoke(invocation, signal);
    if (!this.enabled || !result.ok || !result.legacyFileLocation || !invocation.principal) return result;
    try {
      const fileReference = legacyFileReference(result.legacyFileLocation,
        await this.store.list(invocation.principal));
      return fileReference ? { ...result, fileReference } : result;
    } catch {
      // A completed write stays completed even if its preview binding has
      // been removed or is unavailable. Preview still checks current access.
      return result;
    }
  }
}
