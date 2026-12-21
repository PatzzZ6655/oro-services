# LUM-59 Telegram reminders (Slack copies retired)

Reminders for Pat's existing private chat with @orosvc_alerts_bot, in three
topics: Life, Staff & Pay, and Jobs.

## Slack (unchanged job lists only)

- today-route → #in-progress
- contact-tenants → #contacting-tenant
- active-jobs → #active-jobs

Those three scripts were not modified. Slack channels were not deleted or archived.

## Telegram only (cron delivery mode `none`; wrappers post to a topic)

- Life: melbourne-weather, family-birthdays, vic-holidays-dst, fuel-prices (still disabled)
- Staff & Pay: remind-salary, remind-van-timeline, remind-receipts
- Jobs: enquiry-triage, site-health, keys-return, remind-blob-unlock, remind-domain-emporo

Jobs still run on the same schedules. `NO_REPLY` / empty output stays silent
(the helper does not call Telegram). fuel-prices stays disabled until the
Service Victoria Consumer ID is in place; its wrapper is already mapped to Life.

The Telegram channel is configured with `enabled: false` and a `tokenFile`.
It must stay disabled: the same bot already has a production webhook on
www.orosvc.com (platform alerts). Enabling OpenClaw Telegram ingress would
start long polling or overwrite that webhook.

Secrets live in `/home/ubuntu/.openclaw/secrets/` (mode 600) and on the box
under `/home/box/.secrets/`.

## Backups

- Before Telegram was added: `/home/ubuntu/.openclaw/backups/lum59-before-telegram-2026-12-05-2149/`
- Before Slack copies were turned off: `/home/ubuntu/.openclaw/backups/lum59-before-slack-off-2026-12-05-2157/`

## Rollback

To put Slack copies back on the moved jobs: restore cron delivery with
`openclaw cron edit <job-id> --announce` (channel and destination were left
in the job records) from the slack-off backup if needed. Wrappers can stay;
they already post to Telegram. Do not enable `channels.telegram`.
