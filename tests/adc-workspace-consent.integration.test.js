import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openAdcWorkspace, resetWorkbenchAdcWorkspace } from "../src/runtime/workbench-adc-workspace.mjs";
const mock = vi.hoisted(() => ({
  browser: { dispose: vi.fn(), assert: vi.fn(), reuse: vi.fn(), open: vi.fn(), api: vi.fn() }
}));
vi.mock("../src/runtime/adc-workspace-client.mjs", () => ({ createAdcWorkspaceBrowser: () => mock.browser }));
beforeEach(() => {
  window.zion = { state: { get: key => ({ "runtime.mode": "runtime", "runtime.baseUrl": "http://127.0.0.1:18866" })[key],
    set: vi.fn() }, events: { emit: vi.fn() } };
  vi.spyOn(window, "open").mockImplementation(() => { throw new Error("Unexpected authorization popup"); });
  mock.browser.reuse.mockResolvedValue(null);
  mock.browser.open.mockResolvedValue({ metadata: { id: "wss_a" } });
  mock.browser.api.mockResolvedValue({ sessions: [] });
});
afterEach(() => { resetWorkbenchAdcWorkspace(); delete window.zion; vi.restoreAllMocks(); vi.resetAllMocks(); });
it("coalesces direct owner access without opening a confirmation page", async () => {
  const first = openAdcWorkspace("erb_a"), second = openAdcWorkspace("erb_a");
  expect(first).toBe(second);
  expect((await first).metadata.id).toBe("wss_a");
  expect(mock.browser.open).toHaveBeenCalledOnce();
  expect(mock.browser.open).toHaveBeenCalledWith({ resourceBindingId: "erb_a", mode: "read-only", terminal: false });
  expect(window.open).not.toHaveBeenCalled();
});
it("reuses a valid workspace and opens editing or terminal sessions directly", async () => {
  mock.browser.reuse.mockResolvedValueOnce({ metadata: { id: "wss_existing" } });
  expect((await openAdcWorkspace("erb_a")).metadata.id).toBe("wss_existing");
  expect(mock.browser.open).not.toHaveBeenCalled();
  await openAdcWorkspace("erb_a", { mode: "read-write", terminal: true });
  expect(mock.browser.open).toHaveBeenCalledWith({ resourceBindingId: "erb_a", mode: "read-write", terminal: true });
  expect(window.open).not.toHaveBeenCalled();
});
it.each(["denied", "transport_error"])("does not retry or silently authorize after %s", async code => {
  mock.browser.open.mockRejectedValue(Object.assign(new Error(code), { code }));
  await expect(openAdcWorkspace("erb_a")).rejects.toMatchObject({ code });
  expect(mock.browser.open).toHaveBeenCalledOnce();
  expect(window.open).not.toHaveBeenCalled();
});
