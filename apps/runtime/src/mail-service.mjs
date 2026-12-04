import { createHash } from "node:crypto";
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import nodemailer from "nodemailer";
import { readJson, json } from "./access-control.mjs";

const fail = (statusCode, code, message = code) => Object.assign(new Error(message), { statusCode, code });
const hash = value => createHash("sha256").update(value).digest("hex");
const defaults = Object.freeze({
  revision: 0, smtpHost: "", smtpPort: 587, smtpUsername: "", smtpPassword: "",
  smtpUseTls: true, fromEmail: "", fromName: "Zioon", recipients: [], defaultRecipient: "", notifyAlways: false
});
const email = value => typeof value === "string" && value.length <= 254
  && /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value);
const addresses = value => {
  if (!Array.isArray(value) || value.length > 100 || value.some(v => !email(v)))
    throw fail(422, "invalid_recipients", "请输入有效的邮箱地址，最多 100 个。");
  return [...new Set(value.map(v => v.toLowerCase()))];
};
const blocked = new BlockList();
for (const [ip, prefix] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10],
  ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24],
  ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) blocked.addSubnet(ip, prefix, "ipv4");
blocked.addSubnet("2000::", 3, "ipv6");
function publicAddress(address) {
  const version = isIP(address);
  return version === 4 ? !blocked.check(address, "ipv4")
    : version === 6 && blocked.check(address, "ipv6");
}

export function assertMailPolicy(args, policy) {
  if (policy?.preset !== "trusted-automation" || !policy.allowedTools?.includes("sendMail")
    || !(Number(policy.maxMailPerRun) > 0)) throw fail(403, "mail_policy_denied");
  const to = addresses(args?.to);
  const recipients = [...to, ...addresses(args?.cc || []), ...addresses(args?.bcc || [])];
  const allowed = new Set((policy.allowedRecipients || []).map(v => String(v).toLowerCase()));
  if (!to.length || !allowed.has("*") && recipients.some(v => !allowed.has(v)))
    throw fail(403, "mail_recipient_denied", "收件人不在本次任务的授权范围内。");
}

function identity(context) {
  const principal = context?.principal;
  const userId = principal?.kind === "account" ? principal.user?.id : principal?.userId;
  if (!userId || principal.contentScope || principal.space?.kind === "team")
    throw fail(403, "personal_mail_required", "请在个人账户中配置和使用邮件。");
  return hash(String(userId));
}
function normalize(input, previous) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw fail(400, "invalid_mail_config");
  const value = { ...previous };
  for (const name of ["smtpHost", "smtpUsername", "fromEmail", "fromName", "defaultRecipient"]) {
    if (input[name] !== undefined) {
      if (typeof input[name] !== "string" || input[name].length > 254 || /[\0\r\n]/.test(input[name]))
        throw fail(422, "invalid_mail_config", `Invalid ${name}`);
      value[name] = input[name].trim();
    }
  }
  if (value.smtpHost && !/^(?=.{1,253}$)[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?$/.test(value.smtpHost))
    throw fail(422, "invalid_smtp_host");
  if (input.smtpPassword !== undefined) {
    if (typeof input.smtpPassword !== "string" || input.smtpPassword.length > 4096 || /[\0\r\n]/.test(input.smtpPassword))
      throw fail(422, "invalid_smtp_password");
    value.smtpPassword = input.smtpPassword;
  }
  value.smtpPort = Number(input.smtpPort ?? previous.smtpPort);
  if (!Number.isInteger(value.smtpPort) || value.smtpPort < 1 || value.smtpPort > 65535) throw fail(422, "invalid_smtp_port");
  if (input.smtpUseTls !== undefined) value.smtpUseTls = input.smtpUseTls !== false;
  // Disabling TLS previously enabled plaintext credentials. Runtime mail always
  // requires verified TLS (implicit on 465, STARTTLS on other ports).
  if (!value.smtpUseTls) throw fail(422, "smtp_tls_required", "邮件需要 TLS：465 使用隐式 TLS，其余端口使用 STARTTLS。");
  if (value.fromEmail && !email(value.fromEmail)) throw fail(422, "invalid_from_email");
  if (input.recipients !== undefined) value.recipients = addresses(input.recipients);
  value.defaultRecipient = value.defaultRecipient.toLowerCase() || value.recipients[0] || "";
  if (value.defaultRecipient && !value.recipients.includes(value.defaultRecipient))
    throw fail(422, "invalid_default_recipient");
  if (input.notifyAlways !== undefined) value.notifyAlways = input.notifyAlways === true;
  return value;
}
function publicConfig(value) {
  const { smtpPassword, ...visible } = value;
  return { ...visible, passwordConfigured: !!smtpPassword, configured: !!(value.smtpHost && value.fromEmail) };
}

/** Application mail, independent of device connectivity and device Providers. */
export function createMailService({ credentials, store, lookupImpl = lookup, transport = nodemailer.createTransport }) {
  const queue = new Map();
  const ref = context => `mail.account.${identity(context)}`;
  async function load(context) {
    const lease = await credentials.acquire({ ref: ref(context) });
    try { return lease ? { ...defaults, ...JSON.parse(lease.headers["x-mail-config"]) } : { ...defaults }; }
    finally { lease?.release(); }
  }
  return Object.freeze({
    async get(context) { return publicConfig(await load(context)); },
    async save(context, input) {
      if (context?.principal?.kind !== "account") throw fail(403, "mail_settings_require_user");
      const key = ref(context), prior = queue.get(key) || Promise.resolve();
      const operation = prior.catch(() => {}).then(async () => {
        const current = await load(context);
        if (!Number.isSafeInteger(input?.revision) || input.revision !== current.revision)
          throw fail(409, "mail_revision_conflict", "邮件配置已变化，请重新打开后保存。");
        const next = { ...normalize(input, current), revision: current.revision + 1 };
        credentials.set(key, { value: JSON.stringify(next), header: "x-mail-config", prefix: "" });
        return publicConfig(next);
      });
      queue.set(key, operation);
      try { return await operation; } finally { if (queue.get(key) === operation) queue.delete(key); }
    },
    async send(invocation, signal) {
      const args = invocation.toolCall.arguments || {}, policy = invocation.policy;
      assertMailPolicy(args, policy);
      const account = identity(invocation);
      const config = await load(invocation);
      if (!config.smtpHost || !config.fromEmail) throw fail(409, "mail_not_configured", "请先在邮件设置中保存 SMTP 配置。");
      if (typeof args.subject !== "string" || !args.subject.trim() || args.subject.length > 998 || /[\r\n\0]/.test(args.subject)
        || typeof args.body !== "string" || !args.body || Buffer.byteLength(args.body) > 1024 * 1024)
        throw fail(422, "invalid_mail_content");
      let size = 0;
      if (args.attachments !== undefined && (!Array.isArray(args.attachments) || args.attachments.length > 10))
        throw fail(422, "invalid_mail_attachments");
      const attachments = (args.attachments || []).map(item => {
        if (!item || typeof item.filename !== "string" || !item.filename || item.filename.length > 255
          || /[\\/\r\n\0]/.test(item.filename) || typeof item.content !== "string"
          || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(item.content)
          || item.content.length > 7 * 1024 * 1024
          || item.content_type && !/^[\w.+-]+\/[\w.+-]+$/.test(item.content_type))
          throw fail(422, "invalid_mail_attachment");
        const content = Buffer.from(item.content, "base64");
        size += content.length;
        if (size > 5 * 1024 * 1024) throw fail(413, "mail_attachments_too_large");
        return { filename: item.filename, content, contentType: item.content_type };
      });
      const key = `runtime.plugins.dev.mail.private.receipts.${account}.${hash(String(invocation.runId))}`;
      const fingerprint = hash(JSON.stringify(args));
      const old = await store.readKV(key);
      const entries = old?.value || {};
      const id = hash(String(invocation.invocationId));
      if (entries[id]) {
        if (entries[id].fingerprint !== fingerprint) throw fail(409, "mail_invocation_conflict");
        return entries[id].result || { ok: false, content: "上次投递结果未知，请核实后再发送。",
          failureCode: "execution_outcome_unknown", retryable: false };
      }
      if (Object.keys(entries).length >= Math.min(100, Number(policy.maxMailPerRun))) throw fail(403, "mail_quota_exceeded");
      signal.throwIfCancelled();
      const hosts = await lookupImpl(config.smtpHost, { all: true, verbatim: true });
      if (!hosts.length || hosts.some(host => !publicAddress(host.address)))
        throw fail(422, "smtp_public_host_required", "Runtime 邮件需要可公开访问的 SMTP 服务器。");
      signal.throwIfCancelled();
      const sender = transport({
        host: hosts[0].address, port: config.smtpPort, secure: config.smtpPort === 465, requireTLS: true,
        tls: { servername: config.smtpHost, rejectUnauthorized: true },
        ...(config.smtpUsername ? { auth: { user: config.smtpUsername, pass: config.smtpPassword } } : {}),
        connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 30000,
        disableFileAccess: true, disableUrlAccess: true
      });
      const reserved = { ...entries, [id]: { fingerprint, status: "sending" } };
      // Persist intent before SMTP. A crash or lost response never auto-resends.
      try { await store.writeKV(key, reserved, { expectedValue: old?.value ?? null }); }
      catch (error) { sender.close(); throw error; }
      const cancel = signal.onCancel(() => sender.close());
      let result;
      try {
        signal.throwIfCancelled();
        const sent = await sender.sendMail({
          from: { name: config.fromName, address: config.fromEmail }, to: addresses(args.to),
          cc: addresses(args.cc || []), bcc: addresses(args.bcc || []),
          subject: args.subject, [args.html ? "html" : "text"]: args.body, attachments,
          messageId: `<${hash(`${account}:${invocation.runId}:${invocation.invocationId}`)}@zioon.invalid>`,
          disableFileAccess: true, disableUrlAccess: true
        });
        result = { ok: !(sent.rejected?.length), content: JSON.stringify({
          accepted: sent.accepted || [], rejected: sent.rejected || [], messageId: sent.messageId
        }), ...(sent.rejected?.length ? { failureCode: "mail_partially_rejected", retryable: false } : {}) };
      } catch {
        // SMTP errors may contain credentials or may arrive after DATA accepted.
        result = { ok: false, content: "SMTP 投递未确认，请检查邮箱或服务商记录后再决定是否重发。",
          failureCode: "execution_outcome_unknown", retryable: false };
      } finally { cancel.dispose(); sender.close(); }
      await store.withKVTransaction(async tx => {
        const current = await tx.readKV(key);
        await tx.writeKV(key, { ...current.value, [id]: { fingerprint, result } }, { expectedValue: current.value });
      });
      return result;
    }
  });
}

export function createMailHttpHandler({ service, afterSave }) {
  return async (request, response, url) => {
    if (url.pathname !== "/v1/mail/config") return false;
    try {
      const context = { principal: request.zionPrincipal };
      if (context.principal?.kind !== "account") throw fail(401, "account_required");
      if (request.method === "GET") json(response, 200, await service.get(context), { "cache-control": "no-store" });
      else if (request.method === "PUT") {
        const value = await service.save(context, await readJson(request));
        // Configuration has committed at this point. Report its new revision
        // even if the separate task policy store cannot be updated yet.
        let policyUpdated = true;
        try { await afterSave?.(value, context); }
        catch { policyUpdated = false; }
        json(response, 200, { ...value, policyUpdated,
          ...(!policyUpdated ? { warning: "邮件配置已保存，任务发信授权尚未同步。请再次保存以重试；旧浏览器配置仍保留。" } : {})
        }, { "cache-control": "no-store" });
      } else throw fail(405, "method_not_allowed");
    } catch (error) {
      json(response, error.statusCode || 500, { error: error.statusCode ? error.message : "邮件配置保存失败。", code: error.code });
    }
    return true;
  };
}
