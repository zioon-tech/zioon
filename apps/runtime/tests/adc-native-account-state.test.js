import { afterEach, expect, it, vi } from "vitest";
import { createAdcConnectionService } from "../src/adc-connection-service.mjs";

const principal = { kind: "account", user: { id: "alice" }, space: { id: "personal" } };
const keyFor = actor => `runtime.plugins.dev.agent-device-cloud.private.user-${
  Buffer.from(JSON.stringify([actor.space.id, actor.user.id])).toString("base64url")}.connection`;
const cleanups = [];
afterEach(() => cleanups.splice(0).forEach(fn => fn()));
function fixture(initial = {}) {
  const values = new Map([[keyFor(principal), structuredClone(initial)]]);
  const locked = {
    readKV: async key => ({ value: structuredClone(values.get(key)) }),
    writeKV: async (key, value) => values.set(key, structuredClone(value))
  };
  const locks = [], fetcher = vi.fn(async (url, options) => {
    if (url.endsWith("/register")) return Response.json({ client_id: "client-test" });
    if (url.endsWith("/token")) return Response.json({
      access_token: "access-test", refresh_token: "refresh-test", token_type: "Bearer", expires_in: 3600
    });
    if (url.endsWith("/revoke")) return Response.json({});
    throw new Error(`Unexpected test request ${url}`);
  });
  const connection = createAdcConnectionService({
    stateStore: { ...locked, withKVLock: async (key, fn) => { locks.push(key); return fn(locked); } }, fetcher
  });
  cleanups.push(connection.dispose);
  return { connection, values, locks, fetcher, call: { principal, origin: "http://localhost:18866" } };
}

it("retains historical account records and isolates users and spaces without activating any plugin", async () => {
  const previous = { generation: 7, tasks: [{ invocationId: "old-task", status: "succeeded" }],
    selectedNodeId: "node", workspaces: { sessions: {} }, serviceDelegations: [{ id: "old-delegation" }] };
  const f = fixture(previous);
  expect(await f.connection.read(f.call)).toEqual(previous);
  expect(await f.connection.read({ principal: { ...principal, user: { id: "bob" } } })).toEqual({});
  expect(await f.connection.read({ principal: { ...principal, space: { id: "another" } } })).toEqual({});
  await f.connection.mutate(f.call, async storage => {
    await storage.write({ ...await storage.read(), selectedNodeId: "new-node" });
  });
  expect(f.locks).toEqual([keyFor(principal)]);
  expect(f.values.get(keyFor(principal))).toEqual({ ...previous, selectedNodeId: "new-node" });
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("reports the active file and terminal impact from historical workspace records", async () => {
  const file = "wss_0123456789abcdef", terminal = "wss_fedcba9876543210";
  const active = { expiresAt: Date.now() + 60000, target: { connectionGeneration: 3 } };
  const f = fixture({ generation: 3, workspaces: {
    sessions: { [file]: active, [terminal]: active,
      wss_aaaaaaaaaaaaaaaa: { ...active, expiresAt: 0 },
      wss_bbbbbbbbbbbbbbbb: { ...active, target: { connectionGeneration: 2 } } },
    terminals: { pty: { workspaceSessionId: terminal } }
  } });
  expect(await f.connection.command({ action: "status" }, f.call)).toMatchObject({
    connected: false, generation: 3, workspaceImpact: { terminals: 1, files: 1 }
  });
  expect(f.fetcher).not.toHaveBeenCalled();
});

it("uses native loopback OAuth registration and persists a completed login in the same account namespace", async () => {
  const f = fixture();
  const login = await f.connection.command({ action: "connect", redirectUri: "http://localhost:18866/" }, f.call);
  expect(JSON.parse(f.fetcher.mock.calls[0][1].body)).toMatchObject({
    application_type: "native", redirect_uris: ["http://localhost:18866/"]
  });
  const state = new URL(login.authorizeUrl).searchParams.get("state");
  expect(await f.connection.command({ action: "finish", state, code: "test-code" }, f.call))
    .toMatchObject({ connected: true });
  expect(f.values.get(keyFor(principal))).toMatchObject({ generation: 2,
    connection: { clientId: "client-test", accessToken: "access-test" } });
  const disconnected = await f.connection.command({ action: "disconnect", expectedGeneration: 2 }, f.call);
  expect(disconnected.connected).toBe(false);
  expect((await f.connection.read(f.call)).connection).toBeFalsy();
});

it("denies personal OAuth commands for service principals", async () => {
  const f = fixture();
  await expect(f.connection.command({ action: "connect" }, {
    principal: { kind: "service", userId: "alice", spaceId: "personal" }
  })).rejects.toThrow("adc_account_required");
  expect(f.fetcher).not.toHaveBeenCalled();
});
