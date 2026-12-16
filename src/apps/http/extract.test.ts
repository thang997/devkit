import { describe, expect, it } from "vitest";
import { asRules, getPath, runRules, splitPath, type ExtractRule } from "./extract";

const rule = (p: Partial<ExtractRule>): ExtractRule => ({ on: true, name: "x", from: "json", path: "", scope: "global", ...p });

describe("extract", () => {
  it("tách đường dẫn JSON", () => {
    expect(splitPath("$.data.items[0].id")).toEqual(["data", "items", "0", "id"]);
    expect(splitPath(`a["x y"].b`)).toEqual(["a", "x y", "b"]);
    expect(splitPath("a.0.b")).toEqual(["a", "0", "b"]);
  });

  it("lấy giá trị, chỉ số âm, thiếu thì undefined", () => {
    const o = { a: { list: [{ id: 1 }, { id: 2 }] } };
    expect(getPath(o, "a.list[-1].id")).toBe(2);
    expect(getPath(o, "a.nope.id")).toBeUndefined();
    expect(getPath(o, "a.list.x")).toBeUndefined();
  });

  it("chạy quy tắc từ JSON / header / status", () => {
    const resp = { status: 201, headers: [["X-Token", "abc"]] as [string, string][], body: '{"data":{"token":"t1","n":5,"o":{"k":1}}}' };
    const { got, missing } = runRules([
      rule({ name: "token", path: "data.token" }),
      rule({ name: "n", path: "data.n" }),
      rule({ name: "o", path: "data.o" }),
      rule({ name: "h", from: "header", path: "x-token" }),
      rule({ name: "s", from: "status" }),
      rule({ name: "miss", path: "data.zzz" }),
      rule({ name: "off", path: "data.token", on: false }),
    ], resp);
    expect(Object.fromEntries(got.map((g) => [g.rule.name, g.value]))).toEqual({ token: "t1", n: "5", o: '{"k":1}', h: "abc", s: "201" });
    expect(missing).toEqual(["miss"]);
  });

  it("body không phải JSON → báo thiếu", () => {
    expect(runRules([rule({ name: "a", path: "a" })], { status: 200, headers: [], body: "<html>" }).missing).toEqual(["a"]);
  });

  it("chuẩn hoá dữ liệu cũ", () => {
    expect(asRules(undefined)).toEqual([]);
    expect(asRules([{ name: "a", from: "??", scope: "folder" }])).toEqual([{ on: true, name: "a", from: "json", path: "", scope: "folder" }]);
  });
});
