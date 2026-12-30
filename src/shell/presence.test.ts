import { describe, expect, it } from "vitest";
import { runningApps, type Presence } from "./presence";

const p = (label: string, focusedAt: number, active: Presence["active"], ...ids: Presence["active"][]): Presence => ({
  label, focusedAt, active, apps: ids.map((id) => ({ id: id!, tabs: [], activeTabId: null })),
});

describe("runningApps", () => {
  it("cửa sổ này đứng đầu, còn lại theo lần focus gần nhất", () => {
    const list = [p("app-db", 300, "db", "db"), p("main", 100, "http", "http"), p("app-ssh", 500, "ssh", "ssh")];
    expect(runningApps(list).map((a) => a.id)).toEqual(["http", "ssh", "db"]);
  });

  it("trong một cửa sổ app đang hiển thị đứng trước; app trùng ở hai cửa sổ chỉ tính một lần", () => {
    const list = [p("main", 1, "git", "pdf", "git"), p("app-pdf", 9, "pdf", "pdf")];
    expect(runningApps(list).map((a) => [a.id, a.label])).toEqual([["git", "main"], ["pdf", "main"]]);
  });
});
