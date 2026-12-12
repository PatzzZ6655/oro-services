import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { actionHint } from "@/lib/job-action-hints";
import { nativeQuoteSendEnabled, planNativeQuoteSend } from "@/lib/platform/billing/native-quote-send";

const inbox = "zhuyubskl@gmail.com";
const copy = "zhuyubskl@hotmail.com";

test("the native quote send stays off unless the flag is exactly 1", () => {
  assert.equal(nativeQuoteSendEnabled({}), false);
  assert.equal(nativeQuoteSendEnabled({ PLATFORM_NATIVE_QUOTE_SEND: "yes" }), false);
  assert.equal(nativeQuoteSendEnabled({ PLATFORM_NATIVE_QUOTE_SEND: "1" }), true);
});

test("a TEST quote may use only the two test inboxes, with no copy, and a real quote waits for the flag", () => {
  const gmail = planNativeQuoteSend({ testJob: true, flagOn: false, to: inbox });
  assert.equal(gmail.send, true);
  assert.equal(gmail.to, inbox);
  assert.equal(gmail.cc, "");
  assert.equal(gmail.bcc, "");
  assert.equal(gmail.writeNotion, false);
  const hotmail = planNativeQuoteSend({ testJob: true, flagOn: false, to: `  ${copy}  ` });
  assert.equal(hotmail.send, true);
  assert.equal(hotmail.to, copy);
  assert.equal(hotmail.cc, "");
  const blocked = planNativeQuoteSend({ testJob: true, flagOn: true, to: "someone@example.com" });
  assert.equal(blocked.send, false);
  assert.equal(blocked.message, "No email was sent.");
  assert.equal(blocked.writeNotion, false);
  const realOff = planNativeQuoteSend({ testJob: false, flagOn: false, to: inbox });
  assert.equal(realOff.send, false);
  assert.match(realOff.message, /not switched on/);
  const realOn = planNativeQuoteSend({ testJob: false, flagOn: true, to: inbox });
  assert.equal(realOn.send, true);
  assert.equal(realOn.writeNotion, true);
  assert.equal(realOn.cc, "");
  assert.equal(realOn.bcc, "");
});

test("the confirm button is the only send, and a TEST send does not write the fields Make watches", () => {
  const hint = actionHint("quoteNativeSend");
  assert.equal(hint.length > 0 && hint.length <= 40, true);
  assert.equal(/make|notion/i.test(hint), false);
  const wizard = readFileSync(new URL("../src/components/jobs/quote-wizard.tsx", import.meta.url), "utf8");
  assert.match(wizard, /Send this quote\?/);
  assert.match(wizard, /quoteNativeSend/);
  const route = readFileSync(new URL("../src/app/jobs/api/quote/route.ts", import.meta.url), "utf8");
  const start = route.indexOf('input.mode === "quoteNativeSend"');
  const slice = route.slice(start, start + 2200);
  assert.equal(slice.includes("Quote Pending Approve"), false);
  assert.equal(slice.includes("quoteHookUrl"), false);
  assert.match(slice, /cc: ""/);
  assert.match(slice, /bcc: ""/);
});
