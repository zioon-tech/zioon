import { build } from "esbuild";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { importedPluginArtifact } from "../apps/runtime/src/marketplace/plugin-import.mjs";

// Application-owned UI release. Identity's server behavior stays in Runtime.
// ADC neither knows this package nor participates in downloading its UI.
const root = fileURLToPath(new URL("../", import.meta.url));
const source = join(root, "extensions/dev.identity");
const original = JSON.parse(await readFile(join(source, "manifest.json"), "utf8"));
const manifest = { ...original, zion: { ...original.zion, main: "./main.js",
  entries: { workbench: "./main.js" }, runtime: { apiVersion: 1 } } };
const result = await build({ entryPoints: [join(source, "main.js")], bundle: true, format: "esm",
  platform: "browser", target: "es2022", minify: true, write: false });
const files = { "main.js": result.outputFiles[0].text, "styles.css": await readFile(join(source, "styles.css"), "utf8") };
async function collect(directory, prefix) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) await collect(join(directory, entry.name), `${prefix}${entry.name}/`);
    else if (entry.isFile() && /\.(mjs|js|json|md|txt|css|html)$/.test(entry.name))
      files[`${prefix}${entry.name}`] = await readFile(join(directory, entry.name), "utf8");
  }
}
await collect(join(source, "skills"), "skills/");
const artifact = importedPluginArtifact({ schemaVersion: 1, manifest, files });
const release = { id: "zion.identity", name: "身份与自传", summary: original.description,
  description: original.description, kind: "plugin", category: "开发", version: artifact.manifest.version,
  license: original.license, changelog: "随 Zioon 应用发布的身份界面",
  publisher: { id: "zion", name: "Zioon", origin: "official" }, visibility: "public", artifact,
  components: [{ id: "identity", kind: "plugin", name: "身份与自传", description: original.description }] };
const destination = join(root, "apps/runtime/generated");
await mkdir(destination, { recursive: true });
await writeFile(join(destination, "application-releases.json"), JSON.stringify([release]) + "\n");
console.log(JSON.stringify({ releases: [release.id], version: release.version, digest: artifact.digest,
  files: Object.keys(files).length }));
