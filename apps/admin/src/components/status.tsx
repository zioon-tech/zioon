import { Badge } from "./ui/badge";

export const statusNames: Record<string, string> = { active: "有效", disabled: "停用", ready: "就绪",
  running: "执行中", completed: "已完成", succeeded: "已完成", failed: "失败", cancelled: "已取消",
  pending: "待处理", provisioning: "开通中", investigating: "调查中", identified: "已定位",
  monitoring: "观察中", resolved: "已恢复", maintenance: "计划维护", queued: "排队中", waiting: "等待中",
  aborted: "已停止", interrupted: "已中断" };
export function Status({ value, label }: { value: string; label?: string }) {
  const tone = ["active", "ready", "completed", "succeeded", "resolved", "ok"].includes(value) ? "success"
    : ["failed", "disabled", "critical", "unavailable"].includes(value) ? "error"
      : ["running", "provisioning", "monitoring", "investigating", "identified", "warning"].includes(value) ? "attention" : "neutral";
  return <Badge variant="outline" className={`status status-${tone}`}><span/>{label || statusNames[value] || value || "—"}</Badge>;
}
