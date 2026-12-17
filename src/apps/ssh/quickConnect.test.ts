import { describe, expect, it } from "vitest";
import { parseQuickConnect, targetKey } from "./quickConnect";
import { pushRecent, type RecentConn } from "./recent";
import { snippetPayload } from "./snippets";
import { crumbs, fmtMtime, matchName, parseMtime } from "./sftpFormat";

describe("parseQuickConnect", () => {
  const t = (user: string, host: string, port = 22, keyPath = "") => ({ user, host, port, keyPath });
  it("user@host", () => expect(parseQuickConnect("deploy@10.0.1.11")).toEqual(t("deploy", "10.0.1.11")));
  it("user@host:port", () => expect(parseQuickConnect("root@srv.example.com:2222")).toEqual(t("root", "srv.example.com", 2222)));
  it("ssh user@host -p", () => expect(parseQuickConnect("ssh deploy@web-01 -p 2200")).toEqual(t("deploy", "web-01", 2200)));
  it("ssh -p before dest", () => expect(parseQuickConnect("ssh -p 2201 a@b")).toEqual(t("a", "b", 2201)));
  it("-p glued", () => expect(parseQuickConnect("ssh -p2202 a@b")).toEqual(t("a", "b", 2202)));
  it("-l user host", () => expect(parseQuickConnect("ssh -l ops bastion")).toEqual(t("ops", "bastion")));
  it("-i key with quotes", () => expect(parseQuickConnect(`ssh -i "C:\\Users\\me\\my key" u@h`)).toEqual(t("u", "h", 22, "C:\\Users\\me\\my key")));
  it("ipv6 bracket", () => expect(parseQuickConnect("u@[::1]:2022")).toEqual(t("u", "::1", 2022)));
  it("trims spaces", () => expect(parseQuickConnect("   u@h   ")).toEqual(t("u", "h")));
  it("plain search text → null", () => {
    expect(parseQuickConnect("web")).toBeNull();
    expect(parseQuickConnect("")).toBeNull();
    expect(parseQuickConnect("ssh")).toBeNull();
  });
  it("rejects bad port", () => {
    expect(parseQuickConnect("u@h:0")).toBeNull();
    expect(parseQuickConnect("u@h:70000")).toBeNull();
    expect(parseQuickConnect("ssh u@h -p abc")).toBeNull();
    expect(parseQuickConnect("ssh u@h -p")).toBeNull();
  });
  it("rejects option injection and extras", () => {
    expect(parseQuickConnect("u@-oProxyCommand=calc")).toBeNull();
    expect(parseQuickConnect("ssh -oProxyCommand=calc u@h")).toBeNull();
    expect(parseQuickConnect("ssh u@h uptime")).toBeNull();
    expect(parseQuickConnect("@h")).toBeNull();
    expect(parseQuickConnect("u@")).toBeNull();
  });
  it("targetKey", () => expect(targetKey({ user: "u", host: "h", port: 22 })).toBe("u@h:22"));
});

describe("pushRecent", () => {
  const r = (hostId: string, ts = 0): RecentConn => ({ hostId, user: "u", host: "h", port: 22, keyPath: "", ts });
  it("moves duplicate to front and caps", () => {
    const list = [r("a"), r("b"), r("c")];
    expect(pushRecent(list, r("c", 9)).map((x) => x.hostId)).toEqual(["c", "a", "b"]);
    expect(pushRecent(list, r("d"), 3).map((x) => x.hostId)).toEqual(["d", "a", "b"]);
  });
});

describe("snippetPayload", () => {
  it("adds Enter", () => expect(snippetPayload("df -h", true)).toBe("df -h\r"));
  it("no Enter", () => expect(snippetPayload("df -h\n", false)).toBe("df -h"));
  it("multi-line", () => expect(snippetPayload("cd /tmp\r\nls", true)).toBe("cd /tmp\rls\r"));
});

describe("sftpFormat", () => {
  it("parseMtime", () => {
    const d = parseMtime("2026/12/05 09:07")!;
    expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 5, 9, 7]);
    expect(parseMtime("Dec 15 10:21")).toBeNull();
  });
  it("vi format dd/MM/yyyy HH:mm", () => expect(fmtMtime("2026/12/05 09:07", "vi")).toBe("05/12/2026 09:07"));
  it("en uses Intl", () => {
    const s = fmtMtime("2026/12/05 19:07", "en");
    expect(s).toContain("2026");
    expect(s).toContain("19:07");
    expect(s).toContain("Dec");
  });
  it("unknown format kept", () => expect(fmtMtime("Dec 15 10:21", "vi")).toBe("Dec 15 10:21"));
  it("crumbs", () => {
    expect(crumbs("/")).toEqual([{ name: "/", path: "/" }]);
    expect(crumbs("/home/deploy/")).toEqual([
      { name: "/", path: "/" }, { name: "home", path: "/home" }, { name: "deploy", path: "/home/deploy" },
    ]);
  });
  it("matchName", () => {
    expect(matchName("docker-compose.yml", "COMPOSE")).toBe(true);
    expect(matchName("docker-compose.yml", "dock yml")).toBe(true);
    expect(matchName("nginx.conf", "yml")).toBe(false);
    expect(matchName("x", "  ")).toBe(true);
  });
});
