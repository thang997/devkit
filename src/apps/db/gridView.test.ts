import { describe, expect, it } from "vitest";
import { csvField, filterRowIdx, numericMask, parseJsonCell, toCsv } from "./gridView";
import { nextQueryName, parseQTabs } from "./queryTabs";

describe("filterRowIdx", () => {
  const rows = [["1", "Alice", null], ["2", "bob", "x"], ["3", "Carol", "NULLABLE"]];
  it("ô lọc trống → null (không lọc)", () => {
    expect(filterRowIdx(rows, "")).toBeNull();
    expect(filterRowIdx(rows, "   ")).toBeNull();
  });
  it("khớp chứa, không phân biệt hoa thường, giữ chỉ số gốc", () => {
    expect(filterRowIdx(rows, "BO")).toEqual([1]);
    expect(filterRowIdx(rows, "a")).toEqual([0, 2]);
    expect(filterRowIdx(rows, "zzz")).toEqual([]);
  });
  it("gõ null khớp ô NULL", () => {
    expect(filterRowIdx(rows, "null")).toEqual([0, 2]);
  });
});

describe("CSV", () => {
  it("bọc nháy khi cần, NULL thành rỗng", () => {
    expect(csvField(null)).toBe("");
    expect(csvField("plain")).toBe("plain");
    expect(csvField("a,b")).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("line1\nline2")).toBe('"line1\nline2"');
    expect(csvField(" pad")).toBe('" pad"');
  });
  it("toCsv có tiêu đề + CRLF", () => {
    expect(toCsv(["id", "name"], [["1", "x,y"], ["2", null]])).toBe('id,name\r\n1,"x,y"\r\n2,\r\n');
  });
});

describe("numericMask", () => {
  it("cột toàn số (bỏ qua NULL) → 1; có chữ hoặc toàn NULL → 0", () => {
    const cols = ["id", "amt", "name", "empty", "mixed"];
    const rows = [["1", "12.50", "a", null, "1"], ["2", "-3e2", "b", null, "x"], ["10", null, "c", null, "2"]];
    expect(numericMask(cols, rows)).toBe("11000");
  });
});

describe("parseJsonCell", () => {
  it("chỉ nhận object/mảng JSON hợp lệ", () => {
    expect(parseJsonCell('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonCell(" [1,2] ")).toEqual([1, 2]);
    expect(parseJsonCell("{oops}")).toBeUndefined();
    expect(parseJsonCell("42")).toBeUndefined();
    expect(parseJsonCell(null)).toBeUndefined();
  });
});

describe("query tabs", () => {
  it("nextQueryName lấy số lớn nhất + 1", () => {
    expect(nextQueryName([], "Query")).toBe("Query 1");
    expect(nextQueryName([{ name: "Query 1" }, { name: "Query 3" }, { name: "Report" }], "Query")).toBe("Query 4");
  });
  it("parseQTabs: hỏng/trống → một tab rỗng; giữ tab hợp lệ + active", () => {
    const empty = parseQTabs(null, "Query");
    expect(empty.tabs).toHaveLength(1);
    expect(empty.tabs[0].name).toBe("Query 1");
    expect(empty.active).toBe(empty.tabs[0].id);
    expect(parseQTabs("{bad", "Query").tabs).toHaveLength(1);
    const st = parseQTabs(JSON.stringify({ tabs: [{ id: "a", name: "A", sql: "select 1", saved: "A" }, { id: "b", name: "B" }, { x: 1 }], active: "b" }), "Query");
    expect(st.tabs).toEqual([{ id: "a", name: "A", sql: "select 1", saved: "A" }, { id: "b", name: "B", sql: "" }]);
    expect(st.active).toBe("b");
    expect(parseQTabs(JSON.stringify({ tabs: [{ id: "a", name: "A", sql: "" }], active: "zz" }), "Query").active).toBe("a");
  });
});
