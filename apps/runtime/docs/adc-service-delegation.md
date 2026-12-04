# ADC 后台任务委托（候选版）

后台 Scheduler、项目自动推进和子 Agent 固定设备/目录。个人 OAuth 仅用于交互和资源登记；后台执行必须提供独立 Agent credential，不能回退使用个人登录。

先用 ADC 公开授权界面或 CLI 建立有限 Agent grant，再通过公开 credential 接口创建凭据。至少授权 `device.list`、实际文件/命令或 Zioon Provider 工具，以及 `task.status/result/wait/cancel`。Owner PAT 和个人 OAuth 均不能登记为后台凭据。候选 ADC `/api/v1/me` 返回经过服务端认证的 `credentialKind`；旧控制面缺少此字段时拒绝后台委托。

在已登录 Zioon 的账户上下文中请求：

```http
POST /v1/execution-resources/{resourceBindingId}/delegations
Content-Type: application/json

{"expectedRevision":1,"credential":"<通过保密输入提供的 Agent credential>"}
```

响应只含委托引用及冻结 target，不回传凭据。实际凭据保存在官方 ADC 插件的账户私有 namespace，普通 KV、导出和 Workbench snapshot 不可读；原 OAuth 状态不变。每次使用重新查询 ADC 公共身份并复核 actor、grant、account，ADC 本身核对有效权限。

CLI 可用 `resource delegate <binding-id> --credential-file <受保护文件> --revision <版本>` 登记；`resource list` 返回本人的委托摘要及 revoked/stale 状态，方便选择或撤销原引用。摘要不包含凭据，旧版本未登记摘要的委托仍可按原引用执行及撤销。新委托上限 128 份。

创建 Scheduler 时使用返回的 `target`，不再同时填写 `nodeId`：

```json
{
  "taskType":"command",
  "title":"每日设备检查",
  "command":"node scripts/check.mjs",
  "cwd":"/授权目录",
  "target":{"resourceBindingId":"erb_…","serviceDelegationId":"adg_…"},
  "schedule":{"kind":"daily","time":"09:00","timeZone":"Asia/Shanghai"}
}
```

HTTP admission 和 `schedulerManage` 解析引用并冻结完整设备/root/资源版本。Scheduler store 将 target 复制进每个 occurrence，worker 或 Runtime 重启不会读取面板新选择。文件根和命令限制仍由现有 profile/账户 policy 限制。ADC 的 queued/running/approval 状态等待同一 invocation；响应丢失不换 key，不写占位回执。取消查询原任务，再通过公开 task cancellation 请求停止。

`DELETE /v1/execution-resources/delegations/{serviceDelegationId}` 删除本地凭据并撤销使用。ADC grant/credential 也可在 ADC 撤销；修改目标或重新授权需要创建新委托。已有任务不会自动使用新凭据。项目自动推进的 `target` 与 policy 一起登记进持久 delegation，策略或目标改变后需再次明确委托；子 Agent 继承父 Run 的固定 target。

原有 Managed、Legacy 任务默认行为保留。ADC 任务由 Runtime service worker 执行，不能交给浏览器本地 Scheduler 执行器。真实 ADC 邮件登录/OAuth 和 macOS Node 已通过隔离验收；上线前仍需生产账户/平台试点与完整生产基线对账，本文不是发布许可。
