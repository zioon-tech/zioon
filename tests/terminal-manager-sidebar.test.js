import { afterEach, describe, expect, it, vi } from "vitest";
import { mountTerminalManagerSidebarViewInto } from "../extensions/dev.terminal-manager/session-tools.js";

function setup({ connected = true } = {}) {
  const values = new Map([["runtime.mode", "runtime"], ["runtime.baseUrl", "https://runtime.test"]]);
  const listeners = new Map();
  window.zion = {
    state: {
      get: key => values.get(key),
      set(key, value) {
        values.set(key, value);
        for (const callback of listeners.get(key) || []) callback(value);
      },
      onDidChange(key, callback) {
        if (!listeners.has(key)) listeners.set(key, new Set());
        listeners.get(key).add(callback);
        return { dispose: () => listeners.get(key).delete(callback) };
      }
    },
    i18n: { t: key => key },
    events: { on: () => ({ dispose() {} }) },
    commands: { executeCommand: vi.fn() }
  };
  const devices = Array.from({ length: 13 }, (_, i) => ({
    nodeId: `node_${i}`, label: `ADC Mac ${i}`, platform: "darwin", online: true,
    roots: [{ rootId: "root_a", path: "/workspace", writable: true },
      ...(i === 0 ? [{ rootId: "root_b", path: "/other", writable: true }] : [])]
  }));
  vi.stubGlobal("fetch", vi.fn(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/commands")) return Response.json({ result: {
      connected, serviceOrigin: "https://adc.test", accountId: "alice", generation: 1, devices
    } });
    if (path === "/v1/execution-resources") return Response.json({ resources: [] });
    if (path.endsWith("/machines")) return Response.json({ machines: [
      { id: "machine:local", name: "Cloud workspace", kind: "local", managed: true,
        nodeId: "managed:cloud", status: "ready", workspaceState: "paused" },
      { id: "machine:ssh:old", name: "Old Connector", kind: "ssh" }
    ] });
    if (path.endsWith("/sessions")) return Response.json({ sessions: [
      { id: "cloud-1", type: "local", cwd: "/workspace/project", active: true },
      { id: "cloud-2", type: "local", cwd: "/workspace/project", active: false },
      ...Array.from({ length: 210 }, (_, i) => ({
        id: `old-${i}`, type: "local", nodeId: "node:old", cwd: "/old", active: true
      }))
    ], nodes: [{ nodeId: "node:old", label: "Old Connector", status: "online" }] });
    throw new Error(`Unexpected request ${path}`);
  }));
  const container = document.createElement("div");
  document.body.appendChild(container);
  const mounted = mountTerminalManagerSidebarViewInto(container);
  return { container, mounted, values };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.zion;
  document.body.replaceChildren();
});

describe("terminal manager sidebar", () => {
  it("replaces the old machine inventory while retaining cloud terminal grouping and saved records", async () => {
    const { container, mounted, values } = setup();
    try {
      await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-summary")?.textContent)
        .toBe("14 台机器 · 2 个终端"));
      expect(container.querySelectorAll('[data-kind="machine"]')).toHaveLength(14);
      expect(values.get("terminal.sessions")).toHaveLength(212);
      expect(container.textContent).not.toContain("Old Connector");
      const cloud = Array.from(container.querySelectorAll('[data-kind="machine"]'))
        .find(row => row.textContent.includes("Cloud workspace"));
      cloud.querySelector(".zion-terminal-manager-tree-main").click();
      container.querySelector('[data-kind="workspace"] .zion-terminal-manager-tree-main').click();
      expect(container.querySelectorAll('[data-kind="session"]')).toHaveLength(2);
      container.querySelector('[data-kind="session"] .zion-terminal-manager-tree-main').click();
      expect(window.zion.commands.executeCommand).toHaveBeenCalledWith("terminal.openPanel");
      expect(values.get("terminal.activeSessionId")).toBe("cloud-1");
      container.querySelector(".zion-terminal-manager-toolbar .codicon-add").parentElement.click();
      const nodes = container.querySelector('select[aria-label="执行节点"]');
      expect(Array.from(nodes.options).filter(option => option.value)).toHaveLength(14);
      expect(Array.from(nodes.options).some(option => option.value === "node:old")).toBe(false);
      expect(Array.from(nodes.options).find(option => option.value === "managed:cloud").disabled).toBe(false);
      expect(container.querySelector('input[placeholder="example.com"]')).toBeNull();
    } finally { mounted.dispose(); }
  });

  it("keeps the managed cloud workspace when ADC disconnects without restoring old aliases", async () => {
    const { container, mounted } = setup({ connected: false });
    try {
      await vi.waitFor(() => expect(container.querySelector(".zion-terminal-manager-summary")?.textContent)
        .toBe("1 台机器 · 2 个终端"));
      expect(container.querySelectorAll('[data-kind="machine"]')).toHaveLength(1);
      expect(container.textContent).toContain("Cloud workspace");
      expect(container.textContent).not.toContain("Old Connector");
    } finally { mounted.dispose(); }
  });
});
