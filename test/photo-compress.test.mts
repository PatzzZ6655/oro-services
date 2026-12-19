import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  fittedJobPhotoSize,
  isJobPhotoImage,
  jobPhotoJpegName,
  JOB_PHOTO_MAX_EDGE,
  JOB_PHOTO_QUALITY,
  JOB_PHOTO_SKIP_BYTES,
  keepCompressedJobPhoto,
  shouldSkipJobPhotoEncode,
} from "@/lib/jobs-app/photo-compress";

test("job photo sizing caps the longest edge and never upscales", () => {
  assert.equal(JOB_PHOTO_MAX_EDGE, 1920);
  assert.equal(JOB_PHOTO_QUALITY, 0.8);
  assert.deepEqual(fittedJobPhotoSize(4000, 3000), { width: 1920, height: 1440 });
  assert.deepEqual(fittedJobPhotoSize(1200, 800), { width: 1200, height: 800 });
  assert.deepEqual(fittedJobPhotoSize(1920, 1080), { width: 1920, height: 1080 });
  assert.equal(jobPhotoJpegName("IMG_1234.HEIC"), "IMG_1234.jpg");
  assert.equal(jobPhotoJpegName("site"), "site.jpg");
  assert.equal(isJobPhotoImage("image/jpeg"), true);
  assert.equal(isJobPhotoImage("application/pdf"), false);
  assert.equal(isJobPhotoImage("video/mp4"), false);
});

test("small JPEGs skip re-encode, and a larger compressed blob is discarded", () => {
  assert.equal(JOB_PHOTO_SKIP_BYTES, 350 * 1024);
  assert.equal(shouldSkipJobPhotoEncode({ type: "image/jpeg", size: 200_000, width: 1600, height: 1200 }), true);
  assert.equal(shouldSkipJobPhotoEncode({ type: "image/jpeg", size: 400_000, width: 1600, height: 1200 }), false);
  assert.equal(shouldSkipJobPhotoEncode({ type: "image/jpeg", size: 200_000, width: 2400, height: 1800 }), false);
  assert.equal(shouldSkipJobPhotoEncode({ type: "image/png", size: 200_000, width: 800, height: 600 }), false);
  assert.equal(keepCompressedJobPhoto(1_000_000, 400_000), true);
  assert.equal(keepCompressedJobPhoto(200_000, 220_000), false);
  assert.equal(keepCompressedJobPhoto(200_000, 0), false);
});

test("photos and leave use the job photo compressor, and new job screenshots stay on the old path", () => {
  const photos = readFileSync(new URL("../src/components/jobs/photos-screen.tsx", import.meta.url), "utf8");
  const leave = readFileSync(new URL("../src/components/jobs/leave-screen.tsx", import.meta.url), "utf8");
  const created = readFileSync(new URL("../src/components/jobs/new-screen.tsx", import.meta.url), "utf8");
  const helper = readFileSync(new URL("../src/components/jobs/resize-image.ts", import.meta.url), "utf8");
  assert.match(photos, /compressJobPhoto/);
  assert.equal(photos.includes("resizeToJpeg(file, 1600, 0.7, 0)"), false);
  assert.match(leave, /compressJobPhotos/);
  assert.equal(leave.includes("LEAVE_QUALITIES"), false);
  assert.match(created, /compressFiles\(files\.slice\(0, NEW_JOB_MAX_IMAGES\), NEW_JOB_MAX_EDGE, NEW_JOB_QUALITIES\)/);
  assert.match(helper, /imageOrientation: "from-image"/);
  assert.match(helper, /return file/);
});
