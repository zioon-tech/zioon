import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";

/** Application-owned distribution. ADC only consumes its generic package format. */
export function createDeviceComponentRelease(directory) {
  let loaded;
  async function release() {
    if (loaded) return loaded;
    try {
      const descriptor = JSON.parse(await readFile(join(directory, "release.json"), "utf8"));
      if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(descriptor.providerId || "")
        || !/^[a-f0-9]{64}$/.test(descriptor.sha256 || "")
        || !/^zioon-provider-[a-zA-Z0-9.-]+\.zip$/.test(descriptor.fileName || ""))
        throw new Error("Invalid component release");
      const bytes = await readFile(join(directory, descriptor.fileName));
      if (bytes.length > 16 * 1024 * 1024 || createHash("sha256").update(bytes).digest("hex") !== descriptor.sha256)
        throw new Error("Component release integrity mismatch");
      loaded = { descriptor, bytes };
      return loaded;
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }
  return {
    async descriptor() {
      const value = await release();
      return value ? { ...value.descriptor,
        downloadPath: `/downloads/zioon-device/${value.descriptor.fileName}` } : null;
    },
    async handleHttp(request, response, url) {
      if (!url.pathname.startsWith("/downloads/zioon-device/")) return false;
      const value = await release();
      if (!value || url.pathname !== `/downloads/zioon-device/${value.descriptor.fileName}`) {
        response.writeHead(404, { "cache-control": "no-store" }); response.end(); return true;
      }
      if (!["GET", "HEAD"].includes(request.method)) {
        response.writeHead(405, { allow: "GET, HEAD" }); response.end(); return true;
      }
      response.writeHead(200, { "content-type": "application/zip", "content-length": value.bytes.length,
        "content-disposition": `attachment; filename="${value.descriptor.fileName}"`,
        "cache-control": "public, max-age=31536000, immutable", "x-content-type-options": "nosniff",
        etag: `"${value.descriptor.sha256}"` });
      response.end(request.method === "HEAD" ? undefined : value.bytes);
      return true;
    }
  };
}
