import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { webPageLinkProps } from "../src/lib/jobs-app/web-page-link";

test("page links open in a new tab, and phone, SMS, and email links do not", () => {
  assert.deepEqual(webPageLinkProps("/jobs/schedule?job=1&business=emoro"), { target: "_blank", rel: "noopener noreferrer" });
  assert.deepEqual(webPageLinkProps("https://docs.google.com/document/d/abc"), { target: "_blank", rel: "noopener noreferrer" });
  assert.deepEqual(webPageLinkProps("tel:0400000000"), {});
  assert.deepEqual(webPageLinkProps("sms:+61400000000&body=Hi"), {});
  assert.deepEqual(webPageLinkProps("mailto:jobs@example.com"), {});
  assert.deepEqual(webPageLinkProps("#job-booking"), {});
});

test("job, list, quote, invoice, and SMS page buttons that open a page use a new tab", () => {
  const files = [
    "src/components/jobs/desk-board.tsx",
    "src/components/jobs/job-record-screen.tsx",
    "src/components/jobs/home-screen.tsx",
    "src/components/jobs/next-step-card.tsx",
    "src/components/jobs/quote-wizard.tsx",
    "src/components/jobs/invoice-wizard.tsx",
    "src/components/jobs/doc-list.tsx",
    "src/components/sms/status-sms-chooser.tsx",
    "src/components/jobs/ui.tsx",
  ];
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  assert.match(board, /scheduleHref\(jobId, business\)} target="_blank" rel="noopener noreferrer"/);
  const job = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.match(job, /Text this job/);
  assert.match(job, /\/sms\?business=\$\{business\}`\} target="_blank" rel="noopener noreferrer"/);
  assert.match(job, /Create Quote<\/a>/);
  const chooser = readFileSync(new URL("../src/components/sms/status-sms-chooser.tsx", import.meta.url), "utf8");
  assert.match(chooser, /scheduleHref\(job\.jobId\)} target="_blank" rel="noopener noreferrer"/);
  assert.match(chooser, /href=\{href\}/);
  assert.equal(chooser.includes('href={href} target="_blank"'), false);
  const reply = readFileSync(new URL("../src/components/internal/sms-reply-form.tsx", import.meta.url), "utf8");
  assert.match(reply, /openWebPage\(body\.href \|\| scheduleHref/);
  assert.equal(reply.includes('href={sendHref} target="_blank"'), false);
  assert.equal(reply.includes('href={messagesHref} target="_blank"'), false);
  assert.equal(reply.includes('href={departHref} target="_blank"'), false);
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal(source.includes('target="_blank"') || source.includes("webPageLinkProps"), true, file);
  }
});
