/** Parse Markdown destinations without including a title or the closing delimiter. */
export function markdownLinkAt(source: string, start: number) {
  if (source[start] !== "[") return null;
  let labelEnd = start + 1, brackets = 1;
  for (; labelEnd < source.length; labelEnd++) {
    if (source[labelEnd] === "\\") { labelEnd++; continue; }
    if (source[labelEnd] === "[") brackets++;
    if (source[labelEnd] === "]" && --brackets === 0) break;
  }
  if (brackets || source[labelEnd + 1] !== "(") return null;
  let at = labelEnd + 2;
  while (/[ \t]/.test(source[at] || "")) at++;
  const angle = source[at] === "<";
  if (angle) at++;
  const from = at;
  let depth = 0;
  for (; at < source.length; at++) {
    const ch = source[at];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "\\") { at++; continue; }
    if (angle) { if (ch === ">") break; }
    else {
      if (ch === "(") depth++;
      if (ch === ")") { if (!depth) break; depth--; }
      if (/\s/.test(ch) && !depth) break;
    }
  }
  const href = source.slice(from, at).replace(/\\([\\()[\]<>])/g, "$1");
  if (!href || at >= source.length || (angle && source[at] !== ">")) return null;
  if (angle) at++;
  const tail = source.slice(at).match(/^[ \t]*(?:(?:"[^"\r\n]*"|'[^'\r\n]*'|\([^)\r\n]*\))[ \t]*)?\)/);
  if (!tail) return null;
  return { label: source.slice(start + 1, labelEnd), href, end: at + tail[0].length };
}

export function trimBareLink(value: string): string {
  let text = value.trim();
  if (/^["'`]/.test(text) && text.endsWith(text[0])) return text.slice(1, -1);
  text = text.replace(/[.,;:!?，。；：！？]+$/g, "");
  for (const [open, close] of [["(", ")"], ["[", "]"], ["{", "}"]]) {
    while (text.endsWith(close) && text.split(close).length > text.split(open).length)
      text = text.slice(0, -1);
  }
  return text;
}

export function parseLinkTarget(value: string): { kind: "url" | "file"; value: string } | null {
  const text = String(value || "").trim();
  if (!text || [...text].some(ch => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)) return null;
  if (/^https?:\/\//i.test(text)) {
    if (/\s/.test(text)) return null;
    try {
      const url = new URL(text);
      return url.hostname ? { kind: "url", value: text } : null;
    } catch { return null; }
  }
  let path = text;
  if (/^file:/i.test(text)) {
    try {
      const url = new URL(text);
      if (url.hostname && url.hostname !== "localhost") return null;
      path = decodeURIComponent(url.pathname);
      if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    } catch { return null; }
  } else if (/^[a-z][a-z\d+.-]*:/i.test(text) && !/^[A-Za-z]:[\\/]/.test(text)) return null;
  else if (text.startsWith("#") || text.startsWith("//")) return null;
  path = path.replace(/#L\d+(?:-L?\d+)?$/i, "").replace(/:\d+(?::\d+)?$/, "");
  return path ? { kind: "file", value: path } : null;
}
