import { resourceError, executionRevision } from "./execution-resource-store.mjs";
export class ExecutionResourceService {
  constructor({ store, router, connection, authorize, monitor = null }) {
    Object.assign(this, { store, router, connection, authorize, monitor });
  }
  async list(context) {
    await this.authorize(context);
    const resources = await this.store.list(context.principal);
    const summaries = context.principal?.kind === "account"
      ? await this.connection.listDelegations?.(context) || [] : [];
    const delegations = summaries.filter(entry => resources.some(resource => resource.id === entry.resourceBindingId))
      .map(entry => ({ ...entry, stale: entry.stale
        || executionRevision(resources.find(resource => resource.id === entry.resourceBindingId)) !== entry.revision }));
    return { enabled: this.router.enabled, resources, delegations };
  }
  async inspect(context, resourceId) {
    await this.authorize(context);
    const resource = await this.store.get(context.principal, resourceId);
    if (!resource) throw resourceError("resource_not_found", 404);
    return this.monitor ? this.monitor(context, resource) : { resource, retirementReady: false,
      blockers: ["consumer_monitor_unavailable"] };
  }
  async legacyDrain(context, resourceId, input) {
    await this.authorize(context);
    if (!this.router.legacyDrain || (!this.router.enabled && input.state !== "active"))
      throw resourceError("adc_resources_disabled");
    if (!await this.store.get(context.principal, resourceId)) throw resourceError("resource_not_found", 404);
    return this.router.legacyDrain.update(context, resourceId, input);
  }
  async dryRun(context, resourceId, input) {
    await this.authorize(context);
    if (Object.keys(input).some(key => key !== "capability") || !["tools", "workspace"].includes(input.capability))
      throw resourceError("resource_dry_run_invalid", 422);
    const target = await this.router.resolveTarget({ ...context, target: { resourceBindingId: resourceId } },
      { admission: true });
    return { admitted: true, target, capability: input.capability };
  }
  async discover(context) {
    await this.authorize(context);
    if (!this.router.enabled) throw resourceError("adc_resources_disabled");
    return this.connection.discover(context);
  }
  async register(context, input) {
    await this.authorize(context);
    if (!this.router.enabled) throw resourceError("adc_resources_disabled");
    if (context.principal.kind !== "account") throw resourceError("resource_human_registration_required");
    if (Object.keys(input).some((key) => !["provider", "providerNodeId", "rootId", "label"].includes(key))
      || input.provider !== "adc") throw resourceError("resource_registration_invalid", 422);
    const state = await this.connection.read(context);
    const binding = await this.connection.withTransport(context, async (transport, signal) => {
      const status = await transport.status(signal), discovery = await transport.discover(signal);
      const node = discovery.devices.find((node) => node.nodeId === input.providerNodeId);
      const root = node?.roots?.find((root) => root.rootId === input.rootId);
      if (!node || !root || !root.path) throw resourceError("resource_not_advertised");
      return { provider: "adc", providerNodeId: node.nodeId, rootId: root.rootId, rootPath: root.path,
        platform: node.platform, adcAccountId: status.accountId, connectionGeneration: state.generation ?? 1,
        label: String(input.label || root.label || node.label).slice(0, 160) };
    });
    await this.router.authorize?.(context, binding);
    // Reuse mappings under a transaction on one borrowed DB connection, even
    // with a one-connection pool. An account change invalidates the result.
    const result = await this.store.register(context.principal, binding);
    if (((await this.connection.read(context)).generation ?? 1) !== binding.connectionGeneration)
      throw resourceError("adc_connection_generation_changed");
    return result;
  }
  async update(context, id, input) {
    await this.authorize(context);
    const { expectedRevision, ...patch } = input;
    return this.store.update(context.principal, id, expectedRevision, patch);
  }
  async delegate(context, id, input) {
    await this.authorize(context);
    if (context.principal.kind !== "account") throw resourceError("resource_human_registration_required");
    if (Object.keys(input).some(key => !["credential", "expectedRevision"].includes(key)))
      throw resourceError("resource_delegation_invalid", 422);
    const binding = await this.store.get(context.principal, id);
    if (!binding || binding.revision !== input.expectedRevision) throw resourceError("resource_revision_conflict", 409);
    const target = await this.router.resolveTarget({ ...context, target: { resourceBindingId: id } }, { admission: true });
    return this.connection.delegate(context, target, input.credential, binding.adcAccountId);
  }
  async revokeDelegation(context, id) {
    await this.authorize(context);
    return this.connection.revokeDelegation(context, id);
  }
}
