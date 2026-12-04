import { ChangeSet, EditorSelection, type StateEffect, type Text } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

export type EditorViewportState = {
  doc: Text;
  selection: EditorSelection;
  scrollTop: number;
  scrollLeft: number;
  anchorPos: number;
  anchorOffset: number;
  anchorKind: "text" | "block";
  effect: StateEffect<unknown>;
  sessionId: string | null;
};

export type PersistedEditorViewportState = Pick<EditorViewportState,
  "scrollTop" | "scrollLeft" | "anchorPos" | "anchorOffset" | "anchorKind" | "sessionId"> & {
  selectionAnchor: number;
  selectionHead: number;
};

type RestoreOptions = { selection?: boolean; isCurrent?: () => boolean };

const pending = new WeakMap<EditorView, { state: EditorViewportState; cancel(): void }>();
const captured = new WeakMap<EditorView, EditorViewportState>();
const interactionEvents = ["wheel", "pointerdown", "touchstart", "keydown"] as const;

function documentChanges(before: Text, after: Text): ChangeSet {
  if (before.eq(after)) return ChangeSet.empty(before.length);
  const oldText = before.toString(), nextText = after.toString();
  let from = 0, to = oldText.length, end = nextText.length;
  while (from < to && from < end && oldText[from] === nextText[from]) from++;
  while (to > from && end > from && oldText[to - 1] === nextText[end - 1]) { to--; end--; }
  return ChangeSet.of({ from, to, insert: nextText.slice(from, end) }, before.length);
}

function mapViewport(state: EditorViewportState, doc: Text, changes?: ChangeSet): EditorViewportState {
  const mapped = changes ?? documentChanges(state.doc, doc);
  return {
    ...state, doc,
    anchorPos: mapped.mapPos(state.anchorPos, 1),
    selection: state.selection.map(mapped),
    effect: state.effect.map(mapped)!
  };
}

// A layout snapshot belongs to this editor/session, not to an immutable document
// revision. Draft insertion, hydration and background edits map its positions.
export const editorViewportTracking = EditorView.updateListener.of(update => {
  if (!update.docChanged) return;
  const restoring = pending.get(update.view)?.state, stored = captured.get(update.view);
  if (!restoring && !stored) return;
  const states = new Set([restoring, stored]);
  let fullReplace = false, ranges = 0;
  update.changes.iterChangedRanges((from, to) => {
    ranges++;
    if (from === 0 && to === update.startState.doc.length) fullReplace = true;
  });
  for (const state of states) {
    if (!state) continue;
    const sessionId = update.view.dom.getAttribute("data-session-id");
    if (state.sessionId && state.sessionId !== sessionId) {
      cancelEditorViewportRestore(update.view);
      captured.delete(update.view);
      continue;
    }
    const changes = state.doc === update.startState.doc && !(fullReplace && ranges === 1)
      ? update.changes : undefined;
    Object.assign(state, mapViewport(state, update.state.doc, changes));
  }
  // A full setValue can map CodeMirror's queued target to the document end
  // even when the actual text is unchanged. Replace it with the mapped target.
  if (fullReplace && restoring && pending.get(update.view)?.state === restoring) {
    update.view.dispatch({ effects: restoring.effect });
  }
});

export function captureEditorViewport(view: EditorView | null | undefined): EditorViewportState | null {
  if (!view?.state?.doc || !view.scrollDOM) return null;
  const saved = pending.get(view)?.state;
  if (saved && saved.doc === view.state.doc) {
    const state = { ...saved, selection: view.state.selection };
    captured.set(view, state);
    return state;
  }
  const scroller = view.scrollDOM;
  // Settle any preceding measurement before interpreting screen coordinates.
  view.lineBlockAtHeight(scroller.scrollTop);
  const { scrollTop, scrollLeft } = scroller;
  const viewportTop = scroller.getBoundingClientRect().top + scroller.clientTop;
  const previous = captured.get(view);
  const previousCoords = previous?.anchorKind === "text" && previous.doc === view.state.doc
    && previous.sessionId === view.dom.getAttribute("data-session-id")
    ? view.coordsAtPos(previous.anchorPos, 1) : null;
  // Reflow can put the reference character in the middle of a visual row.
  // Reuse it while it is still at the restored position, instead of replacing
  // it with a different row-start character on every drag.
  if (previousCoords && Math.abs(viewportTop - previousCoords.top - previous!.anchorOffset) < 1) {
    const state = { ...previous!, selection: view.state.selection, scrollTop, scrollLeft };
    captured.set(view, state);
    return state;
  }
  const rect = scroller.getBoundingClientRect(), contentRect = view.contentDOM.getBoundingClientRect();
  const position = rect.height > 0 && rect.width > 0 ? view.posAtCoords({
    x: Math.max(rect.left + scroller.clientLeft + 8, contentRect.left + 8),
    y: viewportTop + 8
  }) : null;
  const measured = position == null ? null : view.coordsAtPos(position, 1);
  // A tall block widget may only expose its distant boundary, not text at the
  // hit point. Native block snapshots retain that widget's internal offset.
  const coords = measured && Math.abs(viewportTop - measured.top) < rect.height ? measured : null;
  const snapshot = view.scrollSnapshot();
  const anchorPos = coords ? position! : snapshot.value.range.head;
  const anchorOffset = coords ? viewportTop - coords.top : -snapshot.value.yMargin;
  const state = {
    doc: view.state.doc,
    selection: view.state.selection,
    scrollTop, scrollLeft,
    anchorPos, anchorOffset,
    anchorKind: coords ? "text" as const : "block" as const,
    effect: coords ? EditorView.scrollIntoView(anchorPos, { y: "start", yMargin: -anchorOffset, xMargin: 0 }) : snapshot,
    sessionId: view.dom.getAttribute("data-session-id")
  };
  captured.set(view, state);
  return state;
}

export function capturePersistedEditorViewport(view: EditorView | null | undefined): PersistedEditorViewportState | null {
  const state = captureEditorViewport(view);
  if (!state) return null;
  const { scrollTop, scrollLeft, anchorPos, anchorOffset, anchorKind, sessionId } = state;
  const { anchor: selectionAnchor, head: selectionHead } = state.selection.main;
  return { scrollTop, scrollLeft, anchorPos, anchorOffset, anchorKind, sessionId, selectionAnchor, selectionHead };
}

// A refresh has a new document/view, so rebuild the native target after
// hydration. Older workspace snapshots used a block anchor and remain valid.
export function restorePersistedEditorViewport(view: EditorView, value: unknown, opts: RestoreOptions = {}): boolean {
  if (!value || typeof value !== "object" || opts.isCurrent?.() === false) return false;
  const saved = value as Partial<PersistedEditorViewportState>;
  const sessionId = view.dom.getAttribute("data-session-id");
  if (saved.sessionId && saved.sessionId !== sessionId) return false;
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  const position = (value: number) => Math.max(0, Math.min(view.state.doc.length, Math.trunc(value)));
  const anchorPos = finite(saved.anchorPos) ? position(saved.anchorPos) : null;
  if (anchorPos == null && !finite(saved.scrollTop)) return false;
  const anchorOffset = finite(saved.anchorOffset) ? saved.anchorOffset : 0;
  const scrollLeft = finite(saved.scrollLeft) ? Math.max(0, saved.scrollLeft) : 0;
  let scrollTop = finite(saved.scrollTop) ? Math.max(0, saved.scrollTop) : 0;
  let referencePos = anchorPos;
  let referenceOffset = anchorOffset;
  let effect: StateEffect<unknown>;
  const anchorKind = saved.anchorKind === "text" && anchorPos != null ? "text" : "block";
  cancelEditorViewportRestore(view);
  if (anchorKind === "text") {
    effect = EditorView.scrollIntoView(anchorPos!, { y: "start", yMargin: -anchorOffset, xMargin: 0 });
  } else {
    // Seed a fresh public snapshot from the measured block, preserving offsets
    // inside tall widgets without constructing CodeMirror's private targets.
    if (anchorPos != null) scrollTop = Math.max(0, view.lineBlockAt(anchorPos).top + anchorOffset);
    view.scrollDOM.scrollTop = scrollTop;
    view.scrollDOM.scrollLeft = scrollLeft;
    const snapshot = view.scrollSnapshot();
    effect = snapshot;
    referencePos = snapshot.value.range.head;
    referenceOffset = -snapshot.value.yMargin;
  }
  const selection = finite(saved.selectionAnchor)
    ? EditorSelection.single(position(saved.selectionAnchor),
      finite(saved.selectionHead) ? position(saved.selectionHead) : position(saved.selectionAnchor))
    : view.state.selection;
  restoreEditorViewport(view, {
    doc: view.state.doc, selection, scrollTop, scrollLeft,
    anchorPos: referencePos!, anchorOffset: referenceOffset, anchorKind, effect, sessionId
  }, { ...opts, selection: opts.selection !== false });
  return true;
}

export function cancelEditorViewportRestore(view: EditorView): void {
  pending.get(view)?.cancel();
}

// Restore through CodeMirror's native scrolling phase, after its layout has
// settled. Writing vertical offsets in requestMeasure would compete with the
// editor's own anchor correction and cannot preserve text inside wrapped lines.
export function restoreEditorViewport(
  view: EditorView,
  state: EditorViewportState | null | undefined,
  opts: RestoreOptions = {}
): void {
  if (!state || opts.isCurrent?.() === false) return;
  const sessionId = view.dom.getAttribute("data-session-id");
  if (state.sessionId && sessionId && state.sessionId !== sessionId) return;
  cancelEditorViewportRestore(view);
  const restored = mapViewport(state, view.state.doc);
  const scroller = view.scrollDOM;
  scroller.scrollTop = restored.scrollTop;
  scroller.scrollLeft = restored.scrollLeft;
  const saved = { state: restored, cancel };
  function finish() {
    if (pending.get(view) !== saved) return;
    pending.delete(view);
    for (const type of interactionEvents) view.dom.removeEventListener(type, cancel, true);
  }
  function cancel() {
    if (pending.get(view) !== saved) return;
    finish();
    // Replace the queued native target with the current position and consume
    // it before the user's wheel/selection action proceeds.
    const current = view.scrollSnapshot();
    view.dispatch({ effects: current });
    view.lineBlockAt(current.value.range.head);
  }
  pending.set(view, saved);
  captured.set(view, restored);
  for (const type of interactionEvents) view.dom.addEventListener(type, cancel, { capture: true, passive: true });
  view.dispatch({ effects: restored.effect, ...(opts.selection ? { selection: restored.selection } : {}) });
  view.requestMeasure({
    key: pending,
    read: () => view.dom.isConnected && view.dom.getAttribute("data-session-id") === sessionId
      && opts.isCurrent?.() !== false,
    write: current => {
      if (pending.get(view) !== saved) return;
      if (current) {
        finish();
      } else {
        // Native measurements are in progress; cancel outside that update.
        queueMicrotask(cancel);
      }
    }
  });
}

// Loading a moved tab may be async. User input in that panel or a later tab
// switch takes precedence over the captured viewport.
export async function openWithEditorViewport(opts: {
  host: HTMLElement;
  state: EditorViewportState | null;
  open(): boolean | Promise<boolean>;
  getView(): EditorView | null | undefined;
  isCurrent(): boolean;
}): Promise<boolean> {
  let interacted = false;
  const cancel = () => { interacted = true; };
  for (const type of interactionEvents) opts.host.addEventListener(type, cancel, { capture: true, passive: true });
  try {
    const opened = await opts.open();
    const view = opts.getView();
    if (opened !== false && !interacted && opts.isCurrent() && view && opts.state) {
      restoreEditorViewport(view, opts.state, { selection: true, isCurrent: opts.isCurrent });
    }
    return opened;
  } finally {
    for (const type of interactionEvents) opts.host.removeEventListener(type, cancel, true);
  }
}
