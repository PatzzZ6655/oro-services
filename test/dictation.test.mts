import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  appendDictation,
  dictationFailMessage,
  isPhoneDictation,
  speechErrorKind,
  speechRecognitionCtor,
} from "@/lib/jobs-app/dictation";

test("dictation errors map to a short Win+H message", () => {
  assert.equal(speechErrorKind("not-allowed"), "denied");
  assert.equal(speechErrorKind("service-not-allowed"), "denied");
  assert.equal(speechErrorKind("network"), "network");
  assert.equal(speechErrorKind("aborted"), "ignore");
  assert.equal(speechErrorKind("no-speech"), "ignore");
  assert.equal(speechErrorKind("audio-capture"), "failed");
  for (const kind of ["denied", "network", "unsupported", "failed"] as const) {
    assert.match(dictationFailMessage(kind), /Win\+H/);
  }
  assert.match(dictationFailMessage("denied"), /Microphone is blocked/);
  assert.match(dictationFailMessage("unsupported"), /cannot dictate/);
  assert.match(dictationFailMessage("network"), /network/);
});

test("spoken text is appended to the existing note", () => {
  assert.equal(appendDictation("", "  tap washer  "), "tap washer");
  assert.equal(appendDictation("Kitchen leak.", "Replaced the washer."), "Kitchen leak. Replaced the washer.");
  assert.equal(appendDictation("Kitchen leak.", "   "), "Kitchen leak.");
});

test("Dictate stays on a Windows desktop browser and hides on a phone", () => {
  assert.equal(isPhoneDictation({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" }, { matchMedia: () => ({ matches: false }) }), false);
  assert.equal(isPhoneDictation({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)" }, { matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isPhoneDictation({ userAgent: "Mozilla/5.0 (Linux; Android 14)" }, { matchMedia: () => ({ matches: true }) }), true);
  assert.equal(isPhoneDictation({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)" }, { matchMedia: () => ({ matches: true }) }), true);
  assert.equal(speechRecognitionCtor({}), null);
  assert.equal(typeof speechRecognitionCtor({ webkitSpeechRecognition: class {} as never }), "function");
});

test("every Dictate control uses the shared desktop button and jobs pages allow the microphone", () => {
  const invoice = readFileSync(new URL("../src/components/jobs/invoice-wizard.tsx", import.meta.url), "utf8");
  const quote = readFileSync(new URL("../src/components/jobs/quote-wizard.tsx", import.meta.url), "utf8");
  const revise = readFileSync(new URL("../src/components/jobs/revise-box.tsx", import.meta.url), "utf8");
  const button = readFileSync(new URL("../src/components/jobs/dictate-button.tsx", import.meta.url), "utf8");
  const config = readFileSync(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(invoice, /DictateButton/);
  assert.match(invoice, /appendDictation\(current\.dictation, said\)/);
  assert.equal(invoice.includes("dictateInto"), false);
  assert.equal(invoice.includes("webkitSpeechRecognition"), false);
  assert.match(quote, /DictateButton/);
  assert.equal(quote.includes("function dictate"), false);
  assert.match(revise, /DictateButton/);
  assert.equal(revise.includes("webkitSpeechRecognition"), false);
  assert.match(button, /Listening… tap to stop/);
  assert.match(button, /isPhoneDictation/);
  assert.match(button, /onerror/);
  assert.match(button, /Win\+H|dictationFailMessage/);
  assert.match(button, /speechRecognitionCtor/);
  assert.match(config, /microphone=\(self\)/);
  assert.match(config, /source: "\/jobs\/:path\*"/);
  assert.match(config, /jobsMicPolicy/);
  assert.match(config, /jobsPhotosPolicy/);
  assert.match(config, /"microphone=\(\)"/);
});
