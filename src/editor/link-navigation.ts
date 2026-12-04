import { parseLinkTarget } from "./link-targets";
import { safeMarkdownHref } from "./public-content-security";
import { EditorView } from "@codemirror/view";
import { findAssistantBlockIdAtOffset } from "../chat/restore";

export function linkContextPayload(target: Element) {
  let runId = target.closest("[data-run-id]")?.getAttribute("data-run-id") || undefined;
  if (!runId) {
    const view = EditorView.findFromDOM(target as HTMLElement);
    if (view) {
      try {
        // This is the stored message marker, independent of the active Run.
        runId = findAssistantBlockIdAtOffset(view.state.doc.toString(), view.posAtDOM(target)) || undefined;
      } catch {}
    }
  }
  return {
    sessionId: target.closest("[data-session-id]")?.getAttribute("data-session-id") || undefined,
    panelId: target.closest("[data-panel-id]")?.getAttribute("data-panel-id") || undefined,
    runId
  };
}

async function openEditorLink(element: HTMLElement) {
  const target = parseLinkTarget(element.dataset.linkHref || "");
  if (!target) return;
  const context = linkContextPayload(element);
  try {
    const commands = window.zion?.commands;
    if (!commands?.executeCommand) throw new Error("预览暂不可用，请重新打开工作台。");
    if (target.kind === "file") {
      await commands.executeCommand("tools.context.openFilePreview", { path: target.value, ...context });
    } else {
      const opened = await commands.executeCommand("tools.context.openUrlPreview", { url: target.value, ...context });
      if (opened !== true) throw new Error("网页预览暂不可用，请重试。");
      await commands.executeCommand("tools.context.addResource", {
        kind: "url", url: target.value, label: target.value, source: "link-click", ...context
      });
    }
  } catch (error) {
    window.zion?.notification?.show?.(error instanceof Error ? error.message : "链接打开失败。", { type: "error" });
  }
}

export function handleEditorLinkMouseDown(event: MouseEvent): boolean {
  const target = event.target instanceof Element ? event.target : null;
  const link = target?.closest<HTMLElement>(".cm-md-link[data-link-href]")
    || target?.closest<HTMLElement>("[data-link-href]");
  if (!link || event.button !== 0 || !(event.metaKey || event.ctrlKey)) return false;
  event.preventDefault();
  event.stopPropagation();
  void openEditorLink(link);
  return true;
}

export function editorLinkAttributes(href: string, publicReadOnly = false): Record<string, string> {
  if (publicReadOnly) {
    const safe = safeMarkdownHref(href);
    return { ...(safe ? { href: safe } : {}), target: "_blank", rel: "noopener noreferrer" };
  }
  const target = parseLinkTarget(href);
  return target ? { "data-link-href": href, ...(target.kind === "url" ? { href: target.value } : {}) } : {};
}

export function configureEditorLink(anchor: HTMLAnchorElement, href: string, publicReadOnly = false) {
  for (const [name, value] of Object.entries(editorLinkAttributes(href, publicReadOnly))) anchor.setAttribute(name, value);
  if (publicReadOnly) return;
  anchor.addEventListener("mousedown", handleEditorLinkMouseDown);
  anchor.addEventListener("click", event => {
    event.preventDefault();
    // Keyboard activation has no preceding mousedown.
    if (event.detail === 0 && (event.metaKey || event.ctrlKey)) void openEditorLink(anchor);
  });
}
