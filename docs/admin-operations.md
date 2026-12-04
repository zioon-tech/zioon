# Admin 服务与机器运维

后台按访问查询已有健康数据，不启动常驻采集任务，不写机器历史到业务数据库。概览与健康状态缓存 60 秒，账户/空间总数和统一目录总数缓存 5 分钟；同一进程合并并发刷新，每次 HTTP 请求仍检查登录与平台角色。多副本各自缓存，不能把这些缓存当作实时总数或全局监控存储。

Admin 数据库读取先等待连接最多 1500 ms，然后使用只读事务，每条语句最多 3000 ms。失败统计返回未知，服务与机器检查仍可用。所有列表都有参数与排序白名单；包含搜索、精确总数、深 OFFSET 仍有扫描成本。

`GET /v1/platform-admin/operations` 提供服务检查、Runtime 可见机器指标和最近访问采样。最多保留进程内 2 小时、120 条；进程重启清空，无人访问时出现空档。检查页面不能确认外部告警是否启用。可用 `ZIOON_ADMIN_CLOUD_MONITOR_URL` 提供现有云监控入口，只接受无查询参数、片段或凭据的 HTTPS URL。

`GET /v1/platform-admin/run-details?spaceId=...&runId=...&after=...` 按任务及空间查询，每次最多 50 条事件元数据。事件正文、提示词和工具结果不返回；错误仅返回固定分类。缺少耗时或 usage 显示未知，不能作为计费账单。

Memory 文件汇总接口已从候选实现移除。保留 Memory 的服务健康检查与首次注册来源；无需配置 Memory 管理统计凭据。

## 任务索引迁移

本地 50,000 条运行样本的执行计划确认全平台排序及失败统计需要两条索引。新数据库由 migration 025 建立。已有生产库应在上线前使用数据库维护连接执行以下语句，**不要放在事务中**：

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS runtime_runs_admin_updated
  ON runtime_runs(updated_at DESC,id DESC,space_id DESC);
CREATE INDEX CONCURRENTLY IF NOT EXISTS runtime_runs_admin_status
  ON runtime_runs(status,updated_at DESC) WHERE status IN ('running','failed');
```

核对 `pg_index.indisvalid`、`pg_get_indexdef` 及 `EXPLAIN` 后再启动新 Runtime，migration 025 会记录版本并复用既有索引。`IF NOT EXISTS` 不检查已有同名索引的定义或有效性。若并发创建失败留下无效索引，先按数据库维护流程处理后再重建；不要直接记录迁移已完成。

普通列表索引覆盖所有运行，部分状态索引仅覆盖 running/failed；新增索引会增加写入和磁盘成本。本地执行计划与耗时只说明查询路径，不代表生产负载结果。上线时仍需核对实际表规模、磁盘余量及业务延迟。

## 外部服务探测

`scripts/admin-health-probe.mjs` 为独立单次探测器。应由现有监控执行器或另一台机器定时执行，避免服务主机宕机同时失去探测能力。默认 dry-run，不发送通知。使用固定配置文件，最多 8 个公开目标、每请求 2500 ms、JSON 响应 64 KiB；不跟随重定向，不携带用户登录凭据。

示例配置保存为 `/etc/zioon-monitor/config.json`：

```json
{
  "failureThreshold": 3,
  "recoveryThreshold": 2,
  "targets": [
    {"id": "runtime", "url": "https://runtime.zioon.tech/health", "kind": "liveness"},
    {"id": "auth", "url": "https://auth.zioon.tech/.well-known/openid-configuration", "kind": "discovery"},
    {"id": "adc", "url": "https://adc.zioon.tech/health", "kind": "liveness"},
    {"id": "memory", "url": "https://memory.zioon.tech/health", "kind": "liveness"}
  ]
}
```

域名与端点需按实际生产入口核对；示例不是已部署配置。`http` 类型仅检查 HTTP 成功状态，适合已有的公开页面入口，不证明业务可用。`discovery` 检查响应 issuer 是否等于端点 origin；`liveness` 检查 `ok: true` 或 `status: "ok"`。

```sh
node scripts/admin-health-probe.mjs \
  --config /etc/zioon-monitor/config.json \
  --state /var/lib/zioon-monitor/state.json
```

探测器只输出目标 ID、状态、检查时间和通知结果，状态文件权限 0600。配置最多 16 KiB、状态最多 32 KiB。状态通过原子替换保存；配置目标变更时重置对应状态。并发执行被文件锁拒绝，发现已退出进程遗留的锁会回收；空锁超过两分钟才回收。损坏状态不会静默清空。退出码 0 为检查通过，1 为故障或通知待重试，2 为配置/本地执行错误。

需要启用通知时，增加一个由现有通知系统提供的通用接收端：

```json
"webhook": {
  "url": "https://your-existing-monitor.example/receiver",
  "bearerToken": "配置文件中填写接收端的专用凭据"
}
```

限制配置文件只由探测服务读取，然后在命令末尾加入 `--deliver`。这一步会发送真实通知，需要先确认接收端与生产配置。直接飞书/Slack 等 webhook 的消息格式不同，应由现有接收端转换；该探测器发送通用 JSON：`eventId`、`target`、`status`、`changedAt`、`kind`。

连续三次失败后通知，连续两次成功后通知恢复；持续同一状态不重复发送。失败发送在下次运行重试，并使用同一 `eventId` 和 `Idempotency-Key`。接收端应按 eventId 去重，避免响应丢失或发送后探测进程退出导致重复投递。状态保存后仅保留当前状态，不无限增长。

Linux systemd 示例：

```ini
# /etc/systemd/system/zioon-health-probe.service
[Unit]
Description=Zioon external public health checks
After=network-online.target
Wants=network-online.target
[Service]
Type=oneshot
User=zioon-monitor
WorkingDirectory=/opt/zioon-monitor
StateDirectory=zioon-monitor
ExecStart=/usr/bin/node scripts/admin-health-probe.mjs --config /etc/zioon-monitor/config.json --state /var/lib/zioon-monitor/state.json
TimeoutStartSec=55
SuccessExitStatus=1
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
```

```ini
# /etc/systemd/system/zioon-health-probe.timer
[Unit]
Description=Check Zioon public health each minute
[Timer]
OnBootSec=30s
OnUnitActiveSec=60s
AccuracySec=1s
[Install]
WantedBy=timers.target
```

该示例默认 dry-run，尚未安装或激活。`SuccessExitStatus=1` 表示探测发现业务故障不等于探测进程执行异常；实际故障仍在输出和通知中记录。系统账户、Node 路径、文件路径及现有监控接收端由上线配置确定。部署材料只需脚本、被引用的 `service-health.mjs` 与配置，不需要启动 Runtime。

## 云端机器监控

机器连续历史与容量告警使用既有云监控，覆盖每台实际承载服务的 ECS 和所有关键卷；不要只监控 Admin 页面或 Runtime 根目录。建议一分钟采样，先用可行动的初始阈值：内存可用低于 15% 持续 5 分钟提醒，低于 5% 持续 3 分钟升级；磁盘低于 2 GiB 或 10% 持续 5 分钟提醒，低于 512 MiB 或 2% 持续 3 分钟升级。按实例规格和增长速度调整，并配置恢复通知及接收人。

CPU 使用率由云监控提供；后台展示的负载包含运行队列与 I/O 等待，不能作为 CPU 使用率。Swap 高占用不单独触发严重告警。机器告警、通知接收人及告警测试均未在本地实现阶段激活，上线前需要实际验证。
