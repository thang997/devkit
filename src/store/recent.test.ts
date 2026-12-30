import { describe, expect, it } from "vitest";
import type { Tab } from "../apps/types";
import { pushRecent, recentKey, RECENT_MAX, toRecent, type RecentItem } from "./recent";

const tab = (p: Partial<Tab> & Pick<Tab, "appId" | "id">): Tab => ({ title: "t", payload: {}, ...p });
const item = (key: string, ts = 0): RecentItem => ({ key, appId: "git", id: key, title: key, payload: {}, ts });

describe("recentKey", () => {
  it("cùng nội dung → cùng khoá dù id tab khác", () => {
    expect(recentKey(tab({ appId: "http", id: "http:saved-1", payload: { savedId: "r1" } })))
      .toBe(recentKey(tab({ appId: "http", id: "http:saved-2", payload: { savedId: "r1" } })));
    expect(recentKey(tab({ appId: "ssh", id: "ssh:term:a", payload: { hostId: "h1" } })))
      .toBe(recentKey(tab({ appId: "ssh", id: "ssh:term:b", payload: { hostId: "h1" } })));
  });
  it("container khác host thường; không có định danh → theo id tab", () => {
    expect(recentKey(tab({ appId: "ssh", id: "x", payload: { hostId: "h1", container: "c" } })))
      .not.toBe(recentKey(tab({ appId: "ssh", id: "y", payload: { hostId: "h1" } })));
    expect(recentKey(tab({ appId: "tools", id: "tools:x" }))).toBe("tools:tools:x");
  });
});

describe("toRecent", () => {
  it("bỏ editor, request nháp, PDF không đường dẫn", () => {
    expect(toRecent(tab({ appId: "editor", id: "d1", payload: { path: "a.txt" } }))).toBeNull();
    expect(toRecent(tab({ appId: "http", id: "http:new-1" }))).toBeNull();
    expect(toRecent(tab({ appId: "pdf", id: "p", payload: { path: "" } }))).toBeNull();
  });
  it("Tools không lưu dữ liệu đã dán; SSH bỏ số #n", () => {
    expect(toRecent(tab({ appId: "tools", id: "tools:jwt", payload: { tool: "jwt", input: "secret" } }))?.payload.input).toBe("");
    expect(toRecent(tab({ appId: "ssh", id: "s", title: "web #3", payload: { hostId: "h" } }))?.title).toBe("web");
  });
  it("payload không tuần tự hoá được → null", () => {
    const p: Record<string, unknown> = {};
    p.self = p;
    expect(toRecent(tab({ appId: "git", id: "g", payload: p }))).toBeNull();
  });
});

describe("pushRecent", () => {
  it("mới nhất lên đầu, bỏ trùng theo khoá", () => {
    const l = pushRecent([item("a"), item("b"), item("c")], item("b", 9));
    expect(l.map((r) => r.key)).toEqual(["b", "a", "c"]);
    expect(l[0].ts).toBe(9);
  });
  it("cắt còn tối đa", () => {
    let l: RecentItem[] = [];
    for (let i = 0; i < RECENT_MAX + 5; i++) l = pushRecent(l, item(`k${i}`));
    expect(l).toHaveLength(RECENT_MAX);
    expect(l[0].key).toBe(`k${RECENT_MAX + 4}`);
  });
});
