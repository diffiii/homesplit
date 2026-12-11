import type { Channels } from "sharp";

/** Long edge of images sent to the vision model, enough for a receipt's small print. */
export const MAX_IMAGE_EDGE = 2048;

/** An image taller than this many widths, and than `MAX_IMAGE_EDGE`, is sliced. */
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
 * How many slice heights `MAX_SLICES` slices cover at the least: every slice
 * but the last moves down at least (1 - CUT_SEARCH) of a slice height.
 */
const SLICES_SPAN = 1 + (1 - CUT_SEARCH) * (MAX_SLICES - 1);

/** Widest a tall image needs to be: wider, its slices are shrunk to `MAX_IMAGE_EDGE`. */
export const MAX_SLICED_WIDTH = Math.floor(MAX_IMAGE_EDGE / SLICE_RATIO);

/** Tallest a tall image needs to be: taller, its slices are shrunk as much. */
export const MAX_SLICED_HEIGHT = Math.floor(MAX_IMAGE_EDGE * SLICES_SPAN);

/** Decoded pixels, row by row, `channels` bytes each. */
export interface Pixels {
  readonly channels: Channels;
  readonly data: Uint8Array;
  readonly height: number;
  readonly width: number;
}

/** Rows of one slice; `overlaps` when it repeats the bottom of the slice above. */
export interface Slice {
  readonly height: number;
  readonly overlaps: boolean;
  readonly top: number;
}

/** Too tall to send as one image without its text shrinking past reading. */
export const isTall = (width: number, height: number): boolean =>
  height > MAX_IMAGE_EDGE && height > width * TALL_RATIO;

/**
 * Slices that cover the image top to bottom: one for an image that isn't
 * tall, at most `MAX_SLICES` for one that is. Each cut goes through a blank
 * row, such as the gap between two lines of an e-receipt, so no line is
 * split and the slices don't overlap. Where a slice has no blank row near its
 * bottom, such as on a photo of a paper receipt, the next slice overlaps it
 * by a few lines instead and is marked `overlaps`.
 */
export function sliceRows(pixels: Pixels): Slice[] {
  const { width, height } = pixels;
  if (!isTall(width, height)) {
    return [{ top: 0, height, overlaps: false }];
  }
  const maxHeight = Math.max(
    Math.round(width * SLICE_RATIO),
    Math.ceil(height / SLICES_SPAN)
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
  for (let pixel = 1; pixel < width; pixel += 1) {
    const offset = start + pixel * channels;
    for (let channel = 0; channel < channels; channel += 1) {
      const first = data[start + channel] ?? 0;
      if (Math.abs((data[offset + channel] ?? 0) - first) > BLANK_TOLERANCE) {
        return false;
      }
    }
  }
  return true;
}
