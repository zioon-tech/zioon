import { createServer } from "node:http";
import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createWorkbenchStaticHttpHandler
} from "../src/workbench-static-http-handler.mjs";

const resources = [];

async function createHarness(usePointer = false, options = {}) {
  const directory = mkdtempSync(join(tmpdir(), "zion-workbench-static-"));
  mkdirSync(join(directory, "assets"));
  mkdirSync(join(directory, "mobile"));
  mkdirSync(join(directory, "mobile", "assets"));
  writeFileSync(
    join(directory, "index.html"),
    "<!doctype html><title>Zion</title>",
    "utf8"
  );
  writeFileSync(join(directory, "assets", "app.js"), "export {};\n", "utf8");
  writeFileSync(
    join(directory, "mobile", "index.html"),
    "<!doctype html><title>Zion Mobile</title>",
    "utf8"
  );
  writeFileSync(
    join(directory, "mobile", "assets", "mobile.js"),
    "export {};\n",
    "utf8"
  );
  const root = usePointer ? join(directory, "current") : directory;
  if (usePointer) symlinkSync(directory, root);
  const handler = await createWorkbenchStaticHttpHandler({ root, ...options });
  const server = createServer(async (request, response) => {
    const url = new URL(
      request.url || "/",
      `http://${request.headers.host || "127.0.0.1"}`
    );
    if (!await handler(request, response, url)) {
      response.writeHead(404);
      response.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  const result = {
    directory,
    server,
    url: `http://127.0.0.1:${address.port}`
  };
  resources.push(result);
  return result;
}

afterEach(async () => {
  for (const resource of resources.splice(0)) {
    await new Promise((resolve) => resource.server.close(resolve));
    rmSync(resource.directory, { recursive: true, force: true });
  }
});

describe("Workbench static HTTP handler", () => {
  it("allows embedding the media bridge and displaying native blob PDF frames without object embeds", async () => {
    const harness = await createHarness();
    mkdirSync(join(harness.directory, "file-preview"));
    for (const name of ["player.html", "other.html"]) {
      writeFileSync(join(harness.directory, "file-preview", name), "<title>preview</title>");
    }
    const player = await fetch(`${harness.url}/file-preview/player.html`);
    expect(player.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(player.headers.get("content-security-policy")).toContain("frame-ancestors 'self'");
    expect(player.headers.get("content-security-policy")).toContain("object-src 'none'");
    expect(player.headers.get("content-security-policy")).toContain("frame-src 'self' blob: https:");
    expect(player.headers.get("content-security-policy")).toContain("worker-src 'self' blob:");
    expect(player.headers.get("cache-control")).toBe("no-cache");
    for (const path of ["/", "/file-preview/other.html", "/file-preview/player"]) {
      const response = await fetch(`${harness.url}${path}`);
      expect(response.headers.get("x-frame-options")).toBe("DENY");
      expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(response.headers.get("content-security-policy")).toContain("object-src 'none'");
    }
  });
  it("serves preview worker and player scripts as revalidated JavaScript for GET and HEAD", async () => {
    const harness = await createHarness();
    mkdirSync(join(harness.directory, "file-preview"));
    for (const name of ["worker.js", "player.js"]) {
      writeFileSync(join(harness.directory, "file-preview", name), "export {};\n");
      for (const method of ["GET", "HEAD"]) {
        const response = await fetch(`${harness.url}/file-preview/${name}`, { method });
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/javascript");
        expect(response.headers.get("cache-control")).toBe("no-cache");
        expect(response.headers.get("content-length")).toBe("11");
        expect(await response.text()).toBe(method === "HEAD" ? "" : "export {};\n");
      }
    }
  });
  it("allows only configured ADC HTTP/WebSocket origins and keeps them after a release switch", async () => {
    const harness = await createHarness(true, { connectOrigins: ["http://127.0.0.1:18987", "https://devices.example.test"] });
    const check = async () => {
      const response = await fetch(`${harness.url}/`);
      const policy = response.headers.get("content-security-policy");
      expect(policy).toContain("http://127.0.0.1:18987 ws://127.0.0.1:18987");
      expect(policy).toContain("https://devices.example.test wss://devices.example.test");
      expect(policy).not.toContain("connect-src *");
      expect(policy).toContain("frame-ancestors 'none'");
    };
    await check();
    const next = join(harness.directory, "next");
    mkdirSync(next);
    writeFileSync(join(next, "index.html"), "<title>next</title>");
    symlinkSync(next, join(harness.directory, "next-pointer"));
    renameSync(join(harness.directory, "next-pointer"), join(harness.directory, "current"));
    await check();
    await expect(createWorkbenchStaticHttpHandler({ root: next, connectOrigins: ["http://public.example.test"] })).rejects.toThrow();
    await expect(createWorkbenchStaticHttpHandler({ root: next, connectOrigins: ["https://devices.example.test/private"] })).rejects.toThrow();
  });
  it("follows an atomic website release while the Runtime HTTP process stays running", async () => {
    const harness = await createHarness(true);
    const next = join(harness.directory, "release-next");
    mkdirSync(join(next, "assets"), { recursive: true });
    writeFileSync(join(next, "index.html"), "<title>Released Workbench</title>");
    writeFileSync(join(next, "assets", "next.js"), "export const release = 'next';");
    symlinkSync(next, join(harness.directory, "current.next"));
    renameSync(join(harness.directory, "current.next"), join(harness.directory, "current"));
    const document = await fetch(`${harness.url}/`);
    expect(document.status).toBe(200);
    expect(await document.text()).toContain("Released Workbench");
    const asset = await fetch(`${harness.url}/assets/next.js`);
    expect(asset.status).toBe(200);
    expect(await asset.text()).toContain("next");
  });
  it("serves Workbench and immutable assets with security headers", async () => {
    const harness = await createHarness();

    const document = await fetch(`${harness.url}/`);
    expect(document.status).toBe(200);
    expect(document.headers.get("content-type")).toContain("text/html");
    expect(document.headers.get("x-frame-options")).toBe("DENY");
    expect(document.headers.get("content-security-policy")).toContain(
      "connect-src 'self'"
    );
    await expect(document.text()).resolves.toContain("<title>Zion</title>");

    const asset = await fetch(`${harness.url}/assets/app.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
    expect(asset.headers.get("content-type")).toContain("text/javascript");
  });

  it("uses the SPA fallback without swallowing Runtime routes", async () => {
    const harness = await createHarness();

    const page = await fetch(`${harness.url}/session/example`);
    expect(page.status).toBe(200);
    await expect(page.text()).resolves.toContain("<title>Zion</title>");

    const api = await fetch(`${harness.url}/v1/models`);
    expect(api.status).toBe(404);
  });

  it("serves the independent Mobile SPA without falling back to Workbench", async () => {
    const harness = await createHarness();

    const redirect = await fetch(`${harness.url}/mobile`, {
      redirect: "manual"
    });
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get("location")).toBe("/mobile/");

    const index = await fetch(`${harness.url}/mobile/`);
    expect(index.status).toBe(200);
    await expect(index.text()).resolves.toContain("<title>Zion Mobile</title>");

    const route = await fetch(`${harness.url}/mobile/chat/session-1`);
    expect(route.status).toBe(200);
    await expect(route.text()).resolves.toContain("<title>Zion Mobile</title>");

    const asset = await fetch(`${harness.url}/mobile/assets/mobile.js`);
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toContain("immutable");
  });
});
