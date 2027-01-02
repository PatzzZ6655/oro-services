import assert from "node:assert/strict";
import test from "node:test";
import { classifySweepItems } from "@/lib/platform/sweep/classify";
import { containsRawIdentifier, redactSensitiveText, isSensitiveDocument } from "@/lib/platform/sweep/redact";
import { routeSweepDocument } from "@/lib/platform/sweep/router";

test("passport, TFN, BSB, and account numbers are redacted and lock manual confirm", () => {
  const passport = routeSweepDocument({
    filename: "passport.pdf",
    snippet: "Passport number PA1234567",
  });
  const tfn = routeSweepDocument({
    filename: "tfn-notice.pdf",
    snippet: "TFN 123 456 789",
  });
  const bank = routeSweepDocument({
    filename: "smsf-bank-statement.pdf",
    snippet: "SMSF bank statement BSB 083-004 account 99887766",
  });
  for (const row of [passport, tfn, bank]) {
    assert.equal(row.sensitiveRequiresManual, true);
    assert.equal(containsRawIdentifier(row.evidenceSummary), false);
    assert.equal(row.evidenceSummary.includes("PA1234567"), false);
    assert.equal(row.evidenceSummary.includes("123 456 789"), false);
    assert.equal(row.evidenceSummary.includes("083-004"), false);
    assert.equal(row.evidenceSummary.includes("99887766"), false);
  }
});

test("redactSensitiveText strips BSB, TFN, and account numbers", () => {
  const redacted = redactSensitiveText("TFN 123456789 BSB 063-000 account number 12345678 passport PA1234567");
  assert.equal(redacted.includes("123456789"), false);
  assert.equal(redacted.includes("063-000"), false);
  assert.equal(redacted.includes("12345678"), false);
  assert.equal(redacted.includes("PA1234567"), false);
});

test("classified sample summaries never keep raw identifiers", () => {
  const items = classifySweepItems([
    {
      sourceType: "gmail_attachment",
      sourceAccount: "pat.personal@example.com",
      externalId: "msg-sensitive/att-1",
      filename: "medicare-card.pdf",
      mimeType: "application/pdf",
      sizeBytes: 12,
      contentSha256: "abc",
      snippet: "Medicare 2123456701 BSB 063-000 account 87654321",
    },
  ]);
  assert.equal(items[0]?.sensitiveRequiresManual, true);
  assert.equal(containsRawIdentifier(items[0]?.evidenceSummary ?? ""), false);
});


test("separator, lowercase and Unicode identifiers stay sensitive; job prefixes remain manual",()=>{
 for(const filename of ["my_passport.pdf","driver_licence.pdf","bank_statement_2026.pdf","xy9876543.pdf","tfn_987654321.pdf","bsb_987654.pdf","ｘｙ９８７６５４３.pdf"]){assert.equal(isSensitiveDocument(filename),true);assert.equal(routeSweepDocument({filename}).sensitiveRequiresManual,true);}
 for(const filename of ["EMB-1001-my_passport.pdf","EMB-1001-tfn_987654321.pdf"]){const x=routeSweepDocument({filename});assert.equal(x.suggestedDestination,"manual_review");assert.equal(x.sensitiveRequiresManual,true);assert.equal(containsRawIdentifier(x.evidenceSummary),false);}
 for(const text of ["passport_xy9876543.pdf","tfn_987654321.pdf","bsb_987654.pdf"]){assert.equal(containsRawIdentifier(text),true);assert.equal(containsRawIdentifier(redactSensitiveText(text)),false);}
});

test("zero-width and soft hyphen filename fragments cannot suppress sensitive detection",()=>{
 for(const name of ["pass\u200Bport.pdf","pass\u200Cport.pdf","pass\u200Dport.pdf","pass\u2060port.pdf","pass\uFEFFport.pdf","pass\u00ADport.pdf","pass\u034Fport.pdf","pass\uFE00port.pdf","pass\uFE0Fport.pdf","pass\u3164port.pdf","driver\u200Blicence.pdf","bank\u200Bstatement.pdf"]){
  assert.equal(isSensitiveDocument(name),true);
  const r=routeSweepDocument({filename:`EMB-1001-${name}`});assert.equal(r.suggestedDestination,"manual_review");assert.equal(r.sensitiveRequiresManual,true);
 }
 assert.equal(containsRawIdentifier("xy98\u200B76543.pdf"),true);
 assert.equal(containsRawIdentifier("xy98\u034F76543.pdf"),true);
});

test("NBSP and split sensitive words stay sensitive",()=>{
 for(const name of ["pass port.pdf","pass-port.pdf","pass_port.pdf","pass.port.pdf","pass\u00A0port.pdf","pass\u202Fport.pdf","pass \u200Bport.pdf","bank statement.pdf"]){
  assert.equal(isSensitiveDocument(name),true);
  assert.equal(routeSweepDocument({filename:name}).sensitiveRequiresManual,true);
 }
 assert.equal(isSensitiveDocument("cabin-plan.pdf"),false);
});
