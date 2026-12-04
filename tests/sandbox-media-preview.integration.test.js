import { describe, it, expect } from "vitest";
import { open, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sandboxFilesHarness } from "./helpers/sandbox-files-harness.mjs";
import { createSandboxFileProvider } from "../src/runtime/sandbox-file-provider.mjs";

describe("large managed media file authority", () => {
  it("stats and seeks a real sparse 380 MB file, pins its reference, detects changes and revokes on account switching", async () => {
    const f = await sandboxFilesHarness();
    try {
      const handle = await open(join(f.root, "large.mp4"), "w");
      await handle.truncate(380 * 1048576);
      const expected = Buffer.from("media-range-integrity");
      await handle.write(expected, 0, expected.length, 300 * 1048576); await handle.close();
      const requests = [];
      let switched = false;
      const provider = createSandboxFileProvider({ accountId: f.principal.userId, workspaceId: "workspace:file-test" },
        { api: async (operation, input, options) => { requests.push({ operation, input }); return f.api(operation, input, options); },
          assert() { if (switched) throw new Error("account changed"); } });
      const file = await provider.openPreview(provider.node("/workspace/large.mp4"));
      expect(file.kind).toBe("video"); expect(requests.map(request => request.operation)).toEqual(["stat"]);
      expect(requests[0].input.stream).toBe("1"); expect(file.reader.version).toMatch(/^stat:/);
      expect(Buffer.from(await file.reader.read(300 * 1048576, expected.length))).toEqual(expected);
      expect(requests[1].input).toMatchObject({ byte_offset: 300 * 1048576, byte_limit: expected.length,
        version: file.reader.version, file_reference: file.reader.fileReference });
      switched = true; await expect(file.reader.read(0, 1)).rejects.toThrow("account changed"); switched = false;
      await writeFile(join(f.root, "large.mp4"), "changed");
      await expect(file.reader.read(0, 1)).rejects.toThrow("content_hash_conflict");
      file.disposePreviewResources(); await expect(file.reader.read(0, 1)).rejects.toThrow("已关闭");
      provider.dispose();
    } finally { await f.close(); }
  }, 30000);
});
