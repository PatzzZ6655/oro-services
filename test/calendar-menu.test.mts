import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mapsHref } from "@/lib/jobs-app/address";
import {
  calendarCallHref,
  calendarDisplayPhone,
  calendarHoldMs,
  calendarJobFromHref,
  calendarMenuActions,
  calendarMenuContactActions,
  calendarMenuHeaderContacts,
  calendarMenuHref,
  calendarMenuJob,
  calendarMoved,
} from "@/lib/jobs-app/calendar-menu";
import { photoFileName } from "@/lib/jobs-app/photo-book";
import { photoModeStep, photoTag, photosHref } from "@/lib/jobs-app/photo-tag";

const job = calendarMenuJob({
  jobHref: "/jobs/job/42691037-f9ca-8108-8198-eee20eec5c6a?business=emoro",
  address: "12 Test Street, Richmond VIC 3121",
  title: "TEST tap leak",
});

test("calendar job menu reads the job link and builds the job actions", () => {
  assert.ok(job);
  assert.equal(job?.jobId, "42691037f9ca81088198eee20eec5c6a");
  assert.equal(job?.business, "emoro");
  assert.equal(calendarJobFromHref("/jobs/job/abc?business=personal"), null);
  assert.equal(calendarMenuJob({ address: "12 Test Street" }), null);
  const tray = calendarMenuJob({ jobId: "aa-bb", business: "emporo", address: "8 Pipe Road", title: "Leak" });
  assert.equal(tray?.jobId, "aabb");
  assert.equal(tray?.business, "emporo");
  const actions = calendarMenuActions(job!);
  assert.deepEqual(actions.map((item) => item.label), [
    "Navigate (Maps)",
    "Copy address",
    "SMS",
    "Depart",
    "Leave",
    "Take photo Before",
    "Take photo After",
  ]);
  assert.equal(calendarMenuHref("maps", job!), mapsHref(job!.address));
  assert.equal(calendarMenuHref("sms", job!), "/sms?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  assert.equal(calendarMenuHref("depart", job!), "/jobs/depart?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  assert.equal(calendarMenuHref("leave", job!), "/jobs/leave?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  assert.equal(calendarMenuHref("before", job!), "/jobs/photos?job=42691037f9ca81088198eee20eec5c6a&tag=before");
  assert.equal(calendarMenuHref("after", job!), "/jobs/photos?job=42691037f9ca81088198eee20eec5c6a&tag=after");
  assert.equal(calendarHoldMs >= 400 && calendarHoldMs <= 600, true);
  assert.equal(calendarMoved(3, 4), false);
  assert.equal(calendarMoved(12, 0), true);
  assert.deepEqual(job?.contacts, []);
  assert.equal(job?.smsHref, "");
  assert.deepEqual(calendarMenuContactActions(job!), []);
});

test("long-press menu shows Call and SMS for a real contact phone", () => {
  const withPhone = calendarMenuJob({
    jobHref: "/jobs/job/42691037-f9ca-8108-8198-eee20eec5c6a?business=emoro",
    address: "Unit 304/434-436 Burke Rd, Camberwell",
    title: "Camberwell",
    contacts: [{ name: "Ada Chen", phone: "0412345678" }],
    smsHref: "/sms?status=Scheduled&to=0412345678",
  });
  assert.ok(withPhone);
  assert.equal(calendarDisplayPhone("0412345678"), "0412 345 678");
  assert.equal(calendarCallHref("0412 345 678"), "tel:+61412345678");
  const actions = calendarMenuContactActions(withPhone!);
  assert.deepEqual(actions.map((item) => item.label), [
    "Call Ada Chen · 0412 345 678",
    "SMS Ada Chen · 0412 345 678",
  ]);
  assert.equal(actions[0]?.href, "tel:+61412345678");
  assert.equal(actions[1]?.href, "/sms?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  const direct = calendarMenuJob({
    jobId: "job-2",
    business: "emporo",
    address: "8 Pipe Road",
    contacts: [{ name: "Sam", phone: "0412 345 678" }, { name: "Lee", phone: "0498765432" }],
  });
  const smsLinks = calendarMenuContactActions(direct!);
  assert.equal(smsLinks[0]?.href, "tel:+61412345678");
  assert.equal(smsLinks.find((item) => item.id === "sms")?.href, "/sms?job=job2&business=emporo");
  const hidden = calendarMenuJob({
    jobId: "job-3",
    business: "emoro",
    address: "1 Vacant Street",
    contacts: [{ name: "Vacant", phone: "0400 000 000" }],
  });
  assert.deepEqual(hidden?.contacts, []);
  assert.deepEqual(calendarMenuContactActions(hidden!), []);
});

test("a job with a tenant phone keeps one Call row and one SMS chooser link", () => {
  const withPhone = calendarMenuJob({
    jobHref: "/jobs/job/42691037-f9ca-8108-8198-eee20eec5c6a?business=emoro",
    address: "Unit 304/434-436 Burke Rd, Camberwell",
    title: "Camberwell",
    contacts: [{ name: "Nicolene Labuschagne", phone: "0490 459 270" }],
    smsHref: "/sms?status=Scheduled&to=0490459270",
  });
  assert.ok(withPhone);
  const contactActions = calendarMenuContactActions(withPhone!);
  const jobActions = calendarMenuActions(withPhone!);
  const rows = [...contactActions, ...jobActions];
  const callActions = rows.filter((item) => item.href.startsWith("tel:"));
  const smsActions = rows.filter((item) => item.label === "SMS" || item.label.startsWith("SMS ") || item.href.startsWith("/sms?"));
  assert.equal(callActions.length, 1);
  assert.equal(callActions[0]?.label, "Call Nicolene Labuschagne · 0490 459 270");
  assert.equal(smsActions.length, 1);
  assert.equal(smsActions[0]?.label, "SMS Nicolene Labuschagne · 0490 459 270");
  assert.equal(smsActions[0]?.href, "/sms?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  assert.equal(jobActions.some((item) => item.id === "sms"), false);
  assert.deepEqual(calendarMenuHeaderContacts(withPhone!), []);
  const menu = readFileSync(new URL("../src/components/jobs/calendar-job-menu.tsx", import.meta.url), "utf8");
  assert.match(menu, /calendarMenuHeaderContacts\(job\)/);
  assert.match(menu, /headerContacts\.map/);
  assert.equal(menu.includes("PhoneValue"), false);
  assert.equal(menu.includes("contact.phone ? <"), false);
});

test("a job with no callable phone keeps one SMS chooser row", () => {
  const vacant = calendarMenuJob({
    jobHref: "/jobs/job/42691037-f9ca-8108-8198-eee20eec5c6a?business=emoro",
    address: "1 Vacant Street",
    contacts: [{ name: "Keys at office", phone: "" }],
  });
  assert.ok(vacant);
  assert.deepEqual(calendarMenuContactActions(vacant!), []);
  const jobActions = calendarMenuActions(vacant!);
  const smsActions = jobActions.filter((item) => item.id === "sms" || item.href.startsWith("/sms?"));
  assert.equal(smsActions.length, 1);
  assert.equal(smsActions[0]?.href, "/sms?job=42691037f9ca81088198eee20eec5c6a&business=emoro");
  assert.deepEqual(calendarMenuHeaderContacts(vacant!).map((contact) => contact.name), ["Keys at office"]);
});

test("calendar Detail sheet keeps one Call link per phone and one Text link", () => {
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const detail = calendar.slice(calendar.indexOf("function Detail("), calendar.indexOf("function SlotForm("));
  assert.match(detail, /calendarCallHref\(contact\.phone\)/);
  assert.equal((detail.match(/href=\{card\.smsHref\}/g) ?? []).length, 1);
  assert.equal((detail.match(/>Text</g) ?? []).length, 1);
  assert.equal(detail.includes("Call "), false);
  assert.equal((detail.match(/>SMS</g) ?? []).length, 0);
});

test("photos tag query selects Before or After and Drive names keep that side", () => {
  assert.equal(photoTag("before"), "before");
  assert.equal(photoTag("AFTER"), "after");
  assert.equal(photoTag("collage"), "");
  assert.equal(photoTag(""), "");
  assert.equal(photosHref("42691037-f9ca-8108-8198-eee20eec5c6a", "before"), "/jobs/photos?job=42691037f9ca81088198eee20eec5c6a&tag=before");
  assert.equal(photosHref("", "after"), "/jobs/photos?tag=after");
  assert.equal(photoModeStep("before"), "level");
  assert.equal(photoModeStep("after"), "places");
  assert.equal(photoFileName("Ground Floor", "Kitchen", photoTag("before") || "before", 0), "Ground Floor Kitchen before 1.jpg");
  assert.equal(photoFileName("Ground Floor", "Kitchen", photoTag("after") || "after", 1, "2026-12-19-0900"), "Ground Floor Kitchen after 2 2026-12-19-0900.jpg");
});

test("calendar and photos screens keep tap-to-open and wire the job menu", () => {
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  const menu = readFileSync(new URL("../src/components/jobs/calendar-job-menu.tsx", import.meta.url), "utf8");
  const photos = readFileSync(new URL("../src/components/jobs/photos-screen.tsx", import.meta.url), "utf8");
  const upload = readFileSync(new URL("../src/app/jobs/api/photos/upload/route.ts", import.meta.url), "utf8");
  assert.match(calendar, /JobPressButton/);
  assert.match(calendar, /CalendarJobMenu/);
  assert.match(calendar, /calendarHold/);
  assert.match(calendar, /onOpen=\{showCard\}/);
  assert.match(calendar, /menuFromCard/);
  assert.match(calendar, /contacts: card.contacts/);
  assert.match(calendar, /smsHref: card.smsHref/);
  assert.match(menu, /Navigate \(Maps\)|calendarMenuActions/);
  assert.match(menu, /calendarMenuContactActions/);
  assert.match(menu, /calendarMenuHeaderContacts/);
  assert.equal(menu.includes("PhoneValue"), false);
  assert.match(menu, /tel:/);
  assert.match(menu, /calendarHoldMs/);
  assert.match(menu, /onContextMenu/);
  assert.match(menu, /-webkit-touch-callout:none/);
  assert.match(menu, /clipboard\.writeText/);
  assert.match(photos, /searchParams\.get\("tag"\)/);
  assert.match(photos, /switchPhotoMode/);
  assert.match(photos, /photoModeStep/);
  assert.match(upload, /photoFileName/);
  assert.match(upload, /sideField === "before" \|\| sideField === "after"/);
});
