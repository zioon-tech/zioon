import { fixturePlugin } from "./helpers/plugin-fixture.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activate } from "../extensions/dev.plugins/main.js";
import { createPluginDetailModel, getPluginOriginInfo, renderPluginEditor } from "../extensions/dev.plugins/plugin-details.js";
import { initWorkbench } from "../src/ui/workbench/workbench";
import { bindWorkbenchCore, sideBarRuntime } from "../src/ui/workbench/runtime";

describe("plugin manager detail navigation", () => {
  let container;
  let plugin;
  let pluginManager;
  let openFileTab;
  let inspectorOpen;
  let registeredView;
  let mounted;

  beforeEach(async () => {
    plugin = fixturePlugin();
    openFileTab = vi.fn(() => `file:plugin-detail:${plugin.id}`);
    inspectorOpen = vi.fn();
    pluginManager = {
      list: vi.fn(() => [plugin]),
      getStats: vi.fn(() => ({ total: 1, enabled: plugin.enabled ? 1 : 0, active: 1, errors: 0 })),
      enable: vi.fn(async () => {
        plugin.enabled = true;
        plugin.state = "active";
      }),
      disable: vi.fn(async () => {
        plugin.enabled = false;
        plugin.state = "disabled";
      }),
      on: vi.fn(),
      off: vi.fn()
    };

    window.zion = {
      plugins: pluginManager,
      pluginCatalog: {
        setEnabled: vi.fn(async (id, enabled) => {
          if (enabled) await pluginManager.enable(id);
          else await pluginManager.disable(id);
        })
      },
      i18n: {
        getLocale: vi.fn(() => "zh-CN"),
        registerNamespace: vi.fn(() => ({ dispose: vi.fn() })),
        t: vi.fn((key) => key)
      },
      commands: {
        executeCommand: vi.fn(),
        registerCommand: vi.fn(() => ({ dispose: vi.fn() }))
      },
      events: { on: vi.fn(() => ({ dispose: vi.fn() })) },
      state: { get: vi.fn(), onDidChange: vi.fn(() => ({ dispose: vi.fn() })) },
      activityBar: {
        activateItem: vi.fn(),
        registerItem: vi.fn(() => ({ dispose: vi.fn() }))
      },
      sideBar: {
        registerView: vi.fn((view) => {
          registeredView = view;
          return { dispose: vi.fn() };
        })
      },
      panels: {
        list: vi.fn(() => []),
        openFileTab
      },
      inspector: {
        open: inspectorOpen
      }
    };

    await activate({ subscriptions: [] });
    container = document.createElement("div");
    document.body.appendChild(container);
    mounted = registeredView.component.render(container);
  });

  afterEach(() => {
    mounted?.dispose?.();
    container?.remove();
    delete window.zion;
  });

  it("opens the marketplace from a storefront icon and visible label in the sidebar title bar", async () => {
    const openWindow = vi.spyOn(window, "open").mockImplementation(() => null);
    const state = new Map();
    bindWorkbenchCore({
      state: {
        get: key => state.get(key),
        set: (key, value) => state.set(key, value),
        onDidChange: () => ({ dispose() {} })
      },
      events: { emit() {}, on: () => ({ dispose() {} }) }
    });
    window.zion.i18n.t.mockImplementation(key => key === "dev.plugins.ui.marketplace" ? "插件市场" : key);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wb = initWorkbench(host);
    const view = sideBarRuntime.registerView({
      ...registeredView,
      id: "test.plugins.header",
      component: { render() {} }
    });
    sideBarRuntime.activateView("test.plugins.header");
    try {
      const buttons = host.querySelectorAll('.zion-sidebar-header [aria-label="插件市场"]');
      expect(buttons).toHaveLength(1);
      expect(buttons[0].classList.contains("zion-sidebar-action")).toBe(true);
      expect(buttons[0].querySelector('[data-zion-icon="storefront"]')).toBeTruthy();
      expect(buttons[0].querySelector('[data-zion-icon="layout-grid"]')).toBeNull();
      expect(buttons[0].classList.contains("has-label")).toBe(true);
      expect(buttons[0].querySelector(".zion-sidebar-action-label").textContent).toBe("插件市场");
      expect(buttons[0].title).toBe("插件市场");
      expect(buttons[0].getAttribute("aria-label")).toBe("插件市场");
      expect(container.querySelector(".zion-plugin-manager-toolbar")).toBeNull();
      expect(container.querySelector(".zion-plugin-marketplace-open")).toBeNull();
      expect(container.querySelector(".zion-plugin-manager-search input").title).toContain("已安装 1");
      buttons[0].click();
      expect(openWindow).toHaveBeenCalledWith("https://marketplace.zioon.tech/", "_blank", "noopener,noreferrer");
      expect(openFileTab).not.toHaveBeenCalled();
      expect(inspectorOpen).not.toHaveBeenCalled();
      expect(host.querySelectorAll(".zion-sidebar-action.has-label")).toHaveLength(1);
      window.zion.i18n.t.mockImplementation(key => key);
      sideBarRuntime.activateView("test.plugins.header");
      const english = host.querySelector('.zion-sidebar-header [aria-label="Marketplace"]');
      expect(english.querySelector(".zion-sidebar-action-label").textContent).toBe("Marketplace");
      expect(english.querySelector('[data-zion-icon="storefront"]')).toBeTruthy();
    } finally {
      view.dispose();
      wb.dispose();
      host.remove();
      openWindow.mockRestore();
    }
  });

  const filterButton = () => container.querySelector(".zion-plugin-manager-filter");
  const filterMenu = () => document.getElementById(filterButton().getAttribute("aria-controls"));
  const filterOption = id => filterMenu().querySelector(`[data-filter-id="${id}"]`);
  const press = (target, key) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event;
  };

  it("opens an anchored menu without adding a row and closes after selecting a visible condition", () => {
    const root = container.querySelector(".zion-plugin-manager");
    const children = Array.from(root.children);
    const button = filterButton();
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(filterMenu().hidden).toBe(true);
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(filterMenu().parentElement).toBe(document.body);
    expect(root.children.length).toBe(children.length - 1);
    expect(filterOption("all").getAttribute("aria-checked")).toBe("true");
    filterOption("disabled").click();
    expect(filterMenu().hidden).toBe(true);
    expect(filterMenu().parentElement).toBe(root);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-label")).toContain("停用");
    expect(button.querySelector(".zion-plugin-manager-filter-label").textContent).toBe("停用");
    expect(button.querySelector(".zion-plugin-manager-filter-label").hidden).toBe(false);
    expect(container.querySelectorAll(".zion-plugin-manager-row")).toHaveLength(0);
    expect(document.activeElement).toBe(button);
    button.click();
    expect(filterOption("disabled").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(filterOption("disabled"));
    filterOption("all").click();
    expect(button.classList.contains("is-active")).toBe(false);
    expect(button.querySelector(".zion-plugin-manager-filter-label").hidden).toBe(true);
    expect(container.querySelectorAll(".zion-plugin-manager-row")).toHaveLength(1);
  });

  it("supports arrow keys, Home, End, Escape and Tab without losing the trigger", () => {
    const button = filterButton();
    button.focus();
    expect(press(button, "ArrowDown").defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(filterOption("all"));
    press(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(filterOption("enabled"));
    press(document.activeElement, "End");
    expect(document.activeElement).toBe(filterOption("development"));
    press(document.activeElement, "ArrowDown");
    expect(document.activeElement).toBe(filterOption("all"));
    press(document.activeElement, "ArrowUp");
    expect(document.activeElement).toBe(filterOption("development"));
    press(document.activeElement, "Home");
    expect(document.activeElement).toBe(filterOption("all"));
    expect(press(document.activeElement, "Escape").defaultPrevented).toBe(true);
    expect(filterMenu().hidden).toBe(true);
    expect(document.activeElement).toBe(button);
    press(button, "ArrowUp");
    expect(document.activeElement).toBe(filterOption("development"));
    expect(press(document.activeElement, "Tab").defaultPrevented).toBe(false);
    expect(filterMenu().hidden).toBe(true);
    expect(document.activeElement).toBe(button);
  });

  it("dismisses from outside pointer or focus changes without stealing focus", () => {
    filterButton().click();
    container.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(filterMenu().hidden).toBe(true);
    filterButton().click();
    const input = container.querySelector(".zion-plugin-manager-search input");
    input.focus();
    expect(filterMenu().hidden).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it("combines search and filter and keeps the selected condition after plugin updates", () => {
    const disabledPlugin = { ...plugin, id: "dev.disabled", name: "Disabled notes", enabled: false, state: "disabled" };
    pluginManager.list.mockReturnValue([plugin, disabledPlugin]);
    const input = container.querySelector(".zion-plugin-manager-search input");
    input.value = "笔记";
    input.dispatchEvent(new Event("input"));
    filterButton().click();
    filterOption("disabled").click();
    expect(container.querySelectorAll(".zion-plugin-manager-row")).toHaveLength(1);
    expect(container.querySelector(".zion-plugin-manager-row-meta").textContent).toContain("dev.disabled");
    const refresh = pluginManager.on.mock.calls.find(([event]) => event === "updated")[1];
    refresh();
    expect(filterButton().getAttribute("aria-label")).toContain("停用");
    expect(container.querySelectorAll(".zion-plugin-manager-row")).toHaveLength(1);
    input.value = "no match";
    input.dispatchEvent(new Event("input"));
    expect(container.querySelectorAll(".zion-plugin-manager-row")).toHaveLength(0);
  });

  it("keeps the floating menu inside the viewport and follows its trigger when resized", () => {
    const button = filterButton();
    let right = 170, top = window.innerHeight - 32;
    const rect = vi.spyOn(button, "getBoundingClientRect").mockImplementation(() => ({
      right, left: right - 28, top, bottom: top + 28, width: 28, height: 28
    }));
    try {
      button.click();
      const menu = filterMenu();
      expect(parseFloat(menu.style.left)).toBe(8);
      expect(parseFloat(menu.style.top)).toBeLessThan(top);
      expect(parseFloat(menu.style.top)).toBeGreaterThanOrEqual(8);
      right = 360;
      top = 80;
      window.dispatchEvent(new Event("resize"));
      expect(menu.style.left).toBe("180px");
      expect(menu.style.top).toBe("112px");
      const before = menu.style.top;
      filterOption("enabled").click();
      top = 200;
      window.dispatchEvent(new Event("resize"));
      expect(menu.style.top).toBe(before);
    } finally {
      rect.mockRestore();
    }
  });

  it("removes an open portal and global menu listeners when the sidebar unmounts", () => {
    const button = filterButton();
    button.click();
    const menu = filterMenu();
    mounted.dispose();
    mounted = null;
    expect(menu.isConnected).toBe(false);
    const focus = vi.spyOn(button, "focus");
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    window.dispatchEvent(new Event("resize"));
    expect(focus).not.toHaveBeenCalled();
    focus.mockRestore();
  });

  it("updates the open menu and selected condition when the language changes", () => {
    filterButton().click();
    filterOption("disabled").click();
    filterButton().click();
    window.zion.i18n.getLocale.mockReturnValue("en-US");
    const refreshLanguage = window.zion.events.on.mock.calls.find(([topic]) => topic === "i18n/changed")[1];
    refreshLanguage();
    expect(filterButton().getAttribute("aria-label")).toBe("Filter plugins: Disabled");
    expect(filterOption("disabled").textContent).toBe("Disabled");
    expect(filterOption("disabled").getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(filterOption("disabled"));
    const search = container.querySelector(".zion-plugin-manager-search input");
    expect(search.getAttribute("aria-label")).toBe("Search plugins");
    expect(search.title).toContain("1 installed");
  });

  it("closes the portal when the sidebar is hidden without unmounting its content", () => {
    filterButton().click();
    const onVisibility = window.zion.state.onDidChange.mock.calls.find(([key]) => key === "ui.sideBar.visible")[1];
    onVisibility(false);
    expect(filterMenu().hidden).toBe(true);
    expect(filterMenu().parentElement).toBe(container.querySelector(".zion-plugin-manager"));
    expect(filterButton().getAttribute("aria-expanded")).toBe("false");
  });

  it("opens or focuses the stable editor detail tab from click and keyboard activation", () => {
    container.querySelector(".zion-plugin-manager-row").click();

    expect(openFileTab).toHaveBeenCalledTimes(1);
    expect(openFileTab).toHaveBeenLastCalledWith(expect.objectContaining({
      id: "file:plugin-detail:test.notes",
      ownerId: "plugins.manager",
      focus: true
    }));
    expect(inspectorOpen).not.toHaveBeenCalled();
    expect(container.querySelector(".zion-plugin-manager-row").classList.contains("is-selected")).toBe(true);

    container.querySelector(".zion-plugin-manager-row").click();
    expect(openFileTab).toHaveBeenCalledTimes(2);
    expect(openFileTab.mock.calls[1][0].id).toBe(openFileTab.mock.calls[0][0].id);

    const event = new window.KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true
    });
    container.querySelector(".zion-plugin-manager-row").dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(openFileTab).toHaveBeenCalledTimes(3);
  });

  it("controls plugin state from the row settings menu without opening plugin details", async () => {
    expect(container.querySelector(".zion-plugin-manager-row input[type='checkbox']")).toBeNull();
    expect(container.querySelector(".zion-plugin-manager-row-status")).toBeNull();
    expect(container.querySelector(".zion-plugin-manager-row")?.dataset.status).toBe("active");

    const menu = container.querySelector(".zion-plugin-manager-row-menu");
    const trigger = menu.querySelector(".zion-plugin-manager-row-menu-trigger");
    expect(trigger.querySelector(".codicon-kebab-vertical")).toBeTruthy();
    trigger.click();
    const disableItem = Array.from(menu.querySelectorAll(".zion-plugin-manager-row-menu-item"))
      .find((item) => item.textContent.includes("停用插件"));
    disableItem.click();
    await Promise.resolve();
    await Promise.resolve();

    expect(pluginManager.disable).toHaveBeenCalledWith("test.notes");
    expect(window.zion.pluginCatalog.setEnabled).toHaveBeenCalledWith("test.notes", false);
    expect(openFileTab).not.toHaveBeenCalled();
    expect(inspectorOpen).not.toHaveBeenCalled();
  });

  it("shows plugin origin in the sidebar and detail page", () => {
    const row = container.querySelector(".zion-plugin-manager-row");
    expect(row?.dataset.origin).toBe("builtin");
    expect(row?.querySelector(".zion-plugin-origin-badge")).toBeNull();
    expect(row?.querySelector(".zion-plugin-manager-row-meta")?.textContent).toContain("内置");

    const zipPlugin = {
      ...plugin,
      id: "dev.zip-plugin",
      origin: "external",
      path: "file:dev.zip-plugin.zip"
    };
    expect(getPluginOriginInfo(zipPlugin, "zh-CN")).toMatchObject({
      id: "external",
      shortLabel: "ZIP",
      label: "ZIP/外部安装"
    });

    const devPlugin = {
      ...plugin,
      id: "dev.local-plugin",
      origin: "dev",
      sourceDir: "/Users/test/.zion-next/plugins/dev.local-plugin"
    };
    const detail = document.createElement("div");
    renderPluginEditor(detail, createPluginDetailModel(devPlugin, {
      locale: "zh-CN",
      onToggle: vi.fn(),
      onReload: vi.fn(),
      runCommand: vi.fn()
    }));

    expect(detail.querySelector(".zion-plugin-detail-origin")).toBeNull();
    expect(detail.textContent).toContain("开发热更新");
  });

  it("controls plugin state from the detail page", async () => {
    const detail = document.createElement("div");
    const onToggle = vi.fn(async (enabled) => {
      plugin.enabled = enabled;
      plugin.state = enabled ? "active" : "disabled";
    });

    renderPluginEditor(detail, createPluginDetailModel(plugin, {
      locale: "zh-CN",
      onToggle,
      onReload: vi.fn(),
      runCommand: vi.fn()
    }));

    expect(detail.querySelector(".zion-plugin-detail-toggle input")).toBeNull();
    const disableButton = Array.from(detail.querySelectorAll(".zion-plugin-detail-button"))
      .find((button) => button.textContent.includes("停用插件"));
    disableButton.click();
    await Promise.resolve();
    expect(onToggle).toHaveBeenCalledWith(false);

    detail.replaceChildren();
    renderPluginEditor(detail, createPluginDetailModel(plugin, {
      locale: "zh-CN",
      onToggle,
      onReload: vi.fn(),
      runCommand: vi.fn()
    }));

    const enableButton = Array.from(detail.querySelectorAll(".zion-plugin-detail-button"))
      .find((button) => button.textContent.includes("启用插件"));
    enableButton.click();
    await Promise.resolve();
    expect(onToggle).toHaveBeenLastCalledWith(true);
  });
});
