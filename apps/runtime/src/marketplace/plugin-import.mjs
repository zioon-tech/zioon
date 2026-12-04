import { createHash } from "node:crypto";
import { normalizePluginManifest } from "../../../../packages/plugin-sdk/src/manifest.mjs";
import { normalizeExtensionPackage } from "../../../../packages/runtime-client/src/extension-package.mjs";

/** Legacy archives are imported explicitly; no device service is consulted. */
export function importedPluginArtifact(build) {
  if (!build || build.schemaVersion !== 1 || !build.manifest || !build.files
    || Object.keys(build).some(key => !["schemaVersion", "manifest", "files"].includes(key))) {
    throw Object.assign(new Error("Expected a plugin manifest and packaged files"), { statusCode: 422 });
  }
  const plugin = normalizePluginManifest(build.manifest);
  const slug = `plugin-${createHash("sha256").update(plugin.id).digest("hex").slice(0, 24)}`;
  return normalizeExtensionPackage({ schemaVersion: 1, kind: "plugin", plugin: build.manifest, files: build.files,
    manifest: { slug, name: plugin.name, version: plugin.version, category: "开发",
      summary: String(build.manifest.description || plugin.name).slice(0, 300),
      description: String(build.manifest.description || plugin.name).slice(0, 20000),
      license: String(build.manifest.license || "UNLICENSED").slice(0, 80), changelog: "导入现有插件包" } });
}
