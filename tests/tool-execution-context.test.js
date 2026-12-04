import { expect, it } from "vitest";
import { restoreToolExecutionContexts } from "../src/chat/tool-execution-context.mjs";

const source = id => ({ provider: "adc", sourceId: `adc-binding:${id}` });
const card = (runId, path = "notes.md") => ({
  id: `tool:${runId}:same-call`, runId, name: "read", args: { path }
});
const request = (runId, executionContext) => ({
  runId, type: "tool.requested", data: { callId: "same-call", executionContext }
});

it("restores by run and call identity even when different devices use the same path and call id", () => {
  const tools = [card("run_a"), card("run_b")];
  expect(restoreToolExecutionContexts(tools, [request("run_a", source("a")), request("run_b", source("b"))]))
    .toMatchObject([{ executionContext: source("a") }, { executionContext: source("b") }]);
  expect(tools[0].executionContext).toBeUndefined();
});

it("retains an already recorded source and does not infer a missing call from another file observation", () => {
  const existing = { ...card("run_a"), executionContext: source("recorded") };
  const unknown = card("run_b");
  const tools = [existing, unknown];
  expect(restoreToolExecutionContexts(tools, [request("run_a", source("other"))])).toEqual(tools);
});

it("refuses conflicting Runtime requests for the same call rather than selecting a device", () => {
  const tools = [card("run_a")];
  expect(restoreToolExecutionContexts(tools, [
    request("run_a", source("a")), request("run_a", source("b")), request("run_a", source("a"))
  ])).toEqual(tools);
});

it("ignores incomplete events and completion results without source metadata", () => {
  const tools = [card("run_a")];
  expect(restoreToolExecutionContexts(tools, [
    null, { type: "tool.requested", runId: "run_a" },
    { ...request("run_a", source("a")), type: "tool.completed" }
  ])).toEqual(tools);
});
