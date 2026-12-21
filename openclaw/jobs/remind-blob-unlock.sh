#!/bin/bash
msg="提醒：请检查 Vercel Blob（stock-dashboard-picks）是否已经解除暂停。若已解锁，可以把旧档案迁到 Cloudflare R2。不要未经同意删除 Blob。"
echo "$msg"
# LUM-59: also post to Telegram topic Jobs; Slack announce still uses stdout.
printf '%s\n' "$msg" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category jobs || true
