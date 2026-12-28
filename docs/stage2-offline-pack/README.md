# Stage 2 offline pack

**UNAPPROVED — offline ready only.**

This pack is rehearsal material for ChatGPT review. It does not authorize live OAuth, Neon writes, Vercel flag changes, cron, or any email.

| Stage | Document | Gate |
| --- | --- | --- |
| 2A | `../phase-9b2-stage2-offline-design-v1.1.md` | Offline fixes and isolated PG 18 tests |
| 2B | `runbook-2b.md`, `stage2b-approval-pack.md` | OAuth + read-only probe. Requires later explicit Pat approval. HOLD / UNAPPROVED. |
| 2C | `runbook-2c.md` | Dual-brand dual-PDF controlled self-send. Requires later explicit Pat approval. |
| 2D | `runbook-2d.md` | Auto lock-back and emergency kill-switch. Requires later explicit Pat approval. |

Default-OFF verifier:

```bash
node --experimental-strip-types --import ./test/register.mjs scripts/stage2-offline-verify.mts
```

The verifier stays OFF unless `--run` is passed, and even then it makes no network calls.

Independent gate watchdog (default OFF, local isolated DB only):

```bash
node --experimental-strip-types --import ./test/register.mjs scripts/stage2-gate-watchdog.mts
```

Production safe-entry seeder (CLI-only, default OFF, live execution HOLD / UNAPPROVED):

```bash
node --experimental-strip-types --import ./test/register.mjs scripts/stage2c-production-safe-entry-seed.mts
```

Online auto-lockback watchdog CLI (default OFF; cron activation HOLD / UNAPPROVED):

```bash
node --experimental-strip-types --import ./test/register.mjs scripts/stage2cd-online-watchdog.mts
```
