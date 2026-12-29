# Stage 2C+D 分阶段批准卡（简体中文）

**未批准 — 仅离线就绪。** 本 PR 不合并、不写 Neon、不改环境变量/定时任务、不发真实邮件、不执行任何 migration。收件人仅限 `zhuyubskl@gmail.com`。

迁移计划见 `docs/stage2-offline-pack/migration-plan.md`。已合并的 `069` SHA-256 必须保持 `8dba8798265969cdf1ef5bb6cecd9954487177ef00a13dae12e1f36dcd46866a`。Ledger 只能是 7 → 8 → 9 行。

## 总卡 — 最终验收（仍 HOLD）

- 代码分支仅供审查，不得合并到 `main`，除非 Pat 另行批准。
- 生产库仍为 pre-069（7 行 ledger）时，合并后的代码必须继续接受该 ledger。
- 禁止触碰 `br-dry-field-a79cq56f`。
- 客户发送路径保持隔离。`INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` 保持 OFF。

## 卡 A — 应用 069

批准人：Pat  
窗口：另行填写 `window_start` / `window_end`  
动作：本卡仍 HOLD。不要运行仓库内 `scripts/stage2cd-apply-069.mts` 或原始 SQL，二者对生产均已禁用。若以后单独批准，将使用仓库外冻结的一次性脚本 `apply-069.sh`（固定哈希、维护围栏、不超过 60 分钟的加密备份与 PITR 锚点、单一事务），模式与已验证的 067/068 相同。  
禁止：改写 069 文件、应用 070、void、seed、发信。  
完成后只读核对：8 行 ledger、069 表与触发器、068/069 checksum 不变、两个旧闸门仍关闭且 revoked。

## 卡 A2 — 应用 070

批准人：Pat  
前提：卡 A 已完成，ledger 为精确 8 行。  
动作：本卡仍 HOLD。不要运行仓库内 `scripts/stage2cd-apply-070.mts`。若以后单独批准，将使用仓库外冻结的一次性脚本 `apply-070.sh`，要求与卡 A 相同。  
完成后只读核对：9 行 ledger、admission receipt 与 deployment binding 表存在。

## 卡 B — 作废遗留 queued 行

批准人：Pat  
前提：卡 A 与 070 已在各自窗口完成。  
动作：仅作废 outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc`。必须校验独立 manifest 原始 SHA-256、部署锚点、代码 SHA、数据库时钟窗口。  
命令：`STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true` 后运行 `scripts/stage2cd-legacy-queued-void.mts --run --authorize-stage2cd-legacy-queued-void --production-mode --approval-file <manifest> --expected-approval-sha256 <sha> --code-sha <40-hex> --outbox-id 144e4f05-af05-4be6-bf6b-92acbd3621dc --invoice-number TEST_INV_S901 --job-id stage2c-synthetic-emoro --business emoro`。数据库 URL 只来自 `STAGE2CD_RECOVERY_DATABASE_URL`，锚点只来自 `STAGE2CD_DEPLOYMENT_ANCHOR`。HTTP 入口是 `POST /internal/api/platform/invoice-gmail` `mode=void_legacy_queued`，另需 `INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED=true` 与 owner session。  
收件人：仅 `zhuyubskl@gmail.com`。  
禁止：删除历史行、重新打开旧闸门、重试已中止发送。

## 卡 C — 新会话 seed

批准人：Pat  
动作：使用新的独立 manifest 运行 `scripts/stage2cd-session-seed.mts --run --authorize-stage2cd-session-seed --production-mode --approval-file <manifest> --expected-approval-sha256 <sha> --code-sha <40-hex> --run-id <run>`。`STAGE2CD_PRODUCTION_ADMISSION_ENABLED` 仅在本卡批准后临时打开。数据库 URL 只来自 `STAGE2CD_RECOVERY_DATABASE_URL`。  
必须：`approvalBytes` 必填；同一 `run_id` 仅在存储的 approval SHA 一致时幂等。  
收件人：仅 `zhuyubskl@gmail.com`。  
若 seed 后会话再次中止并留下 queued 行：先 close-only，再用**新的**批准做 aborted-session void，不得复用本次 seed 授权。

## 卡 D — 受控发送

批准人：Pat  
收件人：仅 `zhuyubskl@gmail.com`。禁止 hotmail、客户发票、第二次发送、自动重发、手工抄 UUID。

默认全部 OFF：`INVOICE_GMAIL_PRODUCTION_SEND_ENABLED`、`INVOICE_GMAIL_PRODUCTION_APPROVAL_ENABLED`、`INVOICE_GMAIL_PRODUCTION_SYNTHETIC_PROBE_ENABLED`、`INVOICE_GMAIL_PRODUCTION_RECONCILE_ENABLED`、`INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`、`INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED`、`INVOICE_GMAIL_PRODUCTION_LEGACY_VOID_ENABLED`、`STAGE2CD_PRODUCTION_ADMISSION_ENABLED`、`STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`。

### D1 — 预批准配置窗口

本卡临时打开：send、approval、synthetic probe、reconcile、watchdog、`STAGE2CD_PRODUCTION_ADMISSION_ENABLED`、`STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`。客户发送保持 OFF。

打开临时 flags 会在**同一 SHA** 上产生一个**新的** Vercel deployment ID。manifest 的 deployment pin 必须等于随后独立确认的 READY 受控 deployment，绝不能沿用打开 flags 之前的旧 READY id。  
本窗口预留操作时间与关机时间：操作预留 25 分钟，关机预留 15 分钟。窗口剩余不足时不得开始发送。

### D2 — 独立 deployment 确认（发送前）

1. 独立读取新的 READY deployment id，确认 SHA 未变、状态 READY。
2. 将该新 id 写入批准 manifest 的 `deployment_id`，并记录旧 READY id 为 `previous_deployment_id`。二者必须不同。
3. 运行 `scripts/stage2cd-bind-deployment.mts --run --authorize-stage2cd-bind-deployment --production-mode --approval-file <manifest> --expected-approval-sha256 <sha> --code-sha <40-hex> --session-id <session> --run-id <run>`，把新 id 写入 session 与 `platform.invoice_gmail_deployment_binding`。生产确认读取 Vercel v13 deployment，项目 `prj_2j3xNSrNK9Mn8zMAeLfrBV7otVHy`，团队 `team_K0UAP7cqzW0oMKFbvmWH97JI`。操作员提供 `VERCEL_TOKEN`。
4. 未绑定、绑定旧 id、或运行中 `VERCEL_DEPLOYMENT_ID` 与绑定值不一致时，闸门、批准、runner 全部失败关闭。

### D3 — 发送

先打开 `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED=true` 与 `STAGE2CD_PRODUCTION_ADMISSION_ENABLED=true`，再运行 `scripts/stage2cd-authorize-send.mts --run --authorize-stage2cd-controlled-send --production-mode --approval-file <d3-manifest> --expected-approval-sha256 <sha> --code-sha <40-hex> --session-id <session>`。生产 D3 manifest 必须包含 `org_id`、`plan_sha256` 和生产 5-tuple `target`。HTTP 入口是 `POST /internal/api/platform/invoice-gmail` `mode=authorize_controlled_send`，需要 owner session。然后运行 `scripts/stage2cd-deterministic-runner.mts --run --authorize-stage2cd-deterministic-runner --session-id <session> --run-id <run>`。`STAGE2CD_BASE_URL` 指向已部署应用，owner cookie 只来自 `STAGE2CD_OWNER_SESSION_COOKIE`。本地 runner 用 `STAGE2CD_DEPLOYMENT_ID` 对齐已绑定 id；生产函数只认 `VERCEL_DEPLOYMENT_ID` 与 `VERCEL_GIT_COMMIT_SHA`。确定性 runner 向 `zhuyubskl@gmail.com` 每个品牌最多发送一封合成邮件。发送授权绑定到 D2 写入的 deployment id。  
等待 queued 窗口时只调用 `clockOnly`。SIGINT/SIGTERM 取消进行中的请求后 backup close-only。`session_close` 必须是 owner。永不自动重发。

### D4 — 预授权关机路径（异常结束无需新批准）

卡 D 预先授权完整关机，异常结束时可立即执行，不必等待新的批准：

1. close-only，确认双品牌闸门关闭且 session 终态。
2. 删除本窗口打开的临时 flags，包括 watchdog 与 `STAGE2CD_CONTROLLED_SEND_AUTH_ENABLED`。
3. 同一 SHA 的 lockback deploy，使 flags OFF 的部署重新 READY。
4. 按卡 E 从原文备份恢复六个 OpenClaw crontab 任务。

第三层 SQL（`emergency-session-close-only.sql`）**不**包含在上述预授权中。仅当第 1 层 runner close-only 与第 2 层 backup close-only 都失败，并且 Pat 另行明确授权时，才可执行第三层 SQL 及其只读 post-check。

窗口结束前必须留出关机预留时间，先走 D4，再结束窗口。

## 卡 E — 六个 OpenClaw crontab 暂停/恢复

暂停前：`crontab -l` 原文备份并记录 SHA-256。只注释这六个任务：`chase_check`、`visit_alert`、`invoice_reminders`、`platform_sync`、`notion_backup`、`intro_bounce`。  
不得改 `vercel.json`，不得暂停 Vercel cron `/api/platform/parallel-import?report=1`。  
恢复：从原文备份还原，不得凭记忆改时间表，并复核 SHA-256。卡 D 异常结束时，恢复步骤已由卡 D 预授权。
