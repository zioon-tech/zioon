import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as Y from "yjs";
import { PostgresRunStore } from "../../apps/runtime/src/postgres-run-store.mjs";
import { createRuntimeCollaborationService } from "../../apps/runtime/src/collaboration-service.mjs";
import { createSessionDocumentProjector } from "../../extensions/dev.session-manager/session-document-projector.js";
import { AdcToolProvider } from "../../apps/runtime/src/adc-tool-provider.mjs";
import { AdcInvocationStore } from "../../apps/runtime/src/adc-invocation-store.mjs";
import { RuntimeToolBroker } from "../../apps/runtime/src/runtime-tool-broker.mjs";
import { createAgentExecutor, normalizeCapabilityPolicy } from "../../packages/runtime/dist/index.js";
import { legacyTerminalIdentity } from "../../src/chat/tool-execution-context.mjs";

export async function verifyContextFiles({ database, actor, stateStore, runs, router, connection, binding,
  workspaceService, values, rootPath, eventually, renewAuthorization }) {
  const sessionId = "file-history-real";
  const paths = ["README.md", "acceptance/instructions.md", "acceptance/notes.md", "acceptance/input/orders.csv"];
  const contents = ["# 真实 ADC 文件\n", "原生文件读取，无终端会话。\n", "保留未保存草稿。\n", "order_id,amount\nO101,1200\n"];
  await mkdir(join(rootPath, "acceptance/input"), { recursive: true });
  for (let index = 0; index < paths.length; index++) await writeFile(join(rootPath, paths[index]), contents[index]);
  await stateStore.createSession({ id: sessionId, title: "真实零终端文件验收", text: "user 查看四份文件\n" });
  const collaboration = createRuntimeCollaborationService({ store: stateStore,
    documentProjector: createSessionDocumentProjector(), debounceMs: 10, maxDebounceMs: 20 });
  const policy = normalizeCapabilityPolicy({ preset: "read-only", allowedTools: ["read"], fileRoots: [rootPath] });
  const principal = await database.accounts.issueGrant(actor.user.id, policy, { spaceId: actor.space.id });
  router.adcTools = new AdcToolProvider({ router, connection, invocations: new AdcInvocationStore(database.pool) });
  const target = (await router.admit({ principal, target: { resourceBindingId: binding.id } })).target;
  const broker = new RuntimeToolBroker({ localTools: router, receipts: runs,
    authorizeInvocation: async invocation => { await router.resolveTarget(invocation); return invocation; } });
  const executor = createAgentExecutor({ runs, tools: broker, engine: {
    id: "native-file-history", async *streamTurn(request) {
      if (request.turn === 1) {
        for (let index = 0; index < paths.length; index++) yield {
          type: "tool.call", call: { id: `file_${index}`, name: "read", arguments: { path: paths[index] } }
        };
      } else yield { type: "message.delta", delta: "已读取四份真实设备文件。" };
    }
  } });
  let registration, context, mounted, filesMounted;
  const loadedDocument = new Y.Doc();
  const ui = await import("../../src/ui/workbench/runtime.ts");
  const { filePreviews } = await import("../../extensions/dev.tools/file-preview.js");
  try {
    assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
    const run = executor.execute({ sessionId, prompt: "读取四份文件", principal, target, policy });
    const completed = await run.completion;
    assert.equal(completed.status, "completed", JSON.stringify({ status: completed.status, error: completed.error }));
    const events = await runs.getEvents(run.runId);
    assert.equal(events.filter(event => event.type === "tool.requested").length, 4);
    assert.equal(events.filter(event => event.type === "tool.completed" && event.data.ok).length, 4);
    await collaboration.applyRunEvents(sessionId, { runId: run.runId, events });
    const persisted = await stateStore.readCollaborationDocument(sessionId);
    Y.applyUpdate(loadedDocument, persisted.state);
    const cards = [...loadedDocument.getMap("cards").values()].filter(card => card.kind === "tool");
    assert.equal(cards.length, 4);
    assert.ok(cards.every(card => card.executionContext.sourceId === `adc-binding:${binding.id}`));
    const commands = window.zion.commands;
    commands.registerCommand("zion.chatCards.getSessionAnnotations", id => values.get(`sessions.annotations.${id}`) || {});
    commands.registerCommand("zion.chatCards.updateSessionAnnotations", ({ sessionId: id, updater }) =>
      window.zion.state.set(`sessions.annotations.${id}`, updater(values.get(`sessions.annotations.${id}`) || {})));
    commands.registerCommand("zion.sessions.getMeta", id => values.get(`sessions.meta.${id}`) || {});
    commands.registerCommand("zion.sessions.patchMeta", ({ id, patch }) =>
      window.zion.state.set(`sessions.meta.${id}`, { ...values.get(`sessions.meta.${id}`), ...patch }));
    window.zion.inspector = ui.inspectorRuntime;
    ui.bindWorkbenchCore(window.zion);
    const { registerFilesPanel } = await import("../../extensions/dev.tools/files-panel.js");
    const { registerContextPanel } = await import("../../extensions/dev.tools/context-panel.js");
    const { ToolInlineWidget, ToolCallCardWidget } = await import("../../extensions/dev.tools/tool-calls.js");
    let contextView, filesView;
    window.zion.auxiliaryBar = { registerView(view) {
      if (view.id === "dev.tools.context") contextView = view;
      if (view.id === "dev.tools.files") filesView = view;
      return { dispose() {} };
    } };
    registration = registerFilesPanel();
    context = registerContextPanel();
    values.set("sessions.currentId", sessionId);
    values.set(`sessions.annotations.${sessionId}`, { tools: cards });
    // No terminal sidebar or file workspace has been opened.
    const card = cards[0];
    const inline = new ToolInlineWidget(card.id, card.name, card.args, true, true, null, card.result, sessionId).toDOM();
    document.body.append(inline); inline.querySelector(".zion-tool-open-file-button").click();
    await eventually(() => ui.inspectorRuntime.getActiveItem()?.file?.content === contents[0], "native projected card eye without terminal");
    assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
    await commands.executeCommand("tools.files.openSource", `adc-binding:${binding.id}`);
    const explorer = document.createElement("aside"); document.body.append(explorer);
    filesMounted = filesView.component.render(explorer);
    await eventually(() => explorer.querySelector(".zion-files-row.is-directory"), "native file directory without terminal");
    assert.equal(explorer.querySelector(".zion-files-source-select").options.length, 2);
    assert.equal(explorer.querySelector(".zion-files-source-select").value, `adc-binding:${binding.id}`);
    ui.inspectorRuntime.getItems().forEach(item => ui.inspectorRuntime.close(item.id));
    inline.remove();
    // Original pre-ADC requests contain only the old terminal session_id, with
    // no executionContext. Persist a verified connector-instance migration.
    const legacy = "zterminal1:node%3Aoriginal-device:instance%3Aoriginal-instance:workspace%3Aoriginal-workspace:session";
    const identity = legacyTerminalIdentity(legacy);
    await database.pool.query(`UPDATE runtime_execution_resources
      SET payload_json=jsonb_set(payload_json,'{legacyTerminalIdentities}',$3::jsonb)
      WHERE space_id=$1 AND id=$2`, [actor.space.id, binding.id, JSON.stringify([identity])]);
    await database.pool.query(`UPDATE runtime_run_events
      SET payload_json=jsonb_set(payload_json #- '{data,executionContext}',
        '{data,arguments,session_id}',to_jsonb($3::text),true)
      WHERE space_id=$1 AND run_id=$2 AND payload_json->>'type'='tool.requested'`,
    [actor.space.id, run.runId, legacy]);
    const oldEvents = (await runs.getEvents(run.runId)).filter(event => event.type === "tool.requested");
    assert.equal(oldEvents.length, 4);
    assert.ok(oldEvents.every(event => !event.data.executionContext && event.data.arguments.session_id === legacy));
    values.set(`sessions.annotations.${sessionId}`, { tools: cards.map(({ executionContext, ...header }) =>
      ({ ...header, args: { ...header.args, session_id: legacy } })) });
    values.set(`sessions.contextResources.${sessionId}`, [
      ...paths.flatMap(path => [
        { kind: "file", path: join(rootPath, path), observedPaths: [join(rootPath, path)],
          source: "openFilePreview", sourceId: `terminal:${legacy}`, sourceExplicit: true },
        { kind: "file", path: join(rootPath, path), source: "openFilePreview", sourceId: "local", sourceExplicit: true }
      ]),
      { kind: "file", path: "README.md", source: "read", sourceId: "local", sourceExplicit: false }
    ]);
    const container = document.createElement("aside"); document.body.append(container);
    mounted = contextView.component.render(container);
    await eventually(() => container.querySelectorAll(".is-file").length === 4, "historical file source restoration and deduplication");
    for (let index = 0; index < paths.length; index++) {
      const row = [...container.querySelectorAll(".is-file")].find(row => row.title === join(rootPath, paths[index]));
      assert.ok(row, paths[index]); row.querySelector(".zion-context-tree-main").click();
      await eventually(() => ui.inspectorRuntime.getActiveItem()?.file?.content === contents[index], `native history file ${index}`);
    }
    assert.equal(ui.inspectorRuntime.getItems().length, 4);
    assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
    const notes = ui.inspectorRuntime.getItems().find(item => item.path === join(rootPath, paths[2]));
    notes.onChange("未保存的中文草稿");
    const expanded = new ToolCallCardWidget(cards[2].id, cards[2].name, cards[2].args, cards[2].result, true, sessionId).toDOM();
    document.body.append(expanded); expanded.querySelector(".zion-tool-open-file-button").click();
    await eventually(() => ui.inspectorRuntime.getActiveItem()?.id === notes.id, "expanded eye shares preview tab");
    assert.equal(ui.inspectorRuntime.getActiveItem().file.content, "未保存的中文草稿");
    const terminal = await workspaceService.open({ principal: actor }, {
      resourceBindingId: binding.id, terminal: true, mode: "read-write"
    });
    await workspaceService.close({ principal: actor }, terminal.metadata.id);
    assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
    for (let index = 0; index < paths.length; index++) {
      await commands.executeCommand("tools.context.openFilePreview", {
        path: paths[index], sourceId: `adc-binding:${binding.id}`, sessionId
      });
      assert.equal(ui.inspectorRuntime.getActiveItem().file.content,
        index === 2 ? "未保存的中文草稿" : contents[index]);
    }
    if (renewAuthorization) {
      await renewAuthorization();
      assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
      assert.equal(filePreviews.get(notes.id).connectionClosed, true);
      const historical = new ToolInlineWidget(cards[0].id, cards[0].name, cards[0].args, true, true,
        null, cards[0].result, sessionId).toDOM();
      document.body.append(historical);
      historical.querySelector(".zion-tool-open-file-button").click();
      await eventually(() => ui.inspectorRuntime.getActiveItem()?.file?.content === contents[0]
        && !filePreviews.get(ui.inspectorRuntime.getActiveItem().id).connectionClosed, "historical card after new OAuth generation");
      historical.remove();
      for (let index = 0; index < paths.length; index++) {
        await window.zion.commands.executeCommand("tools.context.openFilePreview", {
          path: paths[index], sourceId: `adc-binding:${binding.id}`, sessionId
        });
        assert.equal(ui.inspectorRuntime.getActiveItem().file.content,
          index === 2 ? "未保存的中文草稿" : contents[index]);
      }
      const row = [...container.querySelectorAll(".is-file")].find(row => row.title === join(rootPath, paths[2]));
      assert.ok(row); row.querySelector(".zion-context-tree-main").click();
      await eventually(() => ui.inspectorRuntime.getActiveItem()?.id === notes.id
        && !filePreviews.get(notes.id).connectionClosed, "same draft tab after OAuth change");
      assert.equal(ui.inspectorRuntime.getItems().length, 4);
      await eventually(() => container.querySelectorAll(".is-file").length === 4, "old and current bindings deduplicate");
      await eventually(() => explorer.querySelector(".zion-files-row.is-directory")
        && explorer.querySelector(".zion-files-source-select").options.length === 2, "native directory picker after OAuth change");
      assert.equal((await workspaceService.list({ principal: actor })).terminals.length, 0);
      assert.ok(window.zion.notification.show);
    }
    return { nativeFilesWithoutTerminal: 4, runtimeRunSourcesPersisted: true, historicalSourcesRestored: true,
      contextFilesDeduplicated: 4, originalLegacyRequestsWithoutContext: true,
      terminalCloseKeepsFiles: true, draftPreserved: true,
      historicalFilesAfterAuthorizationChange: Boolean(renewAuthorization), fileSourcePickerDirectories: 1 };
  } finally {
    filesMounted?.dispose(); mounted?.dispose(); context?.dispose();
    filePreviews.forEach(record => { record.saving = false; });
    window.confirm = () => true;
    ui.inspectorRuntime.getItems().forEach(item => ui.inspectorRuntime.close(item.id));
    filePreviews.clear(); registration?.dispose();
    loadedDocument.destroy(); await collaboration.close();
  }
}

export function createFileVerificationRunStore(database, actor) {
  return new PostgresRunStore(database.pool, { spaceId: actor.space.id });
}
