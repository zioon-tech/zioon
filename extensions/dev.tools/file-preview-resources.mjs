import { sandboxFileReference } from "../../packages/runtime-client/src/file-reference.mjs";

const external = value => !value || /^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(value);

export function previewResourcePath(base, relative) {
  if (external(relative)) return "";
  const parsed = new URL(relative, `https://file.invalid${base}`);
  const path = decodeURIComponent(parsed.pathname);
  if (/[\\\0]/.test(path)) throw new Error("预览资源路径无效。");
  return path;
}

async function replaceAsync(text, pattern, replace) {
  const matches = [...text.matchAll(pattern)];
  const values = await Promise.all(matches.map(replace));
  let result = "", at = 0;
  matches.forEach((match, index) => {
    result += text.slice(at, match.index) + values[index];
    at = match.index + match[0].length;
  });
  return result + text.slice(at);
}

/** Object URLs carry authorized bytes into the existing isolated preview. */
export function attachFilePreviewResources(file, node, provider) {
  if (file.kind !== "text" || !["adc", "sandbox"].includes(node.provider)) return file;
  const urls = new Set(), pending = new Map();
  let disposed = false, htmlPromise;
  const check = () => { if (disposed) throw new Error("文件预览已关闭。"); };
  async function resource(relative, base = node.path, chain = []) {
    check();
    const path = previewResourcePath(base, relative);
    if (!path) return relative;
    if (chain.includes(path)) throw new Error("预览资源存在循环引用。");
    if (pending.has(path)) return pending.get(path);
    const promise = (async () => {
      const resourceNode = { ...node, path, name: path.split("/").pop(), fileReference: undefined };
      if (node.fileReference?.provider === "sandbox") {
        resourceNode.fileReference = sandboxFileReference(node.fileReference, path);
        if (!resourceNode.fileReference) throw new Error("无法确认预览资源所属的原实例。");
      }
      const blob = await provider.downloadFile(resourceNode);
      check();
      let output = blob;
      if (/\.(css|m?js)$/i.test(path)) {
        const text = new TextDecoder().decode(await blob.arrayBuffer());
        let rewritten = text;
        if (/\.css$/i.test(path)) {
          rewritten = await replaceAsync(text, /url\(\s*(['"]?)(.*?)\1\s*\)/gi, async match =>
            `url("${await resource(match[2], path, [...chain, path])}")`);
          rewritten = await replaceAsync(rewritten, /@import\s+(['"])([^'"]+)\1/gi, async match =>
            `@import "${await resource(match[2], path, [...chain, path])}"`);
        } else {
          rewritten = await replaceAsync(text, /\b(?:from\s*|import\s*\(\s*|import\s*)(['"])([^'"]+)\1/g,
            async match => match[0].replace(match[2], await resource(match[2], path, [...chain, path])));
        }
        output = new Blob([rewritten], { type: /\.css$/i.test(path) ? "text/css" : "text/javascript" });
      }
      check();
      const url = URL.createObjectURL(output);
      urls.add(url); return url;
    })();
    pending.set(path, promise);
    promise.catch(() => { if (pending.get(path) === promise) pending.delete(path); });
    return promise;
  }
  return {
    ...file,
    async prepareHtmlPreview(content) {
      check();
      if (!htmlPromise || htmlPromise.content !== content) {
        const promise = (async () => {
          const full = file.truncated && file.loadFullContent ? await file.loadFullContent() : content;
          const document = new DOMParser().parseFromString(full, "text/html");
          // Relative resources always use the original file directory.
          document.querySelectorAll("base").forEach(base => base.remove());
          await Promise.all([...document.querySelectorAll("[src],link[href],video[poster]")].map(async element => {
            const attribute = element.hasAttribute("src") ? "src" : element.hasAttribute("poster") ? "poster" : "href";
            const original = element.getAttribute(attribute);
            if (original && !external(original)) element.setAttribute(attribute, await resource(original));
          }));
          await Promise.all([...document.querySelectorAll("style,[style]")].map(async element => {
            const inline = element.hasAttribute("style");
            const css = inline ? element.getAttribute("style") : element.textContent;
            const rewritten = await replaceAsync(css || "", /url\(\s*(['"]?)(.*?)\1\s*\)/gi,
              async match => `url("${await resource(match[2])}")`);
            if (inline) element.setAttribute("style", rewritten); else element.textContent = rewritten;
          }));
          check();
          return `<!doctype html>\n${document.documentElement.outerHTML}`;
        })();
        htmlPromise = { content, promise };
        promise.catch(() => { if (htmlPromise?.promise === promise) htmlPromise = null; });
      }
      return htmlPromise.promise;
    },
    async hydrateMarkdownPreview(article) {
      await Promise.all([...article.querySelectorAll("img[src]")].map(async image => {
        const original = image.getAttribute("src");
        if (original && !external(original)) {
          const url = await resource(original);
          check(); if (article.isConnected) image.setAttribute("src", url);
        }
      }));
    },
    disposePreviewResources() {
      disposed = true;
      urls.forEach(url => URL.revokeObjectURL(url)); urls.clear(); pending.clear();
      file.disposePreviewResources?.();
    }
  };
}
