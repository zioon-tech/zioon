import { readFile } from "node:fs/promises";
import { accountError } from "../accounts/account-policy.mjs";
import { boundedJson } from "./service-health.mjs";

const unavailable = () => accountError(503, "account_directory_unavailable");
export async function createAdminDirectoryClient({
  endpoint = process.env.ZIOON_ADMIN_DIRECTORY_URL,
  tokenFile = process.env.ZIOON_ADMIN_DIRECTORY_TOKEN_FILE,
  issuer = process.env.ZIOON_ACCOUNT_ISSUER, fetchImpl = fetch
} = {}) {
  if (!endpoint && !tokenFile) return null;
  if (!endpoint || !tokenFile || !issuer) throw new Error("Admin directory requires URL, token file and account issuer");
  const url = new URL(endpoint);
  if (url.username || url.password || url.search || url.hash
    || url.pathname !== "/api/v1/zioon/admin/account-directory"
    || !(url.protocol === "https:" || url.protocol === "http:"
      && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) {
    throw new Error("Invalid admin directory endpoint");
  }
  const token = (await readFile(tokenFile, "utf8")).trim();
  if (!/^[A-Za-z0-9_-]{43,256}$/.test(token)) throw new Error("Invalid admin directory token");
  const expectedIssuer = issuer.replace(/\/+$/, "");
  return {
    issuer: expectedIssuer,
    async list(query) {
      const target = new URL(url);
      for (const [key, value] of Object.entries(query)) if (value !== null && value !== undefined && value !== "")
        target.searchParams.set(key, String(value));
      try {
        const response = await fetchImpl(target, {
          headers: { accept: "application/json", authorization: `Bearer ${token}` },
          redirect: "error", signal: AbortSignal.timeout(6000)
        });
        if (!response.ok) throw unavailable();
        // Bound the body before parsing. Do not forward upstream errors or extra fields.
        const body = await boundedJson(response);
        if (body.issuer !== expectedIssuer || !Number.isSafeInteger(body.total) || body.total < 0
          || body.page !== query.page || body.pageSize !== query.pageSize
          || !Number.isSafeInteger(body.generatedAt)
          || !Array.isArray(body.data) || body.data.length > query.pageSize
          || body.data.some(row => !row || typeof row.id !== "string" || !row.id || row.id.length > 256
            || typeof row.name !== "string" || row.name.length > 1024
            || typeof row.email !== "string" || row.email.length > 1024
            || typeof row.emailVerified !== "boolean" || !Number.isFinite(row.createdAt)
            || !Number.isFinite(row.updatedAt) || !Number.isSafeInteger(row.adc?.ownedDeviceCount)
            || row.adc.ownedDeviceCount < 0)
          || new Set(body.data.map(row => row.id)).size !== body.data.length) throw unavailable();
        return { issuer: expectedIssuer, generatedAt: body.generatedAt, total: body.total,
          page: body.page, pageSize: body.pageSize, data: body.data.map(row => ({
            id: row.id, name: row.name, email: row.email, emailVerified: row.emailVerified,
            createdAt: row.createdAt, updatedAt: row.updatedAt,
            registrationSource: ["direct", "memory", "workbench", "adc"].includes(row.registrationSource) ? row.registrationSource : "unknown",
            adc: { ownedDeviceCount: row.adc.ownedDeviceCount }
          })) };
      } catch { throw unavailable(); }
    }
  };
}
