import { installMailConfigPanel } from "./mail-config.js";
import { registerMailSettings } from "./settings.js";
import { mailManageToolDefinition } from "./mail-runtime-shared.js";

export async function activate(ctx) {
  const zion = window.zion;
  const i18n = zion.i18n?.registerNamespace?.("dev.mail", {
    "zh-CN": { "cmd.openConfig": "打开邮件设置", "cmd.closeConfig": "关闭邮件设置", "category.mail": "邮件" },
    "en-US": { "cmd.openConfig": "Mail Settings", "cmd.closeConfig": "Close Mail Settings", "category.mail": "Mail" }
  });
  if (i18n) ctx.subscriptions.push(i18n);
  const panel = installMailConfigPanel();
  ctx.subscriptions.push(panel,
    zion.commands.registerCommand("tools.openMailConfig", () => panel.open()),
    zion.commands.registerCommand("tools.closeMailConfig", () => panel.close()));
  const settings = registerMailSettings();
  if (settings?.dispose) ctx.subscriptions.push(settings);
  const button = zion.editorHeaderMenu?.register?.({
    id: "dev.mail.button", title: "邮件设置", section: "Extensions", order: 40,
    onClick: () => panel.open()
  });
  if (button) ctx.subscriptions.push(button);

  const definition = mailManageToolDefinition();
  const tools = zion.state.get("chat.tools") || [];
  if (!tools.some(tool => tool.function?.name === definition.name)) {
    zion.state.set("chat.tools", [...tools, { type: "function", function: {
      name: definition.name, description: definition.description, parameters: definition.inputSchema
    } }]);
  }
  // Model tool execution and notifications use the Runtime's accepted task
  // policy and durable receipts; a browser handler cannot bypass that path.
  const handlers = { ...zion.state.get("chat.toolHandlers") };
  for (const name of ["mailManage", "sendMail"]) {
    handlers[name] = async () => {
      throw new Error("邮件工具由 Zioon Runtime 执行，请连接 Runtime 后重试。");
    };
  }
  zion.state.set("chat.toolHandlers", handlers);
}
