# ADC 资源执行与旧 Connector 排空

状态：候选实现，生产未启用。2026-11-26。

资源属于登录账户的用户上下文。客户端只能提交 `resourceBindingId`；Runtime 根据当前账户、ADC 授权、Node 公布的 root/path/platform 和连接代次生成不可变 target。后台任务还必须引用独立 Agent credential 委托。个人 OAuth、Owner PAT 和平台服务器资源不能借作后台身份。

## 路由与恢复

```mermaid
flowchart LR
  UI[Workbench / Mobile / CLI] --> A[账户授权与新任务准入]
  A --> R[登记资源与冻结 target]
  R --> T[ADC 工具 Provider]
  R --> E[ADC ExtensionHost Provider]
  T --> N[ADC Node]
  E --> N
  N --> F[文件 / 命令 / 插件 / Skills]
  T --> I[持久 invocation 对账]
  E --> I
  I --> S[原 Run store / transcript]
```

共享会话在发起者的 Runtime 解析资源和 OAuth，在原会话的 store 保存事件与回执，保留 principal/contentScope。工具卡片的文件观察保存 ADC binding 身份；没有对应人用 Workspace 时明确要求打开，不能读取本机同路径文件。

原工具 ID 派生稳定 ADC identity。提交响应丢失仅进入 unconfirmed，恢复查询原任务，不生成新 key。queued/running/approval 保持 Run waiting；最终回执经过身份、参数 hash、设备、权限复核后只进入 transcript 一次。取消通过公开 task 路由对账，停止 HTTP 等待不等于停止设备进程。

## 变更与排空

2026-11-27 起取消账户及资源的 off/tools/workspace/preferred 接入范围。已连接 ADC 的授权目录登记后即可用于文件、命令和终端，无需再开启 Workbench 权限。新 Run、每次计划任务 occurrence、新 Workspace 和开发 watcher 继续复核当前 ADC 授权、账户身份、连接代次及资源状态。

配置 revision 与 executionRevision 分离。修改标签或 draining 不改写已准入 target；disabled、从 disabled 恢复、授权/root/设备/连接代次变化使旧 target 失效。不得将旧 invocation 或 terminal ID 路由到另一个 Provider。

历史 `runtime_adc_rollout` 表仅保留数据库迁移兼容，不再读取、更新或用于准入；旧 off 记录不会阻止访问。相关 HTTP、CLI、SDK 和界面配置入口均移除。

Legacy 映射必须显式指定 node/resource/instance，不能由名称、IP 或目录推断。排空禁止新任务及新终端；已有持久 Run、终端输入、库存读取和清理仍须通过原授权。回到 active 仅重新开放准入，不恢复被撤销的授权。

退役要求库存、Run、后台计划、终端、Host/watcher 都有完整证据，并至少覆盖连续 24 小时观察，采样间隔不超过 60 秒。仍有定时消费者时不能由短窗口判定安全。当前旧 Host/watcher 没有完整公开生命周期清单，因此正式库存验证仍是退役门槛；候选不会删除旧路由。

## 传输边界

Tailscale 可作为部署时的网络连通方案，ADC 继续负责账户授权、资源能力、任务幂等/回执、审批与会话生命周期。业务代码使用 ADC SDK 和公开 API，不绑定特定网络产品。没有为此次替换另造 SSH 隧道或通用 HTTP 代理。

Memory 保持既有独立服务；Runtime 的插件数据和原会话存储保持原归属。迁移设备执行不把平台内部文件能力一并转到用户设备。

## 发布与兼容

使用日期编号 additive migration；回退保留新表。生产只使用审查合入后成功的 main CI 产物。当前线上 main 外补丁必须先完成实时 source/hash/ledger 对账，不能用工作树全量覆盖现网。未取得实机证据的平台保持 Legacy，旧 Node 不接收未知字段。
