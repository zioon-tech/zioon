import { resourceError } from "./execution-resource-store.mjs";
import { adcTiming } from "./adc-runtime-timings.mjs";
import { isAdcProviderTool, normalizeAdcProviderArgs } from "./adc-provider-args.mjs";
import { createScopedConnectionService, projectResult } from "./adc-sdk.mjs";

// Keep the historical storage address so removing the plugin never resets
// existing OAuth, delegation, task or workspace records.
const statePrefix = "runtime.plugins.dev.agent-device-cloud.";
function accountState(stateStore, namespace) {
  const key = name => `${statePrefix}${namespace}.${name}`;
  return {
    read: async name => (await stateStore.readKV(key(name)))?.value,
    put: (name, value) => stateStore.writeKV(key(name), structuredClone(value)),
    ...(stateStore.withKVLock ? {
      withLock: (name, operation) => stateStore.withKVLock(key(name),
        locked => operation(accountState(locked, namespace)))
    } : {})
  };
}

export function createAdcConnectionService({
  stateStore, serviceUrl = "https://adc.zioon.tech", redirectOrigins = [],
  fetcher = globalThis.fetch
}) {
  if (!stateStore?.readKV || !stateStore?.writeKV) throw resourceError("adc_connection_state_unavailable", 503);
  const controller = new AbortController(), origin = new URL(serviceUrl).origin;
  if (origin !== serviceUrl) throw new Error("Configure an ADC service origin without a path.");
  const callbackOrigins = [...new Set([...redirectOrigins,
    ...(origin === "https://adc.zioon.tech" ? ["https://workbench.zioon.tech"] : [])])];
  const nativeFetch = (input, options = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url);
    let body = options.body;
    if (url.origin === origin && url.pathname === "/api/auth/oauth2/register"
      && options.method === "POST" && typeof body === "string") {
      const registration = JSON.parse(body), redirects = registration.redirect_uris;
      if (Array.isArray(redirects) && redirects.length && redirects.every(value => {
        const redirect = new URL(value);
        return redirect.protocol === "http:"
          && ["127.0.0.1", "localhost", "[::1]"].includes(redirect.hostname)
          && !redirect.username && !redirect.password;
      })) body = JSON.stringify({ ...registration, application_type: "native" });
    }
    return fetcher(input, { ...options, body,
      signal: AbortSignal.any([controller.signal, ...(options.signal ? [options.signal] : [])]) });
  };
  const current = createScopedConnectionService({
    config: { serviceUrl: origin },
    state: { namespace: name => accountState(stateStore, name) }
  }, { fetcher: nativeFetch, signal: controller.signal });
  const withTransport = (call, operation) => adcTiming("connection.transport", call, () =>
    current.withTransport(call, (transport, signal) => {
      if (!process.env.ZIOON_ADC_TIMING_LOG) return operation(transport, signal);
      const observed = Object.create(transport);
      for (const method of ["status", "discover", "invoke", "task"]) {
        observed[method] = (...args) => adcTiming(`transport.${method}`, call,
          () => transport[method](...args),
          method === "invoke" ? { tool: args[0]?.tool } : {});
      }
      return operation(observed, signal);
    }));
  return {
    ...current,
    withTransport,
    dispose: () => controller.abort(),
    normalizeArgs(tool, args) {
      return isAdcProviderTool(tool) ? normalizeAdcProviderArgs(tool, args) : current.normalizeArgs(tool, args);
    },
    async discover(call) {
      return withTransport(call, (transport, signal) => transport.discover(signal));
    },
    async command(input, call) {
      if (call.principal?.kind !== "account") throw resourceError("adc_account_required", 403);
      const { action } = input;
      if (["connect", "finish", "disconnect"].includes(action)) {
        return current.mutate(call, (_storage, oauth) => action === "connect"
          ? oauth.begin(String(input.redirectUri ?? ""), [...callbackOrigins, ...(call.origin ? [call.origin] : [])],
            input.closeWorkspaces === true, input.expectedGeneration)
            .then(result => ({ ...result, serviceOrigin: origin }))
          : action === "finish" ? oauth.finish(String(input.code ?? ""), String(input.state ?? ""))
            : oauth.disconnect(input.closeWorkspaces === true, input.expectedGeneration));
      }
      if (action !== "status") throw resourceError("adc_connection_action_invalid", 422);
      const state = await current.read(call);
      const sessions = Object.entries(state.workspaces?.sessions ?? {}).filter(([id, value]) =>
        /^wss_[a-z0-9][a-z0-9_-]{15,127}$/.test(id) && value?.expiresAt > Date.now()
        && value.target?.connectionGeneration === (state.generation ?? 1));
      const terminalIds = new Set(Object.values(state.workspaces?.terminals ?? {}).map(value => value.workspaceSessionId));
      const terminals = sessions.filter(([id, value]) => terminalIds.has(id) || value.terminal).length;
      const common = {
        generation: state.generation ?? 1, serviceOrigin: origin,
        links: Object.fromEntries(["devices", "access", "approvals", "teams", "sharing"]
          .map(name => [name, `${origin}/app/${name === "access" ? "agents" : name}`])),
        workspaceImpact: { terminals, files: sessions.length - terminals }
      };
      if (!state.connection) return { ...common, connected: false, devices: [], tasks: [] };
      try {
        return await withTransport(call, async (transport, signal) => {
          const tasks = await Promise.all((state.tasks ?? []).map(async task => {
            if (!["queued", "running", "approval_required"].includes(task.status)) return task;
            const result = projectResult(await transport.task({ invocationId: task.invocationId, waitMs: 0 }, signal), origin);
            await current.rememberTask(call, result);
            return result;
          }));
          return { ...await transport.status(signal), ...await transport.discover(signal), ...common,
            selectedNodeId: (await current.read(call)).selectedNodeId, tasks };
        });
      } catch (error) {
        controller.signal.throwIfAborted();
        call.signal?.throwIfCancelled?.();
        return { ...common, connected: false, devices: [], tasks: state.tasks ?? [],
          message: "ADC connection is unavailable. Reconnect ADC or refresh after the service recovers." };
      }
    }
  };
}
