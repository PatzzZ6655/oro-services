# Stage 2C+D 分阶段批准卡（简体中文）

**未批准 — 仅离线就绪。** 本 PR 不合并、不写 Neon、不改环境变量/定时任务、不发真实邮件。收件人仅限 `zhuyubskl@gmail.com`。

## 总卡 — 最终验收（仍 HOLD）

- 代码分支仅供审查，不得合并到 `main`，除非 Pat 另行批准。
- 生产库仍为 pre-069（7 行 ledger）时，合并后的代码必须继续接受该 ledger。
- 禁止触碰 `br-dry-field-a79cq56f`。
- 客户发送路径保持隔离。`INVOICE_GMAIL_PRODUCTION_CUSTOMER_SEND_ENABLED` 保持 OFF。

## 卡 A — 应用 069

批准人：Pat  
窗口：另行填写 `window_start` / `window_end`  
动作：在单一事务中执行 `scripts/stage2cd-apply-069.mts`（或审阅过的 `069_production_apply.sql`），`lock_timeout=5s`，写入 ledger，失败即回滚。  
禁止：应用 070、void、seed、发信。  
完成后只读核对：8 行 ledger、069 表与触发器、068 checksum 不变、两个旧闸门仍关闭且 revoked。

## 卡 B — 作废遗留 queued 行

批准人：Pat  
前提：卡 A 与 070 已在各自窗口完成。  
动作：仅作废 outbox `144e4f05-af05-4be6-bf6b-92acbd3621dc`。必须校验独立 manifest 原始 SHA-256、部署锚点、代码 SHA、数据库时钟窗口。  
收件人：仅 `zhuyubskl@gmail.com`。  
禁止：删除历史行、重新打开旧闸门、重试已中止发送。

## 卡 C — 新会话 seed

批准人：Pat  
动作：使用新的独立 manifest 运行 `scripts/stage2cd-session-seed.mts --production-mode`。`STAGE2CD_PRODUCTION_ADMISSION_ENABLED` 仅在本卡批准后临时打开。  
必须：`approvalBytes` 必填；同一 `run_id` 仅在存储的 approval SHA 一致时幂等。  
收件人：仅 `zhuyubskl@gmail.com`。  
若 seed 后会话再次中止并留下 queued 行：先 close-only，再用**新的**批准做 aborted-session void，不得复用本次 seed 授权。

## 卡 D — 受控发送

批准人：Pat  
动作：确定性 runner 向 `zhuyubskl@gmail.com` 发送每个品牌最多一封合成邮件。  
等待 queued 窗口时 runner 只调用 `clockOnly` 时钟读取，不要求 `INVOICE_GMAIL_PRODUCTION_WATCHDOG_ENABLED`。  
SIGINT/SIGTERM 必须取消进行中的请求，然后 backup close-only。  
`session_close` 必须是 owner。  
禁止：hotmail、客户发票、第二次发送、手工抄 UUID。

## 卡 E — 六个 OpenClaw crontab 暂停/恢复

暂停前：`crontab -l` 原文备份并记录 SHA-256。只注释这六个任务：`chase_check`、`visit_alert`、`invoice_reminders`、`platform_sync`、`notion_backup`、`intro_bounce`。  
不得改 `vercel.json`，不得暂停 Vercel cron `/api/platform/parallel-import?report=1`。  
恢复：从原文备份还原，不得凭记忆改时间表，并复核 SHA-256。
