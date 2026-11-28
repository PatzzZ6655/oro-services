import assert from "node:assert/strict";
import test from "node:test";
import { attachPhotoFacts, quoteReplaceRequests, stripAmounts, suggestAdditions } from "@/lib/jobs-app/draft-copy";
import { photoFactsFromBook, photoFactsText } from "@/lib/jobs-app/photo-facts";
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
  const hook = quoteHookBody({ quoteId: "Q1", customer: "Ada", address: "1 Test St", issueDate: "2026-11-29" });
  const properties = (hook.data as { properties: { "Quoted Amount": { number: null } } }).properties;
  assert.equal(properties["Quoted Amount"].number, null);
  assert.equal(quoteHookEnv("emoro", "one"), "MAKE_QUOTE_EMORO_ONE_URL");
  assert.equal(quoteHookEnv("emporo", "two"), "MAKE_QUOTE_EMPORO_TWO_URL");
});
