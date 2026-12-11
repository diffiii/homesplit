import type { AttachmentMimeType } from "@homesplit/contracts";
import sharp, { type Sharp } from "sharp";
import { openImage } from "@/images";
import { type AiInput, aiError } from "./ai-client";

/** Long edge of images sent to the vision model, enough for a receipt's small print. */
const MAX_IMAGE_EDGE = 2048;

/** An image taller than this many widths is cut into slices. */
const TALL_RATIO = 2;

/** A slice is at most this many widths tall, unless `MAX_SLICES` needs taller. */
const SLICE_RATIO = 1.5;

/** A cut is looked for in the bottom quarter of a slice. */
const CUT_SEARCH = 0.25;

/** Where no blank row is found, neighbouring slices share this many widths. */
const OVERLAP_RATIO = 0.15;

/** How far a pixel's channels may stray from the row's first pixel in a blank row. */
const BLANK_TOLERANCE = 12;

/** At most this many slices; past it, the slices get taller and shrink more. */
export const MAX_SLICES = 10;

/**
 * Taller than this, an image is shrunk before slicing: `sliceRows` would
 * make its slices taller than `MAX_IMAGE_EDGE`, which shrinks them as much.
 */
const MAX_SLICED_HEIGHT = Math.floor(
  MAX_IMAGE_EDGE * (1 + (1 - CUT_SEARCH) * (MAX_SLICES - 1))
);

/** Sent before a slice that repeats the bottom of the slice above it. */
export const OVERLAP_NOTE =
  "The next image starts with the last few lines of the image before it.";

/** Rows of one slice; `overlaps` when it repeats the bottom of the slice above. */
export interface Slice {
  readonly height: number;
  readonly overlaps: boolean;
  readonly top: number;
}

/** Decoded pixels, row by row, `channels` bytes each. */
export interface Pixels {
  readonly channels: number;
  readonly data: Uint8Array;
  readonly height: number;
  readonly width: number;
}

/**
 * Turns a stored attachment into model input. A PDF goes as it is. An image
 * is turned upright and re-encoded as JPEG, which every vision model reads
 * (HEIC included) and which drops EXIF and GPS metadata.
 *
 * An image is shrunk to `MAX_IMAGE_EDGE`, which leaves a long e-receipt too
 * narrow to read, so a tall image is cut into slices, top to bottom, each
 * shrunk on its own. See `sliceRows` for where it's cut. A slice that
 * repeats the bottom of the one above comes after `OVERLAP_NOTE`.
 */
export async function attachmentInput(
  content: Buffer,
  mimeType: AttachmentMimeType
): Promise<AiInput[]> {
  if (mimeType === "application/pdf") {
    return [{ type: "file", mimeType, data: content }];
  }
  // Content that can't be decoded as its type is a bad file.
  const images = await toJpegs(content, mimeType).catch(() => undefined);
  if (!images) {
    throw aiError(
      415,
      "UNSUPPORTED_FILE_TYPE",
      "The attachment can't be read as an image"
    );
  }
  return images.flatMap(({ data, overlaps }): AiInput[] => [
    ...(overlaps ? [{ type: "text" as const, text: OVERLAP_NOTE }] : []),
    { type: "image", mimeType: "image/jpeg", data },
  ]);
}

async function toJpegs(
  content: Buffer,
  mimeType: string
): Promise<{ data: Buffer; overlaps: boolean }[]> {
  const image = await openImage(content, mimeType);
  const { width, height } = uprightSize(await image.metadata());
  if (height <= MAX_IMAGE_EDGE || height <= width * TALL_RATIO) {
    return [{ data: await toJpeg(image.rotate()), overlaps: false }];
  }
  // Decoded once, no larger than its slices can be sent.
  const { data, info } = await image
    .rotate()
    .resize(MAX_IMAGE_EDGE, MAX_SLICED_HEIGHT, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .flatten({ background: "#ffffff" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = {
    width: info.width,
    height: info.height,
    channels: info.channels,
  };
  const slices = sliceRows({ data, ...raw });
  const encoded: { data: Buffer; overlaps: boolean }[] = [];
  for (const { top, height: rows, overlaps } of slices) {
    const slice = sharp(data, { raw }).extract({
      left: 0,
      top,
      width: info.width,
      height: rows,
    });
    // biome-ignore lint/performance/noAwaitInLoops: one slice at a time, to bound memory
    encoded.push({ data: await toJpeg(slice), overlaps });
  }
  return encoded;
}

function toJpeg(image: Sharp): Promise<Buffer> {
  return image
    .resize(MAX_IMAGE_EDGE, MAX_IMAGE_EDGE, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 85 })
    .toBuffer();
}

/** EXIF orientations 5 to 8 turn the image a quarter. */
function uprightSize(metadata: sharp.Metadata): {
  width: number;
  height: number;
} {
  const { width = 0, height = 0, orientation = 1 } = metadata;
  return orientation >= 5
    ? { width: height, height: width }
    : { width, height };
}

/**
 * Slices that cover the image top to bottom, at most `MAX_SLICES`. Each cut
 * goes through a blank row, such as the gap between two lines of an
 * e-receipt, so no line is split and the slices don't overlap. Where a slice
 * has no blank row near its bottom, such as on a photo of a paper receipt,
 * the next slice overlaps it by a few lines instead and is marked `overlaps`.
 */
export function sliceRows(pixels: Pixels): Slice[] {
  const { width, height } = pixels;
  // Every slice but the last moves down at least (1 - CUT_SEARCH) of this.
  const maxHeight = Math.max(
    Math.round(width * SLICE_RATIO),
    Math.ceil(height / (1 + (1 - CUT_SEARCH) * (MAX_SLICES - 1)))
  );
  const overlap = Math.round(width * OVERLAP_RATIO);
  const slices: Slice[] = [];
  let top = 0;
  let overlaps = false;
  // The count check never decides, given `maxHeight`; it backs up the cap.
  while (height - top > maxHeight && slices.length < MAX_SLICES - 1) {
    const cut = blankRowAbove(
      pixels,
      top + maxHeight,
      top + Math.ceil(maxHeight * (1 - CUT_SEARCH))
    );
    if (cut === undefined) {
      slices.push({ top, height: maxHeight, overlaps });
      top += maxHeight - overlap;
      overlaps = true;
    } else {
      slices.push({ top, height: cut - top, overlaps });
      top = cut;
      overlaps = false;
    }
  }
  slices.push({ top, height: height - top, overlaps });
  return slices;
}

/** The lowest blank row from `from` up to `to`, if any. */
function blankRowAbove(
  pixels: Pixels,
  from: number,
  to: number
): number | undefined {
  for (let row = from; row >= to; row -= 1) {
    if (isBlankRow(pixels, row)) {
      return row;
    }
  }
  return undefined;
}

/** A row of one colour, with no text or drawing in it. */
function isBlankRow({ data, width, channels }: Pixels, row: number): boolean {
  const start = row * width * channels;
  const end = start + width * channels;
  for (let index = start + channels; index < end; index += 1) {
    const first = data[start + ((index - start) % channels)] ?? 0;
    if (Math.abs((data[index] ?? 0) - first) > BLANK_TOLERANCE) {
      return false;
    }
  }
  return true;
}
