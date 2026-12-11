import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { AppError } from "@/http/app-error";
import {
  attachmentInput,
  MAX_SLICES,
  OVERLAP_NOTE,
  type Pixels,
  sliceRows,
} from "./ai-attachment";
import type { AiInput } from "./ai-client";

/** Grey pixels, each from `shade(x, y)`. */
function draw(
  width: number,
  height: number,
  shade: (x: number, y: number) => number
): Pixels {
  const data = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      data.fill(shade(x, y), (y * width + x) * 3, (y * width + x + 1) * 3);
    }
  }
  return { data, width, height, channels: 3 };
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

const isTextRow = (y: number) => y % 60 < 30;

const png = ({ data, width, height }: Pixels) =>
  sharp(data, { raw: { width, height, channels: 3 } })
    .png()
    .toBuffer();

const solid = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: "#ffffff" } })
    .png()
    .toBuffer();

const bytes = (input: AiInput | undefined): Uint8Array | undefined =>
  input && input.type !== "text" ? input.data : undefined;

function sizes(inputs: AiInput[]) {
  return Promise.all(
    inputs.map(async (input) => {
      expect(input).toMatchObject({ type: "image", mimeType: "image/jpeg" });
      const { width, height } = await sharp(bytes(input)).metadata();
      return { width, height };
    })
  );
}

/** 0 for black, 255 for white. */
async function brightness(input: AiInput | undefined): Promise<number> {
  const stats = await sharp(bytes(input)).stats();
  return stats.channels[0]?.mean ?? Number.NaN;
}

describe("attachmentInput", () => {
  it("sends a normal photo as one image no longer than 2048 px", async () => {
    const inputs = await attachmentInput(await solid(3000, 4000), "image/png");

    expect(await sizes(inputs)).toEqual([{ width: 1536, height: 2048 }]);
  });

  it("sends a tall image that fits as it is", async () => {
    const inputs = await attachmentInput(await solid(400, 1600), "image/png");

    expect(await sizes(inputs)).toEqual([{ width: 400, height: 1600 }]);
  });

  it("cuts a 1080 × 9000 screenshot into full-width slices in order", async () => {
    const screenshot = await png(receipt(1080, 9000));

    const inputs = await attachmentInput(screenshot, "image/png");

    const slices = await sizes(inputs);
    expect(slices.length).toBeGreaterThan(1);
    expect(slices.length).toBeLessThanOrEqual(MAX_SLICES);
    for (const slice of slices) {
      expect(slice.width).toBe(1080);
    }
    // Cut between lines, so the slices add up to the image.
    const rows = slices.reduce((sum, slice) => sum + (slice.height ?? 0), 0);
    expect(rows).toBe(9000);
    // The grey top half comes first.
    expect(await brightness(inputs[0])).toBeLessThan(
      await brightness(inputs.at(-1))
    );
  });

  it("marks slices that repeat lines from the one above", async () => {
    const inputs = await attachmentInput(
      await png(photo(1000, 9000)),
      "image/png"
    );

    // A photo has no blank rows, so every slice after the first overlaps.
    const [first, ...rest] = inputs;
    expect(first?.type).toBe("image");
    expect(rest.length).toBeGreaterThan(0);
    for (const [index, input] of rest.entries()) {
      expect(input).toMatchObject(
        index % 2 === 0
          ? { type: "text", text: OVERLAP_NOTE }
          : { type: "image" }
      );
    }
  });

  it("adds no note between slices cut between lines", async () => {
    const inputs = await attachmentInput(
      await png(receipt(1080, 9000)),
      "image/png"
    );

    expect(inputs.every((input) => input.type === "image")).toBe(true);
  });

  it("caps the slices of a very tall image", async () => {
    const strip = await png(photo(500, 30_000));

    const inputs = await attachmentInput(strip, "image/png");

    const slices = await sizes(
      inputs.filter((input) => input.type === "image")
    );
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

describe("sliceRows", () => {
  it("cuts between lines, without overlap", () => {
    const rows = sliceRows(receipt(1170, 16_312));

    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(MAX_SLICES);
    expect(rows[0]?.top).toBe(0);
    for (const [index, row] of rows.entries()) {
      const next = rows[index + 1];
      expect(row.overlaps).toBe(false);
      if (next) {
        expect(next.top).toBe(row.top + row.height);
        expect(isTextRow(next.top)).toBe(false);
      } else {
        expect(row.top + row.height).toBe(16_312);
      }
    }
  });

  it("overlaps slices where there's no blank row", () => {
    const rows = sliceRows(photo(1000, 9000));

    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(MAX_SLICES);
    for (const [index, row] of rows.entries()) {
      expect(row.overlaps).toBe(index > 0);
      const next = rows[index + 1];
      if (next) {
        // 15% of the width shared with the next slice.
        expect(row.top + row.height - next.top).toBe(150);
      }
    }
    const last = rows.at(-1);
    expect((last?.top ?? 0) + (last?.height ?? 0)).toBe(9000);
  });

  it("keeps to the cap whether or not it finds blank rows", () => {
    expect(sliceRows(photo(200, 40_000)).length).toBeLessThanOrEqual(
      MAX_SLICES
    );
    expect(sliceRows(receipt(200, 40_000)).length).toBeLessThanOrEqual(
      MAX_SLICES
    );
  });
});
