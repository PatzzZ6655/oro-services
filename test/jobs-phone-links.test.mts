import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { metadata } from "@/app/jobs/layout";
import { PhoneValue, TenantPhoneValue } from "@/components/jobs/phone-value";
import { formatPhone, phoneTelHref } from "@/lib/jobs-app/phones";
import { wrongPhoneLabel } from "@/lib/intro-chip";

test("jobs layout disables iOS telephone format detection", () => {
  assert.deepEqual(metadata.formatDetection, { telephone: false });
  const layout = readFileSync(new URL("../src/app/jobs/layout.tsx", import.meta.url), "utf8");
  assert.match(layout, /formatDetection:\s*\{\s*telephone:\s*false\s*\}/);
});

test("AU mobile and landline numbers dial the full E.164 value", () => {
  assert.equal(formatPhone("+61490459270"), "+61 490 459 270");
  assert.equal(phoneTelHref("+61 490 459 270"), "tel:+61490459270");
  assert.equal(phoneTelHref("0490 459 270"), "tel:+61490459270");
  assert.equal(phoneTelHref("+61490459270"), "tel:+61490459270");
  assert.equal(phoneTelHref("03 9123 4567"), "tel:+61391234567");
  assert.equal(phoneTelHref("(03) 9123 4567"), "tel:+61391234567");
  assert.equal(phoneTelHref("+61 3 9123 4567"), "tel:+61391234567");
});

test("muted and placeholder numbers stay off tel links", () => {
  assert.equal(phoneTelHref("+61490459270", true), null);
  assert.equal(phoneTelHref("0400 000 000"), null);
  assert.equal(phoneTelHref("0400000000"), null);
  assert.equal(phoneTelHref("+61 400 000 000"), null);
  const muted = renderToStaticMarkup(createElement(PhoneValue, { value: "+61490459270", muted: true, badge: wrongPhoneLabel }));
  assert.equal(muted.includes("tel:"), false);
  assert.match(muted, /\+61 490 459 270/);
  assert.match(muted, /错号/);
  const placeholder = renderToStaticMarkup(createElement(PhoneValue, { value: "0400 000 000" }));
  assert.equal(placeholder.includes("tel:"), false);
  assert.match(placeholder, /\+61 400 000 000/);
});

test("the job drawer Tenant phone renders an explicit tel link", () => {
  const html = renderToStaticMarkup(createElement(TenantPhoneValue, { phone: "+61490459270" }));
  assert.match(html, /href="tel:\+61490459270"/);
  assert.match(html, /class="underline"/);
  assert.match(html, /\+61 490 459 270/);
  const local = renderToStaticMarkup(createElement(TenantPhoneValue, { phone: "0490 459 270" }));
  assert.match(local, /href="tel:\+61490459270"/);
  const muted = renderToStaticMarkup(createElement(TenantPhoneValue, { phone: "+61490459270", muted: true }));
  assert.equal(muted.includes("tel:"), false);
  assert.match(muted, /错号/);
  const placeholder = renderToStaticMarkup(createElement(TenantPhoneValue, { phone: "0400 000 000" }));
  assert.equal(placeholder.includes("tel:"), false);
  assert.equal(placeholder, "—");
  const drawer = readFileSync(new URL("../src/components/jobs/desk-people-contacts.tsx", import.meta.url), "utf8");
  assert.match(drawer, /Tenant phone/);
  assert.match(drawer, /TenantPhoneValue phone=\{tenant\.phone\} muted=\{tenant\.phoneMuted\}/);
  const record = readFileSync(new URL("../src/components/jobs/job-record-screen.tsx", import.meta.url), "utf8");
  assert.match(record, /<PhoneValue value=\{contact\.phone\} muted=\{contact\.phoneMuted\}/);
  const calendar = readFileSync(new URL("../src/components/jobs/calendar-screen.tsx", import.meta.url), "utf8");
  assert.match(calendar, /calendarCallHref\(contact\.phone\)/);
  assert.equal(calendar.includes("href={`tel:${contact.phone}`}"), false);
});
