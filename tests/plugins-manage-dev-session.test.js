import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activate } from "../extensions/dev.tools/main.js";

function createState() {
  const values = new Map();
  return {
    get: (key) => values.get(key),
    set: (key, value) => values.set(key, value),
    onDidChange: () => ({ dispose() {} })
  };
}

function createZion(pluginManager, pluginInstaller) {
  return {
    state: createState(),
    plugins: pluginManager,
    pluginInstaller,
    i18n: {
      registerNamespace: vi.fn(() => ({ dispose() {} })),
      t: (key) => key
    },
    commands: {
      registerCommand: vi.fn(() => ({ dispose() {} })),
      executeCommand: vi.fn()
    },
    editor: {
      registerDecorator: vi.fn(() => ({ dispose() {} }))
    },
    events: {
      on: vi.fn(() => ({ dispose() {} })),
      emit: vi.fn()
    },
    statusBar: {
      registerItem: vi.fn(() => ({ dispose() {} }))
    },
    settings: {
      registerPage: vi.fn(() => ({ dispose() {} }))
    }
  };
}

describe("pluginsManage development sessions", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete window.zion;
  });

  it("uses the account development client without connecting to a legacy Plugin Host", async () => {
    const plugin = { id: "dev.example", name: "Example", version: "1.0.0", enabled: true, state: "active" };
    const pluginManager = {
      list: vi.fn(() => [plugin]),
      installFromInfo: vi.fn(async () => plugin),
      saveDevSessionRecord: vi.fn(() => true),
      removeDevSessionRecord: vi.fn(() => true)
    };
    const pluginInstaller = {
      installFromDevBase: vi.fn(async () => ({ success: true, plugin }))
    };
    window.zion = createZion(pluginManager, pluginInstaller);

    window.zion.pluginDevelopment = {
      start: vi.fn(async () => ({ ok: true, pluginId: "dev.example", devId: "dev-adc" })),
      stop: vi.fn(async () => ({ ok: true }))
    };
    const fetchImpl = vi.fn(async () => { throw new Error("No direct service calls allowed"); });
    vi.stubGlobal("fetch", fetchImpl);

    await activate({ subscriptions: [] });
    const handler = window.zion.state.get("chat.toolHandlers").pluginsManage;

    const started = JSON.parse(await handler({
      action: "startDev",
      path: "/tmp/dev.example", node_id: "adc:erb_example"
    }));
    expect(started).toMatchObject({ ok: true, devId: "dev-adc", pluginId: "dev.example" });
    expect(window.zion.pluginDevelopment.start).toHaveBeenCalledWith("/tmp/dev.example", "adc:erb_example");
    await handler({ action: "stopDev", devId: "dev-adc" });
    expect(window.zion.pluginDevelopment.stop).toHaveBeenCalledWith("dev-adc");
    expect(pluginManager.saveDevSessionRecord).not.toHaveBeenCalled();
    expect(pluginManager.removeDevSessionRecord).not.toHaveBeenCalled();
    expect(fetchImpl.mock.calls.some(([url]) => /876[57]|\/plugins\/dev\//.test(String(url)))).toBe(false);
  });

  it("never sends browser tools to saved legacy service URLs", async () => {
    window.zion = createZion({ list: () => [] }, {});
    for (const name of ["localSearch", "localTools"]) {
      window.zion.state.set(`${name}.baseUrl`, "https://retired.example");
      localStorage.setItem(`zion.${name}.baseUrl`, "https://retired.example");
    }
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("No direct service calls allowed"); }));
    await activate({ subscriptions: [] });
    const callsBefore = fetch.mock.calls.length;
    const handlers = window.zion.state.get("chat.toolHandlers");
    for (const name of ["webFetch", "webSearch", "localSearch", "read", "glob", "grep", "write", "edit", "tree", "Bash"]) {
      expect(JSON.parse(await handlers[name]({ path: "/tmp", command: "pwd", query: "test" })))
        .toMatchObject({ ok: false, error: "runtime_required" });
    }
    expect(fetch.mock.calls).toHaveLength(callsBefore);
  });
});
