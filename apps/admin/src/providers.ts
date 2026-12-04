import type { AuthProvider, DataProvider, AccessControlProvider, HttpError } from "@refinedev/core";

export type Operator = { id: string; user: { id: string; name: string; email: string }; role: "owner" | "operator" | "viewer"; revision: number; preview?: boolean };
export type Row = { id: string; [key: string]: any };
export type Page = { data: Row[]; total: number; generatedAt: number; page: number; pageSize: number };
export const roleNames: Record<string, string> = { owner: "平台负责人", operator: "运营管理员", viewer: "只读管理员" };
export const errorMessages: Record<string, string> = {
  revision_conflict: "记录已被其他管理员修改，请刷新后重新打开。",
  last_platform_owner: "必须保留至少一位平台负责人。",
  active_account_required: "此账户已停用，请选择有效账户。",
  account_directory_not_configured: "统一注册目录尚未接入。接入后可查看所有产品共用的注册账户。",
  account_directory_unavailable: "统一注册目录暂时不可用，请重试。",
  authentication_required: "登录已过期，请重新登录。",
  platform_admin_required: "此账户没有平台管理权限。",
  invalid_query: "查询条件无效，请调整后重试。",
  invalid_input: "请检查填写的内容。",
  admin_query_timeout: "查询繁忙或超时，请稍后重试。",
  not_found: "记录已不存在，请刷新列表。",
};
export async function api(path: string, method = "GET", body?: unknown, signal?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  if (signal?.aborted) cancel();
  signal?.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 15000);
  try {
    const response = await fetch(`/v1/platform-admin/${path}`, { method, credentials: "same-origin",
      headers: { accept: "application/json", ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal });
    const value = await response.json().catch(() => null);
    if (!response.ok || value === null) {
      const code = value?.code ?? "unexpected_response";
      throw { name: code, message: errorMessages[code] ?? "数据暂时无法读取，请重试。", statusCode: response.status >= 400 ? response.status : 502 } satisfies HttpError;
    }
    return value;
  } catch (error) {
    if (controller.signal.aborted && !signal?.aborted)
      throw { name: "request_timeout", message: "请求超时，请稍后重试。", statusCode: 504 } satisfies HttpError;
    throw error;
  } finally { clearTimeout(timer); signal?.removeEventListener("abort", cancel); }
}
let identity: Operator | null = null;
let identityFlight: Promise<Operator> | null = null;
export let authFailure = "checking";
async function me(): Promise<Operator> {
  if (!identityFlight) {
    identityFlight = api("me").then(value => {
      if (!value?.user?.id || !["owner", "operator", "viewer"].includes(value.role)) {
        throw { message: "访问权限暂时无法确认，请重试。", statusCode: 502 };
      }
      identity = { ...value, id: value.user.id };
      authFailure = "ready";
      return identity!;
    }).finally(() => { identityFlight = null; });
  }
  return identityFlight;
}
export const authProvider: AuthProvider = {
  login: async () => { window.location.assign(`/api/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`); return { success: true }; },
  logout: async () => {
    const result = await fetch("/v1/account/logout", { method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json" }, body: "{}" });
    if (!result.ok) return { success: false, error: { name: "logout_failed", message: "退出尚未完成，请重试。" } };
    identity = null;
    authFailure = "login";
    return { success: true, redirectTo: "/" };
  },
  check: async () => {
    try { await me(); return { authenticated: true }; }
    catch (error: any) {
      identity = null;
      authFailure = error.statusCode === 401 ? "login" : error.statusCode === 403 ? "denied" : "unavailable";
      return { authenticated: false, error };
    }
  },
  getIdentity: () => me(),
  getPermissions: async () => (await me()).role,
  onError: async (error: HttpError) => {
    if (error.statusCode === 401 || error.statusCode === 403) {
      identity = null;
      authFailure = error.statusCode === 401 ? "login" : "denied";
      return { logout: false, redirectTo: "/access", error };
    }
    return { error };
  },
};
export const accessControlProvider: AccessControlProvider = {
  can: async ({ resource, action }) => {
    const current = identity ?? await me();
    const write = ["create", "edit", "delete"].includes(action);
    return { can: !write || resource === "roles" && current.role === "owner"
      || resource === "incidents" && ["owner", "operator"].includes(current.role) };
  },
};
const idFor = (resource: string, row: any) => resource === "runs" ? (typeof row.space_id === "string" && typeof row.run_id === "string"
  && row.space_id && row.run_id ? JSON.stringify([row.space_id, row.run_id]) : "") : String(row.id ?? row.run_id ?? row.user_id
  ?? (resource === "workspaces" ? row.account_id : row.sequence));
export const routeUnavailable = (error: unknown) => (error as HttpError | undefined)?.statusCode === 404
  && (error as HttpError | undefined)?.name === "not_found";
const legacyRecords: Record<string, { search: string[]; date: string; sorts: string[]; max?: number }> = {
  accounts: { search: ["id", "name", "email"], date: "created_at", sorts: ["created_at", "name", "email"], max: 200 },
  workspaces: { search: ["account_id", "workspace_id", "status"], date: "updated_at", sorts: ["updated_at", "status"], max: 200 },
  runs: { search: ["run_id", "space_id", "status"], date: "updated_at", sorts: ["updated_at", "status"], max: 100 },
  roles: { search: ["user_id", "name", "email"], date: "updated_at", sorts: ["updated_at", "name", "role"] },
  incidents: { search: ["id", "title", "message", "status"], date: "updatedAt", sorts: ["updatedAt", "title", "status"], max: 100 },
  audit: { search: ["actor_id", "target_id", "action"], date: "created_at", sorts: ["created_at"], max: 200 },
};
async function legacyList(resource: string, params: URLSearchParams, signal?: AbortSignal) {
  const config = legacyRecords[resource];
  const rows = await api(resource, "GET", undefined, signal);
  if (!Array.isArray(rows)) return rows;
  const needle = params.get("q")?.trim().toLowerCase();
  const status = params.get("status"), from = params.get("from"), to = params.get("to");
  const data = rows.filter(row => row && (!needle || config.search.some(key => String(row[key] ?? "").toLowerCase().includes(needle)))
    && (!status || row.status === status)
    && (!from || row[config.date] != null && Number(row[config.date]) >= Number(from))
    && (!to || row[config.date] != null && Number(row[config.date]) < Number(to)));
  const sort = params.get("sort");
  if (sort && config.sorts.includes(sort)) {
    const direction = params.get("order") === "asc" ? 1 : -1;
    data.sort((a, b) => direction * (sort.endsWith("_at") || sort.endsWith("At")
      ? (Number(a[sort]) || 0) - (Number(b[sort]) || 0)
      : String(a[sort] ?? "").localeCompare(String(b[sort] ?? ""))));
  }
  const size = Number(params.get("pageSize")), offset = (Number(params.get("page")) - 1) * size;
  return { data: data.slice(offset, offset + size), total: data.length, legacy: true, limit: config.max };
}
export const dataProvider: DataProvider = {
  getApiUrl: () => "/v1/platform-admin",
  getList: async ({ resource, pagination, filters, sorters, meta }) => {
    const search = filters?.find(filter => "field" in filter && filter.field === "q") as { value?: string } | undefined;
    const params = new URLSearchParams({ page: String(pagination?.currentPage ?? 1),
      pageSize: String(pagination?.pageSize ?? 25), q: search?.value ?? "",
      ...(sorters?.[0] ? { sort: sorters[0].field, order: sorters[0].order } : {}) });
    for (const filter of filters || []) if ("field" in filter && ["status", "source", "verified", "from", "to"].includes(filter.field)
      && filter.value !== "" && filter.value !== null && filter.value !== undefined) params.set(filter.field, String(filter.value));
    const result = await api(`${resource === "account-directory" ? resource : `records/${resource}`}?${params}`, "GET", undefined, meta?.signal)
      .catch(error => {
        if (!routeUnavailable(error) || !Object.hasOwn(legacyRecords, resource)) throw error;
        return legacyList(resource, params, meta?.signal);
      });
    if (!Array.isArray(result.data) || !Number.isSafeInteger(result.total) || result.total < 0
      || result.data.some((row: any) => !row || typeof row !== "object" || !idFor(resource, row)
        || idFor(resource, row) === "undefined"
        || resource === "account-directory" && (typeof row.name !== "string" || typeof row.email !== "string"
          || typeof row.emailVerified !== "boolean" || !Number.isSafeInteger(row.adc?.ownedDeviceCount)
          || row.runtime !== null && (!row.runtime?.accountId || typeof row.runtime.status !== "string"))
        || resource === "incidents" && (!Array.isArray(row.components) || typeof row.title !== "string")) ) {
      throw { message: "数据格式异常，请重试。", statusCode: 502 };
    }
    return { data: result.data.map((row: any) => ({ ...row, id: idFor(resource, row) })), total: result.total,
      ...(result.legacy && { legacy: true, limit: result.limit }) };
  },
  getOne: async ({ resource, meta }) => {
    if (resource === "me") return { data: await me() as any };
    const path = resource === "run-details" ? `${resource}?${new URLSearchParams({
      spaceId: meta?.spaceId, runId: meta?.runId, after: String(meta?.after || 0)
    })}` : resource;
    const data = await api(path, "GET", undefined, meta?.signal).catch(async error => {
      if (resource !== "operations" || !routeUnavailable(error)) throw error;
      const overview = await api("overview", "GET", undefined, meta?.signal);
      return { legacy: true, generatedAt: overview.generatedAt, health: overview.health,
        services: { data: [] }, history: [] };
    });
    return { data };
  },
  create: async ({ resource, variables }) => ({ data: await api(resource, "POST", variables) }),
  update: async ({ resource, id, variables }) => ({
    data: { ...await api(`${resource}/${encodeURIComponent(String(id))}`, "PUT", variables), id } as any
  }),
  deleteOne: async () => { throw { message: "此记录不支持删除。", statusCode: 405 }; },
};
