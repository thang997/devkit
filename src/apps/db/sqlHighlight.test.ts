import { describe, expect, it } from "vitest";
import { tokenizeSql } from "./sqlHighlight";

const kinds = (s: string) => tokenizeSql(s).filter((t) => t.t).map((t) => `${t.t}:${t.v}`);

describe("tokenizeSql", () => {
  it("ghép lại đúng nguyên văn", () => {
    const s = "SELECT a, 'x''y' -- c\n/* b */ FROM `t` WHERE id = 1.5e3 AND $$q$$";
    expect(tokenizeSql(s).map((t) => t.v).join("")).toBe(s);
  });

  it("từ khoá, chuỗi, số, comment, tên trong nháy", () => {
    expect(kinds("select name from `users` where id = 10 -- hi")).toEqual([
      "kw:select", "kw:from", "id:`users`", "kw:where", "num:10", "cmt:-- hi",
    ]);
    expect(kinds("x = 'it''s' # mysql")).toEqual(["str:'it''s'", "cmt:# mysql"]);
  });

  it("hàm, không nhầm tên bảng và cột sau dấu chấm", () => {
    expect(kinds("SELECT count(*), t.order FROM t")).toEqual(["kw:SELECT", "fn:count", "kw:FROM"]);
    expect(kinds("INSERT INTO users (id) VALUES (1)")).toEqual(["kw:INSERT", "kw:INTO", "kw:VALUES", "num:1"]);
    expect(kinds("col1 + 2")).toEqual(["num:2"]);
  });

  it("chuỗi / comment chưa đóng kéo tới hết", () => {
    expect(kinds("select 'abc")).toEqual(["kw:select", "str:'abc"]);
    expect(kinds("/* abc")).toEqual(["cmt:/* abc"]);
  });
});
