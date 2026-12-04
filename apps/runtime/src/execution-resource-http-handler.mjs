import { resourceError } from "./execution-resource-store.mjs";
export function createExecutionResourceHttpHandler({ service, maxBytes = 64 * 1024 }) {
  return async (request, response) => {
    const path = new URL(request.url, "http://runtime").pathname;
    if (!path.startsWith("/v1/execution-resources")) return false;
    const context = { principal: request.zionPrincipal, origin: request.headers.origin };
    if (!context.principal) throw resourceError("resource_account_required");
    const read = async () => {
      let data = "", bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > maxBytes) throw resourceError("resource_body_too_large", 413);
        data += chunk.toString();
      }
      return JSON.parse(data || "{}");
    };
    let result;
    if (path === "/v1/execution-resources" && request.method === "GET") result = await service.list(context);
    else if (/^\/v1\/execution-resources\/erb_[a-f0-9]{32}\/inspect$/.test(path) && request.method === "GET")
      result = await service.inspect(context, path.split("/")[3]);
    else if (/^\/v1\/execution-resources\/erb_[a-f0-9]{32}\/legacy-drain$/.test(path) && request.method === "PATCH")
      result = await service.legacyDrain(context, path.split("/")[3], await read());
    else if (/^\/v1\/execution-resources\/erb_[a-f0-9]{32}\/dry-run$/.test(path) && request.method === "POST")
      result = await service.dryRun(context, path.split("/")[3], await read());
    else if (path === "/v1/execution-resources/discover" && request.method === "POST") result = await service.discover(context);
    else if (path === "/v1/execution-resources" && request.method === "POST") result = await service.register(context, await read());
    else if (/^\/v1\/execution-resources\/erb_[a-f0-9]{32}\/delegations$/.test(path) && request.method === "POST")
      result = await service.delegate(context, path.split("/")[3], await read());
    else if (/^\/v1\/execution-resources\/delegations\/adg_[a-f0-9]{32}$/.test(path) && request.method === "DELETE")
      result = await service.revokeDelegation(context, path.split("/").at(-1));
    else if (/^\/v1\/execution-resources\/erb_[a-f0-9]{32}$/.test(path) && request.method === "PATCH")
      result = await service.update(context, path.split("/").at(-1), await read());
    else throw resourceError("resource_route_not_found", 404);
    response.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    response.end(JSON.stringify(result));
    return true;
  };
}
