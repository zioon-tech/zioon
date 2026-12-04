import { expect, it } from "vitest";
import { mergeContextFileResources } from "../extensions/dev.tools/context-file-resources.js";
import { createTerminalToolExecutionContext } from "../extensions/dev.tools/terminal-tool-context.js";
import { projectRunEventToSession } from "../extensions/dev.langchain-chat/programmatic-session.js";
import { createChatAnnotationsApi } from "../src/chat/annotations";
import { EventBus } from "../src/core/event-bus";
import { legacyTerminalIdentity, restoreToolExecutionContexts } from "../src/chat/tool-execution-context.mjs";

it("requires verified connector-instance aliases and rejects ambiguous or disabled historical origins", () => {
  const session = "zterminal1:node%3Aold:instance%3Aone:workspace%3Aproject:nonce";
  const tool = { id: "call", runId: "run", name: "read" };
  const event = { runId: "run", type: "tool.requested",
    data: { callId: "call", name: "read", arguments: { path: "/project/note.txt", session_id: session } } };
  const resource = { id: "binding", provider: "adc", state: "active", rootPath: "/project",
    providerNodeId: "node", adcAccountId: "account", rootId: "root", platform: "linux",
    label: "old", legacyTerminalIdentities: [legacyTerminalIdentity(session)] };
  expect(restoreToolExecutionContexts([tool], [event])[0]).toBe(tool);
  expect(restoreToolExecutionContexts([tool], [event], { resources: [{ ...resource, legacyTerminalIdentities: [] }] })[0]).toBe(tool);
  expect(restoreToolExecutionContexts([tool], [event], { resources: [{ ...resource, state: "disabled" }] })[0]).toBe(tool);
  expect(restoreToolExecutionContexts([tool], [event], { resources: [resource, { ...resource, id: "other", adcAccountId: "other" }] })[0]).toBe(tool);
  expect(restoreToolExecutionContexts([tool], [{ ...event, data: { ...event.data,
    arguments: { ...event.data.arguments, session_id: session.replace("one", "two") } } }], { resources: [resource] })[0]).toBe(tool);
  expect(restoreToolExecutionContexts([tool], [event], { resources: [resource] })[0].executionContext)
    .toMatchObject({ provider: "adc", sourceId: "adc-binding:binding", adcWorkspace: { rootPath: "/project" } });
});

it("keeps ADC roots separate from local files and merges file/PTY observations only for the same binding", () => {
  const adcWorkspaces = [{ id: "workspace", resourceBindingId: "binding", rootPath: "/project" },
    { id: "other", resourceBindingId: "binding2", rootPath: "/project" }];
  const terminalSessions = [{ id: "adc-terminal-1", provider: "adc", workspaceSessionId: "workspace",
    resourceBindingId: "binding", cwd: "/project", generation: "backend", workspaceGeneration: "node" }];
  const executionContext = createTerminalToolExecutionContext({ session_id: "adc-terminal-1" }, terminalSessions);
  const resources = mergeContextFileResources([
    { kind: "file", path: "note.txt", sourceId: "adc:workspace" },
    { kind: "file", path: "note.txt", executionContext },
    { kind: "file", path: "note.txt", sourceId: "adc-binding:binding" },
    { kind: "file", path: "/project/note.txt", sourceId: "local" },
    { kind: "file", path: "note.txt", sourceId: "adc:other" }
  ], { adcWorkspaces, terminalSessions: [] });
  expect(resources).toHaveLength(3);
  expect(resources.find(item => item.deviceKey === "adc:binding")).toMatchObject({
    path: "/project/note.txt", sourceIds: ["adc:workspace", "terminal:adc-terminal-1", "adc-binding:binding"]
  });
  expect(executionContext.terminalSession).toMatchObject({ provider: "adc", resourceBindingId: "binding",
    workspaceGeneration: "node", generation: "backend" });
});

it("persists the execution workspace through actual event projection and annotation storage", async () => {
  const values = new Map([["adc.workspaces", [{ id: "w", resourceBindingId: "b", rootPath: "/old/project", generation: "g1" }]]]);
  const state = { get: key => values.get(key), set: (key, value) => values.set(key, value) };
  const events = new EventBus();
  const commands = { registerCommand: () => ({ dispose() {} }), executeCommand: () => null };
  const annotations = createChatAnnotationsApi({ state, events, commands });
  try {
    const requested = {
      runId: "r", type: "tool.requested", data: { callId: "c", name: "read", args: { path: "src/note.txt" },
        executionContext: { provider: "adc", sourceId: "adc-binding:b", target: { resourceBindingId: "b" } } }
    };
    await projectRunEventToSession({ state, events, commands }, "s", requested, { documentWriter: false });
    const stored = JSON.parse(JSON.stringify(state.get("sessions.annotations.s").tools[0]));
    expect(stored.executionContext.adcWorkspace).toMatchObject({ rootPath: "/old/project", generation: "g1" });
    state.set("adc.workspaces", [{ id: "new", resourceBindingId: "b", rootPath: "/new/project", generation: "g2" }]);
    await projectRunEventToSession({ state, events, commands }, "s", requested, { documentWriter: false, replay: true });
    expect(state.get("sessions.annotations.s").tools[0].executionContext.adcWorkspace.rootPath).toBe("/old/project");
    expect(mergeContextFileResources([{ path: stored.args.path, executionContext: stored.executionContext }], {
      adcWorkspaces: state.get("adc.workspaces")
    })[0].path).toBe("/old/project/src/note.txt");
    state.set("adc.workspaces", []);
    expect(mergeContextFileResources([{ path: stored.args.path, executionContext: stored.executionContext }])[0])
      .toMatchObject({ path: "/old/project/src/note.txt", deviceKey: "adc:b" });
    const fileReference = { provider: "adc", resourceBindingId: "b", providerNodeId: "node",
      rootId: "root", rootPath: "/old/project", relativePath: "src/note.txt" };
    await projectRunEventToSession({ state, events, commands }, "s", {
      runId: "r", type: "tool.completed", data: { callId: "c", ok: true, fileReference }
    }, { documentWriter: false });
    expect(state.get("sessions.annotations.s").tools[0]).toMatchObject({ ok: true, fileReference });
  } finally { annotations.dispose(); }
});
