import { useState } from "react";
import { useCreate, useOne, useUpdate, useInvalidate } from "@refinedev/core";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Plus } from "lucide-react";
import { type Operator, type Row } from "./providers";
import { DataTable, Status, statusNames, TableSearch, TableFilters, useManagedTable } from "./records";
import { QueryError, formatTime } from "./shell";
import { Button } from "./components/ui/button";
import { Input } from "./components/ui/input";
import { Textarea } from "./components/ui/textarea";
import { Checkbox } from "./components/ui/checkbox";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription, SheetFooter } from "./components/ui/sheet";
import { Choice, Confirm, Field } from "./components/admin-ui";
const components: Record<string, string> = { auth: "统一登录", runtime: "Runtime API", workbench: "Workbench",
  mobile: "Mobile", marketplace: "Marketplace", adc: "Device Cloud", memory: "Memory" };
const statuses = ["investigating", "identified", "monitoring", "resolved", "maintenance"] as const;
const schema = z.object({
  title: z.string().trim().min(1, "请填写标题").max(160, "标题最多 160 字"),
  message: z.string().trim().min(1, "请填写公开说明").max(3000, "说明最多 3000 字"),
  status: z.enum(statuses), impact: z.enum(["minor", "major", "maintenance"]),
  components: z.array(z.enum(["auth", "runtime", "workbench", "mobile", "marketplace", "adc", "memory"])).min(1, "至少选择一个服务"),
});
type Values = z.infer<typeof schema>;
export function Incidents() {
  const table = useManagedTable("incidents"), me = useOne<Operator>({ resource: "me", id: "session" });
  const [editing, setEditing] = useState<Row | null>(null), [pending, setPending] = useState<Values | null>(null), [failure, setFailure] = useState("");
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { title: "", message: "", status: "investigating", impact: "minor", components: ["runtime"] } });
  const create = useCreate(), update = useUpdate(), invalidate = useInvalidate();
  const busy = create.mutation.isPending || update.mutation.isPending;
  const canWrite = !me.query.error && ["owner", "operator"].includes(me.result?.role || ""), disabled = !canWrite || busy || !!pending;
  const open = (row?: Row) => {
    form.reset({ title: row?.title || "", message: row?.message || "", status: row?.status || "investigating",
      impact: row?.impact || "minor", components: row?.components || ["runtime"] });
    setEditing(row || { id: "", revision: 0 }); setPending(null); setFailure("");
  };
  const close = () => { if (!busy && !pending) setEditing(null); };
  const save = async () => {
    if (!editing || !pending || !canWrite || busy) return;
    setFailure("");
    try {
      const args = { resource: "incidents", values: { ...pending, revision: editing.revision }, errorNotification: false as const,
        successNotification: { message: "公开事件已保存", type: "success" as const } };
      if (editing.id) await update.mutateAsync({ ...args, id: editing.id, mutationMode: "pessimistic" });
      else await create.mutateAsync(args);
      await invalidate({ resource: "audit", invalidates: ["list"] });
      setEditing(null); setPending(null);
    } catch (error: any) { setFailure(error.message || "事件未能保存，请重试。"); }
  };
  const errors = form.formState.errors;
  return <>
    <TableSearch table={table} placeholder="搜索标题、说明或状态" filters={<TableFilters table={table} resource="incidents"/>}
      extra={canWrite && <Button onClick={() => open()}><Plus size={15}/>发布事件或维护</Button>}/>
    <QueryError error={table.tableQuery.error} retry={() => void table.tableQuery.refetch()}/>
    <DataTable table={table} label="事件与维护" columns={[
      { title: "事件", key: "title", sorter: true, width: 320, render: (value, row) => <div className="incident-summary"><strong>{value}</strong><p>{row.message}</p></div> },
      { title: "状态", key: "status", sorter: true, width: 115, render: value => <Status value={value}/> },
      { title: "影响服务", key: "components", width: 250, render: value => (value || []).map((key: string) => components[key] || key).join(" · ") },
      { title: "更新时间", key: "updatedAt", sorter: true, width: 185, render: formatTime },
      { title: "", key: "detail", width: 80, render: (_, row) => <Button variant="ghost" size="sm" onClick={() => open(row)}>{canWrite ? "更新" : "详情"}</Button> }
    ]}/>
    <Sheet open={!!editing} onOpenChange={value => { if (!value) close(); }}>
      <SheetContent className="detail-sheet" showCloseButton={!busy && !pending}>
        <SheetHeader><SheetTitle>{editing?.id ? canWrite ? "更新公开事件" : "公开事件详情" : "发布事件或维护"}</SheetTitle>
          <SheetDescription>标题、说明及影响服务将在状态页公开。</SheetDescription></SheetHeader>
        <form className="incident-form" onSubmit={form.handleSubmit(values => { if (canWrite && !busy && !pending) { setPending(values); setFailure(""); } })}>
          <div className="sheet-body admin-form">
            <Field label="标题" id="incident-title" error={errors.title?.message}><Input id="incident-title" maxLength={160} disabled={disabled}
              aria-invalid={!!errors.title} aria-describedby={errors.title ? "incident-title-error" : undefined} placeholder="例如：部分任务运行延迟" {...form.register("title")}/></Field>
            <Field label="公开说明" id="incident-message" error={errors.message?.message}><Textarea id="incident-message" rows={7} maxLength={3000} disabled={disabled}
              aria-invalid={!!errors.message} aria-describedby={errors.message ? "incident-message-error" : undefined} placeholder="说明影响范围、当前进展及后续安排" {...form.register("message")}/>
              <span className="field-count">{form.watch("message").length} / 3000</span></Field>
            <div className="form-columns"><Field label="状态" id="incident-status"><Controller name="status" control={form.control} render={({ field }) =>
              <Choice id="incident-status" label="事件状态" value={field.value} onChange={field.onChange} disabled={disabled} className="w-full"
                options={statuses.map(value => ({ value, label: statusNames[value] }))}/>}/></Field>
              <Field label="影响" id="incident-impact"><Controller name="impact" control={form.control} render={({ field }) =>
                <Choice id="incident-impact" label="事件影响" value={field.value} onChange={field.onChange} disabled={disabled} className="w-full"
                  options={[{ value: "minor", label: "部分功能受影响" }, { value: "major", label: "主要服务受影响" }, { value: "maintenance", label: "计划维护" }]}/>}/></Field></div>
            <Field label="影响服务" id="incident-components" error={errors.components?.message}>
              <Controller name="components" control={form.control} render={({ field }) =>
                <div className="component-options" id="incident-components" role="group" aria-label="影响服务" aria-describedby={errors.components ? "incident-components-error" : undefined}>
                  {Object.entries(components).map(([value, label]) => <label key={value}><Checkbox disabled={disabled}
                    checked={field.value.includes(value as Values["components"][number])} onCheckedChange={checked =>
                      field.onChange(checked ? [...field.value, value] : field.value.filter(item => item !== value))}/>{label}</label>)}
                </div>}/>
            </Field>
          </div>
          {canWrite && <SheetFooter className="sheet-actions"><Button type="button" variant="outline" disabled={busy || !!pending} onClick={close}>取消</Button>
            <Button type="submit" disabled={busy || !!pending}>检查并发布</Button></SheetFooter>}
        </form>
      </SheetContent>
    </Sheet>
    <Confirm open={!!pending && canWrite} title="确认发布到公开状态页" description={<>“{pending?.title}”及事件说明将对外公开。</>}
      action="保存并公开" busy={busy} error={failure} onCancel={() => { setPending(null); setFailure(""); }} onConfirm={() => void save()}/>
  </>;
}
