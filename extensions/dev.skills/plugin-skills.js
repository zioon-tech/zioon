export function normalizePluginSkillPath(value) {
  const raw = String(value || "").trim().replace(/\\/g, "/").replace(/^\.\//, "").replace(/\/+$/, "");
  if (!raw || raw.startsWith("/")) return "";
  const parts = raw.split("/").filter(Boolean);
  if (!parts.length || parts.some((part) => part === "." || part === "..")) return "";
  return parts.join("/");
}

function safePathSegment(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[-.]+|[-.]+$/g, "");
}

function joinResourcePath(base, relative) {
  return `${String(base || "").replace(/\/+$/, "")}/${String(relative || "").replace(/^\/+/, "")}`;
}

function modernManifest(plugin) {
  const manifest = plugin?.manifest;
  return manifest?.zion && typeof manifest.zion === "object" ? manifest.zion : null;
}

// Catalog metadata only. Plugin Skills are distributed through the account
// catalog; this module does not copy or delete files on a device.
export function collectPluginSkillContributions(plugins) {
  const result = [];
  const seen = new Set();
  for (const plugin of Array.isArray(plugins) ? plugins : []) {
    const zion = modernManifest(plugin);
    const pluginId = String(plugin?.id || zion?.id || "").trim();
    const pluginPath = String(plugin?.path || "").trim().replace(/\/+$/, "");
    const contributions = zion?.contributes?.skills;
    if (!pluginId || !Array.isArray(contributions)) continue;
    for (const declaredPath of contributions) {
      const relativePath = normalizePluginSkillPath(declaredPath);
      if (!relativePath) continue;
      const skillName = safePathSegment(relativePath.split("/").pop());
      if (!skillName) continue;
      const id = `${pluginId}/${skillName}`;
      if (seen.has(id)) continue;
      seen.add(id);
      result.push({
        id,
        pluginId,
        pluginPath,
        sourceDir: typeof plugin?.sourceDir === "string" ? plugin.sourceDir : "",
        skillName,
        relativePath,
        embeddedContent: typeof plugin?.skillContents?.[relativePath] === "string"
          ? plugin.skillContents[relativePath]
          : "",
        embeddedFiles: plugin?.skillFiles?.[relativePath] && typeof plugin.skillFiles[relativePath] === "object"
          ? plugin.skillFiles[relativePath]
          : null,
        sourceFile: joinResourcePath(pluginPath, `${relativePath}/SKILL.md`)
      });
    }
  }
  return result;
}
