import { afterEach, expect, it, vi } from "vitest";
import { mountMarketplace } from "../extensions/dev.plugins/marketplace.js";
import { OFFICIAL_RELEASES } from "../apps/runtime/src/marketplace/catalog.mjs";

let mounted;
afterEach(() => { mounted?.dispose(); document.body.replaceChildren(); vi.restoreAllMocks(); });
it("shows one local ADC installation command and enables probing only after rediscovery", async () => {
  const nodeId = `adc:erb_${"a".repeat(32)}`, sha256 = "a".repeat(64);
  const entry = { ...OFFICIAL_RELEASES[0], id: "private.code", visibility: "private", kind: "plugin",
    artifact: { kind: "plugin" }, components: [{ id: "code", name: "Code", kind: "plugin" }],
    versions: [{ version: "1.0.0" }], installation: { enabled: true, version: "1.0.0", components: [],
      config: { nodeId, workspaceRoot: "/project" } } };
  let status = "component_required";
  const fetchImpl = vi.fn(async url => Response.json(url.endsWith("/connections") ? { connections: [{
    nodeId, label: "Build Mac", status, workspaceRoot: "/project",
    component: { fileName: "zioon-provider-1.0.0.zip", downloadPath: "/downloads/zioon-device/zioon-provider-1.0.0.zip", sha256 }
  }] } : { accountId: "account", entries: [entry], categories: [], contributions: [], revision: 1 }));
  const root = document.createElement("div"); document.body.append(root);
  mounted = mountMarketplace(root, { fetchImpl, baseUrl: "http://local.test" });
  await vi.waitFor(() => expect(root.querySelector(".zion-marketplace").hasAttribute("aria-busy")).toBe(false));
  root.querySelector('[data-tab="private"]').click();
  expect(root.querySelector("[data-component-command]").textContent).toBe(`adc-node mcp install "./zioon-provider-1.0.0.zip" --sha256 ${sha256}`);
  expect(root.querySelector('[data-action="extension-probe"]')).toBeNull();
  expect(fetchImpl.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  status = "available";
  root.querySelector(".zm-device-status [data-action=refresh]").click();
  await vi.waitFor(() => expect(root.querySelector('[data-action="extension-probe"]')).not.toBeNull());
  expect(root.querySelector("[data-component-command]")).toBeNull();
});
