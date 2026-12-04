import { workbenchStorage as localStorage } from "../../src/runtime/workbench-space.ts";
import { currentAccountSession } from "../../packages/account-ui/src/client";
import { readWorkbenchRuntimeConfig } from "../../src/runtime/workbench-runtime-config.ts";

export const MAIL_SETTINGS_DEFAULTS = Object.freeze({
  revision: 0, smtpHost: "", smtpPort: 587, smtpUsername: "", smtpUseTls: true,
  fromEmail: "", fromName: "Zioon", recipients: [], defaultRecipient: "", notifyAlways: false,
  configured: false, passwordConfigured: false
});
const legacyKeys = ["zion.mail.config", "zion.mail.smtp.host", "zion.mail.smtp.port",
  "zion.mail.smtp.username", "zion.mail.smtp.password", "zion.mail.smtp.useTls",
  "zion.mail.fromEmail", "zion.mail.fromName", "zion.mail.recipients",
  "zion.mail.defaultRecipient", "zion.mail.notifyAlways", "zion.mail.debug", "zion.mail.baseUrl"];
let cache = null;
function scope() {
  const account = currentAccountSession();
  if (!account?.user?.id || account.space?.kind === "team") throw new Error("请在个人账户中打开邮件设置。");
  const { baseUrl } = readWorkbenchRuntimeConfig({ storage: localStorage });
  if (new URL(baseUrl, location.href).origin !== location.origin) throw new Error("请从已登录的 Workbench 打开邮件设置。");
  return { baseUrl, key: `${baseUrl}:${account.user.id}:${account.space.id}:${account.sessionId}` };
}
async function request(pinned, method = "GET", body) {
  const response = await fetch(`${pinned.baseUrl}/v1/mail/config`, {
    method, credentials: "include", headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000)
  });
  const value = await response.json();
  if (scope().key !== pinned.key) throw new Error("账号已变化，请重新打开邮件设置。");
  if (!response.ok) throw new Error(value.error || `HTTP ${response.status}`);
  cache = { key: pinned.key, value };
  return value;
}
export async function loadMailSettings() { return request(scope()); }
export function getMailSettings() {
  const pinned = scope();
  return cache?.key === pinned.key ? { ...cache.value } : { ...MAIL_SETTINGS_DEFAULTS };
}
export function legacyMailSnapshot() {
  return Object.fromEntries(legacyKeys.map(key => [key, localStorage.getItem(key)]));
}
export function hasLegacyMailSettings() {
  const snapshot = legacyMailSnapshot();
  return !!(snapshot["zion.mail.smtp.host"] || snapshot["zion.mail.config"]);
}
export function readLegacyMailSettings(snapshot = legacyMailSnapshot()) {
  let legacy = {};
  try { legacy = JSON.parse(snapshot["zion.mail.config"] || "{}"); } catch {}
  let recipients = legacy.to || [];
  try { recipients = JSON.parse(snapshot["zion.mail.recipients"] || JSON.stringify(recipients)); } catch {}
  const str = (key, fallback = "") => snapshot[key] ?? fallback;
  return {
    smtpHost: str("zion.mail.smtp.host", legacy.host || ""),
    smtpPort: str("zion.mail.smtp.port", legacy.port || 587),
    smtpUsername: str("zion.mail.smtp.username", legacy.user || ""),
    smtpPassword: str("zion.mail.smtp.password", legacy.pass || ""),
    smtpUseTls: true,
    fromEmail: str("zion.mail.fromEmail", legacy.from || ""),
    fromName: str("zion.mail.fromName", "Zioon"),
    recipients: Array.isArray(recipients) ? recipients : [],
    defaultRecipient: str("zion.mail.defaultRecipient", ""),
    // Migration never silently enables external notifications.
    notifyAlways: false
  };
}
export async function saveMailSettings(draft, { legacySnapshot = null } = {}) {
  const pinned = scope();
  const saved = await request(pinned, "PUT", draft);
  if (legacySnapshot && saved.policyUpdated !== false) {
    for (const key of legacyKeys) {
      if (localStorage.getItem(key) === legacySnapshot[key]) localStorage.removeItem(key);
    }
  }
  return saved;
}
