import { Facet, findClusterBreak } from "@codemirror/state";
import { EditorView } from "@codemirror/view";

type Coordinates = { x: number; y: number };
type Position = { pos: number; assoc: 1 | -1 };
export type RenderedPosition = Position & { rendered?: true; boundary?: true };

export const renderedCoordinates = Facet.define<boolean, boolean>({
  combine: values => values.some(Boolean)
});

function caretAssociation(document: Document, node: Node, offset: number, point: Coordinates): 1 | -1 {
  if (node.nodeType !== Node.TEXT_NODE) return 1;
  const text = node.nodeValue || "";
  const range = document.createRange();
  const containsPoint = (from: number, to: number) => {
    range.setStart(node, from); range.setEnd(node, to);
    return Array.from(range.getClientRects()).some(rect =>
      point.x >= rect.left && point.x <= rect.right
      && point.y >= rect.top && point.y <= rect.bottom);
  };
  if (offset < text.length && containsPoint(offset, findClusterBreak(text, offset))) return 1;
  if (offset > 0 && containsPoint(findClusterBreak(text, offset, false), offset)) return -1;
  return offset === text.length && offset > 0 ? -1 : 1;
}

export function renderedPositionAtCoords(
  view: EditorView, point: Coordinates, native: Position | null, target?: EventTarget | null
): RenderedPosition | null {
  const document = view.contentDOM.ownerDocument;
  const hit = document.elementFromPoint?.(point.x, point.y) ?? target;
  const element = hit instanceof Element ? hit : hit instanceof Node ? hit.parentElement : null;
  if (target && element?.closest(".cm-gutters, button, input, textarea, select")) return native;
  let lineDOM = element?.closest<HTMLElement>(".cm-line") ?? null;
  if (lineDOM?.parentElement !== view.contentDOM) lineDOM = null;
  if (target && !lineDOM && element && element !== view.contentDOM && view.contentDOM.contains(element)) return native;
  if (lineDOM) {
    const rect = lineDOM.getBoundingClientRect();
    if (point.y < rect.top || point.y > rect.bottom) lineDOM = null;
  }
  // Empty rows and line margins hit the content background. Resolve them
  // from live line boxes as well, rather than projecting x onto the next text.
  if (!lineDOM) {
    const editor = view.dom.getBoundingClientRect();
    if (point.x >= editor.left && point.x <= editor.right) {
      let previous: HTMLElement | null = null;
      for (const child of Array.from(view.contentDOM.children)) {
        if (!(child instanceof HTMLElement)) continue;
        const rect = child.getBoundingClientRect();
        if (!rect.width && !rect.height) continue;
        if (!child.classList.contains("cm-line")) {
          if (point.y >= rect.top && point.y < rect.bottom) return native;
          if (rect.bottom <= point.y) previous = null;
          continue;
        }
        if (rect.height > 0 && point.y >= rect.top && point.y < rect.bottom) {
          lineDOM = child;
          break;
        }
        if (rect.bottom <= point.y) previous = child;
        else if (rect.top > point.y) {
          if (previous) {
            const line = view.state.doc.lineAt(view.posAtDOM(previous, 0));
            return { pos: Math.min(view.state.doc.length, line.to + 1), assoc: 1, rendered: true, boundary: true };
          }
          break;
        }
      }
    }
  }
  if (!lineDOM) return native;
  const rect = lineDOM.getBoundingClientRect();
  if (point.y < rect.top || point.y > rect.bottom) return native;
  const line = view.state.doc.lineAt(view.posAtDOM(lineDOM, 0));
  const fallback: RenderedPosition | null = native == null ? null : {
    pos: Math.max(line.from, Math.min(line.to, native.pos)),
    assoc: native.pos >= line.to ? -1 : native.pos <= line.from ? 1 : native.assoc,
    rendered: true
  };
  if (!line.length) return { pos: line.from, assoc: 1, rendered: true };

  const caretDocument = document as Document & {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const x = Math.max(rect.left + 1, Math.min(rect.right - 1, point.x));
  const caret = caretDocument.caretPositionFromPoint?.(x, point.y);
  const range = caret ? null : caretDocument.caretRangeFromPoint?.(x, point.y);
  const node = caret?.offsetNode ?? range?.startContainer;
  const offset = caret?.offset ?? range?.startOffset;
  if (!node || offset == null || !lineDOM.contains(node)) return fallback;
  const pos = view.posAtDOM(node, offset);
  if (pos < line.from || pos > line.to) return fallback;
  return { pos, assoc: pos === line.to ? -1 : caretAssociation(document, node, offset, point), rendered: true };
}

// Use the public coordinate APIs for every consumer, including CodeMirror's
// own wrapped-selection painter. Source mode keeps the original implementation.
export class RenderedEditorView extends EditorView {
  override posAtCoords(coords: Coordinates, precise: false): number;
  override posAtCoords(coords: Coordinates): number | null;
  override posAtCoords(coords: Coordinates, precise = true): number | null {
    if (!this.state.facet(renderedCoordinates)) {
      return precise ? super.posAtCoords(coords) : super.posAtCoords(coords, false);
    }
    const native = precise ? super.posAndSideAtCoords(coords) : super.posAndSideAtCoords(coords, false);
    return renderedPositionAtCoords(this, coords, native)?.pos ?? null;
  }

  override posAndSideAtCoords(coords: Coordinates, precise: false): Position;
  override posAndSideAtCoords(coords: Coordinates): Position | null;
  override posAndSideAtCoords(coords: Coordinates, precise = true): Position | null {
    const native = precise ? super.posAndSideAtCoords(coords) : super.posAndSideAtCoords(coords, false);
    return this.state.facet(renderedCoordinates) ? renderedPositionAtCoords(this, coords, native) : native;
  }
}
