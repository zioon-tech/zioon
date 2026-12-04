import { createServer } from "node:http";
import { createServer as createTlsServer } from "node:tls";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import nodemailer from "nodemailer";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { CancellationController, createAgentExecutor } from "../../../packages/runtime/src/index";
import { createPostgresTestDatabase } from "./helpers/postgres-test-database.mjs";
import { PostgresWorkbenchStateStore } from "../src/postgres-workbench-state-store.mjs";
import { PostgresAccessStore } from "../src/postgres-access-store.mjs";
import { AccountAccessControl } from "../src/accounts/account-access-control.mjs";
import { EnvironmentCredentialProvider } from "../src/environment-credential-provider.mjs";
import { createMailService, createMailHttpHandler } from "../src/mail-service.mjs";
import { createMailManagementPluginService } from "../src/mail-management-service.mjs";
import { RuntimeToolBroker } from "../src/runtime-tool-broker.mjs";
import { PostgresRunStore } from "../src/postgres-run-store.mjs";
import { createRuntimeServer } from "../src/server.mjs";
import { activateRuntimePlugin } from "../../../extensions/dev.mail/runtime.js";

describe("Runtime mail over authenticated HTTP, PostgreSQL receipts and local TLS SMTP", () => {
  let db, store, directory, credentials, service, server, smtp, access, url, alice, bob;
  const messages = [], connections = new Set(), options = [];
  let loseResponse = false;
  let policySaveFails = false;
  const signal = () => new CancellationController().signal;
  const lookupImpl = async () => [{ address: "93.184.216.34", family: 4 }];
  const config = { revision: 0, smtpHost: "smtp.example.test", smtpPort: 465,
    smtpUsername: "fixture@example.test", smtpPassword: "fixture-only-secret",
    smtpUseTls: true, fromEmail: "fixture@example.test", fromName: "Fixture",
    recipients: ["reader@example.test"], defaultRecipient: "reader@example.test" };
  const request = async (actor, method = "GET", body, extra = {}) => {
    const response = await fetch(`${url}/v1/mail/config`, { method,
      headers: { ...(actor ? { authorization: `Bearer ${actor.token}` } : {}),
        "content-type": "application/json", ...extra }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  const invocation = (id, patch = {}) => ({
    runId: `run:${id}`, invocationId: `mail:${id}`, principal: alice.principal,
    policy: { preset: "trusted-automation", allowedTools: ["sendMail"],
      allowedRecipients: ["reader@example.test"], maxMailPerRun: 1 },
    toolCall: { name: "sendMail", arguments: { to: ["reader@example.test"], subject: "测试邮件",
      body: "仅发送给测试进程", attachments: [{ filename: "evidence.txt", content: Buffer.from("fixture").toString("base64") }] } },
    ...patch
  });
  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "runtime-mail-integration-"));
    execFileSync("/usr/bin/openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
      "-subj", "/CN=smtp.example.test", "-keyout", join(directory, "key.pem"), "-out", join(directory, "cert.pem")],
    { stdio: "pipe" });
    const cert = readFileSync(join(directory, "cert.pem"));
    smtp = createTlsServer({ key: readFileSync(join(directory, "key.pem")), cert }, socket => {
      connections.add(socket); socket.on("close", () => connections.delete(socket));
      socket.on("error", () => {});
      socket.write("220 smtp.example.test fixture\r\n");
      let buffer = "", data = false, content = "";
      socket.on("data", chunk => {
        buffer += chunk.toString();
        while (buffer.includes("\r\n")) {
          const end = buffer.indexOf("\r\n"), line = buffer.slice(0, end); buffer = buffer.slice(end + 2);
          if (data) {
            if (line !== ".") { content += `${line}\r\n`; continue; }
            messages.push(content); content = ""; data = false;
            if (loseResponse) { socket.destroy(); return; }
            socket.write("250 queued\r\n"); continue;
          }
          if (line.startsWith("EHLO")) socket.write("250-smtp.example.test\r\n250 AUTH PLAIN\r\n");
          else if (line.startsWith("AUTH")) socket.write("235 authenticated\r\n");
          else if (line === "DATA") { data = true; socket.write("354 send data\r\n"); }
          else if (line === "QUIT") socket.end("221 bye\r\n");
          else socket.write("250 ok\r\n");
        }
      });
    });
    await new Promise(resolve => smtp.listen(0, "127.0.0.1", resolve));
    const transport = opts => {
      options.push(opts);
      return nodemailer.createTransport({ ...opts, host: "127.0.0.1", port: smtp.address().port,
        tls: { ...opts.tls, ca: cert } });
    };
    db = await createPostgresTestDatabase("mail_migration");
    store = await new PostgresWorkbenchStateStore(db.pool, { spaceId: db.defaultSpaceId }).initialize();
    credentials = new EnvironmentCredentialProvider({ storePath: join(directory, "credentials.json") });
    service = createMailService({ credentials, store, transport, lookupImpl });
    access = new AccountAccessControl({ accounts: db.accounts,
      store: new PostgresAccessStore(db.pool, { spaceId: db.defaultSpaceId }),
      publicBaseUrl: "https://workbench.test", oidc: { secureCookies: true } });
    for (const name of ["alice", "bob"]) {
      const user = await db.accounts.resolveIdentity({ issuer: "https://mail.fixture", subject: name });
      const actor = await db.accounts.createSession(user.id, { activeSpaceId: (await db.accounts.personalSpace(user.id)).id });
      actor.principal = await access.authenticateRequest({ headers: { authorization: `Bearer ${actor.token}` } });
      if (name === "alice") alice = actor; else bob = actor;
    }
    const handle = createMailHttpHandler({ service, afterSave() {
      if (policySaveFails) throw new Error("fixture policy disk unavailable");
    } });
    server = createServer(async (req, res) => {
      try {
        req.zionPrincipal = await access.authorizeRuntimeRequest(req);
        if (!await handle(req, res, new URL(req.url, "http://fixture"))) { res.writeHead(404); res.end(); }
      } catch (error) {
        res.writeHead(error.statusCode || 500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: error.message, code: error.code }));
      }
    });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${server.address().port}`;
  }, 30000);
  afterAll(async () => {
    if (server) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    for (const socket of connections) socket.destroy();
    if (smtp) await new Promise(resolve => smtp.close(resolve));
    await db?.close();
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  it("isolates account configuration, masks secrets and persists them outside browser state", async () => {
    expect((await request(null)).status).toBe(401);
    const saved = await request(alice, "PUT", config);
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({ revision: 1, passwordConfigured: true });
    expect(JSON.stringify(saved.body)).not.toContain(config.smtpPassword);
    expect(saved.headers.get("cache-control")).toBe("no-store");
    expect((await request(bob)).body).toMatchObject({ revision: 0, configured: false, passwordConfigured: false });
    expect(statSync(join(directory, "credentials.json")).mode & 0o777).toBe(0o600);
    const reloaded = createMailService({ credentials: new EnvironmentCredentialProvider({
      storePath: join(directory, "credentials.json") }), store });
    expect(await reloaded.get({ principal: alice.principal })).toMatchObject({ revision: 1, passwordConfigured: true });
    const kv = await db.pool.query("SELECT value_json FROM runtime_workbench_kv");
    expect(JSON.stringify(kv.rows)).not.toContain(config.smtpPassword);
  });
  it("refuses stale saves, cross-origin cookie writes and invalid settings without clearing the password", async () => {
    expect((await request(alice, "PUT", config)).status).toBe(409);
    expect((await request(alice, "PUT", { ...config, revision: 1, smtpUseTls: false })).status).toBe(422);
    const cookie = { cookie: `${access.sessionCookie}=${alice.token}`, origin: "https://attacker.test" };
    expect((await request(null, "PUT", { revision: 1 }, cookie)).status).toBe(403);
    expect((await request(alice, "PUT", { revision: 1, fromName: "Updated" })).body)
      .toMatchObject({ revision: 2, passwordConfigured: true });
  });
  it("sends MIME through verified TLS with no device, then replays the persisted result without sending again", async () => {
    const call = invocation("success"), count = messages.length;
    expect(await service.send(call, signal())).toMatchObject({ ok: true });
    expect(messages.length).toBe(count + 1);
    expect(messages.at(-1)).toContain("Content-Disposition: attachment; filename=evidence.txt");
    expect(options.at(-1)).toMatchObject({ host: "93.184.216.34", requireTLS: true,
      tls: { servername: "smtp.example.test", rejectUnauthorized: true }, disableFileAccess: true, disableUrlAccess: true });
    expect(await service.send(call, signal())).toMatchObject({ ok: true });
    expect(messages.length).toBe(count + 1);
    await expect(service.send({ ...call, invocationId: "extra" }, signal())).rejects.toMatchObject({ code: "mail_quota_exceeded" });
  });
  it("checks BCC policy, private DNS and attachment bounds before contacting SMTP", async () => {
    const call = invocation("denied"), count = messages.length;
    call.toolCall.arguments.bcc = ["outsider@example.test"];
    await expect(service.send(call, signal())).rejects.toMatchObject({ code: "mail_recipient_denied" });
    const privateService = createMailService({ credentials, store, lookupImpl: async () => [{ address: "127.0.0.1" }] });
    await expect(privateService.send(invocation("private"), signal())).rejects.toMatchObject({ code: "smtp_public_host_required" });
    const attachment = invocation("attachment"); attachment.toolCall.arguments.attachments[0].filename = "../secret";
    await expect(service.send(attachment, signal())).rejects.toMatchObject({ code: "invalid_mail_attachment" });
    expect(messages.length).toBe(count);
  });
  it("reserves quota atomically for concurrent sends with different invocation IDs", async () => {
    const call = invocation("concurrent"), count = messages.length;
    const values = await Promise.allSettled([service.send(call, signal()),
      service.send({ ...call, invocationId: "concurrent:other" }, signal())]);
    expect(values.filter(v => v.status === "fulfilled" && v.value.ok)).toHaveLength(1);
    expect(messages.length).toBe(count + 1);
  });
  it("does not retry a DATA exchange whose response was lost, including after service reconstruction", async () => {
    loseResponse = true;
    const call = invocation("unknown"), count = messages.length;
    expect(await service.send(call, signal())).toMatchObject({ failureCode: "execution_outcome_unknown", retryable: false });
    const restarted = createMailService({ credentials, store });
    expect(await restarted.send(call, signal())).toMatchObject({ failureCode: "execution_outcome_unknown", retryable: false });
    expect(messages.length).toBe(count + 1);
    loseResponse = false;
  });
  it("reports committed configuration when policy saving fails and permits a revision-correct retry", async () => {
    const current = (await request(alice)).body;
    policySaveFails = true;
    let partial;
    try { partial = await request(alice, "PUT", { revision: current.revision, fromName: "Saved config" }); }
    finally { policySaveFails = false; }
    expect(partial).toMatchObject({ status: 200, body: {
      revision: current.revision + 1, policyUpdated: false, fromName: "Saved config"
    } });
    expect(partial.body.warning).toContain("已保存");
    expect((await request(alice, "PUT", { revision: partial.body.revision })).body)
      .toMatchObject({ revision: current.revision + 2, policyUpdated: true });
  });
  it("delivers a recovered completed Run through the real postprocessor and never resends its receipt", async () => {
    const runs = new PostgresRunStore(db.pool, { spaceId: db.nextSpaceId() });
    const broker = new RuntimeToolBroker({
      receipts: runs, mailService: service,
      localTools: { listTools: async () => [], invoke: async () => { throw new Error("No local service"); } }
    });
    const policy = invocation("notification").policy;
    const profile = { id: "interactive.default", policy, metadata: {
      mail: { defaultRecipient: "reader@example.test", notifyAlways: false }
    } };
    const management = createMailManagementPluginService({
      interactionProfiles: { get: () => profile }, mailService: service, getBroker: () => broker
    });
    let processor, tool, processed;
    const state = new Map(), errors = [], before = messages.length;
    const registration = activateRuntimePlugin({
      config: { mailService: management },
      state: { namespace: () => ({ get: key => state.get(key), set: (key, value) => state.set(key, value),
        entries: () => [...state.entries()] }) },
      tools: { registerTool(value) { tool = value; return { dispose() {} }; } },
      runs: { registerPostProcessor(value) { processor = value; return { dispose() {} }; } }
    });
    await tool.invoke({ action: "set_notify_once_for_session", session_id: "notify-session" });
    const executor = createAgentExecutor({ runs, tools: broker,
      engine: { id: "notification-fixture", async *streamTurn() {
        yield { type: "message.delta", delta: "notification fixture completed" };
      } }
    });
    const principal = { version: 1, kind: "user", userId: alice.principal.user.id, spaceId: runs.spaceId };
    const handle = await executor.execute({ sessionId: "notify-session", principal, policy,
      interactionProfileId: profile.id, messages: [{ role: "user", content: "notification fixture" }] });
    expect((await handle.completion).status).toBe("completed");
    const runtime = createRuntimeServer({ runs, executor,
      runPostProcessors: [{ ...processor, async process(run) { processed = run; await processor.process(run); } }],
      onPostProcessorError: error => errors.push(error)
    });
    try {
      await runtime.start();
      await vi.waitFor(async () => expect((await runs.completionTaskState(handle.runId, handle.attemptId)).status).toBe("completed"),
        { timeout: 10000 });
      expect(errors).toEqual([]);
      expect(messages.length).toBe(before + 1);
      expect(messages.at(-1)).toContain("notification fixture completed");
      expect(state.get("interactive.default.notifyOnce.notify-session")).toBeNull();
      expect(await management.notifyRun(processed, true)).toBe(true);
      expect(messages.length).toBe(before + 1);
      expect(await management.notifyRun({ ...processed, policy: { ...policy, allowedRecipients: [] } }, true)).toBe(false);
      expect(messages.length).toBe(before + 1);
    } finally { registration.dispose(); await runtime.close(); }
  }, 15000);
});
