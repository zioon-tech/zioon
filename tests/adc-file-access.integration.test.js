import { describe, expect, it, vi } from "vitest";
import { createAdcFileProvider, enableAdcFileEditing } from "../src/runtime/adc-file-provider.mjs";

const metadata = { id: "wss_edit", resourceBindingId: "erb_dir", generation: "generation_a",
  rootPath: "/project", mode: "read-write" };
const tab = { id: "file_a", node: { provider: "adc", sourceId: "adc:wss_read",
  workspaceSessionId: "wss_read", resourceBindingId: "erb_dir", generation: "generation_a", path: "/project/a.txt" },
  file: { kind: "text", content: "my draft", version: "v1", writable: false }, dirty: true };
function escalation(file = { kind: "text", content: "device", version: "v1", writable: true }) {
  const readFile = vi.fn(async () => file), openWorkspace = vi.fn(async () => ({ metadata }));
  return { readFile, openWorkspace, providerFor: vi.fn(() => ({ readFile })) };
}

describe("ADC file editing authority", () => {
  it("requests write consent and retains a draft and original version without writing", async () => {
    const deps = escalation();
    const result = await enableAdcFileEditing(tab, deps);
    expect(deps.openWorkspace).toHaveBeenCalledWith("erb_dir", { mode: "read-write" });
    expect(result.node.workspaceSessionId).toBe("wss_edit");
    expect(result.file).toMatchObject({ content: "my draft", version: "v1", writable: true });
    expect(result.conflict).toBe(false);
  });
  it("requires comparing an externally changed file instead of silently rebasing a draft", async () => {
    const result = await enableAdcFileEditing(tab, escalation({
      kind: "text", content: "external change", version: "v2", writable: true
    }));
    expect(result).toMatchObject({ conflict: true, file: { content: "my draft", version: "v1" } });
    expect(result.saveError).toContain("比较设备版本");
  });
  it("loads the current device content for a clean tab", async () => {
    const result = await enableAdcFileEditing({ ...tab, dirty: false }, escalation({
      kind: "text", content: "current", version: "v2", writable: true
    }));
    expect(result.file).toMatchObject({ content: "current", version: "v2" });
  });
  it("rejects identity or device changes during consent before opening another file connection", async () => {
    const deps = escalation();
    deps.openWorkspace.mockResolvedValue({ metadata: { ...metadata, generation: "generation_b" } });
    await expect(enableAdcFileEditing(tab, deps)).rejects.toThrow("设备已变化");
    expect(deps.providerFor).not.toHaveBeenCalled();
    const changed = escalation();
    let assertions = 0;
    await expect(enableAdcFileEditing(tab, { ...changed, assert() {
      if (++assertions === 2) throw new Error("account changed");
    } })).rejects.toThrow("account changed");
    expect(changed.providerFor).not.toHaveBeenCalled();
  });
  it("allows a transport generation change only for the same authorized device, root and binding revision", async () => {
    const target = { provider: "adc", resourceBindingId: "erb_dir", providerNodeId: "node_original",
      rootId: "root_original", connectionGeneration: 1, revision: 1 };
    const original = { ...tab, node: { ...tab.node, target } };
    const deps = escalation();
    deps.openWorkspace.mockResolvedValue({ metadata: { ...metadata, generation: "files:target-hash", target } });
    expect((await enableAdcFileEditing(original, deps)).node.generation).toBe("files:target-hash");
    for (const change of [{ providerNodeId: "node_other" }, { rootId: "root_other" },
      { connectionGeneration: 2 }, { revision: 2 }]) {
      const changed = escalation();
      changed.openWorkspace.mockResolvedValue({ metadata: { ...metadata, target: { ...target, ...change } } });
      await expect(enableAdcFileEditing(original, changed)).rejects.toThrow("设备已变化");
      expect(changed.providerFor).not.toHaveBeenCalled();
    }
  });
  it("does not accept read-only or truncated content after consent", async () => {
    await expect(enableAdcFileEditing(tab, escalation({
      kind: "text", version: "v1", writable: false
    }))).rejects.toThrow("不可编辑");
  });
  it("enforces versioned writes and prevents a disposed provider from reacquiring a ticket", async () => {
    const client = { writeBytes: vi.fn(async () => ({ version: "v2", bytesWritten: 8 })),
      onClose: vi.fn() };
    const release = vi.fn(), browser = { assert: vi.fn(), retain: () => release,
      ticket: vi.fn(async () => ({ connection: client })) };
    const provider = createAdcFileProvider(metadata, "adc:wss_edit", { browser });
    await expect(provider.writeFile(tab.node, "edited")).rejects.toThrow("原版本");
    expect(browser.ticket).not.toHaveBeenCalled();
    await provider.writeFile(tab.node, "edited", { version: "v1" });
    const [path, bytes, options] = client.writeBytes.mock.calls[0];
    expect(path).toBe("a.txt"); expect(new TextDecoder().decode(bytes)).toBe("edited");
    expect(options).toEqual({ ifMatch: "v1", createOnly: false });
    provider.dispose();
    await expect(provider.writeFile(tab.node, "retry", { version: "v2" })).rejects.toThrow("连接已关闭");
    expect(browser.ticket).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });
});
