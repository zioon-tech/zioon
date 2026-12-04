import { describe, expect, it, vi } from "vitest";
import { createAdcWorkspaceBrowser } from "../src/runtime/adc-workspace-client.mjs";

const record = { id: "wss_files", resourceBindingId: "erb_directory", mode: "read-only", terminal: false,
  generation: "node-generation", expiresAt: Date.now() + 600000 };
function setup(records = [record], terminals = []) {
  const connection = { connect: vi.fn(async () => {}), close: vi.fn(), onClose: vi.fn(),
    createTerminal: vi.fn(async () => ({ terminalId: "pty", generation: "node-generation" })),
    closeTerminal: vi.fn(async () => {}) };
  let current = "alice:1";
  const calls = [];
  const browser = createAdcWorkspaceBrowser({
    runtimeBaseUrl: "https://runtime.test", identity: () => current, sdkFactory: () => connection,
    fetchImpl: async (url, options = {}) => {
      calls.push({ url, options });
      if (String(url).endsWith("/v1/adc-workspaces")) return Response.json({ sessions: records, terminals });
      if (String(url).endsWith("/terminals")) return Response.json({ session: { id: "adc-terminal-real" } });
      return Response.json({ origin: "https://adc.test", session: { sessionId: records[0]?.id || record.id },
        ticket: "short-lived-test-ticket", metadata: records[0] || record });
    }
  });
  return { browser, connection, calls, change: () => { current = "bob:2"; } };
}
describe("ADC view reuse and fixed human authority", () => {
  it("shares the file connection between views and releases it only after the last consumer", async () => {
    const { browser, connection, calls } = setup();
    const first = browser.retain(record.id), second = browser.retain(record.id);
    const [a, b] = await Promise.all([browser.reuse(record.resourceBindingId), browser.reuse(record.resourceBindingId)]);
    expect(a.connection).toBe(b.connection);
    expect(calls.filter(c => c.url.endsWith("/ticket"))).toHaveLength(1);
    first(); expect(connection.close).not.toHaveBeenCalled();
    second(); expect(connection.close).toHaveBeenCalledOnce();
    browser.dispose();
  });
  it("does not reuse read-only consent for a write or PTY request", async () => {
    const { browser, calls } = setup();
    expect(await browser.reuse(record.resourceBindingId, { mode: "read-write" })).toBeNull();
    expect(await browser.reuse(record.resourceBindingId, { terminal: true })).toBeNull();
    expect(calls.some(c => c.url.endsWith("/ticket"))).toBe(false);
    browser.dispose();
  });
  it("does not reuse a terminal session already owning a PTY", async () => {
    const writable = { ...record, mode: "read-write", terminal: true };
    const { browser, calls } = setup([writable], [{ workspaceSessionId: writable.id }]);
    expect(await browser.reuse(writable.resourceBindingId, { mode: "read-write", terminal: true })).toBeNull();
    expect(calls.some(c => c.url.endsWith("/ticket"))).toBe(false);
    browser.dispose();
  });
  it("rejects the previous account's connection before issuing another request", async () => {
    const { browser, connection, calls, change } = setup();
    await browser.reuse(record.resourceBindingId); const before = calls.length;
    change();
    await expect(browser.ticket(record.id)).rejects.toThrow("连接已变化");
    expect(calls).toHaveLength(before); expect(connection.close).toHaveBeenCalledOnce();
  });
  it("coalesces concurrent identical PTY creation on one confirmed session", async () => {
    const { browser, connection } = setup();
    const workspace = { connection, metadata: { ...record, mode: "read-write", terminal: true } };
    const [a, b] = await Promise.all([browser.createTerminal(workspace), browser.createTerminal(workspace)]);
    expect(a.id).toBe(b.id); expect(connection.createTerminal).toHaveBeenCalledOnce();
    browser.dispose();
  });
  it("releases a connection that finishes attaching after its only view is disposed", async () => {
    const { browser, connection } = setup();
    let finish;
    connection.connect.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const release = browser.retain(record.id);
    const opening = browser.ticket(record.id);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    release(); finish(); await opening;
    await vi.waitFor(() => expect(connection.close).toHaveBeenCalled());
    expect(browser.consumers(record.id)).toEqual([]);
    browser.dispose();
  });
  it("reports explicit closure only after the server confirms deletion", async () => {
    const onSessionClosed = vi.fn();
    const browser = createAdcWorkspaceBrowser({ runtimeBaseUrl: "https://runtime.test", onSessionClosed,
      fetchImpl: async () => Response.json({ error: "still in use" }, { status: 409 }) });
    await expect(browser.close(record.id)).rejects.toMatchObject({ status: 409 });
    expect(onSessionClosed).not.toHaveBeenCalled();
    browser.dispose();
  });
});
