import { describe, expect, it, vi } from "vitest";
import { zionExtensionsPlugin } from "../vite-plugin-extensions-fixed.js";

describe("externalized plugin production assets", () => {
  it.each([
    "/project/extensions/dev.mail/mail-migration.test.js",
    "/project/extensions/example/component.spec.ts",
    "/project/extensions/example/__tests__/helpers.ts",
    "/project/node_modules/vitest/dist/index.js",
    "/project/node_modules/@vitest/runner/dist/index.js"
  ])("rejects test-only modules even when merged into a production chunk: %s", (id) => {
    const plugin = zionExtensionsPlugin();
    const emitFile = vi.fn();
    expect(() => plugin.generateBundle.call({
      emitFile,
      error(message) { throw new Error(message); }
    }, {}, {
      "assets/extensions/dev.mail/main.js": {
        type: "chunk",
        modules: { [id]: {} },
        code: ""
      }
    })).toThrow("test-only module");
    expect(emitFile).not.toHaveBeenCalled();
  });

  it("keeps external and Runtime-only plugins out of Workbench assets", () => {
    const emitted = [];
    const plugin = zionExtensionsPlugin();
    const config = {
      build: {
        rollupOptions: {
          input: {}
        }
      }
    };
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      plugin.config(config);
      plugin.generateBundle.call({
        emitFile(asset) {
          emitted.push(asset);
        }
      }, {}, {});
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }

    expect(emitted.some((asset) =>
      String(asset.fileName || "").startsWith("extensions/dev.identity/")
    )).toBe(false);
    expect(Object.keys(config.build.rollupOptions.input).some((name) =>
      name.startsWith("extensions/dev.byteintl-model/")
    )).toBe(false);
    expect(emitted.some((asset) =>
      String(asset.fileName || "").startsWith("extensions/dev.comments/")
    )).toBe(true);
  });
});
