import { createExtensionsClient } from "../../packages/runtime-client/src/extensions.mjs";
import type { PluginManager } from "./manager";

export const EXTERNALIZED_BUILTIN_PLUGIN_IDS = new Set<string>(["dev.identity"]);
// Account/external packages may still use this ID; only the old builtin is retired.
export const RETIRED_BUILTIN_PLUGIN_IDS = new Set<string>(["dev.byteintl-model", "dev.service-baseurl"]);

export function canAdoptApplicationPlugin(plugin: any, entry: any) {
  return plugin.origin === "external" && plugin.id === "dev.identity"
    && entry.id === "zion.identity" && entry.publisher?.origin === "official"
    && entry.installedRelease?.artifact?.plugin?.id === plugin.id;
}

// Optional application UI releases use the same account catalog as other
// plugins. Existing account choices (including uninstall) remain authoritative.
export async function syncExternalizedBuiltinPlugins({ pluginManager, catalog, baseUrl, enabled = true }: {
  pluginManager: PluginManager;
  catalog: { install(id: string, options?: { applicationDefault: boolean; enabled: boolean }): Promise<unknown> };
  baseUrl: string;
  enabled?: boolean;
}) {
  if (!enabled) return;
  const client = createExtensionsClient({ baseUrl, credentials: "include" });
  const snapshot = await client.snapshot();
  const entry = snapshot.entries.find((item: any) => item.id === "zion.identity"
    && item.publisher?.origin === "official" && item.artifact?.plugin?.id === "dev.identity");
  if (!entry || entry.installation) return;
  const previouslyManaged = snapshot.applicationDefaults?.[entry.id]
    || snapshot.events.some((event: any) => event.listingId === entry.id);
  if (previouslyManaged) return;
  const local = pluginManager.get("dev.identity");
  // A development session is never silently replaced or deleted.
  if (local && !["external", "account"].includes(pluginManager.getPluginOrigin(local))) return;
  return catalog.install(entry.id, { applicationDefault: true,
    enabled: pluginManager.getEnabledPreference("dev.identity") !== false });
}
