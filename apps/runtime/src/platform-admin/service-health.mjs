export async function boundedJson(response, max = 262144) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty response");
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) { await reader.cancel(); throw new Error("Response too large"); }
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally { reader.releaseLock(); }
}

export function createAdminServiceHealth({
  issuer = process.env.ZIOON_ACCOUNT_ISSUER,
  adcOrigin = process.env.ZIOON_ADC_ORIGIN,
  memoryOrigin = process.env.ZION_MEMORY_SERVICE_URL, fetchImpl = fetch, now = Date.now
} = {}) {
  const definitions = [
    ["auth", "统一登录", issuer, "/.well-known/openid-configuration"],
    ["adc", "ADC", adcOrigin, "/health"],
    ["memory", "Memory", memoryOrigin, "/health"]
  ].map(([id, name, origin, path]) => {
    const checkType = id === "auth" ? "discovery" : "liveness";
    if (!origin) return { id, name, url: null, checkType };
    const url = new URL(origin);
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/"
      || !(url.protocol === "https:" || url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname))) {
      throw new Error(`Invalid ${id} health origin`);
    }
    return { id, name, url: new URL(path, url), origin: url.origin, checkType };
  });
  return async () => {
    const data = await Promise.all(definitions.map(async ({ id, name, url, origin, checkType }) => {
      if (!url) return { id, name, checkType, checkedAt: null, status: "not_configured", message: "尚未配置健康检查" };
      const start = now();
      try {
        const response = await fetchImpl(url, { redirect: "error", signal: AbortSignal.timeout(2500) });
        if (!response.ok) throw new Error("http");
        const value = await boundedJson(response, 65536);
        if (id === "auth" ? value.issuer !== origin : value.ok !== true && value.status !== "ok") throw new Error("health");
        return { id, name, checkType, status: "ok", message: id === "auth" ? "身份服务发现接口可用" : "健康接口可用",
          latencyMs: Math.max(0, now() - start), checkedAt: now() };
      } catch { return { id, name, checkType, status: "unavailable", message: "健康检查未通过，请检查服务或网络", checkedAt: now() }; }
    }));
    return { generatedAt: now(), data };
  };
}
