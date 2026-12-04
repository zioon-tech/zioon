import { parser, GFM } from "@lezer/markdown";
import type { SyntaxNode } from "@lezer/common";

export type InlineRange = { from: number; to: number };
export type InlineFormat = InlineRange & {
  kind: "strong" | "em" | "strike" | "code" | "link" | "image";
  contentFrom: number;
  contentTo: number;
  url?: string;
};
export type InlinePresentation = {
  formats: InlineFormat[];
  hidden: InlineRange[];
};

const inlineParser = parser.configure(GFM);
const formatKinds: Record<string, InlineFormat["kind"] | undefined> = {
  StrongEmphasis: "strong", Emphasis: "em", Strikethrough: "strike",
  InlineCode: "code", Link: "link", Image: "image", Autolink: "link"
};

// Parse the complete logical line, never a selected substring or viewport
// fragment. Source offsets stay authoritative even when only half a marker
// or part of a nested expression is selected.
export function parseInlinePresentation(source: string): InlinePresentation {
  const formats: InlineFormat[] = [];
  const hidden: InlineRange[] = [];
  function visit(node: SyntaxNode) {
    if (node.name === "Escape") {
      hidden.push({ from: node.from, to: node.from + 1 });
      return;
    }
    const kind = formatKinds[node.name];
    if (kind) {
      const children: SyntaxNode[] = [];
      for (let child = node.firstChild; child; child = child.nextSibling) children.push(child);
      const markers = children.filter(child => /^(EmphasisMark|StrikethroughMark|CodeMark|LinkMark)$/.test(child.name));
      const first = markers[0], last = markers[markers.length - 1];
      if (first && last && first !== last) {
        const contentFrom = first.to;
        // Links hide the entire destination, including its title and balanced
        // parentheses, but keep their label as native CodeMirror text.
        const contentTo = kind === "link" || kind === "image"
          ? markers[1].from : last.from;
        const url = children.find(child => child.name === "URL"
          && (node.name === "Autolink" || child.from >= contentTo));
        formats.push({
          kind, from: node.from, to: node.to, contentFrom, contentTo,
          ...(url ? { url: source.slice(url.from, url.to).replace(/^<|>$/g, "") } : {})
        });
        hidden.push({ from: node.from, to: contentFrom }, { from: contentTo, to: node.to });
      }
      if (kind === "code" || kind === "image") return;
    }
    // A code block parsed on this line is literal content.
    if (node.name === "FencedCode" || node.name === "CodeBlock") return;
    for (let child = node.firstChild; child; child = child.nextSibling) visit(child);
  }
  visit(inlineParser.parse(source).topNode);
  hidden.sort((a, b) => a.from - b.from || a.to - b.to);
  return { formats, hidden };
}

export function slicePresentedText(source: string, from: number, to: number, hidden: readonly InlineRange[]): string {
  let cursor = from, text = "";
  for (const range of hidden) {
    if (range.to <= cursor || range.from >= to) continue;
    text += source.slice(cursor, Math.max(cursor, range.from));
    cursor = Math.min(to, Math.max(cursor, range.to));
  }
  return text + source.slice(cursor, to);
}
