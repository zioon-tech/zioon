import { Suspense, useEffect, useState } from "react";
import { useInvalidate, useLogout, useOne } from "@refinedev/core";
import { Activity, Users, Box, Play, ShieldCheck, History, Radio, LogOut, RefreshCw, ArrowUpRight, Menu, Search, ChevronDown, Loader2 } from "lucide-react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { authFailure, roleNames, type Operator } from "./providers";
import { WebsiteFiling } from "../../../packages/account-ui/src/WebsiteFiling";
import { Button } from "./components/ui/button";
import { Badge } from "./components/ui/badge";
import { Skeleton } from "./components/ui/skeleton";
import { Notice } from "./components/admin-ui";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem } from "./components/ui/dropdown-menu";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "./components/ui/sheet";
import { CommandDialog, CommandInput, CommandList, CommandEmpty, CommandGroup, CommandItem } from "./components/ui/command";
import { Tooltip, TooltipContent, TooltipTrigger } from "./components/ui/tooltip";

export const labels: Record<string, string> = { overview: "运行概览", accounts: "账户目录", workspaces: "云端工作区",
  runs: "任务运行", operations: "服务与机器", incidents: "事件与维护", roles: "管理员权限", audit: "操作记录" };
const descriptions: Record<string, string> = {
  overview: "平台运行、服务健康与需要处理的事项。",
  accounts: "统一注册目录与各产品的账户关联。",
  workspaces: "查看账户云端工作区的开通状态。",
  runs: "查看任务状态，按需调查失败原因与运行详情。",
  operations: "服务可用性与 Runtime 所在机器的资源状态。",
  incidents: "维护服务事件，保存后同步到公开状态页。",
  roles: "管理平台负责人、运营管理员与只读管理员。",
  audit: "查看平台权限和公开事件的变更记录。",
};
const icons: Record<string, typeof Activity> = { overview: Activity, accounts: Users, workspaces: Box,
  runs: Play, operations: Activity, incidents: Radio, roles: ShieldCheck, audit: History };
const groups = [{ label: "平台", keys: ["overview", "accounts"] }, { label: "运行", keys: ["operations", "workspaces", "runs", "incidents"] },
  { label: "管理", keys: ["roles", "audit"] }];
export function LoadingPage() {
  return <div className="loading-page" role="status" aria-label="正在读取数据">
    <Skeleton className="h-5 w-64"/><Skeleton className="h-10 w-80 max-w-full"/>
    {Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-12 w-full"/>)}</div>;
}
export function AccessGate({ checking = false }: { checking?: boolean }) {
  const state = checking ? "checking" : authFailure, logout = useLogout();
  return <main className="access-gate">
    <a className="brand" href="https://zioon.tech">Zioon <span>平台管理</span></a>
    <section>{state === "checking" ? <Loader2 size={32} className="animate-spin"/> : <ShieldCheck size={32} strokeWidth={1.5}/>}
      <h1>{state === "checking" ? "正在验证访问权限" : state === "denied" ? "此账户没有平台管理权限"
        : state === "unavailable" ? "管理服务暂时不可用" : "登录平台管理"}</h1>
      <p>{state === "denied" ? "平台管理员由负责人授权。个人账户和团队管理员权限不会授予平台访问权。" : "使用统一 Zioon 账户，登录后验证平台权限。"}</p>
      {state !== "checking" && <div className="button-row">
        {state === "login" ? <Button asChild><a href={`/api/auth/login?returnTo=${encodeURIComponent(location.pathname + location.search)}`}>使用 Zioon 登录 <ArrowUpRight size={15}/></a></Button>
          : <Button onClick={() => location.assign("/overview")}>重新检查</Button>}
        {state === "denied" && <Button variant="outline" disabled={logout.isPending} onClick={() => logout.mutate()}>退出并切换账户</Button>}
      </div>}</section>
    <footer className="admin-filing"><WebsiteFiling/></footer>
  </main>;
}
export function AdminShell() {
  const location = useLocation(), navigate = useNavigate(), invalidate = useInvalidate(), logout = useLogout();
  const [mobile, setMobile] = useState(false), [command, setCommand] = useState(false), [refreshing, setRefreshing] = useState(false);
  const me = useOne<Operator>({ resource: "me", id: "session", queryOptions: { refetchInterval: 15000, retry: false } });
  useEffect(() => {
    if (me.query.error?.statusCode === 401 || me.query.error?.statusCode === 403) navigate("/access", { replace: true });
  }, [me.query.error, navigate]);
  useEffect(() => { setMobile(false); }, [location.pathname]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault(); setCommand(value => !value);
    } };
    window.addEventListener("keydown", key); return () => window.removeEventListener("keydown", key);
  }, []);
  const operator = me.result, selected = location.pathname.split("/")[1] || "overview";
  const nav = <nav className="admin-nav" aria-label="管理导航">{groups.map(group => <div className="nav-group" key={group.label}>
    <p>{group.label}</p>{group.keys.map(key => { const Icon = icons[key]; return <Link to={`/${key}`} key={key}
      aria-current={key === selected ? "page" : undefined}><Icon size={16} strokeWidth={1.6}/><span>{labels[key]}</span></Link>; })}
  </div>)}</nav>;
  return <div className="admin-layout">
    <a href="#admin-main" className="skip-link">跳到主要内容</a>
    <header className="topbar">
      <div className="topbar-inner">
      <Button className="mobile-toggle" variant="ghost" size="icon" aria-label="打开管理导航" onClick={() => setMobile(true)}><Menu size={18}/></Button>
      <Link className="brand" to="/overview">Zioon</Link><span className="topbar-divider">/</span><span className="topbar-context">Admin</span>
      {operator?.preview && <Tooltip><TooltipTrigger asChild>
        <button className="preview-trigger" aria-label="本地预览说明"><Badge variant="outline" className="preview-badge">本地预览</Badge></button>
      </TooltipTrigger><TooltipContent>示例数据 · 修改仅影响本次本地预览</TooltipContent></Tooltip>}
      <div className="topbar-actions">
        <Button variant="outline" className="nav-search" aria-label="前往页面" onClick={() => setCommand(true)}><Search size={14}/><span>前往页面</span><kbd>⌘ K</kbd></Button>
        <a className="status-link" href="https://status.zioon.tech" target="_blank" rel="noreferrer">服务状态<ArrowUpRight size={14}/></a>
        <DropdownMenu><DropdownMenuTrigger asChild><Button variant="ghost" className="profile-trigger" aria-label="账户菜单">
          <span className="avatar">{operator?.user.name?.slice(0, 1) || "Z"}</span><ChevronDown size={12}/></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="profile-menu"><DropdownMenuLabel>
            <strong>{operator?.user.name || "管理员"}</strong><span>{operator?.user.email}</span>
            <span>{roleNames[operator?.role || "viewer"]}</span></DropdownMenuLabel><DropdownMenuSeparator/>
            <DropdownMenuItem disabled={logout.isPending} onSelect={() => logout.mutate()}><LogOut size={15}/>退出登录</DropdownMenuItem>
          </DropdownMenuContent></DropdownMenu>
      </div>
      </div>
    </header>
    <aside className="admin-sidebar">{nav}</aside>
    <main className="admin-content" id="admin-main" tabIndex={-1}>
      <header className="page-header"><div><h2>{labels[selected] || "平台管理"}</h2>
        <p className="page-description">{descriptions[selected]}</p></div>
        <Button variant="outline" disabled={refreshing} onClick={async () => {
          setRefreshing(true); try { await invalidate({ invalidates: ["all"] }); } finally { setRefreshing(false); }
        }}><RefreshCw size={14} className={refreshing ? "animate-spin" : ""}/>刷新数据</Button></header>
      {me.query.error && me.query.error.statusCode !== 401 && me.query.error.statusCode !== 403 &&
        <Notice tone="warning" title="访问权限暂时无法确认">恢复连接后将重新检查。</Notice>}
      <Suspense fallback={<LoadingPage/>}><Outlet/></Suspense>
      <footer className="admin-filing">{operator?.preview && <p className="preview-context">本地预览 · 示例数据与生产环境无关</p>}<WebsiteFiling/></footer>
    </main>
    <Sheet open={mobile} onOpenChange={setMobile}><SheetContent side="left" className="mobile-nav">
      <SheetHeader><SheetTitle>Zioon 平台管理</SheetTitle><SheetDescription>选择管理页面</SheetDescription></SheetHeader>{nav}</SheetContent></Sheet>
    <CommandDialog open={command} onOpenChange={setCommand} title="前往页面" description="搜索平台管理页面">
      <CommandInput placeholder="搜索页面…"/><CommandList><CommandEmpty>没有匹配的页面</CommandEmpty>
        <CommandGroup heading="平台管理">{Object.entries(labels).map(([key, label]) => { const Icon = icons[key];
          return <CommandItem key={key} value={`${label} ${key}`} onSelect={() => { navigate(`/${key}`); setCommand(false); }}>
            <Icon size={16}/>{label}</CommandItem>; })}</CommandGroup></CommandList>
    </CommandDialog>
  </div>;
}
export function QueryError({ error, retry }: { error: any; retry: () => void }) {
  return error ? <Notice tone="error" title={error.message || "数据暂时无法读取，请重试。"}
    action={<Button variant="outline" size="sm" onClick={retry}>重试</Button>}/> : null;
}
export function formatTime(value: any) {
  if (value === null || value === undefined || value === "") return "—";
  const date = new Date(typeof value === "number" || /^\d+$/.test(String(value)) ? Number(value) : value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("zh-CN", { hour12: false });
}
