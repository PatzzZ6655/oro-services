import assert from "node:assert/strict";
import test from "node:test";
import { filterJobSearch } from "@/lib/jobs-app/job-search";
import { photoFactsFromBook, photoNotesText } from "@/lib/jobs-app/photo-facts";
import { addPhotoIssue, attachPhotoFile, emptyPhotoBook } from "@/lib/jobs-app/photo-book";
import { draftQuoteSections } from "@/lib/jobs-app/draft-ai";
import { amountsReady, beforePhotoNotes, customerFacingBrief, notesWithPrice, showsQuotePdfCheck } from "@/lib/platform/billing/quote-flow";
import { quoteReply } from "@/lib/platform/billing/quote-mail";
import type { PhotoFact } from "@/lib/jobs-app/photo-facts";

test("a photo note keeps its comma when it is prefilled", () => {
  const created = addPhotoIssue(emptyPhotoBook("emoro", "a".repeat(32), "Kitchen"), "Ground Floor", "Kitchen", "Kitchen mixer tap, loose", "issue-001");
  if ("error" in created) throw new Error(created.error);
  const withPhoto = attachPhotoFile(created, { issueId: "issue-001", angleId: "angle-001", side: "before", fileId: "beforefile1" });
  if ("error" in withPhoto) throw new Error(withPhoto.error);
  const facts = photoFactsFromBook(withPhoto);
  assert.match(photoNotesText(facts), /Kitchen mixer tap, loose/);
  assert.equal(photoNotesText(facts).includes("Kitchen mixer tap. loose"), false);
  const before = beforePhotoNotes(facts as PhotoFact[]);
  assert.match(before, /Kitchen mixer tap, loose/);
});

test("internal test instructions are left out of the customer draft", () => {
  const brief = customerFacingBrief("Kitchen mixer tap\nTEST job for Lumi AI draft trial - do not contact anyone");
  assert.equal(brief, "Kitchen mixer tap");
  assert.equal(customerFacingBrief("Do not contact the tenant").includes("contact"), false);
});

test("Check the PDF shows when the address is a TEST job even if the title is not", () => {
  assert.equal(showsQuotePdfCheck("Bathroom Vanity Tap", "TEST 1 Test Street, Testville"), true);
  assert.equal(showsQuotePdfCheck("TEST kitchen", "1 Smith St"), true);
  assert.equal(showsQuotePdfCheck("Hot water", "9 Hill Court"), false);
});

test("send stays blocked until the price is filled", () => {
  assert.equal(amountsReady("one", { one: "", a: "", b: "" }), false);
  assert.equal(amountsReady("one", { one: "150.00", a: "", b: "" }), true);
  assert.equal(amountsReady("two", { one: "", a: "150", b: "" }), false);
  assert.equal(amountsReady("two", { one: "", a: "150.00", b: "220.00" }), true);
});

test("the formal note and the email both carry the GST-inclusive total", () => {
  assert.deepEqual(notesWithPrice(["", "", ""], "Total: $165.00 including GST."), ["Total: $165.00 including GST.", "", ""]);
  const mail = quoteReply({
    company: "emoro",
    kind: "formal",
    address: "TEST 1 Test Street",
    subject: "Quote request (2611056309) - TEST 1 Test Street",
    priceLine: "Total: $165.00 including GST.",
  });
  assert.equal(mail.subject, "Re: Quote request (2611056309) - TEST 1 Test Street");
  assert.match(mail.text, /\$165\.00 including GST/);
  assert.match(mail.text, /PDF/);
});

test("the quote draft is asked to ignore the job title and internal test notes", async () => {
  const previous = process.env.GEMINI_SMS_API_KEY;
  process.env.GEMINI_SMS_API_KEY = "test-key";
  let prompt = "";
  try {
    await draftQuoteSections({
      kind: "rough",
      brief: "Kitchen mixer tap",
      library: "",
      title: "Bathroom Vanity Tap, Laundry Door Hinge",
    }, (async (_input: RequestInfo | URL, init?: RequestInit) => {
      prompt = String(init?.body ?? "");
      return new Response(JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"serviceOverview":"We will supply and install a kitchen mixer tap.","workItems":[{"title":"Supply and install","desc":"We will supply and install a kitchen mixer tap."},{"title":"","desc":""},{"title":"","desc":""}],"materials":"","notes":["","",""]}' }] } }],
      }));
    }) as typeof fetch);
  } finally {
    if (previous === undefined) delete process.env.GEMINI_SMS_API_KEY;
    else process.env.GEMINI_SMS_API_KEY = previous;
  }
  assert.match(prompt, /Do not add work items from the job title/);
  assert.match(prompt, /Kitchen mixer tap/);
  assert.match(prompt, /context only, not a work item/);
});

test("job search matches address, tenant, or title", () => {
  const jobs = [
    { business: "emoro", jobId: "1", title: "Kitchen mixer", address: "TEST 1 Test Street", tenant: "Alex" },
    { business: "emporo", jobId: "2", title: "Hot water", address: "9 Hill Court", tenant: "Sam" },
  ];
  assert.equal(filterJobSearch(jobs, "").length, 0);
  assert.equal(filterJobSearch(jobs, "test street")[0]?.jobId, "1");
  assert.equal(filterJobSearch(jobs, "sam")[0]?.jobId, "2");
  assert.equal(filterJobSearch(jobs, "mixer")[0]?.title, "Kitchen mixer");
});
