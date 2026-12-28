# Phase 9B-2 Stage 2 离线设计 V1.1

状态：**UNAPPROVED — 仅离线就绪**。本文件不授权 Stage 2B/2C/2D 实跑，不打开任何生产开关，不连接 live Neon，不改 Vercel / OAuth / cron，不发送真实或测试邮件。

F52–F58 实现提交：`8446886056fd2b2302bb51b2535b5df7748a09f5`。F59–F62 实现提交：`be8251c75bcb89cd0f69b16a1ba1a68b66f94c89`。PR #410 的精确 Head SHA 以该分支推送后的 tip 为准。

基线：`main` @ `f2c42951aedd34a2a70b73d6cc34aff304f1a052`（#409，`schema-ready.ts` 已改为无缓存、失败关闭）。

`068_phase9b2_stage1_production_gmail.sql` 已在 live Neon PASS/CLOSED。本阶段不重跑、不修改 `068`，也不新增迁移。F46 使用既有列：

- `platform.invoice_gmail_send_gate` 主键 `(org_id, business)`，`send_enabled` 默认 `false`；缺行视为关闭。
- `platform.invoice_send_approval.expires_at`、单次 `consumed_at`、PDF SHA-256 绑定。
- `platform.email_outbox.scheduled_send_at`（入队时刻 + 10 分钟）。
- 无需 JSONB 窗口列。会话绝对截止时间写入既有 `updated_by` 元数据 `session_deadline=`。到期由锁后 `clock_timestamp()` 判定，并自动把 gate 写回 `send_enabled=false` 且 `revoked=true`。

## 开关与凭据（全部默认 OFF）

| 变量 | 默认 | Stage 2A |
| --- | --- | --- |
| `INVOICE_GMAIL_PRODUCTION_SEND_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_FAMILY_BARRIER_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_STAGE2_PROBE_ENABLED` | 非 `true` | OFF |
| `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED` | 非 `true` | OFF |
| 生产 OAuth 四件套 | 缺省 | 不配置、不刷新 live token |

Stage 2B 只读探测组合：`STAGE2_PROBE_ENABLED=true`，`SEND_ENABLED=false`，`RECONCILE_ENABLED=false`。此时 `mode: "probe"` 不要求 reconcile 开关，且 0 次数据库写入。

Stage 2 收件人锁定为 `zhuyubskl@gmail.com`。Hotmail 不在生产 Gmail 探测名单中。

## Schema 就绪（#409）

`src/lib/platform/gmail-production/schema-ready.ts`：

- 第 18–19 行：`clearStage1SchemaReadyCache` 为兼容空操作。
- 第 33–48 行：`detectStage1SchemaStatus` 每次读取 live catalog，区分 `ready` / `absent` / `partial` / `error`。
- 查询错误永不缓存为“068 未部署”。

## F43 合成数据隔离与读写依赖矩阵

统一谓词见 `src/lib/platform/invoices/synthetic-isolation.ts`：

- `platform.billing_docs.is_test = true`
- `platform.invoices.inactive = true`（发票表没有 `is_test`）
- 号码匹配 `TEST_INV_S*`
- Stage 2C 固定号码仅 `TEST_INV_S901`、`TEST_INV_S902`

真实发票保持 `inactive=false` 且号码为 `EMB_INV_*` / `EMP_INV_*`，下列过滤对它们是零行为变化。

既有测试工单 `TEST_INV_S001` 等仍走测试收件箱提醒路径；Stage 2C 固定夹具因 `inactive=true` 且号码在排除名单中，不会进入生产视图、催款、编号、导出或外部写入。

CLI 播种器：`scripts/seed-stage2c-synthetic-fixtures.mts`。无 HTTP 路由。必须同时提供 `--authorize-stage2c-synthetic-seed` 与 `--isolated-local`，并断言 org=`oro`、品牌、本地数据库。拒绝 Neon / `br-dry-field-a79cq56f`。本阶段不运行该脚本连接任何远程库。本地守卫保持不变。

生产安全入口播种器（CLI-only，默认 OFF）：`scripts/stage2c-production-safe-entry-seed.mts` + `src/lib/platform/gmail-production/production-safe-entry.ts`。无 HTTP 写路由。必须提供 `--authorize-stage2c-production-safe-entry`、`--approval-file`、`--approval-sha256`。目标库身份只来自 live DB metadata 与批准清单的精确匹配，禁止从 URL 子串推断。拒绝 `br-dry-field-a79cq56f`。写入前核验 4 个钉扎 PDF SHA-256。单事务 + `pg_advisory_xact_lock`。仅当全部钉扎字段 100% 匹配才允许幂等重入。12 表真实 row MD5 指纹前后必须不变。回执不含密钥。Live 执行仍为 **HOLD / UNAPPROVED**。

### 读/写依赖矩阵

| 文件 | 行号 | 表/查询 | 合成/inactive 排除 | 泄漏证明 |
| --- | --- | --- | --- | --- |
| `src/lib/platform/gmail-production/source-record.ts` | 118–140, 188–207 | 读 `billing_docs` / `invoices` | 合成模式要求统一谓词；真实发票立即 `synthetic_record_required` | 真票在 synthetic 模式于附件读取前失败 |
| `src/lib/platform/gmail-production/synthetic-guard.ts` | 全文 | 读隔离合成行 | 不调用、不削弱 `assertInvoiceSendAllowed` | 真票仍走原守卫，inactive 真票仍不可发送 |
| `src/lib/platform/invoices/invoice-send-guard.ts` | 71, 126–151 | 读 `invoices`+lifecycle | `inactive` 真票拒绝发送 | 未改真票守卫 |
| `src/lib/platform/invoices/live-numbers.ts` | 82 | 读 `invoices.invoice_number` | 排除 `TEST_INV_S*` | 编号扫描不含合成号 |
| `src/lib/platform/copy.ts` | 210 | 读发票快照 | 排除 `TEST_INV_S*` | 导出/对照不含合成号 |
| `src/lib/platform/invoices/doc-source.ts` | 388–392 | 读工单发票 | 排除 `TEST_INV_S*` | 工单发票列表不含合成号 |
| `src/lib/platform/cutover/source.ts` | 430, 529 | 生产发票列表 | 原已排除 inactive；现再排除 `TEST_INV_S*` | 桌面列表不含合成号 |
| `src/lib/platform/billing/invoice-doc.ts` | 362–363, 390–391, 421–424 | 催款候选 | 排除 S901/S902 与合成 job | 夹具不进催款 |
| `src/lib/platform/billing/invoice-reminder-run.ts` | 100 | 催款执行 | `is_test` / `TEST_INV_*` 走测试收件箱 | 真票开关关闭时不发真信 |
| `src/lib/platform/invoices/make-file.ts` | 66–71 | 催款标记写 | S901/S902 无法锁定 | 夹具不能被标 reminder_send |
| `src/lib/platform/aftercare/run.ts` | 56–80 | 售后读发票 | 排除 `TEST_INV_S*` | 售后不把合成票当未付真票 |
| `src/lib/platform/workbench/connectors/platform-reader.ts` | 152 | 工作台活动 | 排除 `TEST_INV_S*` | 工作台不展示夹具 |
| `src/app/jobs/api/docs/route.ts` | 83–86 | 工单文档列表 | 排除 S901/S902 与合成 job | 夹具不进工单文档 |
| `src/lib/platform/billing/list.ts` | 82–88 | shadow 列表 | 只读 shadow；夹具 `shadow=false` | 不作为生产发票源 |
| `src/lib/platform/gmail-production/production-send.ts` | 入队/发送 | 写 outbox/barrier/ledger | 仅 synthetic_probe + 隔离夹具 | 真票不能走 synthetic 发送 |
| `src/lib/platform/gmail-production/legacy-barrier.ts` | 11–40 | 旧 SMTP 屏障 | 068 存在时共享 family barrier | 不因合成夹具改变真票 SMTP |
| `src/lib/platform/sync/copy.ts` | 201–237 | Notion→Neon 写入 | 本阶段不跑同步 | 播种器不写 Notion |
| `src/lib/platform/cutover/backup.ts` | 备份队列 | Notion 备份 | 本阶段不跑备份 | 无外部写 |
| `scripts/seed-stage2c-synthetic-fixtures.mts` | CLI | 写隔离夹具 | 仅本地 + 白名单两号 | 无 HTTP；拒绝 live Neon |
| `platform.invoice_published_pdf` / `invoice_send_attachment` | source-record / attachment-store | 权威 PDF | 仅按 invoice_id 读取 | 生产列表不扫这两表 |
| 搜索 / 报表 / QBO | 编号与发票列表上游 | 经上述读路径 | 合成号进不了 `EMB_INV_`/`EMP_INV_` 序列 | `highestInvoiceSequence` 只匹配真实前缀 |

## F44 Stage 2B 只读探测（0 写入）

- 缺 `invoice_gmail_send_gate` 行 = `send_enabled=false`，探测不插行。
- `mode: "probe"` 使用 `createProductionGmailStage2ProbeClient`，不要求 `RECONCILE_ENABLED`。
- Stage 2B 组合下 `approve` / `enqueue` / `dispatch` / `cancel` / `reconcile` / gate-enable 一律 `stage2b_probe_only`。
- 唯一允许的写是 close-only `mode: "gate"` 紧急关闭。

## F45 最小权限 OAuth

`src/lib/platform/gmail-production/oauth.ts`：

- 授予范围必须恰好为 `gmail.send` + `gmail.metadata`。
- 空/缺失 scope 返回 false；refresh 省略 scope 时必须通过 tokeninfo，否则失败关闭。
- 拒绝 `https://mail.google.com/`、`gmail.readonly`、`gmail.modify`、`gmail.settings.basic`、`gmail.settings.sharing` 等。

## F46 紧急关闭、绑定与硬到期

- close-only `mode: "gate"` 不需要 `jobId`、`invoiceNumber`、`SEND_ENABLED` 或可发送真票。
- 必须 owner + 显式 `org_id` + 显式 `business` + `enabled: false`。该路径永不启用发送。
- `atomicBeforePost`（`production-send.ts` 第 516–519 行）使用 `WHERE org_id = $1 AND business = $2`，`rowCount !== 1` 失败关闭。
- 每次发送前在取得行锁后用 `clock_timestamp()` 检查批准到期、剩余窗口与会话截止；到期或剩余不足 90 秒立即 lock-back（`send_enabled=false`，`revoked=true`）。
- Stage 2C 最多 2 次独立单次授权，绑定 PDF SHA-256。unknown 永不自动重试。

## F47–F51

- F47：`loadAuthoritativeInvoiceSource` 在 guard / version / 附件读取前执行 synthetic 守卫。
- F48：收件人仅 `zhuyubskl@gmail.com`。
- F49：批准 15 分钟；入队 `scheduledSendAt` + 10 分钟；剩余窗口少于 90 秒则停止，不放宽、不自动再批准。
- F50：隔离 PostgreSQL 18 负向测试覆盖 gate OFF、到期、版本漂移、伪造收件人、并发、中途关闸、unknown 冻结、ledger 只追加、真票不变。
- F51：批准门拆成 2A → 2B → 2C+D，见 `docs/stage2-offline-pack/`。

## F52–F58

- F52：绝对会话截止、`clock_timestamp()`、关闭/lock-back 一律 `revoked=true`、独立 watchdog `scripts/stage2-gate-watchdog.mts`。
- F53：合成绑定收紧到固定夹具；预算在单事务内计数全部已签发授权，撤销不恢复额度；POST 前再次核验绑定。
- F54：approve → enqueue → dispatch → prePOST 全链路版本与哈希 CAS。
- F55：本地 seeder 用 `new URL` 校验本地主机，强制 `--expected-db`，整段种子同一事务。生产安全入口已离线实现，但 live 执行仍需单独 Pat 授权，本阶段不执行。
- F56：合成 job 以 `inactive=true` / `Cancelled` 隔离，并从 jobs 列表、日历、催办、售后等路径排除；12 表 MD5 指纹回归。
- F57：`STAGE2_PROBE_ENABLED=true` 为排他模式，即使 SEND/RECONCILE 误开也拒绝全部写模式。
- F58：双品牌经真实 handler 走完 approve/enqueue/dispatch/reconcile 至 `sent_confirmed`。

## F59–F62

- F59：handler `approve` 在同一事务内取得 `pg_advisory_xact_lock`、检查预算并 `INSERT` 批准行。
- F60：生产 handler 与真实 Gmail transport 只接受 `TEST_INV_S901` / `TEST_INV_S902` 的完整钉扎身份。Stage 1 mock 测试只能通过显式测试参数加注入 mock transport，handler 与真实 transport 永不打开该回退。
- F61：打开 gate 必须提供绝对 `sessionDeadline`，禁止默认 +30 分钟，禁止刷新/延长/重开。`atomicBeforePost` 在全部行锁之后、stamp CAS 之前再次读取 `clock_timestamp()`。
- F62：本地 URL 拒绝 `host` / `hostaddr` 等 query 覆盖和多 host。`scripts/stage2-gate-watchdog.mts` 保持仅本地可用。

## Stage 2C+D 离线实现（live / cron 仍 HOLD / UNAPPROVED）

- 生产安全入口：见上文 CLI 与 7 条硬约束。隔离 PostgreSQL 18 测试覆盖批准清单 SHA 不匹配、窗口未开/过期、错误库、禁止分支、PDF 哈希不匹配、故障回滚、严格幂等、12 表指纹不变、回执无密钥。
- 线上自动回锁 watchdog：`src/lib/platform/gmail-production/watchdog.ts`，默认 OFF 路由 `GET`/`POST /internal/api/platform/invoice-gmail/watchdog`，开关 `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`。事务内 `FOR UPDATE` + `clock_timestamp()`。对已过期、缺失/畸形、剩余不足 90 秒、超过 15 分钟上限、或 `revoked=true` 但仍开放的 gate 一律 `send_enabled=false` 且 `revoked=true`，即使零发送请求。不重开、不重放 `unknown`、不碰真票。并发 tick 幂等。陈旧实例不能绕过截止或重开已撤销 gate。unknown/fatal 发送立即双品牌 close-only。
- **不**把该路由写入 `vercel.json` 或 OpenClaw cron。Cron 激活保持 **HOLD / UNAPPROVED**，直至 Pat 单独批准 Stage 2C+D。

2A/2C+D 离线验收与未来 live 准备分开。生产安全入口 live 执行与 watchdog cron 激活仍需单独批准的目标库、精确夹具哈希、原子事务/幂等、只读检查、零真实业务跨库影响、预排恢复、硬截止自动关闭、陈旧部署不可绕过、以及禁止重放。

## F63–F67

- F63：连接前校验批准清单 SHA、窗口、code SHA、URL 覆盖与生产 5 元组；`--isolated-test-mode` 与生产模式分离；连接后先做只读身份检查。
- F64：数据库 URL 只来自环境变量；错误码封闭；回执在 COMMIT 前检查；不确定 COMMIT 报告 `unknown`。
- F65：幂等重入核验 lifecycle、job 上 billing_docs 精确计数、published PDF，并对存储 PDF 字节重算 SHA-256。
- F66：指纹排除 NULL-safe，且只排除已完整核验的钉扎合成行；提交前再次读取 `clock_timestamp()`。12 表对比不是外部并发冻结。
- F67：`send_enabled=true AND revoked=true` 必须回锁；路由支持 GET+POST 且保持默认 OFF；不写入 cron。

## 明确不在本 PR 做的事

- 不合并、不推 `main`
- 不连 live Neon，不碰 `br-dry-field-a79cq56f`
- 不改 Vercel 环境变量 / 开关 / OAuth / cron
- 不发送任何邮件
- 不运行 068
