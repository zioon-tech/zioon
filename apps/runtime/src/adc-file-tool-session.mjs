import { createHash, randomBytes } from "node:crypto";
import { resourceError } from "./execution-resource-store.mjs";

const fail = (code, message, statusCode = 403) => {
  throw Object.assign(resourceError(code, statusCode), { message });
};
export const workspaceEndpointMissing = error => (error.statusCode ?? error.status) === 404
  && error.message === "control plane returned HTTP 404" && error.error?.code === "internal";
export const workspaceTransportOffline = error => error.error?.code === "offline"
  && error.error?.message === "Device Workspace is offline.";

const contentVersion = content => `sha256:${createHash("sha256").update(JSON.stringify(content)).digest("hex")}`;
const supportsExpectedHash = version => {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version || "");
  return Boolean(match && (Number(match[1]) > 0 || Number(match[2]) >= 2));
};

/** Scoped file tools serve text without a Workspace socket. Writes always use
 * the device's atomic version check and the original account/root authority. */
export function createAdcFileToolSession({ connection, router }) {
  async function available(call, target, mode = "read-only") {
    const current = await router.resolveContext({ ...call, target });
    const tools = new Set(current.discovery.tools.map(tool => tool.name));
    const node = current.discovery.devices.find(item => item.nodeId === target.providerNodeId);
    const nodeTools = new Set((node?.capability?.tools || node?.tools || []).map(tool => tool.name));
    if (["file.list", "file.read"].some(tool => !tools.has(tool) || !nodeTools.has(tool)))
      fail("adc_file_tools_unavailable", "当前 ADC 授权未提供此设备的文件读取能力。");
    if (mode === "read-write") {
      const write = (node?.capability?.tools || node?.tools || []).find(tool => tool.name === "file.write");
      const root = (node?.roots || node?.capability?.roots || []).find(root => root.rootId === target.rootId);
      if (!tools.has("file.write") || !write || root?.writable !== true)
        fail("adc_file_write_unavailable", "当前 ADC 授权或设备目录不允许保存文件。");
      if (!supportsExpectedHash(write.version))
        fail("adc_file_write_upgrade_required", "设备文件工具需要升级后才能校验版本并保存。", 422);
    }
    return current;
  }
  async function invoke(call, record, tool, args) {
    await available(call, record.target, record.mode);
    const normalized = connection.normalizeArgs(tool, args);
    const invocationId = `inv_${randomBytes(20).toString("hex")}`;
    const result = await connection.withTransport(call, async (transport, signal) => {
      let value = await transport.invoke({ tool, args: normalized.args, nodeId: record.target.providerNodeId,
        invocationId, ...(tool === "file.write" ? { idempotencyKey: invocationId } : {}),
        waitMs: 4000, executionTimeoutMs: 30000 }, signal);
      const deadline = Date.now() + 30000;
      while (["queued", "running"].includes(value.status)) {
        if (Date.now() >= deadline) fail("adc_file_waiting", "文件操作尚未确认，请稍后重试。", 409);
        value = await transport.task({ invocationId, waitMs: 4000 }, signal);
      }
      return value;
    });
    // Withhold bytes after authorization, root or connection changes.
    await available(call, record.target, record.mode);
    if (result.status !== "succeeded")
      fail(result.error?.code === "conflict" ? "conflict" : `adc_file_${result.status}`,
        result.error?.message || `文件操作未完成：${result.status}`, 409);
    const receipt = result.receipt;
    if (!receipt || result.invocationId !== invocationId || receipt.invocationId !== invocationId
      || receipt.nodeId !== record.target.providerNodeId || receipt.tool !== tool
      || receipt.argsHash !== normalized.argsHash || receipt.terminalStatus !== result.status)
      fail("adc_file_receipt_mismatch", "文件操作结果校验失败。", 409);
    if (!result.output) fail("adc_file_result_unavailable", "文件操作结果已不可用。", 410);
    return { output: result.output, receiptId: receipt.receiptId };
  }
  return {
    async open(call, target, resource, { requireOnline = false, mode = "read-only" } = {}) {
      const current = await available(call, target, mode);
      if (requireOnline && !current.discovery.devices.some(node =>
        node.nodeId === target.providerNodeId && node.online === true))
        fail("adc_file_offline", "原设备当前离线，请恢复设备连接后重试。", 409);
      return { id: `adc-files-${randomBytes(16).toString("hex")}`, target, rootPath: resource.rootPath,
        label: resource.label, mode, terminal: false, transport: "file-tools",
        generation: `files:${createHash("sha256").update(JSON.stringify(target)).digest("hex")}`,
        expiresAt: Date.now() + 3600000 };
    },
    async request(call, record, input) {
      if (!input || typeof input !== "object" || Array.isArray(input)
        || Object.keys(input).some(key => !(input.operation === "write"
          ? ["operation", "path", "content", "version"] : ["operation", "path", "cursor", "limit", "maxBytes"]).includes(key))
        || !["list", "read", "write"].includes(input.operation) || typeof input.path !== "string"
        || input.path.includes("\\") || input.path.includes("\0") || input.path.startsWith("/")
        || (input.path && input.path.split("/").some(part => !part || part === "." || part === "..")))
        fail("adc_file_input_invalid", "文件路径必须位于所选目录内。", 422);
      const path = input.path, rootId = record.target.rootId;
      if (input.operation === "write") {
        if (record.mode !== "read-write") fail("adc_file_read_only", "此文件连接为只读。");
        if (!path || typeof input.content !== "string" || input.content.includes("\0")
          || Buffer.byteLength(input.content) > 1048576 || !/^sha256:[a-f0-9]{64}$/.test(input.version || ""))
          fail("adc_file_input_invalid", "保存文本必须提供有效原版本，且大小不超过 1 MB。", 422);
        const { output, receiptId } = await invoke(call, record, "file.write",
          { rootId, path, content: input.content, expectedHash: input.version });
        if (output.bytesWritten !== Buffer.byteLength(input.content))
          fail("adc_file_result_invalid", "保存结果尚未确认，请核对设备文件；草稿已保留。", 502);
        return { bytesWritten: output.bytesWritten, version: contentVersion(input.content), receiptId };
      }
      if (input.operation === "list") {
        const offset = Number(input.cursor || 0), limit = input.limit ?? 120;
        if (!Number.isSafeInteger(offset) || offset < 0 || offset >= 10000
          || !Number.isSafeInteger(limit) || limit < 1 || limit > 500)
          fail("adc_file_input_invalid", "目录分页参数无效。", 422);
        const { output, receiptId } = await invoke(call, record, "file.list", { rootId, path, glob: "*", maxEntries: 10000 });
        if (!Array.isArray(output.entries)) fail("adc_file_result_invalid", "目录返回格式无效。", 502);
        const entries = output.entries.map(entry => {
          const directory = typeof entry === "string" && entry.endsWith("/");
          const name = directory ? entry.slice(0, -1) : entry;
          if (typeof name !== "string" || !name || [".", ".."].includes(name)
            || name.includes("/") || name.includes("\\") || name.includes("\0"))
            fail("adc_file_result_invalid", "目录返回了无效路径。", 502);
          return { name, kind: directory ? "directory" : "file", writable: record.mode === "read-write" };
        });
        if (output.truncated && offset + limit >= entries.length)
          fail("adc_directory_limit", "目录条目超过当前服务的读取上限，请打开更小的子目录。", 413);
        return { entries: entries.slice(offset, offset + limit),
          nextCursor: offset + limit < entries.length ? String(offset + limit) : null, receiptId };
      }
      const maxBytes = input.maxBytes ?? 1048576;
      if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 10485760)
        fail("adc_file_input_invalid", "文件读取大小无效。", 422);
      const { output, receiptId } = await invoke(call, record, "file.read", { rootId, path, encoding: "utf8", maxBytes });
      if (typeof output.content !== "string" || !Number.isSafeInteger(output.bytes) || output.bytes < 0)
        fail("adc_file_result_invalid", "文件返回格式无效。", 502);
      const version = output.contentHash || `sha256:${createHash("sha256").update(output.content).digest("hex")}`;
      return { content: output.content, size: output.bytes, loadedBytes: Buffer.byteLength(output.content),
        version, writable: record.mode === "read-write" && output.truncated !== true
          && output.contentHash === contentVersion(output.content),
        truncated: output.truncated === true, receiptId };
    }
  };
}
