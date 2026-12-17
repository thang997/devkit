import { describe, expect, it } from "vitest";
import { pairSplit, parseDiff } from "./diffParse";
import { joinMessage, splitMessage, syncState } from "./sync";

describe("syncState", () => {
  const base = { branch: "main", upstream: "origin/main", ahead: 0, behind: 0 };
  it("fetch khi chưa có status / detached / đã đồng bộ", () => {
    expect(syncState(null)).toEqual({ kind: "fetch", n: 0 });
    expect(syncState({ ...base, branch: null, ahead: 3 })).toEqual({ kind: "fetch", n: 0 });
    expect(syncState(base)).toEqual({ kind: "fetch", n: 0 });
  });
  it("publish khi chưa có upstream", () => {
    expect(syncState({ ...base, upstream: null, ahead: 2 })).toEqual({ kind: "publish", n: 0 });
  });
  it("push khi có commit chưa đẩy", () => {
    expect(syncState({ ...base, ahead: 2 })).toEqual({ kind: "push", n: 2 });
  });
  it("pull khi remote có commit mới, lệch nhau thì pull trước", () => {
    expect(syncState({ ...base, behind: 3 })).toEqual({ kind: "pull", n: 3 });
    expect(syncState({ ...base, ahead: 2, behind: 1 })).toEqual({ kind: "pull", n: 1 });
  });
});

describe("commit message", () => {
  it("ghép tiêu đề + mô tả", () => {
    expect(joinMessage(" Fix bug ", "")).toBe("Fix bug");
    expect(joinMessage("Fix bug", "  \n")).toBe("Fix bug");
    expect(joinMessage("Fix bug", "Line 1\nLine 2\n")).toBe("Fix bug\n\nLine 1\nLine 2");
  });
  it("tách message cũ về tiêu đề + mô tả", () => {
    expect(splitMessage("Fix bug")).toEqual({ summary: "Fix bug", description: "" });
    expect(splitMessage("Fix bug\n\nBody 1\nBody 2\n")).toEqual({ summary: "Fix bug", description: "Body 1\nBody 2" });
    expect(splitMessage("Fix bug\nBody")).toEqual({ summary: "Fix bug", description: "Body" });
  });
});

describe("pairSplit", () => {
  const diff = [
    "diff --git a/x.ts b/x.ts",
    "--- a/x.ts",
    "+++ b/x.ts",
    "@@ -1,6 +1,7 @@ head",
    " a",
    "-b",
    "-c",
    "+B",
    "+C",
    "+D",
    " e",
    "-f",
    " g",
    "+h",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  const rows = pairSplit(parseDiff(diff).files[0].lines);
  const view = rows.map((r) => (r.k === "pair" ? `${r.l?.t ?? "_"}|${r.r?.t ?? "_"}` : `#${r.k}`));
  it("ghép dòng xoá với dòng thêm liền sau, dư bên nào thì bên kia trống", () => {
    expect(view).toEqual(["#hunk", "a|a", "b|B", "c|C", "_|D", "e|e", "f|_", "g|g", "_|h", "#note"]);
  });
  it("giữ số dòng cũ bên trái, mới bên phải", () => {
    const r = rows[2];
    expect(r.k === "pair" && [r.l?.o, r.r?.n]).toEqual([2, 2]);
  });
  it("xoá sau thêm là nhóm mới", () => {
    const lines = parseDiff(["diff --git a/y b/y", "@@ -1,2 +1,2 @@", "+n", "-o"].join("\n")).files[0].lines;
    expect(pairSplit(lines).map((r) => (r.k === "pair" ? `${r.l?.t ?? "_"}|${r.r?.t ?? "_"}` : r.k))).toEqual(["hunk", "_|n", "o|_"]);
  });
});
