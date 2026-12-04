import { build } from "esbuild";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = resolve(root, ".migration-build/adc-provider");
await mkdir(dirname(output), { recursive: true });
const staging = await mkdtemp(`${output}-build-`);
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const version = "0.1.0-preview.10";
try {
  await mkdir(resolve(staging, "support"), { recursive: true });
  const banner = "import {createRequire as __adcProviderRequire} from 'node:module';const require=__adcProviderRequire(import.meta.url);";
  await build({
    entryPoints: [resolve(root, "apps/adc-provider/src/provider.mjs")],
    outfile: resolve(staging, "src/provider.mjs"), bundle: true, platform: "node",
    format: "esm", target: "node22", banner: { js: banner },
    nodePaths: [resolve(root, "packages/device-runtime/node_modules")]
  });
  for (const name of ["extension-worker.mjs", "extension-security.mjs"]) {
    const source = await readFile(resolve(root, "packages/device-runtime/src", name), "utf8");
    await writeFile(resolve(staging, "support", name), source.replaceAll("../../plugin-sdk/src/", "./"));
  }
  for (const name of ["manifest.mjs", "host-contract.mjs", "tool-execution.mjs", "model-catalog.mjs"])
    await writeFile(resolve(staging, "support", name), await readFile(resolve(root, "packages/plugin-sdk/src", name)));
  // The worker loads the SDK dynamically. Install its exact lockfile into a
  // fresh support directory; never rely on source-tree or stale output modules.
  for (const name of ["package.json", "package-lock.json"])
    await writeFile(resolve(staging, "support", name), await readFile(resolve(root, "packages/device-runtime", name)));
  const install = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm",
    ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: resolve(staging, "support"), stdio: "inherit", timeout: 120000 });
  if (install.error || install.status !== 0) throw install.error || new Error(`Provider dependency install failed: ${install.status}`);
  await writeFile(resolve(staging, "package.json"), JSON.stringify({
    name: "@zioon/adc-device-provider", version, private: true,
    type: "module", engines: { node: ">=22.18.0" }
  }, null, 2));
  const files = {};
  const contents = {};
  async function collect(directory, prefix = "") {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      if (entry.name === ".bin") continue;
      const path = prefix + entry.name;
      if (entry.isDirectory()) await collect(resolve(directory, entry.name), path + "/");
      else if (entry.isFile()) {
        const bytes = await readFile(resolve(directory, entry.name));
        contents[path] = bytes;
        files[path] = { size: bytes.length, sha256: sha(bytes) };
      } else throw new Error(`Provider package contains a non-file: ${path}`);
    }
  }
  await collect(staging);
  const manifest = { formatVersion: 1, adcApi: 1, providerId: "zioon-preview",
    name: "Zioon device provider", version, runtime: "node", entry: "src/provider.mjs",
    args: ["--stdio"], executionContext: "adc-v1", files };
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + "\n");
  contents["provider.json"] = manifestBytes;
  await writeFile(resolve(staging, "provider.json"), manifestBytes);
  const zip = new JSZip();
  for (const [name, bytes] of Object.entries(contents))
    zip.file(name, bytes, { createFolders: false, date: new Date("2026-01-01T00:00:00Z") });
  const archive = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 6 } });
  const sha256 = sha(archive);
  const archivePath = resolve(root, `.migration-build/zioon-provider-${version}-${sha256.slice(0, 12)}.zip`);
  await writeFile(archivePath, archive);
  await writeFile(`${archivePath}.sha256`, `${sha256}\n`);
  await writeFile(resolve(root, ".migration-build/adc-provider-package.json"), JSON.stringify({
    providerId: manifest.providerId, version, sha256, archivePath, files: Object.keys(files).length, bytes: archive.length
  }, null, 2) + "\n");
  const distribution = resolve(root, "apps/runtime/generated/device-component");
  await mkdir(distribution, { recursive: true });
  await writeFile(resolve(distribution, basename(archivePath)), archive);
  await writeFile(resolve(distribution, "release.json"), JSON.stringify({
    providerId: manifest.providerId, version, sha256, fileName: basename(archivePath), bytes: archive.length
  }, null, 2) + "\n");
  // Keep the previous preview output intact for diagnostics. Managed installs use
  // their own immutable release directories and do not depend on this symlink.
  try { await rename(output, `${output}-previous-${Date.now()}`); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  await rename(staging, output);
  console.log(JSON.stringify({ archivePath, sha256, version, files: Object.keys(files).length, bytes: archive.length }));
} finally { await rm(staging, { recursive: true, force: true }); }
