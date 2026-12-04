import { accountError } from "../accounts/account-policy.mjs";
export const searchLiteral = value => value.replace(/[\\%_]/g, "\\$&");
export function recordQuery(params = new URLSearchParams()) {
  const integer = (key, fallback, max) => {
    const value = params.get(key) ?? fallback;
    if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))
      || Number(value) > max) throw accountError(400, "invalid_query");
    return Number(value);
  };
  const q = params.get("q") ?? "", sort = params.get("sort") ?? "", order = params.get("order") ?? "desc";
  if (q.length > 200 || /[\x00-\x1f]/.test(q) || !["asc", "desc"].includes(order)
    || !/^[a-zA-Z_]*$/.test(sort)) throw accountError(400, "invalid_query");
  const date = key => {
    const value = params.get(key);
    if (value === null || value === "") return null;
    if (!/^\d{1,16}$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) > 8640000000000000) throw accountError(400, "invalid_query");
    return Number(value);
  };
  const from = date("from"), to = date("to");
  const status = params.get("status") || "", source = params.get("source") || "", verified = params.get("verified") || "";
  if (!/^[a-z_]{0,40}$/.test(status) || !["", "unknown", "direct", "memory", "workbench", "adc"].includes(source)
    || !["", "true", "false"].includes(verified) || from !== null && to !== null && from >= to) throw accountError(400, "invalid_query");
  return { page: integer("page", 1, 100000), pageSize: integer("pageSize", 25, 100), q: q.trim(), sort, order,
    status, source, verified, from, to };
}
