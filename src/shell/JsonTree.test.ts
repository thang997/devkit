import { describe, expect, it } from "vitest";
import { jsonPath } from "./JsonTree";
import { getPath } from "../apps/http/extract";

describe("jsonPath", () => {
  it("dựng đường dẫn đọc lại được bằng getPath của tab Biến", () => {
    const obj = { data: { items: [{ id: 7 }], "a b": { "x.y": 1 } } };
    const p1 = jsonPath(jsonPath(jsonPath(jsonPath("", "data"), "items"), 0), "id");
    expect(p1).toBe("data.items[0].id");
    expect(getPath(obj, p1)).toBe(7);
    const p2 = jsonPath(jsonPath(jsonPath("", "data"), "a b"), "x.y");
    expect(p2).toBe('data["a b"]["x.y"]');
    expect(getPath(obj, p2)).toBe(1);
  });
});
