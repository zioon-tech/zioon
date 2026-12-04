import { isDeepStrictEqual } from "node:util";

const memoryKey = "runtime.plugins.dev.memory.memory.snapshot";

export function workbenchKVValuesEqual(key, previous, next) {
  // JSONB object order differs from the caller's JSON property order.
  if (isDeepStrictEqual(previous, next)) return true;
  if (key !== memoryKey || previous?.version !== 1 || next?.version !== 1
    || !Array.isArray(previous.items) || !Array.isArray(next.items)) return false;
  // Older Workbench clients refresh these clocks even without a mutation.
  // Preserve the stored clock unless the actual snapshot changes.
  const { savedAt: oldSaved, lastChangedAt: oldChanged, ...oldContent } = previous;
  const { savedAt: newSaved, lastChangedAt: newChanged, ...newContent } = next;
  return isDeepStrictEqual(oldContent, newContent);
}
