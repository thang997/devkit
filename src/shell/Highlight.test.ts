import { describe, expect, it } from "vitest";
import { matchRanges } from "./Highlight";

describe("matchRanges", () => {
  it("khớp không dấu trên chữ có dấu", () => {
    expect(matchRanges("Tiện ích", "tien")).toEqual([[0, 4]]);
    expect(matchRanges("Đường dẫn", "duong")).toEqual([[0, 5]]);
  });
  it("nhiều từ, không phân biệt hoa thường, gộp đoạn liền nhau", () => {
    expect(matchRanges("Redis Cache", "cache red")).toEqual([[0, 3], [6, 11]]);
    expect(matchRanges("aaaa", "aa")).toEqual([[0, 4]]);
  });
  it("không có từ hoặc không khớp", () => {
    expect(matchRanges("abc", "  ")).toEqual([]);
    expect(matchRanges("abc", "x")).toEqual([]);
  });
});
