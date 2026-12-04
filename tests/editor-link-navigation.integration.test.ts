import { EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { markdown } from "@codemirror/lang-markdown";
import { GFM } from "@lezer/markdown";
import { afterEach, expect, it, vi } from "vitest";
import { linkDetector } from "../src/editor/link-detector";
import { wysiwyg } from "../src/editor/wysiwyg";
import { renderMarkdownInto } from "../src/chat/markdown-dom.js";
import { configureEditorLink, linkContextPayload } from "../src/editor/link-navigation";
import { markdownLinkAt, parseLinkTarget } from "../src/editor/link-targets";
import { resolveContextFileResource } from "../extensions/dev.tools/context-file-resources.js";

const views: EditorView[] = [];
afterEach(() => {
  views.splice(0).forEach(view => view.destroy());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  delete window.zion;
});

function setup() {
  const executeCommand = vi.fn(async () => true);
  window.zion = { commands: { executeCommand }, notification: { show: vi.fn() } } as any;
  const host = document.createElement("section");
  host.dataset.sessionId = "original-session";
  const panel = document.createElement("div");
  panel.dataset.panelId = "editor-panel";
  host.append(panel); document.body.append(host);
  return { panel, executeCommand };
}

function clickLink(link: Element, modifier = true) {
  link.dispatchEvent(new MouseEvent("mousedown", { button: 0, metaKey: modifier, bubbles: true, cancelable: true }));
  return link.dispatchEvent(new MouseEvent("click", { button: 0, metaKey: modifier, detail: 1, bubbles: true, cancelable: true }));
}

it("opens only the precise raw target once, preserving URL fragments and balanced parentheses", async () => {
  const { panel, executeCommand } = setup();
  const open = vi.spyOn(window, "open");
  const view = new EditorView({ parent: panel, state: EditorState.create({
    doc: "see https://example.com/a_(b)#L42). next https://other.example/page",
    extensions: [linkDetector]
  }) });
  views.push(view);
  const links = [...panel.querySelectorAll("[data-link-href]")];
  expect(links).toHaveLength(2);
  const first = links[0];
  first.appendChild(document.createTextNode(" unrelated editor content"));
  expect(clickLink(first)).toBe(false);
  await vi.waitFor(() => expect(executeCommand).toHaveBeenCalledTimes(2));
  expect(executeCommand.mock.calls[0]).toEqual(["tools.context.openUrlPreview", {
    url: "https://example.com/a_(b)#L42", sessionId: "original-session", panelId: "editor-panel", runId: undefined
  }]);
  expect(open).not.toHaveBeenCalled();
});

it.each(["rendered", "source", "table", "stream"])("uses Cmd preview and ordinary editing for %s links", async mode => {
  const { panel, executeCommand } = setup();
  const linkText = "[**Read**](https://example.com/a_(b)#section \"Title\")";
  if (mode === "stream") renderMarkdownInto(panel, linkText);
  else {
    const doc = mode === "table" ? `| Link | Value |\n| --- | --- |\n| ${linkText} | ok |\nplain` : `${linkText}\nplain`;
    const view = new EditorView({ parent: panel, state: EditorState.create({
      doc, selection: { anchor: mode === "source" ? 2 : doc.length },
      extensions: [markdown({ extensions: [GFM] }), wysiwyg(), linkDetector]
    }) });
    views.push(view);
  }
  let link = panel.querySelector(mode === "source" ? ".cm-md-link[data-link-href]" : "a.cm-md-link")!;
  expect(link).not.toBeNull();
  clickLink(link, false);
  expect(executeCommand).not.toHaveBeenCalled();
  // Native inline decorations may replace their DOM when ordinary clicking
  // moves the caret. The next physical click targets the current element.
  link = panel.querySelector(mode === "source" ? ".cm-md-link[data-link-href]" : "a.cm-md-link")!;
  clickLink(link.querySelector("strong") || link);
  await vi.waitFor(() => expect(executeCommand.mock.calls[0]?.[0]).toBe("tools.context.openUrlPreview"));
  expect(executeCommand.mock.calls[0]?.[1].url).toBe("https://example.com/a_(b)#section");
  expect(executeCommand.mock.calls.filter(call => call[0] === "tools.context.openUrlPreview")).toHaveLength(1);
});

it("decodes file URIs, supports spaces and removes file line suffixes without changing web fragments", () => {
  expect(markdownLinkAt('[文档](<file:///Users/me/a%20(b).md#L12> "标题") next', 0)?.href)
    .toBe("file:///Users/me/a%20(b).md#L12");
  expect(parseLinkTarget("file:///Users/me/a%20(b).md#L12")).toEqual({ kind: "file", value: "/Users/me/a (b).md" });
  expect(parseLinkTarget("C:\\project\\note.txt:12:3")).toEqual({ kind: "file", value: "C:\\project\\note.txt" });
  expect(parseLinkTarget("javascript:alert(1)")).toBeNull();
  expect(parseLinkTarget("https://example.com/path#L12")?.value).toBe("https://example.com/path#L12");
});

it.each(["raw", "rendered"])("retains the original message Run for %s file links", async mode => {
  const { panel, executeCommand } = setup();
  const doc = "assistant <!-- zion-assistant:id=run-original --> \n[File](file:///project/generated.html)\nplain";
  const view = new EditorView({ parent: panel, state: EditorState.create({
    doc, selection: { anchor: doc.length },
    extensions: [markdown(), ...(mode === "rendered" ? [wysiwyg()] : []), linkDetector]
  }) });
  views.push(view);
  const link = panel.querySelector(mode === "rendered" ? "a.cm-md-link" : "[data-link-href]")!;
  expect(link).not.toBeNull();
  clickLink(link);
  await vi.waitFor(() => expect(executeCommand).toHaveBeenCalledWith("tools.context.openFilePreview", {
    path: "/project/generated.html", sessionId: "original-session", panelId: "editor-panel", runId: "run-original"
  }));
});

it("awaits preview errors without opening a browser or adding a resource", async () => {
  const { panel, executeCommand } = setup();
  const open = vi.spyOn(window, "open");
  executeCommand.mockRejectedValueOnce(new Error("preview unavailable"));
  const anchor = document.createElement("a"); panel.append(anchor);
  configureEditorLink(anchor, "https://example.com");
  clickLink(anchor);
  await vi.waitFor(() => expect(window.zion.notification.show).toHaveBeenCalledWith("preview unavailable", { type: "error" }));
  expect(executeCommand).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
});

it("uses a Markdown destination even when its label looks like a different URL", async () => {
  const { panel, executeCommand } = setup();
  const view = new EditorView({ parent: panel, state: EditorState.create({
    doc: "[https://label.example](https://destination.example)",
    selection: { anchor: 5 }, extensions: [markdown(), wysiwyg(), linkDetector]
  }) });
  views.push(view);
  clickLink(panel.querySelector(".cm-md-link .cm-detected-link") || panel.querySelector(".cm-md-link")!);
  await vi.waitFor(() => expect(executeCommand.mock.calls[0]?.[1].url).toBe("https://destination.example"));
});

it("excludes surrounding emphasis from bare URLs without stripping underscores inside the URL", async () => {
  const { panel, executeCommand } = setup();
  const view = new EditorView({ parent: panel, state: EditorState.create({
    doc: "**https://example.com/a_(b)_** next", extensions: [markdown(), linkDetector]
  }) });
  views.push(view);
  clickLink(panel.querySelector("[data-link-href]")!);
  await vi.waitFor(() => expect(executeCommand.mock.calls[0]?.[1].url).toBe("https://example.com/a_(b)_"));
});

it("keeps public reader links independent from private device commands", () => {
  const { panel, executeCommand } = setup();
  const doc = "[File](file:///project/private.txt)\n[Web](https://example.com/a_(b))";
  const view = new EditorView({ parent: panel, state: EditorState.create({
    doc, extensions: [markdown(), wysiwyg({ publicReadOnly: true })]
  }) });
  views.push(view);
  const links = [...panel.querySelectorAll("a.cm-md-link")];
  expect(links).toHaveLength(2);
  links.forEach(link => clickLink(link));
  expect(links[0].getAttribute("href")).toBeNull();
  expect(links[1].getAttribute("href")).toBe("https://example.com/a_(b)");
  expect(executeCommand).not.toHaveBeenCalled();
});

it("resolves an unlocated absolute link only against a unique same-session file origin", () => {
  const reference = { provider: "adc", resourceBindingId: "original", rootPath: "/project",
    relativePath: "note.txt", providerNodeId: "device", rootId: "root" };
  const peer = { path: "/project/note.txt", fileReference: reference };
  const item = { path: "/project/note.txt" };
  expect(resolveContextFileResource(item, [peer]).fileReference).toEqual(reference);
  expect(resolveContextFileResource({ ...item, sourceId: "local" }, [peer]).fileReference).toBeUndefined();
  expect(resolveContextFileResource(item, [peer, { ...peer, fileReference: { ...reference, resourceBindingId: "other" } }])
    .fileReference).toBeUndefined();
  expect(linkContextPayload(document.body).sessionId).toBeUndefined();
});
