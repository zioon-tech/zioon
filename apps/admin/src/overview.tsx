import { useOne } from "@refinedev/core";
import { ArrowUpRight, Check, AlertCircle } from "lucide-react";
import { Link } from "react-router-dom";
import { QueryError, formatTime, LoadingPage } from "./shell";
import { DetailList, Notice, DataHelp } from "./components/admin-ui";
import { Status } from "./components/status";
const checkNames: Record<string, string> = { database: "数据库", process: "Runtime 进程", load: "系统负载",
  "system-memory": "机器内存", "system-disk": "根目录磁盘", "device-nodes": "设备连接" };
export function Overview() {
  const { query, result: data } = useOne<any>({ resource: "overview", id: "current", queryOptions: { retry: false, refetchInterval: 60000, staleTime: 60000 } });
  if (query.error) return <QueryError error={query.error} retry={() => void query.refetch()}/>;
  if (!data) return <LoadingPage/>;
  if (!data.totals || !Array.isArray(data.health?.checks)) return <Notice tone="error" title="运行数据格式异常，请重试。"/>;
  const health = data.health;
  return <>
    <div className="metrics">{[
      ["全平台注册账户", data.registration?.total ?? "—", "/accounts", "统一登录服务"],
      ["Runtime 有效账户", data.totals.accounts, "/accounts?scope=runtime", "已进入 Runtime"],
      ["执行中任务", data.totals.running, "/runs?filters[0][field]=status&filters[0][operator]=eq&filters[0][value]=running", "当前运行"],
      ["24 小时失败任务", data.totals.failed_24h, `/runs?filters[0][field]=status&filters[0][operator]=eq&filters[0][value]=failed&filters[1][field]=from&filters[1][operator]=eq&filters[1][value]=${(data.generatedAt || Date.now()) - 86400000}`, "最近 24 小时"]
    ].map(([title, value, link, hint]) => <Link key={title} to={String(link)} className="metric"><span>{title}<ArrowUpRight size={14}/></span>
      <strong>{value ?? "—"}</strong><small>{hint}</small></Link>)}</div>
    <div className="data-meta"><span className="live-label"><span/>每 60 秒刷新</span>
      <DataHelp label="统计口径与采样时间">账户与空间总数最多缓存 5 分钟；运行状态最多缓存 60 秒。
      {data.samples?.totals && <> 总数采样：{formatTime(data.samples.totals.generatedAt)}。</>}
      {data.samples?.dynamic && <> 运行采样：{formatTime(data.samples.dynamic.generatedAt)}。</>}
      <DetailList items={[{ label: "协作空间", value: data.totals.workspaces }, { label: "Runtime 有效会话", value: data.totals.sessions },
        { label: "数据时间", value: formatTime(data.generatedAt) }]}/>
      </DataHelp></div>
    {(data.samples?.totals?.status === "unavailable" || data.samples?.dynamic?.status === "unavailable")
      && <Notice title="部分统计暂时不可用">服务与机器检查仍可查看，未知数值以 — 显示。</Notice>}
    {data.registration?.status !== "available" && <Notice title={!data.registration || data.registration.status === "not_configured" ? "统一注册目录尚未接入" : "统一注册目录暂时不可用"}>
      Runtime 账户数仅表示进入过 Runtime 的账户。</Notice>}
    <div className="overview-columns">
      <section className="admin-section surface-panel"><div className="section-heading"><h3>服务可用性</h3>
        <Link to="/operations">查看检查 <ArrowUpRight size={14}/></Link></div>
        <div className="service-checks">{data.services?.data?.length ? data.services.data.map((service: any) => <div key={service.id}>
          <div className="service-heading"><strong className="service-name">{service.name}</strong>
            <Status value={service.status} label={service.status === "ok" ? "可用" : service.status === "unavailable" ? "检查未通过" : "未配置"}/></div>
          <p className="service-message"><span>{service.id === "auth" ? "身份发现接口" : service.checkType === "liveness" ? "服务存活接口" : service.message}
            </span>{service.latencyMs !== undefined && <span className="numeric">{service.latencyMs} ms</span>}</p>
        </div>) : <p className="scope-note">暂无服务检查数据</p>}</div>
        <DataHelp label="服务检查范围">存活检查不能保证所有业务读写正常；统一登录的身份发现接口不代替完整登录验证。</DataHelp>
      </section>
    <section className="admin-section surface-panel"><div className="section-heading"><h3>需要处理</h3><span>异常与维护</span></div>
      <div className="attention-list">{[
        { title: "24 小时失败任务", value: data.totals.failed_24h, to: `/runs?filters[0][field]=status&filters[0][operator]=eq&filters[0][value]=failed&filters[1][field]=from&filters[1][operator]=eq&filters[1][value]=${(data.generatedAt || Date.now()) - 86400000}` },
        { title: "工作区开通失败", value: data.totals.workspace_failures, to: "/workspaces?filters[0][field]=status&filters[0][operator]=eq&filters[0][value]=failed" },
        { title: "未恢复事件或维护", value: data.totals.open_incidents, to: "/incidents" }
      ].map(item => <Link key={item.title} to={item.to}><span className="attention-icon">{item.value ? <AlertCircle size={16}/> : <Check size={16}/>}</span>
        <span>{item.title}</span><strong>{item.value ?? "—"}</strong><ArrowUpRight size={15}/></Link>)}</div>
    </section></div>
      <section className="admin-section surface-panel platform-summary"><div className="section-heading"><h3>平台健康</h3>
        <Status value={health.status} label={health.status === "ok" ? "正常" : health.status === "critical" ? "需立即处理" : "需关注"}/></div>
        <DetailList items={[
          { label: "Runtime 内存", value: health.process?.memory ? `${Math.round(health.process.memory.rss / 1048576)} MB` : "—" },
          { label: "数据库连接", value: `${health.database?.pool?.total ?? "—"} / ${health.database?.pool?.max ?? "—"}` },
          { label: "运行时间", value: health.uptimeSeconds === undefined ? "—" : `${Math.floor(health.uptimeSeconds / 60)} 分钟` },
        ]}/>
        <div className="health-checks compact-checks">{health.checks.map((check: any) => <div key={check.id}>
          <span className={`health-dot ${check.status}`}/><strong>{checkNames[check.id] || check.id}</strong>
          <span>{check.status === "ok" ? "正常" : check.status === "critical" ? "需立即处理" : "需关注"}</span></div>)}</div>
        <DataHelp label="检查详情"><div className="health-checks">{health.checks.map((check: any) => <div key={check.id}>
          <div><strong>{checkNames[check.id] || check.id}</strong><p>{check.message}</p></div></div>)}</div></DataHelp>
      </section>
  </>;
}
