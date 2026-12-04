import { Buffer } from "node:buffer";
import { createPluginDevelopmentService } from "./plugin-development-service.mjs";

const ROOT = "/v1/workbench-state/plugin-development";
const failure = (statusCode, code, message) => Object.assign(new Error(message), { statusCode, code });
const json = (response, status, value) => {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
};
async function readBody(request) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > 256000) throw failure(413, "request_too_large", "Development request exceeds 256 KiB");
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); }
  catch { throw failure(400, "invalid_json", "Invalid development registration JSON"); }
}

export function createPluginDevelopmentHttpHandler(options) {
  const service = options.service || createPluginDevelopmentService(options);
  return async (request, response, url) => {
    if (url.pathname !== ROOT && !url.pathname.startsWith(`${ROOT}/`)) return false;
    try {
      const context = { principal: request.zionPrincipal };
      service.userFor(context);
      const method = request.method, path = url.pathname.slice(ROOT.length);
      const source = path.match(/^\/([^/]+)\/source\/(snapshot|build|watch-start|watch-next|watch-stop)$/);
      const build = path.match(/^\/([^/]+)\/builds(?:\/([a-f0-9]{64})\/(.+))?$/);
      let value;
      if (!path && method === "GET") value = await service.snapshot(context);
      else if (path === "/source" && method === "POST") value = await service.discover(context, await readBody(request));
      else if (source && method === "POST")
        value = await service.sourceOperation(context, decodeURIComponent(source[1]), source[2], await readBody(request));
      else if (build && method === "GET" && build[2]) {
        const file = decodeURIComponent(build[3]);
        const content = await service.readBuild(context, decodeURIComponent(build[1]), build[2], file);
        const type = file.endsWith(".css") ? "text/css" : /\.(mjs|js|cjs)$/.test(file) ? "text/javascript"
          : file.endsWith(".json") || file === "__revision" ? "application/json" : "text/plain";
        response.writeHead(200, { "content-type": `${type}; charset=utf-8`, "content-length": Buffer.byteLength(content),
          "cache-control": "private, max-age=0, must-revalidate", etag: `"${build[2]}"`, "x-content-type-options": "nosniff" });
        response.end(content);
        return true;
      } else if (build && method === "PUT" && !build[2])
        value = await service.publish(context, decodeURIComponent(build[1]), await readBody(request));
      else if (!path && method === "PUT") {
        const body = await readBody(request);
        value = await service.register(context, body.record, body.expectedRevision);
      } else if (/^\/[^/]+$/.test(path) && method === "DELETE") {
        const body = await readBody(request);
        value = await service.remove(context, decodeURIComponent(path.slice(1)), body.expectedRevision);
      } else throw failure(405, "method_not_allowed", "Unsupported development operation");
      json(response, 200, value);
    } catch (error) {
      json(response, error.statusCode || 500, { error: error.message, code: error.code || "development_error" });
    }
    return true;
  };
}
