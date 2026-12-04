import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./main";
import postcss from "postcss";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

let root: Root, host: HTMLDivElement;
const response = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "content-type": "application/json" }
});
const overview = {
  registration: { status: "available", total: 31 },
  totals: { accounts: 12, workspaces: 8, running: 2, failed_24h: 0, sessions: 9 },
  health: { status: "ok", checks: [{ id: "database", status: "ok", message: "PostgreSQL is responding" }],
    process: { memory: { rss: 104857600 } }, database: { pool: { total: 1, max: 5 } }, uptimeSeconds: 120 }
};
const operations = { generatedAt: 1000, health: { ...overview.health, generatedAt: 1000,
  system: { cpuCount: 2, loadAverage: [1, 0, 0], memory: { availableBytes: 1073741824, totalBytes: 2147483648 },
    disk: { availableBytes: 4294967296, totalBytes: 8589934592 } } },
  services: { data: [{ id: "auth", name: "统一登录", checkType: "discovery", status: "ok", checkedAt: 1000, latencyMs: 42 }] },
  history: [{ checkedAt: 1000, status: "ok", availableMemoryBytes: 1073741824, availableDiskBytes: 4294967296, loadRatio: 0.5 }] };
const runDetails = { run: { runId: "运行样本", spaceId: "space:fixture", status: "completed", createdAt: 1000,
  completedAt: 3000, durationMs: 2000, failure: null, usage: { inputTokens: null, outputTokens: null } },
  events: [{ sequence: 1, type: "run.completed", createdAt: 3000, failure: null }], hasMore: false, nextAfter: 1 };
const resources: Record<string, unknown[]> = {
  "account-directory": [{ id: "auth:fixture", name: "统一账户样本", email: "fixture@example.invalid", emailVerified: true,
    createdAt: 1000, registrationSource: "memory", runtime: null, adc: { ownedDeviceCount: 0 }, memory: { status: "not_configured" } }],
  accounts: [{ id: "user:fixture", name: "Runtime 账户样本", email: "fixture@example.invalid", status: "active", workspace_count: 1 }],
  workspaces: [{ account_id: "user:fixture", workspace_id: "工作区样本", status: "ready" }],
  runs: [{ run_id: "运行样本", space_id: "space:fixture", status: "completed" }],
  incidents: [{ id: "incident:fixture", title: "事件样本", message: "公开说明", status: "resolved", components: ["runtime"], revision: 2 }],
  roles: [{ name: "权限样本", user_id: "user:fixture", email: "fixture@example.invalid", role: "viewer", revision: 3 }],
  audit: [{ sequence: "1", action: "操作记录样本", actor_id: "user:fixture", target_id: "incident:fixture", details: { status: "resolved" } }]
};
const deferred = () => {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
};
const fixture = (override?: (path: string, url: URL, init?: RequestInit) => Response | Promise<Response> | undefined) => {
  const fetch = vi.fn((input: string, init?: RequestInit) => {
    const url = new URL(input, "http://localhost"), path = url.pathname.split("/").at(-1)!;
    const custom = override?.(path, url, init);
    if (custom) return Promise.resolve(custom);
    if (path === "me") return Promise.resolve(response({ user: { id: "user:operator", name: "测试管理员", email: "operator@example.invalid" }, role: "owner", revision: 1 }));
    if (path === "overview") return Promise.resolve(response(overview));
    if (path === "operations") return Promise.resolve(response(operations));
    if (path === "run-details") return Promise.resolve(response(runDetails));
    if (path === "logout") return Promise.resolve(response({ loggedOut: true }));
    return Promise.resolve(response({ data: resources[path], total: resources[path]?.length || 0 }));
  });
  vi.stubGlobal("fetch", fetch);
  return fetch;
};
const settle = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); }); };
const mount = async () => {
  await act(async () => root.render(<App/>));
  await settle(); await settle();
};
const click = async (label: string) => {
  const item = [...host.querySelectorAll('nav[aria-label="管理导航"] a')].find(b => b.textContent === label) as HTMLElement;
  expect(item).toBeTruthy();
  await act(async () => item.click()); await settle(); await settle();
};
const button = async (label: string) => {
  const item = [...document.querySelectorAll("button")].find(b => b.textContent?.replace(/\s/g, "") === label.replace(/\s/g, "")) as HTMLButtonElement;
  expect(item).toBeTruthy();
  await act(async () => item.click()); await settle();
};
beforeAll(async () => {
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value() {} });
  await import("./records"); await import("./roles"); await import("./incidents"); await import("./overview"); await import("./operations");
});
beforeEach(() => {
  window.history.replaceState({}, "", "/overview");
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, media: "", addListener() {}, removeListener() {},
    addEventListener() {}, removeEventListener() {}, dispatchEvent: () => false })));
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} unobserve() {} });
  const original = window.getComputedStyle;
  vi.stubGlobal("getComputedStyle", (element: Element) => original(element));
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe("Refine Admin navigation and permissions", () => {
  it("keeps existing account and run data available on the previous Runtime API", async () => {
    const fetch = fixture((path, url) => {
      if (path === "account-directory" || url.pathname.includes("/records/")) return response({ code: "not_found" }, 404);
      if (path === "overview") return response({ generatedAt: 1000, totals: overview.totals, health: overview.health });
      if (path in resources) return response(resources[path]);
    });
    await mount();
    await click("账户目录");
    expect(host.textContent).toContain("统一注册目录尚未接入");
    const fallback = host.querySelector<HTMLAnchorElement>('a[href="/accounts?scope=runtime"]');
    expect(fallback).toBeTruthy();
    await act(async () => fallback!.click()); await settle(); await settle();
    expect(host.textContent).toContain("Runtime 账户样本");
    expect(host.textContent).toContain("最近 200 条记录内匹配 1 条");
    await click("任务运行"); await button("详情");
    expect(document.body.textContent).toContain("space:fixture");
    expect(fetch.mock.calls.some(([url]) => url.includes("run-details"))).toBe(false);
  });
  it("shows current Runtime health without inventing service history on the previous Runtime API", async () => {
    fixture(path => path === "operations" ? response({ code: "not_found" }, 404)
      : path === "overview" ? response({ generatedAt: 1000, totals: overview.totals, health: operations.health }) : undefined);
    await mount(); await click("服务与机器");
    expect(host.textContent).toContain("1.00 GB");
    expect(host.textContent).toContain("更多服务检查与采样历史尚未接入");
    expect(host.textContent).not.toContain("打开页面后开始按需采样");
  });
  it("does not fall back to a legacy read when the Runtime denies the new request", async () => {
    const fetch = fixture((path, url) => url.pathname.endsWith("/records/runs")
      ? response({ code: "platform_admin_required" }, 403) : undefined);
    await mount(); await click("任务运行");
    expect(host.textContent).not.toContain("运行样本");
    expect(fetch.mock.calls.some(([url]) => url === "/v1/platform-admin/runs")).toBe(false);
  });
  it.each([
    ["账户目录", "统一账户样本"], ["云端工作区", "工作区样本"], ["任务运行", "运行样本"],
    ["事件与维护", "事件样本"], ["管理员权限", "权限样本"], ["操作记录", "操作记录样本"], ["服务与机器", "可用内存"]
  ])("switches overview → %s → overview with the matching route and payload", async (label, row) => {
    fixture(); await mount(); expect(host.textContent).toContain("平台健康");
    await click(label); expect(host.querySelector("header h2")?.textContent).toBe(label);
    expect(document.title).toBe(`${label} · Zioon Admin`);
    expect(host.textContent).toContain(row);
    await click("运行概览"); expect(location.pathname).toBe("/overview");
    expect(document.title).toBe("运行概览 · Zioon Admin");
    expect(host.textContent).toContain("平台健康"); expect(host.textContent).not.toContain(row);
  });
  it("does not render a stale overview refresh in the account directory", async () => {
    const stale = deferred(); let requests = 0;
    fixture(path => path === "overview" && ++requests === 2 ? stale.promise : undefined);
    await mount(); await button("刷新数据"); await click("账户目录");
    await act(async () => stale.resolve(response(overview))); await settle();
    expect(host.textContent).toContain("统一账户样本"); expect(host.textContent).not.toContain("平台健康");
  });
  it("keeps an error from a previous route out of the current route", async () => {
    const stale = deferred();
    fixture(path => path === "account-directory" ? stale.promise : undefined);
    await mount(); await click("账户目录"); await click("任务运行");
    await act(async () => stale.resolve(response({ code: "account_directory_unavailable" }, 503))); await settle();
    expect(host.textContent).toContain("运行样本"); expect(host.textContent).not.toContain("统一注册目录暂时不可用");
  });
  it("starts a fresh request when returning to the same route and ignores its cancelled response", async () => {
    const stale = deferred(); let requests = 0;
    fixture(path => path === "account-directory" && ++requests === 1 ? stale.promise : undefined);
    await mount(); await click("账户目录"); await click("任务运行"); await click("账户目录");
    expect(host.textContent).toContain("统一账户样本");
    await act(async () => stale.resolve(response({ data: [{ ...resources["account-directory"][0] as object, name: "过期账户" }], total: 1 })));
    await settle(); expect(host.textContent).not.toContain("过期账户");
    expect(host.textContent).toContain("统一账户样本");
  });
  it("retries a directory outage and shows unlinked accounts without claiming Memory is unused", async () => {
    let fail = true;
    fixture(path => path === "account-directory" && fail ? response({ code: "account_directory_unavailable" }, 503) : undefined);
    await mount(); await click("账户目录");
    expect(host.textContent).toContain("统一注册目录暂时不可用"); fail = false; await button("重试");
    expect(host.textContent).toContain("统一账户样本"); expect(host.textContent).toContain("未关联");
    await button("详情"); expect(document.body.textContent).not.toContain("统计未配置");
  });
  it("shows unified registration and Runtime metrics with distinct labels", async () => {
    fixture(); await mount();
    expect(host.textContent).toContain("全平台注册账户31");
    expect(host.textContent).toContain("Runtime 有效账户12");
  });
  it("uses real server pagination from a direct URL, preserving the reported total", async () => {
    window.history.replaceState({}, "", "/accounts?currentPage=3&pageSize=10");
    const fetch = fixture((path, url) => path === "account-directory" ? response({ data: resources[path], total: 31 }) : undefined);
    await mount();
    const call = fetch.mock.calls.find(([url]) => url.includes("account-directory"));
    expect(call).toBeTruthy();
    const params = new URL(call![0], "http://localhost").searchParams;
    expect(params.get("page")).toBe("3"); expect(params.get("pageSize")).toBe("10");
    expect(host.textContent).toContain("共 31 条");
  });
  it("distinguishes Runtime records through a URL-backed tab", async () => {
    fixture(); await mount(); await click("账户目录");
    const tab = [...host.querySelectorAll('[role="tab"]')].find(b => b.textContent === "Runtime 账户（含历史）") as HTMLElement;
    await act(async () => tab.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle();
    expect(location.search).toContain("scope=runtime"); expect(host.textContent).toContain("Runtime 账户样本");
    expect(document.title).toBe("Runtime 账户 · Zioon Admin");
    expect(host.textContent).not.toContain("统一账户样本");
  });
  it("does not expose write controls to a viewer", async () => {
    fixture(path => path === "me" ? response({ user: { id: "viewer", name: "只读用户" }, role: "viewer" }) : undefined);
    await mount(); await click("管理员权限"); expect(host.textContent).not.toContain("添加管理员");
    await click("事件与维护"); expect(host.textContent).not.toContain("发布事件或维护");
    await button("详情"); expect(document.body.textContent).not.toContain("检查并发布");
  });
  it("shows a permission gate on a revoked session", async () => {
    let denied = false;
    fixture(path => path === "me" && denied ? response({ code: "platform_admin_required" }, 403) : undefined);
    await mount(); denied = true; await button("刷新数据");
    expect(host.textContent).toContain("此账户没有平台管理权限"); expect(host.querySelector('[aria-label="管理导航"]')).toBeNull();
  });
  it("provides recoverable errors for malformed list data", async () => {
    fixture(path => path === "account-directory" ? response({ unexpected: true }) : undefined);
    await mount(); await click("账户目录"); expect(host.textContent).toContain("数据格式异常");
    await click("运行概览"); expect(host.textContent).toContain("平台健康");
  });
  it("submits an edited role with its displayed revision through the existing write endpoint", async () => {
    const fetch = fixture((path, _url, init) => init?.method === "PUT" ? response({ changed: true }) : undefined);
    await mount(); await click("管理员权限"); await button("编辑"); await button("检查并保存"); await button("确认保存");
    const call = fetch.mock.calls.find(([, init]) => init?.method === "PUT");
    expect(call?.[0]).toBe("/v1/platform-admin/roles/user%3Afixture");
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({ role: "viewer", revision: 3 });
  });
  it("does not submit an incomplete incident form", async () => {
    const fetch = fixture(); await mount(); await click("事件与维护"); await button("发布事件或维护");
    await button("检查并发布");
    expect(fetch.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
    expect(document.body.textContent).toContain("请填写标题");
  });
  it("displays first source while excluding Memory aggregates even when supplied upstream", async () => {
    fixture(path => path === "account-directory" ? response({ data: [{ ...resources[path][0] as object,
      memory: { status: "available", fileCount: 4, currentBytes: 2048, lastContentModifiedAt: null, generatedAt: 1000 } }], total: 1 }) : undefined);
    await mount(); await click("账户目录"); await button("详情");
    expect(document.body.textContent).toContain("首次注册来源Memory");
    expect(document.body.textContent).not.toContain("Memory 当前文件数");
    expect(document.body.textContent).not.toContain("2.0 KB");
    expect(document.body.textContent).not.toContain("内容最后修改");
  });
  it("shows machine scope, source semantics and sampled history without claiming continuous monitoring", async () => {
    fixture(); await mount(); await click("服务与机器");
    expect(host.textContent).toContain("1.00 GB");
    expect(host.textContent).toContain("0.50");
    expect(host.textContent).toContain("不是 CPU 使用率");
    expect(host.textContent).toContain("身份发现接口");
    expect(host.textContent).toContain("无人查看时有空档");
    expect(host.textContent).toContain("不能确认生产告警是否已启用");
    expect(host.textContent).not.toContain("Memory 使用统计");
  });
  it("renders unknown host values as unknown rather than zero", async () => {
    fixture(path => path === "operations" ? response({ ...operations, health: { status: "unavailable", checks: [] } }) : undefined);
    await mount(); await click("服务与机器");
    expect(host.textContent).toContain("核数未知");
    expect(host.textContent).toContain("Swap 已用 / 总量未提供");
    expect(host.textContent).not.toContain("0 MB");
  });
  it("fetches run details only on demand and pages event metadata", async () => {
    const fetch = fixture((path, url) => path === "run-details" ? response(url.searchParams.get("after") === "50"
      ? { ...runDetails, events: [{ sequence: 51, type: "tool.result", createdAt: 3000 }], nextAfter: 51 }
      : { ...runDetails, hasMore: true, nextAfter: 50 }) : undefined);
    await mount(); await click("任务运行");
    expect(fetch.mock.calls.some(([url]) => url.includes("run-details"))).toBe(false);
    await button("详情");
    expect(document.body.textContent).toContain("总耗时2.0 秒");
    expect(document.body.textContent).toContain("输入 / 输出 Token— / —");
    await button("下一批事件");
    expect(document.body.textContent).toContain("tool.result");
    const call = fetch.mock.calls.filter(([url]) => url.includes("run-details")).at(-1)!;
    const params = new URL(call[0], "http://localhost").searchParams;
    expect(params.get("spaceId")).toBe("space:fixture"); expect(params.get("runId")).toBe("运行样本");
    expect(params.get("after")).toBe("50");
  });
  it("aborts a pending run detail request when the route is left", async () => {
    const stale = deferred();
    const fetch = fixture(path => path === "run-details" ? stale.promise : undefined);
    await mount(); await click("任务运行"); await button("详情");
    const init = fetch.mock.calls.find(([url]) => url.includes("run-details"))![1]!;
    await click("账户目录");
    expect(init.signal?.aborted).toBe(true);
    await act(async () => stale.resolve(response(runDetails))); await settle();
    expect(document.body.textContent).not.toContain("总耗时2.0 秒");
    expect(host.textContent).toContain("统一账户样本");
  });
  it("recovers a run-detail error with an explicit retry", async () => {
    let fail = true;
    fixture(path => path === "run-details" && fail ? response({ code: "admin_query_timeout" }, 503) : undefined);
    await mount(); await click("任务运行"); await button("详情");
    expect(document.body.textContent).toContain("查询繁忙或超时");
    fail = false; await button("重试");
    expect(document.body.textContent).toContain("总耗时2.0 秒");
  });
  it("follows failure overview links with status and date filters intact", async () => {
    const fetch = fixture(); await mount();
    const link = [...host.querySelectorAll("a")].find(a => a.textContent?.includes("24 小时失败任务"))!;
    await act(async () => link.click()); await settle(); await settle();
    const call = fetch.mock.calls.find(([url]) => url.includes("records/runs"))!;
    const params = new URL(call[0], "http://localhost").searchParams;
    expect(params.get("status")).toBe("failed"); expect(Number(params.get("from"))).toBeGreaterThan(0);
  });
  it("keeps source and date conditions when searching, and clears them together", async () => {
    window.history.replaceState({}, "", "/accounts?filters[0][field]=source&filters[0][operator]=eq&filters[0][value]=memory&filters[1][field]=from&filters[1][operator]=eq&filters[1][value]=1000&filters[2][field]=to&filters[2][operator]=eq&filters[2][value]=86401000");
    const fetch = fixture(); await mount();
    const input = host.querySelector<HTMLInputElement>('input[aria-label="搜索记录"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "统一");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const submit = host.querySelector<HTMLButtonElement>('button[aria-label="提交搜索"]')!;
    await act(async () => submit.click()); await settle(); await settle();
    const call = fetch.mock.calls.filter(([url]) => url.includes("account-directory")).at(-1)!;
    const params = new URL(call[0], "http://localhost").searchParams;
    expect(params.get("source")).toBe("memory"); expect(params.get("from")).toBe("1000");
    expect(params.get("q")).toBe("统一");
    await button("清除筛选"); await settle();
    const cleared = new URL(fetch.mock.calls.filter(([url]) => url.includes("account-directory")).at(-1)![0], "http://localhost");
    expect(cleared.searchParams.has("source")).toBe(false); expect(cleared.searchParams.get("q")).toBe("");
  });
  it("sorts and paginates on the server while preserving source filters", async () => {
    window.history.replaceState({}, "", "/accounts?filters[0][field]=source&filters[0][operator]=eq&filters[0][value]=memory");
    const fetch = fixture(path => path === "account-directory" ? response({ data: resources[path], total: 60 }) : undefined);
    await mount();
    const sort = [...host.querySelectorAll<HTMLButtonElement>(".sort-button")].find(b => b.textContent === "名称")!;
    await act(async () => sort.click()); await settle();
    expect(host.querySelector('th[aria-sort="ascending"]')?.textContent).toBe("名称");
    const next = host.querySelector<HTMLButtonElement>('button[aria-label="下一页"]')!;
    await act(async () => next.click()); await settle();
    const params = new URL(fetch.mock.calls.filter(([url]) => url.includes("account-directory")).at(-1)![0], "http://localhost").searchParams;
    expect(params.get("source")).toBe("memory"); expect(params.get("sort")).toBe("name");
    expect(params.get("order")).toBe("asc"); expect(params.get("page")).toBe("2");
  });
  it("keeps role confirmation and edits recoverable when the last owner is protected", async () => {
    const fetch = fixture((_path, _url, init) => init?.method === "PUT" ? response({ code: "last_platform_owner" }, 409) : undefined);
    await mount(); await click("管理员权限"); await button("编辑"); await button("检查并保存"); await button("确认保存");
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("必须保留至少一位平台负责人");
    const cancel = document.querySelector<HTMLButtonElement>('[role="alertdialog"] button[data-slot="alert-dialog-cancel"]')!;
    await act(async () => cancel.click()); await settle();
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("权限样本");
    await button("检查并保存");
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(fetch.mock.calls.filter(([, init]) => init?.method === "PUT")).toHaveLength(1);
  });
  it("retains an incident after a conflict and retries the same displayed revision", async () => {
    let failed = true;
    const fetch = fixture((_path, _url, init) => init?.method === "PUT"
      ? failed ? response({ code: "revision_conflict" }, 409) : response({ changed: true }) : undefined);
    await mount(); await click("事件与维护"); await button("更新"); await button("检查并发布"); await button("保存并公开");
    expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("记录已被其他管理员修改");
    expect(document.querySelector<HTMLInputElement>("#incident-title")?.value).toBe("事件样本");
    failed = false; await button("保存并公开");
    const writes = fetch.mock.calls.filter(([, init]) => init?.method === "PUT");
    expect(writes).toHaveLength(2);
    expect(JSON.parse(String(writes[1][1]?.body))).toEqual({
      title: "事件样本", message: "公开说明", status: "resolved", impact: "minor", components: ["runtime"], revision: 2,
    });
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
  it("opens the page palette by keyboard and navigates with Enter", async () => {
    fixture(); await mount();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))); await settle();
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.getAttribute("aria-labelledby")).toBeTruthy();
    const input = dialog.querySelector<HTMLInputElement>("input")!;
    expect(document.activeElement).toBe(input);
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "账户");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }); await settle();
    await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle(); await settle();
    expect(location.pathname).toBe("/accounts"); expect(host.textContent).toContain("统一账户样本");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });
  it("closes a detail sheet with Escape and restores focus to the details button", async () => {
    fixture(); await mount(); await click("账户目录");
    const details = [...host.querySelectorAll<HTMLButtonElement>("button")].find(b => b.textContent === "详情")!;
    await act(async () => { details.focus(); details.click(); }); await settle();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); await settle();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(details);
  });
  it("leaves event fields read-only for viewers", async () => {
    fixture(path => path === "me" ? response({ user: { id: "viewer", name: "只读用户" }, role: "viewer" }) : undefined);
    await mount(); await click("事件与维护"); await button("详情");
    expect(document.querySelector<HTMLInputElement>("#incident-title")?.disabled).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>("#incident-message")?.disabled).toBe(true);
    expect(document.querySelector<HTMLButtonElement>("#incident-status")?.disabled).toBe(true);
  });
  it("presents long service names separately from their status and message", async () => {
    const longName = "统一登录与账户身份验证服务（本地长名称示例）";
    fixture(path => path === "overview" ? response({ ...overview, memoryUsageConfigured: true, services: { data: [{
      id: "auth", name: longName, status: "ok", message: "健康接口检查完成", latencyMs: 42,
    }] } }) : undefined);
    await mount();
    expect(host.querySelector(".service-name")?.textContent).toBe(longName);
    expect(host.querySelector(".service-heading .status")?.textContent).toBe("可用");
    expect(host.querySelector(".service-message")?.textContent).toContain("42 ms");
    expect(host.querySelectorAll(".service-checks > div")).toHaveLength(1);
  });
  it("keeps source selection keyboard accessible and sends its value to the server", async () => {
    const fetch = fixture(); await mount(); await click("账户目录");
    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="注册来源"]')!;
    await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle();
    const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(item => item.textContent === "Memory")!;
    expect(option).toBeTruthy();
    await act(async () => option.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle();
    const params = new URL(fetch.mock.calls.filter(([url]) => url.includes("account-directory")).at(-1)![0], "http://localhost").searchParams;
    expect(params.get("source")).toBe("memory");
  });
  it("selects an active account before submitting a new permission grant", async () => {
    const fetch = fixture((_path, _url, init) => init?.method === "PUT" ? response({ changed: true }) : undefined);
    await mount(); await click("管理员权限"); await button("添加管理员"); await button("检查并保存");
    expect(document.body.textContent).toContain("请选择账户");
    const picker = document.querySelector<HTMLButtonElement>('button[aria-label="选择管理员账户"]')!;
    await act(async () => picker.click()); await settle();
    const account = [...document.querySelectorAll<HTMLElement>('[cmdk-item]')].find(item => item.textContent?.includes("Runtime 账户样本"))!;
    await act(async () => account.click()); await settle();
    await button("检查并保存"); await button("确认保存");
    const call = fetch.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(call[0]).toBe("/v1/platform-admin/roles/user%3Afixture");
    expect(JSON.parse(String(call[1]?.body))).toEqual({ role: "viewer", revision: 0 });
  });
  it("uses compact typography in portals as well as their trigger controls", async () => {
    const source = postcss.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "style.css"), "utf8"));
    const rules: string[] = [];
    source.walkRules(rule => { if (rule.parent?.type === "root") rules.push(rule.toString()); });
    const style = document.createElement("style");
    style.textContent = rules.join("\n"); document.head.append(style);
    try {
      fixture(); await mount(); await click("账户目录");
      expect(host.querySelector(".brand")?.textContent).toBe("Zioon");
      const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="注册来源"]')!;
      await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }))); await settle();
      const option = document.querySelector<HTMLElement>('[data-slot="select-item"]')!;
      expect(option).toBeTruthy();
      expect(host.contains(option)).toBe(false);
      expect(getComputedStyle(option).fontSize).toBe(getComputedStyle(trigger).fontSize);
      expect(getComputedStyle(option).lineHeight).toBe("22px");
      await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))); await settle();
      await act(async () => document.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }))); await settle();
      const input = document.querySelector<HTMLInputElement>('[data-slot="command-input"]')!;
      const item = document.querySelector<HTMLElement>('[data-slot="command-item"]')!;
      expect(getComputedStyle(input).fontSize).toBe("14px");
      expect(getComputedStyle(item).fontSize).toBe(getComputedStyle(trigger).fontSize);
    } finally { style.remove(); }
  });
});

describe("Admin CSS layout constraints (without a browser layout engine)", () => {
  const css = postcss.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "style.css"), "utf8"));
  const declaration = (selector: string, property: string, media?: string) => {
    let value: string | undefined;
    css.walkRules(selector, rule => {
      const parent = rule.parent;
      if (media ? parent?.type !== "atrule" || (parent as postcss.AtRule).params !== media : parent?.type === "atrule") return;
      rule.walkDecls(property, decl => { value = decl.value; });
    }); return value;
  };
  it("keeps the workspace shrinkable and tables independently scrollable", () => {
    expect(declaration(".admin-layout", "grid-template-columns")).toBe("216px minmax(0, 1fr)");
    expect(declaration(".admin-content", "min-width")).toBe("0");
    expect(declaration(".admin-content", "max-width")).toBe("1360px");
    expect(declaration(".grid-scroll", "overflow")).toBe("auto");
    expect(declaration(".data-grid table", "table-layout")).toBe("fixed");
  });
  it.each([375, 640, 768, 1024, 1440])("provides bounded workspace rules at %s px", width => {
    const sidebar = width <= 960 ? 0 : 216, gutter = width <= 640 ? 16 : width <= 1200 ? 24 : 32;
    expect(Math.min(width - sidebar, 1360) - 2 * gutter).toBeGreaterThan(300);
    expect(declaration(".admin-sidebar", "display", "(max-width: 960px)")).toBe("none");
    expect(declaration(".admin-content", "padding", "(max-width: 640px)")).toBe("20px 16px 16px");
    expect(declaration(".overview-columns, .operations-columns", "grid-template-columns", "(max-width: 960px)")).toBe("minmax(0, 1fr)");
  });
  it("keeps service labels flexible and excludes the previous grid-column squeeze", () => {
    expect(declaration(".service-heading", "display")).toBe("flex");
    expect(declaration(".service-name", "white-space")).toBe("normal");
    expect(declaration(".service-name", "min-width")).toBe("0");
    let broadGrid = false;
    css.walkRules(rule => { if (/^(?:div|span|strong|\*)$/.test(rule.selector)) rule.walkDecls("display", decl => { if (decl.value === "grid") broadGrid = true; }); });
    expect(broadGrid).toBe(false);
  });
  it("honors reduced motion and keeps detail sheets within the viewport", () => {
    expect(declaration(".detail-sheet[data-slot=\"sheet-content\"]", "width")).toBe("min(560px, 100vw)");
    expect(declaration("*, *::before, *::after", "animation-duration", "(prefers-reduced-motion: reduce)")).toBe(".01ms");
  });
});
