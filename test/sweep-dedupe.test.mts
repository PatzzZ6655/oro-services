import assert from "node:assert/strict";
import test from "node:test";
import { applyDedupe, classifyDedupe } from "@/lib/platform/sweep/dedupe";

test("same source_key or same SHA-256 is an exact duplicate", () => {
  const register = [{
    sourceKey: "pat@example.com:gmail_attachment:msg-1/att-1",
    contentSha256: "aaa",
    businessKey: "personal:identity:passport",
  }];
  assert.equal(classifyDedupe({
    sourceKey: "pat@example.com:gmail_attachment:msg-1/att-1",
    contentSha256: "bbb",
    businessKey: "personal:identity:other",
  }, register), "exact_duplicate");
  assert.equal(classifyDedupe({
    sourceKey: "drive:file-2",
    contentSha256: "aaa",
    businessKey: "personal:identity:passport-copy",
  }, register), "exact_duplicate");
});

test("same business_key with a different SHA-256 is a candidate new version", () => {
  const register = [{
    sourceKey: "pat@example.com:gmail_attachment:licence-v1",
    contentSha256: "hash-v1",
    businessKey: "personal:identity:victorian-driver-licence",
  }];
  assert.equal(classifyDedupe({
    sourceKey: "pat@example.com:gmail_attachment:licence-v2",
    contentSha256: "hash-v2",
    businessKey: "personal:identity:victorian-driver-licence",
  }, register), "candidate_new_version");
});

test("unseen keys are new and later copies in the same scan become duplicates", () => {
  const rows = applyDedupe([
    { sourceKey: "a", contentSha256: "one", businessKey: "job:quote:EMB-1" },
    { sourceKey: "b", contentSha256: "one", businessKey: "job:quote:EMB-1-copy" },
    { sourceKey: "c", contentSha256: "two", businessKey: "job:quote:EMB-1" },
    { sourceKey: "d", contentSha256: "three", businessKey: "job:quote:EMB-2" },
  ]);
  assert.deepEqual(rows.map((row) => row.dedupeStatus), [
    "new",
    "exact_duplicate",
    "candidate_new_version",
    "new",
  ]);
});
