import { afterEach, describe, expect, it, vi } from "vitest";
import { syncExternalizedBuiltinPlugins } from "../src/plugin/externalized";

afterEach(() => vi.unstubAllGlobals());
const entry = { id: "zion.identity", publisher: { origin: "official" }, artifact: { plugin: { id: "dev.identity" } } };
function fixture(options: any = {}) {
  const request = vi.fn(async () => Response.json({ entries: [entry], events: [], ...options.snapshot }));
  vi.stubGlobal("fetch", request);
  const catalog = { install: vi.fn(async () => ({})) };
  const manager: any = { get: () => options.local, getPluginOrigin: (p: any) => p.origin,
    getEnabledPreference: () => options.preference, removeDevSessionRecord: vi.fn() };
  return { request, catalog, manager, run: (enabled = true) => syncExternalizedBuiltinPlugins({
    pluginManager: manager, catalog, baseUrl: "https://runtime.test", enabled
  }) };
}
describe("application UI delivery through the account catalog", () => {
  it("preserves the explicit hosted disable switch without contacting a service", async () => {
    const f = fixture(); await f.run(false);
    expect(f.request).not.toHaveBeenCalled(); expect(f.catalog.install).not.toHaveBeenCalled();
  });
  it("migrates the released UI while preserving a disabled preference", async () => {
    const f = fixture({ local: { origin: "external" }, preference: false }); await f.run();
    expect(f.catalog.install).toHaveBeenCalledWith("zion.identity", { applicationDefault: true, enabled: false });
    expect(f.manager.removeDevSessionRecord).not.toHaveBeenCalled();
    expect(String(f.request.mock.calls[0][0])).toBe("https://runtime.test/v1/marketplace/snapshot");
  });
  it("leaves a current development source and its records untouched", async () => {
    const f = fixture({ local: { origin: "dev" } }); await f.run();
    expect(f.catalog.install).not.toHaveBeenCalled(); expect(f.manager.removeDevSessionRecord).not.toHaveBeenCalled();
  });
  it("never restores a user's removed default after the bounded event log expires", async () => {
    const f = fixture({ snapshot: { applicationDefaults: { "zion.identity": true } } }); await f.run();
    expect(f.catalog.install).not.toHaveBeenCalled();
  });
});
