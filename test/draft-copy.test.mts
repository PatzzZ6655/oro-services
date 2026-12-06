import assert from "node:assert/strict";
import test from "node:test";
import { appendQuoteNote, attachPhotoFacts, cleanQuoteProse, presentSuggestion, quoteReplaceRequests, stripAmounts, suggestAdditions, suggestionFills } from "@/lib/jobs-app/draft-copy";
import { englishInvoiceDictation, invoicePhotoDictation, photoFactsFromBook, photoFactsText, photoNotesText } from "@/lib/jobs-app/photo-facts";
import { emptyPhotoBook, addPhotoIssue, attachPhotoFile } from "@/lib/jobs-app/photo-book";
import { blankAmountSentences, quoteAddressee, quoteCustomerToken, quoteDateUpdates, quoteHookBody, quoteHookEnv } from "@/lib/jobs-app/quote-doc";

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

test("invoice dictation starts from before notes and the after photo status", () => {
  const ensuite = addPhotoIssue(emptyPhotoBook("emoro", "42691037f9ca81088198eee20eec5c6a", "Vanity"), "Ground Floor", "Ensuite", "vanity tap cartridge", "issue-ensuite");
  if ("error" in ensuite) throw new Error(ensuite.error);
  const withBefore = attachPhotoFile(ensuite, { issueId: "issue-ensuite", angleId: "angle-ensuite", side: "before", fileId: "beforefile1" });
  if ("error" in withBefore) throw new Error(withBefore.error);
  const withAfter = attachPhotoFile(withBefore, { issueId: "issue-ensuite", angleId: "angle-ensuite", side: "after", fileId: "afterfile1" });
  if ("error" in withAfter) throw new Error(withAfter.error);
  const laundry = addPhotoIssue(withAfter, "Ground Floor", "Laundry", "门铰链 door hinge", "issue-laundry");
  if ("error" in laundry) throw new Error(laundry.error);
  const text = invoicePhotoDictation(photoFactsFromBook(laundry));
  assert.match(text, /Ground Floor · Ensuite\nBefore: vanity tap cartridge\nAfter: photo on file/);
  assert.match(text, /Ground Floor · Laundry\nBefore: 门铰链 door hinge\nAfter: photo not on file/);
  assert.equal(invoicePhotoDictation([]), "");
  const blank = addPhotoIssue(emptyPhotoBook("emoro", "a".repeat(32), "Blank"), "Ground Floor", "Kitchen", "", "issue-blank");
  if ("error" in blank) throw new Error(blank.error);
  assert.equal(invoicePhotoDictation(photoFactsFromBook(blank)), "");
  assert.equal(englishInvoiceDictation("The tap was replaced."), "The tap was replaced.");
  assert.match(englishInvoiceDictation("门铰链 door hinge"), /^Write the tax invoice in English only\./);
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

test("quote fill covers a blank name, a stale date, an empty scope line, an empty material, a blank amount, and bracket suggestions", () => {
  assert.equal(quoteAddressee({ tenant: "", agency: "Barry Plant", address: "12 Smith St" }), "Barry Plant");
  assert.equal(quoteAddressee({ tenant: "", agency: "", address: "12 Smith St" }), "12 Smith St");
  assert.equal(quoteCustomerToken(""), "customer_name");
  const dates = quoteDateUpdates("Issued 2026-11-28. Valid until 2026-12-12.", "2026-11-28", "2026-11-29");
  assert.deepEqual(dates, [
    { from: "2026-11-28", to: "2026-11-29" },
    { from: "2026-12-12", to: "2026-12-13" },
  ]);
  assert.equal(cleanQuoteProse("Ensuite: replace the cartridge\n: \nLaundry:"), "Ensuite: replace the cartridge");
  const materials = quoteReplaceRequests({ main_materials: "" });
  assert.equal(materials.some((request) => request.replaceAllText.containsText.text === "Supply of {{main_materials}} as required" && request.replaceAllText.replaceText === ""), true);
  assert.equal(cleanQuoteProse("Supply of  as required"), "");
  const priced = "The scope is listed. Variations exceeding $  need a new approval. Work can start.";
  assert.match(blankAmountSentences(priced)[0] ?? "", /exceeding \$/);
  assert.equal(cleanQuoteProse(priced).includes("exceeding $"), false);
  assert.match(cleanQuoteProse(priced), /Work can start/);
  const clauses = [
    { title: "Tap", text: "We will replace the tap cartridge at [address].", when: "tap" },
    { title: "Paint", text: "Paint the fence in [fence colour].", when: "paint" },
    { title: "Keys", text: "Keys will be returned to the agency.", when: "keys" },
  ];
  const picked = suggestAdditions("We will replace the ensuite tap.", clauses, "ensuite tap cartridge", {
    minScore: 1,
    fills: suggestionFills({ address: "12 Smith St" }),
  });
  assert.deepEqual(picked, ["We will replace the tap cartridge at 12 Smith St."]);
  assert.equal(presentSuggestion("Paint the fence in [fence colour].", {}), "");
  const scope = [
    { title: "Tap", text: "Isolate the water and replace the cartridge.", when: "tap cartridge" },
    { title: "Hinge", text: "Re-secure the loose door hinge and test the swing.", when: "hinge" },
    { title: "Rainfall", text: "Carry out a rainfall test on the roof flashing.", when: "roof" },
    { title: "Deck", text: "Deck coating aftercare: keep the coating dry.", when: "deck coating" },
    { title: "Gas", text: "Gas work must be certified before the appliance is used.", when: "gas" },
    { title: "General", text: "The work will be completed after approval.", when: "general work" },
  ];
  const relevant = suggestAdditions(
    "Replace the vanity tap and the laundry door hinge.",
    scope,
    "bathroom vanity tap cartridge and laundry door hinge",
    { minScore: 1 },
  );
  assert.equal(relevant.some((line) => /cartridge/i.test(line)), true);
  assert.equal(relevant.some((line) => /hinge/i.test(line)), true);
  assert.equal(relevant.some((line) => /rain|roof|deck|coat|gas/i.test(line)), false);
  assert.equal(relevant.some((line) => /after approval/i.test(line)), false);
  const gasJob = suggestAdditions("Install the gas cooktop.", scope, "gas cooktop", { minScore: 1 });
  assert.deepEqual(gasJob, ["Gas work must be certified before the appliance is used."]);
});

test("quote placeholders stay the hand-filled tokens and amounts stay blank", () => {
  const requests = quoteReplaceRequests({
    service_overview: "Replace the kitchen tap washer. $240",
    work_item_1_title: "Kitchen tap",
    main_materials: "",
  });
  assert.equal(requests[0]?.replaceAllText.containsText.text, "{{service_overview}}");
  assert.equal(requests.some((request) => request.replaceAllText.containsText.text === "Supply of {{main_materials}} as required"), true);
  assert.equal(requests.some((request) => request.replaceAllText.containsText.text === "{{main_materials}}"), false);
  assert.equal(requests[0]?.replaceAllText.replaceText.includes("$"), false);
  assert.equal(requests[0]?.replaceAllText.replaceText.includes("240"), false);
  const priced = quoteReplaceRequests({ job_specific_note_1: "Total: $330.00 including GST.", service_overview: "Replace the tap. $240" });
  const note = priced.find((request) => request.replaceAllText.containsText.text === "{{job_specific_note_1}}");
  assert.equal(note?.replaceAllText.replaceText, "Total: $330.00 including GST.");
  const hook = quoteHookBody({ pageId: "page-1", quoteId: "EMB_Q_0063", customer: "Ada", address: "1 Test St", issueDate: "2026-11-29", validUntil: "2026-12-13" });
  const data = hook.data as { id: string; properties: { "Quoted Amount": { number: null }; "Due Date": { formula: { date: { start: string } } } } };
  assert.equal(data.id, "page-1");
  assert.equal(data.properties["Quoted Amount"].number, null);
  assert.equal(data.properties["Due Date"].formula.date.start, "2026-12-13");
  assert.equal(quoteHookEnv("emoro", "one"), "MAKE_QUOTE_EMORO_ONE_URL");
  assert.equal(quoteHookEnv("emporo", "two"), "MAKE_QUOTE_EMPORO_TWO_URL");
});
