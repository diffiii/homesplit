import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/http/app-error";
import { attachmentInput } from "./ai-attachment";
import type { AiInput } from "./ai-client";
import { MAX_SLICES } from "./image-slices";

/** A PNG of grey pixels, each from `shade(x, y)`. */
function draw(
  width: number,
  height: number,
  shade: (x: number, y: number) => number
): Promise<Buffer> {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data.fill(shade(x, y), (y * width + x) * 3, (y * width + x + 1) * 3);
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();
}

/** Like an e-receipt: black text, 30 px lines with 30 px gaps, the top half on a grey page. */
const receipt = (width: number, height: number) =>
  draw(width, height, (x, y) => {
    if (y % 60 < 30 && x > 40 && x < width / 2 && x % 7 < 4) {
      return 0;
    }
    return y < height / 2 ? 200 : 255;
  });

/** Like a photo: no row of one colour. */
const photo = (width: number, height: number) =>
  draw(width, height, (x) => (x * 3) % 256);

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
    .png()
    .toBuffer();

/** How the notes before slices say a slice joins the one above. */
const CONTINUES = /no lines repeat/u;
const OVERLAPS = /the same lines/u;

const images = (inputs: AiInput[]) =>
  inputs.filter((input) => input.type === "image");

function sizes(inputs: AiInput[]) {
  return Promise.all(
    images(inputs).map(async (input) => {
      expect(input.mimeType).toBe("image/jpeg");
      const { width, height } = await sharp(input.data).metadata();
      return { width, height };
    })
  );
}

/** 0 for black, 255 for white. */
async function brightness(input: AiInput | undefined): Promise<number> {
  const data = input?.type === "image" ? input.data : undefined;
  const stats = await sharp(data).stats();
  return stats.channels[0]?.mean ?? Number.NaN;
}

/** Text between the images, each matching `note`, and none before the first. */
function expectNotesBetween(inputs: AiInput[], note: RegExp) {
  expect(inputs[0]?.type).toBe("image");
  for (const [index, input] of inputs.entries()) {
    if (index % 2 === 1) {
      expect(input).toMatchObject({ type: "text", text: note });
    } else {
      expect(input.type).toBe("image");
    }
  }
  expect(inputs.at(-1)?.type).toBe("image");
}

describe("attachmentInput", () => {
  it("sends a normal photo as one image no longer than 2048 px", async () => {
    const inputs = await attachmentInput(await solid(3000, 4000), "image/png");

    expect(inputs).toHaveLength(1);
    expect(await sizes(inputs)).toEqual([{ width: 1536, height: 2048 }]);
  });

  it("sends a tall image that fits as it is", async () => {
    const inputs = await attachmentInput(await solid(400, 1600), "image/png");

    expect(await sizes(inputs)).toEqual([{ width: 400, height: 1600 }]);
  });

  it("cuts a 1080 × 9000 screenshot into full-width slices in order", async () => {
    const inputs = await attachmentInput(
      await receipt(1080, 9000),
      "image/png"
    );

    const slices = await sizes(inputs);
    expect(slices.length).toBeGreaterThan(1);
    expect(slices.length).toBeLessThanOrEqual(MAX_SLICES);
    for (const slice of slices) {
      expect(slice.width).toBe(1080);
    }
    // Cut between lines, so the slices add up to the image.
    const rows = slices.reduce((sum, slice) => sum + (slice.height ?? 0), 0);
    expect(rows).toBe(9000);
    expectNotesBetween(inputs, CONTINUES);
    // The grey top half comes first.
    expect(await brightness(inputs[0])).toBeLessThan(
      await brightness(inputs.at(-1))
    );
  });

  it("says where slices repeat lines from the one above", async () => {
    // A photo has no blank rows, so every slice after the first overlaps.
    const inputs = await attachmentInput(await photo(1000, 9000), "image/png");

    expect(images(inputs).length).toBeGreaterThan(1);
    expectNotesBetween(inputs, OVERLAPS);
  });

  it("narrows a wide tall image so its slices aren't shrunk again", async () => {
    const inputs = await attachmentInput(
      await receipt(3000, 12_000),
      "image/png"
    );

    for (const slice of await sizes(inputs)) {
      expect(slice.width).toBe(1365);
      expect(slice.height).toBeLessThanOrEqual(2048);
    }
  });

  it("caps the slices of a very tall image", async () => {
    const inputs = await attachmentInput(await photo(500, 30_000), "image/png");

    const slices = await sizes(inputs);
    expect(slices.length).toBeGreaterThan(1);
    expect(slices.length).toBeLessThanOrEqual(MAX_SLICES);
    for (const slice of slices) {
      // Still far wider than 34 px, what one image would be.
      expect(slice.width).toBeGreaterThan(250);
    }
  });

  it("turns a photo upright by its EXIF orientation before slicing", async () => {
    // Stored lying down; orientation 6 turns it a quarter clockwise.
    const sideways = await sharp(await solid(9000, 1080))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const inputs = await attachmentInput(sideways, "image/jpeg");

    const slices = await sizes(inputs);
    expect(slices.length).toBeGreaterThan(1);
    for (const slice of slices) {
      expect(slice.width).toBe(1080);
    }
  });

  it("turns a normal photo upright by its EXIF orientation", async () => {
    const sideways = await sharp(await solid(4000, 3000))
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();

    const inputs = await attachmentInput(sideways, "image/jpeg");

    expect(await sizes(inputs)).toEqual([{ width: 1536, height: 2048 }]);
  });

  it("sends a PDF as it is", async () => {
    const pdf = Buffer.from("%PDF-1.7");

    const inputs = await attachmentInput(pdf, "application/pdf");

    expect(inputs).toEqual([
      { type: "file", mimeType: "application/pdf", data: pdf },
    ]);
  });

  it("rejects content that isn't an image", async () => {
    const result = attachmentInput(Buffer.from("not a png"), "image/png");

    await expect(result).rejects.toBeInstanceOf(AppError);
    await expect(result).rejects.toMatchObject({
      code: "UNSUPPORTED_FILE_TYPE",
    });
  });
});
