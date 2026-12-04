import { OpenAICompatibleEngine, CancellationController } from "../../../../packages/runtime/dist/index.js";
import { hashExtension } from "../../../../packages/runtime-client/src/extension-package.mjs";
import { contentHash } from "../../../../packages/plugin-sdk/src/runtime-workflow.mjs";
import { extensionAccountId } from "./run-bindings.mjs";

const fail = (code, message = code) => { throw Object.assign(new Error(message), { code, statusCode: 409, retryable: false }); };
const profileId = (listingId, providerId, modelId) => `extension.${hashExtension([listingId, providerId, modelId])}`;
// Older Hosts omit this additive generation-setting discovery field. Execution
// capabilities and identity must still match the immutable package exactly.
const executionModel = ({ supportsThinkingEffort, supportsTemperature, ...model }) => model;
export const isExtensionModel = (model) => String(model?.profileId || "").startsWith("extension.");
// A symbol cannot be supplied by HTTP/JSON metadata. Only the server's
// capability broker may provide a separately authorized source-side Run.
export const SHARED_MODEL_EXECUTION = Symbol("sharedModelExecution");

/** Account discovery is metadata-only and never activates an execution resource. */
export class AccountExtensionModelCatalog {
  constructor({ marketplace }) { this.marketplace = marketplace; }
  async update(input, principal) {
    const selected = (await this.list(principal)).find(m => m.id === input?.id);
    if (!selected) fail("extension_model_unavailable");
    const allowed = new Set(["id", "label", "temperature", "maxOutputTokens", "metadata", "capabilities"]);
    if (Object.keys(input).some(key => !allowed.has(key))) fail("extension_model_settings_invalid");
    const settings = {};
    for (const key of ["label", "temperature", "maxOutputTokens"]) {
      if (Object.hasOwn(input, key)) settings[key] = input[key];
    }
    const metadataKeys = ["description", "contextWindowTokens", "maxInputTokens", "maxOutputTokens", "pricing", "stream"];
    if (input.metadata && (typeof input.metadata !== "object" || Array.isArray(input.metadata)
      || Object.keys(input.metadata).some(key => !metadataKeys.includes(key))))
      fail("extension_model_settings_invalid");
    for (const key of metadataKeys) {
      if (input.metadata && Object.hasOwn(input.metadata, key))
        settings[key === "maxOutputTokens" ? "outputTokenLimit" : key] = input.metadata[key];
    }
    const capabilityKeys = ["thinkingEffort", "thinkingMode", "supportsImage", "preservedThinking", "interleavedThinking"];
    if (input.capabilities && (typeof input.capabilities !== "object" || Array.isArray(input.capabilities)
      || Object.keys(input.capabilities).some(key => !capabilityKeys.includes(key))))
      fail("extension_model_settings_invalid");
    for (const key of capabilityKeys) {
      if (input.capabilities && Object.hasOwn(input.capabilities, key)) settings[key] = input.capabilities[key];
    }
    if (settings.thinkingEffort != null && !["auto", "low", "medium", "high", "xhigh", "max"].includes(settings.thinkingEffort))
      fail("extension_model_settings_invalid");
    if (settings.thinkingMode != null && !["auto", "on", "off"].includes(settings.thinkingMode))
      fail("extension_model_settings_invalid");
    for (const key of ["stream", "supportsImage", "preservedThinking", "interleavedThinking"]) {
      if (settings[key] != null && typeof settings[key] !== "boolean") fail("extension_model_settings_invalid");
    }
    // Package discovery supplies defaults, not a read-only capability policy.
    // Keep account overrides editable just like ordinary model profiles.
    if (settings.label != null && (typeof settings.label !== "string" || !settings.label.trim() || settings.label.length > 200))
      fail("extension_model_settings_invalid");
    if (settings.description != null && (typeof settings.description !== "string" || settings.description.length > 500))
      fail("extension_model_settings_invalid");
    if (settings.temperature != null && (typeof settings.temperature !== "number"
      || !Number.isFinite(settings.temperature) || settings.temperature < 0 || settings.temperature > 2))
      fail("extension_model_settings_invalid");
    if (settings.temperature != null && settings.temperature !== 1 && selected.capabilities.supportsTemperature === false)
      fail("extension_model_settings_unsupported", "此模型的 Temperature 由上游固定为 1；请填 1 或留空，其他设置仍可保存");
    for (const key of ["maxOutputTokens", "contextWindowTokens", "maxInputTokens", "outputTokenLimit"]) {
      if (settings[key] != null && (!Number.isSafeInteger(settings[key]) || settings[key] < 1))
        fail("extension_model_settings_invalid", `${key} 必须是正整数`);
    }
    if (settings.pricing != null) {
      const pricing = settings.pricing;
      if (typeof pricing !== "object" || Array.isArray(pricing)
        || Object.keys(pricing).some(key => !["inputPerMTok", "outputPerMTok", "currency"].includes(key))
        || (pricing.currency != null && pricing.currency !== "USD"))
        fail("extension_model_settings_invalid");
      for (const key of ["inputPerMTok", "outputPerMTok"]) {
        if (pricing[key] != null && (typeof pricing[key] !== "number" || !Number.isFinite(pricing[key]) || pricing[key] < 0))
          fail("extension_model_settings_invalid", "Token 价格必须是非负数");
      }
    }
    await this.marketplace.transaction(extensionAccountId(principal), undefined, async state => {
      const install = state.installations[selected.extension.listingId];
      if (!install?.enabled || install.executionEpoch !== selected.extension.epoch) fail("extension_model_unavailable");
      install.modelSettings ||= {};
      const next = { ...install.modelSettings[selected.id] };
      for (const [key, value] of Object.entries(settings)) {
        if (value == null || (["thinkingEffort", "thinkingMode"].includes(key) && value === "auto")) delete next[key];
        else next[key] = value;
      }
      const window = next.contextWindowTokens || selected.extension.model.contextWindow || 1048576;
      if ([next.maxInputTokens, next.outputTokenLimit, next.maxOutputTokens].some(value => value > window))
        fail("extension_model_settings_invalid", "输入、输出 Token 设置不能超过 Context Window");
      install.modelSettings[selected.id] = next;
      return {};
    });
    return { profile: (await this.list(principal)).find(m => m.id === selected.id) };
  }
  async list(principal) {
    const accountId = extensionAccountId(principal);
    if (!accountId) return [];
    const snapshot = await this.marketplace.snapshot(accountId);
    return snapshot.entries.flatMap((entry) => {
      const install = entry.installation;
      if (!install?.enabled || entry.installedRelease?.artifact?.kind !== "plugin") return [];
      const declared = entry.installedRelease.artifact.plugin.capabilities.filter((c) => c.kind === "model" && c.models);
      const providers = declared.length ? declared : (install.validation?.handlers || []).filter((h) => h.kind === "model");
      return providers.flatMap((provider) => provider.models.map((model) => {
        const settings = install.modelSettings?.[profileId(entry.id, provider.id, model.id)] || {};
        return ({
        id: profileId(entry.id, provider.id, model.id), providerId: `extension.${hashExtension([entry.id, provider.id])}`,
        providerType: "openai", model: model.id, label: settings.label || model.name,
        temperature: settings.temperature, maxOutputTokens: settings.maxOutputTokens,
        supportsStreaming: settings.stream ?? model.supportsStreaming, supportsTools: model.supportsTools,
        supportsImages: settings.supportsImage ?? model.supportsImages === true,
        contextWindow: settings.contextWindowTokens || model.contextWindow,
        capabilities: { supportsImage: settings.supportsImage ?? model.supportsImages === true, supportsTools: model.supportsTools,
          supportsTemperature: model.supportsTemperature !== false,
          supportsThinking: settings.thinkingMode != null || (model.id.toLowerCase().includes("deepseek") && model.supportsThinkingEffort === true),
          supportsThinkingEffort: settings.thinkingEffort != null || model.supportsThinkingEffort === true, thinkingEffort: settings.thinkingEffort,
          thinkingMode: settings.thinkingMode, preservedThinking: settings.preservedThinking === true,
          interleavedThinking: settings.interleavedThinking === true },
        supportsTemperature: model.supportsTemperature !== false,
        limits: { contextWindowTokens: settings.contextWindowTokens || model.contextWindow,
          maxInputTokens: settings.maxInputTokens, maxOutputTokens: settings.outputTokenLimit },
        metadata: { source: "account-extension", readOnly: false, description: settings.description,
          stream: settings.stream ?? model.supportsStreaming,
          contextWindowTokens: settings.contextWindowTokens || model.contextWindow,
          maxInputTokens: settings.maxInputTokens, maxOutputTokens: settings.outputTokenLimit,
          pricing: settings.pricing },
        credentialConfigured: !!install.config
          && (!entry.installedRelease.artifact.plugin.connection?.required || !!install.config.credentialsFile), extension: {
          listingId: entry.id, providerId: provider.id, epoch: install.executionEpoch, model
        }
      }); }));
    });
  }
  async resolve(requested, principal) {
    const models = await this.list(principal);
    const selected = models.find((m) => m.id === requested?.profileId);
    if (!selected || (requested.providerId && requested.providerId !== selected.providerId)
      || (requested.modelId && requested.modelId !== selected.model)) fail("extension_model_unavailable");
    return { profileId: selected.id, providerId: selected.providerId, modelId: selected.model, label: selected.label };
  }
}

/** A per-Run model proxy. Model Node routing is independent of tool routing. */
export class AccountExtensionModelEngine {
  constructor({ engine, runs, execution, catalog, authorize = async () => {} }) {
    this.engine = engine; this.runs = runs; this.execution = execution; this.catalog = catalog;
    this.authorize = authorize; this.id = engine.id;
  }
  async prepare(request, context) {
    if (!isExtensionModel(request.model) || request.metadata?.extensionInvocation || request.metadata?.pluginToolInvocation) return {};
    const selected = (await this.catalog.list(request.principal)).find((m) => m.id === request.model.profileId);
    if (!selected || request.model.modelId !== selected.model || request.model.providerId !== selected.providerId) fail("extension_model_unavailable");
    const entry = selected.extension;
    const resolved = await this.execution.executionFor(request, entry.listingId, entry.epoch);
    await this.authorize(request);
    const resourceTarget = await this.execution.authorizeHost(request, resolved.install, {
      modelOnly: true, reconnect: !context.resumed && !context.preview,
      target: context.resumed ? request.metadata?.extensionModelPlan?.resourceTarget : undefined
    });
    const plan = { profileId: selected.id, listingId: entry.listingId, providerId: entry.providerId,
      model: entry.model, epoch: entry.epoch, digest: resolved.artifact.digest, configDigest: resolved.configDigest,
      ...(resourceTarget ? { resourceTarget } : {}),
       settings: {
         temperature: selected.supportsTemperature === false ? undefined : selected.temperature,
         maxOutputTokens: selected.limits.maxOutputTokens
           ? Math.min(selected.maxOutputTokens || selected.limits.maxOutputTokens, selected.limits.maxOutputTokens)
           : selected.maxOutputTokens,
         stream: selected.supportsStreaming, supportsImage: selected.supportsImages,
         thinkingMode: selected.capabilities.thinkingMode, thinkingEffort: selected.capabilities.thinkingEffort
       } };
    if (context.resumed) {
      delete plan.settings;
      if (request.metadata?.extensionModelPlan?.settings)
        plan.settings = request.metadata.extensionModelPlan.settings;
    }
    if (context.resumed && contentHash(request.metadata?.extensionModelPlan) !== contentHash(plan)) fail("extension_model_plan_changed");
    return { metadata: { extensionModelPlan: plan } };
  }
  async *streamTurn(request) {
    if (!isExtensionModel(request.model)) { yield* this.engine.streamTurn(request); return; }
    if (request.preview) {
      const plan = request.metadata?.extensionModelPlan;
      if (!plan || plan.profileId !== request.model.profileId) fail("extension_model_plan_missing");
      const current = await this.execution.marketplace.assertExecution(extensionAccountId(request.principal), plan.listingId, plan.epoch);
      if (current.artifactDigest !== plan.digest || current.configDigest !== plan.configDigest) fail("extension_model_plan_changed");
      const previewEngine = new OpenAICompatibleEngine({
        id: `account-model:${plan.providerId}`, endpoint: "https://models.zioon.invalid/chat/completions",
         model: plan.model.id, supportsStreaming: plan.settings?.stream ?? plan.model.supportsStreaming,
        temperature: plan.settings?.temperature, maxOutputTokens: plan.settings?.maxOutputTokens,
        transport: async () => { fail("extension_preview_execution_denied"); }
      });
      const iterator = previewEngine.streamTurn(request.metadata?.modelOnly === true
        ? { ...request, tools: [], modelOptions: this.modelOptions(plan, request) }
        : { ...request, modelOptions: this.modelOptions(plan, request) })[Symbol.asyncIterator]();
      try {
        const first = await iterator.next();
        if (first.done || first.value.type !== "model.request") fail("extension_model_preview_missing");
        yield first.value;
      } finally { await iterator.return?.(); }
      return;
    }
    const run = request[SHARED_MODEL_EXECUTION] || await this.runs.get(request.runId);
    const plan = run?.metadata?.extensionModelPlan;
    if (!run || !plan || plan.profileId !== request.model.profileId
      || plan.model.id !== request.model.modelId || extensionAccountId(run.principal) !== extensionAccountId(request.principal)) {
      fail("extension_model_plan_missing");
    }
    const modelOnly = run.metadata?.modelOnly === true;
    const modelRequest = modelOnly ? { ...request, tools: [] } : request;
    const cancellation = new CancellationController();
    const parent = request.signal.onCancel((reason) => cancellation.cancel(reason));
    if (request.signal.cancelled) cancellation.cancel(request.signal.reason);
    let resolved;
    const verify = async () => {
      await this.authorize(run);
      const current = await this.execution.marketplace.assertExecution(extensionAccountId(run.principal), plan.listingId, plan.epoch);
      if (current.artifactDigest !== plan.digest || current.configDigest !== plan.configDigest) fail("extension_model_plan_changed");
      const config = await this.execution.resolveConfig(current.install.config, run.principal);
      if (resolved && contentHash(config) !== contentHash(resolved.install.config)) fail("extension_model_node_changed");
      await this.execution.authorizeHost(run, { ...current.install, config },
        { modelOnly: true, target: plan.resourceTarget });
      return current;
    };
    let guard, guardError, iterator;
    // Timer and dispatch boundaries may overlap. Share only an in-flight
    // verification; subsequent boundaries always start a fresh check.
    const fixed = () => {
      if (!guard) guard = verify().finally(() => { guard = null; });
      return guard;
    };
    const timer = setInterval(() => {
      if (!guard) void fixed().catch((error) => {
        guardError = error; cancellation.cancel("extension-model-revoked");
      });
    }, 500);
    timer.unref();
    try {
      resolved = await this.execution.executionFor(run, plan.listingId, plan.epoch);
      await fixed();
      const binding = this.execution.bridge.binding(resolved.install, resolved.artifact, extensionAccountId(run.principal));
      const context = { principal: run.principal, policy: run.policy, signal: cancellation.signal,
        runId: request.runId, attemptId: request.attemptId, turn: request.turn, sessionId: run.sessionId,
        consumerKind: request.modelRequestId ? "plugin-model" : "model",
        consumptionParentInvocationId: request.consumerInvocationId,
        consumerTranscriptSpaceId: request[SHARED_MODEL_EXECUTION]
          ? run.metadata?.sharedDestination?.spaceId
          : run.principal?.contentScope?.originSpaceId || run.principal?.spaceId || run.principal?.space?.id,
        invocationId: `model:${hashExtension([
          request.runId, request.attemptId, request.turn, plan,
          ...(request.modelRequestId ? [request.modelRequestId] : [])
        ])}`,
        authorize: fixed, ...(plan.resourceTarget ? { target: plan.resourceTarget } : {}) };
      const description = await this.execution.bridge.ensure(binding, resolved.artifact, context, { warm: true });
      const handler = description.handlers.find((h) => h.kind === "model" && h.id === plan.providerId);
      const model = handler?.models.find((m) => m.id === plan.model.id);
      if (!model || contentHash(executionModel(model)) !== contentHash(executionModel(plan.model))) fail("extension_model_catalog_changed");
      if (modelRequest.tools.length && !model.supportsTools) fail("extension_model_tools_unsupported");
       if (!(plan.settings?.supportsImage ?? model.supportsImages) && request.messages.some((m) => Array.isArray(m.content)
        && m.content.some((part) => part.type === "image_url"))) fail("extension_model_images_unsupported");
      await this.execution.marketplace.recordValidation(extensionAccountId(run.principal), plan.listingId, plan.epoch,
        description.handlers.filter((h) => h.kind === "tool").map((h) => ({
          name: h.id, description: h.description, inputSchema: h.inputSchema, execution: h.execution
        })), description);
      const transport = async (input) => {
        // The handler receives OpenAI request data; upstream URLs and credentials
        // are supplied by the installed module and its execution-side connection.
        iterator = this.execution.bridge.invokeStream(binding, description, handler, JSON.parse(input.body), context)[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done || first.value.type !== "headers") fail("extension_model_headers");
        const { status, headers } = first.value.payload;
        const decoder = new TextDecoder("utf-8", { fatal: true });
        let consumed = false;
        const body = { async *[Symbol.asyncIterator]() {
          if (consumed) fail("extension_model_body_consumed");
          consumed = true;
          let completed = false;
          try {
            while (true) {
              const item = await iterator.next();
              if (item.done) fail("extension_model_incomplete");
              if (item.value.type === "result") {
                if (!item.value.payload?.complete) fail("extension_model_incomplete");
                completed = true;
                const tail = decoder.decode();
                if (tail) yield tail;
                return;
              }
              if (item.value.type !== "chunk") fail("extension_model_chunk");
              yield decoder.decode(Buffer.from(item.value.payload, "base64"), { stream: true });
            }
          } finally { if (!completed) await iterator.return?.(); }
        } };
        const text = async () => { let value = ""; for await (const chunk of body) value += chunk; return value; };
        return { ok: status >= 200 && status < 300, status, headers, body,
          text, json: async () => JSON.parse(await text()) };
      };
      const engine = new OpenAICompatibleEngine({
        id: `account-model:${plan.providerId}`, endpoint: "https://models.zioon.invalid/chat/completions",
         model: model.id, supportsStreaming: plan.settings?.stream ?? model.supportsStreaming, transport, observeTimings: true,
        temperature: plan.settings?.temperature, maxOutputTokens: plan.settings?.maxOutputTokens
      });
      for await (const event of engine.streamTurn({ ...modelRequest, signal: cancellation.signal,
        modelOptions: this.modelOptions(plan, request) })) {
        if (modelOnly && event.type === "tool.call") fail("extension_model_tools_denied");
        yield event;
      }
      await fixed();
    } catch (error) { throw guardError || error; }
    finally {
      clearInterval(timer); parent.dispose();
      await iterator?.return?.();
      await guard;
    }
  }
  modelOptions(plan, request) {
    // Discovery defaults must not discard explicit per-Run options. Older
    // Providers lack additive capability fields; the device adapter validates
    // the options its upstream accepts.
    return { ...request.modelOptions,
      ...(plan.settings?.thinkingMode ? { thinkingMode: plan.settings.thinkingMode } : {}),
      ...(plan.settings?.thinkingEffort
      ? { thinkingEffort: plan.settings.thinkingEffort } : {}) };
  }
}
