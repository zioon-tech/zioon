import * as Y from "yjs";
import { createSessionDocumentProjector } from "../dev.session-manager/session-document-projector.js";
import { mergeProjectedCards } from "../dev.session-manager/collaboration-client.js";
import { projectRunEventToSession } from "../dev.langchain-chat/programmatic-session.js";
import { ensureTrailingUserPromptInDocText } from "../../src/chat/doc.ts";
import { conversationLineRanges } from "../../src/chat/session-document-format.js";

// Comments use the same document/card projector as ordinary conversations.
// Their editable document and applied-event checkpoint belong to the thread.
export function createCommentRuntimeProjection({
  zion, thread, runRecord, documentAnchor, readBody, getView, save
}) {
  const document = new Y.Doc();
  const text = document.getText("content");
  text.insert(0, thread.body || "");
  const runId = runRecord.id;
  const saved = thread.runtimeProjection?.runId === runId ? thread.runtimeProjection : null;
  if (saved?.projection) document.getMap("runProjection").set(runId, saved.projection);
  for (const card of saved?.cards || []) document.getMap("cards").set(card.id, card);
  const projector = createSessionDocumentProjector();
  let annotations = thread.chatAnnotations || {};
  const markerId = String(runId).replace(/-->/g, "").replace(/\s+/g, "_");
  const assistantHeader = `assistant <!-- zion-assistant:id=${markerId} -->`;
  const synchronizeText = value => {
    const before = text.toString();
    if (before === value) return;
    let from = 0, suffix = 0;
    while (from < before.length && from < value.length && before[from] === value[from]) from++;
    while (suffix < before.length - from && suffix < value.length - from
      && before[before.length - 1 - suffix] === value[value.length - 1 - suffix]) suffix++;
    document.transact(() => {
      text.delete(from, before.length - from - suffix);
      text.insert(from, value.slice(from, value.length - suffix));
    });
  };
  if (!saved) projector.prepareRun({
    document, runId, mode: "live", appendUserPrompt: true,
    documentAnchor: { fallback: documentAnchor?.fallback || {
      offset: text.length, before: text.toString().slice(-64), after: ""
    } }
  });
  const snapshot = () => ({
    body: text.toString(), chatAnnotations: annotations,
    runtimeProjection: {
      runId, projection: document.getMap("runProjection").get(runId),
      cards: [...document.getMap("cards").values()]
    },
    runtimeRun: runRecord
  });
  return {
    ready: saved ? Promise.resolve() : save(snapshot()),
    afterSequence: Number(saved?.projection?.lastSequence || 0),
    async project(event) {
      if (event.runId && event.runId !== runId) return;
      const previous = document.getMap("runProjection").get(runId);
      const lastSequence = Number(previous?.lastSequence || 0);
      const sequenced = Number(event.sequence) > 0;
      if (sequenced && Number(event.sequence) <= lastSequence) return;
      const currentBody = readBody();
      if (currentBody == null) throw new Error("评论已删除，已停止同步回答。");
      synchronizeText(currentBody);
      if (["run.resumed", "attempt.started"].includes(event.type) && previous?.status === "waiting") {
        // A reply resumes the execution, but starts a new visible assistant
        // turn after the user's reply. Keep the previous answer and its cards.
        const lines = conversationLineRanges(text.toString());
        const assistantIndex = lines.findIndex(line => !line.literal && line.line.startsWith(assistantHeader));
        const replyIndex = lines.findIndex((line, index) => index > assistantIndex
          && !line.literal && /^user(?:\s|$)/.test(line.line));
        if (assistantIndex >= 0 && replyIndex > assistantIndex) {
          const nextRole = lines.find((line, index) => index > replyIndex
            && !line.literal && /^(?:system|user|assistant|tool)(?:\s|$)/.test(line.line));
          const replyEnd = nextRole?.start ?? text.length;
          if (text.toString().slice(lines[replyIndex].start + 4, replyEnd).trim()) {
            const historicalId = `${markerId}:before-resume:${event.sequence}`;
            const historicalHeader = `assistant <!-- zion-assistant:id=${historicalId} -->`;
            const offsetDelta = historicalHeader.length - assistantHeader.length;
            document.transact(() => {
              text.delete(lines[assistantIndex].start, assistantHeader.length);
              text.insert(lines[assistantIndex].start, historicalHeader);
              for (const [id, card] of document.getMap("cards")) {
                if (card.assistantBlockId === runId) document.getMap("cards").set(id, {
                  ...card, assistantBlockId: historicalId
                });
              }
              document.getMap("runProjection").delete(runId);
              const offset = replyEnd + offsetDelta;
              projector.prepareRun({
                document, runId, mode: "live", appendUserPrompt: true,
                documentAnchor: { fallback: {
                  offset, before: text.toString().slice(Math.max(0, offset - 64), offset),
                  after: text.toString().slice(offset, offset + 64)
                } }
              });
              document.getMap("runProjection").set(runId, {
                ...document.getMap("runProjection").get(runId),
                lastSequence, reasoningCount: previous.reasoningCount,
                projectedModelOutput: previous.projectedModelOutput
              });
            });
          }
        }
      }
      const unchangedWaiting = !sequenced && event.type === "run.waiting"
        && previous?.status === "waiting"
        && (!event.data?.output || event.data.output === previous.projectedOutput);
      if (!unchangedWaiting) projector.projectEvents({ document, runId, events: [event] });
      let projection = document.getMap("runProjection").get(runId);
      // Status fetched after stream closure is not a received remote event.
      // Never let reconciliation consume the next real event's sequence.
      if (!sequenced && projection) {
        projection = { ...projection, lastSequence };
        document.getMap("runProjection").set(runId, projection);
      }
      if (projection?.detached || projection?.pendingAnchor) {
        throw new Error("评论的回答位置已被修改，已保留当前内容；可在运行记录中查看完整回答。");
      }
      if (event.type === "run.waiting") {
        const lines = conversationLineRanges(text.toString());
        const startLineHint = lines.findIndex(line => !line.literal
          && line.line.startsWith(assistantHeader));
        if (startLineHint >= 0) {
          const next = ensureTrailingUserPromptInDocText(text.toString(), {
            autoInsertUserPrompt: true, startLineHint
          });
          const beforePrompt = text.toString();
          // The shared helper may reuse the final blank line. The projector
          // owns that newline, so preserve it and add a separate role boundary.
          synchronizeText(beforePrompt.endsWith("\n") && next.text.startsWith(beforePrompt)
            && next.text.slice(beforePrompt.length).startsWith("user ")
            ? beforePrompt + "\n" + next.text.slice(beforePrompt.length)
            : next.text);
        }
      }
      annotations = mergeProjectedCards(annotations, document.getMap("cards"));
      await save({
        body: text.toString(),
        chatAnnotations: annotations,
        runtimeProjection: { runId, projection, cards: [...document.getMap("cards").values()] },
        runtimeRun: {
          ...runRecord,
          status: projection?.status || runRecord.status,
          waiting: projection?.status === "waiting" ? event.data?.waiting || runRecord.waiting : null
        }
      });
      await projectRunEventToSession(zion, thread.threadSessionId, event, {
        requestSource: "comments", backend: "runtime", documentProjectionMode: "comment",
        cardsProjected: true,
        panelId: `comments:${thread.id}`, assistantBlockId: runId,
        editorView: getView(), documentWriter: false,
        appendAssistantToken: async () => true
      });
    },
    dispose() { document.destroy(); }
  };
}
