import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useTable } from "@refinedev/core";
import { flexRender, getCoreRowModel, useReactTable, type Cell, type ColumnDef, type SortingState } from "@tanstack/react-table";
import { Search, X, ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, CalendarDays, Inbox, Loader2 } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { addDays, format, startOfDay } from "date-fns";
import { zhCN } from "date-fns/locale";
import { QueryError, formatTime } from "./shell";
import { routeUnavailable, type Row } from "./providers";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/ui/table";
import { Skeleton } from "./components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "./components/ui/sheet";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Calendar } from "./components/ui/calendar";
import { Choice, CopyId, DetailList, DataHelp, Notice } from "./components/admin-ui";
import { Status, statusNames } from "./components/status";
import { RunDetails } from "./run-details";
export { Status, statusNames } from "./components/status";

const text = (value: any) => value === null || value === undefined || value === "" ? "—" : String(value);
export const sourceNames: Record<string, string> = { unknown: "来源未知", direct: "直接注册", memory: "Memory", workbench: "Workbench", adc: "ADC" };
export const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;
const actionNames: Record<string, string> = { "platform.role_changed": "管理员权限变更", "platform.incident_updated": "事件与维护更新" };
const roleLabel = (role: string | null) => role === null ? "无平台权限" : ({ owner: "平台负责人", operator: "运营管理员", viewer: "只读管理员" }[role] || role);
const auditChange = (details: any) => typeof details?.after === "string" || details?.after === null && typeof details?.before === "string"
  ? `${roleLabel(details.before)} → ${roleLabel(details.after)}` : details?.after?.title ? `${details.after.title} · ${statusNames[details.after.status] || details.after.status}` : "查看详情";
export const Id = CopyId;
export type DataColumn = { key: string; title: string; width?: number; sorter?: boolean; render?: (value: any, row: Row) => ReactNode };
const column = (key: string, title: string, width = 170, sorter = false): DataColumn => ({
  key, title, width, sorter, render: value => key.endsWith("_at") || key.endsWith("At") ? formatTime(value)
    : key === "status" ? <Status value={value}/> : key.endsWith("_id") || key === "id" ? <Id value={value}/> : text(value),
});
const summaries: Record<string, string> = {
  accounts: "进入过 Runtime 的账户，包含历史身份。",
  workspaces: "账户云端工作区的开通状态与最近更新时间。",
  runs: "任务运行元数据，可按运行 ID、空间或状态查询。",
  audit: "平台权限及公开事件的变更记录。",
};
const recordColumns: Record<string, DataColumn[]> = {
  accounts: [column("name", "名称", 160, true), column("email", "邮箱", 230, true), column("status", "状态", 90),
    column("workspace_count", "协作空间", 100), column("id", "Runtime 账户 ID", 220), column("created_at", "创建时间", 185, true)],
  workspaces: [column("account_id", "账户 ID", 220), column("workspace_id", "工作区 ID", 220),
    column("status", "开通状态", 115, true), column("error_code", "错误码", 220), column("attempts", "尝试次数", 100),
    column("updated_at", "更新时间", 185, true)],
  runs: [column("run_id", "运行 ID", 240), column("status", "状态", 110, true), column("space_id", "空间 ID", 240),
    column("created_at", "开始时间", 185), column("updated_at", "更新时间", 185, true)],
  audit: [{ ...column("action", "操作", 200), render: value => actionNames[value] || value },
    { key: "actor_name", title: "操作者", width: 160, render: (value, row) => value || <Id value={row.actor_id}/> },
    { key: "details", title: "变更", width: 280, render: auditChange },
    { key: "target_name", title: "对象", width: 180, render: (value, row) => value || <Id value={row.target_id}/> },
    column("created_at", "时间", 185, true)],
};
const detailNames: Record<string, string> = { id: "ID", name: "名称", email: "邮箱", status: "状态",
  workspace_count: "协作空间数", created_at: "创建时间", updated_at: "更新时间", run_id: "运行 ID",
  space_id: "空间 ID", workspace_id: "工作区 ID", account_id: "账户 ID", attempts: "尝试次数",
  error_code: "错误码", action: "操作", actor_id: "操作者 ID", target_id: "对象 ID", sequence: "记录序号",
  platform_role: "平台权限", role_revision: "权限版本", details: "变更详情", actor_name: "操作者名称", target_name: "对象名称" };
export function RecordDetails({ row, onClose, directory = false }: { row: Row | null; onClose: () => void; directory?: boolean }) {
  return <Sheet open={!!row} onOpenChange={open => { if (!open) onClose(); }}>
    <SheetContent className="detail-sheet"><SheetHeader><SheetTitle>{directory ? "统一账户详情" : "记录详情"}</SheetTitle>
      <SheetDescription>{row?.name || row?.email || "查看账户、状态与记录信息"}</SheetDescription></SheetHeader>
      <div className="sheet-body">{row && (directory ? <>
        <DetailList items={[
          { label: "名称", value: row.name }, { label: "邮箱", value: row.email },
          { label: "邮箱验证", value: row.emailVerified ? "已验证" : "未验证" },
          { label: "统一账户 ID", value: <Id value={row.id}/> }, { label: "注册时间", value: formatTime(row.createdAt) },
          { label: "首次注册来源", value: sourceNames[row.registrationSource] || "来源未知" },
          { label: "更新时间", value: formatTime(row.updatedAt) },
          { label: "Runtime 账户", value: row.runtime ? <Id value={row.runtime.accountId}/> : "未关联" },
          { label: "Runtime 协作空间", value: row.runtime?.workspaceCount ?? "—" },
          { label: "ADC 自有有效设备", value: row.adc.ownedDeviceCount },
        ]}/>
        <p className="detail-note">注册来源仅在首次注册时记录，历史账户来源未知。设备数不包含共享设备。</p>
      </> : <DetailList items={Object.entries(row).filter(([key]) => detailNames[key]).map(([key, value]) => ({
        label: detailNames[key], value: key.endsWith("_at") ? formatTime(value)
          : key.endsWith("_id") || key === "id" ? <Id value={value}/> : key === "status" ? <Status value={value}/>
            : typeof value === "object" && value !== null ? <pre className="detail-json">{JSON.stringify(value, null, 2)}</pre> : text(value)
      }))}/>)}</div>
    </SheetContent>
  </Sheet>;
}
export function useManagedTable(resource: string) {
  return useTable<Row>({ resource, syncWithLocation: true, pagination: { pageSize: 25 },
    queryOptions: { retry: false }, errorNotification: false });
}
type ManagedTable = ReturnType<typeof useManagedTable>;
export function DataTable({ table, columns, label = "记录", empty = "没有匹配的记录" }: {
  table: ManagedTable; columns: DataColumn[]; label?: string; empty?: string;
}) {
  const definitions = useMemo<ColumnDef<Row>[]>(() => columns.map(column => ({
    id: column.key, accessorKey: column.key, header: column.title || "操作", size: column.width || 170,
    enableSorting: !!column.sorter,
  })), [columns]);
  const renderCell = (cell: Cell<Row, unknown>) => {
    const render = columns.find(column => column.key === cell.column.id)?.render;
    return render ? render(cell.getValue(), cell.row.original) : text(cell.getValue());
  };
  const sorting: SortingState = table.sorters.map(sort => ({ id: sort.field, desc: sort.order === "desc" }));
  const grid = useReactTable({ columns: definitions, data: table.result.data, getCoreRowModel: getCoreRowModel(),
    getRowId: row => row.id, manualPagination: true, manualSorting: true, enableMultiSort: false,
    rowCount: table.result.total || 0, state: { sorting, pagination: { pageIndex: table.currentPage - 1, pageSize: table.pageSize } },
    onSortingChange: update => {
      const next = typeof update === "function" ? update(sorting) : update;
      table.setSorters(next.map(sort => ({ field: sort.id, order: sort.desc ? "desc" : "asc" }))); table.setCurrentPage(1);
    } });
  const pageCount = Math.max(1, table.pageCount), loading = table.tableQuery.isLoading;
  return <div className="data-grid" aria-busy={table.tableQuery.isFetching}>
    <div className="grid-scroll" role="region" aria-label={`${label}表格，可横向滚动`} tabIndex={0}>
      <Table style={{ minWidth: grid.getTotalSize() }} aria-label={label}>
        <TableHeader>{grid.getHeaderGroups().map(group => <TableRow key={group.id}>{group.headers.map(header =>
          <TableHead key={header.id} style={{ width: header.getSize() }} aria-sort={header.column.getIsSorted() === "asc" ? "ascending"
            : header.column.getIsSorted() === "desc" ? "descending" : header.column.getCanSort() ? "none" : undefined}
            className={header.id === "detail" ? "action-cell" : ""}>
            {header.column.getCanSort() ? <button className="sort-button" onClick={header.column.getToggleSortingHandler()}>
              {flexRender(header.column.columnDef.header, header.getContext())}
              {header.column.getIsSorted() === "asc" ? <ArrowUp size={13}/> : header.column.getIsSorted() === "desc" ? <ArrowDown size={13}/> : <ArrowUpDown size={12}/>}
            </button> : <span className={header.id === "detail" ? "sr-only" : undefined}>{flexRender(header.column.columnDef.header, header.getContext())}</span>}
          </TableHead>)}</TableRow>)}</TableHeader>
        <TableBody>{loading ? Array.from({ length: 5 }, (_, i) => <TableRow key={i}>{columns.map(column =>
          <TableCell key={column.key}><Skeleton className="h-4 w-3/4"/></TableCell>)}</TableRow>) : grid.getRowModel().rows.length
          ? grid.getRowModel().rows.map(row => <TableRow key={row.id}>{row.getVisibleCells().map(cell =>
            <TableCell key={cell.id} className={cell.column.id === "detail" ? "action-cell" : ""}>
              {renderCell(cell)}</TableCell>)}</TableRow>)
          : <TableRow><TableCell colSpan={columns.length}><div className="empty-state"><Inbox size={24} strokeWidth={1.4}/>
            <strong>{table.tableQuery.error ? "查询未完成" : empty}</strong><span>{table.tableQuery.error ? "重试后重新读取数据" : "尝试调整搜索或筛选条件"}</span></div></TableCell></TableRow>}
        </TableBody>
      </Table>
    </div>
    <div className="table-pagination"><span aria-live="polite">{table.result.total === undefined ? "正在读取"
      : table.tableQuery.data?.legacy && table.tableQuery.data.limit
        ? `最近 ${table.tableQuery.data.limit} 条记录内匹配 ${table.result.total} 条`
        : `共 ${table.result.total} 条`}
      {table.tableQuery.isFetching && !loading && <Loader2 size={12} className="animate-spin"/>}</span>
      <div className="pagination-controls"><Choice label="每页条数" value={String(table.pageSize)} onChange={value => {
        table.setPageSize(Number(value)); table.setCurrentPage(1);
      }} options={[10, 25, 50, 100].map(value => ({ value: String(value), label: `${value} 条 / 页` }))}/>
        <span className="page-counter">{table.currentPage} / {pageCount}</span>
        <Button variant="outline" size="icon" aria-label="上一页" disabled={table.currentPage <= 1 || loading}
          onClick={() => table.setCurrentPage(page => page - 1)}><ChevronLeft size={15}/></Button>
        <Button variant="outline" size="icon" aria-label="下一页" disabled={table.currentPage >= pageCount || loading}
          onClick={() => table.setCurrentPage(page => page + 1)}><ChevronRight size={15}/></Button>
      </div>
    </div>
  </div>;
}
export function setFilter(table: ManagedTable, field: string, value: any) {
  table.setFilters(previous => [...previous.filter(item => !("field" in item) || item.field !== field),
    { field, operator: field === "q" ? "contains" : "eq", value }]); table.setCurrentPage(1);
}
export function TableSearch({ table, placeholder = "搜索名称、邮箱或 ID", extra, filters }: {
  table: ManagedTable; placeholder?: string; extra?: ReactNode; filters?: ReactNode;
}) {
  const filter = table.filters.find(item => "field" in item && item.field === "q") as { value?: string } | undefined;
  const [input, setInput] = useState(filter?.value ?? "");
  useEffect(() => { setInput(filter?.value ?? ""); }, [filter?.value]);
  return <div className="table-toolbar"><form className="table-search" onSubmit={event => { event.preventDefault(); setFilter(table, "q", input.trim()); }}>
    <Search size={15}/><Input aria-label="搜索记录" value={input} maxLength={200} placeholder={placeholder}
      onChange={event => { setInput(event.target.value); if (!event.target.value) setFilter(table, "q", ""); }}/>
    {input && <Button type="button" variant="ghost" size="icon" aria-label="清空搜索" onClick={() => { setInput(""); setFilter(table, "q", ""); }}><X size={13}/></Button>}
    <Button type="submit" variant="ghost" size="sm" aria-label="提交搜索">搜索</Button>
  </form>{filters}{extra && <div className="toolbar-actions">{extra}</div>}</div>;
}
export function TableFilters({ table, resource }: { table: ManagedTable; resource: string }) {
  const value = (field: string): any => table.filters.find(item => "field" in item && item.field === field)?.value;
  const statuses: Record<string, string[]> = { accounts: ["active", "disabled"], workspaces: ["pending", "provisioning", "ready", "failed"],
    runs: ["queued", "running", "waiting", "completed", "failed", "aborted", "interrupted"],
    incidents: ["investigating", "identified", "monitoring", "resolved", "maintenance"] };
  const dateValue = (raw: any) => raw === undefined || raw === "" || !Number.isFinite(Number(raw)) ? undefined : new Date(Number(raw));
  const from = dateValue(value("from")), exclusiveTo = dateValue(value("to")), to = exclusiveTo ? addDays(exclusiveTo, -1) : undefined;
  const dateLabel = from ? `${format(from, "yyyy/MM/dd")}${to ? ` – ${format(to, "yyyy/MM/dd")}` : " 起"}` : "日期范围";
  return <div className="record-filters">
    {resource === "account-directory" ? <>
      <Choice label="注册来源" value={value("source") || "all"} onChange={value => setFilter(table, "source", value === "all" ? "" : value)}
        options={[{ value: "all", label: "全部注册来源" }, ...Object.entries(sourceNames).map(([value, label]) => ({ value, label }))]}/>
      <Choice label="邮箱验证" value={value("verified") || "all"} onChange={value => setFilter(table, "verified", value === "all" ? "" : value)}
        options={[{ value: "all", label: "全部邮箱状态" }, { value: "true", label: "已验证" }, { value: "false", label: "未验证" }]}/>
    </> : statuses[resource] && <Choice label="记录状态" value={value("status") || "all"} onChange={value => setFilter(table, "status", value === "all" ? "" : value)}
      options={[{ value: "all", label: "全部状态" }, ...statuses[resource].map(value => ({ value, label: statusNames[value] }))]}/>}
    <Popover><PopoverTrigger asChild><Button variant="outline" aria-label="日期范围"><CalendarDays size={14}/>{dateLabel}</Button></PopoverTrigger>
      <PopoverContent className="date-popover" align="start"><p>按{resource === "account-directory" ? "注册" : resource === "accounts" ? "创建" : resource === "audit" ? "操作" : "更新"}日期筛选</p>
        <Calendar mode="range" locale={zhCN} selected={from ? { from, to } : undefined} defaultMonth={from}
          onSelect={dates => { table.setFilters(previous => [...previous.filter(item => !("field" in item) || !["from", "to"].includes(item.field)),
            { field: "from", operator: "eq", value: dates?.from ? startOfDay(dates.from).valueOf() : "" },
            { field: "to", operator: "eq", value: dates?.to ? startOfDay(addDays(dates.to, 1)).valueOf() : "" }]); table.setCurrentPage(1); }}/>
      </PopoverContent></Popover>
    {table.filters.some(item => "field" in item && item.value !== "" && item.value !== undefined && item.value !== null) &&
      <Button variant="ghost" onClick={() => { table.setFilters([], "replace"); table.setCurrentPage(1); }}><X size={13}/>清除筛选</Button>}
  </div>;
}
export function Records({ resource }: { resource: string }) {
  const table = useManagedTable(resource), [selected, setSelected] = useState<Row | null>(null);
  return <>
    {resource === "accounts" && <p className="scope-note">进入过 Runtime 的账户，包含历史身份；人数不代表全平台注册人数。</p>}
    <TableSearch table={table} placeholder={resource === "audit" ? "搜索操作、操作者或对象 ID" : resource === "runs" ? "搜索运行 ID、空间或状态" : undefined}
      filters={<TableFilters table={table} resource={resource}/>}/>
    <QueryError error={table.tableQuery.error} retry={() => void table.tableQuery.refetch()}/>
    <DataTable table={table} label={summaries[resource]} columns={[...recordColumns[resource],
      { title: "", key: "detail", width: 80, render: (_, row) => <Button variant="ghost" size="sm" onClick={() => setSelected(row)}>详情</Button> }]}/>
    {resource === "runs" && !table.tableQuery.data?.legacy ? <RunDetails row={selected} onClose={() => setSelected(null)}/>
      : <RecordDetails row={selected} onClose={() => setSelected(null)}/>}
  </>;
}
function Directory() {
  const table = useManagedTable("account-directory"), [selected, setSelected] = useState<Row | null>(null);
  const columns: DataColumn[] = [
    column("name", "名称", 160, true), column("email", "邮箱", 220, true),
    { key: "registrationSource", title: "首次注册来源", width: 125, render: value => <span className="source-label">{sourceNames[value] || "来源未知"}</span> },
    { key: "emailVerified", title: "邮箱验证", width: 100, render: value => <span className={value ? "" : "muted"}>{value ? "已验证" : "未验证"}</span> },
    { key: "runtime", title: "Workbench / Runtime", width: 165, render: value => value ? <Status value={value.status}/> : <span className="muted">未关联</span> },
    { key: "adc", title: "ADC 自有设备", width: 120, render: value => <span className="numeric">{value.ownedDeviceCount}</span> },
    column("createdAt", "注册时间", 185, true),
    { title: "", key: "detail", width: 80, render: (_, row) => <Button variant="ghost" size="sm" onClick={() => setSelected(row)}>详情</Button> }
  ];
  if (routeUnavailable(table.tableQuery.error) || table.tableQuery.error?.name === "account_directory_not_configured") {
    return <Notice title="统一注册目录尚未接入"><Link to="/accounts?scope=runtime">查看现有 Runtime 账户</Link></Notice>;
  }
  return <>
    <TableSearch table={table} filters={<TableFilters table={table} resource="account-directory"/>}/>
    <QueryError error={table.tableQuery.error} retry={() => void table.tableQuery.refetch()}/>
    <DataTable table={table} columns={columns} label="统一账户目录" empty="没有匹配的账户"/>
    <DataHelp label="账户与注册来源说明">首次注册入口与各产品开通情况分别展示。历史账户来源未知，注册入口不代表当前产品使用情况。</DataHelp>
    <RecordDetails directory row={selected} onClose={() => setSelected(null)}/>
  </>;
}
export function Accounts() {
  const [params, setParams] = useSearchParams(), runtime = params.get("scope") === "runtime";
  return <><Tabs value={runtime ? "runtime" : "registered"} onValueChange={key => setParams(key === "runtime" ? { scope: "runtime" } : {})}>
    <TabsList variant="line" className="account-tabs"><TabsTrigger value="registered">全平台注册账户</TabsTrigger>
      <TabsTrigger value="runtime">Runtime 账户（含历史）</TabsTrigger></TabsList></Tabs>
    {runtime ? <Records key="runtime" resource="accounts"/> : <Directory key="registered"/>}</>;
}
