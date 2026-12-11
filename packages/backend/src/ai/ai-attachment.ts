import type { AttachmentMimeType } from "@homesplit/contracts";
import sharp from "sharp";
import { openImage } from "@/images";
import { type AiInput, aiError } from "./ai-client";
import {
  isTall,
  MAX_IMAGE_EDGE,
  MAX_SLICED_HEIGHT,
  MAX_SLICED_WIDTH,
  type Pixels,
  type Slice,
  sliceRows,
} from "./image-slices";

/** Sent before a slice that starts where the one above ends. */
const CONTINUES_NOTE =
  "The next image is the next part of the same picture: it continues exactly where the image before it ends, and no lines repeat.";

/** Sent before a slice that repeats the bottom of the one above. */
const OVERLAPS_NOTE =
  "The next image is the next part of the same picture: it starts with the last few lines of the image before it, which are the same lines, not new ones.";

/**
 * Turns a stored attachment into model input. A PDF goes as it is. An image
 * is turned upright and re-encoded as JPEG, which every vision model reads
 * (HEIC included) and which drops EXIF and GPS metadata.
 *
 * An image is shrunk to `MAX_IMAGE_EDGE`, which leaves a long e-receipt too
 * narrow to read, so a tall image is sent as slices, top to bottom, each
 * shrunk on its own (see `sliceRows`). A text part before each slice after
 * the first says how it joins the one above, so prompts needn't know.
 */
export async function attachmentInput(
  content: Buffer,
  mimeType: AttachmentMimeType
): Promise<AiInput[]> {
  if (mimeType === "application/pdf") {
    return [{ type: "file", mimeType, data: content }];
  }
  // Content that can't be decoded as its type is a bad file.
  const pixels = await decode(content, mimeType).catch(() => undefined);
  if (!pixels) {
    throw aiError(
      415,
      "UNSUPPORTED_FILE_TYPE",
      "The attachment can't be read as an image"
    );
  }
  const input: AiInput[] = [];
  for (const [index, slice] of sliceRows(pixels).entries()) {
    if (index > 0) {
      const text = slice.overlaps ? OVERLAPS_NOTE : CONTINUES_NOTE;
      input.push({ type: "text", text });
    }
    // biome-ignore lint/performance/noAwaitInLoops: one slice at a time, to bound memory
    const data = await toJpeg(pixels, slice);
    input.push({ type: "image", mimeType: "image/jpeg", data });
  }
  return input;
}

/**
 * The image upright, on white, and no larger than it will be sent. Throws for
 * content that can't be decoded as its type.
 */
async function decode(content: Buffer, mimeType: string): Promise<Pixels> {
  const image = await openImage(content, mimeType);
  const { width, height } = (await image.metadata()).autoOrient;
  const [maxWidth, maxHeight] = isTall(width, height)
    ? [MAX_SLICED_WIDTH, MAX_SLICED_HEIGHT]
    : [MAX_IMAGE_EDGE, MAX_IMAGE_EDGE];
  const { data, info } = await image
    .rotate()
    .resize(maxWidth, maxHeight, { fit: "inside", withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    data,
    width: info.width,
    height: info.height,
    channels: info.channels,
  };
}

function toJpeg(pixels: Pixels, { top, height }: Slice): Promise<Buffer> {
  const { data, width, channels } = pixels;
  return sharp(data, { raw: { width, height: pixels.height, channels } })
    .extract({ left: 0, top, width, height })
    .resize(MAX_IMAGE_EDGE, MAX_IMAGE_EDGE, {
      fit: "inside",
      withoutEnlargement: true,
    })
    .jpeg({ quality: 85 })
    .toBuffer();
}
