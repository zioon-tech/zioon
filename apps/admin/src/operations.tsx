import { useOne } from "@refinedev/core";
import { ArrowUpRight } from "lucide-react";
import { QueryError, LoadingPage, formatTime } from "./shell";
import { Notice, DetailList, DataHelp } from "./components/admin-ui";
import { Status } from "./components/status";
import { Button } from "./components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;
const bytes = (value: unknown) => !finite(value) ? "—" : value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GB` : `${Math.round(value / 1024 ** 2)} MB`;
const ratio = (value: unknown, total: unknown) => finite(value) && finite(total) && total > 0 ? `${Math.round(value / total * 100)}%` : "—";
const metricNames: Record<string, string> = { process: "Runtime 进程", "system-memory": "机器内存", "system-disk": "根目录磁盘",
  load: "系统负载", database: "数据库", "device-nodes": "设备连接" };
const statusLabel = (status: string) => ({ ok: "正常", warning: "需关注", critical: "需立即处理", degraded: "检查受限", unavailable: "检查未通过" }[status] || "未知");
export function Operations() {
  const { query, result: data } = useOne<any>({ resource: "operations", id: "current",
    queryOptions: { retry: false, refetchInterval: 60000, staleTime: 60000 } });
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()}/>;
  if (!data) return <LoadingPage/>;
  if (!Array.isArray(data.health?.checks) || !Array.isArray(data.services?.data) || !Array.isArray(data.history))
    return <Notice tone="error" title="健康数据格式异常，请重试。"/>;
  const health = data.health, system = health.system || {}, memory = system.memory || {}, disk = system.disk || {}, pool = health.database?.pool || {};
  const serviceStatus = health.database?.status || health.checks.find((check: any) => check.id === "database")?.status || "unavailable";
  const load = finite(system.cpuCount) && system.cpuCount > 0 && finite(system.loadAverage?.[0]) ? system.loadAverage[0] / system.cpuCount : null;
  return <>
    <div className="data-meta operations-meta"><span className="live-label"><span/>每 60 秒刷新</span>
      <span>最近检查 {formatTime(data.generatedAt)}</span></div>
    <section className="admin-section surface-panel machine-panel"><div className="section-heading"><h3>机器与进程</h3><Status value={health.status} label={statusLabel(health.status)}/></div>
      <div className="host-metrics">{[
        ["可用内存", bytes(memory.availableBytes), `${ratio(memory.availableBytes, memory.totalBytes)} 可用 · 总量 ${bytes(memory.totalBytes)}`],
        ["根目录磁盘可用", bytes(disk.availableBytes), `${ratio(disk.availableBytes, disk.totalBytes)} 可用 · 总量 ${bytes(disk.totalBytes)}`],
        ["1 分钟负载 / 核数", load === null ? "—" : load.toFixed(2), finite(system.cpuCount) ? `${system.cpuCount} 核 · 不是 CPU 使用率` : "核数未知"],
        ["Runtime 内存", bytes(health.process?.memory?.rss), "进程 RSS"]
      ].map(([label, value, hint]) => <div key={label}><span>{label}</span><strong className="numeric">{value}</strong><small>{hint}</small></div>)}</div>
      <div className="machine-details"><DetailList items={[
        { label: "Swap 已用 / 总量", value: finite(memory.swapTotalBytes) ? `${bytes(memory.swapUsedBytes)} / ${bytes(memory.swapTotalBytes)}` : "未提供" },
        { label: "数据库连接 / 上限", value: `${pool.total ?? "—"} / ${pool.max ?? "—"}` },
        { label: "等待数据库连接", value: pool.waiting ?? "—" },
        { label: "Runtime 运行时间", value: finite(health.uptimeSeconds) ? `${Math.floor(health.uptimeSeconds / 60)} 分钟` : "—" },
        { label: "机器采样时间", value: formatTime(health.generatedAt) },
      ]}/></div>
      <div className="health-checks">{health.checks.filter((check: any) => check.status !== "ok").map((check: any) => <div key={check.id}>
        <span className={`health-dot ${check.status}`}/><div><strong>{metricNames[check.id] || check.id}</strong><p>{statusLabel(check.status)}</p></div></div>)}</div>
      <DataHelp label="机器指标与覆盖范围">覆盖 Runtime 进程可见的机器与根目录挂载卷；其他机器和挂载卷需在云监控查看。
        负载可能包含 I/O 等待，不是 CPU 使用率。Swap 高占用本身不能证明当前内存不足。</DataHelp>
    </section>
    <section className="admin-section"><div className="section-heading"><h3>服务检查</h3><span>{data.legacy ? "Runtime 当前检查" : "公开健康接口与只读检查"}</span></div>
      <div className="data-grid"><div className="grid-scroll" role="region" aria-label="服务检查表格，可横向滚动" tabIndex={0}>
        <Table aria-label="服务检查" className="operations-table"><TableHeader><TableRow>
        <TableHead className="service-column">服务</TableHead><TableHead className="status-column">状态</TableHead><TableHead className="scope-column">检查范围</TableHead><TableHead className="latency-column">响应耗时</TableHead><TableHead className="time-column">检查时间</TableHead>
      </TableRow></TableHeader><TableBody>
        <TableRow><TableCell>Runtime / PostgreSQL</TableCell><TableCell><Status value={serviceStatus} label={statusLabel(serviceStatus)}/></TableCell>
          <TableCell className="muted">进程与数据库只读查询</TableCell><TableCell className="numeric">{finite(health.database?.latencyMs) ? `${health.database.latencyMs} ms` : "—"}</TableCell>
          <TableCell className="muted">{formatTime(health.database?.sampledAt ?? health.generatedAt)}</TableCell></TableRow>
        {data.services.data.map((service: any) => <TableRow key={service.id}><TableCell>{service.name}</TableCell>
          <TableCell><Status value={service.status} label={service.status === "ok" ? "可用" : service.status === "not_configured" ? "未配置" : "检查未通过"}/></TableCell>
          <TableCell className="muted">{service.checkType === "discovery" ? "身份发现接口" : service.checkType === "liveness" ? "服务存活接口" : "未提供"}</TableCell>
          <TableCell className="numeric">{finite(service.latencyMs) ? `${service.latencyMs} ms` : "—"}</TableCell><TableCell className="muted">{formatTime(service.checkedAt)}</TableCell></TableRow>)}
      </TableBody></Table></div></div>
      <DataHelp label="服务检查范围">存活检查不能保证所有业务读写正常；身份发现接口不代替完整登录验证。未配置的服务不计为正常。</DataHelp>
    </section>
    {data.legacy ? <Notice title="更多服务检查与采样历史尚未接入">
      <a href="https://status.zioon.tech" target="_blank" rel="noopener noreferrer">查看公开服务状态</a>
    </Notice> : <div className="operations-columns">
    <section className="admin-section surface-panel"><div className="section-heading"><h3>最近检查记录</h3><span>{data.history.length} 次采样</span></div>
      {data.history.length ? <>
        <div className="check-timeline" aria-label="最近检查状态">{data.history.map((sample: any) =>
          <span key={sample.checkedAt} className={`sample-bar ${sample.status}`} title={`${formatTime(sample.checkedAt)} · ${statusLabel(sample.status)}`}/>)}</div>
        <div className="timeline-labels"><span>最早 {formatTime(data.history[0].checkedAt)}</span><span>最新 {formatTime(data.history[data.history.length - 1].checkedAt)}</span></div>
        <DataHelp label="查看最近 5 次采样与记录说明">
        <div className="grid-scroll" role="region" aria-label="最近健康采样表格，可横向滚动" tabIndex={0}><Table aria-label="最近健康采样" className="operations-table"><TableHeader><TableRow>
          <TableHead>检查时间</TableHead><TableHead>平台状态</TableHead><TableHead>可用内存</TableHead><TableHead>磁盘可用</TableHead><TableHead>负载 / 核数</TableHead>
        </TableRow></TableHeader><TableBody>{data.history.slice(-5).reverse().map((sample: any) => <TableRow key={sample.checkedAt}>
          <TableCell>{formatTime(sample.checkedAt)}</TableCell><TableCell><Status value={sample.status} label={statusLabel(sample.status)}/></TableCell>
          <TableCell>{bytes(sample.availableMemoryBytes)}</TableCell><TableCell>{bytes(sample.availableDiskBytes)}</TableCell>
          <TableCell>{finite(sample.loadRatio) ? sample.loadRatio.toFixed(2) : "—"}</TableCell></TableRow>)}</TableBody></Table></div>
        <p>按页面访问采样，只保留进程内最近 2 小时、最多 120 条；无人查看时有空档，进程重启后清空。连续历史与告警由外部监控负责。</p></DataHelp>
      </> : <p className="scope-note">暂无检查记录。打开页面后开始按需采样。</p>}
      <p className="table-note">按访问采样，记录可能有空档。</p>
    </section>
    <section className="admin-section surface-panel monitor-panel"><div className="section-heading"><h3>持续监控与告警</h3>
      <Status value="unknown" label="启用状态待确认"/></div>
      <p>页面关闭后的服务探测与机器告警，由外部监控持续执行。</p>
      <p className="table-note">当前页面不能确认生产告警是否已启用。外部探测与通知接收配置需上线时接入；云监控链接仅提供入口。</p>
      {data.cloudMonitorUrl && <Button variant="outline" size="sm" asChild><a href={data.cloudMonitorUrl} target="_blank" rel="noopener noreferrer">打开云监控 <ArrowUpRight size={13}/></a></Button>}
    </section></div>}
  </>;
}
