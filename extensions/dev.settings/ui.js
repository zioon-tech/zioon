// Old extensions can still open settings through this entry. All active
// configuration now lives in the core settings panel.
export function mountSettingsViewInto(container) {
  const root = document.createElement("div");
  Object.assign(root.style, { padding: "16px", color: "var(--fg)" });
  const text = document.createElement("p");
  text.textContent = "服务地址已由账户连接统一管理。设备在设备面板管理，插件和邮件在设置中管理。";
  const button = document.createElement("button");
  button.textContent = "打开设置";
  button.addEventListener("click", () => window.zion?.commands?.executeCommand?.("settings.open"));
  root.append(text, button); container.append(root);
  return { dispose() { root.remove(); } };
}
