import { fittedSize } from "@/lib/draw/model";
import type { Drawing } from "@/lib/draw/model";

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The plan could not be read."));
    image.src = src;
  });
}

/** Shrink a plan image before it is stored. Small images are left as they are. */
export async function compressDataUrl(dataUrl: string): Promise<string> {
  if (!dataUrl.startsWith("data:image/") || dataUrl.length < 200_000) return dataUrl;
  const image = await loadImage(dataUrl);
  const size = fittedSize(image.naturalWidth || image.width, image.naturalHeight || image.height);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) return dataUrl;
  context.drawImage(image, 0, 0, size.width, size.height);
  const jpeg = canvas.toDataURL("image/jpeg", 0.72);
  return jpeg.length < dataUrl.length ? jpeg : dataUrl;
}

export async function compressDrawing(drawing: Drawing): Promise<Drawing> {
  const [ground, first] = await Promise.all([
    compressDataUrl(drawing.floors.gf.background),
    compressDataUrl(drawing.floors.ff.background),
  ]);
  return {
    ...drawing,
    floors: {
      gf: { ...drawing.floors.gf, background: ground },
      ff: { ...drawing.floors.ff, background: first },
    },
  };
}
