import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { normalizeExtensionPackage } from "../packages/runtime-client/src/extension-package.mjs";
import { FERRY_MODELS } from "../extensions/dev.ferry-model/model-provider.js";

export async function packAccountFerryModel() {
  const files = {};
  for (const name of ["model-provider.js", "stream.js"]) {
    files[name] = await readFile(new URL(`../extensions/dev.ferry-model/${name}`, import.meta.url), "utf8");
  }
  return normalizeExtensionPackage({
    schemaVersion: 1, kind: "plugin", manifest: {
      slug: "ferry-model", name: "Ferry 模型", summary: "通过已授权设备的现有 Ferry 服务使用模型",
      version: "0.1.0", category: "开发", license: "UNLICENSED"
    },
    plugin: {
      manifestVersion: 2, id: "dev.ferry-model", name: "Ferry 模型", version: "0.1.0",
      entries: { runtime: "./model-provider.js" }, runtime: { apiVersion: 2 },
      capabilities: [{ id: "ferry", kind: "model", host: "runtime", models: FERRY_MODELS }]
    }, files
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const index = process.argv.indexOf("--out");
  if (index < 0 || !process.argv[index + 1]) throw new Error("Usage: node scripts/package-account-ferry-model.mjs --out <new-file.json>");
  const file = resolve(process.argv[index + 1]);
  const artifact = await packAccountFerryModel();
  await writeFile(file, JSON.stringify(artifact, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  process.stdout.write(JSON.stringify({ file, digest: artifact.digest, version: artifact.manifest.version }) + "\n");
}
