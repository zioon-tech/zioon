import { ADC_TOOL_MAP } from "./adc-tool-compatibility.mjs";
export function createAdcExecutionController({ provider, withBroker, foregroundWaitMs = 20_000 }) {
  return {
    id: "runtime.adc-execution", stages: ["beforeTool"], timeoutMs: 60_000, maxDecisionBytes: 12 * 1024 * 1024,
    async handle(context) {
      const invocation = context.invocation;
      if (invocation?.target?.provider !== "adc" || !ADC_TOOL_MAP[invocation.toolCall?.name]) return { action: "pass" };
      return withBroker(invocation, async (broker) => {
        await broker.authorizeForReplay(invocation);
        const replay = await broker.readExternalResult?.(invocation);
        if (replay) return { action: "replace-tool-result", result: replay };
        let state;
        try {
          state = await provider.step(invocation, context.signal);
          const deadline = Date.now() + foregroundWaitMs;
          while (state.pending && ["queued", "running"].includes(state.record.status) && Date.now() < deadline) {
            // Ordinary file reads and short commands finish in the same Run.
            // Approval and uncertain outcomes still pause durably for review.
            await provider.connection.withTransport({ ...invocation, signal: context.signal },
              (transport, abort) => transport.task({
                invocationId: state.record.adcInvocationId, waitMs: 1000
              }, abort));
            state = await provider.step(invocation, context.signal);
          }
        }
        catch (error) {
          if (context.signal.cancelled) await provider.cancel(invocation);
          throw error;
        }
        if (state.pending) return { action: "pause", reason: state.reason, data: {
          invocationId: invocation.invocationId, adcInvocationId: state.record.adcInvocationId,
          ...(state.record.jobId ? { jobId: state.record.jobId } : {}), status: state.record.status
        } };
        const result = await broker.persistExternalResult(invocation, state.result);
        return { action: "replace-tool-result", result };
      });
    }
  };
}
