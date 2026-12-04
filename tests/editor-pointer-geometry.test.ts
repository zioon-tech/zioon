import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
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

const rect = (left: number, top: number, width: number, height: number) =>
  new DOMRect(left, top, width, height);

function fixture(source = "Previous paragraph\n\n**路由规则也很像 ADC**\n\nNext paragraph", readOnly = false, rowHeight = 30) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  core = new EditorCore(host, source, "pointer-geometry", { readOnly });
  const view = core.view;
  view.focus();
  const lines = Array.from(view.contentDOM.querySelectorAll<HTMLElement>(".cm-line"));
  const textRect = (node: Node, start = 0, end = node.textContent?.length ?? 0) => {
    const line = (node.nodeType === Node.ELEMENT_NODE ? node as HTMLElement : node.parentElement)!.closest(".cm-line");
    const index = lines.indexOf(line as HTMLElement);
    return rect(540 + start * 10, 300 + index * rowHeight, (end - start) * 10, 20);
  };
  vi.spyOn(view.contentDOM, "getBoundingClientRect").mockReturnValue(rect(540, 300, 720, 200));
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function () {
    return [textRect(this.startContainer, this.startOffset, this.endOffset)] as unknown as DOMRectList;
  });
  vi.spyOn(Range.prototype, "getBoundingClientRect").mockImplementation(function () {
    return textRect(this.startContainer, this.startOffset, this.endOffset);
  });
  lines.forEach((line, index) => {
    vi.spyOn(line, "getBoundingClientRect").mockReturnValue(rect(540, 296 + index * rowHeight, 720, rowHeight));
    vi.spyOn(line, "getClientRects").mockImplementation(() => [textRect(line)] as unknown as DOMRectList);
    for (const child of line.querySelectorAll<HTMLElement>("span")) {
      vi.spyOn(child, "getClientRects").mockImplementation(() => [textRect(child)] as unknown as DOMRectList);
    }
  });
  // Model a layout change before the next measurement. Leave the real height
  // map and InlineCoordsScan intact; don't mock their final hit-test results.
  vi.spyOn(view as any, "readMeasured").mockImplementation(() => {});
  const click = (target: HTMLElement, x = 728, y = 335, shiftKey = false, metaKey = false, detail = 1) => {
    target.dispatchEvent(new MouseEvent("mousedown", {
      button: 0, buttons: 1, detail, clientX: x, clientY: y, shiftKey, metaKey,
      bubbles: true, cancelable: true
    }));
  };
  return { view, lines, click };
}

function caretAt(line: HTMLElement, text: string, offset = 1) {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const index = node.textContent?.indexOf(text) ?? -1;
    if (index < 0) continue;
    Object.defineProperty(document, "caretPositionFromPoint", {
      configurable: true,
      value: () => ({ offsetNode: node, offset: index + offset })
    });
    return node;
  }
  throw new Error(`Missing rendered text: ${text}`);
}

describe("rendered pointer geometry", () => {
  it("places the caret on the blank DOM line clicked above a rendered bold line", () => {
    const { view, lines, click } = fixture();
    expect(view.state.doc.lineAt(view.posAtCoords({ x: 728, y: 335 }, false)!).number).toBe(3);
    click(lines[1]);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
  });

  it.each([false, true])("double-clicks the actual CLI word above the next block with readOnly=%s", readOnly => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, readOnly, 60);
    caretAt(lines[1], "CLI");
    expect(view.state.doc.lineAt(view.posAtCoords({ x: 680, y: 365 }, false)!).number).not.toBe(2);
    click(lines[1], 680, 365, false, false, 1);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    click(lines[1], 680, 365, false, false, 2);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to)).toBe("CLI");
    expect(view.state.doc.toString()).toBe(source);
  });

  it.each([false, true])("selects CLI in the paragraph immediately above a rendered table with readOnly=%s", readOnly => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\n| 维度 | Mojo / Daemon | ADC |\n| --- | --- | --- |\n| 授权 | SSO | 设备授权 |\n\nNext paragraph";
    const { view, lines, click } = fixture(source, readOnly, 60);
    expect(view.contentDOM.querySelector(".cm-md-table-scroll")).toBeTruthy();
    caretAt(lines[1], "CLI");
    click(lines[1], 680, 365, false, false, 2);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(core!.getSelection()).toBe("CLI");
    expect(view.state.doc.toString()).toBe(source);
  });

  it("triple-clicks the actual paragraph and its line break", () => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    caretAt(lines[1], "CLI");
    click(lines[1], 680, 365, false, false, 3);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to))
      .toBe("ADC 依据公开的 CLI Skill 契约\n");
  });

  it("corrects a drag that starts on an accurate line and moves into a stale-height blank line", () => {
    const { view, lines, click } = fixture();
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: (_x: number, y: number) => y < 326 ? lines[0] : lines[1]
    });
    caretAt(lines[0], "Previous", 3);
    click(lines[0], 570, 305);
    expect(view.state.selection.main.head).toBe(3);
    document.dispatchEvent(new MouseEvent("mousemove", {
      button: 0, buttons: 1, clientX: 570, clientY: 335, bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.main.anchor).toBe(3);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
  });

  it.each([
    ["CLI", 1], ["Skill", 1], ["label", 1], ["/", 0],
    ["你好", 1], ["café", 1], ["👩‍💻", 0]
  ] as const)("selects the visible %s group across inline formats and Unicode", (word, offset) => {
    const source = "Previous paragraph\nADC **CLI** / `Skill` [label](https://example.com) 你好 café 👩‍💻\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    const node = caretAt(lines[1], word, offset);
    click(node.parentElement!, 680, 365, false, false, 2);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(core!.getSelection()).toBe(word);
    expect(view.state.doc.toString()).toBe(source);
  });

  it.each(["CLI Skill", "**CLI** Skill", "`CLI` Skill", "[CLI](https://example.com) Skill"])(
    "selects the clicked word when its caret lands on the trailing boundary of %s", body => {
      const { view, lines, click } = fixture(`Previous paragraph\n${body}\n\nNext paragraph`, false, 60);
      const node = caretAt(lines[1], "CLI", 3);
      click(node.parentElement!, 569, 365, false, false, 2);
      document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      expect(core!.getSelection()).toBe("CLI");
      expect(view.state.selection.main.empty).toBe(false);
    }
  );

  it.each([false, true])("keeps whole-word boundaries while double-click dragging in reverse=%s", reverse => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    Object.defineProperty(document, "elementFromPoint", { configurable: true, value: () => lines[1] });
    caretAt(lines[1], reverse ? "Skill" : "CLI");
    click(lines[1], 680, 365, false, false, 2);
    caretAt(lines[1], reverse ? "CLI" : "Skill");
    document.dispatchEvent(new MouseEvent("mousemove", {
      button: 0, buttons: 1, clientX: 720, clientY: 365, bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    const range = view.state.selection.main;
    expect(core!.getSelection()).toBe("CLI Skill");
    expect(range.anchor > range.head).toBe(reverse);
  });

  it("extends the original anchor through a double-clicked word with Shift", () => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    caretAt(lines[1], "CLI");
    view.dispatch({ selection: { anchor: 3 } });
    click(lines[1], 680, 365, true, false, 2);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.main.anchor).toBe(3);
    expect(view.state.selection.main.head).toBe(source.indexOf("CLI") + 3);
  });

  it("keeps existing multiple selections when a double-click falls inside one", () => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    core!.addExternalExtension(EditorState.allowMultipleSelections.of(true));
    core!.addExternalExtension(EditorView.clickAddsSelectionRange.of(event => event.metaKey));
    const from = source.indexOf("CLI");
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.range(from, from + 3)], 1) });
    caretAt(lines[1], "CLI");
    click(lines[1], 680, 365, false, true, 2);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.ranges.map(range => [range.from, range.to])).toEqual([[3, 3], [from, from + 3]]);
  });

  it("does not extend a triple-click selection beyond the final document line", () => {
    const source = "Previous paragraph\nADC 依据公开的 CLI Skill 契约\n\nNext paragraph\n\nLast paragraph";
    const { view, lines, click } = fixture(source, false, 60);
    caretAt(lines.at(-1)!, "Last");
    click(lines.at(-1)!, 570, 605, false, false, 3);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(core!.getSelection()).toBe("Last paragraph");
    expect(view.state.selection.main.to).toBe(source.length);
  });

  it("extends the existing selection with Shift instead of replacing its anchor", () => {
    const { view, lines, click } = fixture();
    view.dispatch({ selection: { anchor: 3 } });
    click(lines[1], 728, 335, true);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.main.anchor).toBe(3);
    expect(view.state.selection.main.head).toBe(view.state.doc.line(2).from);
  });

  it.each(["caretPositionFromPoint", "caretRangeFromPoint"])("continues a drag using %s and real DOM offsets", api => {
    const { view, lines, click } = fixture();
    const walker = document.createTreeWalker(lines[2], NodeFilter.SHOW_TEXT);
    let leaf = walker.nextNode()!;
    while (leaf && !leaf.textContent?.includes("路由")) leaf = walker.nextNode()!;
    expect(leaf?.nodeType).toBe(Node.TEXT_NODE);
    const domOffset = 3;
    const expected = view.posAtDOM(leaf, domOffset);
    const nativeRange = document.createRange();
    nativeRange.setStart(leaf, domOffset);
    nativeRange.collapse(true);
    Object.defineProperty(document, api, {
      configurable: true,
      value: () => api === "caretPositionFromPoint" ? { offsetNode: leaf, offset: domOffset } : nativeRange
    });
    // The move event targets document; the browser supplies its actual hit.
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: vi.fn(() => lines[2])
    });
    const hitTest = vi.spyOn(document, "elementFromPoint");
    hitTest.mockReturnValueOnce(lines[1]).mockReturnValueOnce(lines[1]);
    click(lines[1]);
    document.dispatchEvent(new MouseEvent("mousemove", {
      button: 0, buttons: 1, clientX: 570, clientY: 365, bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.main.anchor).toBe(view.state.doc.line(2).from);
    expect(view.state.selection.main.head).toBe(expected);
    delete (document as any).elementFromPoint;
  });

  it("adds the corrected blank-line caret to a multiple selection", () => {
    const { view, lines, click } = fixture();
    core!.addExternalExtension(EditorState.allowMultipleSelections.of(true));
    core!.addExternalExtension(EditorView.clickAddsSelectionRange.of(event => event.metaKey));
    view.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(8)], 1) });
    click(lines[1], 728, 335, false, true);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.selection.ranges.map(range => range.head)).toEqual([3, 8, view.state.doc.line(2).from]);
  });

  it("leaves source mode on CodeMirror's own selection path", () => {
    const { view, lines, click } = fixture();
    core!.setWysiwygEnabled(false);
    click(lines[1]);
    document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    expect(view.state.doc.lineAt(view.state.selection.main.head).number).toBe(3);
  });

  it("hides the extra rendered boundary caret for a nonempty selection", async () => {
    const { view } = fixture();
    const end = view.state.doc.line(3).to;
    view.dispatch({ selection: { anchor: end - 5, head: end } });
    await new Promise(resolve => requestAnimationFrame(resolve));
    expect(view.dom.dataset.zionBoundaryCursor).toBeUndefined();
  });
});
