import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const repository = resolve(import.meta.dirname, "..");
const adcRoot = resolve(repository, "../adc-zioon-migration-20261126");
const directory = resolve(process.env.ZIOON_ADC_PREVIEW_DIR || join(tmpdir(), "zioon-adc-local-20261126"));
const packaged = resolve(process.env.ADC_NODE_PACKAGE || join(adcRoot, ".migration-build/provider-verified-node"));
const workbench = resolve(process.env.ZIOON_WORKBENCH_DIST || join(repository, ".migration-build/workbench-candidate"));
const hash = value => createHash("sha256").update(value).digest("hex");
const results = [];
const get = async url => {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, url);
  return response;
};

for (const url of ["http://127.0.0.1:18866/health", "http://127.0.0.1:18987/health",
  "http://127.0.0.1:18080/.well-known/openid-configuration", "http://127.0.0.1:18987/app"]) {
  await get(url);
  results.push({ url, status: 200 });
}
const expectedHtml = await readFile(join(workbench, "index.html"), "utf8");
const main = expectedHtml.match(/src="([^"]*assets\/src\/main-[^"]+\.js)"/)?.[1];
assert.ok(main, "Candidate HTML must reference its main module");
const servedHtml = await (await get("http://127.0.0.1:18866/")).text();
assert.ok(servedHtml.includes(main), "Preview serves a different Workbench build");
const assetPath = main.replace(/^\/+/, "");
const servedModule = Buffer.from(await (await get(new URL(main, "http://127.0.0.1:18866/"))).arrayBuffer());
assert.equal(hash(servedModule), hash(await readFile(join(workbench, assetPath))));
results.push({ candidateAssetsMatch: true, main });
const assets = await readdir(join(workbench, "assets/vendor"));
assert.ok(!assets.some(name => /^(?:@vitest|vitest)-/.test(name)), "Test framework leaked into production assets");
assert.ok(!servedHtml.includes("vendor/vitest-") && !servedHtml.includes("vendor/@vitest-"));
const worker = await (await get("http://127.0.0.1:18866/sw.js")).text();
assert.ok(!worker.includes("vendor/vitest-") && !worker.includes("vendor/@vitest-"), "Service worker caches the test framework");
results.push({ testFrameworkExcluded: true, serviceWorkerExcludesTests: true });

const release = JSON.parse(await readFile(join(repository, "apps/runtime/generated/device-component/release.json"), "utf8"));
const download = await get(`http://127.0.0.1:18866/downloads/zioon-device/${release.fileName}`);
assert.equal(hash(Buffer.from(await download.arrayBuffer())), release.sha256);
assert.ok(download.headers.get("cache-control").includes("immutable"));
results.push({ packageDownloadVerified: true, providerId: release.providerId, version: release.version, sha256: release.sha256 });

const cli = promisify(execFile);
const run = args => cli(join(packaged, "runtime/bin/node"), [join(packaged, "lib/adc-node.mjs"), ...args], {
  env: { ...process.env, ADC_NODE_CONFIG: join(directory, "node/node.json") }, timeout: 15000
});
const status = JSON.parse((await run(["status"])).stdout);
assert.equal(status.paired, true);
assert.equal(status.controlPlaneUrl, "http://127.0.0.1:18987");
const { providers } = JSON.parse((await run(["mcp", "list"])).stdout);
assert.ok(Array.isArray(providers));
assert.ok(providers.some(provider => provider.providerId === release.providerId && provider.package?.sha256 === release.sha256));
results.push({ publicNodePaired: true, installedPackageMatches: true });
console.log(JSON.stringify({ verified: true, results }, null, 2));
