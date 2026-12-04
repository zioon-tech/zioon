import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ensureTerminalSessions,
  createTerminalSession,
  getTerminalMachine,
  listTerminalSessions,
  publishTerminalSessions,
  readTerminalServiceBaseUrl,
  resolveTerminalCreatePayload,
  setTerminalSessionCwd,
  updateTerminalMachine
} from "../extensions/dev.terminal-manager/terminal-service.js";

function setupState(initial = {}) {
  const values = new Map(Object.entries({
    "runtime.mode": "runtime", "runtime.baseUrl": "https://runtime.test", ...initial
  }));
  window.zion = {
    state: {
      get: (key) => values.get(key),
      set: (key, value) => values.set(key, value)
    }
  };
  return values;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete window.zion;
});

describe("terminal service", () => {
  it("keeps cached legacy records without republishing them as ADC machines", () => {
    const values = setupState({ "adc.directories": [] });
    publishTerminalSessions([{ id: "old", type: "local", nodeId: "node:old", cwd: "/project" }]);
    expect(values.get("terminal.sessions")).toHaveLength(1);
    expect(values.get("terminal.inventory").machines).toEqual([]);
    expect(values.get("terminal.inventory").workspaces).toEqual([]);
  });
  it("rejects stale legacy creation and still resolves the managed cloud target", () => {
    setupState({ "adc.directories": [] });
    publishTerminalSessions([], [{
      id: "machine:cloud", nodeId: "managed:cloud", name: "Cloud workspace", managed: true
    }]);
    expect(() => resolveTerminalCreatePayload({ node_id: "node:old" })).toThrow("ADC");
    expect(() => resolveTerminalCreatePayload({ type: "ssh", node_id: "managed:cloud" })).toThrow("本地终端");
    expect(resolveTerminalCreatePayload({ node_id: "managed:cloud", cwd: "/workspace" }))
      .toMatchObject({ node_id: "managed:cloud", type: "local", initial_cwd: "/workspace" });
  });
  it("keeps old service URLs inert in browser-only mode", () => {
    setupState({ "runtime.mode": "browser", "localTools.baseUrl": "https://old-tools.test" });
    expect(readTerminalServiceBaseUrl).toThrow("请先连接 Zioon Runtime");
  });
  it("rejects a raw ADC node without a directory binding before any legacy request", async () => {
    setupState();
    const fetcher = vi.fn(); vi.stubGlobal("fetch", fetcher);
    await expect(createTerminalSession({ node_id: "adc:node_a", initial_cwd: "/project" }))
      .rejects.toThrow("具体目录");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uses the same-origin Device relay in Runtime mode", () => {
    setupState({
      "runtime.mode": "runtime",
      "runtime.baseUrl": "https://runtime.test"
    });

    expect(readTerminalServiceBaseUrl()).toBe(
      "https://runtime.test/v1/device-services/local-tools"
    );
  });

  it("publishes sessions and their derived inventory together", () => {
    const values = setupState();

    publishTerminalSessions([
      { id: "one", type: "local", cwd: "/workspace/project", active: true }
    ]);

    expect(values.get("terminal.sessions")).toHaveLength(1);
    expect(values.get("terminal.inventory")).toMatchObject({
      version: 1,
      machines: [{ id: "machine:local", sessionCount: 1 }],
      workspaces: [{ name: "project", sessionCount: 1 }]
    });
  });

  it("republishes cached sessions when inventory lacks preferred session hints", async () => {
    const values = setupState({
      "terminal.sessions": [
        { id: "one", type: "local", cwd: "/workspace/project", active: true }
      ],
      "terminal.inventory": {
        version: 1,
        machines: [{ id: "machine:local", sessionCount: 1 }],
        workspaces: [{ name: "project", sessionCount: 1, availableSessionCount: 1 }]
      }
    });

    await expect(ensureTerminalSessions()).resolves.toHaveLength(1);
    expect(values.get("terminal.inventory").workspaces[0]).toMatchObject({
      name: "project",
      preferredSessionId: "one"
    });
  });

  it("resolves create parameters from machine and workspace IDs", () => {
    const values = setupState();
    publishTerminalSessions([
      {
        id: "ssh-one",
        type: "ssh",
        ssh_host: "gpu-dev",
        ssh_user: "dev",
        ssh_port: 2222,
        cwd: "/workspace/video",
        active: true
      }
    ]);
    const inventory = values.get("terminal.inventory");

    expect(resolveTerminalCreatePayload({
      machine_id: inventory.machines[0].id,
      workspace_id: inventory.workspaces[0].id
    })).toEqual({
      type: "ssh",
      initial_cwd: "/workspace/video",
      ssh_host: "gpu-dev",
      ssh_user: "dev",
      ssh_port: 2222
    });
  });

  it("quotes cwd values before using the compatibility exec endpoint", async () => {
    setupState({
      "terminal.sessions": [
        { id: "one", type: "local", cwd: "/workspace/project", active: true }
      ]
    });
    const fetchMock = vi.fn(async () => new globalThis.Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await setTerminalSessionCwd("one", "/tmp/a'b");

    const request = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(request.command).toBe("cd -- '/tmp/a'\"'\"'b'");
  });

  it("refreshes sessions through the single service client", async () => {
    const values = setupState();
    vi.stubGlobal("fetch", vi.fn(async () => new globalThis.Response(JSON.stringify({
      sessions: [{ id: "one", type: "local", cwd: "/workspace/project", active: true }]
    }), { status: 200 })));

    await expect(listTerminalSessions()).resolves.toHaveLength(1);
    expect(values.get("terminal.inventory")?.workspaceCount).toBeUndefined();
    expect(values.get("terminal.inventory")?.workspaces).toHaveLength(1);
  });

  it("updates a machine profile and republishes the inventory", async () => {
    const values = setupState();
    publishTerminalSessions([
      { id: "one", type: "local", cwd: "/workspace/project", active: true }
    ]);
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      expect(url).toContain("/machines/machine%3Alocal");
      expect(options.method).toBe("PATCH");
      return new globalThis.Response(JSON.stringify({
        machine: {
          id: "machine:local",
          name: "Build Mac",
          kind: "local",
          description: "32 GB build machine",
          updated_at: 123
        }
      }), { status: 200 });
    }));

    await updateTerminalMachine("machine:local", {
      name: "Build Mac",
      description: "32 GB build machine"
    });

    await expect(getTerminalMachine("machine:local")).resolves.toMatchObject({
      name: "Build Mac",
      description: "32 GB build machine"
    });
    expect(values.get("terminal.machineProfiles")).toHaveLength(1);
  });
});
