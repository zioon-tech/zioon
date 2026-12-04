export function fixturePlugin() {
  const manifest = {
    name: "test.notes", version: "0.0.1", description: "Manage Markdown notes.",
    author: "Test", license: "MIT",
    zion: {
      id: "test.notes", name: "Notes", version: "0.0.1",
      entries: { ui: "./main.js", runtime: "./runtime.js" },
      presentation: {
        displayName: { "zh-CN": "笔记", "en-US": "Notes" },
        description: { "zh-CN": "管理 Markdown 笔记。", "en-US": "Manage Markdown notes." },
        icon: "database", category: "ai",
        features: { "zh-CN": ["浏览笔记", "编辑笔记"], "en-US": ["Browse notes", "Edit notes"] },
        permissions: [{ id: "local-files", label: { "zh-CN": "本地文件", "en-US": "Local files" } }],
        entrypoints: [{ title: { "zh-CN": "打开笔记", "en-US": "Open Notes" }, command: "notes.openPanel" }]
      },
      contributes: {
        commands: ["notes.openPanel", "notes.create", "notes.rememberSelection"]
          .map(id => ({ id, title: id, category: "Notes" })),
        styles: ["./styles.css"]
      }
    }
  };
  return { id: manifest.zion.id, name: manifest.zion.name, version: manifest.version,
    description: manifest.description, author: manifest.author, license: manifest.license,
    path: "/extensions/test.notes", enabled: true, state: "active", manifest };
}
