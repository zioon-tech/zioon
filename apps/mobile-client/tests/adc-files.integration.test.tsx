import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { AdcFiles } from "../src/AdcFiles";
const state = vi.hoisted(() => ({ text: "original", version: `v1:${"a".repeat(43)}`,
  writes: [] as any[], tickets: 0, uploads: [] as any[] }));
vi.mock("../src/adc-workspace", () => ({
  mobileAdcWorkspace: () => ({
    assert() {},
    async ticket() {
      state.tickets++;
      return { connection: {
        feature: { maxFileChunkBytes: 4 },
        onClose() { return () => {}; },
        async list() { return { entries: [{ name: "note.txt", kind: "file", writable: true }], nextCursor: null }; },
        async stat() { return { size: new TextEncoder().encode(state.text).length, version: state.version, writable: true }; },
        async readChunk(_path: string, offset: number, size: number) {
          const data = new TextEncoder().encode(state.text).slice(offset, offset + size);
          return { data, bytes: data.length, version: state.version };
        },
        async writeBytes(path: string, data: Uint8Array, options: any) {
          state.writes.push({ path, text: new TextDecoder().decode(data), ...options });
          if (options.ifMatch !== state.version) throw Object.assign(new Error("文件已变化"), { code: "conflict" });
          state.text = new TextDecoder().decode(data); state.version = `v1:${"b".repeat(43)}`;
          return { bytesWritten: data.length, version: state.version };
        },
        async writeBlob(path: string, file: Blob, options: any) {
          state.uploads.push({ path, size: file.size, createOnly: options.createOnly });
          options.onProgress(file.size, file.size);
          return { bytesWritten: file.size, version: `v1:${"c".repeat(43)}` };
        }
      } };
    }
  })
}));
let dispose = async () => {};
afterEach(async () => { await dispose(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
it("edits through the shared file provider, retains a stale draft and uploads with createOnly", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.createElement("div"); document.body.append(host);
  const root = createRoot(host), queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  dispose = async () => { await act(async () => root.unmount()); host.remove(); queries.clear(); };
  await act(async () => root.render(<QueryClientProvider client={queries}><AdcFiles workspace={{
    id: "workspace", rootPath: "/project", mode: "read-write", label: "Project",
    resourceBindingId: "resource", generation: "generation"
  }} /></QueryClientProvider>));
  const wait = async (check: () => void) => { await act(async () => { await vi.waitFor(check); }); };
  const click = async (text: string) => {
    const button = [...host.querySelectorAll("button")].find(value => value.textContent === text);
    expect(button).toBeTruthy(); await act(async () => button!.click());
  };
  await wait(() => expect(host.textContent).toContain("note.txt"));
  await click("note.txt");
  await wait(() => expect(host.textContent).toContain("original"));
  await click("编辑");
  const edit = async (text: string) => {
    const input = host.querySelector("textarea")!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await edit("mine"); await click("保存");
  await wait(() => expect(state.text).toBe("mine"));
  expect(state.writes[0]).toMatchObject({ path: "note.txt", text: "mine", ifMatch: `v1:${"a".repeat(43)}` });
  state.version = `v1:${"d".repeat(43)}`; state.text = "another user";
  await edit("draft"); await click("保存");
  await wait(() => expect(host.querySelector('[role="alert"]')?.textContent).toContain("草稿已保留"));
  expect(host.querySelector("textarea")?.value).toBe("draft");
  expect(state.text).toBe("another user"); expect(state.writes).toHaveLength(2);
  await click("比较设备版本");
  await wait(() => expect(host.textContent).toContain("another user"));
  await click("使用此版本继续编辑");
  expect(host.querySelector("textarea")?.value).toBe("draft");
  state.version = `v1:${"e".repeat(43)}`; state.text = "changed again";
  // A background cache refresh cannot replace the version frozen for this draft.
  await act(async () => queries.setQueryData(["adc-file", "workspace", "generation", "/project/note.txt"], {
    kind: "text", content: "changed again", writable: true, version: state.version
  }));
  await click("保存");
  await wait(() => expect(state.writes).toHaveLength(3));
  expect(state.writes.at(-1).ifMatch).toBe(`v1:${"d".repeat(43)}`);
  expect(state.text).toBe("changed again");
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const back = host.querySelector<HTMLButtonElement>(".file-path-back")!;
  await act(async () => back.click());
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["uploaded"], "new.txt")] });
  await act(async () => input.dispatchEvent(new Event("change", { bubbles: true })));
  await wait(() => expect(state.uploads).toEqual([{ path: "new.txt", size: 8, createOnly: true }]));
  expect(state.tickets).toBe(1);
});
