import { randomUUID } from "node:crypto";
import { fileReferencePath, sandboxFileReference } from "../../../../packages/runtime-client/src/file-reference.mjs";
import { canonicalSandboxPath } from "../../../../packages/sandbox/src/paths.mjs";

const error = (statusCode, code, message = code) => Object.assign(new Error(message), { statusCode, code });
const noCancellation = () => ({ cancelled: false, throwIfCancelled() {}, onCancel: () => ({ dispose() {} }) });

/** Independent file operations reuse the broker's authorization, lifecycle and receipts. */
export class SandboxFileService {
  constructor({ sandbox, identityForPrincipal, isManagedNode, resolveLegacySession, withFileGrant }) {
    Object.assign(this, { sandbox, identityForPrincipal, isManagedNode, resolveLegacySession, withFileGrant });
  }
  async handleRequest({ path, method, body, runContext = {} }) {
    const url = new URL(path, "http://managed.invalid");
    if (!url.pathname.startsWith("/files/")) return null;
    const input = method === "GET" ? Object.fromEntries(url.searchParams)
      : body?.length ? JSON.parse(Buffer.from(body).toString("utf8")) : {};
    const nodeId = String(input.node_id || runContext.target?.nodeId || "");
    if (input.node_id && runContext.target?.nodeId && input.node_id !== runContext.target.nodeId)
      throw error(403, "file_target_conflict");
    if (nodeId && !this.isManagedNode(nodeId, runContext.principal)) return null;
    const identity = this.identityForPrincipal(runContext.principal);
    if (input.resource_id && input.resource_id !== identity.resourceId) throw error(403, "file_target_conflict");
    if (input.workspace_id && input.workspace_id !== identity.binding.workspaceId)
      throw error(403, "file_workspace_mismatch");
    if (input.account_id && input.account_id !== identity.accountId) throw error(403, "file_account_mismatch");
    if (input.session_id && !await this.resolveLegacySession(input.session_id, runContext)) return null;
    const operation = url.pathname.slice(7);
    if (operation === "workspace" && method === "GET") {
      return this.withFileGrant({ ...runContext, fileAccess: "read" }, async () => ({
        status: 200, body: { ok: true, accountId: identity.accountId, workspaceId: identity.binding.workspaceId,
          roots: ["/workspace", "/root"] }
      }));
    }
    const name = { read: "read", "read-jsonl": "read", bytes: "read", stat: "read",
      write: "write", entries: "tree", glob: "glob", grep: "grep" }[operation];
    if (!name || method !== (operation === "write" ? "POST" : "GET")) throw error(405, "managed_file_operation_unavailable");
    try { canonicalSandboxPath(input.path); } catch { throw error(400, "absolute_file_path_required"); }
    let reference = input.file_reference;
    if (typeof reference === "string") {
      try { reference = JSON.parse(reference); } catch { throw error(400, "file_reference_invalid"); }
    }
    if (reference && (!fileReferencePath(reference) || reference.provider !== "sandbox"
      || reference.accountId !== identity.accountId || reference.workspaceId !== identity.binding.workspaceId
      || fileReferencePath(reference) !== input.path)) throw error(403, "file_reference_mismatch");
    if (operation === "write" && input.operation_id && !/^[\w:-]{1,160}$/.test(input.operation_id))
      throw error(400, "file_operation_id_invalid");
    const { node_id, resource_id, session_id, account_id, workspace_id, file_reference,
      operation_id, plugin_data_version, ...args } = input;
    for (const field of ["offset", "limit", "max_depth", "byte_offset", "byte_limit", "tail"]) {
      if (args[field] === undefined) continue;
      const value = Number(args[field]);
      if (!Number.isSafeInteger(value) || value < 0 || args[field] === "") throw error(400, "file_pagination_invalid");
      args[field] = value;
    }
    if (["read", "write", "entries", "read-jsonl", "bytes", "stat"].includes(operation)) args._plugin_data = true;
    if (operation === "entries") args._plugin_entries = true;
    if (operation === "bytes") args._file_bytes = true;
    if (operation === "stat") args._file_stat = true;
    if (reference) args._file_reference = reference;
    return this.withFileGrant({ ...runContext, fileAccess: operation === "write" ? "write" : "read" }, async ({ principal, policy }) => {
      const id = operation === "write" && operation_id ? `managed-file:${operation_id}` : `managed-file:${randomUUID()}`;
      const result = await this.sandbox.invoke({
        invocationId: id, runId: id, attemptId: id, principal, policy,
        toolCall: { id, name, arguments: args }
      }, runContext.signal || noCancellation());
      if (!result?.ok) {
        const message = result?.error || result?.content || "Managed file operation failed";
        const conflict = /content_hash_conflict/.test(message);
        const expired = /file_instance_expired/.test(message) || result?.failureCode === "file_instance_expired";
        throw Object.assign(error(conflict ? 409 : expired ? 410
          : /no such file|FileNotFoundError/i.test(message) ? 404
            : /file_outside_grant|symlink_denied|lock_path_reserved/i.test(message) ? 403
              : result?.failureCode === "sandbox_workspace_busy" ? 409 : 502,
        conflict ? "conflict" : expired ? "file_instance_expired" : result?.failureCode || "managed_file_operation_failed", message),
        { retryable: result?.retryable === true });
      }
      const payload = JSON.parse(result.content);
      if (operation === "read-jsonl") {
        const lines = String(payload.content || "").split("\n");
        if (lines.at(-1) === "") lines.pop();
        const limit = Math.max(1, Math.min(1000, Number(input.limit) || 80));
        const start = input.tail ? Math.max(0, lines.length - Math.min(limit, Number(input.tail)))
          : Math.max(0, (Number(input.offset) || 1) - 1);
        const end = Math.min(lines.length, start + limit);
        Object.assign(payload, { content: lines.slice(start, end).join("\n"), start_line: start + 1, end_line: end,
          previous_offset: Math.max(1, start - limit + 1), has_previous: start > 0, has_more: end < lines.length });
      }
      return { status: 200, body: { ok: true, ...payload,
        fileReference: result.fileReference || sandboxFileReference({
          accountId: identity.accountId, workspaceId: identity.binding.workspaceId,
          ...result.executionContext?.sandboxWorkspace
        }, payload.path),
        ...(plugin_data_version === "1" ? { plugin_data_version: 1 } : {}) } };
    });
  }
}
