import {
  EditorView,
  ViewPlugin,
  Decoration,
  DecorationSet,
  ViewUpdate,
  MatchDecorator
} from "@codemirror/view";
import { handleEditorLinkMouseDown } from "./link-navigation";
import { parseLinkTarget, trimBareLink } from "./link-targets";
import { parseInlinePresentation } from "./markdown-inline";

// Regex to find web URLs and common local file paths.
// Keep this conservative to avoid turning ordinary markdown fragments into links.
const absoluteLocalPathRoot = String.raw`\/(?:Users|Volumes|Applications|Library|System|private|tmp|var|opt|home|root|workspace|project|mnt|data|srv|etc)\/`;
const localPathRoot = `(?:${absoluteLocalPathRoot}|~\\/|[A-Za-z]:[\\\\/])`;
const unquotedLocalPath = `${localPathRoot}[^\\s<>"'\`，。；！？]+`;
const quotedLocalPath = `(?:"(?:file:\\/\\/\\/[^"\\r\\n]+|${localPathRoot}[^"\\r\\n]+)"|'(?:file:\\/\\/\\/[^'\\r\\n]+|${localPathRoot}[^'\\r\\n]+)'|\`(?:file:\\/\\/\\/[^\`\\r\\n]+|${localPathRoot}[^\`\\r\\n]+)\`)`;
const linkRegex = new RegExp(`(?:${quotedLocalPath}|https?:\\/\\/[^\\s<>"'\`，。；！？]+|file:\\/\\/\\/[^\\s<>"'\`，。；！？]+|${unquotedLocalPath})`, "g");

const linkMatcher = new MatchDecorator({
  regexp: linkRegex,
  decoration: (match, view, pos) => {
    let href = trimBareLink(match[0]);
    const line = view.state.doc.lineAt(pos);
    const labelLink = parseInlinePresentation(line.text).formats.find(format =>
      format.kind === "link" && pos >= line.from + format.contentFrom && pos < line.from + format.contentTo);
    if (labelLink?.url) href = labelLink.url;
    const prefix = view.state.doc.sliceString(Math.max(0, pos - 2), pos);
    for (const marker of ["**", "~~", "*", "_"]) {
      if (prefix.endsWith(marker) && href.endsWith(marker)) {
        href = trimBareLink(href.slice(0, -marker.length));
        break;
      }
    }
    return parseLinkTarget(href) ? Decoration.mark({
      class: "cm-detected-link",
      attributes: { "data-link-href": href }
    }) : null;
  },
});

export const linkDetector = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = linkMatcher.createDeco(view);
    }

    update(update: ViewUpdate) {
      this.decorations = linkMatcher.updateDeco(update, this.decorations);
    }
  },
  {
    decorations: (v) => v.decorations,
    eventHandlers: {
      mousedown: handleEditorLinkMouseDown,
      click: e => {
        if (e.target instanceof Element && e.target.closest("[data-link-href]")) e.preventDefault();
      }
    }
  }
);

// Add some basic styles for the link
export const linkStyles = EditorView.baseTheme({
  ".cm-detected-link": {
    textDecoration: "none",
    cursor: "pointer"
  }
});
