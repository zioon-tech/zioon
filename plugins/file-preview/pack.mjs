import {readFile,writeFile} from "node:fs/promises";
import {normalizeExtensionPackage} from "../../packages/runtime-client/src/extension-package.mjs";
const load = name => readFile(new URL(name,import.meta.url),"utf8");
const out = process.argv[2];
if (!out) throw new Error("Usage: node pack.mjs /path/to/file-preview.zion.json");
const {kind,...manifest} = JSON.parse(await load("zion-extension.json"));
const artifact = normalizeExtensionPackage({schemaVersion:1,kind,manifest,
  plugin:JSON.parse(await load("manifest.json")),files:{"workbench.mjs":await load("workbench.mjs")}});
await writeFile(out,JSON.stringify(artifact)+"\n");
console.log(artifact.digest);
