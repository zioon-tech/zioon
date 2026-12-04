import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { listExecutionResources } from "./api";
import { openMobileAdcWorkspace, type AdcWorkspaceMetadata } from "./adc-workspace";

export function AdcFileSourcePicker({ onOpened }: { onOpened: (value: AdcWorkspaceMetadata) => void }) {
  const resources = useQuery({ queryKey: ["execution-resources"], queryFn: listExecutionResources });
  const [id, setId] = useState("");
  const [mode, setMode] = useState<"read-only" | "read-write">("read-only");
  const opened = useMutation({ mutationFn: () => openMobileAdcWorkspace(id, mode), onSuccess: onOpened });
  const available = resources.data?.filter(value => value.state === "active") || [];
  if (!available.length) return null;
  return <div className="resource-picker">
    <label>ADC 工作区<select value={id} disabled={opened.isPending} onChange={event => setId(event.target.value)}>
      <option value="">选择目录</option>
      {available.map(value => <option key={value.id} value={value.id}>{value.label || value.rootPath}</option>)}
    </select></label>
    <label>访问方式<select value={mode} disabled={opened.isPending}
      onChange={event => setMode(event.target.value as typeof mode)}>
      <option value="read-only">浏览文件</option><option value="read-write">编辑与上传</option>
    </select></label>
    <button type="button" disabled={!id || opened.isPending} onClick={() => opened.mutate()}>
      {opened.isPending ? "等待 ADC 授权…" : "打开"}
    </button>
    {opened.isError ? <p role="alert">{opened.error.message}</p> : null}
  </div>;
}
