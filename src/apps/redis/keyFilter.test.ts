import { describe, expect, it } from "vitest";
import { fmtBytes, globToRegExp, keyMatcher, kindLabel, parseTtl, scanPattern, shortTtl } from "./keyFilter";

describe("scanPattern", () => {
  it("trống → *", () => {
    expect(scanPattern("")).toBe("*");
    expect(scanPattern("   ")).toBe("*");
  });
  it("chữ thường → *chữ*", () => expect(scanPattern("user")).toBe("*user*"));
  it("có glob → giữ nguyên", () => {
    expect(scanPattern("user:*")).toBe("user:*");
    expect(scanPattern("a?c")).toBe("a?c");
    expect(scanPattern("k[12]")).toBe("k[12]");
  });
});

describe("keyMatcher", () => {
  it("trống / * → null (không lọc)", () => {
    expect(keyMatcher("")).toBeNull();
    expect(keyMatcher("*")).toBeNull();
  });
  it("chữ thường: chứa chuỗi, không phân biệt hoa thường", () => {
    const m = keyMatcher("Sess")!;
    expect(m("user:1:session")).toBe(true);
    expect(m("user:1")).toBe(false);
  });
  it("glob khớp cả chuỗi", () => {
    const m = keyMatcher("user:*:session")!;
    expect(m("user:1001:session")).toBe(true);
    expect(m("xuser:1:session")).toBe(false);
    expect(keyMatcher("k[12]")!("k2")).toBe(true);
    expect(keyMatcher("k[^12]")!("k2")).toBe(false);
  });
  it("ký tự regex trong glob được escape", () => {
    expect(globToRegExp("a.b*").test("a.bc")).toBe(true);
    expect(globToRegExp("a.b*").test("axbc")).toBe(false);
    expect(globToRegExp("a\\*").test("a*")).toBe(true);
  });
});

describe("định dạng", () => {
  it("shortTtl", () => {
    expect(shortTtl(-1)).toBe("∞");
    expect(shortTtl(-2)).toBe("—");
    expect(shortTtl(5000)).toBe("5s");
    expect(shortTtl(3_540_000)).toBe("59m");
    expect(shortTtl(2 * 86_400_000)).toBe("2d");
  });
  it("kindLabel", () => {
    expect(kindLabel("string")).toBe("str");
    expect(kindLabel("ReJSON-RL")).toBe("json");
    expect(kindLabel("zset")).toBe("zset");
  });
  it("fmtBytes", () => {
    expect(fmtBytes(412)).toBe("412 B");
    expect(fmtBytes(2048)).toBe("2.0 KB");
  });
  it("parseTtl", () => {
    expect(parseTtl("90")).toBe(90);
    expect(parseTtl("15m")).toBe(900);
    expect(parseTtl("2h")).toBe(7200);
    expect(parseTtl("1d")).toBe(86400);
    expect(parseTtl("0")).toBeNull();
    expect(parseTtl("abc")).toBeNull();
  });
});
