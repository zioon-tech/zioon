import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import JSZip from "jszip";
import { normalizeExtensionPackage } from "../packages/runtime-client/src/extension-package.mjs";

const root = resolve(import.meta.dirname, "..");
const receipt = JSON.parse(await readFile(join(root, ".migration-build/adc-provider-package.json"), "utf8"));
const bytes = await readFile(receipt.archivePath);
assert.equal(createHash("sha256").update(bytes).digest("hex"), receipt.sha256);
const directory = await realpath(await mkdtemp(join(tmpdir(), "zioon-provider-release-")));
let provider;
try {
  const archive = await JSZip.loadAsync(bytes);
  for (const [name, entry] of Object.entries(archive.files)) {
    const file = join(directory, "release", name);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, await entry.async("nodebuffer"));
  }
  const workspace = join(directory, "workspace");
  await mkdir(workspace);
  const { ZioonAdcProvider } = await import(pathToFileURL(join(directory, "release/src/provider.mjs")));
  provider = new ZioonAdcProvider({ supportDirectory: join(directory, "release/support") });
  const context = { version: 1, accountId: "acct_fixture", actor: { id: "actor_fixture" },
    root: { rootId: "root_fixture", path: workspace, writable: true } };
  const call = async (name, request) => provider.execute(name, {
    rootId: context.root.rootId, path: ".", request, _adcContext: context
  });
  const { generation } = await call("resource_epoch", {});
  const artifact = normalizeExtensionPackage({ schemaVersion: 1, kind: "mcp",
    manifest: { slug: "packaged-mcp", name: "Packaged MCP", summary: "Fixture", version: "1.0.0", category: "开发", license: "MIT" },
    mcp: { transport: "stdio", command: "node", args: ["server.mjs"], envKeys: [] },
    files: { "server.mjs": `import {createInterface} from "node:readline";
      for await(const line of createInterface({input:process.stdin})){
        const r=JSON.parse(line); if(r.id===undefined)continue;
        const result=r.method==="initialize"?{protocolVersion:r.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"packaged",version:"1"}}:
          r.method==="tools/list"?{tools:[{name:"hello",inputSchema:{type:"object"}}]}:
          {content:[{type:"text",text:"standalone-worker-ok"}]};
        process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:r.id,result})+"\\n");
      }` }
  });
  const binding = { accountId: "user:fixture", listingId: "packaged-mcp", epoch: "version:1",
    digest: artifact.digest, resourceEpoch: generation,
    config: { nodeId: "node:fixture", workspaceRoot: workspace } };
  const request = { protocolVersion: 1, binding };
  const description = await call("extension_ensure", { ...request, artifact });
  await call("extension_invoke", { ...request, hostEpoch: description.hostEpoch,
    handle: description.handlers[0].handle, invocationId: "inv:packaged", input: {},
    context: { invocationId: "inv:packaged" } });
  const output = await call("extension_poll", { ...request, hostEpoch: description.hostEpoch, invocationId: "inv:packaged" });
  assert.equal(output.result.content[0].text, "standalone-worker-ok");
  console.log(JSON.stringify({ passed: true, version: receipt.version,
    checks: ["zip-integrity", "isolated-package-import", "current-adc-root", "packaged-worker", "bundled-mcp-sdk", "nested-stdio-call"] }));
} finally {
  await provider?.close();
  await rm(directory, { recursive: true, force: true });
}
