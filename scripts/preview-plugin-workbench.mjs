// Loopback-only acceptance environment, isolated synthetic account and schema.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { watch } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createAccountOidcFixture } from "../apps/runtime/tests/helpers/account-oidc-fixture.mjs";
import { startAccountRuntimeFixture, browserAccountLogin } from "../apps/runtime/tests/helpers/account-runtime-fixture.mjs";
import { collectDevelopmentBuild } from "../packages/runtime-client/src/development-build.mjs";
const source = fileURLToPath(new URL("../plugins/file-preview/", import.meta.url));
const directory = await mkdtemp(join(tmpdir(),"zioon-preview-test-"));
const idp = await createAccountOidcFixture();
const runtime = await startAccountRuntimeFixture({directory, idp, spaceId:"space:file-preview", legacyWorkspace:true, web:true});
const { cookie } = await browserAccountLogin(runtime.url,"/");
const registry = "/v1/workbench-state/plugin-development", plugin = "dev.file-preview";
async function api(path,method="GET",data) {
  const response = await fetch(runtime.url+path,{method,headers:{cookie,origin:runtime.url,"content-type":"application/json"},
    body:data===undefined?undefined:JSON.stringify(data)});
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response.json();
}
const snapshot = () => collectDevelopmentBuild(async name => {
  if (name === "__revision") throw Object.assign(new Error(),{statusCode:404});
  return readFile(join(source,name),"utf8");
});
async function publish() {
  const build = await snapshot();
  let state = await api(registry);
  let entry = state.entries.find(r=>r.pluginId===plugin);
  if (!entry) {
    state = await api(registry,"PUT",{record:{pluginId:plugin,version:build.manifest.version,name:"文件预览",
      nodeId:"managed:account",devId:"dev-managed",directory:source},expectedRevision:state.revision});
    entry = state.entries.find(r=>r.pluginId===plugin);
  }
  const result = await api(`${registry}/${plugin}/builds`,"PUT",{build,expectedRevision:state.revision,generation:(entry.build?.generation||0)+1});
  const path = `${registry}/${plugin}/builds/${result.build.digest}/workbench.mjs`;
  const delivered = await fetch(runtime.url+path,{headers:{cookie}});
  if (!delivered.ok || await delivered.text()!==build.files["workbench.mjs"]) throw new Error("Dev bundle readback mismatch");
  console.log(`Plugin generation ${result.build.generation}: ${result.build.digest}`);
}
await publish();
const login = runtime.url+"/v1/account/login?returnTo=%2F";
console.log("Local acceptance: "+login);
if (process.env.PREVIEW_RECEIPT) await writeFile(process.env.PREVIEW_RECEIPT,JSON.stringify({url:runtime.url,login},null,2));
let pending=Promise.resolve(),timer;
const watcher = watch(source,(_event,name)=>{
  if (!["workbench.mjs","manifest.json"].includes(String(name))) return;
  clearTimeout(timer); timer=setTimeout(()=>{pending=pending.then(publish).catch(e=>console.error(e.message));},300);
});
async function stop(){clearTimeout(timer);watcher.close();await pending;await runtime.close();await idp.close();}
process.once("SIGTERM",stop);process.once("SIGINT",stop);
