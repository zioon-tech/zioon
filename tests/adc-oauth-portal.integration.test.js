// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { createAdcConnectionService } from "../apps/runtime/src/adc-connection-service.mjs";

const dispose = [];
afterEach(() => { dispose.splice(0).forEach(fn => fn()); vi.unstubAllGlobals(); });
async function fixture(serviceUrl = "https://adc.zioon.tech") {
  const values = new Map(), requests = [];
  vi.stubGlobal("fetch", async (url, options) => {
    const body = String(options.body || "");
    requests.push({ url: String(url), body });
    if (String(url).endsWith("/register")) return Response.json({ client_id: "test_client" });
    if (String(url).endsWith("/token")) return Response.json({
      access_token: "oauth-test-only", refresh_token: "refresh-test-only", token_type: "Bearer", expires_in: 3600
    });
    throw new Error(`Unexpected test request ${url}`);
  });
  const connection = createAdcConnectionService({ serviceUrl,
    stateStore: { readKV: async key => ({ value: values.get(key) }),
      writeKV: async (key, value) => values.set(key, structuredClone(value)) }
  });
  dispose.push(() => connection.dispose());
  const call = { principal: { kind: "account", user: { id: "alice" }, space: { id: "personal" } },
    origin: "https://runtime.zioon.tech" };
  return { commands: connection.command, call, requests, connection };
}
it("accepts the official portal callback with Runtime proxy origin and requests workspace scope", async () => {
  const { commands, call, requests, connection } = await fixture();
  const result = await commands({ action: "connect",
    redirectUri: "https://workbench.zioon.tech/?zionSession=chat_one", expectedGeneration: 1 }, call);
  expect(new URL(result.authorizeUrl).searchParams.get("scope")).toBe("adc:tools adc:workspace offline_access");
  expect(JSON.parse(requests[0].body).redirect_uris).toEqual(["https://workbench.zioon.tech/?zionSession=chat_one"]);
  const state = new URL(result.authorizeUrl).searchParams.get("state");
  expect((await commands({ action: "finish", state, code: "test-only-user-consent-code" }, call)).connected).toBe(true);
  const current = await connection.read(call);
  expect(current.generation).toBe(2);
  expect(current.connection.clientId).toBe("test_client");
  await expect(commands({ action: "finish", state, code: "replay" }, call)).rejects.toThrow("expired");
});
it.each([
  "https://evil.test/", "https://workbench.zioon.tech.evil.test/",
  "http://workbench.zioon.tech/", "https://workbench.zioon.tech/#bad",
  "https://workbench.zioon.tech/?redirect=https://evil.test"
])("rejects an untrusted callback before registration: %s", async redirectUri => {
  const { commands, call, requests } = await fixture();
  await expect(commands({ action: "connect", redirectUri }, call)).rejects.toThrow("callback");
  expect(requests).toEqual([]);
});
it("does not add the production callback to a custom ADC service", async () => {
  const { commands, call, requests } = await fixture("https://adc.example.test");
  await expect(commands({ action: "connect", redirectUri: "https://workbench.zioon.tech/" }, call)).rejects.toThrow("callback");
  expect(requests).toEqual([]);
});
it("binds pending login to the original Workbench user", async () => {
  const { commands, call } = await fixture();
  const result = await commands({ action: "connect", redirectUri: "https://workbench.zioon.tech/" }, call);
  const state = new URL(result.authorizeUrl).searchParams.get("state");
  await expect(commands({ action: "finish", code: "test-code", state },
    { ...call, principal: { ...call.principal, user: { id: "bob" } } })).rejects.toThrow("different Zion user");
});
