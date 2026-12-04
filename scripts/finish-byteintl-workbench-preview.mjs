import { readFile, writeFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { extensionRunRequest } from "../packages/runtime-client/src/extensions.mjs";

const directory = resolve(process.env.ZIOON_BYTEINTL_PREVIEW_DIR || join(tmpdir(), "zioon-byteintl-workbench-20261128"));
const evidenceDirectory = resolve(process.env.ZIOON_BYTEINTL_EVIDENCE_DIR
  || resolve(import.meta.dirname, "../../../BYTEINTL-ADC-20261128/evidence"));
await mkdir(evidenceDirectory, { recursive: true });
const readyPath = join(directory, "ready.json");
const ready = JSON.parse(await readFile(readyPath, "utf8"));
const modelArgument = process.argv.indexOf("--model");
const requestedModelId = modelArgument >= 0 ? process.argv[modelArgument + 1] : null;
if (modelArgument >= 0 && (!requestedModelId || requestedModelId.startsWith("--")))
  throw new Error("--model requires an upstream model ID");
const session = JSON.parse(await readFile(join(directory, "fixture-api-session.json"), "utf8"));
const checkpointPath = join(directory, "workbench-setup.json");
let checkpoint = {};
try { checkpoint = JSON.parse(await readFile(checkpointPath, "utf8")); }
catch (error) { if (error.code !== "ENOENT") throw error; }
const save = () => writeFile(checkpointPath, JSON.stringify(checkpoint, null, 2) + "\n", { mode: 0o600 });
async function api(path, method = "GET", body) {
  const response = await fetch(`${ready.workbench.replace(/\/$/, "")}${path}`, {
    method, headers: { authorization: `Bearer ${session.token}`, origin: new URL(ready.workbench).origin,
      ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "error", signal: AbortSignal.timeout(30000)
  });
  const value = await response.json();
  if (!response.ok) throw new Error(`${path}: ${value.code || response.status}: ${value.error || ""}`);
  return value;
}
async function waitRun(id) {
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const { run } = await api(`/v1/runs/${id}`);
    if (["completed", "failed", "aborted"].includes(run.status)) return run;
    if (run.status === "waiting") throw new Error(`Run ${id} requires input; inspect it before continuing.`);
    await new Promise(done => setTimeout(done, 1000));
  }
  throw new Error(`Run ${id} is still active; inspect it before retrying.`);
}
async function recordRun(key, body) {
  if (!checkpoint[key]) {
    // A lost admission response is never automatically resubmitted.
    if (checkpoint[`${key}Submitting`]) throw new Error(`${key} admission outcome needs inspection.`);
    checkpoint[`${key}Submitting`] = true;
    await save();
    const accepted = await api("/v1/runs", "POST", body);
    if (!accepted.runId) throw new Error("Run admission did not return a Run ID.");
    checkpoint[key] = accepted.runId;
    await save();
  }
  const run = await waitRun(checkpoint[key]);
  const events = await api(`/v1/runs/${run.id}/events`);
  await writeFile(join(evidenceDirectory, `${key}.json`), JSON.stringify({
    scope: "zioon_workbench_runtime_adc_provider_model", runId: run.id, status: run.status,
    output: run.output, error: run.error, usage: run.usage, events
  }, null, 2) + "\n", { mode: 0o600 });
  if (run.status !== "completed") throw new Error(`${key} ${run.id} ended as ${run.status}.`);
  return run;
}
try {
  const deadline = process.argv.includes("--watch") ? Infinity : Date.now() + 30 * 60_000;
  while (true) {
    const status = await api("/v1/adc/connection", "GET");
    if (status.connected) {
      if (!status.devices?.some(device => device.nodeId === ready.providerNodeId))
        throw new Error("The ADC authorization does not include 207; select the prepared ByteIntl access.");
      break;
    }
    if (process.argv.includes("--once") || Date.now() >= deadline) {
      console.log(JSON.stringify({ state: "awaiting_adc_authorization", workbench: ready.workbench }));
      process.exit(0);
    }
    await new Promise(done => setTimeout(done, 5000));
  }
  const binding = await api("/v1/execution-resources", "POST", {
    provider: "adc", providerNodeId: ready.providerNodeId, rootId: "root_device", label: "ByteIntl · 207"
  });
  if (!binding.id) throw new Error("Resource registration returned no binding ID.");
  checkpoint.resourceBindingId = binding.id;
  await save();
  let snapshot = await api("/v1/marketplace/snapshot");
  const config = { nodeId: `adc:${binding.id}`, workspaceRoot: "/data00/home/tangzihang.133",
    credentialsFile: ready.credentialsFile };
  const entry = snapshot.entries.find(entry => entry.id === ready.listingId);
  if (!entry?.installation) throw new Error("ByteIntl is missing from the reserved test account.");
  if (JSON.stringify(entry.installation.config) !== JSON.stringify(config)) {
    await api(`/v1/marketplace/installations/${encodeURIComponent(ready.listingId)}/config`, "PUT", {
      config, expectedRevision: snapshot.revision
    });
    snapshot = await api("/v1/marketplace/snapshot");
  }
  const installed = snapshot.entries.find(entry => entry.id === ready.listingId);
  const verificationVersion = installed.installation.version.replaceAll(".", "");
  // Account admission always applies a configured profile ceiling. Keep the
  // interactive ceiling intact and scope the local extension operation profile.
  const operationProfileId = "byteintl.preview.operations";
  const profiles = await api("/v1/interaction-profiles");
  const operationTools = ["extensionsCall", "write", "Bash"];
  const operationProfile = profiles.profiles.find(profile => profile.id === operationProfileId);
  if (JSON.stringify(operationProfile?.policy?.allowedTools) !== JSON.stringify(operationTools)) {
    await api(`/v1/interaction-profiles/${operationProfileId}`, "PUT", {
      id: operationProfileId, label: "ByteIntl 本地验收探测", model: { profileId: "echo" },
      policy: { preset: "trusted-automation", allowedTools: operationTools,
        fileRoots: [config.workspaceRoot, config.credentialsFile], maxToolCalls: 1 },
      contextProviders: { enabled: [], disabled: [] }
    });
  }
  const probe = await recordRun(`workbench-probe-run-v${verificationVersion}-host`,
    extensionRunRequest(installed, "probe", {}, operationProfileId));
  const models = await api("/v1/models");
  const model = models.profiles.find(model => model.extension?.listingId === ready.listingId
    && (!requestedModelId || model.model === requestedModelId));
  if (!model?.credentialConfigured) throw new Error("The account model configuration is not ready.");
  const run = await recordRun(`workbench-model-run-v${verificationVersion}-${model.model}`, {
    prompt: "Reply exactly BYTEINTL_WORKBENCH_OK",
    model: { profileId: model.id },
    policy: { preset: "trusted-automation", allowedTools: [], fileRoots: [config.workspaceRoot, config.credentialsFile] },
    metadata: { source: "byteintl-workbench-verification", modelOnly: true }
  });
  const transcript = await api(`/v1/runs/${run.id}/transcript`);
  await writeFile(join(evidenceDirectory, "workbench-model-transcript.json"),
    JSON.stringify(transcript, null, 2) + "\n", { mode: 0o600 });
  if (!JSON.stringify(transcript).includes("BYTEINTL_WORKBENCH_OK"))
    throw new Error("The completed Run did not return the expected model text.");
  await api("/v1/models/selection", "PUT", { profileId: model.id });
  ready.state = "workbench_verified";
  ready.version = installed.installation.version;
  ready.modelProfileId = model.id;
  ready.modelLabel = model.label;
  ready.resourceBindingId = binding.id;
  ready.probeRunId = probe.id;
  ready.modelRunId = run.id;
  await writeFile(readyPath, JSON.stringify(ready, null, 2) + "\n", { mode: 0o600 });
  await writeFile(join(evidenceDirectory, "workbench-ready.json"), JSON.stringify(ready, null, 2) + "\n");
  console.log(JSON.stringify({ state: ready.state, workbench: ready.workbench, model: model.label,
    probeRunId: probe.id, modelRunId: run.id }, null, 2));
} catch (error) {
  ready.state = "setup_needs_inspection";
  ready.error = error.message;
  await writeFile(readyPath, JSON.stringify(ready, null, 2) + "\n", { mode: 0o600 });
  console.error(error.message);
  process.exitCode = 1;
}
