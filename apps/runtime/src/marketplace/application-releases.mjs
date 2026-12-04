import { readFile } from "node:fs/promises";
import { normalizeExtensionPackage } from "../../../../packages/runtime-client/src/extension-package.mjs";

export async function readApplicationReleases() {
  let source;
  try { source = await readFile(new URL("../../generated/application-releases.json", import.meta.url), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
  return JSON.parse(source).map(release => ({ ...release, artifact: normalizeExtensionPackage(release.artifact) }));
}
