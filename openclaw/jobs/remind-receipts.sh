#!/bin/bash
msg="提醒：请把今天的收据和税票照片一起发过来（周日不用发）。"
echo "$msg"
# LUM-59: also post to Telegram topic Staff & Pay; Slack announce still uses stdout.
# LUM-82: --kind/--title are ignored unless TELEGRAM_TIDY=1. ✅ buttons need TELEGRAM_TIDY_ACK=1.
printf '%s\n' "$msg" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py \
  --category staff_pay \
  --kind receipts \
  --emoji "🧾" \
  --title "今天的收据和税票" \
  --detail "请把今天的收据和税票照片一起发过来（周日不用发）。" \
  || true
