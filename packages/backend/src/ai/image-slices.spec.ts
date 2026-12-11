import { describe, expect, it } from "vitest";
import { MAX_SLICES, type Pixels, sliceRows } from "./image-slices";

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

/** Like an e-receipt: black text, 30 px lines with 30 px gaps. */
const receipt = (width: number, height: number) =>
  draw(width, height, (x, y) =>
    y % 60 < 30 && x > 40 && x < width / 2 && x % 7 < 4 ? 0 : 255
  );

/** Like a photo: no row of one colour. */
const photo = (width: number, height: number) =>
  draw(width, height, (x) => (x * 3) % 256);

const isTextRow = (y: number) => y % 60 < 30;

describe("sliceRows", () => {
  it("keeps an image that isn't tall whole", () => {
    // Taller than a slice, but not twice its width.
    expect(sliceRows(receipt(1200, 2200))).toEqual([
      { top: 0, height: 2200, overlaps: false },
    ]);
    // Twice its width, but short enough to send whole.
    expect(sliceRows(receipt(400, 1600))).toEqual([
      { top: 0, height: 1600, overlaps: false },
    ]);
  });

  it("cuts between lines, without overlap", () => {
    const rows = sliceRows(receipt(1170, 16_312));

    expect(rows.length).toBeGreaterThan(1);
    expect(rows.length).toBeLessThanOrEqual(MAX_SLICES);
    expect(rows[0]?.top).toBe(0);
    for (const [index, row] of rows.entries()) {
      expect(row.overlaps).toBe(false);
      const next = rows[index + 1];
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
