import { UPLOAD_BUDGET_BYTES } from "@/lib/jobs-app/photos";
import {
  fittedJobPhotoSize,
  isJobPhotoImage,
  jobPhotoJpegName,
  JOB_PHOTO_MAX_EDGE,
  JOB_PHOTO_QUALITY,
  keepCompressedJobPhoto,
  shouldSkipJobPhotoEncode,
} from "@/lib/jobs-app/photo-compress";

export async function resizeToJpeg(file: File, maxEdge: number, quality: number, index: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = longest > maxEdge ? maxEdge / longest : 1;
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("canvas");
    context.drawImage(bitmap, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (!blob) throw new Error("encode");
    return new File([blob], `photo-${index + 1}.jpg`, { type: "image/jpeg" });
  } finally {
    bitmap.close();
  }
}

export async function compressFiles(files: File[], maxEdge: number, qualities: readonly number[]): Promise<File[]> {
  const quality = qualities[0] ?? 0.55;
  let current = await Promise.all(files.map((file, index) => resizeToJpeg(file, maxEdge, quality, index)));
  for (let step = 1; step < qualities.length && totalSize(current) > UPLOAD_BUDGET_BYTES; step += 1) {
    const nextQuality = qualities[step] ?? quality;
    current = await Promise.all(files.map((file, index) => resizeToJpeg(file, maxEdge, nextQuality, index)));
  }
  return current;
}

function totalSize(files: File[]): number {
  return files.reduce((sum, file) => sum + file.size, 0);
}

async function decodeJobPhoto(file: File): Promise<{ width: number; height: number; draw: (context: CanvasRenderingContext2D, width: number, height: number) => void; close: () => void }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close(),
      };
    } catch {
      const bitmap = await createImageBitmap(file);
      return {
        width: bitmap.width,
        height: bitmap.height,
        draw: (context, width, height) => context.drawImage(bitmap, 0, 0, width, height),
        close: () => bitmap.close(),
      };
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const next = new Image();
      next.onload = () => resolve(next);
      next.onerror = () => reject(new Error("decode"));
      next.src = url;
    });
    return {
      width: image.naturalWidth,
      height: image.naturalHeight,
      draw: (context, width, height) => context.drawImage(image, 0, 0, width, height),
      close: () => URL.revokeObjectURL(url),
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

/** Compress a job photo for Drive. Any decode or encode failure returns the original file. */
export async function compressJobPhoto(file: File): Promise<File> {
  if (!isJobPhotoImage(file.type)) return file;
  let decoded: Awaited<ReturnType<typeof decodeJobPhoto>> | null = null;
  try {
    decoded = await decodeJobPhoto(file);
    if (shouldSkipJobPhotoEncode({ type: file.type, size: file.size, width: decoded.width, height: decoded.height })) return file;
    const size = fittedJobPhotoSize(decoded.width, decoded.height, JOB_PHOTO_MAX_EDGE);
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return file;
    decoded.draw(context, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", JOB_PHOTO_QUALITY));
    if (!blob || !keepCompressedJobPhoto(file.size, blob.size)) return file;
    return new File([blob], jobPhotoJpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    decoded?.close();
  }
}

export async function compressJobPhotos(files: File[]): Promise<File[]> {
  const next: File[] = [];
  for (const file of files) next.push(await compressJobPhoto(file));
  return next;
}
