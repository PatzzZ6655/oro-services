# Tax Invoice V4 — native Google Docs preview and validation

## Scope and rollout boundary

The approved workflow is **Google Docs editable draft → human confirmation → existing PDF export**.
Do not replace native Docs with an HTML/Chromium renderer, flatten editable text to an image, change
the existing template IDs, or publish a test invoice. The original template files and the live draft,
number allocation, module selection, GST, due-date, bank details, send, and status paths are unchanged.

This PR adds pure migration request planners and tests. It does not activate the test templates or
call Google Docs in the live invoice flow. Apply only to separately authorized, disposable copies with
a fresh revision and verify the copy's identity and permissions before each write. The source ID must
never be a write target. Test copy IDs, bank details, and real access tokens do not belong in the repo.

## Native layout

- Same black text and white background for both companies; gray visible rules; the only brand accent
  is the header rule (Emoro #826236; Emporo #45697D). Original logos, entity details and text remain.
- Retain the existing native tables, placeholders, Recommendation, Quality Assurance, Notes,
  Investigative Repairs, optional charges and stage schedule; do not replace monetary calculations.
- Separate BSB and Account Number in older Deposit/Stage layouts without changing any bank values.
- Public Terms QR at 38 pt, smaller than the existing logo height, with a centered black "Terms" label.
- General and Final have a dedicated optional Price List cell. The existing QR eligibility/token
  rotation contract controls whether it is available. Missing primary token means no Price List QR.
  A production caller still needs a securely delivered image; do not put a Price List token in a
  publicly accessible image URL, metadata, repository, or logs.
- Tighten only blank top-level spacers and top/bottom margins; don't shrink substantive text. For
  the staged templates, 36 pt top and 30 pt bottom avoid a trailing empty page on filled samples.

## Validation evidence — 2026-12-26, Melbourne

Native test copies were created in the owner's private Drive folder. No original or issued document
was edited. The tests were run against both companies' actual Google Docs templates, not just the HTML
visual reference. Each requested migration was applied to a test copy using a revision-locked batch,
then read back. Before/after text matched exactly except for the intended Terms label and the bank
field separator; all original bank values and business modules remained intact.

| Native template | Emoro | Emporo |
|---|---|---|
| General, full template | A4, 2 pages | A4, 2 pages |
| Deposit, full template | A4, 1 page | A4, 1 page |
| Stage 1, unfilled | A4, 2 pages | A4, 2 pages |
| Stage 2, unfilled | A4, 2 pages | A4, 2 pages |
| Final, full template | A4, 2 pages | A4, 2 pages |

All ten actual PDF exports had black text, no extracted text beyond the page boundary, and a
machine-decoded QR for the canonical Terms URL. Both General compact filled examples used the
existing deselection/fill logic and exported one page. Emoro Stage 1 and Emporo Stage 2 filled examples
used existing stage calculation/fill logic and each exported one page, with Terms intact. Longer
actual invoice content can legitimately flow across pages.

The General compact and Final dual-QR examples used a non-live **example.invalid** Price List URL;
both QR codes decoded independently and the native cells and labels remained editable. No current
production Price List token was used or exposed. Fence remains unavailable, not reactivated.

The local planner was replayed against redacted structural snapshots of all ten actual templates
and compared with the revision-locked request batches. Style, bank columns, Terms image operations
and spacer requests matched (the General QR label bold style is explicit in the planner; Final
and Stage used that explicit style in the API). The stored private snapshots and PDFs are not part
of this PR.

## Safe next step

Keep this PR in draft pending review. Before a separate activation change:
1. Confirm the approved native layouts and template permissions, including access by the application's
   Drive identity. Keep an immutable backup of the original ten templates.
2. Verify the approved copies using the actual application's non-issuing test workflow; exercise
   module combinations and independent entity checks, including bank details and invoice prefixes.
3. Choose a secure Price List image delivery mechanism, and validate with a valid primary token in
   a private test context (including rotation, disabled state, and stages with no Price List).
4. Obtain explicit approval to change the active template mapping or originals and to deploy.
   Reversible cutover and rollback are required.

The live issuance pipeline and production Google Docs mapping are deliberately unchanged in this PR.

## Local regression

All 13 targeted QR/native-layout tests passed. TypeScript and targeted ESLint passed.
The full local run passed 1,041 of 1,047 tests; the remaining six were existing Neon
backup tests that could not start `gpg-agent` in the local sandbox. An isolated agent
probe returned "can't create socket: Operation not permitted"; rerunning the untouched
backup suites reproduced the same six failures. This is an execution-environment
limitation, not an invoice change; do not change those tests or bypass their assertions.
GitHub CI must finish successfully before any merge.
