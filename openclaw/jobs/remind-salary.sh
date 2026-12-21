#!/bin/bash
msg="提醒：今天请决定这个月给自己发多少工资（税前金额）。你告诉我数额后，我再帮你算税和养老金；在 Employment Hero 提交前会先给你确认。"
echo "$msg"
# LUM-59: also post to Telegram topic Staff & Pay; Slack announce still uses stdout.
# LUM-82: --kind/--title are ignored unless TELEGRAM_TIDY=1. ✅ buttons need TELEGRAM_TIDY_ACK=1.
printf '%s\n' "$msg" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py \
  --category staff_pay \
  --kind salary \
  --emoji "💰" \
  --title "发工资 · 本月" \
  --detail "请决定税前金额；你告诉我后我算税和养老金，Employment Hero 提交前会先给你确认" \
  || true
