export function registerMailSettings() {
  return window.zion?.settings?.registerPage?.({
    id: "services.mail", title: "邮件", category: "services", order: 20, pluginId: "dev.mail",
    description: "管理账户的 SMTP 发信、授权收件人和任务结束通知。",
    keywords: ["smtp", "email", "recipient", "notification", "邮件"],
    sections: [{ id: "mail.account", title: "账户邮件", settings: [{
      id: "mail.panel.open", label: "邮件设置", kind: "action", scope: "application",
      description: "由 Zioon 保存配置并发送邮件，无需安装或启动本地邮件服务。",
      actionLabel: "打开设置", run: () => window.zion.commands.executeCommand("tools.openMailConfig")
    }] }]
  });
}
