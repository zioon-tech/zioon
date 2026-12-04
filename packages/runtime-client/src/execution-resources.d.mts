export type ResourceReference = { resourceBindingId: string } | { nodeId: string };
export type AdcTarget = {
  provider: "adc"; resourceBindingId: string; revision: number;
  providerNodeId: string; rootId: string; connectionGeneration: number;
  serviceDelegationId?: string;
};
export function normalizeExecutionTarget(value: unknown): ResourceReference | undefined;
export class ExecutionResourcesClient {
  constructor(request: (path: string, options?: object) => Promise<unknown>);
  list(): Promise<unknown>; discover(): Promise<unknown>;
  register(input: object): Promise<unknown>; update(id: string, input: object): Promise<unknown>;
  delegate(id: string, input: object): Promise<unknown>; revokeDelegation(id: string): Promise<unknown>;
  inspect(id: string): Promise<unknown>; dryRun(id: string, capability?: "tools" | "workspace"): Promise<unknown>;
  legacyDrain(id: string, input: { nodeId: string; resourceId: string; instanceId: string;
    state: "active" | "draining"; expectedRevision: number }): Promise<unknown>;
}
