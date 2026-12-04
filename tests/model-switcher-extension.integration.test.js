import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installModelSwitcher } from "../extensions/dev.langchain-chat/model-switcher.js";
import { rebuildModelCatalog } from "../extensions/dev.langchain-chat/model-catalog.js";
import { invalidateRuntimeDynamicModelCache } from "../extensions/dev.langchain-chat/runtime-user-model-store.js";

const originalFetch = globalThis.fetch;
let handle, profile, writes, rejectSave;
const field = label => [...document.querySelectorAll("#zion-model-switcher-root label")]
  .find(el => el.textContent === label)?.parentElement.querySelector("input,select");
const saveButton = () => document.querySelector('[aria-label="Save Model"]');
async function openEditor() {
  document.querySelector('[data-index] [aria-label="Edit Model"]').click();
  await vi.waitFor(() => expect(saveButton()).not.toBeNull());
}
beforeEach(async () => {
  localStorage.clear();
  invalidateRuntimeDynamicModelCache();
  writes = [];
  rejectSave = false;
  profile = {
    id: "extension.profile", providerId: "extension.provider", model: "gemini-fixture", label: "Plugin model",
    credentialConfigured: true, supportsStreaming: true, temperature: 0.4, maxOutputTokens: 2048,
    metadata: { source: "account-extension", stream: true, description: "Original",
      contextWindowTokens: 32000, maxInputTokens: 24000, maxOutputTokens: 8192 },
    capabilities: { supportsImage: true }
  };
  globalThis.fetch = vi.fn(async (url, options = {}) => {
    if (options.method === "PUT") {
      writes.push(JSON.parse(options.body));
      if (rejectSave) return Response.json({ error: "Temperature 由上游固定为 1" }, { status: 409 });
      const patch = writes.at(-1).profile;
      profile = { ...profile, ...patch, metadata: { ...profile.metadata, ...patch.metadata },
        capabilities: { ...profile.capabilities, ...patch.capabilities } };
      return Response.json({ profile });
    }
    return Response.json({ profiles: [profile] });
  });
  const state = new Map([
    ["runtime.mode", "runtime"], ["runtime.connection", { backend: "runtime", baseUrl: "http://runtime.test" }],
    ["chat.activeModel", { providerId: profile.providerId, modelId: profile.model }]
  ]);
  window.zion = {
    state: { get: key => state.get(key), set: (key, value) => state.set(key, value) },
    models: { listProviders: () => [], getProvider: () => null },
    commands: { executeCommand: () => rebuildModelCatalog() }
  };
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {});
  await rebuildModelCatalog();
  handle = installModelSwitcher();
  handle.open();
  await openEditor();
});
afterEach(() => {
  handle?.dispose();
  vi.restoreAllMocks();
  globalThis.fetch = originalFetch;
  delete window.zion;
});
// jsdom has no layout/scroll implementation.
if (!HTMLElement.prototype.scrollIntoView) HTMLElement.prototype.scrollIntoView = () => {};

it("keeps every original field, edits account settings, and reloads saved values through the real editor", async () => {
  const labels = [...document.querySelectorAll("#zion-model-switcher-root label")]
    .map(el => el.textContent);
  expect(labels.slice(0, 17)).toEqual([
    "Provider", "Model ID", "Display Name", "Model Description", "Provider Type", "Base URL", "API Key",
    "Model Override", "Temperature", "Context Window", "Max Input Tokens", "Max Output Tokens",
    "Default Output Tokens", "Input $/1M Tokens", "Output $/1M Tokens", "Thinking Mode", "Thinking Effort"
  ]);
  expect(document.querySelectorAll('input[type="checkbox"]')).toHaveLength(4);
  expect(saveButton().disabled).toBe(false);
  for (const label of ["Display Name", "Model Description", "Temperature", "Context Window",
    "Max Input Tokens", "Max Output Tokens", "Default Output Tokens", "Input $/1M Tokens",
    "Output $/1M Tokens", "Thinking Mode", "Thinking Effort"]) expect(field(label).disabled).toBe(false);
  expect(field("Max Output Tokens").value).toBe("8192");
  expect(field("Default Output Tokens").value).toBe("2048");
  field("Temperature").value = "0.25";
  field("Default Output Tokens").value = "1024";
  field("Max Output Tokens").value = "4096";
  field("Model Description").value = "Edited";
  saveButton().click();
  await vi.waitFor(() => expect(saveButton()).toBeNull());
  expect(writes).toHaveLength(1);
  expect(writes[0].profile).toMatchObject({
    id: profile.id, temperature: 0.25, maxOutputTokens: 1024,
    metadata: { description: "Edited", maxOutputTokens: 4096, stream: true }
  });
  expect(writes[0]).not.toHaveProperty("credential");
  expect(writes[0].profile).not.toHaveProperty("endpoint");
  expect(localStorage.getItem("zion.models.dynamic")).toBeNull();
  await openEditor();
  expect(field("Temperature").value).toBe("0.25");
  expect(field("Default Output Tokens").value).toBe("1024");
  expect(field("Max Output Tokens").value).toBe("4096");
  expect(field("Model Description").value).toBe("Edited");
});

it("keeps failed edits visible and never claims a local save when the server rejects them", async () => {
  rejectSave = true;
  field("Temperature").value = "0.25";
  saveButton().click();
  await vi.waitFor(() => expect(document.body.textContent).toContain("保存失败：Temperature 由上游固定为 1"));
  expect(saveButton().disabled).toBe(false);
  expect(field("Temperature").value).toBe("0.25");
  expect(localStorage.getItem("zion.models.dynamic")).toBeNull();
  expect(profile.temperature).toBe(0.4);
});

it("clears optional settings explicitly instead of retaining stale server values", async () => {
  field("Temperature").value = "";
  field("Default Output Tokens").value = "";
  field("Max Output Tokens").value = "";
  saveButton().click();
  await vi.waitFor(() => expect(saveButton()).toBeNull());
  expect(writes[0].profile).toMatchObject({
    temperature: null, maxOutputTokens: null, metadata: { maxOutputTokens: null }
  });
});
