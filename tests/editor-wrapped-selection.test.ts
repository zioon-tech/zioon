import { EditorSelection } from "@codemirror/state";
import { EditorView, RectangleMarker } from "@codemirror/view";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorCore } from "../src/editor/EditorCore";

let core: EditorCore | null = null;
afterEach(() => {
  core?.dispose();
  core = null;
  document.body.replaceChildren();
  vi.restoreAllMocks();
  delete (document as any).caretPositionFromPoint;
  delete (document as any).caretRangeFromPoint;
  delete (document as any).elementFromPoint;
});

const source = [
  "Previous paragraph", "", "```python",
  "# Observed from Ark Responses API production responses.",
  "# Not yet listed in the public Ark error-code documentation.",
  "```", "", "同时向方舟确认：", "", "Next paragraph", "", "Last paragraph"
].join("\n");

function fixture(
  readOnly = false, text = source,
  layout: { gaps?: Record<number, number>; blankHitsContent?: boolean } = {}
) {
  const host = document.body.appendChild(document.createElement("div"));
  host.appendChild(document.createElement("style")).textContent =
    ".cm-editor .cm-content .cm-line { padding: 0px; text-indent: 0px; direction: ltr; }";
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  core = new EditorCore(host, text, "wrapped-selection", { readOnly });
  const view = core.view;
  view.focus();
  const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
  const left = 382, top = 300, columns = 40, width = 320, rowHeight = 24;
  const boxes = lines.map(line => {
    const length = view.state.doc.lineAt(view.posAtDOM(line)).length;
    return { line, length, top: 0, height: Math.max(1, Math.ceil(length / columns)) * rowHeight };
  });
  let y = top;
  for (const [index, box] of boxes.entries()) {
    y += layout.gaps?.[index + 1] ?? 0;
    box.top = y;
    y += box.height;
  }
  const rects = (from: number, to: number) => {
    const line = view.state.doc.lineAt(from), box = boxes[line.number - 1];
    const start = from - line.from, end = to - line.from;
    if (start === end) {
      const row = Math.min(Math.floor(start / columns), Math.ceil(Math.max(1, line.length) / columns) - 1);
      return [new DOMRect(left + (start - row * columns) * 8, box.top + row * rowHeight, 0, rowHeight)];
    }
    const result: DOMRect[] = [];
    for (let pos = start; pos < end;) {
      const row = Math.floor(pos / columns), next = Math.min(end, (row + 1) * columns);
      result.push(new DOMRect(left + (pos % columns) * 8, box.top + row * rowHeight, (next - pos) * 8, rowHeight));
      pos = next;
    }
    return result;
  };
  const union = (values: DOMRect[]) => {
    const x = Math.min(...values.map(r => r.left)), y = Math.min(...values.map(r => r.top));
    return new DOMRect(x, y, Math.max(...values.map(r => r.right)) - x, Math.max(...values.map(r => r.bottom)) - y);
  };
  vi.spyOn(view.dom, "getBoundingClientRect").mockReturnValue(new DOMRect(left - 14, top, width + 28, y - top));
  vi.spyOn(view.contentDOM, "getBoundingClientRect").mockReturnValue(new DOMRect(left, top, width, y - top));
  vi.spyOn(view.scrollDOM, "getBoundingClientRect").mockReturnValue(new DOMRect(left - 14, top, width + 28, y - top));
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function () {
    return rects(view.posAtDOM(this.startContainer, this.startOffset), view.posAtDOM(this.endContainer, this.endOffset)) as unknown as DOMRectList;
  });
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function () {
    return union(Array.from(this.getClientRects()));
  });
  for (const box of boxes) {
    vi.spyOn(box.line, "getBoundingClientRect").mockReturnValue(new DOMRect(left, box.top, width, box.height));
    vi.spyOn(box.line, "getClientRects").mockReturnValue(
      [new DOMRect(left, box.top, width, box.height)] as unknown as DOMRectList
    );
    for (const br of box.line.querySelectorAll("br")) {
      const rect = new DOMRect(left, box.top, 0, rowHeight);
      vi.spyOn(br, "getBoundingClientRect").mockReturnValue(rect);
      vi.spyOn(br, "getClientRects").mockReturnValue([rect] as unknown as DOMRectList);
    }
    for (const child of box.line.querySelectorAll<HTMLElement>("span")) {
      vi.spyOn(child, "getClientRects").mockImplementation(() => {
        const from = view.posAtDOM(child, 0);
        return rects(from, from + (child.textContent?.length ?? 0)) as unknown as DOMRectList;
      });
    }
  }
  // Keep CodeMirror's real cached height map, DOM coordinate scanner and
  // selection painter. Only browser layout is simulated in this DOM test.
  vi.spyOn(view as any, "readMeasured").mockImplementation(() => {});
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: (_x: number, y: number) => {
      const box = boxes.find(box => y >= box.top && y < box.top + box.height);
      if (layout.blankHitsContent && (!box || !box.length)) return view.contentDOM;
      return box?.line ?? view.dom;
    }
  });
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: (x: number, y: number) => {
      const box = boxes.find(box => y >= box.top && y < box.top + box.height);
      if (!box) return null;
      const offset = Math.min(box.length, Math.floor((y - box.top) / rowHeight) * columns + Math.max(0, Math.min(columns, Math.round((x - left) / 8))));
      const line = view.state.doc.lineAt(view.posAtDOM(box.line));
      const walker = document.createTreeWalker(box.line, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const start = view.posAtDOM(node, 0) - line.from;
        if (offset >= start && offset <= start + (node.textContent?.length ?? 0)) {
          return { offsetNode: node, offset: offset - start };
        }
      }
      return { offsetNode: box.line, offset: 0 };
    }
  });
  const point = (pos: number) => {
    const line = view.state.doc.lineAt(pos), offset = pos - line.from;
    const row = Math.min(Math.floor(offset / columns), Math.ceil(Math.max(1, line.length) / columns) - 1);
    return { clientX: left + (offset - row * columns) * 8, clientY: boxes[line.number - 1].top + row * rowHeight + 12 };
  };
  const drag = (anchor: number, head: number, detail = 1, headCoordinates?: ReturnType<typeof point>) => {
    const start = point(anchor), end = headCoordinates ?? point(head);
    const target = boxes[view.state.doc.lineAt(anchor).number - 1].line;
    target.dispatchEvent(new MouseEvent("mousedown", { ...start, button: 0, buttons: 1, detail, bubbles: true, cancelable: true }));
    document.dispatchEvent(new MouseEvent("mousemove", { ...end, button: 0, buttons: 1, bubbles: true, cancelable: true }));
    document.dispatchEvent(new MouseEvent("mouseup", { ...end, button: 0, bubbles: true, cancelable: true }));
  };
  return { view, boxes, point, drag, top, left, width };
}

describe("wrapped code selection geometry", () => {
  it.each(
    [false, true].flatMap(readOnly => [false, true].flatMap(reverse =>
      [false, true].map(lineEnd => ({ readOnly, reverse, lineEnd }))))
  )("paints only selected code with $readOnly / reverse=$reverse / lineEnd=$lineEnd", ({ readOnly, reverse, lineEnd }) => {
    const { view, boxes, point, drag, top, left, width } = fixture(readOnly);
    const from = source.indexOf("# Observed");
    const to = lineEnd ? view.state.doc.line(5).to : source.indexOf("documentation") + "documentation".length;
    const end = point(to);
    const cached = EditorView.prototype.posAtCoords.call(view, { x: end.clientX, y: end.clientY }, false)!;
    expect(view.state.doc.lineAt(cached).number).not.toBe(5);
    drag(reverse ? to : from, reverse ? from : to);
    expect(core!.getSelection()).toBe(source.slice(from, to));
    expect(view.state.selection.main.anchor > view.state.selection.main.head).toBe(reverse);
    const markers = RectangleMarker.forRange(view, "cm-selectionBackground", view.state.selection.main);
    expect(markers.length).toBeGreaterThan(0);
    expect(Math.min(...markers.map(marker => marker.top)) + top).toBe(boxes[3].top);
    expect(Math.max(...markers.map(marker => marker.top + marker.height)) + top)
      .toBe(boxes[4].top + boxes[4].height);
    for (const marker of markers) {
      expect(marker.height).toBeGreaterThan(0);
      expect(marker.left + left - 14).toBeGreaterThanOrEqual(left);
      expect(marker.left + (marker.width ?? 0) + left - 14).toBeLessThanOrEqual(left + width);
    }
    const endpoint = { x: end.clientX, y: end.clientY };
    expect(view.posAtCoords(endpoint)).toBe(to);
    expect(view.posAndSideAtCoords(endpoint)?.pos).toBe(to);
  });

  it.each([false, true])("double-clicks documentation on its visual row with readOnly=%s", readOnly => {
    const { view, boxes, drag, top } = fixture(readOnly);
    const from = source.indexOf("documentation"), to = from + "documentation".length;
    drag(from + 1, from + 1, 2);
    expect(core!.getSelection()).toBe("documentation");
    const markers = RectangleMarker.forRange(view, "cm-selectionBackground", view.state.selection.main);
    expect(markers).toHaveLength(1);
    expect(markers[0].top + top).toBe(boxes[4].top + 24);
    expect(markers[0].height).toBe(24);
    expect(markers[0].width).toBe((to - from) * 8);
  });

  it("paints keyboard/programmatic selections using the same wrapped geometry", () => {
    const { view, boxes, top } = fixture();
    const from = source.indexOf("documentation"), to = from + "documentation".length;
    view.dispatch({ selection: EditorSelection.range(from, to) });
    const markers = RectangleMarker.forRange(view, "cm-selectionBackground", view.state.selection.main);
    expect(markers).toHaveLength(1);
    expect(markers[0].top + top).toBe(boxes[4].top + 24);
    expect(markers[0].height).toBe(24);
  });

  it("uses the Safari caret range API for pointer selection and painting", () => {
    const { view, boxes, drag, top } = fixture();
    const caretAtPoint = (document as any).caretPositionFromPoint;
    delete (document as any).caretPositionFromPoint;
    Object.defineProperty(document, "caretRangeFromPoint", {
      configurable: true,
      value: (x: number, y: number) => {
        const caret = caretAtPoint(x, y);
        if (!caret) return null;
        const range = document.createRange();
        range.setStart(caret.offsetNode, caret.offset);
        range.collapse(true);
        return range;
      }
    });
    const from = source.indexOf("# Observed"), to = source.indexOf("documentation") + "documentation".length;
    drag(from, to);
    expect(core!.getSelection()).toBe(source.slice(from, to));
    const markers = RectangleMarker.forRange(view, "cm-selectionBackground", view.state.selection.main);
    expect(Math.max(...markers.map(marker => marker.top + marker.height)) + top).toBe(boxes[4].top + boxes[4].height);
  });

  it("restores native coordinate APIs in source mode and reenables rendered geometry", () => {
    const { view, point } = fixture();
    const to = source.indexOf("documentation") + "documentation".length;
    const end = point(to), coords = { x: end.clientX, y: end.clientY };
    core!.setWysiwygEnabled(false);
    expect(view.posAtCoords(coords)).toBe(EditorView.prototype.posAtCoords.call(view, coords));
    expect(view.posAndSideAtCoords(coords)).toEqual(EditorView.prototype.posAndSideAtCoords.call(view, coords));
    core!.setWysiwygEnabled(true);
    expect(view.posAtCoords(coords)).toBe(to);
  });
});

describe("selection through blank space after a code block", () => {
  const text = [
    "其中真正适合作为机器判断依据的是：", "", "```text",
    "HTTP Status + Code", "```", "", "Message 只是展示和排障信息"
  ].join("\n");

  it.each([false, true])("stops on the actual blank row even when its hit is the content background, readOnly=%s", readOnly => {
    const { view, boxes, point, drag, left, top } = fixture(readOnly, text, {
      gaps: { 6: 12, 7: 12 }, blankHitsContent: true
    });
    const blank = view.state.doc.line(6), end = { ...point(blank.from), clientX: left + 120 };
    const cached = EditorView.prototype.posAtCoords.call(view, { x: end.clientX, y: end.clientY }, false)!;
    expect(view.state.doc.lineAt(cached).number).toBe(7);
    drag(0, blank.from, 1, end);
    expect(view.state.selection.main.head).toBe(blank.from);
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe(text.slice(0, blank.from));
    const markers = RectangleMarker.forRange(view, "cm-selectionBackground", view.state.selection.main);
    expect(Math.max(...markers.map(marker => marker.top + marker.height)) + top).toBeLessThanOrEqual(boxes[6].top);
    expect(view.state.doc.toString()).toBe(text);
  });

  it.each(
    [false, true].flatMap(readOnly => [false, true].flatMap(reverse =>
      [1, 2, 3].flatMap(detail => ["blank", "fence-margin", "paragraph-margin"].map(location =>
        ({ readOnly, reverse, detail, location })))))
  )("resolves $location with click count $detail / reverse=$reverse / readOnly=$readOnly", ({ readOnly, reverse, detail, location }) => {
    const { view, boxes, point, drag, left } = fixture(readOnly, text, {
      gaps: { 6: 12, 7: 12 }, blankHitsContent: true
    });
    const blank = view.state.doc.line(6), message = view.state.doc.line(7);
    const end = {
      clientX: left + 120,
      clientY: location === "blank" ? point(blank.from).clientY
        : location === "fence-margin" ? boxes[5].top - 6 : boxes[6].top - 6
    };
    const expected = location === "paragraph-margin" || location === "blank" && detail === 3 && !reverse
      ? message.from : blank.from;
    drag(reverse ? message.to : 0, expected, detail, end);
    expect(view.state.selection.main.head).toBe(expected);
    if (!reverse) expect(view.state.selection.main.to).toBeLessThanOrEqual(message.from);
    expect(view.state.doc.toString()).toBe(text);
  });

  it.each([1, 2, 3])("starts a click count %s gesture in paragraph spacing without selecting Message", detail => {
    const { view, boxes, left } = fixture(false, text, {
      gaps: { 6: 12, 7: 12 }, blankHitsContent: true
    });
    const point = { clientX: left + 120, clientY: boxes[6].top - 6 };
    view.contentDOM.dispatchEvent(new MouseEvent("mousedown", {
      ...point, button: 0, buttons: 1, detail, bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mouseup", { ...point, bubbles: true }));
    expect(view.state.selection.main.empty).toBe(true);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(7).from);
  });

  it.each([false, true])("ignores a following-line hit whose rectangle is below the pointer, readOnly=%s", readOnly => {
    const { view, boxes, point, drag, left } = fixture(readOnly, text, {
      gaps: { 6: 12, 7: 12 }, blankHitsContent: true
    });
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: (_x: number, y: number) => y >= boxes[5].top ? boxes[6].line
        : boxes.find(box => y >= box.top && y < box.top + box.height)?.line ?? view.contentDOM
    });
    const blank = view.state.doc.line(6);
    drag(0, blank.from, 1, { ...point(blank.from), clientX: left + 120 });
    expect(view.state.selection.main.head).toBe(blank.from);
  });
});
