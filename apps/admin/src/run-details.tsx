import { useEffect, useState } from "react";
import type { Row } from "./providers";
import { api } from "./providers";
import { QueryError, LoadingPage, formatTime } from "./shell";
import { DetailList, CopyId } from "./components/admin-ui";
import { Status } from "./components/status";
import { Button } from "./components/ui/button";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "./components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";

export function RunDetails({ row, onClose }: { row: Row | null; onClose: () => void }) {
  return <Sheet open={!!row} onOpenChange={open => { if (!open) onClose(); }}><SheetContent className="detail-sheet">
    <SheetHeader><SheetTitle>任务详情</SheetTitle><SheetDescription>运行状态、耗时与事件摘要</SheetDescription></SheetHeader>
    <div className="sheet-body">{row && <RunSummary key={JSON.stringify([row.space_id, row.run_id])} row={row}/>}</div>
  </SheetContent></Sheet>;
}
function RunSummary({ row }: { row: Row }) {
  const [after, setAfter] = useState(0), [version, setVersion] = useState(0);
  const [data, setData] = useState<any>(null), [error, setError] = useState<any>(null), [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    const params = new URLSearchParams({ spaceId: row.space_id, runId: row.run_id, after: String(after) });
    api(`run-details?${params}`, "GET", undefined, controller.signal).then(value => {
      if (controller.signal.aborted) return;
      if (!value.run || !Array.isArray(value.events) || typeof value.hasMore !== "boolean") throw { message: "任务详情格式异常，请重试。" };
      setData(value);
    }).catch(error => { if (!controller.signal.aborted) setError(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [row.space_id, row.run_id, after, version]);
  if (error) return <QueryError error={error} retry={() => setVersion(value => value + 1)}/>;
  if (loading || !data) return <LoadingPage/>;
  const run = data.run;
  return <>
    <DetailList items={[
      { label: "运行 ID", value: <CopyId value={run.runId}/> }, { label: "空间 ID", value: <CopyId value={run.spaceId}/> },
      { label: "状态", value: <Status value={run.status}/> }, { label: "开始时间", value: formatTime(run.createdAt) },
      { label: "结束时间", value: formatTime(run.completedAt) },
      { label: "总耗时", value: run.durationMs === null ? "未记录" : `${(run.durationMs / 1000).toFixed(1)} 秒` },
      { label: "失败原因", value: run.failure ? `${run.failure.message} (${run.failure.code})` : "未记录" },
      { label: "输入 / 输出 Token", value: `${run.usage?.inputTokens ?? "—"} / ${run.usage?.outputTokens ?? "—"}` },
    ]}/>
    <div className="section-heading run-events-heading"><h3>事件摘要</h3><span>每页最多 50 条</span></div>
    <div className="data-grid"><div className="grid-scroll" role="region" aria-label="任务事件摘要表格，可横向滚动" tabIndex={0}>
      <Table aria-label="任务事件摘要" className="event-table"><TableHeader><TableRow>
      <TableHead>序号</TableHead><TableHead>事件</TableHead><TableHead>时间</TableHead><TableHead>结果</TableHead>
    </TableRow></TableHeader><TableBody>{data.events.map((event: any) => <TableRow key={event.sequence}><TableCell>{event.sequence}</TableCell>
      <TableCell>{event.type}{event.tool && <small className="block muted">{event.tool}</small>}</TableCell>
      <TableCell>{formatTime(event.createdAt)}</TableCell><TableCell>{event.failure?.message || (event.ok === true ? "成功" : event.ok === false ? "失败" : event.archived ? "内容已归档" : "—")}</TableCell>
    </TableRow>)}</TableBody></Table></div></div>
    {!data.events.length && <p className="table-note">没有后续事件记录。</p>}
    <div className="button-row run-events-actions">{after > 0 && <Button variant="outline" onClick={() => setAfter(0)}>回到首批</Button>}
      {data.hasMore && <Button variant="outline" onClick={() => setAfter(data.nextAfter)}>下一批事件</Button>}</div>
    <p className="detail-note">仅读取已保存的事件元数据。失败原因显示分类；缺少的耗时或 Token 不计为零。</p>
  </>;
}
