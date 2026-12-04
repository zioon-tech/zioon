import { useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder, FileText } from "lucide-react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { createAdcFileProvider } from "../../../src/runtime/adc-file-provider.mjs";
import { mobileAdcWorkspace, type AdcWorkspaceMetadata } from "./adc-workspace";
import { ErrorState, LoadingState } from "./components";

export function AdcFiles({ workspace }: { workspace: AdcWorkspaceMetadata }) {
  const client = useQueryClient();
  const provider = useMemo(() => createAdcFileProvider(workspace, `adc:${workspace.id}`, {
    browser: mobileAdcWorkspace()
  }), [workspace.id, workspace.generation, workspace.mode]);
  const [path, setPath] = useState(workspace.rootPath);
  const [file, setFile] = useState<any>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draftVersion, setDraftVersion] = useState<string | null>(null);
  const [comparison, setComparison] = useState<any>(null);
  const [uploadStatus, setUploadStatus] = useState("");
  const transfer = useRef<AbortController | null>(null);
  useEffect(() => () => { transfer.current?.abort(); provider.dispose(); }, [provider]);
  const directory = { path };
  const listingKey = ["adc-files", workspace.id, workspace.generation, path];
  const listing = useInfiniteQuery({
    queryKey: listingKey, initialPageParam: 0,
    queryFn: ({ pageParam }) => provider.listChildren(directory, { offset: pageParam, limit: 120 }),
    getNextPageParam: (page: any) => page.hasMore ? page.nextOffset : undefined
  });
  const contentKey = ["adc-file", workspace.id, workspace.generation, file?.path];
  const content = useQuery({ queryKey: contentKey, queryFn: () => provider.readFile(file), enabled: Boolean(file),
    refetchOnWindowFocus: false, refetchOnReconnect: false });
  const [url, setUrl] = useState("");
  const compare = useMutation({ mutationFn: () => provider.readFile(file), onSuccess: setComparison });
  useEffect(() => {
    if (!content.data?.blob) { setUrl(""); return; }
    const next = URL.createObjectURL(content.data.blob);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [content.data?.blob]);
  const save = useMutation({
    mutationFn: async () => {
      const text = draft ?? content.data?.content ?? "";
      const result = await provider.writeFile(file, text, { version: draftVersion ?? content.data?.version });
      return { text, result };
    },
    onSuccess: ({ text, result }) => {
      client.setQueryData(contentKey, { ...content.data, content: text, version: result.version, size: result.bytesWritten });
      setDraft(null); setDraftVersion(null); setComparison(null);
      void client.invalidateQueries({ queryKey: listingKey });
    }
  });
  const upload = useMutation({
    mutationFn: async (blob: File) => {
      transfer.current = new AbortController();
      setUploadStatus(`正在上传 ${blob.name}`);
      await provider.writeFile({ path: `${path.replace(/\/$/, "")}/${blob.name}` }, blob, {
        createOnly: true, signal: transfer.current.signal,
        onProgress: (bytes: number, total: number) => setUploadStatus(`正在上传 ${blob.name}：${Math.round(bytes * 100 / Math.max(1, total))}%`)
      });
    },
    onSuccess: () => { setUploadStatus("上传完成"); void listing.refetch(); },
    onError: (error) => setUploadStatus(`上传未完成。${error.message}`)
  });
  const download = useMutation({
    mutationFn: async () => {
      const blob = await provider.downloadFile(file), objectUrl = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = objectUrl; anchor.download = file.name; anchor.click();
      setTimeout(() => URL.revokeObjectURL(objectUrl), 30_000);
    }
  });
  if (file) return <div className="file-viewer">
    <button className="file-path-back" type="button" disabled={save.isPending} onClick={() => {
      if (draft !== null && draft !== content.data?.content && !window.confirm("丢弃未保存的修改？")) return;
      setFile(null); setDraft(null); setDraftVersion(null); setComparison(null); setEditing(false); save.reset();
    }}>‹ {file.name}</button>
    {content.isLoading ? <LoadingState label="正在读取文件" /> : null}
    {content.isError ? <ErrorState error={content.error} onRetry={() => void content.refetch()} /> : null}
    {save.isError ? <p role="alert">保存未完成，草稿已保留。{save.error.message}</p> : null}
    {save.isError ? <button type="button" disabled={compare.isPending} onClick={() => compare.mutate()}>比较设备版本</button> : null}
    {compare.isError ? <p role="alert">{compare.error.message}</p> : null}
    {comparison?.kind === "text" ? <section>
      <p>设备当前版本</p><pre className="code-document"><code>{comparison.content}</code></pre>
      <button type="button" disabled={!comparison.writable || comparison.truncated} onClick={() => {
        client.setQueryData(contentKey, comparison); setDraftVersion(comparison.version); setComparison(null); save.reset();
      }}>使用此版本继续编辑</button>
    </section> : null}
    {content.data ? <>
      <div className="resource-picker">
        {content.data.kind === "text" && content.data.writable ? <>
          <button type="button" onClick={() => setEditing(!editing)}>{editing ? "预览" : "编辑"}</button>
          <button type="button" disabled={save.isPending || draft === null || draft === content.data.content}
            onClick={() => save.mutate()}>{save.isPending ? "保存中…" : "保存"}</button>
        </> : null}
        <button type="button" disabled={download.isPending} onClick={() => download.mutate()}>下载</button>
      </div>
      {download.isError ? <p role="alert">{download.error.message}</p> : null}
      {content.data.truncated ? <p>文件较大，仅预览前 1 MiB。</p> : null}
      {content.data.kind === "image" ? <img src={url} alt={file.name} style={{ maxWidth: "100%" }} /> :
        content.data.kind === "pdf" ? <iframe src={url} title={file.name} style={{ width: "100%", height: "65vh" }} /> :
        content.data.kind === "text" ? editing ?
          <textarea aria-label="文件内容" className="code-document" style={{ width: "100%", minHeight: "60vh" }}
            disabled={save.isPending} value={draft ?? content.data.content} onChange={event => {
              if (draftVersion === null) setDraftVersion(content.data.version);
              setDraft(event.target.value);
            }} /> :
          /\.mdx?$/i.test(file.name) ? <article className="markdown-document">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{draft ?? content.data.content}</ReactMarkdown>
          </article> : <pre className="code-document"><code>{draft ?? content.data.content}</code></pre> :
          <p>此文件可下载后查看。</p>}
    </> : null}
  </div>;
  return <>
    <div className="resource-picker"><code>{path}</code>
      {workspace.mode === "read-write" ? <label>上传文件
        <input type="file" disabled={upload.isPending} onChange={event => {
          const selected = event.target.files?.[0]; event.target.value = "";
          if (selected) upload.mutate(selected);
        }} />
      </label> : null}
      {upload.isPending ? <button type="button" onClick={() => transfer.current?.abort()}>取消上传</button> : null}
    </div>
    {uploadStatus ? <p role="status">{uploadStatus}</p> : null}
    {listing.isLoading ? <LoadingState label="正在读取目录" /> : null}
    {listing.isError ? <ErrorState error={listing.error} onRetry={() => void listing.refetch()} /> : null}
    <div className="list">
      {path !== workspace.rootPath ? <button className="file-row" type="button"
        onClick={() => setPath(path.replace(/\/[^/]+\/?$/, "") || "/")}><Folder size={19} /> ..</button> : null}
      {listing.data?.pages.flatMap((page: any) => page.children).map((entry: any) =>
        <button className="file-row" type="button" key={entry.key} onClick={() => {
          if (entry.kind === "directory") setPath(entry.path);
          else { setFile(entry); setDraft(null); setDraftVersion(null); setComparison(null); }
        }}>
          <span className="row-icon">{entry.kind === "directory" ? <Folder size={19} /> : <FileText size={19} />}</span>
          <span className="row-main"><span className="row-title">{entry.name}</span></span>
        </button>)}
    </div>
    {listing.hasNextPage ? <button type="button" disabled={listing.isFetchingNextPage}
      onClick={() => void listing.fetchNextPage()}>加载更多</button> : null}
  </>;
}
