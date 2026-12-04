import { posix } from "node:path";
import { resourceError } from "./execution-resource-store.mjs";
export const ADC_TOOL_MAP = Object.freeze({
  read: "file.read", write: "file.write", edit: "file.edit", glob: "file.list",
  grep: "file.search", tree: "file.list", Bash: "shell.exec"
});
const supported = {
  read: ["path", "offset", "limit"],
  write: ["path", "content", "expected_hash", "create_only", "prompt"],
  edit: ["path", "old_string", "new_string", "replace_all", "expected_hash", "prompt"],
  glob: ["path", "pattern"], tree: ["path", "max_depth"],
  grep: ["path", "pattern", "glob", "output_mode", "B", "A", "C", "n", "i", "head_limit", "offset"],
  Bash: ["command", "timeout", "description", "execution_environment", "cwd", "env"]
};
export function relativeResourcePath(input, binding, policy) {
  const path = input === undefined ? binding.rootPath : String(input);
  if (!path || path.includes("\0") || path.includes("\\") || path.split("/").includes("..")
    || path.startsWith("~")) throw resourceError("adc_path_invalid", 422);
  const absolute = path.startsWith("/") || /^[A-Za-z]:\//.test(path) ? posix.normalize(path)
    : posix.join(binding.rootPath, path);
  const within = (root) => absolute === root || absolute.startsWith(root === "/" ? "/" : `${root.replace(/\/$/, "")}/`);
  if (!within(binding.rootPath) || !policy.fileRoots?.some((root) => within(posix.normalize(root))))
    throw resourceError("file_outside_grant");
  return posix.relative(binding.rootPath, absolute);
}
export function translateAdcTool(invocation, binding) {
  const name = invocation.toolCall.name, input = invocation.toolCall.arguments || {};
  if (!ADC_TOOL_MAP[name]) throw resourceError("adc_tool_unsupported", 422);
  if (Object.keys(input).some((key) => !supported[name].includes(key)))
    throw resourceError("adc_tool_option_unsupported", 422);
  if (input.execution_environment && input.execution_environment !== "resource")
    throw resourceError("adc_execution_environment_invalid", 422);
  const path = relativeResourcePath(name === "Bash" ? input.cwd : input.path, binding, invocation.policy);
  const args = { rootId: binding.rootId, ...(name === "Bash" ? { cwd: path } : { path }) };
  if (name === "read") Object.assign(args, { maxBytes: 10 * 1024 * 1024,
    offsetLines: input.offset ?? 0, limitLines: input.limit ?? 200 });
  if (name === "write") Object.assign(args, { content: input.content, createOnly: input.create_only ?? false });
  if (name === "edit") Object.assign(args, { oldText: input.old_string, newText: input.new_string, replaceAll: input.replace_all ?? false });
  if (input.expected_hash) args.expectedHash = input.expected_hash.startsWith("sha256:") ? input.expected_hash : `sha256:${input.expected_hash}`;
  if (name === "glob") Object.assign(args, { glob: input.pattern, maxEntries: 10_000 });
  if (name === "tree") Object.assign(args, { maxDepth: input.max_depth ?? 3, maxEntries: 10_000, metadata: true });
  if (name === "grep") Object.assign(args, { query: input.pattern, regex: true, ignoreCase: input.i ?? false,
    beforeContext: input.C ?? input.B ?? 0, afterContext: input.C ?? input.A ?? 0,
    ...(input.glob ? { globs: input.glob } : {}), maxMatches: 10_000 });
  if (name === "Bash") Object.assign(args, { command: input.command, env: input.env ?? {}, timeoutMs: input.timeout ?? 120_000 });
  return { tool: ADC_TOOL_MAP[name], args, executionTimeoutMs: name === "Bash" ? args.timeoutMs : 30_000 };
}
export function projectAdcToolResult(invocation, result) {
  const name = invocation.toolCall.name, input = invocation.toolCall.arguments || {};
  if (result.status !== "succeeded") return {
    ok: false, failureCode: result.status === "unknown_outcome" ? "execution_outcome_unknown" : `adc_${result.status}`,
    content: result.error?.message || `ADC task ${result.status}`, error: result.error?.message || result.status,
    retryable: false
  };
  const output = result.output || {};
  if (name === "Bash") return { ok: true, content: JSON.stringify({
    ...output, exit_code: output.exitCode ?? output.exit_code
  }) };
  if (name === "read") return { ok: true, content: JSON.stringify({ ...output, content_hash: output.contentHash }) };
  if (name === "grep") {
    let matches = output.matches || [];
    const paths = [...new Set(matches.map((match) => match.path))];
    const counts = Object.fromEntries(paths.map((path) => [path, matches.filter((match) => match.path === path).length]));
    if (input.output_mode === "files_with_matches") return { ok: true, content: JSON.stringify({ files: paths, truncated: output.truncated }) };
    if (input.output_mode === "count") return { ok: true, content: JSON.stringify({ counts, truncated: output.truncated }) };
    const offset = Math.max(0, Math.floor(input.offset ?? 0)), limit = Math.max(1, Math.floor(input.head_limit ?? 200));
    matches = matches.slice(offset, offset + limit);
    return { ok: true, content: JSON.stringify({ ...output, matches,
      truncated: output.truncated || offset + matches.length < (output.matches || []).length }) };
  }
  return { ok: true, content: JSON.stringify(output) };
}
