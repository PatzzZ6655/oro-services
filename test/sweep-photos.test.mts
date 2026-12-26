import assert from "node:assert/strict";
import test from "node:test";
import { GooglePhotosUnattendedError, rejectUnattendedGooglePhotosSweep } from "@/lib/platform/sweep/adapters";
import { runSweepScan } from "@/lib/platform/sweep/handle";
import { googlePhotosUnattendedCode, googlePhotosUnattendedMessage } from "@/lib/platform/sweep/types";

test("unattended Google Photos sweep is rejected", async () => {
  assert.throws(() => rejectUnattendedGooglePhotosSweep("google_photos_unattended"), (error: unknown) => {
    assert.equal(error instanceof GooglePhotosUnattendedError, true);
    assert.equal((error as GooglePhotosUnattendedError).code, googlePhotosUnattendedCode);
    assert.equal((error as Error).message, googlePhotosUnattendedMessage);
    assert.match((error as Error).message, /Picker|ORO mobile upload/);
    return true;
  });
  await assert.rejects(() => runSweepScan({ source: "google_photos" }), /Picker|ORO mobile upload/);
});
