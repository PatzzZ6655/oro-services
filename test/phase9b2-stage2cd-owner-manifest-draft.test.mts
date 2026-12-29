import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  applyManifestHash,
  bytesForHash,
  clearManifestDraft,
  editManifestDraft,
  emptyManifestDraft,
  loadManifestBytes,
  manifestActionReady,
  textareaDisplay,
} from "@/lib/platform/gmail-production/owner-manifest-draft";

function sha(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

test("paste loads exact bytes and a verified hash", () => {
  const raw = "{\"kind\":\"void\"}";
  const loaded = loadManifestBytes(raw, sha(raw), 1);
  assert.equal(loaded.raw, raw);
  assert.equal(loaded.sha256, sha(raw));
  assert.equal(manifestActionReady(loaded), true);
});

test("edit invalidates SHA immediately and stays pending until the matching generation lands", () => {
  const raw = "alpha";
  const loaded = loadManifestBytes(raw, sha(raw), 1);
  const edited = editManifestDraft(loaded, "beta");
  assert.equal(edited.sha256, "");
  assert.equal(edited.pending, true);
  assert.equal(manifestActionReady(edited), false);
  const stale = applyManifestHash({ current: edited, generation: loaded.generation, raw, sha256: sha(raw) });
  assert.equal(stale.pending, true);
  assert.equal(stale.sha256, "");
  const fresh = applyManifestHash({ current: edited, generation: edited.generation, raw: "beta", sha256: sha("beta") });
  assert.equal(fresh.pending, false);
  assert.equal(fresh.raw, "beta");
  assert.equal(fresh.sha256, sha("beta"));
});

test("empty draft clears verified bytes and hash", () => {
  const cleared = emptyManifestDraft();
  assert.equal(cleared.raw, "");
  assert.equal(cleared.sha256, "");
  assert.equal(manifestActionReady(cleared), false);
});

test("clearing a draft keeps generation monotonic so a stale hash cannot land", () => {
  const loaded = loadManifestBytes("alpha", sha("alpha"), 3);
  const cleared = clearManifestDraft(loaded);
  assert.equal(cleared.generation, 4);
  const stale = applyManifestHash({ current: cleared, generation: 3, raw: "alpha", sha256: sha("alpha") });
  assert.equal(stale.sha256, "");
  assert.equal(stale.raw, "");
});

test("unedited CRLF file keeps exact bytes and hash", () => {
  const raw = "line1\r\nline2\r\n";
  const loaded = loadManifestBytes(raw, sha(raw), 1);
  assert.equal(loaded.draft, textareaDisplay(raw));
  assert.equal(bytesForHash(loaded), raw);
  const untouched = editManifestDraft(loaded, loaded.draft);
  assert.equal(untouched.raw, raw);
  assert.equal(untouched.sha256, sha(raw));
  assert.equal(untouched.pending, false);
});

test("pending hash disables the action", () => {
  const pending = { ...loadManifestBytes("abc", "", 2), pending: true, sha256: "" };
  assert.equal(manifestActionReady(pending), false);
});
