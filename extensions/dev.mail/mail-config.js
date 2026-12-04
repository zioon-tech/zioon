import { loadMailSettings, saveMailSettings, hasLegacyMailSettings,
  legacyMailSnapshot, readLegacyMailSettings } from "./mail-settings-store.js";

export function installMailConfigPanel() {
  const root = document.createElement("dialog");
  root.id = "zion-mail-config-root";
  Object.assign(root.style, { width: "min(460px, calc(100vw - 48px))", maxHeight: "80vh",
    overflow: "auto", color: "var(--fg)", background: "var(--panel)", border: "1px solid var(--border)",
    borderRadius: "8px", padding: "20px", font: "13px/1.5 var(--font-family, system-ui)" });
  const title = document.createElement("h2");
  title.textContent = "邮件设置";
  Object.assign(title.style, { fontSize: "16px", margin: "0 0 8px" });
  const note = document.createElement("p");
  note.textContent = "由 Zioon 发送邮件，无需保持设备在线。保存的收件人用于任务发信授权；会话通知默认关闭。";
  const form = document.createElement("form");
  Object.assign(form.style, { display: "grid", gap: "12px" });
  const inputs = {};
  for (const [key, label, type] of [
    ["smtpHost", "SMTP 服务器", "text"], ["smtpPort", "端口（465 / 587）", "number"],
    ["smtpUsername", "用户名", "text"], ["smtpPassword", "应用专用密码", "password"],
    ["fromEmail", "发件人邮箱", "email"], ["fromName", "发件人名称", "text"],
    ["recipients", "授权收件人（逗号或换行分隔）", "textarea"],
    ["defaultRecipient", "默认收件人（留空使用第一项）", "email"],
    ["notifyAlways", "任务结束后发送邮件通知", "checkbox"]
  ]) {
    const field = document.createElement("label"), caption = document.createElement("span");
    caption.textContent = label;
    Object.assign(field.style, { display: "grid", gap: "4px" });
    const input = document.createElement(type === "textarea" ? "textarea" : "input");
    if (type !== "textarea") input.type = type;
    if (type === "password") input.autocomplete = "new-password";
    if (type === "number") { input.min = "1"; input.max = "65535"; }
    if (type === "textarea") input.rows = 3;
    Object.assign(input.style, { boxSizing: "border-box", width: type === "checkbox" ? "auto" : "100%",
      padding: "6px 8px", border: "1px solid var(--border)", borderRadius: "4px",
      background: "var(--bg, var(--panel))", color: "var(--fg)", font: "inherit" });
    field.append(caption, input); form.append(field); inputs[key] = input;
  }
  const tls = document.createElement("p");
  tls.textContent = "连接使用 TLS；密码留空时保留已保存的密码。";
  const status = document.createElement("div"); status.setAttribute("role", "status");
  status.style.whiteSpace = "pre-wrap";
  const actions = document.createElement("div");
  Object.assign(actions.style, { display: "flex", gap: "8px", justifyContent: "flex-end" });
  const migrate = document.createElement("button"), save = document.createElement("button"), close = document.createElement("button");
  migrate.type = close.type = "button"; save.type = "submit";
  migrate.textContent = "读取旧配置"; save.textContent = "保存"; close.textContent = "关闭";
  for (const button of [migrate, close, save]) {
    Object.assign(button.style, { padding: "6px 12px", borderRadius: "4px", border: "1px solid var(--border)",
      background: "var(--panel)", color: "var(--fg)", cursor: "pointer" });
  }
  actions.append(migrate, close, save); form.append(tls, status, actions); root.append(title, note, form);
  document.body.append(root);
  let revision = null, legacySnapshot = null, generation = 0, disposed = false;
  function fill(value) {
    for (const [key, input] of Object.entries(inputs)) {
      if (input.type === "checkbox") input.checked = value[key] === true;
      else input.value = key === "recipients" ? (value.recipients || []).join("\n") : value[key] ?? "";
    }
    inputs.smtpPassword.placeholder = value.passwordConfigured ? "已保存；留空保留" : "应用专用密码";
  }
  function clear() {
    generation++; revision = null; legacySnapshot = null; fill({});
    save.disabled = migrate.disabled = true;
  }
  function changedAccount() { clear(); root.close(); }
  globalThis.addEventListener("zion-account-changed", changedAccount);
  root.addEventListener("close", clear);
  close.addEventListener("click", () => root.close());
  migrate.addEventListener("click", () => {
    legacySnapshot = legacyMailSnapshot();
    fill(readLegacyMailSettings(legacySnapshot));
    status.textContent = "已读取此浏览器的旧配置。请检查内容后保存；保存成功前保留原数据。";
  });
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (revision === null || save.disabled) return;
    const attempt = generation;
    save.disabled = migrate.disabled = true; status.textContent = "保存中…";
    try {
      const draft = { revision, smtpUseTls: true };
      for (const [key, input] of Object.entries(inputs)) {
        if (key === "smtpPassword" && !input.value) continue;
        draft[key] = input.type === "checkbox" ? input.checked : key === "recipients"
          ? input.value.split(/[\n,;]/).map(v => v.trim()).filter(Boolean) : input.value;
      }
      const value = await saveMailSettings(draft, { legacySnapshot });
      if (disposed || generation !== attempt) return;
      revision = value.revision;
      if (value.policyUpdated !== false) legacySnapshot = null;
      fill(value);
      migrate.hidden = !hasLegacyMailSettings(); status.textContent = value.warning || "已保存。";
    } catch (error) {
      if (generation === attempt) status.textContent = error.message;
    } finally { if (generation === attempt) save.disabled = migrate.disabled = false; }
  });
  return {
    async open() {
      clear(); const attempt = generation;
      if (!root.open) root.showModal();
      status.textContent = "读取配置中…"; migrate.hidden = !hasLegacyMailSettings();
      try {
        const value = await loadMailSettings();
        if (disposed || attempt !== generation) return;
        revision = value.revision; fill(value); save.disabled = migrate.disabled = false;
        status.textContent = hasLegacyMailSettings() ? "发现旧浏览器配置，可手动读取并迁移。" : "";
      } catch (error) { if (attempt === generation) status.textContent = error.message; }
    },
    close() { root.close(); },
    dispose() { disposed = true; clear(); globalThis.removeEventListener("zion-account-changed", changedAccount); root.remove(); }
  };
}
