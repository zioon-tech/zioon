import { EditorState, Prec, StateEffect } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, rectangularSelection } from "@codemirror/view";
import { defaultKeymap } from "@codemirror/commands";
import { foldGutter, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { tags as cmTags } from "@lezer/highlight";

const extensionOf = name => String(name || "").split(".").pop().toLowerCase();
const filesCodeHighlightStyle = HighlightStyle.define([
  { tag: [cmTags.keyword, cmTags.operatorKeyword], color: "#569cd6" },
  { tag: [cmTags.string, cmTags.special(cmTags.string)], color: "#ce9178" },
  { tag: [cmTags.number, cmTags.bool, cmTags.null], color: "#b5cea8" },
  { tag: [cmTags.comment, cmTags.lineComment, cmTags.blockComment], color: "#6a9955", fontStyle: "italic" },
  { tag: [cmTags.function(cmTags.variableName), cmTags.definition(cmTags.function(cmTags.variableName))], color: "#dcdcaa" },
  { tag: [cmTags.propertyName, cmTags.attributeName], color: "#9cdcfe" },
  { tag: [cmTags.typeName, cmTags.className], color: "#4ec9b0" },
  { tag: [cmTags.tagName, cmTags.angleBracket], color: "#569cd6" },
  { tag: [cmTags.heading, cmTags.heading1, cmTags.heading2, cmTags.heading3, cmTags.heading4, cmTags.heading5, cmTags.heading6], color: "#4ec9b0", fontWeight: "600" },
  { tag: [cmTags.emphasis], fontStyle: "italic", color: "#d7ba7d" },
  { tag: [cmTags.strong], fontWeight: "700", color: "#d7ba7d" },
  { tag: [cmTags.link, cmTags.url], color: "#3794ff", textDecoration: "underline" },
  { tag: [cmTags.monospace], color: "#ce9178" },
  { tag: [cmTags.quote], color: "#608b4e", fontStyle: "italic" },
  { tag: [cmTags.list], color: "#c586c0" },
  { tag: [cmTags.contentSeparator, cmTags.processingInstruction, cmTags.escape], color: "#808080" },
  { tag: [cmTags.punctuation, cmTags.separator], color: "#d4d4d4" }
]);

const filesCodeViewerTheme = EditorView.theme({
  "&": {
    height: "100%",
    backgroundColor: "var(--files-preview-bg, var(--bg))",
    color: "var(--fg)",
    position: "relative"
  },
  ".cm-scroller": {
    overflow: "auto",
    fontFamily: "var(--font-mono)"
  },
  ".cm-content, .cm-gutters": {
    fontFamily: "var(--font-mono)",
    fontSize: "12px",
    lineHeight: "1.55"
  },
  ".cm-content": {
    padding: "6px 0 18px",
    minWidth: "max-content"
  },
  ".cm-line": {
    padding: "0 12px",
    whiteSpace: "pre"
  },
  ".cm-gutters": {
    backgroundColor: "var(--editor-gutter-bg)",
    borderRight: "1px solid var(--editor-gutter-border)",
    color: "var(--editor-gutter-fg)"
  },
  ".cm-activeLine, .cm-activeLineGutter": {
    backgroundColor: "var(--editor-gutter-active-bg)"
  },
  ".cm-cursor": {
    borderLeftColor: "var(--caret-color)"
  },
  ".cm-panels": {
    backgroundColor: "var(--panel)",
    borderColor: "var(--border)",
    color: "var(--fg)"
  },
  ".cm-panels.cm-panels-top": {
    position: "absolute",
    top: "8px",
    right: "14px",
    left: "auto",
    zIndex: "20",
    maxWidth: "calc(100% - 28px)",
    border: "1px solid var(--border)",
    borderRadius: "3px",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.35)",
    overflow: "hidden"
  },
  ".cm-search": {
    display: "flex",
    alignItems: "center",
    gap: "3px",
    minWidth: "408px",
    padding: "4px",
    fontFamily: "var(--font-ui)",
    fontSize: "12px",
    lineHeight: "1",
    backgroundColor: "var(--panel)",
    userSelect: "none"
  },
  ".cm-search input.cm-textfield": {
    width: "220px",
    height: "26px",
    padding: "2px 8px",
    border: "1px solid var(--border)",
    borderRadius: "2px",
    backgroundColor: "var(--bg)",
    color: "var(--fg)",
    outline: "none"
  },
  ".cm-search input.cm-textfield:focus": {
    borderColor: "var(--accent)"
  },
  ".cm-search label": {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    flex: "0 0 24px",
    width: "24px",
    height: "24px",
    minWidth: "24px",
    padding: "0",
    border: "1px solid transparent",
    borderRadius: "2px",
    color: "var(--fg)",
    overflow: "hidden",
    fontSize: "0",
    lineHeight: "0",
    textIndent: "-999px",
    cursor: "pointer"
  },
  ".cm-search label:hover": {
    backgroundColor: "color-mix(in srgb, var(--fg) 8%, transparent)"
  },
  ".cm-search label:has(input:checked)": {
    backgroundColor: "color-mix(in srgb, var(--accent) 16%, transparent)",
    borderColor: "var(--accent)",
    color: "var(--fg)"
  },
  ".cm-search input[type=checkbox]": {
    position: "absolute",
    opacity: "0",
    pointerEvents: "none"
  },
  ".cm-search label:nth-of-type(1)::after": {
    content: '"Aa"',
    position: "absolute",
    inset: "0",
    display: "grid",
    placeItems: "center",
    fontSize: "11px",
    fontWeight: "600",
    lineHeight: "24px",
    textIndent: "0"
  },
  ".cm-search label:nth-of-type(2)::after": {
    content: '".*"',
    position: "absolute",
    inset: "0",
    display: "grid",
    placeItems: "center",
    fontSize: "12px",
    fontWeight: "600",
    lineHeight: "24px",
    textIndent: "0"
  },
  ".cm-search label:nth-of-type(3)::after": {
    content: '"ab"',
    position: "absolute",
    inset: "0",
    display: "grid",
    placeItems: "center",
    fontSize: "11px",
    lineHeight: "24px",
    textDecoration: "underline",
    textIndent: "0"
  },
  ".cm-search button": {
    position: "relative",
    flex: "0 0 24px",
    width: "24px",
    minWidth: "24px",
    height: "24px",
    padding: "0",
    border: "1px solid transparent",
    borderRadius: "2px",
    backgroundColor: "transparent",
    color: "var(--fg)",
    overflow: "hidden",
    fontSize: "0",
    lineHeight: "0",
    textIndent: "-999px"
  },
  ".cm-search button:hover": {
    backgroundColor: "color-mix(in srgb, var(--fg) 8%, transparent)"
  },
  ".cm-search button::before": {
    position: "absolute",
    inset: "0",
    display: "grid",
    placeItems: "center",
    fontSize: "14px",
    lineHeight: "24px",
    textIndent: "0"
  },
  ".cm-search button[name=next]::before": {
    content: '"↓"'
  },
  ".cm-search button[name=prev]::before": {
    content: '"↑"'
  },
  ".cm-search button[name=select]::before": {
    content: '"all"',
    fontSize: "10px",
    fontWeight: "600"
  },
  ".cm-search button[name=close]": {
    marginLeft: "2px",
    padding: "0"
  },
  ".cm-search button[name=close]::before": {
    content: '"×"',
    fontSize: "16px",
    lineHeight: "20px"
  },
  ".cm-searchMatch": {
    backgroundColor: "var(--search-match-bg)"
  },
  ".cm-searchMatch-selected": {
    backgroundColor: "var(--search-current-bg)"
  },
  "&.cm-focused": {
    outline: "none"
  }
});

const filesReadOnlyGuard = EditorState.transactionFilter.of((tr) => tr.docChanged ? [] : tr);
const filesSelectionTheme = Prec.highest(EditorView.theme({
  ".cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--selection-bg) !important"
  },
  "&.cm-focused .cm-selectionLayer .cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
    backgroundColor: "var(--selection-bg) !important"
  },
  ".cm-content ::selection": {
    backgroundColor: "var(--selection-bg) !important",
    color: "inherit"
  }
}));
const filesFindWidgetTheme = Prec.highest(EditorView.theme({
  ".cm-panels.cm-panels-top": {
    background: "var(--panel) !important",
    border: "1px solid var(--border) !important",
    boxShadow: "0 4px 16px rgba(0, 0, 0, 0.35) !important"
  },
  ".cm-search": {
    background: "var(--panel) !important",
    color: "var(--fg) !important"
  },
  ".cm-search input.cm-textfield": {
    appearance: "none",
    WebkitAppearance: "none",
    background: "var(--bg) !important",
    border: "1px solid var(--border) !important",
    color: "var(--fg) !important",
    boxShadow: "none !important"
  },
  ".cm-search input.cm-textfield:focus": {
    borderColor: "var(--accent) !important"
  },
  ".cm-search label, .cm-search button, .cm-search .cm-button": {
    appearance: "none",
    WebkitAppearance: "none",
    background: "transparent !important",
    backgroundImage: "none !important",
    border: "1px solid transparent !important",
    boxShadow: "none !important",
    color: "var(--fg) !important"
  },
  ".cm-search label:hover, .cm-search button:hover, .cm-search .cm-button:hover": {
    background: "color-mix(in srgb, var(--fg) 8%, transparent) !important",
    color: "var(--fg) !important"
  },
  ".cm-search label:has(input:checked)": {
    background: "color-mix(in srgb, var(--accent) 18%, transparent) !important",
    borderColor: "var(--accent) !important",
    color: "var(--fg) !important"
  },
  ".cm-search button:disabled, .cm-search .cm-button:disabled": {
    background: "transparent !important",
    color: "var(--files-muted-fg) !important",
    opacity: "1 !important"
  },
  ".cm-search button:disabled:hover, .cm-search .cm-button:disabled:hover": {
    background: "transparent !important",
    color: "var(--files-muted-fg) !important"
  },
  ".cm-search label::after, .cm-search button::before": {
    color: "inherit !important"
  }
}));

export function createFilesCodeViewer(parent, content, meta) {
  return createFilesCodeView(parent, content, meta, { readOnly: true });
}

export function createFilesCodeEditor(parent, content, meta, onChange) {
  return createFilesCodeView(parent, content, meta, { readOnly: false, onChange });
}

export function isMarkdownTab(tab) {
  const name = String(tab?.path || tab?.displayPath || tab?.title || "").toLowerCase();
  return tab?.language === "markdown" || /\.md(?:own)?$|\.markdown$/.test(name);
}

export function shouldShowMarkdownPreview(tab) {
  return isMarkdownTab(tab) && tab?.markdownPreview !== false;
}

export function createFilesMarkdownPreview(parent, content) {

  const wrap = document.createElement("div");
  wrap.className = "zion-files-markdown-preview";
  wrap.innerHTML = renderMarkdownHtml(content);
  parent.appendChild(wrap);
  return wrap;
}

function renderMarkdownHtml(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let paragraph = [];
  let list = [];
  let listType = "";
  let inCode = false;
  let code = [];

  const flushParagraph = () => {
    if (!paragraph.length) return;
    html.push(`<p>${renderInlineMarkdown(paragraph.join(" "))}</p>`);
    paragraph = [];
  };
  const flushList = () => {
    if (!list.length) return;
    const tag = listType === "ol" ? "ol" : "ul";
    html.push(`<${tag}>${list.map((item) => `<li>${renderListItemContent(item)}</li>`).join("")}</${tag}>`);
    list = [];
    listType = "";
  };
  const flushBlocks = () => {
    flushParagraph();
    flushList();
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fence = line.match(/^```/);
    if (fence && !inCode) {
      flushBlocks();
      inCode = true;
      code = [];
      continue;
    }
    if (fence && inCode) {
      html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
      inCode = false;
      code = [];
      continue;
    }
    if (inCode) {
      code.push(line);
      continue;
    }
    if (!line.trim()) {
      flushBlocks();
      continue;
    }
    if (/^\s*---+\s*$/.test(line)) {
      flushBlocks();
      html.push("<hr>");
      continue;
    }
    const quote = line.match(/^\s*>\s?(.*)$/);
    if (quote) {
      flushBlocks();
      const quoted = [quote[1]];
      while (i + 1 < lines.length) {
        const nextQuote = lines[i + 1].match(/^\s*>\s?(.*)$/);
        if (!nextQuote) break;
        quoted.push(nextQuote[1]);
        i += 1;
      }
      html.push(renderMarkdownBlockquote(quoted));
      continue;
    }
    const standardImage = line.match(/^\s*!\[([^\]]*)\]\(([^)]+)\)\s*$/);
    if (standardImage) {
      flushBlocks();
      html.push(renderMarkdownImage(standardImage[1], standardImage[2]));
      continue;
    }
    const quickImage = line.match(/^\s*!\s*(?:`([^`]+)`|(https?:\/\/\S+))\s*$/i);
    if (quickImage) {
      flushBlocks();
      const src = quickImage[1] || quickImage[2] || "";
      html.push(renderMarkdownImage("", src));
      continue;
    }
    if (looksLikeTableHeader(line, lines[i + 1])) {
      flushBlocks();
      const headers = splitMarkdownTableRow(line);
      const align = splitMarkdownTableRow(lines[i + 1]).map(parseTableAlign);
      const rows = [];
      i += 2;
      while (i < lines.length && splitMarkdownTableRow(lines[i]).length) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      i -= 1;
      html.push(renderMarkdownTable(headers, align, rows));
      continue;
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      flushBlocks();
      const level = heading[1].length;
      html.push(`<h${level}>${renderInlineMarkdown(heading[2])}</h${level}>`);
      continue;
    }
    const unorderedItem = line.match(/^\s*[-*]\s+(.+)$/);
    if (unorderedItem) {
      flushParagraph();
      if (listType && listType !== "ul") flushList();
      listType = "ul";
      list.push(renderTaskListItem(unorderedItem[1]));
      continue;
    }
    const orderedItem = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (orderedItem) {
      flushParagraph();
      if (listType && listType !== "ol") flushList();
      listType = "ol";
      list.push(orderedItem[1]);
      continue;
    }
    flushList();
    paragraph.push(line.trim());
  }
  if (inCode) html.push(`<pre><code>${escapeHtml(code.join("\n"))}</code></pre>`);
  flushBlocks();
  return html.join("");
}

function renderListItemContent(item) {
  if (item && typeof item === "object" && item.html) return item.html;
  return renderInlineMarkdown(item);
}

function renderMarkdownBlockquote(lines) {
  const content = (Array.isArray(lines) ? lines : [])
    .map((line) => String(line || "").trim())
    .filter(Boolean)
    .map((line) => `<p>${renderInlineMarkdown(line)}</p>`)
    .join("");
  return `<blockquote>${content}</blockquote>`;
}

function renderMarkdownImage(alt, src) {
  const safeSrc = sanitizeMarkdownSrc(src);
  if (!safeSrc) return `<p>${renderInlineMarkdown(String(src || ""))}</p>`;
  return `<figure><img src="${safeSrc}" alt="${escapeHtml(alt || "")}" loading="lazy"></figure>`;
}

function renderTaskListItem(text) {
  const task = String(text || "").match(/^\[([ xX])\]\s+(.+)$/);
  if (!task) return text;
  const checked = task[1].toLowerCase() === "x" ? " checked" : "";
  return { html: `<span class="zion-files-markdown-task"><input type="checkbox" disabled${checked}> ${renderInlineMarkdown(task[2])}</span>` };
}

function looksLikeTableHeader(line, nextLine) {
  const headers = splitMarkdownTableRow(line);
  if (headers.length < 2) return false;
  return isTableSeparatorRow(nextLine, headers.length);
}

function splitMarkdownTableRow(line) {
  const raw = String(line || "").trim();
  if (!raw.includes("|")) return [];
  return raw
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparatorRow(line, expectedCells) {
  const cells = splitMarkdownTableRow(line);
  if (cells.length < 2 || cells.length !== expectedCells) return false;
  return cells.every((cell) => /^:?-+:?$/.test(cell));
}

function parseTableAlign(cell) {
  const value = String(cell || "").trim();
  if (value.startsWith(":") && value.endsWith(":")) return "center";
  if (value.endsWith(":")) return "right";
  if (value.startsWith(":")) return "left";
  return "";
}

function renderMarkdownTable(headers, align, rows) {
  const alignAttr = (index) => align[index] ? ` style="text-align:${align[index]}"` : "";
  const head = headers.map((cell, index) => `<th${alignAttr(index)}>${renderInlineMarkdown(cell)}</th>`).join("");
  const body = rows.map((row) => {
    const cells = headers.map((_, index) => `<td${alignAttr(index)}>${renderInlineMarkdown(row[index] || "")}</td>`).join("");
    return `<tr>${cells}</tr>`;
  }).join("");
  return `<div class="zion-files-markdown-table-wrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function renderInlineMarkdown(text) {
  return escapeHtml(text)
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_match, alt, src) => renderMarkdownImage(alt, src))
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, href) => `<a href="${sanitizeMarkdownHref(href)}">${label}</a>`)
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/~~([^~]+)~~/g, "<del>$1</del>")
    .replace(/\*([^*]+)\*/g, "<em>$1</em>");
}

function sanitizeMarkdownHref(href) {
  const value = String(href || "").trim();
  if (/^(https?:|mailto:|#|\/|\.\/|\.\.\/)/i.test(value)) return value;
  return "#";
}

function sanitizeMarkdownSrc(src) {
  const value = String(src || "").trim();
  if (/^(https?:|data:image\/|blob:|app:\/\/|\/|\.\/|\.\.\/)/i.test(value)) return value;
  return "";
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function createFilesCodeView(parent, content, meta, opts = {}) {
  const readOnly = opts.readOnly !== false;

  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: content,
      extensions: [
        filesCodeViewerTheme,
        syntaxHighlighting(filesCodeHighlightStyle),
        filesSelectionTheme,
        lineNumbers(),
        foldGutter(),
        highlightActiveLine(),
        highlightActiveLineGutter(),
        drawSelection(),
        rectangularSelection(),
        EditorState.allowMultipleSelections.of(true),
        search({ top: true }),
        highlightSelectionMatches(),
        filesFindWidgetTheme,
        readOnly ? EditorState.readOnly.of(true) : null,
        readOnly ? filesReadOnlyGuard : null,
        !readOnly && typeof opts.onChange === "function" ? EditorView.updateListener.of((update) => {
          if (update.docChanged) opts.onChange(update.state.doc.toString(), update);
        }) : null,
        EditorView.contentAttributes.of({
          "aria-readonly": readOnly ? "true" : "false",
          spellcheck: "false",
          autocapitalize: "off",
          autocomplete: "off"
        }),
        Prec.highest(keymap.of([...searchKeymap, ...defaultKeymap])),
        initialLanguageExtension(meta)
      ].filter(Boolean)
    })
  });
  loadLanguageExtension(meta).then((extension) => {
    if (!extension) return;
    try { view.dispatch({ effects: StateEffect.appendConfig.of(extension) }); } catch {}
  }).catch(() => {});
  return view;
}

function initialLanguageExtension(meta) {
  const language = String(meta?.language || "").toLowerCase();
  if (language === "json") return json();
  if (language === "markdown") return markdown();
  return null;
}

async function loadLanguageExtension(meta) {
  const language = String(meta?.language || "").toLowerCase();
  if (!language || language === "text" || language === "json" || language === "markdown") return null;
  const filename = String(meta?.title || meta?.path || meta?.displayPath || "");
  const support = languages.find((item) => {
    try {
      if (Array.isArray(item.alias) && item.alias.some((alias) => String(alias).toLowerCase() === language)) return true;
      if (Array.isArray(item.extensions) && item.extensions.includes(extensionOf(filename))) return true;
      return String(item.name || "").toLowerCase() === language;
    } catch {
      return false;
    }
  });
  return support ? await support.load() : null;
}
