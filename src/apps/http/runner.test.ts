import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadScriptEngine } from "./scriptEngine";
import { getVars, removeVar, setVar } from "./vars";
import { anyWriteish, collectRunItems, parseData, runFolder, summarize, toHtml, toJUnit, type RunItem, type RunResult } from "./runner";
import type { HttpReq, HttpResp } from "./api";
import type { SavedReq, TreeNode } from "./collections";

const req = (p: Partial<SavedReq>): SavedReq => ({ method: "GET", url: "", headers: [], body: "", insecure: false, ...p });
const item = (id: string, p: Partial<SavedReq>): RunItem => ({ id, name: id, path: "", req: req(p) });
const ok = (status = 200, body = "{}"): HttpResp => ({ status, statusText: "OK", headers: [["content-type", "application/json"]], body, bodyBytes: body.length, timeMs: 5, truncated: false });

describe("parseData", () => {
  it("CSV có dấu nháy, dấu phẩy trong ô, dòng trống", () => {
    expect(parseData('user,pass\n"a,b",1\n\n"say ""hi""",2\n', "d.csv")).toEqual([{ user: "a,b", pass: "1" }, { user: 'say "hi"', pass: "2" }]);
  });
  it("CSV dấu chấm phẩy (Excel VN), BOM, CRLF", () => {
    expect(parseData("﻿id;name\r\n1;An\r\n2;Bình", "x.csv")).toEqual([{ id: "1", name: "An" }, { id: "2", name: "Bình" }]);
  });
  it("JSON mảng object, giá trị không phải chuỗi thành JSON", () => {
    expect(parseData('[{"id":1,"tags":["a"]},{"id":"2"}]', "d.json")).toEqual([{ id: "1", tags: '["a"]' }, { id: "2" }]);
    expect(() => parseData("[1,2]", "d.json")).toThrow();
  });
});

describe("collectRunItems", () => {
  it("theo thứ tự cây, kèm đường dẫn thư mục con", () => {
    const tree: TreeNode[] = [
      { kind: "req", id: "a", name: "A", req: req({}) },
      { kind: "folder", id: "f", name: "Sub", open: true, children: [{ kind: "req", id: "b", name: "B", req: req({}) }] },
      { kind: "req", id: "c", name: "C", req: req({}) },
    ];
    expect(collectRunItems({ children: tree }).map((i) => `${i.path}|${i.id}`)).toEqual(["|a", "Sub|b", "|c"]);
  });
});

describe("runFolder", () => {
  beforeAll(async () => { await loadScriptEngine(); });
  beforeEach(() => { for (const k of Object.keys(getVars())) removeVar(k); });

  const hooks = (send: (r: HttpReq) => Promise<HttpResp>, sent: HttpReq[] = []) => ({
    send: (r: HttpReq) => { sent.push(r); return send(r); },
    onResult: () => {},
    shouldStop: () => false,
    sleep: async () => {},
  });

  it("dữ liệu CSV: mỗi dòng một vòng, biến dữ liệu thay trong URL và thắng biến chung", async () => {
    setVar("base", "https://api.test");
    setVar("id", "global");
    const sent: HttpReq[] = [];
    const { results, summary } = await runFolder(
      { items: [item("r1", { url: "{{base}}/users/{{id}}" })], iterations: 5, data: [{ id: "1" }, { id: "2" }], delayMs: 0, stopOnFail: false, timeoutSecs: 30 },
      hooks(async () => ok(), sent),
    );
    expect(sent.map((s) => s.url)).toEqual(["https://api.test/users/1", "https://api.test/users/2"]);
    expect(results.map((r) => r.iteration)).toEqual([1, 2]);
    expect(summary).toMatchObject({ requests: 2, failedRequests: 0, iterations: 2 });
  });

  it("biến do request trước lưu, request sau dùng được; pm.test đếm đạt/trượt", async () => {
    const sent: HttpReq[] = [];
    const items = [
      item("login", { method: "POST", url: "https://a/login", script: 'pm.test("có token", () => pm.expect(json.token).to.be.ok); setVar("tk", json.token);' }),
      item("me", { url: "https://a/me", auth: { type: "bearer", token: "{{tk}}", username: "", password: "", key: "", value: "" }, script: 'pm.test("200", () => pm.response.to.have.status(201));' }),
    ];
    const { results, summary } = await runFolder(
      { items, iterations: 1, data: null, delayMs: 0, stopOnFail: false, timeoutSecs: 30 },
      hooks(async (r) => (r.url.endsWith("/login") ? ok(200, '{"token":"T1"}') : ok(200)), sent),
    );
    expect(sent[1].headers).toContainEqual({ name: "Authorization", value: "Bearer T1" });
    expect(results[0].tests).toEqual([{ name: "có token", ok: true }]);
    expect(results[1].tests[0].ok).toBe(false);
    expect(summary).toMatchObject({ tests: 2, failedTests: 1, failedRequests: 1 });
  });

  it("dừng khi lỗi; WebSocket bị bỏ qua; lỗi mạng ghi vào kết quả", async () => {
    const items = [item("ws", { kind: "ws", url: "wss://x" }), item("bad", { url: "https://down" }), item("after", { url: "https://a" })];
    const { results, summary } = await runFolder(
      { items, iterations: 2, data: null, delayMs: 0, stopOnFail: true, timeoutSecs: 30 },
      hooks(async (r) => { if (r.url.includes("down")) throw new Error("connection refused"); return ok(); }),
    );
    expect(results.map((r) => r.itemId)).toEqual(["ws", "bad"]);
    expect(results[0].skipped).toBe(true);
    expect(results[1].error).toBe("connection refused");
    expect(summary).toMatchObject({ stopped: true, skipped: 1, failedRequests: 1 });
  });

  it("pre-script lỗi → không gửi", async () => {
    const sent: HttpReq[] = [];
    const { results } = await runFolder(
      { items: [item("p", { url: "https://a", preScript: "throw new Error('boom')" })], iterations: 1, data: null, delayMs: 0, stopOnFail: false, timeoutSecs: 30 },
      hooks(async () => ok(), sent),
    );
    expect(sent).toHaveLength(0);
    expect(results[0].error).toMatch(/boom/);
  });

  it("anyWriteish: GET/GQL query = đọc; POST / mutation / SOAP = ghi; WS bỏ qua", () => {
    expect(anyWriteish([item("a", {}), item("b", { kind: "graphql", body: "query { a }" }), item("w", { kind: "ws" })])).toBe(false);
    expect(anyWriteish([item("a", { method: "DELETE" })])).toBe(true);
    expect(anyWriteish([item("a", { kind: "graphql", body: "mutation { x }" })])).toBe(true);
    expect(anyWriteish([item("a", { kind: "soap" })])).toBe(true);
  });
});

describe("báo cáo", () => {
  const r = (p: Partial<RunResult>): RunResult => ({
    seq: 1, iteration: 1, itemId: "x", name: "Get <user>", path: "Users", badge: "GET", url: "https://a/u?x=1&y=2", status: 200, statusText: "OK",
    timeMs: 12, bytes: 2, tests: [], error: null, skipped: false, request: null, respHeaders: [], respBody: "", notes: [], ...p,
  });
  const results = [r({ tests: [{ name: "ok", ok: true }] }), r({ seq: 2, name: "Bad", tests: [{ name: "status", ok: false, msg: 'expected 200 to equal "201"' }] }), r({ seq: 3, skipped: true, badge: "WS" })];
  const s = summarize(results, 1, 1234, false);

  it("JUnit: escape, failure cho test trượt, skipped cho WS", () => {
    const x = toJUnit("Shop & co", results, s);
    expect(x).toContain('<testsuites name="Shop &amp; co" tests="3" failures="1" skipped="1" time="1.234">');
    expect(x).toContain('name="Users / Get &lt;user&gt;"');
    expect(x).toContain('<failure message="status: expected 200 to equal &quot;201&quot;" type="assert"/>');
    expect(x).toContain("<skipped");
  });
  it("HTML: escape tên và URL", () => {
    const h = toHtml("<b>x</b>", results, s, { title: "Run", requests: "Requests", tests: "Tests", failed: "Failed", time: "Time", status: "Status" });
    expect(h).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(h).toContain("Get &lt;user&gt;");
    expect(h).toContain("https://a/u?x=1&amp;y=2");
    expect(h).not.toContain("<b>x</b>");
  });
});
