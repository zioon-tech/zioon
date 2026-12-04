import { resourceIdentity } from "./execution-resource-store.mjs";

// Store only authority and correlation. Request messages, tools and results stay
// in their existing authoritative Run/receipt stores.
export function adcConsumerContext(context, binding) {
  const identity = resourceIdentity(context.principal);
  const source = context.principal;
  const principal = Object.fromEntries(["version", "kind", "spaceId", "userId", "grantId", "contentScope"]
    .filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  if (source.kind === "account") {
    principal.space = { id: identity.spaceId };
    principal.user = { id: identity.userId };
  }
  return { principal, target: context.target, runId: context.runId,
    invocationId: context.invocationId, adcAccountId: binding.adcAccountId,
    connectionGeneration: binding.connectionGeneration };
}

/** Durable acknowledgement retries reuse invocation metadata; never dispatch work. */
export class AdcConsumptionService {
  constructor({ invocations, connection, originSpaceId = null, intervalMs = 60_000, report = (code) =>
    process.stderr.write(`[adc-consumption] ${code}\n`) }) {
    Object.assign(this, { invocations, connection, originSpaceId, intervalMs, report });
  }
  start() {
    this.timer ||= setInterval(() => { void this.flush(); }, this.intervalMs);
    this.timer.unref();
    void this.flush();
  }
  async complete(context) {
    try {
      await this.invocations.completeConsumption(context);
      // Delivery never holds up a successful model/tool response.
      void this.flush();
    } catch { this.report("durable_confirmation_pending"); }
  }
  flush() {
    if (this.closed) return Promise.resolve();
    if (this.active) return this.active;
    this.active = this.deliver().catch(() => this.report("retry_pending"))
      .finally(() => { this.active = null; });
    return this.active;
  }
  async deliver() {
    await this.invocations.confirmPersistedConsumers(this.originSpaceId);
    for (const record of await this.invocations.consumptionPending(Date.now(), 100, this.originSpaceId)) {
      if (this.closed) break;
      const context = record.consumptionContext;
      try {
        const state = await this.connection.read(context);
        if ((state.generation ?? 1) !== context.connectionGeneration) throw new Error("generation_changed");
        await this.connection.withTransport(context, async (transport, signal) => {
          if (!transport.consumed) throw new Error("consumption_unavailable");
          const status = await transport.status(signal);
          if (status.accountId !== context.adcAccountId) throw new Error("account_changed");
          if (((await this.connection.read(context)).generation ?? 1) !== context.connectionGeneration)
            throw new Error("generation_changed");
          const result = await transport.consumed(record.adcInvocationId, signal);
          if (result?.inputRetirementAccepted !== true) throw new Error("consumption_unconfirmed");
        });
        await this.invocations.update(record, { consumedAt: Date.now() });
      } catch {
        // Persist retry timing so restarts and unavailable old servers cannot
        // repeatedly occupy the first batch. ADC's fallback TTL remains valid.
        await this.invocations.update(record, { consumptionRetryAt: Date.now() + this.intervalMs });
      }
    }
  }
  async dispose() {
    this.closed = true;
    clearInterval(this.timer);
    await this.active;
  }
}
