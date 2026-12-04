import { EditorSelection } from "@codemirror/state";
import { undo } from "@codemirror/commands";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorCore } from "../src/editor/EditorCore";
import { selectionToolbarExtension } from "../src/editor/extensions/selection-toolbar";

const cores: EditorCore[] = [];
const ambientZion = (window as any).zion;
afterEach(() => {
  cores.splice(0).forEach(core => core.dispose());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  (window as any).zion = ambientZion;
});

function render(source: string) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const core = new EditorCore(host, source);
  cores.push(core);
  return core;
}

function copy(core: EditorCore, from: number, to: number) {
  core.view.focus();
  core.view.dispatch({ selection: { anchor: from, head: to } });
  const data = { clearData: vi.fn(), setData: vi.fn() };
  const event = new Event("copy", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: data });
  core.view.contentDOM.dispatchEvent(event);
  return data.setData.mock.calls.find(([type]) => type === "text/plain")?.[1];
}

describe("rendered selection in the real editor", () => {
  it.each([
    ["**DramaAD**", 2, 7, "Drama"],
    ["**DramaAD**", 2, 11, "DramaAD"],
    ["**DramaAD**", 0, 11, "DramaAD"],
    ["***nested*** and __bold__ ~~gone~~", 0, Infinity, "nested and bold gone"],
    ["[**label**](https://example.com/a_(b))", 0, Infinity, "label"],
    ["`**kwargs**` and ``a`b``", 0, Infinity, "**kwargs** and a`b"],
    ["\\*literal\\* and self._aclient", 0, Infinity, "*literal* and self._aclient"],
    ["**unfinished", 0, 12, "**unfinished"]
  ])("copies the visible text of %s", (source, from, to, expected) => {
    const core = render(source);
    expect(copy(core, from, Math.min(to, source.length))).toBe(expected);
    expect(core.getValue()).toBe(source);
  });

  it("keeps source-mode copying verbatim", () => {
    const core = render("**DramaAD**");
    core.setWysiwygEnabled(false);
    expect(copy(core, 2, 11)).toBe("DramaAD**");
  });

  it("preserves code content across role-scoped fences", () => {
    const source = "user prompt\n```js\n**literal**\nassistant **rendered**";
    const core = render(source);
    expect(copy(core, 0, source.length)).toBe("user prompt\n```js\n**literal**\nassistant rendered");
  });

  it("copies multiple source selections without including hidden delimiters", () => {
    const core = render("**one** and **two**");
    core.view.focus();
    core.view.dispatch({ selection: EditorSelection.create([
      EditorSelection.range(0, 7), EditorSelection.range(12, 19)
    ]) });
    const data = { clearData: vi.fn(), setData: vi.fn() };
    const event = new Event("copy", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    core.view.contentDOM.dispatchEvent(event);
    expect(data.setData).toHaveBeenCalledWith("text/plain", "one\ntwo");
  });

  it("keeps link labels in the editor DOM when a selection crosses them", () => {
    const source = "before [**label**](https://example.com/a_(b)) after";
    const core = render(source);
    core.view.dispatch({ selection: { anchor: 0, head: source.length } });
    const link = core.view.contentDOM.querySelector("a.cm-md-link");
    expect(link?.textContent).toBe("label");
    expect(link?.getAttribute("href")).toBe("https://example.com/a_(b)");
    expect(core.view.contentDOM.textContent).toBe("before label after");
  });

  it.each([false, true])("keeps a completed %s reverse drag at a rendered boundary", (reverse) => {
    const core = render("**DramaAD**");
    vi.spyOn(core.view, "posAtCoords").mockReturnValue(reverse ? 0 : 11);
    core.view.dispatch({ selection: { anchor: reverse ? 9 : 2, head: reverse ? 2 : 9 } });
    for (const type of ["mouseup", "click"]) {
      core.view.contentDOM.dispatchEvent(new MouseEvent(type, {
        button: 0, detail: 1, bubbles: true, cancelable: true
      }));
    }
    expect(core.view.state.selection.main.anchor).toBe(reverse ? 9 : 2);
    expect(core.view.state.selection.main.head).toBe(reverse ? 2 : 9);
  });

  it.each([false, true])("uses the native mouse gesture for a %s reverse partial selection", (reverse) => {
    const core = render("**DramaAD** tail");
    core.view.focus();
    core.view.dispatch({ selection: { anchor: core.getValue().length } });
    // jsdom has no text geometry. Supply only hit-test results; CodeMirror
    // itself starts, extends and finishes the actual mouse gesture.
    vi.spyOn(core.view as any, "posAndSideAtCoords").mockImplementation((coords: any) => ({
      pos: Math.round((coords.x - 100) / 10), assoc: 1
    }));
    const start = reverse ? 7 : 2, end = reverse ? 2 : 7;
    core.view.contentDOM.dispatchEvent(new MouseEvent("mousedown", {
      button: 0, buttons: 1, detail: 1, clientX: 100 + start * 10, clientY: 40,
      bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mousemove", {
      button: 0, buttons: 1, clientX: 100 + end * 10, clientY: 40,
      bubbles: true, cancelable: true
    }));
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true, cancelable: true }));
    expect(core.view.state.selection.main.anchor).toBe(start);
    expect(core.view.state.selection.main.head).toBe(end);
    expect(copy(core, core.view.state.selection.main.from, core.view.state.selection.main.to)).toBe("Drama");
  });

  it("gives the selection toolbar the same text as copy with unchanged source offsets", async () => {
    (window as any).zion = {};
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const core = render("**DramaAD**");
    core.addExternalExtension(selectionToolbarExtension({ showBuiltins: false }));
    const run = vi.fn();
    const item = (window as any).zion.editor.selectionToolbar.registerItem({
      id: "test.quote", label: "Quote", run
    });
    try {
      expect(copy(core, 2, 11)).toBe("DramaAD");
      await vi.waitFor(() => {
        const button = [...document.querySelectorAll<HTMLButtonElement>(".zion-selection-toolbar button")]
          .find(button => button.textContent === "Quote");
        expect(button).toBeTruthy();
        button!.click();
      });
      expect(run).toHaveBeenCalledWith(expect.objectContaining({
        selectionText: "DramaAD", from: 2, to: 11, view: core.view
      }));
    } finally {
      item.dispose();
    }
  });

  it("preserves cut, undo and raw source positions while putting visible text on the clipboard", () => {
    const core = render("before **DramaAD** after");
    core.view.focus();
    core.view.dispatch({ selection: { anchor: 7, head: 18 } });
    const data = { clearData: vi.fn(), setData: vi.fn() };
    const event = new Event("cut", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", { value: data });
    core.view.contentDOM.dispatchEvent(event);
    expect(data.setData).toHaveBeenCalledWith("text/plain", "DramaAD");
    expect(core.getValue()).toBe("before  after");
    expect(undo(core.view)).toBe(true);
    expect(core.getValue()).toBe("before **DramaAD** after");
  });

  it("does not parse code backslashes, currency or markup across conversation roles", () => {
    const source = "user **open\nassistant closed** `\\*literal\\* $x$` $1800 and **done**";
    const core = render(source);
    expect(copy(core, 0, source.length)).toBe("user **open\nassistant closed** `\\*literal\\* $x$` $1800 and **done**");
    const literal = render("`\\*literal\\* $x$` and $1800");
    expect(copy(literal, 0, literal.getValue().length)).toBe("\\*literal\\* $x$ and $1800");
    expect(literal.view.contentDOM.querySelector(".katex")).toBeNull();
  });
});
