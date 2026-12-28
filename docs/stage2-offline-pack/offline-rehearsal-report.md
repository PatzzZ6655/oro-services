# Stage 2 offline rehearsal report

UNAPPROVED — offline ready only. Mock OAuth, mock Gmail, isolated PostgreSQL. No live Neon, Vercel, or email.

F52–F58 implementation commit: `8446886056fd2b2302bb51b2535b5df7748a09f5`.

| Step | Result | Detail |
| --- | --- | --- |
| 2B read-only probe | PASS | 200 |
| 2B mock OAuth exact scopes | PASS | exact |
| 2B dispatch fail-closed | PASS | 403 |
| 2C four distinct PDF hashes | PASS | 122a59e54d091510a8d8e6adde1ed0e6e19c174354db2c364cb4a655a889c1c8,7dbdf94ff483380ea1a8cd66cd86184aff19092bff35baab7f85f125921b72be,2a70373b477903eaa4748da5f85cd1969e91e626696f1f4aad181b4c5e9dc954,8a5936a46ea22bc9f5765f6c8d0b0023f9bae76be3441dafdc19b8486f944891 |
| 2C approve TEST_INV_S901 | PASS | approved |
| 2C enqueue TEST_INV_S901 | PASS | queued |
| 2C mock send TEST_INV_S901 | PASS | accepted_but_unverified |
| 2C reconcile TEST_INV_S901 | PASS | sent_confirmed |
| 2C approve TEST_INV_S902 | PASS | approved |
| 2C enqueue TEST_INV_S902 | PASS | queued |
| 2C mock send TEST_INV_S902 | PASS | accepted_but_unverified |
| 2C reconcile TEST_INV_S902 | PASS | sent_confirmed |
| 2D watchdog zero-request lock-back | PASS | locked=2 |
| 2D close-only emoro | PASS | 200 |
| 2D close-only emporo | PASS | 200 |

Passed: 15/15
