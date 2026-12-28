# Stage 2 offline rehearsal report

UNAPPROVED — offline ready only. Mock OAuth, mock Gmail, isolated PostgreSQL. No live Neon, Vercel, or email.

| Step | Result | Detail |
| --- | --- | --- |
| 2B read-only probe | PASS | overallOk |
| 2B mock OAuth exact scopes | PASS | exact |
| 2B dispatch fail-closed | PASS | 403 |
| 2C enqueue synthetic | PASS | queued |
| 2C mock dual-PDF send | PASS | accepted_but_unverified |
| 2D close-only kill-switch | PASS | send_enabled=false |

Passed: 6/6
