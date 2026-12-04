import { resourceError } from "./execution-resource-store.mjs";

export function createAdcConnectionHttpHandler({ connection, accessControl, maxBytes = 16 * 1024 }) {
  return async (request, response) => {
    if (new URL(request.url, "http://runtime").pathname !== "/v1/adc/connection") return false;
    if (request.zionPrincipal?.kind !== "account") throw resourceError("adc_account_required", 403);
    if (!["GET", "POST"].includes(request.method)) throw resourceError("adc_connection_method_invalid", 405);
    let input = { action: "status" };
    if (request.method === "POST") {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw resourceError("adc_connection_body_too_large", 413);
        chunks.push(chunk);
      }
      try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); }
      catch { throw resourceError("adc_connection_invalid_json", 422); }
      if (!input || typeof input !== "object" || Array.isArray(input)
        || !["status", "connect", "finish", "disconnect"].includes(input.action))
        throw resourceError("adc_connection_action_invalid", 422);
    }
    if (input.action !== "status") await accessControl.requireScope(request.zionPrincipal, "run.execute");
    const result = await connection.command(input, {
      principal: request.zionPrincipal, origin: request.headers.origin
    });
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result));
    return true;
  };
}
