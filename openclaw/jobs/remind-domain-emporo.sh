#!/bin/bash
msg="提醒：Squarespace 对 orosvc.com 的 60 天锁定今天应已到期。可以解锁域名、拿转移码（EPP），再转到 Cloudflare。另外 Emporo 的 Google 商家资料仍待验证，需要你录一段商家视频。"
echo "$msg"
# LUM-59: also post to Telegram topic Jobs; Slack announce still uses stdout.
printf '%s\n' "$msg" | python3 /home/ubuntu/.openclaw/jobs/telegram_dual_write.py --category jobs || true
