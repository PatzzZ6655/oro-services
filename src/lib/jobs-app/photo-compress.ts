export const JOB_PHOTO_MAX_EDGE = 1920;
export const JOB_PHOTO_QUALITY = 0.8;
export const JOB_PHOTO_SKIP_BYTES = 350 * 1024;

export function jobPhotoJpegName(name: string): string {
  const base = name.trim().replace(/\.[^.]+$/, "") || "photo";
  return `${base}.jpg`;
}

/** Longest edge capped at maxEdge. Smaller images stay the same size. */
export function fittedJobPhotoSize(width: number, height: number, maxEdge = JOB_PHOTO_MAX_EDGE): { width: number; height: number } {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  const longest = Math.max(safeWidth, safeHeight);
  if (!(longest > maxEdge)) return { width: safeWidth, height: safeHeight };
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(safeWidth * scale)),
    height: Math.max(1, Math.round(safeHeight * scale)),
  };
}

export function isJobPhotoImage(type: string): boolean {
  return type.trim().toLowerCase().startsWith("image/");
}

/** Already a small JPEG that fits the edge limit. Re-encoding would not help. */
export function shouldSkipJobPhotoEncode(input: { type: string; size: number; width: number; height: number }): boolean {
  if (input.type.trim().toLowerCase() !== "image/jpeg") return false;
  if (!(input.size > 0) || input.size > JOB_PHOTO_SKIP_BYTES) return false;
  return Math.max(input.width, input.height) <= JOB_PHOTO_MAX_EDGE;
}

export function keepCompressedJobPhoto(originalSize: number, compressedSize: number): boolean {
  return compressedSize > 0 && compressedSize < originalSize;
}
