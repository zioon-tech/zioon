import assert from "node:assert/strict";
const origin = process.env.ZIOON_ADMIN_PREVIEW_ORIGIN || "http://127.0.0.1:5190";
const base = new URL(origin);
assert.ok(["127.0.0.1", "localhost", "[::1]"].includes(base.hostname), "Check requires a local preview");
const checks = [];
async function request(path, options = {}) {
  const response = await fetch(new URL(path, base), { redirect: "error", ...options,
    headers: { origin: base.origin, "content-type": "application/json", ...options.headers } });
  assert.equal(response.status, options.expectedStatus || 200, `${path}: unexpected status`);
  return response;
}
async function json(path, options) { return (await request(`/v1/platform-admin/${path}`, options)).json(); }
const me = await json("me");
assert.equal(me.preview, true); assert.equal(me.role, "owner");
checks.push("独立预览身份与负责人权限");
for (const path of ["/overview", "/operations", "/accounts", "/workspaces", "/runs", "/roles", "/incidents", "/audit"]) {
  const page = await request(path);
  assert.match(page.headers.get("content-type"), /text\/html/);
  const html = await page.text();
  for (const asset of [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map(match => match[1])) {
    const response = await request(asset);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
}
checks.push("八个页面入口与实际构建资源");
const html = await (await request("/overview")).text();
assert.match(html, /<title>Zioon Admin · 平台管理<\/title>/);
for (const icon of ["/favicon.svg?v=1", "/zioon-icon-192.png?v=1", "/zioon-apple-touch-icon.png"]) {
  assert.ok(html.includes(`href="${icon}"`));
  const response = await request(icon);
  assert.match(response.headers.get("content-type"), icon.includes(".svg") ? /image\/svg\+xml/ : /image\/png/);
  assert.ok((await response.arrayBuffer()).byteLength > 100);
}
checks.push("页面标题、SVG / PNG 标签页图标与 Apple 图标");
const first = await json("account-directory?page=1&pageSize=10");
const second = await json("account-directory?page=2&pageSize=10");
assert.equal(first.total, 43); assert.equal(first.data.length, 10); assert.equal(second.data.length, 10);
assert.equal(new Set([...first.data, ...second.data].map(row => row.id)).size, 20);
const source = await json("account-directory?source=memory&verified=true");
assert.ok(source.data.length > 0 && source.data.every(row => row.registrationSource === "memory" && row.emailVerified));
assert.ok(first.data.every(row => !("memory" in row)));
checks.push("真实目录分页、来源及验证组合筛选、默认无 Memory 汇总");
for (const resource of ["accounts", "workspaces", "runs", "roles", "incidents", "audit"]) {
  const result = await json(`records/${resource}`);
  assert.ok(Array.isArray(result.data) && result.total >= 1);
}
const failed = await json("records/runs?status=failed");
assert.ok(failed.data.length > 0 && failed.data.every(row => row.status === "failed"));
checks.push("六类业务列表及失败任务筛选");
const operations = await json("operations"), overview = await json("overview");
assert.ok(operations.health.system.memory.availableBytes > 0);
assert.ok(operations.services.data.every(row => row.checkType && row.checkedAt));
assert.ok(operations.history.length >= 1 && operations.history.length <= 120);
assert.equal(operations.monitoring.continuousAlerts, "external_setup_required");
assert.equal("memoryUsageConfigured" in overview, false);
checks.push("机器健康、服务检查类型和有界采样历史");
const detailParams = new URLSearchParams({ spaceId: failed.data[0].space_id, runId: failed.data[0].run_id });
const details = await json(`run-details?${detailParams}`);
assert.equal(details.events.length, 50); assert.equal(details.hasMore, true); assert.equal(details.run.failure.code, "timeout");
detailParams.set("after", String(details.nextAfter));
assert.equal((await json(`run-details?${detailParams}`)).events.length, 11);
checks.push("按需任务故障详情和实际事件分页");
const role = (await json("records/roles")).data.find(row => row.user_id === me.user.id);
const rejection = await json(`roles/${encodeURIComponent(me.user.id)}`, { method: "PUT", expectedStatus: 409,
  body: JSON.stringify({ role: "viewer", revision: role.revision }) });
assert.equal(rejection.code, "last_platform_owner");
assert.equal((await json("me")).role, "owner");
checks.push("实际 HTTP 写接口保留最后负责人保护");
const current = (await json("records/incidents")).data[0];
const values = { title: current.title, message: current.message, status: current.status,
  impact: current.impact, components: current.components, revision: current.revision };
const saved = await json(`incidents/${encodeURIComponent(current.id)}`, { method: "PUT", body: JSON.stringify(values) });
assert.equal(saved.revision, current.revision + 1);
const conflict = await json(`incidents/${encodeURIComponent(current.id)}`, { method: "PUT", expectedStatus: 409, body: JSON.stringify(values) });
assert.equal(conflict.code, "revision_conflict");
const audit = await json("records/audit");
assert.ok(audit.data.some(row => row.action === "platform.incident_updated" && row.details.after.revision === saved.revision));
checks.push("实际事件更新、并发版本冲突和持久审计");
console.log(JSON.stringify({ preview: base.origin, checks, status: "passed", note: "仅更新本地示例事件，不联系生产服务" }, null, 2));
