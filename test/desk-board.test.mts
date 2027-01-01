import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { customerEmailTitlesFromPages } from "@/lib/jobs-app/clients";
import {
  deskAmountInc,
  deskContactPending,
  deskInvoiceFromPage,
  deskKeyPickup,
  deskMatchesQuick,
  deskMelbourneDay,
  deskMoney,
  deskOverdue,
  deskPanelAfter,
  deskMainChoices,
  deskMainLabels,
  deskPm,
  deskQuoteFromPage,
  deskRowsForQuick,
  deskThisWeek,
  deskWeekStart,
  type DeskRow,
} from "@/lib/jobs-app/desk-list";

const today = "2026-12-13";

function row(patch: Partial<DeskRow> & Pick<DeskRow, "status">): DeskRow {
  return {
    jobId: "job-1",
    business: "emoro",
    address: "TEST 1 Edge St",
    title: "TEST 1 Edge St",
    test: true,
    main: "in_progress",
    quote: null,
    invoices: [],
    ...patch,
  };
}

test("a row click or Details opens the panel, and Esc or Close clears it", () => {
  assert.equal(deskPanelAfter("", "row", "job-1"), "job-1");
  assert.equal(deskPanelAfter("", "details", "job-1"), "job-1");
  assert.equal(deskPanelAfter("job-1", "escape"), "");
  assert.equal(deskPanelAfter("job-1", "close"), "");
  assert.equal(deskPanelAfter("job-1", "row", "job-2"), "job-2");
});

test("quick chips use the scheduled day, finished status, overdue invoice, and key pickup", () => {
  assert.equal(deskWeekStart(today), "2026-12-07");
  assert.equal(deskThisWeek("2026-12-07", today), true);
  assert.equal(deskThisWeek("2026-12-13", today), true);
  assert.equal(deskThisWeek("2026-12-14", today), false);
  assert.equal(deskThisWeek("2026-12-06", today), false);
  const todayRow = row({ status: "In Progress", scheduled: "2026-12-13T09:00:00+11:00", main: "in_progress" });
  const finish = row({ status: "Mark as Job Finish", main: "finished", scheduled: "2026-12-01" });
  const late = row({
    status: "Invoicing (final)",
    main: "invoicing",
    invoices: [{ pageId: "i", jobId: "job-1", number: "INV", docId: "", pdfUrl: "", dueOn: "2026-12-01", paidOn: "", docStatus: "Sent (Final Tax Invoice)" }],
  });
  const draft = row({
    status: "Invoicing (final)",
    main: "invoicing",
    invoices: [{ pageId: "i", jobId: "job-1", number: "INV", docId: "", pdfUrl: "", dueOn: "2026-12-01", docStatus: "Draft" }],
  });
  const keys = row({ status: "Quoting (Collect Key)", main: "quoting", vacant: false });
  const returning = row({ status: "In Progress (Return Key)", main: "in_progress" });
  assert.equal(deskMatchesQuick(todayRow, "today", today), true);
  assert.equal(deskMatchesQuick(todayRow, "week", today), true);
  assert.equal(deskMatchesQuick(finish, "to_invoice", today), true);
  assert.equal(deskMatchesQuick(todayRow, "to_invoice", today), false);
  assert.equal(deskMatchesQuick(late, "overdue", today), true);
  assert.equal(deskMatchesQuick(draft, "overdue", today), false);
  assert.equal(deskOverdue(row({ status: "Overdued", main: "invoicing" }), today), true);
  assert.equal(deskKeyPickup(keys), true);
  assert.equal(deskKeyPickup(row({ status: "In Progress", vacant: true })), true);
  assert.equal(deskKeyPickup(returning), false);
  const both = deskRowsForQuick([todayRow, finish], ["today", "to_invoice"], today);
  assert.equal(both.length, 0);
  assert.equal(deskRowsForQuick([todayRow, finish], [], today).length, 2);
});

test("contact pending is only a placeholder tenant, and a blank name is left alone", () => {
  assert.equal(deskContactPending({ status: "New Work Order", tenantName: "", tenantEmail: "" }), false);
  assert.equal(deskContactPending({ status: "Contacting Tenant 1", tenantName: "Maya Chen", tenantEmail: "maya@example.com" }), false);
  assert.equal(deskContactPending({ status: "Contacting Tenant 0", tenantName: "Unknown", tenantEmail: "unknown@gmail.com" }), true);
  assert.equal(deskContactPending({ status: "In Progress", vacant: true, tenantName: "Vacant" }), false);
});

test("amount and PM stay blank unless the page actually has them", () => {
  const priced = row({
    status: "Quoting",
    pmEmail: "pm@agency.example",
    quote: { pageId: "q", jobId: "job-1", number: "Q1", docId: "", pdfUrl: "", amountInc: "110.00", customer: "" },
    invoices: [{ pageId: "i", jobId: "job-1", number: "I1", docId: "", pdfUrl: "", amountInc: "220.00", customer: "Harbour Property" }],
  });
  assert.equal(deskAmountInc(priced), "220.00");
  assert.equal(deskMoney("220.00").includes("220"), true);
  assert.equal(deskMoney(""), "");
  assert.equal(deskPm(priced), "Harbour Property");
  assert.equal(deskPm(row({ status: "Quoting", pmEmail: "pm@agency.example" })), "pm@agency.example");
  assert.equal(deskPm(row({ status: "Quoting", pmEmail: "JGao@BarryPlant.com.au" }), { "jgao@barryplant.com.au": "Barry Plant - Jane Gao" }), "Barry Plant - Jane Gao");
  assert.equal(deskPm(row({ status: "Quoting", pmEmail: "pm@agency.example" }), { "other@agency.example": "Other Agency" }), "pm@agency.example");
  assert.equal(deskPm(row({ status: "Quoting" })), "—");
  const quote = deskQuoteFromPage({
    id: "page",
    properties: {
      Job: { relation: [{ id: "job-1" }] },
      "Quote ID": { title: [{ plain_text: "TEST_Q_1" }] },
      "Quoted Amount (inc GST)": { formula: { type: "number", number: 110 } },
      "Customer Name (rollup)": { rollup: { array: [{ title: [{ plain_text: "Harbour" }] }] } },
    },
  });
  assert.equal(quote?.amountInc, "110.00");
  assert.equal(quote?.customer, "Harbour");
  const invoice = deskInvoiceFromPage({
    id: "inv",
    properties: {
      Job: { relation: [{ id: "job-1" }] },
      "Invoice ID": { title: [{ plain_text: "TEST_INV_1" }] },
      "Due Date": { formula: { date: { start: "2026-12-01" } } },
      "Paid Date": { date: { start: "" } },
      Status: { select: { name: "Sent (Final Tax Invoice)" } },
      "Overdue 30+": { formula: { boolean: true } },
    },
  });
  assert.equal(invoice?.dueOn, "2026-12-01");
  assert.equal(invoice?.overdueLong, true);
  assert.equal(deskOverdue(row({ status: "Invoicing (final)", invoices: invoice ? [invoice] : [] }), today), true);
});

test("the desktop board opens one panel and keeps every current action", () => {
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  assert.match(board, /onClick=\{onOpen\}/);
  assert.match(board, /role="dialog"/);
  assert.match(board, /Escape/);
  assert.match(board, />Details</);
  assert.match(board, /w-full border-separate/);
  assert.equal(board.includes("min-w-max"), false);
  assert.match(board, /sticky right-0/);
  assert.match(board, /aria-label="Close details"/);
  assert.match(desk, /<DeskBoard/);
  assert.match(desk, /<DeskDetail/);
  assert.equal(desk.includes("<DocActions"), false);
  assert.match(desk, /min-\[1100px\]:hidden/);
  assert.match(desk, /<PhoneBoard/);
  assert.match(desk, /flex flex-wrap items-center gap-2/);
  assert.equal(desk.includes("Open this list on a desktop screen"), false);
  const phone = board.slice(board.indexOf("export function PhoneBoard"), board.indexOf("function PhoneCard"));
  assert.match(phone, /Open job/);
  assert.match(phone, /\/jobs\/job\//);
  assert.match(phone, /phoneOpenJob/);
  assert.match(phone, /phoneDeskWork/);
  assert.match(phone, /showInvoiceStatus/);
  assert.match(phone, /<DeskSummary/);
  assert.match(board, /function ScheduleLink/);
  const schedule = board.slice(board.indexOf(">Schedule</h3>"), board.indexOf('title="Keys"'));
  assert.match(schedule, /<ScheduleLink/);
  assert.match(board, /target="_blank" rel="noopener noreferrer" className="mt-0.5 inline-flex text-sm font-semibold text-slate-900"/);
  assert.match(phone, /copyJobLabel/);
  const desktopPanel = board.slice(board.indexOf("export function DeskBoard"), board.indexOf("function DeskTableRow"));
  assert.equal(desktopPanel.includes("copyJobLabel"), false);
  assert.equal(desktopPanel.includes(">Actions<"), false);
  assert.equal(desktopPanel.includes("showDocuments={false}"), true);
  assert.equal(desktopPanel.includes("showKeys={false}"), true);
  assert.equal(desk.includes(">Status</h3>"), false);
  assert.equal(desk.includes("StatusCatchUp"), false);
  const jobSection = board.slice(board.indexOf('title="Job"'), board.indexOf('title="People"'));
  assert.match(jobSection, /label="Status"/);
  assert.match(jobSection, /StatusCatchUp/);
  assert.match(jobSection, /tone="desk"/);
  assert.equal(jobSection.includes('label="Scheduled"'), false);
  assert.match(schedule, /label="Scheduled"/);
  assert.match(board, /collapsible=\{editStatus\}/);
  assert.match(board, /aria-expanded=\{open\}/);
  assert.match(board, /Collapse \$\{title\}/);
  assert.match(board, /useState\(true\)/);
  assert.match(board, /open \? "▾" : "▸"/);
  assert.match(board, /desk-heading/);
  assert.match(board, /desk-panel/);
  assert.match(desk, /desk-amount/);
  assert.match(desk, /useState\(false\)/);
  assert.match(desk, /aria-label=\{keysOpen \? "Collapse Keys" : "Expand Keys"\}/);
  assert.match(desk, /keysOpen \? "▾" : "▸"/);
  assert.match(desk, /hidden=\{!keysOpen\}/);
  assert.equal(board.indexOf("StatusCatchUp") < board.indexOf('title="People"'), true);
  assert.equal(phone.includes("StatusCatchUp"), false);
  assert.equal(desk.indexOf("Key pickup date") < desk.indexOf("More actions"), true);
  assert.equal(desk.indexOf("Accepted / Rejected") < desk.indexOf(">Tax Invoice</h3>"), true);
  assert.equal(desk.indexOf("{quoteStatus}") < desk.indexOf("Accepted / Rejected"), true);
  assert.equal(desk.includes(">Edit</a>"), true);
  assert.equal(desk.indexOf("desk-label\">Quote") < desk.indexOf("Create or import"), true);
  assert.equal(desk.indexOf("Create or import") < desk.indexOf("Open Quote workspace"), true);
  assert.equal(desk.indexOf("Open Quote workspace") < desk.indexOf("Quick quote (legacy)"), true);
  assert.equal(desk.indexOf("Quick quote (legacy)") < desk.indexOf("Import quote from email"), true);
  assert.equal(desk.indexOf("Import quote from email") < desk.indexOf("Flourish quote"), true);
  assert.equal(desk.indexOf("Flourish quote") < desk.indexOf('quoteGroup}>Variation'), true);
  assert.equal(desk.indexOf('quoteGroup}>Variation') < desk.indexOf('quoteGroup}>Aftercare'), true);
  assert.equal(desk.includes('label="Variation 1"'), true);
  assert.equal(desk.includes("Create Variation 1"), true);
  assert.equal(desk.includes("Create Variation 2"), true);
  assert.equal(desk.includes(">Variation</button>"), false);
  assert.match(desk, /cursor-pointer/);
  assert.match(desk, /rounded-xl border border-slate-200 bg-white/);
  assert.equal(desk.includes('quote.source !== "flourish"'), true);
  assert.match(readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8"), /quoteDocRefresh/);
  assert.equal(readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8").includes("Updating this PDF is only for a TEST job"), false);
  assert.equal(desk.includes('label="Variation 2"'), true);
  assert.equal(desk.includes('label="Fence"'), true);
  assert.equal(desk.includes('label="Aftercare"'), true);
  assert.match(desk, /quoteGroup\}>Flourish/);
  assert.match(desk, />Edit</);
  assert.match(desk, /kind: "flourish"/);
  assert.match(desk, /kind: "variation1"/);
  assert.match(desk, /kind: "aftercare"/);
  assert.match(readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8"), /fillFlourishPdf/);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/quote-doc.ts", import.meta.url), "utf8"), /Doc ID \(Variation 1\)/);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/quote-doc.ts", import.meta.url), "utf8"), /Doc ID \(Aftercare\)/);
  assert.equal(desk.includes("<ActionHint id=\"quoteVariation\" />\n              {confirm"), false);
  assert.match(desk, /aria-label="Accepted \/ Rejected"/);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8"), /applyLatestDocumentAmounts/);
  assert.match(readFileSync(new URL("../src/app/jobs/api/docs/route.ts", import.meta.url), "utf8"), /applyLatestDocumentAmounts\(owned\)/);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8"), /notion\?\.docId/);
  const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
  const jobsLayout = readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8");
  assert.match(jobsLayout, /jobs-ui/);
  assert.match(css, /\.jobs-ui :is\(a\[href\], button, select, summary/);
  assert.match(css, /:disabled/);
  const people = readFileSync(new URL("../src/components/jobs/desk-people-contacts.tsx", import.meta.url), "utf8");
  assert.equal(people.includes("rounded-lg border border-slate-300"), false);
  assert.equal(people.includes("text-sm font-semibold underline"), false);
  assert.match(people, /rounded-xl border border-slate-200 bg-white/);
  const mute = readFileSync(new URL("../src/components/jobs/tenant-mute.tsx", import.meta.url), "utf8");
  assert.match(mute, /tone === "desk"/);
  assert.match(mute, /col-span-2/);
  assert.match(mute, /choiceButtonClass/);
  assert.match(mute, /aria-pressed=\{Boolean\(phoneMuted\)\}/);
  assert.match(board, /tone="desk"/);
  assert.match(people, /rounded-xl border border-slate-200/);
  const hint = readFileSync(new URL("../src/components/jobs/action-hint.tsx", import.meta.url), "utf8");
  assert.equal(hint.includes("text-neutral-500"), false);
  assert.match(hint, /text-slate-500/);
  assert.match(desk, />Quote</);
  assert.match(desk, />Tax Invoice</);
  assert.equal(desk.indexOf(">Quote<") < desk.indexOf("Open Quote workspace"), true);
  assert.equal(desk.indexOf('quotes.filter((quote) => quote.source !== "flourish")') < desk.indexOf("Open Quote workspace"), true);
  assert.equal(desk.indexOf(">Create Tax Invoice</button>") < desk.indexOf("{invoices.map"), true);
  assert.equal(desk.includes("rounded-2xl border border-black p-3"), false);
  const more = desk.slice(desk.indexOf("More actions"));
  assert.match(more, /copyJobLabel/);
  assert.match(more, /\/jobs\/new\?from=/);
  assert.match(more, /target="_blank" rel="noopener noreferrer"/);
  assert.equal(more.includes("Import quote from email"), false);
  assert.equal(more.includes("Flourish quote"), false);
  assert.equal(desk.indexOf("Import quote from email") > desk.indexOf(">Quote</h3>"), true);
  assert.equal(desk.indexOf("Import quote from email") < desk.indexOf(">Tax Invoice</h3>"), true);
  assert.equal(desk.indexOf("Flourish quote") > desk.indexOf(">Quote</h3>"), true);
  assert.equal(desk.indexOf("Flourish quote") < desk.indexOf(">Tax Invoice</h3>"), true);
  assert.match(desk, /quoteImportEmptyLabel/);
  assert.equal(desk.includes("No stored email on this job."), false);
  const hints = readFileSync(new URL("../src/lib/job-action-hints.ts", import.meta.url), "utf8");
  assert.match(hints, /无可引用的相关email/);
  assert.equal(phone.includes("sms:"), false);
  assert.equal(/Mark as paid|Write quote|Save status|Flourish|Aftercare|Reminder|DocActions|Mark accepted/.test(phone), false);
  const card = board.slice(board.indexOf("function PhoneCard"));
  assert.match(card, /phoneTelHref/);
  assert.match(card, /href=\{dial\}/);
  assert.match(card, /mapsHref/);
  assert.equal(card.includes("sms:"), false);
  for (const label of ["Create formal quote", "Create Tax Invoice", "Import quote from email", "Mark accepted", "Mark as paid", "Undo paid", "Reminder preview", "Variation", "Flourish quote", "Aftercare quote", "Approved", "Rejected"]) {
    assert.equal(desk.includes(label), true, label);
  }
  assert.equal(desk.includes("invoice.sent && invoice.pdfUrl && !invoice.paidAt"), true);
  assert.equal(desk.includes("quote.status === \"accepted\""), true);
  assert.equal(board.includes("Sample data"), false);
  assert.equal(desk.includes("Sample data"), false);
  assert.equal(deskMelbourneDay(new Date("2026-12-13T00:30:00+11:00")), "2026-12-13");
});

test("the desktop list uses work, steps, and English status chips", () => {
  const board = readFileSync(new URL("../src/components/jobs/desk-board.tsx", import.meta.url), "utf8");
  const desk = readFileSync(new URL("../src/components/jobs/desk-list.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../src/lib/jobs-app/desk-load.ts", import.meta.url), "utf8");
  const home = readFileSync(new URL("../src/components/internal/portal-home.tsx", import.meta.url), "utf8");
  assert.match(board, /deskWorkLabel/);
  assert.match(board, />Steps</);
  assert.match(board, /Address stays visible/);
  assert.match(board, /DeskPeopleContacts/);
  assert.match(board, /deskPanelWork/);
  assert.equal(board.includes("label=\"Tenant\""), false);
  const peoplePanel = readFileSync(new URL("../src/components/jobs/desk-people-contacts.tsx", import.meta.url), "utf8");
  assert.match(peoplePanel, /contact.role === "tenant"/);
  assert.match(peoplePanel, /sameDeskTenant/);
  assert.match(readFileSync(new URL("../src/lib/jobs-app/desk-tenants.ts", import.meta.url), "utf8"), /export function deskTenantsShown/);
  assert.match(peoplePanel, /TenantMuteControls/);
  assert.match(peoplePanel, /tenants.length > 1 \? `Tenant \$\{index \+ 1\}` : "Tenant"/);
  assert.equal(peoplePanel.indexOf("PM / agency") < peoplePanel.indexOf("tenants.map"), true);
  const people = readFileSync(new URL("../src/components/jobs/desk-people-contacts.tsx", import.meta.url), "utf8");
  assert.match(people, /Temporary contact/);
  assert.match(people, /Add \{labels\[role\]\.toLowerCase\(\)\}/);
  assert.match(people, /action: "edit"/);
  assert.match(people, /action: "add"/);
  assert.equal(people.includes("sms"), false);
  assert.equal(board.includes(">Tenant</th>"), false);
  assert.equal(board.includes(">PM / agency</th>"), false);
  assert.match(board, /sticky left-0/);
  assert.match(board, /deskMainLabels/);
  assert.equal(board.includes("mainStatusLabels"), false);
  assert.match(board, /catchUpDoLabel/);
  assert.match(board, /line-clamp-3/);
  assert.match(desk, /customerTitles/);
  assert.match(route, /bookSkippedAt/);
  assert.match(route, /smsSkippedAt/);
  assert.match(route, /completionEmailed/);
  assert.match(route, /introAt/);
  assert.match(route, /loadCustomerEmailTitles/);
  assert.match(home, /mainStatusLabels/);
  assert.equal(deskMainLabels.new, "New");
  assert.equal(deskMainLabels.contacting, "Contacting Tenant");
  assert.equal(deskMainLabels.quoting, "Quoting");
  assert.equal(deskMainLabels.in_progress, "In Progress");
  assert.equal(deskMainLabels.finished, "Finished, to invoice");
  assert.equal(deskMainLabels.invoicing, "Invoicing");
  assert.equal(deskMainLabels.complete, "Complete");
  assert.equal(deskMainLabels.closed, "Closed");
  assert.deepEqual(deskMainChoices([{ main: "quoting" }, { main: "new" }]).map((choice) => choice.label), ["All", "New", "Quoting"]);
  assert.equal(desk.includes("deskListMainChoices"), true);
  assert.equal(desk.includes("Loading Complete jobs"), true);
  assert.deepEqual(customerEmailTitlesFromPages([
    { properties: { Customer: { title: [{ plain_text: "Barry Plant - Jane Gao" }] }, Email: { email: "JGao@BarryPlant.com.au" } } },
    { properties: { Customer: { title: [{ plain_text: "Skip blank" }] }, Email: { email: "" } } },
  ]), { "jgao@barryplant.com.au": "Barry Plant - Jane Gao" });
});
