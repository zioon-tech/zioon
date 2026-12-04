import { shutdownTelemetry } from "./telemetry/bootstrap.mjs";
import { homedir } from "node:os";
import { readFile, mkdir, statfs } from "node:fs/promises";
import { createHash } from "node:crypto";
import { AccountWorkspaceProvisioner } from "./sandbox/account-workspace-provisioner.mjs";
import { AliyunAccountStorage } from "./sandbox/aliyun-account-storage.mjs";
import { AccountRuntimeGateway } from "./accounts/account-runtime-gateway.mjs";
import { sandboxConfig } from "../../../packages/sandbox/src/config.mjs";
import { ManagedSandboxProvider } from "../../../packages/sandbox/src/provider.mjs";
import { SandboxToolBroker } from "./sandbox/sandbox-tool-broker.mjs";
import { PostgresSandboxStore } from "./sandbox/postgres-sandbox-store.mjs";
import { createSandboxHttpHandler } from "./sandbox/sandbox-http-handler.mjs";
import { ManagedNodeToolRouter } from "./sandbox/managed-node-router.mjs";
import { ExecutionResourceStore } from "./execution-resource-store.mjs";
import { createAdcResourceMonitor } from "./adc-resource-monitor.mjs";
import { LegacyResourceDrain } from "./legacy-resource-drain.mjs";
import { ExecutionResourceRouter } from "./execution-resource-router.mjs";
import { createAdcConnectionService } from "./adc-connection-service.mjs";
import { createAdcConnectionHttpHandler } from "./adc-connection-http-handler.mjs";
import { AdcInvocationStore } from "./adc-invocation-store.mjs";
import { AdcConsumptionService } from "./adc-consumption-service.mjs";
import { AdcToolProvider } from "./adc-tool-provider.mjs";
import { AdcExtensionHostAdapter, adcBindingId } from "./adc-extension-host-adapter.mjs";
import { createDeviceComponentRelease } from "./device-component-release.mjs";
import { createAdcExecutionController } from "./adc-execution-controller.mjs";
import { ExecutionResourceService } from "./execution-resource-service.mjs";
import { createExecutionResourceHttpHandler } from "./execution-resource-http-handler.mjs";
import { canReadPersonalAdcDeviceSummary, createAdcWorkspaceService } from "./adc-workspace-service.mjs";
import { createAdcWorkspaceHttpHandler } from "./adc-workspace-http-handler.mjs";
import { SandboxTerminalService } from "./sandbox/sandbox-terminal-service.mjs";
import { join } from "node:path";
import process from "node:process";
import { clearTimeout, setTimeout } from "node:timers";
import { fileURLToPath, URL } from "node:url";
import pg from "pg";
import {
  CancellationController,
  createAgentExecutor,
  OpenAICompatibleEngine
} from "../../../packages/runtime/dist/index.js";
import { RuntimeAccessControl } from "./access-control.mjs";
import { AccountAccessControl } from "./accounts/account-access-control.mjs";
import { PostgresSharedSpaceStore } from "./spaces/postgres-shared-space-store.mjs";
import { SpaceExecutionStore } from "./spaces/space-execution-store.mjs";
import { createSharedCollaborationPersistence } from "./spaces/collaboration-persistence.mjs";
import { createDocumentTransfer } from "./spaces/document-transfer.mjs";
import { createSharedFolderTransfer } from "./sharing/shared-folder-transfer.mjs";
import { createAuthorizedWorkbenchStore } from "./spaces/authorized-workbench-store.mjs";
import { createSessionManagerSharingService } from "./sharing/session-manager-sharing-service.mjs";
import { createSpaceHttpHandler } from "./spaces/space-http-handler.mjs";
import { SpaceCapabilityBroker, SharedSpaceRuntime, sharedModelBinding } from "./spaces/space-runtime.mjs";
import { createProviderCapabilities } from "./spaces/provider-capabilities.mjs";
import { PostgresSharingStore } from "./sharing/postgres-sharing-store.mjs";
import { AccountModelSharing, borrowedModelShare } from "./sharing/model-sharing.mjs";
import { createSharingHttpHandler } from "./sharing/sharing-http-handler.mjs";
import { SharedFolderOperations } from "./sharing/shared-folder-operations.mjs";
import { createDocumentLinkHttpHandler } from "./sharing/document-link-http-handler.mjs";
import { createDocumentPresenceHttpHandler } from "./sharing/document-presence-http-handler.mjs";
import { createPlatformNodePolicy } from "./accounts/platform-node-policy.mjs";
import { PostgresAccountStore } from "./accounts/postgres-account-store.mjs";
import { createOidcProvider } from "./accounts/oidc-provider.mjs";
import { createSharedAccountProvider, sharedAccountKey } from "./accounts/shared-account-provider.mjs";
import { createAccountAppHandoff } from "./accounts/account-app-handoff.mjs";
import { PlatformAdminService } from "./platform-admin/service.mjs";
import { createPlatformAdminHandler } from "./platform-admin/http-handler.mjs";
import { createAdminDirectoryClient } from "./platform-admin/directory-client.mjs";
import { createAdminServiceHealth } from "./platform-admin/service-health.mjs";
import { createMemoryAccountAuthorization } from "./accounts/memory-account-connection.mjs";
import { authorizeMemoryContext } from "./accounts/memory-delegation.mjs";
import { createAccountExecutionAuthority } from "./accounts/execution-authority.mjs";
import { bindRuntimeDataDirectory } from "./accounts/data-directory-binding.mjs";
import { createAgentRunnerPluginService } from "./agent-runner-plugin-service.mjs";
import { createAssetHttpHandler } from "./asset-http-handler.mjs";
import { AssetInputEngine } from "./asset-input-engine.mjs";
import { AssetService } from "./asset-service.mjs";
import { createRuntimeCollaborationService } from "./collaboration-service.mjs";
import {
  createDeviceServiceHttpHandler,
  createDeviceServiceWebSocketHandler
} from "./device-service-http-handler.mjs";
import { EnvironmentCredentialProvider } from "./environment-credential-provider.mjs";
import { createMailService, createMailHttpHandler } from "./mail-service.mjs";
import { createMailManagementPluginService } from "./mail-management-service.mjs";
import { buildMailProfilePatch } from "../../../extensions/dev.mail/mail-runtime-shared.js";
import { createFetchModelTransport } from "./fetch-model-transport.mjs";
import { LocalFilesystemBlobStore } from "./local-filesystem-blob-store.mjs";
import {
  createDefaultInteractionProfile,
  createDefaultScheduledInteractionProfile,
  DEFAULT_INTERACTION_PROFILE_ID,
  DEFAULT_INTERACTIVE_READONLY_TOOL_NAMES,
  DEFAULT_INTERACTION_MODEL_PROFILE_ID,
  DEFAULT_SCHEDULED_INTERACTION_PROFILE_ID,
  FileInteractionProfileStore,
  resolveInteractionRequest
} from "./interaction-profile-store.mjs";
import { migrateLegacyLocalToolsState } from "./legacy-local-tools-state-migration.mjs";
import {
  LOCAL_TOOLS_TOOL_DEFINITIONS,
  LocalToolsBroker
} from "./local-tools-broker.mjs";
import { formatByteSize, parseByteSize } from "../../../packages/node-protocol/src/index.mjs";
import { createModelGatewayHttpHandler } from "./model-gateway-http-handler.mjs";
import { FileModelProfileStore } from "./model-profile-store.mjs";
import { createBuiltinModelRegistry } from "./model-registry.mjs";
import {
  createModelRequestPublisher,
  observeRunModelRequests
} from "./model-request-observability.mjs";
import { createJaegerTraceReader } from "./observability/jaeger-trace-reader.mjs";
import { createObservabilityHttpHandler } from "./observability/observability-http-handler.mjs";
import { createRuntimeObservabilityService } from "./observability/observability-service.mjs";
import {
  PostgresObservabilityProjection
} from "./observability/postgres-projection.mjs";
import { AnalysisToolBroker } from "./observability/analysis-tool-broker.mjs";
import { NodeBroker } from "./node-broker.mjs";
import { createNodeHttpHandler } from "./node-http-handler.mjs";
import { createPluginFileService } from "./plugin-file-service.mjs";
import { createAgentFsMemoryClient, createAgentFsMemoryLocations } from "./agentfs-memory-client.mjs";
import { PostgresIdentityContextStore } from "./identity-context-store.mjs";
import { createAgentFsMcpClient } from "./agentfs-mcp-client.mjs";
import { AGENTFS_MCP_READ_NAMES, AGENTFS_MCP_PREFIX, AGENTFS_MCP_WRITE_TOOLS } from "../../../packages/plugin-sdk/src/agentfs-mcp-policy.mjs";
import { createPluginFilesHttpHandler } from "./plugin-files-http-handler.mjs";
import { createDeviceServiceClient } from "./device-service-client.mjs";
import { resolvePluginDataHost } from "./plugin-data-host.mjs";
import { createPluginDataLocations, createPluginLocationsHttpHandler } from "./plugin-data-locations.mjs";
import { PluginDataToolRouter } from "./plugin-data-tool-router.mjs";
import { createPluginDataFileHost } from "../../../packages/local-tools-client/src/plugin-data-files.mjs";
import { createPluginHostService } from "./plugin-host-service.mjs";
import { createPluginDevelopmentService } from "./plugin-development-service.mjs";
import { createPluginModelService } from "./plugin-model-service.mjs";
import { syncRuntimePluginSkillsCatalog } from "./plugin-skills-catalog.mjs";
import { createProjectAutomationHttpHandler } from "./project-automation-http-handler.mjs";
import {
  createTerminalManagementService
} from "./terminal-management-service.mjs";
import {
  modelRefForProfile,
  ProfileRoutingEngine
} from "./profile-routing-engine.mjs";
import { RuntimePluginService } from "./runtime-plugin-service.mjs";
import {
  RUNTIME_NATIVE_TOOL_DEFINITIONS,
  RUNTIME_TOOL_DEFINITIONS,
  RuntimeToolBroker
} from "./runtime-tool-broker.mjs";
import { createSchedulerHttpHandler } from "./scheduler-http-handler.mjs";
import { RuntimeSchedulerWorker } from "./scheduler-worker.mjs";
import { createRuntimeHealthProvider } from "./runtime-health.mjs";
import { createRuntimeServer } from "./server.mjs";
import { createSkillsCatalogHttpHandler } from "./skills-catalog-http-handler.mjs";
import { SkillBundleService } from "./skill-bundle-service.mjs";
import { SkillExecutionService } from "./skill-execution-service.mjs";
import { artifactStoreFromEnvironment } from "./marketplace/artifact-store.mjs";
import { MarketplaceService } from "./marketplace/service.mjs";
import { readApplicationReleases } from "./marketplace/application-releases.mjs";
import { createMarketplaceHttpHandler } from "./marketplace/http-handler.mjs";
import { ExtensionExecutionService, withExtensionTools } from "./marketplace/execution-service.mjs";
import { ExtensionInvocationEngine } from "./marketplace/invocation-engine.mjs";
import { AccountExtensionModelCatalog, AccountExtensionModelEngine, isExtensionModel, SHARED_MODEL_EXECUTION } from "./marketplace/model-engine.mjs";
import { contentSpaceId } from "./sharing/content-scope.mjs";
import { AccountModelSelection, createModelManagementPluginService } from "./marketplace/model-selection.mjs";
import { ExtensionHostBridge } from "./marketplace/host-bridge.mjs";
import { ExtensionRunBindings, extensionTerminalOutbox } from "./marketplace/run-bindings.mjs";
import { ExtensionOutbox } from "./marketplace/outbox.mjs";
import { EXTENSION_HOST_TOOL } from "../../../packages/plugin-sdk/src/host-contract.mjs";
import { PostgresAccessStore } from "./postgres-access-store.mjs";
import { PostgresAssetStore } from "./postgres-asset-store.mjs";
import { PostgresNodeStateStore } from "./postgres-node-state-store.mjs";
import { PostgresRunStore } from "./postgres-run-store.mjs";
import { PostgresWebhookStore } from "./postgres-webhook-store.mjs";
import { RuntimeWebhookWorker } from "./webhook-worker.mjs";
import { createWebhookHttpHandler } from "./webhook-http-handler.mjs";
import { createExtensionHttpTransport } from "./extension-http-transport.mjs";
import { loadRuntimeHookAdapters } from "./runtime-hook-adapters.mjs";
import { initializePostgresRuntimeSchema } from "./postgres-runtime-schema.mjs";
import { PostgresSchedulerStore } from "./postgres-scheduler-store.mjs";
import {
  PostgresWorkbenchStateStore
} from "./postgres-workbench-state-store.mjs";
import { startStorageMaintenance } from "./storage-maintenance.mjs";
import { PostgresReceiptMaintenanceStore } from "./receipt-bodies.mjs";
import { createWorkbenchStaticHttpHandler } from "./workbench-static-http-handler.mjs";
import { createWorkbenchStateHttpHandler } from "./workbench-state-http-handler.mjs";
import { createPluginDevelopmentHttpHandler } from "./plugin-development-http-handler.mjs";
import {
  SKILLS_RUNTIME_KV_KEY,
  SKILLS_RUNTIME_SOURCES_KV_KEY
} from "../../../extensions/dev.skills/skills-runtime-shared.js";

const { Pool } = pg;
const runtimeStartedAt = Date.now();

function readArg(name, fallback) {
  const index = process.argv.indexOf(name);
  if (index < 0 || index + 1 >= process.argv.length) return fallback;
  return process.argv[index + 1];
}

function parsePluginIds(value) {
  const source = String(value || "").trim();
  if (!source || source.toLowerCase() === "none") return [];
  return [...new Set(source.split(",").map((id) => id.trim()).filter(Boolean))];
}

function parseList(value) {
  return [...new Set(
    String(value || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
  )];
}

function positiveInteger(value, label) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(`${label} must be a positive integer`);
  }
  return number;
}

function enabledFlag(value) {
  return ["1", "true", "yes", "on"].includes(
    String(value || "").trim().toLowerCase()
  );
}

const DEFAULT_PROFILE_TOOLSET_VERSION = 26;
const SANDBOX_TERMINAL_PROFILE_ID = "internal.sandbox-terminal";
const SANDBOX_TERMINAL_POLICY = Object.freeze({
  preset: "trusted-automation",
  allowedTools: ["Bash", "read", "write", "edit", "glob", "grep", "tree"],
  fileRoots: ["/"],
  allowedCommandPrefixes: [],
  allowedTerminalSessionIds: [],
  allowedRecipients: [],
  maxToolCalls: 1,
  maxMailPerRun: 0
});
const SANDBOX_FILE_POLICIES = {
  "internal.sandbox-file-read": { ...SANDBOX_TERMINAL_POLICY, preset: "read-only", allowedTools: ["read", "tree", "glob", "grep"] },
  "internal.sandbox-file-write": { ...SANDBOX_TERMINAL_POLICY, preset: "workspace-write", allowedTools: ["write"] }
};
const DEFAULT_SCHEDULED_READONLY_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "tree",
  "webSearch",
  "webFetch",
  "skillsList",
  "memoryList",
  "identityContext",
  ...AGENTFS_MCP_READ_NAMES,
  "observabilityQuery",
  "observabilityRawRead"
]);

function mergeDefaultProfileTools(store, profile, {
  profileId,
  availableToolNames = [],
  allowedToolNames = null,
  excludedToolNames = new Set(),
  replaceDefaultTools = false,
  version = DEFAULT_PROFILE_TOOLSET_VERSION
} = {}) {
  if (!profile || profile.id !== profileId || !store?.patch) return profile;
  const currentVersion = Number(profile.metadata?.defaultToolSetVersion || 0);
  if (currentVersion >= version) return profile;
  const userManaged = profile.metadata?.toolSelectionUserManaged === true;
  const allowed = new Set(
    replaceDefaultTools && !userManaged
      ? []
      : Array.isArray(profile.policy?.allowedTools)
        ? profile.policy.allowedTools.map(String).filter(Boolean)
        : []
  );
  allowed.delete("biographyQuery");
  const allowedSet = allowedToolNames
    ? new Set(Array.from(allowedToolNames).map(String).filter(Boolean))
    : null;
  for (const name of availableToolNames) {
    const value = String(name || "").trim();
    if (!value || excludedToolNames.has(value)) continue;
    if (allowedSet && !allowedSet.has(value)) continue;
    allowed.add(value);
  }
  return store.patch(profileId, {
    policy: {
      allowedTools: Array.from(allowed),
      ...(replaceDefaultTools && !userManaged ? { preset: "read-only" } : {})
    },
    metadata: {
      defaultToolSetVersion: version
    }
  });
}

class EchoEngine {
  id = "zion.echo";

  async *streamTurn(request) {
    const lastUser = request.messages
      .slice()
      .reverse()
      .find((message) => message.role === "user");
    yield {
      type: "message.delta",
      delta: `[echo] ${lastUser?.content || ""}`
    };
  }
}

function createEngine(mode, credentials, models, usePlatformDefault = true) {
  if (mode === "echo") {
    const profile = {
      id: "echo",
      label: "Echo (development only)",
      providerId: "runtime",
      providerType: "echo",
      model: "echo",
      credentialRequired: false,
      capabilities: {}
    };
    return {
      engine: new EchoEngine(),
      profile,
      profiles: [profile],
      resolveModel(requested) {
        if (
          requested
          && requested.profileId !== profile.id
          && requested.modelId !== profile.model
        ) {
          const error = new Error(
            `Runtime model profile is not active: ${requested.profileId || requested.modelId}`
          );
          error.statusCode = 409;
          throw error;
        }
        return modelRefForProfile(profile);
      }
    };
  }
  if (mode !== "openai") {
    throw new Error(`Unsupported Runtime engine: ${mode}`);
  }
  const hasPreferredWorkbenchModel = models.list().some(
    (item) => item.id === DEFAULT_INTERACTION_MODEL_PROFILE_ID
  );
  const profileId = usePlatformDefault ? readArg(
    "--model-profile",
    process.env.ZION_RUNTIME_MODEL_PROFILE
      || (
        hasPreferredWorkbenchModel
          ? DEFAULT_INTERACTION_MODEL_PROFILE_ID
          : models.defaultProfileId
      )
  ) : (hasPreferredWorkbenchModel ? DEFAULT_INTERACTION_MODEL_PROFILE_ID : models.defaultProfileId);
  if (profileId) {
    const profile = models.get(profileId);
    const engine = new ProfileRoutingEngine({
      registry: models,
      activeProfileId: profile.id,
      createEngine(selected) {
        return new OpenAICompatibleEngine({
          id: `openai-compatible:${selected.id}`,
          endpoint: selected.endpoint,
          model: selected.model,
          credentialProvider: credentials,
          credentialRef: selected.credentialRef,
          credentialRequired: selected.credentialRequired,
          temperature: selected.temperature,
          maxOutputTokens: selected.maxOutputTokens,
          requestBody: selected.requestBody,
          observeTimings: true,
          transport: createFetchModelTransport()
        });
      }
    });
    return {
      engine,
      profile,
      profiles: models.list(),
      resolveModel: (requested) => engine.resolveModel(requested)
    };
  }
  const endpoint = readArg("--model-url", process.env.ZION_RUNTIME_MODEL_URL || "");
  const model = readArg("--model", process.env.ZION_RUNTIME_MODEL_ID || "");
  if (!endpoint || !model) {
    throw new Error(
      "OpenAI-compatible engine requires ZION_RUNTIME_MODEL_URL and ZION_RUNTIME_MODEL_ID"
    );
  }
  const profile = {
    id: "runtime-default",
    label: model,
    providerId: String(process.env.ZION_RUNTIME_PROVIDER_ID || "runtime"),
    providerType: "openai",
    endpoint,
    model,
    capabilities: {}
  };
  const engine = new OpenAICompatibleEngine({
      id: "openai-compatible",
      endpoint,
      model,
      credentialProvider: credentials,
      credentialRef: "model.default",
      credentialRequired: process.env.ZION_RUNTIME_API_KEY_REQUIRED === "1",
      observeTimings: true,
      transport: createFetchModelTransport()
  });
  return {
    engine,
    profile,
    profiles: [profile],
    resolveModel(requested) {
      if (
        requested
        && requested.profileId !== profile.id
        && requested.modelId !== profile.model
      ) {
        const error = new Error(
          `Runtime model profile is not active: ${requested.profileId || requested.modelId}`
        );
        error.statusCode = 409;
        throw error;
      }
      return modelRefForProfile(profile);
    }
  };
}

const host = readArg("--host", process.env.ZION_RUNTIME_HOST || "127.0.0.1");
const port = Number(readArg("--port", process.env.ZION_RUNTIME_PORT || "8766"));
const engineMode = readArg("--engine", process.env.ZION_RUNTIME_ENGINE || "echo");
const toolMode = readArg(
  "--tool-mode",
  process.env.ZION_RUNTIME_TOOL_MODE || "local"
);
const authMode = readArg("--auth-mode", process.env.ZION_RUNTIME_AUTH_MODE || "pairing");
if (!["pairing", "accounts"].includes(authMode)) throw new Error("Unknown Runtime auth mode");
const accountsEnabled = authMode === "accounts";
const databaseUrl = String(process.env.ZION_DATABASE_URL || "").trim();
const runtimeSpaceId = String(process.env.ZION_SPACE_ID || "").trim();
if (!databaseUrl) {
  throw new Error("ZION_DATABASE_URL is required");
}
if (!runtimeSpaceId) {
  throw new Error("ZION_SPACE_ID is required");
}
const dataDirectory = readArg(
  "--data-dir",
  process.env.ZION_RUNTIME_DATA_DIR || join(homedir(), ".zion-next", "runtime")
);
const assetDirectory = join(dataDirectory, "assets");
const workbenchDist = readArg(
  "--workbench-dist",
  process.env.ZION_RUNTIME_WORKBENCH_DIST || ""
);
const modelProfilePath = readArg(
  "--model-profiles",
  process.env.ZION_RUNTIME_MODEL_PROFILES
    || join(dataDirectory, "model-profiles.json")
);
const credentialStorePath = readArg(
  "--credential-store",
  process.env.ZION_RUNTIME_CREDENTIAL_STORE
    || join(dataDirectory, "credentials.json")
);
const interactionProfilePath = readArg(
  "--interaction-profiles",
  process.env.ZION_RUNTIME_INTERACTION_PROFILES
    || join(dataDirectory, "interaction-profiles.json")
);
const defaultInteractionModelProfileId = readArg(
  "--default-interaction-model-profile",
  process.env.ZION_RUNTIME_DEFAULT_INTERACTION_MODEL_PROFILE || ""
);
const localToolsUrl = readArg(
  "--local-tools-url",
  process.env.ZION_LOCAL_TOOLS_URL || "http://127.0.0.1:8765"
);
const pluginServiceUrl = readArg(
  "--plugin-service-url",
  process.env.ZION_PLUGIN_SERVICE_URL || "http://127.0.0.1:8767"
);
const observabilityQueryUrl = readArg(
  "--observability-query-url",
  process.env.ZION_OBSERVABILITY_QUERY_URL || ""
);
const observabilityQueryToken =
  process.env.ZION_OBSERVABILITY_QUERY_TOKEN || "";
const observabilityTraceUrlTemplate =
  process.env.ZION_OTEL_TRACE_URL_TEMPLATE || "";
const pluginRoot = readArg(
  "--plugin-root",
  process.env.ZION_RUNTIME_PLUGIN_ROOT
    || fileURLToPath(new URL("../../../extensions/", import.meta.url))
);
const externalPluginRoot = readArg(
  "--external-plugin-root",
  process.env.ZION_RUNTIME_EXTERNAL_PLUGIN_ROOT
    || join(homedir(), ".zion-next", "plugins")
);
const externalizedRuntimePluginIds = parsePluginIds(readArg(
  "--external-runtime-plugins",
  process.env.ZION_RUNTIME_EXTERNAL_PLUGINS ?? (accountsEnabled ? "" : "dev.identity")
));
const enabledRuntimePluginIds = parsePluginIds(readArg(
  "--runtime-plugins",
  process.env.ZION_RUNTIME_PLUGINS
    || (toolMode !== "local" ? "none" : "dev.terminal-manager,dev.skills,dev.identity,dev.context-compression,dev.goal,dev.scheduler,dev.session-manager,dev.langchain-chat,dev.tools,dev.plugins,dev.mail,dev.agents,dev.observability")
));
const nodeToken = process.env.ZION_RUNTIME_NODE_TOKEN || "";
const accessControlEnabled = accountsEnabled || enabledFlag(readArg(
  "--access-control",
  process.env.ZION_RUNTIME_ACCESS_CONTROL || "0"
));
const publicBaseUrl = readArg(
  "--public-url",
  process.env.ZION_RUNTIME_PUBLIC_URL || ""
);
const allowedOrigins = parseList(readArg(
  "--allowed-origins",
  process.env.ZION_RUNTIME_ALLOWED_ORIGINS || ""
));
if (publicBaseUrl) {
  try {
    allowedOrigins.push(new URL(publicBaseUrl).origin);
  } catch {
    throw new Error("Runtime public URL is invalid");
  }
}
const allowInsecureRemote = enabledFlag(readArg(
  "--allow-insecure-remote",
  process.env.ZION_RUNTIME_ALLOW_INSECURE_REMOTE || "0"
));
const invocationLeaseMs = positiveInteger(
  readArg(
    "--invocation-lease-ms",
    process.env.ZION_RUNTIME_INVOCATION_LEASE_MS || "120000"
  ),
  "Runtime invocation lease"
);
const invocationDeliveryGraceMs = positiveInteger(
  readArg(
    "--invocation-delivery-grace-ms",
    process.env.ZION_RUNTIME_INVOCATION_DELIVERY_GRACE_MS || "30000"
  ),
  "Runtime invocation delivery grace"
);
const runtimeMaxRequestBytes = parseByteSize(
  readArg(
    "--max-request-bytes",
    process.env.ZION_RUNTIME_MAX_REQUEST_BYTES || "1MiB"
  ),
  { label: "Runtime request body limit" }
);
const assetMaxImageBytes = parseByteSize(
  readArg(
    "--asset-max-image-bytes",
    process.env.ZION_RUNTIME_ASSET_MAX_IMAGE_BYTES || "16MiB"
  ),
  { label: "Runtime image Asset limit" }
);
const deviceServiceMaxRequestBytes = parseByteSize(
  readArg(
    "--device-service-max-request-bytes",
    process.env.ZION_RUNTIME_DEVICE_SERVICE_MAX_REQUEST_BYTES
      || process.env.ZION_RUNTIME_MAX_REQUEST_BYTES
      || "1MiB"
  ),
  { label: "Runtime Device service request body limit" }
);
const schedulerMaxRequestBytes = parseByteSize(
  readArg(
    "--scheduler-max-request-bytes",
    process.env.ZION_RUNTIME_SCHEDULER_MAX_REQUEST_BYTES
      || process.env.ZION_RUNTIME_MAX_REQUEST_BYTES
      || "1MiB"
  ),
  { label: "Runtime Scheduler request body limit" }
);
const nodeHttpMaxRequestBytes = parseByteSize(
  readArg(
    "--node-http-max-request-bytes",
    process.env.ZION_RUNTIME_NODE_HTTP_MAX_REQUEST_BYTES || "8MiB"
  ),
  { label: "Runtime Node HTTP request body limit" }
);
const modelRequestDetailMaxBytes = parseByteSize(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_MAX_BYTES || "0",
  { label: "Runtime model request detail limit", min: 0 }
);
const modelRequestDetailMaxRows = positiveInteger(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_MAX_ROWS || "200",
  "Runtime model request detail row limit"
);
const modelRequestDetailMaxStoredBytes = parseByteSize(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_MAX_STORED_BYTES || "16MiB",
  { label: "Runtime model request detail storage limit" }
);
const modelRequestDetailRetentionMs = positiveInteger(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_RETENTION_DAYS || "1",
  "Runtime model request detail retention days"
) * 24 * 60 * 60_000;
const modelRequestDetailGlobalMaxBytes = parseByteSize(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_GLOBAL_MAX_BYTES || "64MiB",
  { label: "Runtime global model request detail storage limit", max: 2 * 1024 * 1024 * 1024 }
);
const modelRequestDetailGlobalMaxRows = positiveInteger(
  process.env.ZION_RUNTIME_MODEL_REQUEST_DETAIL_GLOBAL_MAX_ROWS || "2000",
  "Runtime global model request detail row limit"
);
const schedulerWorkerEnabled = enabledFlag(readArg(
  "--scheduler-worker",
  process.env.ZION_RUNTIME_SCHEDULER_WORKER || "1"
));
const schedulerPollIntervalMs = positiveInteger(
  readArg(
    "--scheduler-poll-ms",
    process.env.ZION_RUNTIME_SCHEDULER_POLL_MS || "3000"
  ),
  "Runtime Scheduler poll interval"
);
const projectAutomationWorkerEnabled = enabledFlag(readArg(
  "--project-automation-worker",
  process.env.ZION_RUNTIME_PROJECT_AUTOMATION_WORKER || "1"
));
const projectAutomationPollIntervalMs = positiveInteger(
  readArg(
    "--project-automation-poll-ms",
    process.env.ZION_RUNTIME_PROJECT_AUTOMATION_POLL_MS || "60000"
  ),
  "Runtime Project Automation poll interval"
);
const legacyStateMigrationEnabled = enabledFlag(readArg(
  "--migrate-local-tools-state",
  process.env.ZION_RUNTIME_MIGRATE_LOCAL_TOOLS_STATE || "1"
));
const storageMaintenanceEnabled = enabledFlag(readArg(
  "--storage-maintenance",
  process.env.ZION_RUNTIME_STORAGE_MAINTENANCE || "1"
));
const storageMaintenanceBatchRows = positiveInteger(readArg(
  "--storage-maintenance-batch-rows",
  process.env.ZION_RUNTIME_STORAGE_MAINTENANCE_BATCH_ROWS || "1000"
), "Runtime storage maintenance batch rows");
const storageMaintenanceIntervalMs = positiveInteger(readArg(
  "--storage-maintenance-interval-ms",
  process.env.ZION_RUNTIME_STORAGE_MAINTENANCE_INTERVAL_MS || "250"
), "Runtime storage maintenance interval");
if (!["local", "node", "sandbox"].includes(toolMode)) {
  throw new Error(`Unsupported Runtime tool mode: ${toolMode}`);
}
if (toolMode === "sandbox" && (!accountsEnabled
  || !enabledFlag(process.env.ZION_ACCOUNT_ALLOW_RESOURCE_EXECUTION)
  || !process.env.ZION_SANDBOX_BINDINGS_FILE)) {
  throw new Error("Sandbox mode requires accounts, resource execution and ZION_SANDBOX_BINDINGS_FILE");
}
if (toolMode === "node" && !nodeToken && !accessControlEnabled) {
  throw new Error(
    "Node tool mode requires Access Control or ZION_RUNTIME_NODE_TOKEN"
  );
}

const postgresPool = new Pool({
  connectionString: databaseUrl,
  max: positiveInteger(
    process.env.ZION_DATABASE_POOL_SIZE || "10",
    "Database pool size"
  ),
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  ...(process.env.ZION_DATABASE_SSL === "disable" ? { ssl: false } : {}),
  application_name: "zion-runtime"
});
const receiptMaintenance = new PostgresReceiptMaintenanceStore(postgresPool, {
  async storageHeadroom() {
    const disk = await statfs("/");
    return disk.bavail * disk.bsize;
  }
});
const accountStore = accountsEnabled
  ? await new PostgresAccountStore({
      pool: postgresPool,
      legacyAccountSpaceId: process.env.ZION_ACCOUNT_LEGACY_WORKSPACE_ID || ""
    }).initialize()
  : null;
if (accountStore?.legacyAccountSpaceId) {
  const legacy = await accountStore.space(accountStore.legacyAccountSpaceId);
  const owner = legacy && await accountStore.membership(legacy.createdBy, legacy.id);
  if (legacy?.id !== runtimeSpaceId || owner?.status !== "active" || owner.role !== "owner") {
    throw new Error("Legacy account workspace must identify this Runtime's existing owner workspace");
  }
}
const marketplace = accountStore ? await new MarketplaceService({
  pool: postgresPool,
  runtimePluginIds: enabledRuntimePluginIds,
  applicationReleases: await readApplicationReleases(),
  defaultExecutionConfig: toolMode === "sandbox" ? async () => ({
    nodeId: "managed:account", workspaceRoot: "/workspace"
  }) : undefined,
  reviewerIds: String(process.env.ZION_MARKETPLACE_REVIEWER_IDS || "").split(",").filter(Boolean)
}).initialize() : null;
await initializePostgresRuntimeSchema(postgresPool);
const sharedSpaces = accountStore ? new PostgresSharedSpaceStore({ accounts: accountStore }) : null;
const spaceExecution = sharedSpaces ? new SpaceExecutionStore({ spaces: sharedSpaces }) : null;
const spaceBroker = sharedSpaces ? new SpaceCapabilityBroker({
  spaces: sharedSpaces,
  acquireRuntime: async (spaceId) => {
    if (gateway) return gateway.acquire(spaceId);
    if (spaceId !== runtimeSpaceId) throw Object.assign(new Error("Provider Runtime unavailable"), { statusCode: 503, code: "provider_runtime_unavailable" });
    return { app: platformRuntime, release() {} };
  }
}) : null;
const sharing = accountStore ? new PostgresSharingStore({ accounts: accountStore }) : null;
if (sharedSpaces) sharedSpaces.sharing = sharing;
const extensionTrustedOrigins = parseList(process.env.ZION_RUNTIME_EXTENSION_TRUSTED_ORIGINS);
const extensionTransport = createExtensionHttpTransport({ trustedOrigins: extensionTrustedOrigins });
const configuredRunControllers = await loadRuntimeHookAdapters(process.env.ZION_RUNTIME_HOOKS_FILE, {
  trustedOrigins: extensionTrustedOrigins,
  transport: extensionTransport,
  allowScripts: enabledFlag(process.env.ZION_RUNTIME_ALLOW_SCRIPT_HOOKS)
});
const webhookWorker = new RuntimeWebhookWorker({
  pool: postgresPool, transport: extensionTransport,
  onError: (code) => process.stderr.write(`[runtime-webhooks] ${code}\n`)
});
const automaticWorkspaces = toolMode === "sandbox"
  && enabledFlag(process.env.ZION_SANDBOX_AUTO_PROVISION);
const sharedSandboxBindings = toolMode === "sandbox"
  ? JSON.parse(await readFile(process.env.ZION_SANDBOX_BINDINGS_FILE, "utf8"))
  : null;
const workspaceProvisioner = automaticWorkspaces
  ? await new AccountWorkspaceProvisioner({
      pool: postgresPool,
      bindings: sharedSandboxBindings,
      cloud: new AliyunAccountStorage(JSON.parse(
        await readFile(process.env.ZION_SANDBOX_PROVISIONING_CONFIG, "utf8")
      )),
      onError: ({ accountId, code }) => process.stderr.write(
        `[runtime-onboarding] account=${accountId} code=${code}\n`
      )
    }).initialize()
  : null;

async function createSpaceRuntime({
  runtimeSpaceId: selectedSpaceId,
  dataDirectory: selectedDataDirectory,
  modelProfilePath: selectedModelProfilePath,
  credentialStorePath: selectedCredentialStorePath,
  interactionProfilePath: selectedInteractionProfilePath,
  platformContext = null
} = {}) {
const startupCleanup = [];
try {
const runtimeSpaceId = selectedSpaceId || String(process.env.ZION_SPACE_ID || "");
const dataDirectory = selectedDataDirectory || readArg(
  "--data-dir", process.env.ZION_RUNTIME_DATA_DIR || join(homedir(), ".zion-next", "runtime")
);
const modelProfilePath = selectedModelProfilePath || readArg(
  "--model-profiles", process.env.ZION_RUNTIME_MODEL_PROFILES || join(dataDirectory, "model-profiles.json")
);
const credentialStorePath = selectedCredentialStorePath || readArg(
  "--credential-store", process.env.ZION_RUNTIME_CREDENTIAL_STORE || join(dataDirectory, "credentials.json")
);
const interactionProfilePath = selectedInteractionProfilePath || readArg(
  "--interaction-profiles", process.env.ZION_RUNTIME_INTERACTION_PROFILES || join(dataDirectory, "interaction-profiles.json")
);
const assetDirectory = join(dataDirectory, "assets");
const schedulerWorkerEnabled = !platformContext && enabledFlag(readArg(
  "--scheduler-worker", process.env.ZION_RUNTIME_SCHEDULER_WORKER || "1"
));
const projectAutomationWorkerEnabled = !platformContext && enabledFlag(readArg(
  "--project-automation-worker", process.env.ZION_RUNTIME_PROJECT_AUTOMATION_WORKER || "1"
));
const runtimeSpace = accountStore
  ? await accountStore.space(runtimeSpaceId)
  : null;
if (accountStore && !runtimeSpace) {
  throw new Error(
    `Account database does not contain the configured Runtime Space: ${runtimeSpaceId}`
  );
}
const pluginDataNodeId = readArg(
  "--plugin-data-node-id",
  process.env.ZION_PLUGIN_DATA_NODE_ID || ""
);
const pluginDataHost = resolvePluginDataHost({
  host: readArg(
    "--plugin-data-host",
    process.env.ZION_PLUGIN_DATA_HOST || "auto"
  ),
  nodeId: pluginDataNodeId,
  toolMode
});
const pluginDataRoot = readArg(
  "--plugin-data-root",
  process.env.ZION_PLUGIN_DATA_ROOT
    || (pluginDataHost.managed
      ? "/workspace/.zion/plugin-data"
      : join(dataDirectory, "plugins"))
);
const pluginDataScope = readArg(
  "--plugin-data-scope",
  process.env.ZION_PLUGIN_DATA_SCOPE
    || (pluginDataHost.managed ? "account" : "legacy")
);
const pluginDataLegacyReadAccountId = readArg(
  "--plugin-data-legacy-read-account-id",
  process.env.ZION_PLUGIN_DATA_LEGACY_READ_ACCOUNT_ID || ""
);
if (pluginDataHost.ambiguousLegacyRouting) {
  process.stderr.write(
    "[runtime-plugin-data] auto mode preserves legacy local file hosting "
    + "while publishing a Node id; configure ZION_PLUGIN_DATA_HOST=runtime "
    + "or node before production migration\n"
  );
}
const sharedAccountIssuer = String(process.env.ZIOON_ACCOUNT_ISSUER || "").trim();
const oidcProvider = accountStore ? await (sharedAccountIssuer ? createSharedAccountProvider : createOidcProvider)({
  store: accountStore,
  issuer: sharedAccountIssuer || process.env.ZION_OIDC_ISSUER,
  ...(sharedAccountIssuer ? {
    adcOrigin: process.env.ZIOON_ADC_ORIGIN,
    key: await sharedAccountKey(process.env.ZIOON_ACCOUNT_SESSION_KEY_FILE)
  } : {}),
  clientId: process.env.ZION_OIDC_CLIENT_ID,
  clientSecret: process.env.ZION_OIDC_CLIENT_SECRET || "",
  publicBaseUrl,
  audience: process.env.ZION_OIDC_API_AUDIENCE || "",
  requiredScope: process.env.ZION_OIDC_API_SCOPE || "zion.api",
  activeSpaceId: runtimeSpaceId,
  onSessionCreated: workspaceProvisioner
    ? (user) => workspaceProvisioner.ensure(user.id)
    : null,
  allowLoopbackHttp: enabledFlag(process.env.ZION_ACCOUNT_ALLOW_LOOPBACK_HTTP)
}) : null;
startupCleanup.push(() => oidcProvider?.close());
const webhooks = new PostgresWebhookStore(postgresPool, { spaceId: runtimeSpaceId });
const runs = new PostgresRunStore(postgresPool, {
  spaceId: runtimeSpaceId,
  webhooks,
  modelRequestDetailMaxBytes,
  modelRequestDetailMaxRows,
  modelRequestDetailMaxStoredBytes,
  modelRequestDetailRetentionMs,
  modelRequestDetailGlobalMaxBytes,
  modelRequestDetailGlobalMaxRows
});
startupCleanup.push(() => runs.close());
const assetMetadata = new PostgresAssetStore(postgresPool, {
  spaceId: runtimeSpaceId
});
bindRuntimeDataDirectory({
  dataDirectory,
  spaceId: runtimeSpaceId,
  paths: [
    { path: modelProfilePath }, { path: credentialStorePath }, { path: interactionProfilePath },
    ...(pluginDataHost.localFiles
      ? [{ path: pluginDataRoot, directory: true }]
      : []),
    { path: assetDirectory, directory: true }
  ]
});
const blobStore = await new LocalFilesystemBlobStore({
  root: assetDirectory
}).initialize();
const assetService = new AssetService({
  blobs: blobStore,
  metadata: assetMetadata,
  maxImageBytes: assetMaxImageBytes
});
let assetCollecting = false;
const assetCollector = setInterval(() => {
  if (assetCollecting) return;
  assetCollecting = true;
  void assetService.collectGarbage().catch(() => process.stderr.write("[runtime-assets] orphan collection failed\n"))
    .finally(() => { assetCollecting = false; });
}, 300000);
assetCollector.unref();
startupCleanup.push(() => clearInterval(assetCollector));
const workbenchState = await new PostgresWorkbenchStateStore(postgresPool, {
  spaceId: runtimeSpaceId
}).initialize();
startupCleanup.push(() => workbenchState.close());
const accessStore = accessControlEnabled
  ? new PostgresAccessStore(postgresPool, { spaceId: runtimeSpaceId })
  : null;
const memoryServiceUrl = String(process.env.ZION_MEMORY_SERVICE_URL || "").trim();
const memoryAccountConnectionsDir = String(process.env.ZION_MEMORY_ACCOUNT_CONNECTIONS_DIR || "").trim();
const mcpEnabled = process.env.ZION_RUNTIME_MCP_ENABLED !== "0";
const memoryMcpEnabled = mcpEnabled && process.env.ZION_MEMORY_MCP_ENABLED !== "0";
if (memoryAccountConnectionsDir && memoryMcpEnabled) {
  throw new Error("Linked Memory accounts currently require ZION_MEMORY_MCP_ENABLED=0");
}
const memoryBridgeSecret = memoryServiceUrl && !memoryAccountConnectionsDir
  ? (await readFile(process.env.ZION_MEMORY_BRIDGE_SECRET_FILE || "", "utf8")).trim()
  : "";
if (memoryServiceUrl && !accountStore) throw new Error("agent-fs memory requires Zion account mode");
if (enabledRuntimePluginIds.includes("dev.identity") && !memoryServiceUrl) {
  throw new Error(
    "dev.identity requires ZION_MEMORY_SERVICE_URL; legacy plugin-data storage is no longer supported"
  );
}
const accessControl = accountStore
  ? new AccountAccessControl({
      accounts: accountStore,
      oidc: oidcProvider,
      store: accessStore,
      allowedOrigins,
      publicBaseUrl,
      trustedProxyAddresses: parseList(process.env.ZION_RUNTIME_TRUSTED_PROXY_ADDRESSES),
      memoryBridgeSecret,
      memoryEnabled: !!memoryServiceUrl,
      adcOrigin: process.env.ZIOON_ADC_ORIGIN || "",
      sharedAccountIssuer: process.env.ZIOON_ACCOUNT_ISSUER || "",
      servedSpaceId: runtimeSpaceId,
      sharedSpaces, sharing
    })
  : accessStore ? new RuntimeAccessControl({
      store: accessStore,
      allowedOrigins,
      publicBaseUrl,
      trustedProxyAddresses: parseList(process.env.ZION_RUNTIME_TRUSTED_PROXY_ADDRESSES)
    })
  : null;
const modelSharing = sharing ? new AccountModelSharing({
  sharing, acquireRuntime: id => spaceBroker.acquireRuntime(id),
  authorize: request => accessControl.authorizeRunExecution(request)
}) : null;
const observabilityTraceReader = observabilityQueryUrl
  ? createJaegerTraceReader({
      baseUrl: observabilityQueryUrl,
      headers: observabilityQueryToken
        ? { authorization: `Bearer ${observabilityQueryToken}` }
        : {}
    })
  : null;
const observabilityService = createRuntimeObservabilityService({
  runs,
  traceReader: observabilityTraceReader,
  traceUrlTemplate: observabilityTraceUrlTemplate
});
const observabilityProjectionOptions = {
  runs,
  spaceId: runtimeSpaceId || "legacy",
  observability: observabilityService,
  retentionDays: process.env.ZION_OBSERVABILITY_RETENTION_DAYS,
  debounceMs: process.env.ZION_OBSERVABILITY_DEBOUNCE_MS,
  queryTimeoutMs: process.env.ZION_OBSERVABILITY_QUERY_TIMEOUT_MS,
  queryMaxRows: process.env.ZION_OBSERVABILITY_QUERY_MAX_ROWS,
  queryMaxBytes: process.env.ZION_OBSERVABILITY_QUERY_MAX_BYTES,
  onError({ code }) {
    process.stderr.write(
      `[runtime-observability] projection degraded: ${code}\n`
    );
  }
};
const observabilityProjection = await new PostgresObservabilityProjection({
  ...observabilityProjectionOptions,
  pool: postgresPool
}).initialize();
startupCleanup.push(() => observabilityProjection.stop());
const collaboration = createRuntimeCollaborationService({
  store: workbenchState,
  withPersistence: sharedSpaces ? createSharedCollaborationPersistence({
    spaces: sharedSpaces, store: workbenchState, access: accessControl, runs
  }) : null,
  authenticate: accessControl
    ? (input) => accessControl.authenticateCollaboration(input)
    : null,
  reauthorize: accessControl
    ? async (context) => {
      await accessControl.reauthorize(
        context?.principal,
        context?.readOnly ? "runtime.read" : "collaboration.write"
      );
      if (sharedSpaces && (context.principal.documentId !== context.documentId
        || context.principal.documentAction !== (context.readOnly ? "view" : "edit"))) {
        await sharedSpaces.requireDocument(context.principal.user.id,
        contentSpaceId(context.principal), context.documentId, context.readOnly ? "view" : "edit");
      }
    }
    : null,
  authorizeOutbound: accountStore
    ? async (context) => {
      await accessControl.reauthorize(context.principal, "runtime.read");
      if (context.principal.documentId !== context.documentId) {
        await sharedSpaces.requireDocument(context.principal.user.id, contentSpaceId(context.principal), context.documentId);
      }
    }
    : null,
  allowOrigin: accessControl
    ? (request) => accessControl.originAllowed(request.headers?.origin)
    : undefined
});
startupCleanup.push(() => collaboration.close());
const scheduler = new PostgresSchedulerStore(postgresPool, {
  spaceId: runtimeSpaceId
});
const interrupted = await runs.reconcileActiveRuns();
if (spaceExecution) await spaceExecution.recover(runtimeSpaceId);
const projectedMessages = await runs.reconcileCompletedSessionMessages();
const modelProfileStore = new FileModelProfileStore(modelProfilePath);
const models = createBuiltinModelRegistry({
  additionalProfiles: modelProfileStore.list()
});
const interactionProfileStore = new FileInteractionProfileStore(
  interactionProfilePath
);
if (accountStore) {
  accessControl.resolveProfile = async (id, principal, client) => {
    const requesterSpace = principal?.spaceId || principal?.space?.id;
    if (principal?.contentScope && requesterSpace !== runtimeSpaceId) {
      const lease = await spaceBroker.acquireRuntime(requesterSpace);
      try { return await lease.app.resolveContentProfile(id, principal, client); }
      finally { lease.release(); }
    }
    if (id === SANDBOX_TERMINAL_PROFILE_ID) {
      return { id, policy: SANDBOX_TERMINAL_POLICY };
    }
    if (SANDBOX_FILE_POLICIES[id]) return { id, policy: SANDBOX_FILE_POLICIES[id] };
    return interactionProfileStore.get(id);
  };
}
const accountExecution = accountStore ? createAccountExecutionAuthority({
  accessControl, profiles: interactionProfileStore,
  resolveTarget: async (call, admission) => {
    const target = await executionResources.resolveTarget(call, { admission });
    await adcConnection.validateDelegation({ ...call, target });
    return target;
  }
}) : null;
const localCredentials = new EnvironmentCredentialProvider({
  storePath: credentialStorePath,
  ...(platformContext ? { environment: {}, bindings: {} } : { bindings: {
    "model.default": "ZION_RUNTIME_API_KEY",
    "model.deepseek": "ZION_RUNTIME_DEEPSEEK_API_KEY"
  } })
});
// Platform data belongs to the legacy owner. Other accounts obtain models
// exclusively from their own store or an explicitly authorized share.
const credentials = localCredentials;
const mailService = createMailService({ credentials, store: workbenchState });
const authorizeScheduledTask = accountStore ? async (actor, input) => {
  let target = input.target;
  await executionResources.legacyDrain?.authorizeAdmission({ principal: actor,
    target: target || (input.nodeId ? { nodeId: input.nodeId } : undefined) });
  if (target?.resourceBindingId) {
    target = await executionResources.resolveTarget({ principal: actor, target }, { admission: true });
    await adcConnection.validateDelegation({ principal: actor, target });
  }
  return accessControl.authorizeTask(actor, { ...input, ...(target ? { target } : {}) },
    interactionProfileStore.get(input.interactionProfileId || DEFAULT_SCHEDULED_INTERACTION_PROFILE_ID),
    input.id ? `scheduler:${input.id}` : "scheduler:new");
} : null;
const revokeTaskGrant = async (task) => {
  const principal = task?.executionPrincipal;
  if (accountStore && principal) {
    await accountStore.revokeGrant(
      principal.userId,
      principal.grantId,
      principal.spaceId
    );
  }
};
const {
  engine: configuredEngine,
  profile,
  profiles: runtimeModelProfiles,
  resolveModel
} = createEngine(engineMode, credentials, models, !platformContext);
let accountModelEngine;
const sharedRuntime = sharedSpaces ? new SharedSpaceRuntime({
  spaces: sharedSpaces, execution: spaceExecution, broker: spaceBroker, runs, runtimeSpaceId,
  authorizeExecution: request => accessControl.authorizeRunExecution(request),
  prepareDocument: (request, context) => {
    const user = request.messages?.findLast((message) => message.role === "user");
    const content = typeof user?.content === "string" ? user.content
      : Array.isArray(user?.content) ? user.content.filter((p) => p.type === "text").map((p) => p.text).join("\n") : request.prompt || "";
    return collaboration.prepareRun(request.sessionId, {
      runId: context.runId, userContent: content, mode: request.metadata?.documentProjection?.mode,
      appendUserPrompt: request.metadata?.documentProjection?.appendUserPrompt === true,
      documentAnchor: request.metadata?.documentProjection?.anchor, returnSnapshot: false
    });
  },
  waitForProjection: (runId, attemptId) => runtime.waitForProjection(runId, attemptId)
}) : null;
const assetEngine = new AssetInputEngine({
  engine: new ExtensionInvocationEngine({
    engine: { id: configuredEngine.id, async *streamTurn(request) {
      if (request.principal?.contentScope && request.principal.spaceId !== runtimeSpaceId) {
        const lease = await spaceBroker.acquireRuntime(request.principal.spaceId);
        try { yield* lease.app.streamContentModel(request); }
        finally { lease.release(); }
        return;
      }
      yield* (modelSharing && borrowedModelShare(request.model)
        ? modelSharing : accountModelEngine || configuredEngine).streamTurn(request);
    } }, runs,
    authorizePluginTool: (pluginId, run) => marketplace?.assertRuntimePlugin(pluginId, run),
    resolvePluginTool: (pluginId, name) => runtimePlugins.getToolDefinitions()
      .find((tool) => tool.pluginId === pluginId && tool.name === name)
  }),
  assets: assetService,
  maxInlineBytes: assetMaxImageBytes,
  authorizeAsset: sharedSpaces ? async (request, assetId) => {
    if (request.principal?.contentScope && !(await postgresPool.query(
      "SELECT 1 FROM space_document_assets WHERE space_id=$1 AND document_id=$2 AND asset_id=$3",
      [runtimeSpaceId, request.principal.contentScope.documentId, assetId])).rowCount) {
      throw Object.assign(new Error("asset_not_found"), { statusCode: 404, code: "asset_not_found" });
    }
    return sharedSpaces.requireAsset(request.principal?.userId, runtimeSpaceId, assetId);
  } : null
});
const engine = sharedRuntime ? sharedRuntime.wrapEngine(assetEngine) : assetEngine;
const importDynamicModelProfile = engineMode === "openai"
  ? ({ profile: input, credential }) => {
      const id = String(input?.id || "").trim();
      const credentialRef = `model.${id}`;
      const imported = models.upsert({
        ...input,
        id,
        credentialRef
      });
      modelProfileStore.upsert(imported);
      const credentialValue = typeof credential === "string"
        ? credential
        : credential?.value;
      if (String(credentialValue || "").trim()) {
        credentials.set(credentialRef, {
          value: credentialValue,
          header: credential?.header || "authorization",
          prefix: credential?.prefix ?? "Bearer "
        });
      }
      return {
        profile: {
          ...imported,
          credentialConfigured: credentials.has(credentialRef)
        }
      };
    }
  : null;
const importModelProfile = async ({ profile, credential, principal }) => {
  if (String(profile?.id || "").startsWith("extension.")) {
    if (!accountModelCatalog || credential !== undefined) throw Object.assign(
      new Error("extension_model_settings_invalid"), { code: "extension_model_settings_invalid", statusCode: 409 });
    return accountModelCatalog.update(profile, principal);
  }
  if (!importDynamicModelProfile) throw Object.assign(new Error("model_import_unavailable"), { statusCode: 501 });
  return importDynamicModelProfile({ profile, credential });
};
const deleteModelProfile = engineMode === "openai"
  ? (profileId) => {
      const removed = modelProfileStore.delete(profileId);
      if (!removed) return null;
      const registryProfile = models.delete(profileId) || removed;
      const credentialRef = String(
        registryProfile?.credentialRef
        || removed?.credentialRef
        || `model.${profileId}`
      );
      credentials.delete(credentialRef);
      return {
        profile: {
          ...registryProfile,
          credentialConfigured: credentials.has(credentialRef)
        }
      };
    }
  : null;
const listModelProfiles = () => (
  engineMode === "openai" ? models.list() : runtimeModelProfiles
);
const listModelProfilesWithCredentialStatus = () => listModelProfiles()
  .map((item) => ({
    ...item,
    credentialConfigured: item.credentialRequired === false || credentials.has(item.credentialRef)
  }));
const listAccountModelProfiles = async (principal) => {
  const requesterSpace = principal?.spaceId || principal?.space?.id;
  if (principal?.contentScope && requesterSpace !== runtimeSpaceId) {
    const lease = await spaceBroker.acquireRuntime(requesterSpace);
    try { return await lease.app.listContentModels(principal); }
    finally { lease.release(); }
  }
  return [
  ...(runtimeSpace?.kind === "team" ? [] : listModelProfilesWithCredentialStatus()),
  ...(runtimeSpace?.kind === "team" && principal ? await spaceBroker.models(principal)
    : accountModelCatalog ? await accountModelCatalog.list(principal) : []),
  ...(runtimeSpace?.kind !== "team" && modelSharing ? await modelSharing.models(principal) : [])
  ];
};
const resolveAccountModel = async (requested, principal) => {
  const requesterSpace = principal?.spaceId || principal?.space?.id;
  if (principal?.contentScope && requesterSpace !== runtimeSpaceId) {
    const lease = await spaceBroker.acquireRuntime(requesterSpace);
    try { return await lease.app.resolveContentModel(requested, principal); }
    finally { lease.release(); }
  }
  return borrowedModelShare(requested) && runtimeSpace?.kind !== "team"
  ? modelSharing.resolve(requested, principal) : sharedModelBinding(requested)
  ? spaceBroker.resolveModel(requested, principal)
  : runtimeSpace?.kind === "team"
    ? Promise.reject(Object.assign(new Error("请选择空间里明确共享的模型"), { statusCode: 403, code: "personal_model_not_shared" }))
    : isExtensionModel(requested) ? accountModelCatalog.resolve(requested, principal) : resolveModel(requested);
};
const modelSelection = new AccountModelSelection({
  marketplace, listProfiles: listAccountModelProfiles, interactionProfiles: interactionProfileStore,
  resolveModel: resolveAccountModel, fallbackModel: modelRefForProfile(profile),
  sharedSpaces: runtimeSpace?.kind === "team" ? sharedSpaces : null
});
const ownDefaultModel = modelSelection.defaultModel.bind(modelSelection);
const ownResolveRequest = modelSelection.resolveRequest.bind(modelSelection);
modelSelection.defaultModel = async (principal, id) => {
  const requesterSpace = principal?.spaceId || principal?.space?.id;
  if (!principal?.contentScope || requesterSpace === runtimeSpaceId) return ownDefaultModel(principal, id);
  const lease = await spaceBroker.acquireRuntime(requesterSpace);
  try { return await lease.app.resolveContentModel(null, principal, id); }
  finally { lease.release(); }
};
modelSelection.resolveRequest = async (body, principal) => {
  const requesterSpace = principal?.spaceId || principal?.space?.id;
  if (!principal?.contentScope || requesterSpace === runtimeSpaceId) return ownResolveRequest(body, principal);
  const lease = await spaceBroker.acquireRuntime(requesterSpace);
  try { return await lease.app.resolveContentRequest(body, principal); }
  finally { lease.release(); }
};
const localDataFiles = pluginDataHost.localFiles
  ? createPluginDataFileHost({ root: pluginDataRoot })
  : null;
const localTools = new LocalToolsBroker({
  baseUrl: localToolsUrl,
  dataFiles: localDataFiles,
  allowDangerousCommands: enabledFlag(process.env.ZION_ALLOW_DANGEROUS)
});
const nodeGatewayEnabled = ["node", "sandbox"].includes(toolMode) || !!nodeToken;
const nodeStateStore = nodeGatewayEnabled
  ? new PostgresNodeStateStore(postgresPool, {
      spaceId: runtimeSpaceId
    })
  : null;
const nodeBroker = nodeGatewayEnabled
  ? await new NodeBroker({
      invocationLeaseMs,
      invocationDeliveryGraceMs,
      stateStore: nodeStateStore,
      authorizeTarget: toolMode === "sandbox"
        ? createPlatformNodePolicy({
            nodeIds: parseList(process.env.ZION_PLATFORM_NODE_IDS || "node:cloud-runtime"),
            serviceGrantIds: parseList(process.env.ZION_PLATFORM_NODE_SERVICE_GRANT_IDS),
            accounts: accountStore
          })
        : null
    }).initialize()
  : null;
const restoredNodeState = nodeBroker?.snapshot();
startupCleanup.push(() => nodeBroker?.close());
const sandboxProvider = toolMode === "sandbox"
  ? new ManagedSandboxProvider(sandboxConfig(), { persistentHome: true })
  : null;
// Fail before serving health checks if the configured tool provider cannot load.
await sandboxProvider?.sdk();
const sandboxStore = toolMode === "sandbox"
  ? await new PostgresSandboxStore(postgresPool, {
      spaceId: runtimeSpaceId
    }).initialize()
  : null;
startupCleanup.push(() => sandboxStore?.close());
const sandboxBindings = toolMode === "sandbox"
  ? sharedSandboxBindings
  : null;
const sandboxTools = toolMode === "sandbox" ? new SandboxToolBroker({
  provider: sandboxProvider,
  store: sandboxStore,
  bindings: sandboxBindings,
  allowEmptyBindings: automaticWorkspaces,
  authorizeInvocation: (invocation) => accessControl.authorizeInvocation(invocation),
  idlePauseMs: Number(process.env.ZION_SANDBOX_IDLE_PAUSE_MS || 120000),
  idleDestroyMs: Number(process.env.ZION_SANDBOX_IDLE_DESTROY_MS || 1800000),
  onError: (error) => process.stderr.write(`[runtime-sandbox] ${error.message}\n`)
}) : null;
startupCleanup.push(() => sandboxTools?.close());
const authorizeSandboxActor = sandboxTools ? async (runContext = {}) => {
  const principal = runContext.principal;
  if (principal?.kind === "account") {
    return await accessControl.reauthorize(principal, "resource.execute");
  }
  const policy = await accessControl.authorizeRunExecution({
    principal,
    policy: runContext.policy
  });
  const grant = await accountStore.validateGrant(principal, policy);
  if (!grant.scopes.includes("resource.execute")) {
    const error = new Error("Managed workspace execution requires resource.execute");
    error.statusCode = 403;
    throw error;
  }
  return grant.principal;
} : null;
const withSandboxLifecycleGrant = sandboxTools
  ? async (runContext, operation) => {
      const actor = await authorizeSandboxActor(runContext);
      const userId = String(actor.userId || actor.user?.id || "");
      const spaceId = String(actor.spaceId || actor.space?.id || runtimeSpaceId);
      const profileId = runContext.fileAccess ? `internal.sandbox-file-${runContext.fileAccess}` : SANDBOX_TERMINAL_PROFILE_ID;
      const policy = SANDBOX_FILE_POLICIES[profileId] || SANDBOX_TERMINAL_POLICY;
      const principal = await accountStore.issueGrant(userId, policy, {
        spaceId,
        profileId,
        ttlMs: 5 * 60_000,
        scopes: ["run.execute", "resource.execute"]
      });
      try {
        return await operation({ principal, policy });
      } finally {
        await accountStore.revokeGrant(userId, principal.grantId, spaceId)
          .catch((error) => {
            process.stderr.write(
              `[runtime-sandbox] Failed to revoke terminal grant: ${error.message}\n`
            );
          });
      }
    }
  : null;
const sandboxTerminalService = sandboxTools ? new SandboxTerminalService({
  sandbox: sandboxTools,
  provider: sandboxProvider,
  store: sandboxStore,
  authorizeActor: authorizeSandboxActor,
  withLifecycleGrant: withSandboxLifecycleGrant,
  channelIdleMs: Number(process.env.ZION_SANDBOX_TERMINAL_CHANNEL_IDLE_MS || 45000),
  maxChannels: Number(process.env.ZION_SANDBOX_TERMINAL_MAX_CHANNELS || 8)
}) : null;
startupCleanup.push(() => sandboxTerminalService?.close());
const managedNodeTools = sandboxTools ? new ManagedNodeToolRouter({
  sandbox: sandboxTools,
  device: nodeBroker
}) : null;
const nodePluginDataLocations = createPluginDataLocations({
  root: pluginDataRoot,
  nodeId: pluginDataHost.locationNodeId,
  requireNode: pluginDataHost.requireNode,
  scope: pluginDataScope,
  accountVolume: pluginDataHost.accountVolume,
  resolveNodeId: pluginDataHost.managed
    ? (context = {}) => {
        const principal = context.principal
          || context.request?.principal
          || context;
        const target = managedNodeTools?.managedTarget(principal);
        if (!target) {
          const error = new Error(
            "Managed plugin data requires a bound account workspace"
          );
          error.statusCode = 403;
          throw error;
        }
        return target.nodeId;
      }
    : null,
  legacyReadAccountId: pluginDataLegacyReadAccountId
});
const pluginDataLocations = memoryServiceUrl
  ? createAgentFsMemoryLocations(nodePluginDataLocations, process.env.ZION_MEMORY_PUBLIC_URL || memoryServiceUrl, {
      accessMode: memoryMcpEnabled ? "mcp" : "cli"
    })
  : nodePluginDataLocations;
const executionTools = managedNodeTools
  || (toolMode === "node" ? nodeBroker : localTools);
const pluginDataNeedsRouter = pluginDataHost.managed
  || (pluginDataHost.localFiles && toolMode !== "local");
const delegatedTools = pluginDataNeedsRouter
  ? new PluginDataToolRouter({
      delegated: executionTools,
      dataHost: pluginDataHost.managed ? executionTools : localTools,
      locations: pluginDataLocations,
      pluginIds: enabledRuntimePluginIds.filter((id) => id !== "dev.identity")
    })
  : executionTools;
const analysisTools = new AnalysisToolBroker({
  delegated: delegatedTools,
  runs,
  accessControl: accountStore ? accessControl : null,
  allowResourceExecution: enabledFlag(process.env.ZION_ACCOUNT_ALLOW_RESOURCE_EXECUTION),
  projection: observabilityProjection
});
const pluginDevelopment = createPluginDevelopmentService({
  store: workbenchState,
  artifactStore: marketplace?.artifactStore,
  marketplace,
  adcAdapter: () => adcExtensionHost,
  authorizeAdcSource: (principal) => accessControl?.reauthorize(principal, "resource.execute"),
  localMode: !accessControl,
  platformNodeIds: parseList(process.env.ZION_PLATFORM_NODE_IDS || "node:cloud-runtime")
});
const pluginHostService = createPluginHostService({ marketplace, development: pluginDevelopment });
const terminalManagementService = createTerminalManagementService({
  baseUrl: localToolsUrl,
  nodeBroker,
  managedSandbox: sandboxTerminalService
});
managedNodeTools?.setTerminalService(sandboxTerminalService);
function createSchedulerPluginService({
  scheduler,
  wakeWorker,
  availableTools,
  availableModels,
  availableNodes
}) {
  const refreshCapabilities = () => {
    if (typeof availableTools === "function") {
      scheduler.setAvailableTools(availableTools());
    }
    if (typeof availableNodes === "function") {
      scheduler.setAvailableNodes(availableNodes());
    }
  };
  const mergeTaskPatch = (current, patch = {}) => ({
    ...current,
    ...patch,
    revision: current.revision,
    schedule: {
      ...(current.schedule || {}),
      ...(patch.schedule || {})
    },
    capability: {
      ...(current.capability || {}),
      ...(patch.capability || {})
    }
  });
  return Object.freeze({
    listTasks: () => scheduler.listTasks(),
    getTask: (taskId) => scheduler.getTask(String(taskId || "")),
    async listRuns({ taskId = "", limit = 50, includeDetails = false } = {}) {
      return (await scheduler.listRuns({ taskId, limit, includeDetails })).runs || [];
    },
    async createTask(input = {}, meta = {}) {
      refreshCapabilities();
      const approved = authorizeScheduledTask
        ? await authorizeScheduledTask(meta.principal, input) : input;
      const task = await scheduler.createTask({
        ...approved,
        interactionProfileId: input.interactionProfileId || "scheduled.default"
      }, { availableModels: availableModels ? await availableModels(meta.principal) : undefined });
      wakeWorker?.();
      return task;
    },
    async updateTask(taskId, patch = {}, meta = {}) {
      refreshCapabilities();
      const current = await scheduler.getTask(String(taskId || ""));
      const input = mergeTaskPatch(current, patch);
      const approved = authorizeScheduledTask
        ? await authorizeScheduledTask(meta.principal, input) : input;
      const task = await scheduler.updateTask(current.id, approved, {
        availableModels: availableModels ? await availableModels(meta.principal) : undefined
      });
      await revokeTaskGrant(current);
      wakeWorker?.();
      return task;
    },
    async setEnabled(taskId, enabled, meta = {}) {
      const current = await scheduler.getTask(String(taskId || ""));
      const task = await scheduler.updateTask(current.id, {
        ...current,
        revision: current.revision,
        enabled: Boolean(enabled)
      }, { availableModels: availableModels ? await availableModels(meta.principal) : undefined });
      wakeWorker?.();
      return task;
    },
    async runNow(taskId) {
      const run = await scheduler.runNow(String(taskId || ""));
      wakeWorker?.();
      return run;
    },
    async deleteTask(taskId) {
      const previous = await scheduler.getTask(String(taskId || ""));
      await scheduler.deleteTask(String(taskId || ""));
      await revokeTaskGrant(previous);
      wakeWorker?.();
      return true;
    }
  });
}
function createSessionManagerPluginService({ workbenchState }) {
  return Object.freeze({
    async forContext(context) {
      if (!sharedSpaces) return createSessionManagerPluginService({ workbenchState });
      let principal = context?.request?.principal || context?.principal;
      if (principal?.kind !== "account") {
        await accessControl.authorizeRunExecution({
          ...context, ...(context?.request || {}), principal
        });
        principal = { kind: "account", user: { id: principal.userId },
          space: await accountStore.space(principal.spaceId), contentScope: principal.contentScope };
      }
      // Session tools browse the actor's account catalog and its received
      // documents. The Run's original grant still guards the shared document.
      principal = { ...principal, contentScope: undefined };
      const store = createAuthorizedWorkbenchStore({ store: workbenchState, spaces: sharedSpaces, principal });
      return createSessionManagerSharingService({ store, sharing, principal,
        readSharedSession: async (contentPrincipal, id) => {
          const lease = await spaceBroker.acquireRuntime(contentPrincipal.contentScope.originSpaceId);
          try {
            return await createAuthorizedWorkbenchStore({
              store: lease.app.documentStore, spaces: sharedSpaces, principal: contentPrincipal
            }).readSession(id);
          } finally { lease.release(); }
        }
      });
    },
    async readSnapshot() {
      return await workbenchState.readSnapshot() || {
        snapshot: {
          version: 1,
          updatedAt: 0,
          tree: { id: "root", type: "folder", title: "Sessions", children: [] },
          index: [],
          docs: [],
          metas: []
        }
      };
    },
    readSession(sessionId) {
      return workbenchState.readSession(String(sessionId || ""));
    },
    createSession(input = {}) {
      return workbenchState.createSession(input);
    },
    updateSession(sessionId, patch = {}) {
      return workbenchState.updateSession(String(sessionId || ""), patch);
    },
    deleteSession(sessionId, input = {}) {
      return workbenchState.deleteSession(String(sessionId || ""), input);
    }
  });
}
function createToolsManagementPluginService({
  listTools,
  interactionProfiles
}) {
  return Object.freeze({
    listTools: (meta = {}) => listTools(meta.principal),
    getProfile(profileId) {
      return interactionProfiles.get(String(profileId || ""));
    },
    patchProfile(profileId, patch = {}) {
      return interactionProfiles.patch(String(profileId || ""), patch);
    }
  });
}
let executor = null;
let tools = null;
let capabilityTools = () => [];
const skillBundles = new SkillBundleService({
  artifactStore: marketplace?.artifactStore || (process.env.ZION_ARTIFACT_STORE ? artifactStoreFromEnvironment() : null),
  scopeId: runtimeSpaceId
});
const skillExecution = new SkillExecutionService({
  bundles: skillBundles,
  tools: () => tools,
  resolveTarget: async (args, context) => {
    if (adcBindingId(args.node_id)) {
      const { binding, call } = await adcExtensionHost.context(args.node_id, context);
      return { nodeId: args.node_id, root: args.workspace_root || binding.rootPath,
        adcTarget: call.target, binding };
    }
    if (args.node_id === "managed:account") {
      if (!extensionExecution) throw Object.assign(new Error("Account workspace is unavailable"), { statusCode: 503 });
      const config = await extensionExecution.resolveConfig({ nodeId: "managed:account" }, context.principal);
      return { nodeId: config.nodeId, root: args.workspace_root
        || nodePluginDataLocations.forPlugin("dev.skills", context, { access: "write" }).data.root };
    }
    if (!args.workspace_root) throw Object.assign(new Error("Physical Node preparation requires workspace_root"),
      { code: "skill_execution_root_required", statusCode: 422 });
    return { nodeId: args.node_id, root: args.workspace_root };
  },
  authorizeHost: async (context, install) => {
    if (!extensionExecution) throw Object.assign(new Error("Skill execution host is unavailable"), { statusCode: 503 });
    await extensionExecution.authorizeHost(context, install);
  }
});
const identityFileService = memoryServiceUrl ? createPluginFileService({
  toolHost: delegatedTools,
  authorizeRequest: null,
  serializeInvocations: false,
  dataLocation: (runContext, options) =>
    pluginDataLocations.forPlugin("dev.identity", runContext, options),
  fileClient: createAgentFsMemoryClient({
    baseUrl: memoryServiceUrl,
    secret: memoryBridgeSecret,
    ...(memoryAccountConnectionsDir && runtimeSpace?.kind !== "team" ? { authorizationProvider: createMemoryAccountAuthorization({
      directory: memoryAccountConnectionsDir, baseUrl: memoryServiceUrl, accessControl
    }) } : {})
  }),
  invocationPrefix: "dev.identity.file"
}) : null;
const identityMcpService = memoryMcpEnabled && memoryServiceUrl && enabledRuntimePluginIds.includes("dev.identity")
  ? createAgentFsMcpClient({ baseUrl: memoryServiceUrl, secret: memoryBridgeSecret })
  : null;
if (identityMcpService) await identityMcpService.discover();
const withIdentityFileHttpContext = async (
  actor,
  { access },
  operation
) => {
  if (!memoryServiceUrl || !accessControl) {
    throw Object.assign(new Error("Identity memory service is unavailable"), {
      statusCode: 503
    });
  }
  const principal = await accessControl.reauthorize(
    actor, access === "write" ? "runtime.write" : "runtime.read"
  );
  return await operation({ principal, sessionId: principal.documentId, policy: {
    preset: access === "write" ? "workspace-write" : "read-only",
    fileRoots: ["/memory/dev.identity"],
    allowedTerminalSessionIds: []
  } });
};
const publishModelRequest = createModelRequestPublisher({
  eventStore: workbenchState
});
const runModelRequestSubscription = observeRunModelRequests({
  runStore: runs,
  publish: publishModelRequest,
  onError(error, event) {
    process.stderr.write(
      `[runtime-model-observability:${event?.runId || "unknown"}] `
      + `${error?.message || String(error)}\n`
    );
  }
});
const agentRunnerService = createAgentRunnerPluginService({
  getExecutor: () => executor,
  interactionProfiles: interactionProfileStore,
  resolveModel,
  cancelAdc: call => adcTools.cancel(call)
});
let projectAutomationService = null;
const runtimePlugins = new RuntimePluginService({
  accountPlugins: marketplace,
  pluginRoots: [
    {
      path: externalPluginRoot,
      origin: "external",
      optional: true
    },
    {
      path: pluginRoot,
      origin: "builtin"
    }
  ],
  enabledPluginIds: enabledRuntimePluginIds,
  externalizedPluginIds: externalizedRuntimePluginIds,
  stateStore: workbenchState,
  dataLocations: pluginDataLocations,
  configByPluginId: {
    "dev.terminal-manager": {
      baseUrl: localToolsUrl,
      terminalManagementService
    },
    "dev.scheduler": {
      schedulerService: createSchedulerPluginService({
        scheduler,
        wakeWorker: () => schedulerWorker?.wake(),
        availableTools: () => tools?.supportedToolNames || [],
        availableModels: listAccountModelProfiles,
        availableNodes: () => nodeBroker?.snapshot().nodes || []
      })
    },
    "dev.session-manager": {
      sessionService: createSessionManagerPluginService({
        workbenchState
      })
    },
    "dev.langchain-chat": {
      modelService: createModelManagementPluginService({
        listProfiles: listAccountModelProfiles,
        importProfile: importModelProfile,
        deleteProfile: deleteModelProfile,
        selection: modelSelection
      })
    },
    "dev.tools": {
      toolService: createToolsManagementPluginService({
        listTools: principal => capabilityTools(principal),
        interactionProfiles: interactionProfileStore
      })
    },
    "dev.observability": {},
    "dev.goal": { runStore: runs },
    "dev.context-compression": {
      runStore: runs,
      modelLimits: async (model, principal) => {
        const selected = (await listAccountModelProfiles(principal))
          .find((item) => item.id === model?.profileId || (!model?.profileId && item.model === model?.modelId));
        return { ...(selected?.limits || selected?.metadata?.limits || {}),
          defaultOutputTokens: selected?.limits?.maxOutputTokens
            ? Math.min(selected.maxOutputTokens || selected.limits.maxOutputTokens, selected.limits.maxOutputTokens)
            : selected?.maxOutputTokens };
      },
      modelService: createPluginModelService({
        engine, resolveModel: resolveAccountModel,
        authorizeRequest: accountExecution?.authorizeExecution,
        onRequest: publishModelRequest
      })
    },
    "dev.skills": {
      availableNodes: () => nodeBroker?.snapshot().nodes || [],
      localSourceAvailable: toolMode === "local",
      marketplaceSkills: marketplace ? (context) => marketplace.skillsFor(context) : null,
      marketplaceSkillFile: marketplace ? (context, id, path, hash) => marketplace.skillFileFor(context, id, path, hash) : null,
      skillFile: async (_context, id, path, hash) => {
        const snapshot = (await workbenchState.readKV(SKILLS_RUNTIME_KV_KEY))?.value;
        const skill = snapshot?.catalog?.find((entry) => entry.id === id);
        if (!skill) throw Object.assign(new Error("Skill not found"), { statusCode: 404 });
        return skillBundles.file(skill, path, hash);
      },
      prepareSkill: marketplace ? (context, skill, args) => skillExecution.prepare(skill, args, context) : null
    },
    "dev.plugins": {
      pluginHostService
    },
    "dev.mail": {
      mailService: createMailManagementPluginService({
        interactionProfiles: interactionProfileStore, mailService, getBroker: () => runtimeTools
      })
    },
    "dev.identity": {
      fileService: identityFileService,
      spaceKind: runtimeSpace?.kind,
      authorizeContext: accessControl ? (context, access) => authorizeMemoryContext(accessControl, {
        context: { ...context,
          principal: context.request?.principal || context.principal,
          policy: context.request?.policy || context.policy,
          sessionId: context.request?.sessionId || context.sessionId,
          interactionProfileId: context.request?.interactionProfileId || context.interactionProfileId
        }, write: access === "write", filePaths: ["/memory/dev.identity"]
      }) : null,
      contextStore: new PostgresIdentityContextStore(postgresPool),
      contextBindingKey: `${memoryServiceUrl}|${memoryMcpEnabled ? "mcp" : "cli"}`,
      mcpService: identityMcpService,
      modelService: createPluginModelService({
        engine,
        resolveModel: resolveAccountModel,
        authorizeRequest: accountExecution?.authorizeExecution,
        onRequest: publishModelRequest,
        onRequestError(error, { requestContext } = {}) {
          process.stderr.write(
            `[runtime-model-observability:`
            + `${requestContext?.source || "runtime-plugin"}] `
            + `${error?.message || String(error)}\n`
          );
        }
      }),
      projectAutomation: {
        stateStore: workbenchState,
        runnerService: agentRunnerService,
        authorizeExecution: accountExecution?.authorizeProject,
        authorizeDelegation: accountExecution?.authorizeDelegation,
        revokeDelegation: accountExecution?.revokeDelegation,
        pollIntervalMs: projectAutomationPollIntervalMs,
        registerService(service) {
          projectAutomationService = service || null;
        },
        logger(level, message) {
          if (level !== "debug") {
            process.stderr.write(
              `[runtime-project-automation:${level}] ${message}\n`
            );
          }
        }
      },
      biography: {
        enabled: process.env.ZION_RUNTIME_IDENTITY_BIOGRAPHY_POSTPROCESSOR !== "0"
      }
    },
    "dev.agents": {
      agentRunnerService
    }
  },
  logger({ level, pluginId, message }) {
    process.stderr.write(
      `[runtime-plugin:${pluginId}] ${level}: ${message}\n`
    );
  }
});
startupCleanup.push(() => runtimePlugins.stop());
const pluginSnapshot = await runtimePlugins.start();
const sessionDocumentProjector = runtimePlugins.getDocumentProjector(
  "dev.session-manager.chat-document"
);
if (
  enabledRuntimePluginIds.includes("dev.session-manager")
  && (
    typeof sessionDocumentProjector?.prepareRun !== "function"
    || typeof sessionDocumentProjector?.projectEvents !== "function"
  )
) {
  throw new Error("Session Manager document projector failed to activate; refusing to serve conversations without editor output");
}
try {
  await syncRuntimePluginSkillsCatalog({
    store: workbenchState,
    bundles: skillBundles,
    plugins: runtimePlugins.getActivePluginInfos()
  });
} catch (error) {
  process.stderr.write(
    `[runtime-skills:warn] Plugin Skill catalog sync failed: ${error?.message || String(error)}\n`
  );
}
collaboration.setDocumentProjector(sessionDocumentProjector);
const extensionExecution = marketplace ? new ExtensionExecutionService({
  runs,
  resolveRun: async context => {
    const origin = context.principal?.contentScope?.originSpaceId;
    if (!origin || origin === runtimeSpaceId) return runs.get(context.runId);
    await accessControl.authorizeRunExecution(context);
    const lease = await spaceBroker.acquireRuntime(origin);
    try { return await lease.app.readContentRun(context); }
    finally { lease.release(); }
  },
  marketplace, tools: () => tools,
  resolveConfig: async (config, principal) => {
    if (config.nodeId !== "managed:account") return config;
    let target = managedNodeTools?.managedTarget(principal);
    if (!target && workspaceProvisioner) {
      await workspaceProvisioner.ensure(String(principal?.userId || principal?.user?.id || ""));
      target = managedNodeTools?.managedTarget(principal);
    }
    if (!target) throw Object.assign(new Error("账户沙箱尚未开通"), { code: "sandbox_account_unbound", statusCode: 403 });
    return { ...config, nodeId: target.nodeId };
  },
  hostBridge: new ExtensionHostBridge({
    tools: () => tools,
    authorizeModelHost: (nodeId, principal, options) => adcExtensionHost.authorizeModelHost(nodeId, principal, options),
    hasNativeHost: (nodeId, principal) => adcBindingId(nodeId)
      ? adcExtensionHost.has(nodeId, principal)
      : !!nodeBroker?.nodes.get(nodeId)?.registration.capabilities
        .some((capability) => capability.name === EXTENSION_HOST_TOOL),
    resolveResourceEpoch: async (binding, context) => {
      if (adcBindingId(binding.config.nodeId)) return adcExtensionHost.epoch(binding, context);
      if (!managedNodeTools?.isManagedNode(binding.config.nodeId, context.principal)) {
        return nodeBroker?.nodes.get(binding.config.nodeId)?.registration.instanceId;
      }
      await authorizeSandboxActor(context);
      return sandboxTools.prepareExtensionHost(context, context.signal);
    },
    nativeInvoke: async (invocation, signal) => {
      const input = invocation.toolCall.arguments;
      const cleanup = invocation.extensionCleanup && ["cancel", "dispose"].includes(input.action)
        && input.binding.accountId === String(invocation.principal?.userId || invocation.principal?.user?.id || "");
      if (accountStore && !cleanup) {
        const grant = await accountStore.validateGrant(invocation.principal);
        if (!grant.scopes.includes("resource.execute")) throw Object.assign(
          new Error("resource_execution_denied"), { code: "resource_execution_denied", statusCode: 403 });
        const original = { ...invocation, policy: grant.policy };
        const policy = await accessControl.authorizeRunExecution(original);
        await extensionExecution.authorizeHost({ ...original, policy }, { config: input.binding.config });
      }
      return nodeBroker.invoke(invocation, signal);
    },
    acquireActivity: (binding, context) => {
      const target = managedNodeTools?.managedTarget(context.principal);
      return target?.nodeId === binding.config.nodeId
        ? sandboxTools.acquireActivityLease(binding.accountId, target.binding.workspaceId) : null;
    }
  }),
  allowNode: async (nodeId, principal) => {
    if (adcBindingId(nodeId)) {
      await adcExtensionHost.context(nodeId, { principal });
      return true;
    }
    if (parseList(process.env.ZION_PLATFORM_NODE_IDS || "node:cloud-runtime").includes(nodeId)) return false;
    if (managedNodeTools?.isManagedNode(nodeId, principal)) return true;
    if (!nodeBroker?.snapshot().nodes.some((node) => node.nodeId === nodeId)) return false;
    return !accessControl || (await accessControl.store.listDevices())
      .some((device) => device.deviceId === nodeId && device.kind === "resource" && !device.revokedAt);
  }
}) : null;
const accountModelCatalog = marketplace ? new AccountExtensionModelCatalog({ marketplace }) : null;
accountModelEngine = extensionExecution ? new AccountExtensionModelEngine({
  engine: configuredEngine, runs, execution: extensionExecution, catalog: accountModelCatalog,
  authorize: (request) => accountStore ? accessControl.authorizeRunExecution(request) : undefined
}) : null;
let extensionBindings;
const extensionOutbox = extensionExecution ? new ExtensionOutbox({
  pool: postgresPool, spaceId: runtimeSpaceId, runs,
  execute: (...args) => extensionBindings.runJob(...args),
  onError: (error, context = {}) => process.stderr.write(
    `[runtime-extension-job] ${context.jobId || ""} ${error.code || "extension_job_error"}\n`)
}) : null;
extensionBindings = extensionExecution ? new ExtensionRunBindings({
  execution: extensionExecution, outbox: extensionOutbox,
  authorize: (request) => accountStore ? accessControl.authorizeRunExecution(request) : undefined
}) : null;
if (extensionExecution) extensionExecution.publishEvents = (...args) => extensionBindings.publishEvents(...args);
startupCleanup.push(() => extensionOutbox?.close());
startupCleanup.push(() => extensionExecution?.bridge.close());
const pluginTools = withExtensionTools(runtimePlugins, extensionExecution);
const adcConnection = createAdcConnectionService({
  stateStore: workbenchState,
  serviceUrl: process.env.ZIOON_ADC_SERVICE_URL || process.env.ZIOON_ADC_ORIGIN || "https://adc.zioon.tech"
});
startupCleanup.push(() => adcConnection.dispose());
const executionResourceStore = new ExecutionResourceStore(postgresPool);
const legacyDrain = new LegacyResourceDrain({
  pool: postgresPool, broker: nodeBroker, runs,
  inventory: async (context, mapping) => {
    const inventory = await terminalManagementService.listInventory({ runContext: { ...context,
      target: { nodeId: mapping.node_id, resourceId: mapping.resource_id } } });
    const development = await workbenchState.readKV(`runtime.plugins.development.private.${
      createHash("sha256").update(context.principal.user.id).digest("hex")}`);
    // Legacy hosts/watchers have no complete public lifecycle inventory. Keep
    // that limitation explicit until a trial supplies the missing device proof.
    return { verified: false, sessions: inventory.sessions.length,
      extensions: [...(extensionExecution?.bridge.bindings.values() || [])]
        .filter(v => v.binding.config.nodeId === mapping.node_id).length,
      development: (development?.value?.entries || []).filter(v => v.nodeId === mapping.node_id).length };
  }
});
if (nodeBroker) nodeBroker.authorizeMigrationInvocation = (call, selected) => legacyDrain.authorizeInvocation(call, selected);
const executionResources = new ExecutionResourceRouter({
  store: executionResourceStore, connection: adcConnection, delegated: analysisTools, legacyDrain,
  enabled: enabledFlag(process.env.ZIOON_ADC_EXECUTION_RESOURCES),
  authorize: async (request, binding) => {
    if (!accountStore) throw Object.assign(new Error("ADC resources require account mode"), { statusCode: 403 });
    if (request.principal?.kind === "account") await accessControl.reauthorize(request.principal, "runtime.read");
    else {
      const grant = await accessControl.accounts.validateGrant(request.principal, request.policy);
      if (!grant.scopes.includes("resource.execute")) throw Object.assign(new Error("resource_execution_denied"), { statusCode: 403 });
      await accessControl.authorizeRunExecution(request);
    }
    const blocked = String(process.env.ZIOON_ADC_PLATFORM_NODE_IDS || "").split(",").filter(Boolean);
    if (blocked.includes(binding.providerNodeId)) throw Object.assign(new Error("platform_node_execution_denied"), { statusCode: 403 });
    if (request.principal?.kind === "service")
      await adcConnection.validateDelegation(request);
  }
});
const adcInvocations = new AdcInvocationStore(postgresPool);
const adcConsumption = new AdcConsumptionService({ invocations: adcInvocations, connection: adcConnection,
  originSpaceId: runtimeSpaceId });
adcConsumption.start();
startupCleanup.push(() => adcConsumption.dispose());
const adcTools = new AdcToolProvider({ router: executionResources, connection: adcConnection,
  invocations: adcInvocations, consumption: adcConsumption,
  persistResult: (invocation, result) => withAdcBroker(invocation, broker => broker.persistExternalResult(invocation, result)),
  readResult: invocation => withAdcBroker(invocation, broker => broker.readExternalResult(invocation)) });
executionResources.adcTools = adcTools;
const deviceComponentRelease = createDeviceComponentRelease(
  fileURLToPath(new URL("../generated/device-component/", import.meta.url)));
const adcExtensionHost = new AdcExtensionHostAdapter({
  router: executionResources, connection: adcConnection, invocations: adcInvocations,
  consumption: adcConsumption,
  providerId: process.env.ZIOON_ADC_PROVIDER_ID || (await deviceComponentRelease.descriptor())?.providerId || "zioon"
});
if (extensionExecution) extensionExecution.bridge.adcAdapter = adcExtensionHost;
skillExecution.adcAdapter = adcExtensionHost;
const executionResourceService = new ExecutionResourceService({
  store: executionResourceStore, router: executionResources, connection: adcConnection,
  monitor: createAdcResourceMonitor({ pool: postgresPool, connection: adcConnection,
    legacyInventory: (context, resource) => legacyDrain.inspect(context, resource) }),
  authorize: (context) => accessControl.reauthorize(context.principal, "runtime.read")
});
const executionResourceHttpHandler = createExecutionResourceHttpHandler({ service: executionResourceService });
const adcWorkspaceService = createAdcWorkspaceService({
  connection: adcConnection, router: executionResources, store: executionResourceStore,
  enabled: enabledFlag(process.env.ZIOON_ADC_WORKSPACE),
  canReadDeviceSummary: call => canReadPersonalAdcDeviceSummary(accountStore, call),
  authorize: async call => {
    if (!accountStore) throw Object.assign(new Error("ADC Workspace requires account mode"), { statusCode: 403 });
    await accessControl.reauthorize(call.principal, "runtime.read");
  }
});
terminalManagementService.setAdcWorkspace(adcWorkspaceService);
const adcWorkspaceHttpHandler = createAdcWorkspaceHttpHandler({ service: adcWorkspaceService });
const runtimeToolOptions = {
  localTools: executionResources,
  mailService,
  pluginTools,
  receipts: runs,
  onResultPersisted: invocation => adcConsumption.complete(invocation),
  mcpEnabled,
  delegatedToolNames: ["node", "sandbox"].includes(toolMode)
    ? LOCAL_TOOLS_TOOL_DEFINITIONS.map((tool) => tool.name)
    : null,
  authorizeInvocation: async (invocation) => {
    const authorized = accountStore
      ? await accessControl.authorizeInvocation(invocation)
      : invocation;
    await pluginTools.authorizeInvocation?.(authorized);
    if (!pluginTools.hasTool(authorized.toolCall?.name)
      && !RUNTIME_NATIVE_TOOL_DEFINITIONS.some((tool) => tool.name === authorized.toolCall?.name)) {
      if (authorized.target?.resourceBindingId) {
        await executionResources.resolveTarget(authorized);
        if (!enabledFlag(process.env.ZION_ACCOUNT_ALLOW_RESOURCE_EXECUTION)) {
          throw Object.assign(new Error("resource_execution_denied"), { statusCode: 403 });
        }
      } else await analysisTools.authorizeInvocation(authorized);
    }
    return authorized;
  }
};
const runtimeTools = new RuntimeToolBroker(runtimeToolOptions);
const contentToolBrokers = new WeakMap();
const withAdcBroker = async (invocation, operation) => {
  const origin = invocation.principal?.contentScope?.originSpaceId;
  if (!origin || origin === runtimeSpaceId) return operation(runtimeTools);
  const lease = await spaceBroker.acquireRuntime(origin);
  try {
    await lease.app.readContentRun(invocation);
    let broker = contentToolBrokers.get(lease.app.runStore);
    if (!broker) {
      broker = new RuntimeToolBroker({ ...runtimeToolOptions, receipts: lease.app.runStore });
      contentToolBrokers.set(lease.app.runStore, broker);
    }
    return await operation(broker);
  } finally { lease.release(); }
};
const adcExecutionController = createAdcExecutionController({ provider: adcTools, withBroker: withAdcBroker });
const accountTools = {
  get supportedToolNames() { return runtimeTools.supportedToolNames; },
  getToolDefinitions: () => runtimeTools.getToolDefinitions(),
  authorizeForReplay: invocation => withAdcBroker(invocation, broker => broker.authorizeForReplay(invocation)),
  persistExternalResult: (invocation, result) => withAdcBroker(invocation, broker => broker.persistExternalResult(invocation, result)),
  async listTools(request) {
    if (!request.principal?.contentScope || request.principal.spaceId === runtimeSpaceId) {
      return runtimeTools.listTools(request);
    }
    const lease = await spaceBroker.acquireRuntime(request.principal.spaceId);
    try { return await lease.app.listContentTools(request); }
    finally { lease.release(); }
  },
  async invoke(invocation, signal) {
    if (!invocation.principal?.contentScope || invocation.principal.spaceId === runtimeSpaceId) {
      return runtimeTools.invoke(invocation, signal);
    }
    const lease = await spaceBroker.acquireRuntime(invocation.principal.spaceId);
    try { return await lease.app.invokeContentTool(invocation, signal); }
    finally { lease.release(); }
  }
};
tools = sharedRuntime ? sharedRuntime.wrapTools(accountTools) : accountTools;
observabilityProjection.tools = new Set(tools.supportedToolNames);
observabilityProjection.start();
const knownToolDefinitions = new Map(
  [
    ...RUNTIME_TOOL_DEFINITIONS,
    ...analysisTools.getToolDefinitions(),
    ...pluginTools.getToolDefinitions(),
    ...RUNTIME_NATIVE_TOOL_DEFINITIONS
  ].map((tool) => [tool.name, tool])
);
capabilityTools = async principal => {
  const disabled = new Set(await marketplace?.disabledRuntimePluginIds({ principal }) || []);
  const delegatedDefinitions = analysisTools.getToolDefinitions();
  const definitions = new Map([
    ...knownToolDefinitions,
    ...delegatedDefinitions.map((tool) => [tool.name, tool]),
    ...RUNTIME_NATIVE_TOOL_DEFINITIONS.map((tool) => [tool.name, tool])
  ]);
  return (tools.supportedToolNames || []).filter(name => !disabled.has(definitions.get(name)?.pluginId)).map((name) =>
    ({
      ...(definitions.get(name) || {
        name,
        description: `Device-provided tool: ${name}`,
        inputSchema: { type: "object" },
        hostKinds: ["device"]
      }),
      modelInjectable: true
    })
  );
};
const defaultAvailableToolNames = [
  ...new Set(tools.supportedToolNames || [])
];
const sharedMemoryToolNames = runtimeSpace?.kind === "team"
  ? [...AGENTFS_MCP_READ_NAMES, ...AGENTFS_MCP_WRITE_TOOLS.map(name => `${AGENTFS_MCP_PREFIX}${name}`)] : [];
let defaultInteractionProfile = interactionProfileStore.ensure(
  {
    ...createDefaultInteractionProfile({
    modelProfileId: (!platformContext && defaultInteractionModelProfileId) || profile?.id,
    availableToolNames: defaultAvailableToolNames
    }),
    ...(platformContext ? {
      policy: {
        ...SANDBOX_TERMINAL_POLICY,
        allowedTools: defaultAvailableToolNames.filter((name) =>
          DEFAULT_INTERACTIVE_READONLY_TOOL_NAMES.includes(name)
          || SANDBOX_TERMINAL_POLICY.allowedTools.includes(name) || name === "extensionsCall"
          || runtimeSpace?.kind === "team" && (name === "spaceCapabilityCall" || sharedMemoryToolNames.includes(name))
        ),
        maxToolCalls: 50
      },
      metadata: { includeTerminalContext: true, defaultToolSetVersion: DEFAULT_PROFILE_TOOLSET_VERSION }
    } : {})
  }
);
if (platformContext && engineMode === "openai"
  && !models.list().some(item => item.id === defaultInteractionProfile.modelProfileId)) {
  defaultInteractionProfile = interactionProfileStore.patch(DEFAULT_INTERACTION_PROFILE_ID, {
    modelProfileId: profile.id
  });
}
if (platformContext
  && defaultInteractionProfile.modelProfileId === models.defaultProfileId
  && Number(defaultInteractionProfile.metadata?.defaultToolSetVersion) > 0
  && Number(defaultInteractionProfile.metadata?.defaultToolSetVersion) <= DEFAULT_PROFILE_TOOLSET_VERSION
  && !credentials.has(models.get(defaultInteractionProfile.modelProfileId).credentialRef)
  && profile?.id !== defaultInteractionProfile.modelProfileId) {
  defaultInteractionProfile = interactionProfileStore.patch(DEFAULT_INTERACTION_PROFILE_ID, {
    modelProfileId: profile.id
  });
}
defaultInteractionProfile = mergeDefaultProfileTools(
  interactionProfileStore,
  defaultInteractionProfile,
  {
    profileId: DEFAULT_INTERACTION_PROFILE_ID,
    availableToolNames: defaultAvailableToolNames,
    allowedToolNames: platformContext
      ? [...DEFAULT_INTERACTIVE_READONLY_TOOL_NAMES, ...SANDBOX_TERMINAL_POLICY.allowedTools, "extensionsCall",
        ...(runtimeSpace?.kind === "team" ? ["spaceCapabilityCall", ...sharedMemoryToolNames] : [])]
      : [...DEFAULT_INTERACTIVE_READONLY_TOOL_NAMES,
        ...(runtimeSpace?.kind === "team" ? ["spaceCapabilityCall", ...sharedMemoryToolNames] : []),
        ...(extensionExecution && defaultInteractionProfile.policy?.preset === "trusted-automation"
          ? ["extensionsCall"] : [])],
    version: DEFAULT_PROFILE_TOOLSET_VERSION,
    replaceDefaultTools: true
  }
);
if (runtimeSpace?.kind === "team") {
  defaultInteractionProfile = interactionProfileStore.patch(DEFAULT_INTERACTION_PROFILE_ID, {
    policy: { ...defaultInteractionProfile.policy, fileRoots: ["/memory/dev.identity"],
      allowedCommandPrefixes: [], allowedTerminalSessionIds: [], allowedRecipients: [], maxMailPerRun: 0 },
    metadata: { ...defaultInteractionProfile.metadata, includeTerminalContext: false }
  });
}
if (runtimeSpace?.legacyAccountWorkspace
  && defaultInteractionProfile.policy?.fileRoots?.length === 1
  && defaultInteractionProfile.policy.fileRoots[0] === "/memory/dev.identity") {
  // Undo only the generated team-space ceiling; preserve the user's tools,
  // preset and other interaction settings.
  defaultInteractionProfile = interactionProfileStore.patch(DEFAULT_INTERACTION_PROFILE_ID, {
    policy: { ...defaultInteractionProfile.policy, fileRoots: [] }
  });
}
mergeDefaultProfileTools(
  interactionProfileStore,
  interactionProfileStore.ensure(
    createDefaultScheduledInteractionProfile({
      modelProfileId: (!platformContext && defaultInteractionModelProfileId) || profile?.id,
      availableToolNames: defaultAvailableToolNames
    })
  ),
  {
    profileId: DEFAULT_SCHEDULED_INTERACTION_PROFILE_ID,
    availableToolNames: defaultAvailableToolNames,
    allowedToolNames: DEFAULT_SCHEDULED_READONLY_TOOLS,
    version: DEFAULT_PROFILE_TOOLSET_VERSION,
    replaceDefaultTools: true
  }
);
scheduler.setAvailableTools(tools.supportedToolNames);
scheduler.setAvailableModels(listModelProfilesWithCredentialStatus());
scheduler.setAvailableNodes(nodeBroker?.snapshot().nodes || []);
const nodeHttpHandler = nodeBroker
  ? createNodeHttpHandler({
      broker: nodeBroker,
      token: accessControl ? "" : nodeToken,
      maxRequestBytes: nodeHttpMaxRequestBytes,
      authorize: accessControl
        ? (input) => accessControl.authorizeNode(input)
        : null
    })
  : null;
const deviceServiceHttpHandler = createDeviceServiceHttpHandler({
  dataFiles: localDataFiles,
  broker: nodeBroker,
  terminalService: terminalManagementService,
  serviceBaseUrls: nodeBroker
    ? { "plugin-service": pluginServiceUrl }
    : {
        "local-tools": localToolsUrl,
        "plugin-service": pluginServiceUrl
      },
  authorize: accessControl
    ? (request, route) => accessControl.authorizeDeviceService(request, route)
    : null,
  maxRequestBytes: deviceServiceMaxRequestBytes
});
const deviceServiceWebSocketHandler = createDeviceServiceWebSocketHandler({
  broker: nodeBroker,
  serviceBaseUrls: nodeBroker
    ? {}
    : {
        "local-tools": localToolsUrl
      },
  authorize: accessControl
    ? (request, route) => accessControl.authorizeDeviceService(request, route)
    : null
});
const listRunControllers = (request) => {
  if (request?.principal?.contentScope && request.principal.spaceId !== runtimeSpaceId) return [];
  const controllers = [...runtimePlugins.getRunControllers(), ...configuredRunControllers];
  if (new Set(controllers.map((controller) => controller.id)).size !== controllers.length) {
    throw new Error("Duplicate Runtime Hook controller id");
  }
  return controllers;
};
executor = createAgentExecutor({
  engine,
  tools,
  runs,
  contexts: runtimePlugins.getContextProviders().map(provider => ({ ...provider,
    id: provider.id, order: provider.order, stage: provider.stage, required: provider.required,
    ...(provider.prepare ? { prepare: async context => context.request?.principal?.contentScope
      && context.request.principal.spaceId !== runtimeSpaceId ? null : provider.prepare(context) } : {}),
    ...(provider.contribute ? { contribute: async (messages, context) => context.request?.principal?.contentScope
      && context.request.principal.spaceId !== runtimeSpaceId ? messages : provider.contribute(messages, context) } : {})
  })),
  controllers: [],
  bindRun: async (request, context) => {
    const spaceBindings = await sharedRuntime?.prepare(request, context);
    let callerLease, resourceBindings = {};
    try {
      if (request.principal?.contentScope && request.principal.spaceId !== runtimeSpaceId) {
        callerLease = await spaceBroker.acquireRuntime(request.principal.spaceId);
        resourceBindings = await callerLease.app.prepareContentBindings(request, context);
      } else if (extensionBindings) resourceBindings = await extensionBindings.prepare(request, context);
    } catch (error) {
      callerLease?.release();
      await spaceBindings?.dispose?.();
      throw error;
    }
    const bindings = {
      ...resourceBindings,
      contexts: [...(spaceBindings?.contexts || []), ...(resourceBindings.contexts || [])],
      controllers: [...(spaceBindings?.controllers || []), ...(resourceBindings.controllers || [])],
      metadata: { ...resourceBindings.metadata, ...spaceBindings?.metadata },
      async dispose() {
        try { await resourceBindings.dispose?.(); }
        finally {
          try { await spaceBindings?.dispose?.(); }
          finally { callerLease?.release(); }
        }
      }
    };
    try {
      let model = !spaceBindings && accountModelEngine ? await accountModelEngine.prepare(request, context) : {};
      if (request.principal?.contentScope && isExtensionModel(request.model)) {
        const lease = await spaceBroker.acquireRuntime(request.principal.spaceId);
        try { model = await lease.app.prepareContentModel(request, context); }
        finally { lease.release(); }
      }
      return { ...bindings, controllers: [...(bindings.controllers || []), ...listRunControllers(request),
        ...(request.target?.provider === "adc" && (!request.principal?.contentScope || request.principal.spaceId === runtimeSpaceId)
          ? [adcExecutionController] : [])],
        metadata: { ...bindings.metadata, ...model.metadata } };
    } catch (error) { await bindings.dispose?.(); throw error; }
  },
  authorizeRun: accountStore
    ? (request, phase) => phase === "admission"
      ? request.policy
      : accessControl.authorizeRunExecution(request)
    : undefined,
  scheduleTimeout(callback, timeoutMs) {
    const timer = setTimeout(callback, timeoutMs);
    return { dispose: () => clearTimeout(timer) };
  }
});
const projectAutomationRuntimeAvailable = pluginSnapshot.plugins.some((plugin) => (
  plugin.id === "dev.identity" && plugin.status === "active"
)) && !!projectAutomationService;
const projectAutomationRuntimeEnabled = projectAutomationWorkerEnabled
  && projectAutomationRuntimeAvailable;
if (projectAutomationRuntimeEnabled) {
  projectAutomationService.start();
}
const schedulerWorker = schedulerWorkerEnabled
  ? new RuntimeSchedulerWorker({
      executor,
      scheduler,
      canExecuteTask: task => marketplace
        ? marketplace.runtimePluginEnabled("dev.scheduler", { principal: task.executionPrincipal }) : true,
      sessions: sharedSpaces ? new Proxy(runs, { get(target, key) {
        if (key === "createSession") return async (record, context) => {
          await accessControl.authorizeRunExecution({ principal: context.principal, policy: record.policy,
            interactionProfileId: record.metadata?.interactionProfileId });
          await sharedSpaces.transaction(runtimeSpaceId, async client => {
            await sharedSpaces.registerDocument(context.principal.userId, runtimeSpaceId, record.id, client);
            await runs.createSession(record, { client });
          });
        };
        return typeof target[key] === "function" ? target[key].bind(target) : target[key];
      } }) : runs,
      tools: accountTools,
      resources: executionResources,
      adcTools,
      resolveRequest: (request) => modelSelection.resolveRequest(request, request.principal),
      availableTools: () => tools.supportedToolNames,
      pollIntervalMs: schedulerPollIntervalMs,
      logger(level, message) {
        if (level !== "debug") {
          process.stderr.write(`[runtime-scheduler:${level}] ${message}\n`);
        }
      }
    })
  : null;
if (marketplace) scheduler.disabledAccountIds = () => marketplace.disabledRuntimePluginUsers("dev.scheduler");
const legacyMigration = legacyStateMigrationEnabled && !accountStore
  ? await migrateLegacyLocalToolsState({
      baseUrl: localToolsUrl,
      workbenchState,
      scheduler,
      logger(level, message) {
        if (level !== "debug") {
          process.stderr.write(`[runtime-migration:${level}] ${message}\n`);
        }
      }
    })
  : { available: false, reason: "disabled" };
if (legacyMigration.ok) {
  try {
    await scheduler.checkpoint();
  } catch (error) {
    process.stderr.write(
      `[runtime-migration:warn] Scheduler checkpoint failed: ${error.message}\n`
    );
  }
}
const serviceHttpHandlers = [
  createAdcConnectionHttpHandler({ connection: adcConnection, accessControl }),
  createMailHttpHandler({ service: mailService, afterSave: config => {
    const profile = interactionProfileStore.get("interactive.default");
    if (profile) interactionProfileStore.patch(profile.id, buildMailProfilePatch(profile, {
      recipients: config.recipients, defaultRecipient: config.defaultRecipient, notifyAlways: config.notifyAlways
    }));
  } }),
  executionResourceHttpHandler,
  adcWorkspaceHttpHandler,
  createWebhookHttpHandler({ store: webhooks, accessControl, trustedOrigins: extensionTrustedOrigins }),
  ...(marketplace ? [createMarketplaceHttpHandler({
    service: marketplace, jobs: extensionOutbox,
    connections: async (principal) => {
      await accessControl.reauthorize(principal, "resource.execute");
      const devices = (await accessControl.store.listDevices()).filter((d) => d.kind === "resource" && !d.revokedAt);
      const platformNodes = parseList(process.env.ZION_PLATFORM_NODE_IDS || "node:cloud-runtime");
      return [
        ...await Promise.all((enabledFlag(process.env.ZIOON_ADC_EXECUTION_RESOURCES)
          ? await executionResourceStore.list(principal) : []).filter(binding => binding.state === "active")
          .map(async binding => {
            let readiness;
            try { readiness = await adcExtensionHost.readiness(`adc:${binding.id}`, principal); }
            catch (error) { readiness = { status: "connection_required", reason: error.code || "adc_connection_unavailable" }; }
            const component = readiness.status === "component_required" ? await deviceComponentRelease.descriptor() : null;
            return { nodeId: `adc:${binding.id}`, label: binding.label || binding.providerNodeId,
              kind: "device", ...readiness, workspaceRoot: binding.rootPath,
              ...(component?.providerId === adcExtensionHost.providerId ? { component } : {}) };
          })),
        ...(managedNodeTools ? [{ nodeId: "managed:account", label: "账户工作区", kind: "managed",
          workspaceRoot: "/workspace", status: managedNodeTools.managedTarget(principal) ? "available" : "unprovisioned" }] : []),
        ...(nodeBroker?.snapshot().nodes || []).filter((node) => !platformNodes.includes(node.nodeId)
          && devices.some((d) => d.deviceId === node.nodeId)).map((node) => ({
          nodeId: node.nodeId, label: node.label || node.nodeId, kind: "device", status: node.status,
          workspaceRoot: node.resources.find((r) => r.kind === "workspace")?.workspaceRoot || ""
        }))
      ];
    }
  })] : []),
  ...(sandboxTools ? [createSandboxHttpHandler({ broker: sandboxTools, accessControl })] : []),
  createAssetHttpHandler({ assets: assetService, bindContentAsset: sharedSpaces ? (principal, asset) =>
    sharedSpaces.transaction(runtimeSpaceId, client => sharedSpaces.bindDocumentAssets(
      principal.user.id, runtimeSpaceId, principal.contentScope.documentId, [asset.id], client)) : null }),
  createObservabilityHttpHandler({
    service: observabilityService,
    projection: observabilityProjection,
    canViewExternalTrace: (principal) => (
      !accessControl || accessControl.hasScope?.(principal, "device.manage")
    )
  }),
  createPluginLocationsHttpHandler({ locations: pluginDataLocations }),
  ...(identityFileService ? [createPluginFilesHttpHandler({
    pluginId: "dev.identity",
    fileService: identityFileService,
    withRunContext: withIdentityFileHttpContext
  })] : []),
  createSkillsCatalogHttpHandler({
    store: workbenchState,
    bundles: skillBundles,
    marketplace,
    availableNodes: () => nodeBroker?.snapshot().nodes || [],
    localSourceAvailable: toolMode === "local",
    maxRequestBytes: runtimeMaxRequestBytes
  }),
  createModelGatewayHttpHandler({
    profiles: listModelProfiles,
    credentials
  }),
  createPluginDevelopmentHttpHandler({ service: pluginDevelopment }),
  createWorkbenchStateHttpHandler({
    store: workbenchState,
    spaces: sharedSpaces,
    readOnlyKeys: [
      "runtime.plugins.dev.identity.identity.snapshot",
      SKILLS_RUNTIME_KV_KEY,
      SKILLS_RUNTIME_SOURCES_KV_KEY
    ],
    reauthorize: accessControl
      ? (principal) => accessControl.reauthorize(principal, "runtime.read")
      : null
  }),
  createSchedulerHttpHandler({
    scheduler,
    abortRun: (runId, reason) => schedulerWorker?.abort(runId, reason),
    wakeWorker: () => schedulerWorker?.wake(),
    availableTools: () => tools.supportedToolNames,
    availableModels: listAccountModelProfiles,
    availableNodes: () => nodeBroker?.snapshot().nodes || [],
    authorizeTask: authorizeScheduledTask,
    authorizeMutation: principal => marketplace?.assertRuntimePlugin("dev.scheduler", { principal }),
    onTaskChanged: revokeTaskGrant,
    maxRequestBytes: schedulerMaxRequestBytes
  }),
  ...(deviceServiceHttpHandler ? [deviceServiceHttpHandler] : []),
  ...(projectAutomationRuntimeAvailable
    ? [createProjectAutomationHttpHandler({
        service: projectAutomationService
      })]
    : [])
];
const workbenchStaticHandler = workbenchDist
  ? await createWorkbenchStaticHttpHandler({ root: workbenchDist,
      connectOrigins: [process.env.ZIOON_ADC_SERVICE_URL || process.env.ZIOON_ADC_ORIGIN || "https://adc.zioon.tech"] })
  : null;
const canonicalWorkbenchHostHandler = accountStore && !oidcProvider?.secureCookies
  ? (request, response, url) => {
      if (!["GET", "HEAD"].includes(request.method)) return false;
      if (url.pathname === "/health" || url.pathname.startsWith("/v1/")) return false;
      const canonical = new URL(publicBaseUrl);
      const requestHost = String(request.headers.host || "").toLowerCase();
      if (!requestHost || requestHost === canonical.host.toLowerCase()) return false;
      response.writeHead(307, {
        location: `${canonical.origin}${url.pathname}${url.search}`,
        "cache-control": "no-store"
      });
      response.end();
      return true;
    }
  : null;
const runtimeHealth = createRuntimeHealthProvider({
  pool: postgresPool,
  spaceId: runtimeSpaceId,
  startedAt: runtimeStartedAt,
  modelRequestDetailMaxRows,
  modelRequestDetailMaxStoredBytes,
  nodeBroker,
  runStore: runs,
  receiptStore: receiptMaintenance,
  schedulerWorker,
  projectAutomationService
});
const platformAdmin = accessControl && !platformContext
  ? await new PlatformAdminService({ pool: postgresPool, health: runtimeHealth,
    directory: await createAdminDirectoryClient(), serviceHealth: createAdminServiceHealth(),
    cloudMonitorUrl: process.env.ZIOON_ADMIN_CLOUD_MONITOR_URL || "" }).initialize() : null;
const runtime = createRuntimeServer({
  executor,
  runs,
  waitingTerminalOutbox: extensionTerminalOutbox,
  host,
  port,
  allowRemote: allowInsecureRemote,
  modelProfiles: listAccountModelProfiles,
  resolveModel: resolveAccountModel,
  modelSelection,
  importModelProfile,
  deleteModelProfile,
  interactionProfiles: interactionProfileStore,
  capabilityTools,
  accessControl,
  nodeHttpHandler,
  publicHttpHandlers: [
    ...(platformAdmin ? [createPlatformAdminHandler({ service: platformAdmin, access: accessControl })] : []),
    ...(accessControl && sharedAccountIssuer ? [createAccountAppHandoff({
      access: accessControl,
      key: await sharedAccountKey(process.env.ZIOON_ACCOUNT_SESSION_KEY_FILE),
      appOrigin: process.env.ZIOON_MARKETPLACE_ORIGIN || "https://marketplace.zioon.tech",
      appOrigins: {
        workbench: process.env.ZIOON_WORKBENCH_ORIGIN || "https://workbench.zioon.tech",
        mobile: process.env.ZIOON_MOBILE_ORIGIN || "https://mobile.zioon.tech",
        admin: process.env.ZIOON_ADMIN_ORIGIN || "https://admin.zioon.tech"
      }
    })] : []),
    ...(marketplace ? [async (request, response, url) => {
      if (request.method !== "GET" || url.pathname !== "/v1/marketplace/public") return false;
      const snapshot = await marketplace.snapshot("");
      response.writeHead(200, { "content-type": "application/json; charset=utf-8",
        "cache-control": "public, max-age=60", "x-content-type-options": "nosniff" });
      response.end(JSON.stringify({ categories: snapshot.categories, entries: snapshot.entries }));
      return true;
    }] : []),
    ...(accessControl ? [accessControl.handleHttp.bind(accessControl)] : []),
    ...(sharedSpaces ? [createDocumentPresenceHttpHandler({ sharing, spaces: sharedSpaces, accessControl,
      acquireRuntime: id => spaceBroker.acquireRuntime(id) })] : []),
    ...(sharing ? [createDocumentLinkHttpHandler({ sharing, accessControl,
      ...(workbenchDist ? { readReaderTemplate: () => readFile(join(workbenchDist, "share-reader.html"), "utf8") } : {}),
      readDocumentAsset: async (userId, spaceId, documentId, assetId) => {
        const lease = await spaceBroker.acquireRuntime(spaceId);
        try { return await lease.app.readDocumentAsset(userId, documentId, assetId); }
        finally { lease.release(); }
      }
    })] : []),
    ...(sharing ? [createSharingHttpHandler({ sharing, models: modelSharing, accessControl, publicBaseUrl,
      mutateFolder: async (userId, shareId, input) => {
        if (input?.action === "importDocument") return createSharedFolderTransfer({
          sharing, spaces: sharedSpaces, acquireRuntime: id => spaceBroker.acquireRuntime(id)
        })(userId, shareId, input);
        const grant = await sharing.requireGrant(userId, shareId);
        const lease = await spaceBroker.acquireRuntime(grant.originSpaceId);
        try { return await lease.app.mutateSharedFolder(userId, shareId, input); }
        finally { lease.release(); }
      },
      readDocumentVisitors: async (originSpaceId, documentId, self) => {
        const lease = await spaceBroker.acquireRuntime(originSpaceId);
        try { return await lease.app.listDocumentVisitors(documentId, { self, accountIds: true }); }
        finally { lease.release(); }
      },
      readDocumentPresence: async (originSpaceId, documentId) => {
        const lease = await spaceBroker.acquireRuntime(originSpaceId);
        try { return await lease.app.listDocumentPresence(documentId); }
        finally { lease.release(); }
      }
    })] : []),
    ...(sharedSpaces ? [createSpaceHttpHandler({
      spaces: sharedSpaces, execution: spaceExecution, accessControl, broker: spaceBroker,
      transferDocument: createDocumentTransfer({ spaces: sharedSpaces, acquireRuntime: id => spaceBroker.acquireRuntime(id) }),
      resolveSource: (principal, input) => spaceBroker.source(principal, input),
      readDocumentAsset: async (userId, spaceId, documentId, assetId) => {
        const lease = await spaceBroker.acquireRuntime(spaceId);
        try { return await lease.app.readDocumentAsset(userId, documentId, assetId); }
        finally { lease.release(); }
      },
      readPublicationAssets: async (principal, documentId, assetIds) => {
        if (!Array.isArray(assetIds) || assetIds.length > 20) throw Object.assign(new Error("Invalid publication assets"), { statusCode: 400 });
        const lease = await spaceBroker.acquireRuntime(principal.space.id);
        try { return await lease.app.readPublicationAssets(principal.user.id, documentId, assetIds); }
        finally { lease.release(); }
      },
      abortRun: async (spaceId, runId) => {
        const lease = await spaceBroker.acquireRuntime(spaceId);
        try { await lease.app.abortSharedRun(runId); } finally { lease.release(); }
      }
    })] : []),
    deviceComponentRelease.handleHttp,
    ...(canonicalWorkbenchHostHandler ? [canonicalWorkbenchHostHandler] : []),
    ...(workbenchStaticHandler ? [workbenchStaticHandler] : [])
  ],
  serviceHttpHandlers,
  upgradeHandlers: [
    collaboration.handleUpgrade,
    ...(deviceServiceWebSocketHandler ? [deviceServiceWebSocketHandler] : [])
  ],
  sessionEventStore: workbenchState,
  sessionDocumentService: collaboration,
  sharedRunQueue: runtimeSpace?.kind === "team" ? true
    : sharing ? sessionId => sharing.sharedMemory(runtimeSpaceId, sessionId) : false,
  runtimeHealth,
  maxRequestBytes: runtimeMaxRequestBytes,
  validateRunRequest: async (request) => {
    await assetService.validateRunRequest(request);
    if (!assetService.hasRunReferences(request)) return;
    const selectedProfile = (await listAccountModelProfiles(request.principal)).find((item) => (
      item.id === request.model?.profileId
      || item.model === request.model?.modelId
    )) || profile;
    if (selectedProfile?.capabilities?.supportsImage !== true && selectedProfile?.supportsImages !== true) {
      throw Object.assign(
        new Error("The selected model does not support image input"),
        {
          code: "MEDIA_CAPABILITY_UNSUPPORTED",
          statusCode: 422
        }
      );
    }
  },
  resolveExecutionResource: async (request) => {
    if (request.principal?.contentScope && request.principal.spaceId !== runtimeSpaceId) {
      const lease = await spaceBroker.acquireRuntime(request.principal.spaceId);
      try { return await lease.app.resolveContentExecutionResource(request); }
      finally { lease.release(); }
    }
    return executionResources.admit(request);
  },
  waitingTerminalOutbox: async (run) => {
    if (run.target?.provider === "adc") {
      if (run.principal?.contentScope && run.principal.spaceId !== runtimeSpaceId) {
        const lease = await spaceBroker.acquireRuntime(run.principal.spaceId);
        try { await lease.app.cancelContentAdcRun(run); } finally { lease.release(); }
      } else await adcTools.cancel({ ...run, runId: run.id });
    }
    return [];
  },
  runPostProcessors: request => runtimeSpace?.kind === "team" || request?.principal?.contentScope ? [] : runtimePlugins.getRunPostProcessors(),
  runControllers: listRunControllers,
  pluginCommands: async (id, args, context) => {
    if (runtimePlugins.commandHandlers.has(id)) return runtimePlugins.invokeCommand(id, args, context);
    if (!extensionExecution) throw Object.assign(new Error("Plugin commands unavailable"), { statusCode: 404 });
    return context.invokeToolRun(await extensionExecution.commandOperation(id, args, context.principal));
  },
  pluginCommandRequiresSession: (id) => runtimePlugins.commandHandlers.has(id)
    && runtimePlugins.commandRequiresSession(id),
  onPostProcessorError: (error, meta = {}) => {
    process.stderr.write(
      `[runtime-postprocessor:${meta.pluginId || meta.processorId || "unknown"}] `
      + `${error?.message || String(error)}\n`
    );
  },
  serviceInfo: {
    engineId: engine.id,
    modelProfile: profile
      ? {
          id: profile.id,
          label: profile.label,
          providerId: profile.providerId,
          providerType: profile.providerType,
          model: profile.model,
          capabilities: profile.capabilities
        }
      : null,
    credentialProvider: "environment",
    toolHosts: [toolMode === "sandbox" ? "managed-node" : toolMode === "node" ? "device-node" : "local-tools"],
    deviceNodeGateway: !!nodeHttpHandler,
    invocationLeaseMs: nodeBroker ? invocationLeaseMs : null,
    invocationDeliveryGraceMs: nodeBroker ? invocationDeliveryGraceMs : null,
    durableNodeState: !!nodeStateStore,
    recoveredDeviceNodes: restoredNodeState?.nodes.length || 0,
    recoveredProjectBindings: restoredNodeState?.projectBindings.length || 0,
    durableInvocationReceipts:
      restoredNodeState?.durableReceiptCount || 0,
    pluginData: {
      host: pluginDataHost.mode,
      scope: pluginDataLocations.scopeMode,
      localFilesystem: pluginDataHost.localFiles,
      nodeBound: Boolean(pluginDataHost.locationNodeId),
      managedAccountVolume: pluginDataHost.managed === true,
      legacyReadFallback: Boolean(pluginDataLegacyReadAccountId),
      legacyAmbiguousRouting: pluginDataHost.ambiguousLegacyRouting
    },
    requestLimits: {
      runtime: {
        bytes: runtimeMaxRequestBytes,
        label: formatByteSize(runtimeMaxRequestBytes)
      },
      imageAsset: {
        bytes: assetMaxImageBytes,
        label: formatByteSize(assetMaxImageBytes)
      },
      deviceService: {
        bytes: deviceServiceMaxRequestBytes,
        label: formatByteSize(deviceServiceMaxRequestBytes)
      },
      scheduler: {
        bytes: schedulerMaxRequestBytes,
        label: formatByteSize(schedulerMaxRequestBytes)
      },
      nodeHttp: {
        bytes: nodeHttpMaxRequestBytes,
        label: formatByteSize(nodeHttpMaxRequestBytes)
      }
    },
    runtimePlugins: pluginSnapshot.plugins,
    runtimePluginFailures: pluginSnapshot.failures.length,
    observability: observabilityService.configuration(),
    externalizedRuntimePlugins: externalizedRuntimePluginIds,
    externalizedBuiltinSync: process.env.ZION_RUNTIME_EXTERNALIZED_BUILTIN_SYNC !== "0",
    schedulerWorker: !!schedulerWorker,
    schedulerAvailableTools: schedulerWorker?.availableTools || [],
    projectAutomationWorker: projectAutomationRuntimeEnabled,
    recoveredToolReceipts: await runs.countToolReceipts(),
    interactionProfiles: interactionProfileStore.list().map((item) => item.id),
    defaultInteractionProfileId: defaultInteractionProfile.id,
    workbenchStateOwner: "runtime",
    collaboration: "yjs-hocuspocus",
    accessControl: accountStore ? "accounts-v1" : accessControl ? "single-space-pairing-v1" : "loopback",
    ...(accountStore ? {
      space: runtimeSpace,
      accountStore: accountStore.backend
    } : {}),
    workbenchHosted: !!workbenchStaticHandler,
    schedulerOwner: "runtime",
    legacyStateMigration: legacyMigration,
    recoveredInterruptedRuns: interrupted.length,
    recoveredSessionMessages: projectedMessages.length,
    approvalProvider: false,
    artifactStore: "postgresql-bounded-metadata",
    assetStore: "filesystem-cas"
  }
});
// Account Runtime instances serve through the gateway without opening their
// own HTTP listener, but must still recover and process durable completion work.
startupCleanup.push(() => runtime.close());
runtime.startBackgroundWork();
sandboxTools?.start();
extensionOutbox?.start();
schedulerWorker?.start();
const storageMaintenance = storageMaintenanceEnabled
  ? startStorageMaintenance({
      stores: [runs, workbenchState, receiptMaintenance, scheduler],
      batchRows: storageMaintenanceBatchRows,
      intervalMs: storageMaintenanceIntervalMs,
      logger(level, message) {
        process.stderr.write(`[runtime-storage:${level}] ${message}\n`);
      }
    })
  : null;

process.stdout.write(
  `Zion Runtime ready for ${runtimeSpaceId} using PostgreSQL `
  + `(engine=${engine.id}, plugins=${pluginSnapshot.plugins.length}, `
  + `scheduler=${schedulerWorker ? "on" : "off"}, `
  + `projectAutomation=${projectAutomationService?.running ? "on" : "off"}, `
  + `recovered=${interrupted.length})\n`
);

let shuttingDown = false;
async function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  const failures = [];
  for (const cleanup of [
    () => clearInterval(assetCollector),
    () => runtime.close(), () => extensionOutbox?.close(), () => extensionExecution?.bridge.close(),
    () => sandboxTerminalService?.close(),
    () => sandboxTools?.close(), () => sandboxStore?.close(), () => storageMaintenance?.stop(),
    () => projectAutomationService?.stop(), () => schedulerWorker?.stop(),
    () => collaboration.close(), () => nodeBroker?.close(),
    () => nodeStateStore?.close(), () => runtimePlugins.stop(),
    () => observabilityProjection.stop(), () => scheduler.close(),
    () => runModelRequestSubscription.dispose(), () => workbenchState.close(),
    () => adcConsumption.dispose(), () => adcConnection.dispose(),
    () => runs.close(), () => accessStore?.close(), () => oidcProvider?.close()
  ]) {
    try { await cleanup(); } catch (error) { failures.push(error); }
  }
  if (failures.length) throw new AggregateError(failures, "Runtime cleanup failed");
}
return {
  runtime, accessControl, credentials, listModelProfiles, documentStore: workbenchState, sharing, runStore: runs,
  async readContentRun(context) {
    if (context.principal?.contentScope?.originSpaceId !== runtimeSpaceId) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    await accessControl.authorizeRunExecution(context);
    const run = await runs.get(context.runId);
    if (!run || run.principal?.userId !== context.principal.userId
      || run.principal?.grantId !== context.principal.grantId) {
      throw Object.assign(new Error("content_run_denied"), { statusCode: 403 });
    }
    return run;
  },
  async resolveContentProfile(id, principal, client) {
    if ((principal?.spaceId || principal?.space?.id) !== runtimeSpaceId || !principal.contentScope) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    await sharing.documentAccess(principal.userId || principal.user?.id, contentSpaceId(principal),
      principal.contentScope.documentId, "edit", client);
    return id === SANDBOX_TERMINAL_PROFILE_ID
      ? { id, policy: SANDBOX_TERMINAL_POLICY }
      : SANDBOX_FILE_POLICIES[id] ? { id, policy: SANDBOX_FILE_POLICIES[id] } : interactionProfileStore.get(id);
  },
  async listContentTools(request) {
    if (request.principal?.spaceId !== runtimeSpaceId || !request.principal.contentScope) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    const policy = await accessControl.authorizeRunExecution(request);
    return runtimeTools.listTools({ ...request, policy });
  },
  async invokeContentTool(invocation, signal) {
    if (invocation.principal?.spaceId !== runtimeSpaceId || !invocation.principal.contentScope) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    await accessControl.authorizeInvocation(invocation);
    const lease = await spaceBroker.acquireRuntime(invocation.principal.contentScope.originSpaceId);
    try {
      await lease.app.readContentRun(invocation);
      let broker = contentToolBrokers.get(lease.app.runStore);
      if (!broker) {
        broker = new RuntimeToolBroker({ ...runtimeToolOptions, receipts: lease.app.runStore });
        contentToolBrokers.set(lease.app.runStore, broker);
      }
      return await broker.invoke(invocation, signal);
    } finally { lease.release(); }
  },
  async prepareContentBindings(request, context) {
    if (request.principal?.spaceId !== runtimeSpaceId || !request.principal.contentScope) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    await accessControl.authorizeRunExecution(request);
    const bindings = extensionBindings ? await extensionBindings.prepare(request, context) : {};
    return { ...bindings, contexts: [...runtimePlugins.getContextProviders(), ...(bindings.contexts || [])],
      controllers: [...listRunControllers(request), ...(bindings.controllers || []),
        ...(request.target?.provider === "adc" ? [adcExecutionController] : [])] };
  },
  async resolveContentExecutionResource(request) {
    if (request.principal?.spaceId !== runtimeSpaceId || !request.principal.contentScope)
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    await accessControl.authorizeRunExecution(request);
    return executionResources.admit(request);
  },
  async cancelContentAdcRun(run) {
    if (run.principal?.spaceId !== runtimeSpaceId || !run.principal.contentScope)
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    await accessControl.authorizeRunExecution(run);
    await adcTools.cancel({ ...run, runId: run.id });
  },
  listDocumentPresence: documentId => collaboration.listDocumentPresence(documentId),
  listDocumentVisitors: (documentId, options) => collaboration.listDocumentVisitors(documentId, options),
  registerDocumentVisit: (documentId, input) => collaboration.registerDocumentVisit(documentId, input),
  renewDocumentVisit: (documentId, id, input) => collaboration.renewDocumentVisit(documentId, id, input),
  removeDocumentVisit: (documentId, id, input) => collaboration.removeDocumentVisit(documentId, id, input),
  async listContentModels(principal) {
    if ((principal?.spaceId || principal?.space?.id) !== runtimeSpaceId || !principal.contentScope) {
      throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    }
    await sharing.documentAccess(principal.userId || principal.user?.id, contentSpaceId(principal), principal.contentScope.documentId, "edit");
    return listAccountModelProfiles(principal);
  },
  async resolveContentModel(requested, principal, id) {
    const requesterSpace = principal?.spaceId || principal?.space?.id;
    if (!principal?.contentScope || requesterSpace !== runtimeSpaceId) throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    await sharing.documentAccess(principal.userId || principal.user?.id, contentSpaceId(principal), principal.contentScope.documentId, "edit");
    return requested ? resolveAccountModel(requested, principal) : modelSelection.defaultModel(principal, id);
  },
  async resolveContentRequest(body, principal) {
    if ((principal?.spaceId || principal?.space?.id) !== runtimeSpaceId || !principal.contentScope) throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    return modelSelection.resolveRequest(body, principal);
  },
  async prepareContentModel(request, context) {
    await accessControl.authorizeRunExecution(request);
    if (request.principal?.spaceId !== runtimeSpaceId || !request.principal.contentScope) throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    return accountModelEngine?.prepare(request, context) || {};
  },
  async *streamContentModel(request) {
    if (request.principal?.spaceId !== runtimeSpaceId || !request.principal.contentScope) throw Object.assign(new Error("content_resource_denied"), { statusCode: 403 });
    await accessControl.authorizeRunExecution(request);
    const scoped = { ...request };
    scoped[SHARED_MODEL_EXECUTION] = scoped;
    yield* (borrowedModelShare(request.model) ? modelSharing : accountModelEngine || configuredEngine).streamTurn(scoped);
  },
  async stageReviewedAssets(userId, assets) {
    const staged = [];
    try {
      for (const asset of assets) staged.push({ sourceId: asset.id, ...await assetService.createImage({
        stream: [asset.content], ownerId: userId, declaredMediaType: asset.mediaType, originalName: asset.originalName,
        declaredBytes: asset.content.length
      }) });
      return staged;
    } catch (error) {
      await postgresPool.query("DELETE FROM runtime_assets WHERE space_id=$1 AND owner_id=$2 AND id=ANY($3::text[])",
        [runtimeSpaceId, userId, staged.map(a => a.id)]);
      throw error;
    }
  },
  discardReviewedAssets: (userId, ids) => postgresPool.query(
    "DELETE FROM runtime_assets WHERE space_id=$1 AND owner_id=$2 AND id=ANY($3::text[])", [runtimeSpaceId, userId, ids]),
  ...(accountStore ? createProviderCapabilities({
    accounts: accountStore, runtimeSpaceId, listModels: async (principal) => [
      ...listModelProfilesWithCredentialStatus(), ...(accountModelCatalog ? await accountModelCatalog.list(principal) : [])
    ],
    resolveModel: (requested, principal) => isExtensionModel(requested)
      ? accountModelCatalog.resolve(requested, principal) : resolveModel(requested),
    configuredEngine, extensionModels: accountModelEngine, modelCatalog: accountModelCatalog,
    marketplace, extensionExecution, nodeBroker, accessStore, profileId: DEFAULT_INTERACTION_PROFILE_ID
  }) : {}),
  abortSharedRun: (runId) => runtime.abortRun(runId, "space-cancelled"),
  async readDocumentAsset(userId, documentId, assetId) {
    await sharedSpaces.requireDocument(userId, runtimeSpaceId, documentId);
    const document = await sharedSpaces.content(runtimeSpaceId, documentId);
    const refs = new Set([...document.text.matchAll(/zion-asset:\/\/([A-Za-z0-9_-]+)/g)].map(m => m[1]));
    if (!refs.has(assetId)) throw Object.assign(new Error("asset_not_found"), { statusCode: 404 });
    await sharedSpaces.requireAsset(userId, runtimeSpaceId, assetId);
    const opened = await assetService.openRead(assetId), chunks = [];
    let size = 0;
    for await (const chunk of opened.stream) {
      const bytes = Buffer.from(chunk); size += bytes.length;
      if (size > 16 * 1024 * 1024) throw Object.assign(new Error("asset_too_large"), { statusCode: 413 });
      chunks.push(bytes);
    }
    await sharedSpaces.requireDocument(userId, runtimeSpaceId, documentId);
    const current = await sharedSpaces.content(runtimeSpaceId, documentId);
    if (![...current.text.matchAll(/zion-asset:\/\/([A-Za-z0-9_-]+)/g)].some(m => m[1] === assetId)) {
      throw Object.assign(new Error("asset_not_found"), { statusCode: 404 });
    }
    await sharedSpaces.requireAsset(userId, runtimeSpaceId, assetId);
    return { mediaType: opened.asset.mediaType, content: Buffer.concat(chunks) };
  },
  async readPublicationAssets(userId, documentId, assetIds) {
    await sharedSpaces.requireDocument(userId, runtimeSpaceId, documentId, "manage");
    const assets = [];
    let size = 0;
    for (const id of assetIds) {
      await sharedSpaces.requireAsset(userId, runtimeSpaceId, id);
      const opened = await assetService.openRead(id);
      const content = [];
      for await (const chunk of opened.stream) {
        const bytes = Buffer.from(chunk);
        size += bytes.length;
        if (size > 32 * 1024 * 1024) throw Object.assign(new Error("公开图片超过 32MB"), { statusCode: 413 });
        content.push(bytes);
      }
      assets.push({ ...opened.asset, content: Buffer.concat(content) });
    }
    return assets;
  },
  mutateSharedFolder: (userId, shareId, input) => new SharedFolderOperations({
    sharing, store: workbenchState, spaces: sharedSpaces
  }).mutate(userId, shareId, input),
  defaultModelProfileId: defaultInteractionProfile.modelProfileId
    || models.resolveModelRef(defaultInteractionProfile.model).id,
  close: shutdown,
  isIdle: () => runtime.isIdle() && collaboration.stats().connections === 0
    && !sandboxTools?.pending.size && !sandboxTerminalService?.channels.size
    && !extensionOutbox?.active.size
    && !(nodeBroker?.snapshot().nodes || []).some((node) => node.status === "online")
};
} catch (error) {
  for (const cleanup of startupCleanup.reverse()) {
    try { await cleanup(); } catch {}
  }
  throw error;
}
}

const platformRuntime = await createSpaceRuntime({
  runtimeSpaceId, dataDirectory, modelProfilePath, credentialStorePath, interactionProfilePath
});
const gateway = accountsEnabled ? new AccountRuntimeGateway({
  platform: platformRuntime, platformSpaceId: runtimeSpaceId, pool: postgresPool,
  provisioner: workspaceProvisioner, host, port,
  maxRuntimes: positiveInteger(process.env.ZION_ACCOUNT_RUNTIME_MAX_ACTIVE || "32", "Active account Runtime limit"),
  createRuntime: async (spaceId) => {
    const key = createHash("sha256").update(spaceId).digest("hex");
    const directory = join(dataDirectory, "accounts", key);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    return createSpaceRuntime({
      runtimeSpaceId: spaceId, dataDirectory: directory,
      modelProfilePath: join(directory, "model-profiles.json"),
      credentialStorePath: join(directory, "credentials.json"),
      interactionProfilePath: join(directory, "interaction-profiles.json"),
      platformContext: platformRuntime
    });
  }
}) : null;
const address = await (gateway || platformRuntime.runtime).start();
webhookWorker.start();
process.stdout.write(`Zion Runtime listening at ${address.url} (automaticWorkspaces=${automaticWorkspaces})\n`);
let closingPlatform = false;
async function shutdown() {
  if (closingPlatform) return;
  closingPlatform = true;
  try {
    if (gateway) await gateway.close();
    else await platformRuntime.close();
  } finally {
    await webhookWorker.stop();
    await accountStore?.close();
    await postgresPool.end();
  }
}

process.on("SIGINT", () => {
  void shutdown().finally(shutdownTelemetry).finally(() => process.exit(0));
});
process.on("SIGTERM", () => {
  void shutdown().finally(shutdownTelemetry).finally(() => process.exit(0));
});
