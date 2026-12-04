import { useState, type ReactNode } from "react";
import { AlertCircle, Check, Copy, Info, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "./ui/button";
import { Label } from "./ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "./ui/alert-dialog";
import { cn } from "../lib/utils";

export function Notice({ title, children, action, tone = "info" }: {
  title: string; children?: ReactNode; action?: ReactNode; tone?: "info" | "error" | "warning";
}) {
  const Icon = tone === "info" ? Info : AlertCircle;
  return <div role={tone === "error" ? "alert" : "status"} className={cn("notice", `notice-${tone}`)}>
    <Icon size={16}/><div><strong>{title}</strong>{children && <div className="notice-description">{children}</div>}</div>{action}
  </div>;
}
export function Field({ label, id, error, children, hint }: {
  label: string; id: string; error?: string; hint?: string; children: ReactNode;
}) {
  return <div className="field"><Label htmlFor={id}>{label}</Label>{children}
    {error && <p className="field-error" id={`${id}-error`} role="alert">{error}</p>}
    {hint && <p className="field-hint">{hint}</p>}
  </div>;
}
export function Choice({ label, value, onChange, options, disabled, id, invalid, describedBy, className }: {
  label: string; value: string; onChange: (value: string) => void; options: { value: string; label: string; disabled?: boolean }[];
  disabled?: boolean; id?: string; invalid?: boolean; describedBy?: string; className?: string;
}) {
  return <Select value={value} onValueChange={onChange} disabled={disabled}>
    <SelectTrigger id={id} aria-label={label} aria-invalid={invalid} aria-describedby={describedBy} className={className}>
      <SelectValue placeholder={label}/>
    </SelectTrigger>
    <SelectContent position="popper" align="start">{options.map(option =>
      <SelectItem key={option.value} value={option.value} disabled={option.disabled}>{option.label}</SelectItem>)}</SelectContent>
  </Select>;
}
export function Confirm({ open, title, description, action, busy, error, onCancel, onConfirm }: {
  open: boolean; title: string; description: ReactNode; action: string; busy: boolean; error?: string;
  onCancel: () => void; onConfirm: () => void;
}) {
  return <AlertDialog open={open} onOpenChange={value => { if (!value && !busy) onCancel(); }}>
    <AlertDialogContent>
      <AlertDialogHeader><AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription asChild><div>{description}</div></AlertDialogDescription></AlertDialogHeader>
      {error && <Notice tone="error" title={error}/>}
      <AlertDialogFooter><AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
        <Button disabled={busy} onClick={onConfirm}>{busy && <Loader2 className="animate-spin" size={15}/>} {action}</Button></AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}
export function CopyId({ value }: { value: unknown }) {
  const [copied, setCopied] = useState(false);
  const text = value === null || value === undefined || value === "" ? "—" : String(value);
  return <span className="copy-id"><code title={text}>{text}</code>{text !== "—" &&
    <Button variant="ghost" size="icon" className="copy-button" aria-label={`复制 ID ${text}`} onClick={async () => {
      try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); }
      catch { toast.error("复制失败，请选中 ID 手动复制。"); }
    }}>{copied ? <Check size={13}/> : <Copy size={13}/>}</Button>}</span>;
}
export function DetailList({ items }: { items: { label: string; value: ReactNode }[] }) {
  return <dl className="detail-list">{items.map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl>;
}
export function DataHelp({ label, children }: { label: string; children: ReactNode }) {
  return <details className="data-help"><summary><Info size={14}/>{label}</summary>
    <div className="data-help-content">{children}</div></details>;
}
