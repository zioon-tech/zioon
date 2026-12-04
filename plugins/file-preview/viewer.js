import { filePreviewFormat } from "../../src/runtime/file-preview-source.mjs";
import { fileRecords } from "./file-data-preview.mjs";
import { inspectZip, inspectTar, zipEntryBytes } from "./file-archive-preview.mjs";
const node = (tag, text, className) => {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
};
const css = `
.file-format-preview{height:100%;min-height:0;display:flex;flex-direction:column;color:var(--fg,#d9dce2);font:13px var(--font-sans,system-ui)}
.file-format-toolbar{display:flex;align-items:center;gap:8px;padding:10px 14px;border-bottom:1px solid var(--border,#3a3e46);flex-shrink:0}
.file-format-preview button,.file-format-preview select,.file-format-preview input{font:inherit;color:inherit;background:var(--panel,#292c32);border:1px solid var(--border,#424650);border-radius:5px;padding:5px 9px}
.file-format-preview button:disabled{opacity:.4}.file-format-body{flex:1;min-height:0;overflow:auto;padding:14px}
.file-format-preview table{border-collapse:collapse;width:100%;font-size:12px}.file-format-preview th,.file-format-preview td{border-bottom:1px solid var(--border,#3a3e46);border-right:1px solid var(--border,#3a3e46);padding:7px 10px;text-align:left;max-width:420px;vertical-align:top;white-space:pre}
.file-format-preview th{position:sticky;top:0;background:var(--panel,#292c32);font-weight:600}
.file-format-message{line-height:1.7;margin:auto;padding:24px;max-width:560px}.file-format-player{border:0;width:100%;height:100%;min-height:0;display:block}
.file-slide{position:relative;margin:0 auto;overflow:hidden;background:white;color:#202124;box-shadow:0 2px 12px #0002;container-type:inline-size}
.file-slide-text{position:absolute;overflow:hidden;white-space:pre-wrap;line-height:1.25}.file-slide img{position:absolute;object-fit:contain}
`;
function scaffold(container) {
  const style = node("style", css), root = node("div", undefined, "file-format-preview");
  const toolbar = node("div", undefined, "file-format-toolbar"), body = node("div", undefined, "file-format-body");
  root.append(toolbar, body); container.append(style, root);
  return { root, toolbar, body };
}
function message(container, text) { container.replaceChildren(node("p", text, "file-format-message")); }
const readableSize = size => size < 1024 ? `${size} B` : size < 1048576 ? `${(size / 1024).toFixed(1)} KB` : `${(size / 1048576).toFixed(1)} MB`;

function table(container, headers, rows, start = 0) {
  const view = node("table"), head = node("thead"), body = node("tbody"), heading = node("tr");
  heading.append(node("th", "#"));
  headers.forEach(header => heading.append(node("th", String(header)))); head.append(heading);
  rows.forEach((row, index) => {
    const line = node("tr"); line.append(node("td", String(start + index + 1)));
    headers.forEach((_, column) => {
      const value = row[column];
      line.append(node("td", value && typeof value === "object" ? JSON.stringify(value) : String(value ?? "")));
    });
    body.append(line);
  });
  view.append(head, body); container.replaceChildren(view);
}
function pager(toolbar, display) {
  const previous = node("button", "上一页"), label = node("span"), next = node("button", "下一页");
  previous.onclick = () => display(-1); next.onclick = () => display(1); toolbar.append(previous, label, next);
  return { previous, next, label };
}
async function renderRecords({ toolbar, body }, file, extension, signal) {
  const iterator = fileRecords(file.reader, { delimiter: extension === "tsv" ? "\t" : ",", signal });
  const headers = (await iterator.next()).value || [];
  let page = 0, done = false, busy = false, nextRecord;
  const pages = [];
  const controls = pager(toolbar, async direction => {
    if (busy || page + direction < 0) return;
    page += direction; await display();
  });
  async function display() {
    busy = true; controls.previous.disabled = true; controls.next.disabled = true;
    try {
      if (!pages[page]) {
        const rows = [];
        for (let count = 0; count < 200; count++) {
          const record = nextRecord || await iterator.next(); nextRecord = undefined;
          if (record.done) { done = true; break; }
          rows.push(record.value);
        }
        if (!done) { nextRecord = await iterator.next(); done = nextRecord.done; }
        pages[page] = rows;
      }
      const rows = pages[page];
      table(body, headers, rows, page * 200);
      controls.label.textContent = `第 ${page + 1} 页`;
      controls.previous.disabled = page === 0;
      controls.next.disabled = done && page === pages.length - 1;
    } catch (error) { if (!signal.aborted) message(body, `无法解析数据：${error.message}`); }
    finally { busy = false; }
  }
  await display();
}
async function officeBytes(file, signal) {
  if (file.reader.size > 32 * 1048576) throw new Error("此 Office 文件超过 32 MB，请下载后使用本地 Office 打开。");
  const entries = await inspectZip(file.reader, { signal });
  if (entries.some(entry => entry.flags & 1)) throw new Error("此 Office 文件已加密，请下载后输入密码打开。");
  if (entries.reduce((sum, entry) => sum + entry.size, 0) > 128 * 1048576) throw new Error("Office 文件解压后过大，请下载后打开。");
  return file.reader.read(0, file.reader.size, { signal });
}
async function renderWorkbook(view, file, signal) {
  const XLSX = await file.services.spreadsheet(), data = await officeBytes(file, signal);
  const book = XLSX.read(data, { type: "array", cellText: true, cellFormula: false, cellHTML: false });
  signal.throwIfAborted();
  const select = node("select"); select.setAttribute("aria-label", "工作表");
  book.SheetNames.forEach(name => { const option = node("option", name); option.value = name; select.append(option); });
  view.toolbar.append(select);
  let page = 0;
  const controls = pager(view.toolbar, direction => { page = Math.max(0, page + direction); display(); });
  function display() {
    const sheet = book.Sheets[select.value], range = XLSX.utils.decode_range(sheet["!ref"] || "A1");
    const columns = Math.min(range.e.c - range.s.c + 1, 200), start = range.s.r + page * 200, end = Math.min(start + 199, range.e.r);
    const rows = [];
    for (let row = start; row <= end; row++) {
      const cells = [];
      for (let column = range.s.c; column < range.s.c + columns; column++) {
        const cell = sheet[XLSX.utils.encode_cell({ r: row, c: column })]; cells.push(cell ? XLSX.utils.format_cell(cell) : "");
      }
      rows.push(cells);
    }
    table(view.body, Array.from({ length: columns }, (_, index) => XLSX.utils.encode_col(range.s.c + index)), rows, start);
    controls.label.textContent = `${start + 1}–${end + 1} / ${range.e.r + 1} 行${range.e.c - range.s.c + 1 > 200 ? " · 显示前 200 列" : ""}`;
    controls.previous.disabled = page === 0; controls.next.disabled = end >= range.e.r;
  }
  select.onchange = () => { page = 0; display(); }; display();
}
const descendants = (element, name) => [...element.getElementsByTagNameNS("*", name)];
const first = (element, name) => descendants(element, name)[0];
const xml = bytes => {
  const document = new DOMParser().parseFromString(new TextDecoder().decode(bytes), "application/xml");
  if (document.querySelector("parsererror")) throw new Error("Office XML 内容无效。");
  return document;
};
async function renderPresentation(view, file, signal, urls) {
  if (file.reader.size > 32 * 1048576) throw new Error("此演示文稿超过 32 MB，请下载后打开。");
  const entries = await inspectZip(file.reader, { signal });
  const entry = name => entries.find(entry => entry.name === name);
  const load = async name => xml(await zipEntryBytes(file.reader, entry(name), { signal }));
  const presentation = await load("ppt/presentation.xml"), relationships = await load("ppt/_rels/presentation.xml.rels");
  const rels = new Map(descendants(relationships, "Relationship").map(item => [item.getAttribute("Id"), item.getAttribute("Target")]));
  const slides = descendants(presentation, "sldId").map(slide => rels.get(slide.getAttribute("r:id"))).filter(Boolean);
  const size = first(presentation, "sldSz"), width = Number(size?.getAttribute("cx") || 12192000), height = Number(size?.getAttribute("cy") || 6858000);
  let index = 0, generation = 0;
  view.toolbar.append(node("span", "幻灯片 · 只读"));
  view.toolbar.title = "显示静态文本与图片；复杂图表、母版和动画请下载后使用 PowerPoint 查看。";
  const controls = pager(view.toolbar, direction => { index = Math.max(0, Math.min(slides.length - 1, index + direction)); void display(); });
  function path(base, relative) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(relative)) return "";
    return new URL(relative, `https://office.invalid/${base}`).pathname.slice(1);
  }
  async function display() {
    const token = ++generation;
    try {
      controls.previous.disabled = true; controls.next.disabled = true;
      const slidePath = path("ppt/presentation.xml", slides[index]);
      const slide = await load(slidePath);
      const relPath = slidePath.replace(/\/([^/]+)$/, "/_rels/$1.rels");
      const slideRels = entry(relPath) ? await load(relPath) : null;
      const resources = new Map(slideRels ? descendants(slideRels, "Relationship").filter(item => item.getAttribute("TargetMode") !== "External")
        .map(item => [item.getAttribute("Id"), path(slidePath, item.getAttribute("Target"))]) : []);
      const stage = node("div", undefined, "file-slide"); stage.style.aspectRatio = `${width}/${height}`; stage.style.width = "100%";
      const background = first(first(slide, "bg") || slide, "srgbClr");
      if (first(slide, "bg") && /^[a-f0-9]{6}$/i.test(background?.getAttribute("val") || "")) stage.style.background = `#${background.getAttribute("val")}`;
      function position(element, shape) {
        const transform = first(shape, "xfrm"), off = transform && first(transform, "off"), ext = transform && first(transform, "ext");
        element.style.left = `${Number(off?.getAttribute("x") || 0) / width * 100}%`;
        element.style.top = `${Number(off?.getAttribute("y") || 0) / height * 100}%`;
        element.style.width = `${Number(ext?.getAttribute("cx") || width) / width * 100}%`;
        element.style.height = `${Number(ext?.getAttribute("cy") || height) / height * 100}%`;
      }
      for (const shape of descendants(slide, "sp")) {
        const block = node("div", undefined, "file-slide-text"); position(block, shape);
        for (const paragraph of descendants(shape, "p")) {
          const line = node("div"); line.style.minHeight = "1em";
          const properties = first(paragraph, "pPr");
          line.style.textAlign = ({ ctr: "center", r: "right", just: "justify" })[properties?.getAttribute("algn")] || "left";
          for (const run of descendants(paragraph, "r")) {
            const text = node("span", descendants(run, "t").map(item => item.textContent).join(""));
            const properties = first(run, "rPr"), fontSize = Number(properties?.getAttribute("sz") || 1800) / 100;
            text.style.fontSize = `${fontSize * 12700 / width * 100}cqw`;
            if (properties?.getAttribute("b") === "1") text.style.fontWeight = "700";
            if (properties?.getAttribute("i") === "1") text.style.fontStyle = "italic";
            const color = first(run, "srgbClr")?.getAttribute("val");
            if (/^[a-f0-9]{6}$/i.test(color || "")) text.style.color = `#${color}`;
            line.append(text);
          }
          block.append(line);
        }
        stage.append(block);
      }
      for (const picture of descendants(slide, "pic")) {
        const ref = first(picture, "blip")?.getAttribute("r:embed"), imagePath = resources.get(ref);
        if (!imagePath || !entry(imagePath)) continue;
        const bytes = await zipEntryBytes(file.reader, entry(imagePath), { signal, maxBytes: 16 * 1048576 });
        const url = URL.createObjectURL(new Blob([bytes], { type: filePreviewFormat(imagePath).mime })); urls.add(url);
        const image = node("img"); image.src = url; image.alt = ""; position(image, picture); stage.append(image);
      }
      signal.throwIfAborted(); if (token !== generation) return;
      view.body.replaceChildren(stage); controls.label.textContent = `${index + 1} / ${slides.length}`;
      controls.previous.disabled = index === 0; controls.next.disabled = index === slides.length - 1;
    } catch (error) { if (!signal.aborted) message(view.body, `无法预览幻灯片：${error.message}`); }
  }
  await display();
}
async function renderOffice(view, file, signal, urls) {
  const extension = file.format.extension;
  if (extension === "xlsx") return renderWorkbook(view, file, signal);
  if (extension === "pptx") return renderPresentation(view, file, signal, urls);
  const data = await officeBytes(file, signal), { renderAsync } = await file.services.document();
  signal.throwIfAborted();
  const host = node("div"); view.body.replaceChildren(host);
  const shadow = host.attachShadow({ mode: "open" }), body = node("div"), styles = node("div");
  shadow.append(styles, body);
  view.toolbar.append(node("span", "文档 · 只读"));
  await renderAsync(data, body, styles, { inWrapper: true, breakPages: true, useBase64URL: true, renderAltChunks: false });
  shadow.querySelectorAll("a").forEach(link => { link.removeAttribute("href"); });
}
async function renderArchive(view, file, signal) {
  const gzip = /\.(?:tar\.gz|tgz)$/i.test(file.reader.name || "");
  if (file.format.extension === "gz" && !gzip) throw new Error("此 GZIP 文件不是 TAR.GZ，请下载后解压查看。");
  const entries = file.format.extension === "zip" ? await inspectZip(file.reader, { signal }) : await inspectTar(file.reader, { signal, gzip });
  signal.throwIfAborted();
  const filter = node("input"); filter.placeholder = "筛选路径"; filter.setAttribute("aria-label", "筛选压缩包路径");
  view.toolbar.append(filter);
  let page = 0;
  const controls = pager(view.toolbar, direction => { page = Math.max(0, page + direction); display(); });
  function display() {
    const matches = entries.filter(entry => entry.name.toLowerCase().includes(filter.value.toLowerCase()));
    const rows = matches.slice(page * 200, page * 200 + 200);
    table(view.body, ["路径", "类型", "大小"], rows.map(entry => [entry.name, entry.directory ? "目录" : entry.flags & 1 ? "加密文件" : "文件", readableSize(entry.size)]), page * 200);
    controls.label.textContent = `${matches.length} 个条目 · 第 ${page + 1} 页`;
    controls.previous.disabled = page === 0; controls.next.disabled = (page + 1) * 200 >= matches.length;
  }
  filter.oninput = () => { page = 0; display(); }; display();
}


export function accepts(item) {
  const f = item.file;
  if (item.ownerId !== "dev.tools.file-preview" || !item.previewServices || !f?.reader) return false;
  return ((f.kind === "image" && !f.blob) || ["video","audio","archive","office"].includes(f.kind)) ||
    (f.kind === "text" && !f.writable && ["csv","tsv"].includes(f.format?.extension));
}
export function renderPreview(container, { item }) {
  const file = { ...item.file, services: item.previewServices }, name = item.title;
  const view = scaffold(container), controller = new AbortController(), urls = new Set();
  let player;
  if (["audio","video","image"].includes(file.kind)) {
    view.toolbar.remove(); view.body.style.cssText = "padding:0;overflow:hidden";
    player = file.services.mountMedia(view.body, file, name, (doc, url) => {
      const main = doc.querySelector("main");
      if (file.kind === "image") {
        const image = doc.createElement("img"); image.alt = name;
        doc.getElementById("status").hidden = true; main.prepend(image); image.src = url;
        return {dispose() { image.remove(); }};
      }
      const media = doc.createElement(file.kind);
      const status = doc.getElementById("status"); status.hidden = true;
      media.controls = true; media.preload = "metadata"; media.setAttribute("playsinline","");
      media.style.cssText = file.kind === "video" ? "width:100%;height:100%;object-fit:contain" : "width:min(480px,90%)";
      media.onerror = () => { status.hidden = false; status.textContent = media.error?.code >= 3 ?
        "浏览器无法解码此文件，可下载后播放。" : "文件读取中断，请重新打开。"; };
      main.prepend(media); media.src = url;
      return { dispose() { media.onerror = null; media.pause(); media.removeAttribute("src"); media.load(); media.remove(); } };
    });
  } else {
    message(view.body, "正在读取内容…");
    const signal = controller.signal;
    const task = file.kind === "office" ? renderOffice(view,file,signal,urls) :
      file.kind === "archive" ? renderArchive(view,{...file,reader:{...file.reader,name}},signal) :
      renderRecords(view,file,file.format.extension,signal);
    Promise.resolve(task).catch(e => { if (!signal.aborted) message(view.body,e.message); });
  }
  return { dispose() { controller.abort(); player?.dispose(); urls.forEach(url=>URL.revokeObjectURL(url)); view.root.remove(); } };
}
export function activate(context) {
  const disposable = window.zion.inspector.registerRenderer({id:"file-preview.formats",canRender:accepts,render:renderPreview});
  context.subscriptions.push(disposable);
}
