import { describe, expect, it, vi } from "vitest";
import { accountRequestScope } from "../src/accounts/account-access-control.mjs";
import { createRuntimeServer } from "../src/server.mjs";
import { createAdcConnectionHttpHandler } from "../src/adc-connection-http-handler.mjs";

describe("Native ADC account routing", () => {
  it("permits connection access while retaining administrative methods", () => {
    expect(accountRequestScope("GET", "/v1/adc/connection")).toBe("runtime.read");
    expect(accountRequestScope("POST", "/v1/adc/connection")).toBe("runtime.read");
    expect(accountRequestScope("POST", "/v1/plugins/dev.other/commands")).toBe("runtime.read");
    expect(accountRequestScope("PUT", "/v1/adc/connection")).toBe("runtime.manage");
  });

  it("passes the authenticated principal and Origin, and requires execution scope for mutations", async () => {
    const principal = { kind: "account", user: { id: "user-adc" }, space: { id: "space-adc" } };
    const commands = vi.fn(async (_args, call) => ({
      userId: call.principal.user.id, origin: call.origin
    }));
    const accessControl = {
      applyCors: () => true,
      authorizeRuntimeRequest: async () => principal,
      requireScope: vi.fn(async (_principal, scope) => {
        if (scope === "run.execute") throw Object.assign(new Error("Permission denied"), { statusCode: 403 });
      })
    };
    const sessions = {
      createSession() {}, forkSession() {}, getSession: async () => ({ id: "session-adc" }),
      getSessionMessages() {}, getSessionTranscript() {}, appendSessionMessages() {}, listSessions() {}
    };
    const server = createRuntimeServer({
      executor: { execute() {} }, runs: { get() {}, getEvents() {} }, sessions,
      accessControl, serviceHttpHandlers: [
        createAdcConnectionHttpHandler({ connection: { command: commands }, accessControl })
      ]
    });
    try {
      const { url } = await server.start();
      const call = (action) => fetch(`${url}/v1/adc/connection`, {
        method: "POST", headers: { origin: "https://zion.example", "content-type": "application/json" },
        body: JSON.stringify({ action, principal: { user: { id: "forged" } } })
      });
      const status = await call("status");
      expect(status.status).toBe(200);
      expect(await status.json()).toEqual({ userId: "user-adc", origin: "https://zion.example" });
      for (const action of ["connect", "finish", "disconnect"]) expect((await call(action)).status).toBe(403);
      expect((await call("unknown")).status).toBe(422);
      const get = await fetch(`${url}/v1/adc/connection`);
      expect(get.status).toBe(200);
      expect((await get.json()).userId).toBe("user-adc");
      expect(commands).toHaveBeenCalledTimes(2);
      expect(accessControl.requireScope).toHaveBeenCalledWith(principal, "run.execute");
    } finally { await server.close(); }
  });

  it("rejects anonymous and service access before reading or mutating connection state", async () => {
    const command = vi.fn();
    const handler = createAdcConnectionHttpHandler({ connection: { command }, accessControl: {} });
    for (const principal of [undefined, { kind: "service", userId: "alice", spaceId: "space" }]) {
      await expect(handler({
        url: "/v1/adc/connection", method: "GET", headers: {}, zionPrincipal: principal
      }, {})).rejects.toThrow("adc_account_required");
    }
    expect(command).not.toHaveBeenCalled();
  });

  it("rejects oversized or invalid connection commands", async () => {
    const { Readable } = await import("node:stream");
    const command = vi.fn();
    const handler = createAdcConnectionHttpHandler({ connection: { command }, accessControl: {}, maxBytes: 64 });
    for (const [body, error] of [
      ["x".repeat(65), "adc_connection_body_too_large"],
      ["{", "adc_connection_invalid_json"],
      ["null", "adc_connection_action_invalid"],
      ['["status"]', "adc_connection_action_invalid"]
    ]) {
      const request = Object.assign(Readable.from([Buffer.from(body)]), {
        url: "/v1/adc/connection", method: "POST", headers: {}, zionPrincipal: { kind: "account" }
      });
      await expect(handler(request, {})).rejects.toThrow(error);
    }
    expect(command).not.toHaveBeenCalled();
  });
});
