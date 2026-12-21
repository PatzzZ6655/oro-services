#!/bin/bash
msg="提醒：今天是月初，请从 iPhone 的 Google Maps Timeline 导出上个月的行程（.json）并发过来，我帮你填进 Van 出行记录。"
echo "$msg"
# LUM-59: also post to Telegram topic Staff & Pay; Slack announce still uses stdout.
# LUM-82: --kind/--title are ignored unless TELEGRAM_TIDY=1. ✅ buttons need TELEGRAM_TIDY_ACK=1.
printf '%s\n' "$msg" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py \
  --category staff_pay \
  --kind timeline \
  --emoji "🚐" \
  --title "Van 行程记录" \
  --detail "从 iPhone Google Maps Timeline 导出上月 .json 发过来，我帮你填进 Van 记录" \
  || true
