import { describe, it, expect, vi, afterEach } from "vitest";
import { Blob as NodeBlob } from "node:buffer";
import JSZip from "jszip";
import * as XLSX from "xlsx";
import { accepts, renderPreview } from "../plugins/file-preview/viewer.js";
import { previewServices } from "../extensions/dev.tools/file-preview-transport.mjs";
import { createPreviewReader, readPreviewFile } from "../src/runtime/file-preview-source.mjs";

const cleanups = [];
afterEach(() => { cleanups.splice(0).forEach(dispose => dispose()); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function show(name, data) {
  const reader = createPreviewReader({ size: data.length, version: "v1" }, async (offset, length) => data.slice(offset, offset + length));
  const file = await readPreviewFile(name, reader);
  const host = document.createElement("div"); document.body.append(host);
  const item = {ownerId:"dev.tools.file-preview", file, title:name, previewServices};
  expect(accepts(item)).toBe(true);
  const result = renderPreview(host, {item});
  cleanups.push(() => { result.dispose(); reader.dispose(); });
  return host;
}
const text = value => new TextEncoder().encode(value);
describe("readonly format viewers", () => {
  it("pages CSV rows and returns to the original page", async () => {
    const host = await show("rows.csv", text("name,value\n" + Array.from({ length: 450 }, (_, index) => `row${index},${index}`).join("\n")));
    await vi.waitFor(() => expect(host.querySelectorAll("tbody tr")).toHaveLength(200));
    expect(host.textContent).toContain("row0");
    [...host.querySelectorAll("button")].find(button => button.textContent === "下一页").click();
    await vi.waitFor(() => expect(host.textContent).toContain("row200"));
    [...host.querySelectorAll("button")].find(button => button.textContent === "上一页").click();
    await vi.waitFor(() => expect(host.textContent).toContain("row0"));
  });
  it.each(["json","jsonl","ndjson","yaml","yml"])("preserves %s as source in the shared editor", async ext => {
    const input = '{"items":[1,2],"name":"中文"}\n', data = text(input);
    const file = await readPreviewFile(`a.${ext}`, createPreviewReader({size:data.length}, async()=>data));
    expect(file.content).toBe(input);
    expect(accepts({ownerId:"dev.tools.file-preview",file,previewServices})).toBe(false);
  });
  it("hands remote PDF bytes to the existing native PDF frame", async () => {
    const data = text("%PDF-1.4\n%fixture\n%%EOF");
    const file = await readPreviewFile("sample.pdf", createPreviewReader({size:data.length},async()=>data));
    expect(file.blob).toBeInstanceOf(Blob); expect(file.blob.type).toBe("application/pdf");
    expect(file.blob.size).toBe(data.length); expect(accepts({ownerId:"dev.tools.file-preview",file,previewServices})).toBe(false);
  });
  it("installs the packaged renderer, shows only native media controls, and releases its registration", async () => {
    const { activate } = await import("../plugins/file-preview/workbench.mjs");
    const registrations = new Map();
    vi.stubGlobal("zion",{inspector:{registerRenderer:r=>{
      registrations.set(r.id,r);return {dispose:()=>registrations.delete(r.id)};
    }}});
    const ctx={subscriptions:[]}; activate(ctx);
    const renderer=registrations.get("file-preview.formats");
    const doc=document.implementation.createHTMLDocument("media"); doc.body.innerHTML='<main><p id="status">loading</p></main>';
    const stop=vi.fn(); const item={ownerId:"dev.tools.file-preview",title:"a.mp4",file:{kind:"video",reader:{}},
      previewServices:{mountMedia(_host,_file,_name,ready){ready(doc,"https://example.test/clip.mp4");return {dispose:stop};}}};
    expect(renderer.canRender(item)).toBe(true);
    const view=renderer.render(document.body,{item});
    expect(doc.querySelector("video")?.controls).toBe(true); expect(doc.querySelector("select")).toBeNull();
    expect(doc.getElementById("status").hidden).toBe(true);view.dispose();expect(stop).toHaveBeenCalledOnce();
    ctx.subscriptions.forEach(d=>d.dispose());expect(registrations.size).toBe(0);
  });
  it("renders XLSX worksheets and cached cell values, then switches sheets", async () => {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["中文", 12], ["value", 99]]), "第一页");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["second", 23]]), "第二页");
    const host = await show("book.xlsx", new Uint8Array(XLSX.write(book, { type: "array", bookType: "xlsx" })));
    await vi.waitFor(() => expect(host.querySelector("td")?.textContent).toBe("1"));
    expect(host.textContent).toContain("中文"); expect(host.textContent).toContain("99");
    const select = host.querySelector("select"); select.value = "第二页"; select.dispatchEvent(new Event("change"));
    expect(host.textContent).toContain("second"); expect(host.textContent).not.toContain("中文");
  });
  it("renders DOCX text through the real parser in an isolated style root", async () => {
    vi.stubGlobal("Blob", NodeBlob);
    const zip = new JSZip();
    zip.file("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    zip.file("_rels/.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    zip.file("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>真实文档预览</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>');
    const host = await show("document.docx", await zip.generateAsync({ type: "uint8array" }));
    await vi.waitFor(() => expect(host.querySelector(".file-format-body > div")?.shadowRoot?.textContent).toContain("真实文档预览"));
  });
  it("renders PPTX text and switches slides in presentation order", async () => {
    const zip = new JSZip();
    zip.file("ppt/presentation.xml", '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="s2"/><p:sldId id="257" r:id="s1"/></p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/></p:presentation>');
    zip.file("ppt/_rels/presentation.xml.rels", '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="s1" Target="slides/slide1.xml"/><Relationship Id="s2" Target="slides/slide2.xml"/></Relationships>');
    for (const [index, label] of [[1, "第二张"], [2, "第一张"]]) zip.file(`ppt/slides/slide${index}.xml`, `<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="12192000" cy="6858000"/></a:xfrm></p:spPr><p:txBody><a:p><a:r><a:rPr sz="1800"/><a:t>${label}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`);
    const host = await show("slides.pptx", await zip.generateAsync({ type: "uint8array" }));
    await vi.waitFor(() => expect(host.textContent).toContain("第一张"));
    [...host.querySelectorAll("button")].find(button => button.textContent === "下一页").click();
    await vi.waitFor(() => expect(host.textContent).toContain("第二张"));
  });
  it("filters ZIP directory paths without treating filenames as HTML", async () => {
    const zip = new JSZip(); zip.file("one.txt", "one"); zip.file("two.txt", "two"); zip.file("<img onerror=bad>.txt", "safe");
    const host = await show("files.zip", await zip.generateAsync({ type: "uint8array" }));
    await vi.waitFor(() => expect(host.textContent).toContain("two.txt"));
    expect(host.querySelector("img")).toBeNull();
    const filter = host.querySelector("input"); filter.value = "two"; filter.dispatchEvent(new Event("input"));
    expect(host.textContent).toContain("two.txt"); expect(host.textContent).not.toContain("one.txt");
  });
});
