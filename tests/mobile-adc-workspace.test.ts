import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ account: 0, browser: {
  dispose: vi.fn(), assert: vi.fn(), reuse: vi.fn(), open: vi.fn()
} }));
vi.mock("../packages/account-ui/src/client", () => ({
  currentAccountSession: () => ({ space: { id: `space_${mocks.account}` }, user: { id: "owner" } })
}));
vi.mock("../apps/mobile-client/src/api", () => ({ runtimeBaseUrl: "http://127.0.0.1:18866" }));
vi.mock("../src/runtime/adc-workspace-client.mjs", () => ({ createAdcWorkspaceBrowser: () => mocks.browser }));
import { openMobileAdcWorkspace } from "../apps/mobile-client/src/adc-workspace";
beforeEach(() => {
  mocks.account++; vi.resetAllMocks();
  mocks.browser.reuse.mockResolvedValue(null);
  mocks.browser.open.mockResolvedValue({ metadata: { id: "wss_mobile" } });
  vi.spyOn(window, "open").mockImplementation(() => { throw new Error("Unexpected consent window"); });
});
afterEach(() => vi.restoreAllMocks());
it("opens mobile owner editing without a popup and coalesces repeated clicks", async () => {
  const first = openMobileAdcWorkspace("erb_mobile", "read-write");
  expect(openMobileAdcWorkspace("erb_mobile", "read-write")).toBe(first);
  expect(await first).toEqual({ id: "wss_mobile" });
  expect(mocks.browser.open).toHaveBeenCalledOnce();
  expect(window.open).not.toHaveBeenCalled();
});
it("reuses valid mobile sessions", async () => {
  mocks.browser.reuse.mockResolvedValue({ metadata: { id: "wss_reused" } });
  expect(await openMobileAdcWorkspace("erb_mobile", "read-only")).toEqual({ id: "wss_reused" });
  expect(mocks.browser.open).not.toHaveBeenCalled();
});
it("returns denials immediately without polling or retrying authorization", async () => {
  mocks.browser.open.mockRejectedValue(Object.assign(new Error("denied"), { status: 403 }));
  await expect(openMobileAdcWorkspace("erb_mobile", "read-only")).rejects.toMatchObject({ status: 403 });
  expect(mocks.browser.open).toHaveBeenCalledOnce();
  expect(window.open).not.toHaveBeenCalled();
});
