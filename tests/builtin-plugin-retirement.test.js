// @vitest-environment node
import { expect, it } from "vitest";
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { packAccountByteIntlModel } from "../scripts/package-account-byteintl-model.mjs";

it("removes the legacy ByteIntl builtin while retaining the account package", async () => {
  expect(existsSync("extensions/dev.byteintl-model/manifest.json")).toBe(false);
  const artifact = await packAccountByteIntlModel();
  expect(artifact.plugin.id).toBe("dev.byteintl-model");
  expect(artifact.plugin.entries.runtime).toBe("./model-provider.js");
  expect(artifact.manifest.version).toBe("0.2.9");
  expect(Object.keys(artifact.files).sort()).toEqual(["byteintl-adapter.js", "model-provider.js"]);
});

it("removes retired builtin directories and keeps native device and identity capabilities", () => {
  for (const id of ["dev.memory", "dev.agent-device-cloud", "dev.adc-studio", "dev.theme-demo", "dev.service-baseurl"]) {
    expect(existsSync(resolve("extensions", id))).toBe(false);
  }
  expect(existsSync("extensions/dev.identity/manifest.json")).toBe(true);
  const runtime = readFileSync("apps/runtime/src/main.mjs", "utf8");
  expect(runtime).toContain("createAdcConnectionHttpHandler({ connection: adcConnection, accessControl })");
  expect(readFileSync("src/runtime/workbench-adc-connection.mjs", "utf8")).toContain('api("/v1/adc/connection", input)');
  expect(readFileSync("src/runtime/adc-workspace-client.mjs", "utf8")).toContain('from "./adc-workspace-sdk.mjs"');
  expect(runtime).not.toContain('"dev.agent-device-cloud":');
  expect(runtime).not.toContain('"dev.adc-studio":');
});

it("enforces exact reviewed hashes and prevents retired plugin reintroduction", () => {
  const root = mkdtempSync(join(tmpdir(), "zioon-retirement-guard-"));
  try {
    mkdirSync(join(root, "extensions"));
    writeFileSync(join(root, "core.txt"), "core");
    const hash = createHash("sha256").update("core").digest("hex");
    const manifest = join(root, "manifest.json");
    writeFileSync(manifest, JSON.stringify({ version: 1, review: "review.json",
      files: [{ path: "core.txt", baselineSha256: hash }, { path: "extensions/dev.memory/manifest.json", baselineSha256: hash }] }));
    const review = { files: [], retiredPluginIds: ["dev.memory"],
      deletions: [{ path: "extensions/dev.memory", reason: "Authorized removal." }] };
    writeFileSync(join(root, "review.json"), JSON.stringify(review));
    const verify = () => spawnSync(process.execPath, ["scripts/verify-workbench-preservation.mjs", root, manifest], { encoding: "utf8" });
    expect(verify().status).toBe(0);
    writeFileSync(join(root, "core.txt"), "changed");
    expect(verify().status).not.toBe(0);
    writeFileSync(join(root, "core.txt"), "core");
    mkdirSync(join(root, "extensions/dev.memory"));
    expect(verify().status).not.toBe(0);
    rmSync(join(root, "extensions/dev.memory"), { recursive: true });
    review.deletions[0].reason = "";
    writeFileSync(join(root, "review.json"), JSON.stringify(review));
    expect(verify().stderr).toContain("Invalid preservation deletion");
  } finally { rmSync(root, { recursive: true, force: true }); }
});
