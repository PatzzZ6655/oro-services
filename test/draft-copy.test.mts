import assert from "node:assert/strict";
import test from "node:test";
import { appendQuoteNote, attachPhotoFacts, quoteReplaceRequests, stripAmounts, suggestAdditions } from "@/lib/jobs-app/draft-copy";
import { photoFactsFromBook, photoFactsText, photoNotesText } from "@/lib/jobs-app/photo-facts";
import { emptyPhotoBook, addPhotoIssue, attachPhotoFile } from "@/lib/jobs-app/photo-book";
import { quoteHookBody, quoteHookEnv } from "@/lib/jobs-app/quote-doc";

test("photo notes split on commas and name before and after", () => {
  const created = addPhotoIssue(emptyPhotoBook("emoro", "a".repeat(32), "Kitchen leak"), "Ground Floor", "Kitchen", "漏水, washer, 测试通过", "issue-001");
  if ("error" in created) throw new Error(created.error);
  const withPhoto = attachPhotoFile(created, { issueId: "issue-001", angleId: "angle-001", side: "before", fileId: "beforefile1" });
  if ("error" in withPhoto) throw new Error(withPhoto.error);
  const facts = photoFactsFromBook(withPhoto);
  assert.equal(facts[0]?.label, "Ground Floor · Kitchen");
  assert.match(facts[0]?.text ?? "", /漏水\. washer\. 测试通过/);
  assert.match(facts[0]?.text ?? "", /Before photo on file/);
  assert.match(facts[0]?.text ?? "", /After photo not on file/);
  assert.match(photoFactsText(facts), /Site photo record/);
  assert.match(photoNotesText(facts), /漏水/);
  assert.equal(photoNotesText(facts).includes("Before photo"), false);
  const tasks = attachPhotoFacts([{ label: "Callout", text: "Attended." }], facts);
  assert.equal(tasks[1]?.label, "Ground Floor · Kitchen");
  assert.equal(stripAmounts("Labour $180 and GST"), "Labour and GST");
});

test("suggested additions skip a clause already in the draft", () => {
  const clauses = [
    { title: "Test", text: "Water was restored and tested with no leaks.", when: "" },
    { title: "Keys", text: "Keys were returned to the agency.", when: "" },
  ];
  const picked = suggestAdditions("Water was restored and tested with no leaks.", clauses);
  assert.deepEqual(picked, ["Keys were returned to the agency."]);
});

test("suggested additions rank by the job notes and append instead of replacing note 1", () => {
  const clauses = [
    { title: "Paint", text: "Paint colour to be confirmed before the work starts.", when: "painting" },
    { title: "Keys", text: "Keys will be returned to the agency after the work.", when: "key return" },
  ];
  const picked = suggestAdditions("", clauses, "Collect the keys from the agency lockbox.");
  assert.equal(picked[0], "Keys will be returned to the agency after the work.");
  const notes = appendQuoteNote(["Leave access for the tenant.", "", ""], picked[0] ?? "");
  assert.equal(notes[0], "Leave access for the tenant.");
  assert.equal(notes[1], "Keys will be returned to the agency after the work.");
  const full = appendQuoteNote(["One", "Two", "Three"], "A further access note.");
  assert.equal(full[0], "One");
  assert.match(full[2] ?? "", /A further access note/);
});

test("quote placeholders stay the hand-filled tokens and amounts stay blank", () => {
  const requests = quoteReplaceRequests({
    service_overview: "Replace the kitchen tap washer. $240",
    work_item_1_title: "Kitchen tap",
    main_materials: "",
  });
  assert.equal(requests.length, 11);
  assert.equal(requests[0]?.replaceAllText.containsText.text, "{{service_overview}}");
  assert.equal(requests[0]?.replaceAllText.replaceText.includes("$"), false);
  assert.equal(requests[0]?.replaceAllText.replaceText.includes("240"), false);
  const hook = quoteHookBody({ pageId: "page-1", quoteId: "EMB_Q_0063", customer: "Ada", address: "1 Test St", issueDate: "2026-11-29", validUntil: "2026-12-13" });
  const data = hook.data as { id: string; properties: { "Quoted Amount": { number: null }; "Due Date": { formula: { date: { start: string } } } } };
  assert.equal(data.id, "page-1");
  assert.equal(data.properties["Quoted Amount"].number, null);
  assert.equal(data.properties["Due Date"].formula.date.start, "2026-12-13");
  assert.equal(quoteHookEnv("emoro", "one"), "MAKE_QUOTE_EMORO_ONE_URL");
  assert.equal(quoteHookEnv("emporo", "two"), "MAKE_QUOTE_EMPORO_TWO_URL");
});
