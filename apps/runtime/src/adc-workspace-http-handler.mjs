import { resourceError } from "./execution-resource-store.mjs";
export function createAdcWorkspaceHttpHandler({ service, maxBytes = 64 * 1024 }) {
  return async (request, response) => {
    const url = new URL(request.url, "http://runtime"), base = "/v1/adc-workspaces";
    if (url.pathname !== base && !url.pathname.startsWith(`${base}/`)) return false;
    const call = { principal: request.zionPrincipal, origin: request.headers.origin };
    const read = async (limit = maxBytes) => {
      const chunks = []; let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > limit) throw resourceError("adc_workspace_body_too_large", 413);
        chunks.push(chunk);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
      catch { throw resourceError("adc_workspace_invalid_json", 422); }
    };
    const rest = url.pathname.slice(base.length).split("/").filter(Boolean).map(decodeURIComponent);
    let value;
    if (!rest.length && request.method === "GET") value = await service.list(call);
    else if (rest[0] === "sessions" && rest.length === 1 && request.method === "POST") value = await service.open(call, await read());
    else if (rest[0] === "consents" && rest.length === 1 && request.method === "POST") value = await service.consent(call, await read());
    else if (rest[0] === "consents" && rest[2] === "exchange" && rest.length === 3 && request.method === "POST") value = await service.exchange(call, rest[1]);
    else if (rest[0] === "sessions" && rest[2] === "ticket" && rest.length === 3 && request.method === "POST") value = await service.ticket(call, rest[1]);
    else if (rest[0] === "sessions" && rest[2] === "files" && rest.length === 3 && request.method === "POST") value = await service.file(call, rest[1], await read(6 * 1048576 + maxBytes));
    else if (rest[0] === "sessions" && rest[2] === "terminals" && rest.length === 3 && request.method === "POST") value = { session: await service.registerTerminal(call, rest[1], await read()) };
    else if (rest[0] === "sessions" && rest.length === 2 && request.method === "DELETE") value = await service.close(call, rest[1]);
    else if (rest[0] === "terminals" && rest.length === 2 && request.method === "GET") value = { session: await service.getTerminal(call, rest[1]) };
    else throw resourceError("adc_workspace_route_not_found", 404);
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(value));
    return true;
  };
}
