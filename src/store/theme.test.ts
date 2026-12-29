import { describe, expect, it } from "vitest";
import { contrast, derivePalette } from "./theme";

describe("màu nhấn tuỳ chỉnh — derivePalette", () => {
  // Màu khó: quá nhạt, quá đậm, vàng chói, xám, đen, trắng.
  const samples = ["#c2410c", "#ffeb3b", "#00ff00", "#0000ff", "#ffffff", "#000000", "#808080", "#ff69b4", "#22d3ee"];
  for (const hex of samples) {
    it(`${hex}: nút chữ trắng, chữ trên nền tối và nền sáng đều ≥ 4.5:1`, () => {
      const p = derivePalette(hex);
      expect(contrast(p.primary, "#ffffff")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.dark, "#0d1117")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.dark, "#21262d")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.light, "#f8f8f9")).toBeGreaterThanOrEqual(4.5);
      expect(contrast(p.light, "#e4e4e7")).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("màu đã đủ tương phản thì giữ nguyên", () => {
    expect(derivePalette("#1f6feb").primary).toBe("#1f6feb");
  });

  it("mã sai → màu mặc định", () => {
    expect(derivePalette("xyz").primary).toBe("#1f6feb");
  });
});
