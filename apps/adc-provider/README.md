# Zioon ADC device Provider（候选版）

设备端 Provider 复用既有 ExtensionHost，作为 ADC Node 管理的本地 stdio MCP 进程运行。没有通用 HTTP 转发。源代码插件、MCP、模型流、用量通知、Skills 准备、个人安装目录编辑和开发快照分别是有限操作。

构建要求 Node 22.18+。设备执行模块位于 `packages/device-runtime`，构建不再需要 ADC 或旧 Connector 源码：

```sh
node scripts/build-adc-provider.mjs
```

构建器在全新目录内按 lockfile 安装 worker 依赖，生成独立 ZIP、SHA256 文件及 `.migration-build/adc-provider-package.json` 收据。所有运行依赖和依赖许可证均在 ZIP 内，设备无需 npm install。通过候选版公开 CLI 安装：

```sh
adc-node mcp install /absolute/path/to/zioon-provider.zip --sha256 <收据中的完整SHA256>
adc-node mcp list
adc-node mcp versions zioon-preview
adc-node mcp rollback zioon-preview
```

新安装使用 `--stdio` 启动，直接检查 ADC 验证并注入的当前授权目录；无需另写 `roots.json`。旧 `--roots-manifest` 参数只作收窄范围的兼容选项。可执行 Provider 能力需明确加入 ADC Agent grant；需包含 task.status/result/wait/cancel 才能等待和取消，不能由旧工具授权自动获得。

ADC 按摘要保存版本，并在发现有效 MCP 工具后切换配置。准备或启动检查失败时原配置不变；版本切换只重建该 Provider。已进入该 Provider 的任务会取消，调用方需按新代次重建宿主；其他 Provider、原生文件命令与终端不随它重启。SHA256 确认包内容，不能替代发布者身份验证；此版本只接受设备所有者本地 CLI 安装，尚未开放远端自动安装。

在 Zioon 的连接列表选登记后的 ADC 工作区，为安装选择原有设备字段和目录。内部设备引用为 `adc:<resourceBindingId>`，实际 Node/root 从登记记录解析。Run 已选其他资源时拒绝混用。操作不自动回退到 Connector。

`adc-v1` 上下文来自 Node 验证后的调用身份和有效目录，覆盖同名模型参数。宿主的状态、数据和回执同时按 ADC actor 与 Zioon 用户隔离。Provider 重启产生新的资源代次；旧 hostEpoch 不能重附着。取消/撤权仍由宿主 lease/watchdog 兜底。

开发 CLI 的原有 start/build/stop 接口可选 ADC 登记设备。源文件在设备读取并作完整依赖图、大小和版本检查；成功构建送入 Runtime 现有 immutable build 服务。Workbench 定期检查 ADC 源摘要，有变化才发布新一代并热更新，离线时保留上一代。watcher 最多 16 个，空闲 5 分钟关闭；Provider 退出关闭全部 watcher/worker。

目前验证环境为 macOS、实际 ADC HTTP/Node/stdio Provider、独立 PostgreSQL schema和隔离登录 fixture。原生终端已有真实 OAuth 验证；Linux、Windows、SSH 与生产消费者排空仍须后续验收。本目录不是生产发布许可。
