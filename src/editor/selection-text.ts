import { Facet, type EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

// Rendering owns this projection. Commands keep source positions for edits
// and anchors, and ask explicitly for the text the user sees.
export const presentedText = Facet.define<(state: EditorState, from: number, to: number) => string>();

export function getSelectionText(state: EditorState, from: number, to: number): string {
  const provider = state.facet(presentedText)[0];
  return provider ? provider(state, from, to) : state.sliceDoc(from, to);
}

export function getSelectedText(state: EditorState): string {
  return state.selection.ranges.filter(range => !range.empty)
    .map(range => getSelectionText(state, range.from, range.to)).join(state.lineBreak);
}

export const presentedClipboard = EditorView.clipboardOutputFilter.of((text, state) => {
  const ranges = state.selection.ranges.filter(range => !range.empty);
  if (ranges.length) {
    const raw = ranges.map(range => state.sliceDoc(range.from, range.to)).join(state.lineBreak);
    return raw === text ? getSelectedText(state) : text;
  }
  // CodeMirror's linewise copy also keeps its native deletion/undo behavior.
  const lines = [...new Set(state.selection.ranges.map(range => state.doc.lineAt(range.from).number))];
  return lines.map(number => {
    const line = state.doc.line(number);
    return getSelectionText(state, line.from, line.to);
  }).join(state.lineBreak);
});
