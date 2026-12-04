import { afterEach, describe, expect, it, vi } from "vitest";
import { initWorkbench } from "../src/ui/workbench/workbench";
import { activityBarRuntime, auxiliaryBarRuntime, bindWorkbenchCore, bottomPanelRuntime, inspectorRuntime, sideBarRuntime } from "../src/ui/workbench/runtime";
import { workbenchStorage } from "../src/runtime/workbench-space";

function createState() {
  const map = new Map();
  const listeners = new Map();
  return {
    get: (key) => map.get(key),
    set: (key, value) => {
      const previous = map.get(key);
      map.set(key, value);
      for (const listener of Array.from(listeners.get(key) || [])) {
        listener(value, previous);
      }
    },
    update: (key, updater) => {
      const previous = map.get(key);
      const value = updater(previous);
      map.set(key, value);
      for (const listener of Array.from(listeners.get(key) || [])) {
        listener(value, previous);
      }
    },
    onDidChange: (key, listener) => {
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key).add(listener);
      return { dispose: () => listeners.get(key)?.delete(listener) };
    }
  };
}

describe("workbench auxiliary rail", () => {
  it("keeps the Activity Bar and Sidebar outside the medium-mode overlay mask", () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 902
    });
    const host = document.createElement("div");
    host.id = "app";
    host.style.height = "663px";
    document.body.appendChild(host);

    bindWorkbenchCore({
      state: createState(),
      events: {
        emit: () => {},
        on: () => ({ dispose() {} })
      }
    });
    window.dispatchEvent(new Event("resize"));
    const sideView = sideBarRuntime.registerView({
      id: "test.medium.sidebar",
      pluginId: "test",
      title: "Sidebar",
      component: { render: () => {} }
    });
    const auxView = auxiliaryBarRuntime.registerView({
      id: "test.medium.aux",
      pluginId: "test",
      title: "Auxiliary",
      component: { render: () => {} }
    });
    const wb = initWorkbench(host);
    sideBarRuntime.show();
    sideBarRuntime.activateView("test.medium.sidebar");
    auxiliaryBarRuntime.show();
    auxiliaryBarRuntime.activateView("test.medium.aux");

    const mask = host.querySelector(".zion-overlay-mask");
    expect(mask.style.display).toBe("block");
    expect(mask.style.left).toBe(
      "calc(var(--activitybar-w, 0px) + var(--sidebar-w, 0px))"
    );
    expect(mask.style.bottom).toBe("0px");

    auxView.dispose();
    sideView.dispose();
    wb.dispose();
    host.remove();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth
    });
    window.dispatchEvent(new Event("resize"));
  });

  it("keeps Settings and late Activity Bar items reachable on mobile", () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: 390
    });
    const host = document.createElement("div");
    host.id = "app";
    host.style.height = "844px";
    document.body.appendChild(host);
    const openSettings = vi.fn();
    window.zion = {
      ...(window.zion || {}),
      settings: { open: openSettings }
    };

    bindWorkbenchCore({
      state: createState(),
      events: {
        emit: () => {},
        on: () => ({ dispose() {} })
      }
    });
    window.dispatchEvent(new Event("resize"));
    const wb = initWorkbench(host);
    const item = activityBarRuntime.registerItem({
      id: "test.mobile.late",
      pluginId: "test",
      icon: "$(comment)",
      tooltip: "Late mobile item"
    });

    const settings = host.querySelector(
      '.zion-mobilebar-action[aria-label="设置"]'
    );
    expect(settings).toBeTruthy();
    settings.click();
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(host.querySelector(
      '.zion-mobilebar-item[aria-label="Late mobile item"]'
    )).toBeTruthy();

    item.dispose();
    wb.dispose();
    host.remove();
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      value: originalWidth
    });
    window.dispatchEvent(new Event("resize"));
  });

  it("renders Activity Bar items with their registered icon and label", () => {
    const host = document.createElement("div");
    host.id = "app";
    host.style.height = "600px";
    document.body.appendChild(host);

    bindWorkbenchCore({
      state: createState(),
      events: {
        emit: () => {},
        on: () => ({ dispose() {} })
      }
    });

    const item = activityBarRuntime.registerItem({
      id: "test.activity.sessions",
      pluginId: "test",
      icon: "$(messages-square)",
      tooltip: "Sessions",
      sideBarViewId: "test.sidebar.sessions"
    });
    const wb = initWorkbench(host);

    const button = host.querySelector('.zion-activitybar-item[aria-label="Sessions"]');
    expect(button.querySelector('[data-zion-icon="messages-square"]')).toBeTruthy();
    expect(button.querySelector(".zion-activitybar-label").textContent).toBe("Sessions");
    expect(host.querySelector(".zion-activitybar-command .zion-activitybar-label").textContent).toBe("搜索");
    expect(host.querySelector(".zion-activitybar-settings .zion-activitybar-label").textContent).toBe("设置");

    item.dispose();
    wb.dispose();
    host.remove();
  });

  it("renders registered views as icon-only items with tooltips on the right", () => {
    const host = document.createElement("div");
    host.id = "app";
    host.style.height = "600px";
    document.body.appendChild(host);

    bindWorkbenchCore({
      state: createState(),
      events: {
        emit: () => {},
        on: () => ({ dispose() {} })
      }
    });

    const onAction = vi.fn();
    const wb = initWorkbench(host);
    const contextView = auxiliaryBarRuntime.registerView({
      id: "test.aux.context",
      pluginId: "test",
      title: "Context",
      icon: "$(layers)",
      order: 10,
      headerActions: [{
        id: "test.aux.refresh",
        title: "Refresh",
        icon: "$(refresh)",
        onClick: onAction
      }],
      component: { render: () => {} }
    });
    const filesView = auxiliaryBarRuntime.registerView({
      id: "test.aux.files",
      pluginId: "test",
      title: "Files",
      icon: "$(folder)",
      order: 20,
      component: { render: () => {} }
    });

    auxiliaryBarRuntime.activateView("test.aux.context");

    const rail = host.querySelector(".zion-auxbar-rail");
    const items = Array.from(rail.querySelectorAll(".zion-auxbar-rail-item"));
    expect(rail.getAttribute("aria-orientation")).toBe("vertical");
    expect(items.map((item) => item.dataset.viewId)).toEqual([
      "test.aux.context",
      "test.aux.files"
    ]);
    expect(items[0].textContent).toBe("");
    expect(items[0].querySelector(".zion-auxbar-rail-label")).toBeNull();
    expect(items[0].title).toBe("Context");
    expect(items[0].getAttribute("aria-label")).toBe("Context");
    expect(items[0].querySelector('[data-zion-icon="layers"]')).toBeTruthy();
    expect(items[0].getAttribute("aria-selected")).toBe("true");
    expect(host.querySelector(".zion-auxbar-tabs")).toBeNull();
    expect(host.querySelector(".zion-auxbar-title").textContent).toBe("Context");

    const action = host.querySelector(".zion-auxbar-plugin-action");
    action.click();
    expect(onAction).toHaveBeenCalledOnce();

    items[1].click();
    const active = host.querySelector('.zion-auxbar-rail-item[data-view-id="test.aux.files"]');
    expect(active.classList.contains("is-active")).toBe(true);
    expect(active.getAttribute("aria-selected")).toBe("true");
    expect(active.title).toBe("Files");
    expect(active.getAttribute("aria-label")).toBe("Files");
    expect(host.querySelector(".zion-auxbar-title").textContent).toBe("Files");
    expect(host.querySelector(".zion-auxbar-plugin-action")).toBeNull();

    filesView.dispose();
    contextView.dispose();
    wb.dispose();
    host.remove();
  });
});

describe("persistent auxiliary rail", () => {
  const cleanups = [];
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse()) cleanup();
    vi.restoreAllMocks();
  });

  function fixture(initialWidth = 1440) {
    const originalWidth = window.innerWidth;
    let width = initialWidth;
    workbenchStorage.removeItem("zion.ui.auxiliaryBar.layout");
    workbenchStorage.removeItem("zion.ui.auxiliaryBar.viewOrder");
    const state = createState();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    bindWorkbenchCore({ state, events: { emit() {}, on: () => ({ dispose() {} }) } });
    window.dispatchEvent(new Event("resize"));
    const host = document.createElement("div");
    document.body.appendChild(host);
    const wb = initWorkbench(host);
    const root = host.querySelector(".zion-workbench");
    vi.spyOn(root, "getBoundingClientRect").mockImplementation(() => ({
      x: 0, y: 0, top: 0, left: 0, right: width, bottom: 600, width, height: 600
    }));
    window.dispatchEvent(new Event("resize"));
    const views = [];
    cleanups.push(() => {
      for (const view of views.reverse()) view.dispose();
      wb.dispose();
      host.remove();
      workbenchStorage.removeItem("zion.ui.auxiliaryBar.layout");
      workbenchStorage.removeItem("zion.ui.auxiliaryBar.viewOrder");
      Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
      window.dispatchEvent(new Event("resize"));
    });
    return {
      host, root, state,
      aux: host.querySelector(".zion-auxbar"),
      item: id => host.querySelector(`.zion-auxbar-rail-item[data-view-id="${id}"]`),
      register(id, options = {}) {
        const view = auxiliaryBarRuntime.registerView({
          id, pluginId: "test", title: id, component: { render() {} }, ...options
        });
        views.push(view);
        return view;
      },
      registerBottom(id) {
        views.push(bottomPanelRuntime.registerView({
          id, pluginId: "test", title: id, component: { render() {} }
        }));
        bottomPanelRuntime.activateView(id);
      },
      resize(nextWidth) {
        width = nextWidth;
        Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
        window.dispatchEvent(new Event("resize"));
      }
    };
  }

  it("keeps a 40px rail while closed and updates late views and ordering without opening content", async () => {
    const f = fixture();
    expect(f.aux.style.visibility).toBe("visible");
    expect(f.aux.style.pointerEvents).toBe("auto");
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");
    const render = vi.fn();
    f.register("late.context", { component: { render } });
    const files = f.register("late.files");
    const contextItem = f.item("late.context");
    expect(contextItem.getAttribute("aria-selected")).toBe("false");
    expect(contextItem.classList.contains("is-active")).toBe(false);
    expect(auxiliaryBarRuntime.isVisible()).toBe(false);
    await tick();
    expect(render).not.toHaveBeenCalled();

    auxiliaryBarRuntime.setViewOrder(["late.files", "late.context"]);
    expect(Array.from(f.host.querySelectorAll(".zion-auxbar-rail-item"), item => item.dataset.viewId))
      .toEqual(["late.files", "late.context"]);
    expect(f.item("late.context")).toBe(contextItem);
    expect(f.aux.classList.contains("is-content-collapsed")).toBe(true);
    files.dispose();
    expect(f.item("late.files")).toBeNull();
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");
  });

  it("lets the Auxiliary toggle collapse only content and reopen the saved view and width", async () => {
    const f = fixture();
    const render = vi.fn();
    auxiliaryBarRuntime.restoreLayout("toggle.context");
    f.register("toggle.context", { keepWhenActive: true, component: { render } });
    auxiliaryBarRuntime.finishStartupLayout();
    auxiliaryBarRuntime.setWidth(360);
    auxiliaryBarRuntime.activateView("toggle.context");
    await tick();
    const item = f.item("toggle.context");

    expect(auxiliaryBarRuntime.toggle()).toBe(false);
    expect(f.state.get("ui.auxiliaryBar.visible")).toBe(false);
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");
    expect(f.aux.style.visibility).toBe("visible");
    expect(f.aux.classList.contains("is-content-collapsed")).toBe(true);
    expect(f.item("toggle.context")).toBe(item);
    expect(item.getAttribute("aria-selected")).toBe("false");
    expect(JSON.parse(workbenchStorage.getItem("zion.ui.auxiliaryBar.layout"))).toEqual({
      visible: false, activeViewId: "toggle.context", width: 360
    });

    expect(auxiliaryBarRuntime.toggle()).toBe(true);
    await tick();
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("360px");
    expect(f.aux.classList.contains("is-content-collapsed")).toBe(false);
    expect(auxiliaryBarRuntime.getActiveViewId()).toBe("toggle.context");
    expect(item.getAttribute("aria-selected")).toBe("true");
    expect(render).toHaveBeenCalledOnce();
  });

  it("collapses an active icon, reopens it, and switches to another view without replacing the buttons", async () => {
    const f = fixture();
    f.register("click.context", { keepWhenActive: true });
    f.register("click.files", { keepWhenActive: true });
    const context = f.item("click.context");
    const files = f.item("click.files");
    context.focus();
    context.click();
    await tick();
    expect(auxiliaryBarRuntime.isVisible()).toBe(true);
    expect(context.getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(context);

    context.click();
    expect(auxiliaryBarRuntime.isVisible()).toBe(false);
    expect(context.getAttribute("aria-selected")).toBe("false");
    expect(document.activeElement).toBe(context);
    context.click();
    await tick();
    expect(auxiliaryBarRuntime.getActiveViewId()).toBe("click.context");
    expect(auxiliaryBarRuntime.isVisible()).toBe(true);
    files.click();
    await tick();
    expect(auxiliaryBarRuntime.getActiveViewId()).toBe("click.files");
    expect(files.getAttribute("aria-selected")).toBe("true");
    expect(context.getAttribute("aria-selected")).toBe("false");
    expect(f.item("click.context")).toBe(context);
    expect(f.item("click.files")).toBe(files);
  });

  it("reserves the closed rail when Inspector uses the available desktop width", () => {
    const f = fixture(1200);
    inspectorRuntime.setWidth(1000);
    const activity = parseFloat(f.root.style.getPropertyValue("--activitybar-w"));
    const auxiliary = parseFloat(f.root.style.getPropertyValue("--auxbar-w"));
    const inspector = parseFloat(f.root.style.getPropertyValue("--inspector-w"));
    expect(auxiliary).toBe(40);
    expect(1200 - activity - auxiliary - inspector).toBe(320);
    expect(f.aux.style.pointerEvents).toBe("auto");
  });

  it("keeps the rail beside Inspector and Bottom overlays and outside the medium mask", () => {
    const f = fixture(902);
    f.register("medium.context");
    inspectorRuntime.show();
    f.registerBottom("medium.output");
    const mask = f.host.querySelector(".zion-overlay-mask");
    const bottom = f.host.querySelector(".zion-bottompanel");
    expect(mask.style.display).toBe("block");
    expect(mask.style.right).toBe("40px");
    expect(f.aux.style.position).toBe("relative");
    expect(f.aux.style.zIndex).toBe("70");
    expect(f.root.style.getPropertyValue("--auxbar-overlay-offset")).toBe("40px");
    expect(bottom.style.right).toBe("40px");
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");

    f.item("medium.context").click();
    const overlayWidth = f.root.style.getPropertyValue("--auxbar-overlay-w");
    expect(f.aux.style.position).toBe("absolute");
    expect(f.root.style.getPropertyValue("--auxbar-overlay-offset")).toBe(overlayWidth);
    expect(bottom.style.right).toBe(overlayWidth);
    f.item("medium.context").click();
    expect(f.aux.style.position).toBe("relative");
    expect(f.root.style.getPropertyValue("--auxbar-overlay-offset")).toBe("40px");
    expect(bottom.style.right).toBe("40px");
  });

  it("preserves the desktop rail across viewport changes and the existing mobile overlay behavior", () => {
    const f = fixture(902);
    f.register("responsive.context");
    const item = f.item("responsive.context");
    f.resize(1440);
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");
    expect(f.aux.style.position).toBe("relative");
    expect(f.item("responsive.context")).toBe(item);
    f.resize(390);
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("0px");
    expect(f.aux.style.visibility).toBe("hidden");
    auxiliaryBarRuntime.activateView("responsive.context");
    expect(f.aux.style.visibility).toBe("visible");
    expect(f.aux.style.position).toBe("absolute");
    expect(f.root.style.getPropertyValue("--auxbar-overlay-offset")).toBe("0px");
    auxiliaryBarRuntime.hide();
    expect(f.aux.style.visibility).toBe("hidden");
    f.resize(902);
    expect(f.aux.style.visibility).toBe("visible");
    expect(f.aux.style.position).toBe("relative");
    expect(f.root.style.getPropertyValue("--auxbar-w")).toBe("40px");
  });
});
