import { useEffect, useState } from "react";
import { useList, useOne, useUpdate, useInvalidate } from "@refinedev/core";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { type Operator, type Row, roleNames } from "./providers";
import { DataTable, Id, TableSearch, useManagedTable } from "./records";
import { QueryError, formatTime } from "./shell";
import { Button } from "./components/ui/button";
import { Badge } from "./components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "./components/ui/popover";
import { Command, CommandInput, CommandList, CommandEmpty, CommandItem } from "./components/ui/command";
import { Choice, Confirm, Field } from "./components/admin-ui";
const schema = z.object({ userId: z.string().min(1, "请选择账户"), role: z.enum(["owner", "operator", "viewer", "remove"]) });
type Values = z.infer<typeof schema>;
export function Roles() {
  const table = useManagedTable("roles"), me = useOne<Operator>({ resource: "me", id: "session" });
  const [editing, setEditing] = useState<Row | null>(null), [search, setSearch] = useState(""), [selected, setSelected] = useState<Row | null>(null);
  const [query, setQuery] = useState(""), [pending, setPending] = useState<Values | null>(null), [failure, setFailure] = useState(""), [picker, setPicker] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setQuery(search), 250); return () => clearTimeout(timer); }, [search]);
  const form = useForm<Values>({ resolver: zodResolver(schema), defaultValues: { userId: "", role: "viewer" } });
  const update = useUpdate(), invalidate = useInvalidate();
  const accounts = useList<Row>({ resource: "accounts", pagination: { pageSize: 25 },
    filters: [{ field: "q", operator: "contains", value: query }], queryOptions: { enabled: !!editing, retry: false }, errorNotification: false });
  const owner = !me.query.error && me.result?.role === "owner", busy = update.mutation.isPending;
  const open = (row: Row | null) => {
    setEditing(row || { id: "" }); setSelected(row); setSearch(""); setQuery(""); setPending(null); setFailure("");
    form.reset({ userId: row?.user_id || "", role: row?.role || "viewer" });
  };
  const close = () => { if (!busy && !pending) { setEditing(null); setSelected(null); setPicker(false); } };
  const save = async () => {
    if (!pending || !selected || !owner || busy) return;
    setFailure("");
    try {
      await update.mutateAsync({ resource: "roles", id: selected.user_id || selected.id,
        values: { role: pending.role === "remove" ? null : pending.role, revision: selected.revision ?? selected.role_revision ?? 0 },
        mutationMode: "pessimistic", errorNotification: false, successNotification: { message: "平台权限已更新", type: "success" } });
      await Promise.all(["accounts", "audit"].map(resource => invalidate({ resource, invalidates: ["list"] })));
      await invalidate({ resource: "me", invalidates: ["detail"] });
      setEditing(null); setSelected(null); setPending(null);
    } catch (error: any) { setFailure(error.message || "权限未能保存，请重试。"); }
  };
  const errors = form.formState.errors;
  return <>
    <TableSearch table={table} extra={owner && <Button onClick={() => open(null)}><Plus size={15}/>添加管理员</Button>}/>
    <QueryError error={table.tableQuery.error} retry={() => void table.tableQuery.refetch()}/>
    <DataTable table={table} label="管理员权限" columns={[
      { title: "名称", key: "name", sorter: true, width: 150 }, { title: "邮箱", key: "email", width: 220 },
      { title: "平台权限", key: "role", sorter: true, width: 150, render: value => <Badge variant="outline">{roleNames[value]}</Badge> },
      { title: "账户 ID", key: "user_id", width: 240, render: value => <Id value={value}/> },
      { title: "更新时间", key: "updated_at", sorter: true, width: 185, render: formatTime },
      { title: "", key: "detail", width: 80, render: (_, row) => owner && <Button variant="ghost" size="sm" onClick={() => open(row)}>编辑</Button> }
    ]}/>
    <p className="table-note">权限变更保留操作记录，平台始终需要至少一位负责人。</p>
    <Dialog open={!!editing && owner} onOpenChange={value => { if (!value) close(); }}>
      <DialogContent showCloseButton={!busy && !pending}><DialogHeader><DialogTitle>{editing?.id ? "编辑管理员权限" : "添加管理员"}</DialogTitle>
        <DialogDescription>选择账户并分配平台管理权限。</DialogDescription></DialogHeader>
        <form onSubmit={form.handleSubmit(values => { if (selected && owner && !busy && !pending) { setFailure(""); setPending(values); } })} className="admin-form">
          <Field label="账户" id="role-user" error={errors.userId?.message}>
            <Popover open={picker} onOpenChange={setPicker}><PopoverTrigger asChild><Button id="role-user" variant="outline" role="combobox"
              aria-expanded={picker} aria-label="选择管理员账户" aria-invalid={!!errors.userId} aria-describedby={errors.userId ? "role-user-error" : undefined}
              disabled={!!editing?.id || busy || !!pending} className="account-picker">
              <span>{selected ? `${selected.name || "未命名"} · ${selected.email || selected.id}` : "搜索并选择账户"}</span><ChevronsUpDown size={14}/>
            </Button></PopoverTrigger><PopoverContent className="account-options" align="start">
              <Command shouldFilter={false}><CommandInput placeholder="搜索名称、邮箱或 ID" value={search} onValueChange={setSearch}/>
                <CommandList><CommandEmpty>{accounts.query.isFetching ? "正在搜索账户…" : accounts.query.error ? "账户读取失败" : "没有匹配的账户"}</CommandEmpty>
                  {accounts.result.data.map(row => <CommandItem key={row.id} value={row.id} disabled={row.status !== "active"}
                    onSelect={() => { setSelected(row); form.setValue("userId", row.id, { shouldValidate: true }); setPicker(false); }}>
                    <div><strong>{row.name || "未命名"}</strong><span>{row.email || row.id}{row.status !== "active" ? " · 已停用" : ""}</span></div>
                    {selected?.id === row.id && <Check size={14}/>}</CommandItem>)}</CommandList>
              </Command>
            </PopoverContent></Popover>
          </Field>
          <QueryError error={accounts.query.error} retry={() => void accounts.query.refetch()}/>
          <Field label="平台权限" id="role-value" error={errors.role?.message}><Controller control={form.control} name="role" render={({ field }) =>
            <Choice label="平台权限" id="role-value" value={field.value} onChange={field.onChange} disabled={busy || !!pending}
              className="w-full" options={[...Object.entries(roleNames).map(([value, label]) => ({ value, label })),
                ...(selected?.role || selected?.platform_role ? [{ value: "remove", label: "撤销平台权限" }] : [])]}/>}/></Field>
          <p className="field-hint">仅可选择已进入 Runtime 的有效账户。保存前会再次确认变更。</p>
          <DialogFooter><Button type="button" variant="outline" disabled={busy || !!pending} onClick={close}>取消</Button>
            <Button type="submit" disabled={busy || !!pending}>检查并保存</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    <Confirm open={!!pending && owner} title={pending?.role === "remove" ? "撤销平台权限" : "确认修改平台权限"}
      description={<><strong>{selected?.name || selected?.email}</strong><p className="confirm-change">{roleNames[selected?.role || selected?.platform_role] || "无平台权限"} → {roleNames[pending?.role || ""] || "无平台权限"}</p></>}
      action="确认保存" busy={busy} error={failure} onCancel={() => { setPending(null); setFailure(""); }} onConfirm={() => void save()}/>
  </>;
}
