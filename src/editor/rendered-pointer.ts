import { EditorSelection, findClusterBreak } from "@codemirror/state";
import { EditorView, type MouseSelectionStyle } from "@codemirror/view";
import { renderedCoordinates, renderedPositionAtCoords, type RenderedPosition } from "./rendered-geometry";

function pointerPosition(view: EditorView, event: MouseEvent): RenderedPosition | null {
  const point = { x: event.clientX, y: event.clientY };
  const native = EditorView.prototype.posAndSideAtCoords.bind(view)(point, false);
  return renderedPositionAtCoords(view, point, native, event.target);
}

function rangeForPointer(view: EditorView, point: RenderedPosition, type: number) {
  const { pos } = point, line = view.state.doc.lineAt(pos);
  if (type === 1 || point.boundary) return EditorSelection.cursor(pos, point.assoc);
  if (type >= 3) {
    return EditorSelection.undirectionalRange(line.from, line.to < view.state.doc.length ? line.to + 1 : line.to);
  }
  if (!line.length) return EditorSelection.cursor(pos);
  // Match CodeMirror's word/space/punctuation groups, including grapheme
  // boundaries and language-provided character categories.
  const categorize = view.state.charCategorizer(pos), offset = pos - line.from;
  const bias = offset === 0 ? 1 : offset === line.length ? -1 : point.assoc;
  let from = offset, to = offset;
  if (bias < 0) from = findClusterBreak(line.text, offset, false);
  else to = findClusterBreak(line.text, offset);
  const category = categorize(line.text.slice(from, to));
  while (from > 0) {
    const previous = findClusterBreak(line.text, from, false);
    if (categorize(line.text.slice(previous, from)) !== category) break;
    from = previous;
  }
  while (to < line.length) {
    const next = findClusterBreak(line.text, to);
    if (categorize(line.text.slice(to, next)) !== category) break;
    to = next;
  }
  return EditorSelection.undirectionalRange(line.from + from, line.from + to);
}

const mouseSelectionStyle = EditorView.mouseSelectionStyle.of((view, event): MouseSelectionStyle | null => {
  if (event.button !== 0 || event.detail < 1) return null;
  let start = pointerPosition(view, event);
  // Keep widget/gutter gestures native. Text gestures need the same mapping
  // throughout a drag, even when their initial cached coordinates were right.
  if (!start?.rendered) return null;
  const type = event.detail;
  let selection = view.state.selection;
  return {
    update(update) {
      if (update.docChanged) {
        start = { ...start!, pos: update.changes.mapPos(start!.pos, start!.assoc) };
        selection = selection.map(update.changes);
      }
    },
    get(currentEvent, extend, multiple) {
      const current = pointerPosition(view, currentEvent) ?? start!;
      let range = rangeForPointer(view, current, type);
      if (start!.pos !== current.pos && !extend) {
        const initial = rangeForPointer(view, start!, type);
        const from = Math.min(initial.from, range.from), to = Math.max(initial.to, range.to);
        range = from < range.from ? EditorSelection.range(from, to, range.assoc)
          : EditorSelection.range(to, from, range.assoc);
      }
      if (extend) return selection.replaceRange(selection.main.extend(range.from, range.to, range.assoc));
      if (multiple) {
        if (type === 1 && selection.ranges.length > 1) {
          const index = selection.ranges.findIndex(range => range.from <= current.pos && range.to >= current.pos);
          if (index >= 0) {
            return EditorSelection.create(selection.ranges.filter((_, i) => i !== index),
              index === selection.mainIndex ? 0 : selection.mainIndex - (selection.mainIndex > index ? 1 : 0));
          }
        }
        return selection.addRange(range);
      }
      return EditorSelection.create([range]);
    }
  };
});

export const renderedPointerSelection = [renderedCoordinates.of(true), mouseSelectionStyle];
