import assert from "node:assert/strict";
import test from "node:test";
import { classifySweepItems } from "@/lib/platform/sweep/classify";
import { routeSweepDocument } from "@/lib/platform/sweep/router";
import { sampleSweepItems } from "@/lib/platform/sweep/sample";

test("personal identity documents route to Box 01 and never Dropbox", () => {
  const passport = routeSweepDocument({
    filename: "australian-passport.pdf",
    snippet: "Passport bio page for personal travel",
  });
  assert.equal(passport.suggestedDestination, "box_personal");
  assert.equal(passport.suggestedFolderPath, "01_Identity_Visa_Citizenship");
  assert.equal(passport.recommendDelete, false);

  const licence = routeSweepDocument({
    filename: "driver-licence.pdf",
    snippet: "Victorian driver licence",
  });
  assert.equal(licence.suggestedDestination, "box_personal");
  assert.equal(licence.suggestedFolderPath.startsWith("01_Identity_Visa_Citizenship"), true);
  assert.notEqual(licence.suggestedDestination, "dropbox_emoro");
  assert.notEqual(licence.suggestedDestination, "dropbox_emporo");
});

test("expired Chinese passport routes to Box Archive and is never deleted", () => {
  const expired = routeSweepDocument({
    filename: "expired-chinese-passport.pdf",
    snippet: "Expired Chinese passport. Keep the old identity record.",
  });
  assert.equal(expired.suggestedDestination, "box_personal");
  assert.equal(expired.suggestedFolderPath, "01_Identity_Visa_Citizenship/Archive");
  assert.equal(expired.recommendDelete, false);
  assert.match(expired.evidenceSummary, /Archive|Deletion is never recommended/i);
});

test("company vehicles 2EX6YY and 1FL4ID route to Dropbox company and never Box", () => {
  const emoroVehicle = routeSweepDocument({
    filename: "2EX6YY-rego.pdf",
    textHint: "Company vehicle 2EX6YY registration certificate",
  });
  const emporoVehicle = routeSweepDocument({
    filename: "1FL4ID-rego.pdf",
    textHint: "Company vehicle 1FL4ID registration certificate",
  });
  assert.equal(emoroVehicle.suggestedDestination, "dropbox_emoro");
  assert.equal(emporoVehicle.suggestedDestination, "dropbox_emporo");
  assert.match(emoroVehicle.suggestedFolderPath, /^\/Emoro Building\/03_Vehicles$/);
  assert.match(emporoVehicle.suggestedFolderPath, /^\/Emporo Plumbing\/03_Vehicles$/);
  assert.notEqual(emoroVehicle.suggestedDestination, "box_personal");
  assert.notEqual(emporoVehicle.suggestedDestination, "box_personal");
});

test("Emoro and Emporo company records stay in separate Dropbox trees", () => {
  const emoro = routeSweepDocument({
    filename: "Emoro-ASIC-company-registration.pdf",
    subject: "Emoro Building company registration",
  });
  const emporo = routeSweepDocument({
    filename: "Emporo-plumbing-licence.pdf",
    subject: "Emporo Plumbing licence",
  });
  assert.equal(emoro.suggestedDestination, "dropbox_emoro");
  assert.equal(emporo.suggestedDestination, "dropbox_emporo");
  assert.match(emoro.suggestedFolderPath, /^\/Emoro Building\//);
  assert.match(emporo.suggestedFolderPath, /^\/Emporo Plumbing\//);
  assert.equal(emoro.suggestedFolderPath.includes("Emporo"), false);
  assert.equal(emporo.suggestedFolderPath.includes("Emoro"), false);
});

test("Cert IV units and BPC exam materials route to OneDrive Study", () => {
  const cert = routeSweepDocument({ filename: "BSBESB407-assessment.pdf", textHint: "Cert IV unit BSBESB407" });
  const later = routeSweepDocument({ filename: "CPCCBC4053-notes.pdf", textHint: "CPCCBC4053 site administration" });
  const bpc = routeSweepDocument({ filename: "BPC-domestic-builder-exam-notes.pdf", textHint: "BPC Domestic Builder exam" });
  assert.equal(cert.suggestedDestination, "onedrive_study");
  assert.equal(later.suggestedDestination, "onedrive_study");
  assert.equal(bpc.suggestedDestination, "onedrive_study");
});

test("live job quotes stay on Platform Job and ambiguous files go to manual review", () => {
  const quote = routeSweepDocument({
    filename: "EMB-1001-quote.pdf",
    subject: "Quote EMB-1001",
    snippet: "Please find the quote for work order EMB-1001",
  });
  assert.equal(quote.suggestedDestination, "platform_job");

  const ambiguous = routeSweepDocument({
    filename: "scan-2026-12-26.pdf",
    textHint: "Unlabelled scan with no owner",
  });
  assert.equal(ambiguous.suggestedDestination, "manual_review");
  assert.equal(ambiguous.confidence, "low");
});

test("personal documents never route to Dropbox and company documents never route to Box", () => {
  const classified = classifySweepItems(sampleSweepItems());
  for (const item of classified) {
    if (item.suggestedDestination === "box_personal") {
      assert.match(item.suggestedFolderPath, /^0[1-6]_/);
    }
    if (item.filename.includes("passport") || item.filename.includes("driver-licence") || item.filename.includes("medicare")) {
      assert.equal(item.suggestedDestination, "box_personal");
    }
    if (item.filename.includes("2EX6YY") || item.filename.includes("1FL4ID") || item.filename.includes("Emoro") || item.filename.includes("Emporo")) {
      assert.notEqual(item.suggestedDestination, "box_personal");
    }
  }
});
