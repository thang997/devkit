// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (cmd: string, args: Record<string, unknown>) => {
    calls.push({ cmd, args });
    return { status: 200, statusText: "OK", headers: [], body: "{}" };
  }),
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const { callTool } = await import("./tools");

const hdr = (name: string, value: string) => ({ name, value, on: true });
function seed() {
  localStorage.clear();
  localStorage.setItem("devstation.http.vars", JSON.stringify({ host: "global.test", tok: "g", only: "global" }));
  localStorage.setItem("devstation.http.envs", JSON.stringify({
    active: "e1",
    list: [
      { id: "e1", name: "Staging", kind: "staging", vars: { host: "env.test", tok: "e" } },
      { id: "e2", name: "Live", kind: "prod", vars: { host: "live.test" } },
    ],
  }));
  localStorage.setItem("devstation.http.collections", JSON.stringify([
    {
      kind: "folder", id: "f1", name: "Api", open: true, vars: { tok: "folder" },
      children: [
        { kind: "req", id: "r1", name: "Get", req: { method: "GET", url: "https://{{host}}/x", headers: [hdr("X-Tok", "{{tok}}"), hdr("X-Only", "{{only}}")], body: "", insecure: false } },
        { kind: "req", id: "g1", name: "Gql", req: { kind: "graphql", method: "POST", url: "https://{{host}}/graphql", headers: [], body: "query { me { id } }", gqlVars: "{\"a\":1}", insecure: false } },
        { kind: "req", id: "s1", name: "Soap", req: { kind: "soap", method: "POST", url: "https://{{host}}/svc", headers: [], body: "<x/>", soapVersion: "1.1", soapAction: "urn:Add", insecure: false } },
        { kind: "req", id: "w1", name: "Sock", req: { kind: "ws", method: "GET", url: "wss://{{host}}/ws", headers: [], body: "hi", insecure: false } },
        { kind: "req", id: "gr1", name: "Rpc", req: { kind: "grpc", method: "GET", url: "{{host}}:50051", headers: [hdr("x-tok", "{{tok}}")], body: "{\"name\":\"{{tok}}\"}", insecure: false, grpc: { method: "demo.Greeter/Hello", protoFiles: ["C:/p/demo.proto"] } } },
        { kind: "req", id: "q1", name: "Queue", req: { kind: "amqp", method: "GET", url: "amqp://{{host}}", headers: [hdr("x-tok", "{{tok}}")], body: "{\"t\":\"{{tok}}\"}", insecure: false, mq: { target: "ex", key: "k.{{tok}}" } } },
      ],
    },
    { kind: "folder", id: "fp", name: "Prod", open: true, env: "prod", children: [
      { kind: "req", id: "p1", name: "Del", req: { method: "DELETE", url: "https://p.test/x", headers: [], body: "", insecure: false } },
      { kind: "req", id: "p2", name: "Pq", req: { kind: "kafka", method: "GET", url: "k:9092", headers: [], body: "x", insecure: false, mq: { target: "orders" } } },
    ] },
  ]));
}
const sent = () => calls.find((c) => c.cmd === "http_send")!.args.req as { method: string; url: string; headers: { name: string; value: string }[]; body: string | null };
const header = (name: string) => sent().headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value;

beforeEach(() => {
  calls.length = 0;
  seed();
});

describe("MCP http_request", () => {
  it("biến: thư mục › environment đang chọn › biến chung", async () => {
    const r = await callTool("http_request", { saved: "Api / Get" });
    expect(r.isError).toBeUndefined();
    expect(sent().url).toBe("https://env.test/x");
    expect(header("X-Tok")).toBe("folder");
    expect(header("X-Only")).toBe("global");
  });
  it("chọn environment theo tên, 'none' = bỏ", async () => {
    await callTool("http_request", { saved: "r1", environment: "none" });
    expect(sent().url).toBe("https://global.test/x");
  });
  it("environment PROD chặn method ghi, cho GET", async () => {
    const bad = await callTool("http_request", { url: "https://{{host}}/x", method: "POST", environment: "Live" });
    expect(bad.isError).toBe(true);
    expect(calls.some((c) => c.cmd === "http_send")).toBe(false);
    const ok = await callTool("http_request", { url: "https://{{host}}/x", environment: "Live" });
    expect(ok.isError).toBeUndefined();
    expect(sent().url).toBe("https://live.test/x");
  });
  it("thư mục PROD chặn DELETE trừ khi allowProdWrite", async () => {
    expect((await callTool("http_request", { saved: "p1" })).isError).toBe(true);
    expect((await callTool("http_request", { saved: "p1", allowProdWrite: true })).isError).toBeUndefined();
  });
  it("GraphQL đã lưu → POST JSON {query, variables}", async () => {
    await callTool("http_request", { saved: "Gql" });
    expect(sent().method).toBe("POST");
    expect(JSON.parse(sent().body!)).toEqual({ query: "query { me { id } }", variables: { a: 1 } });
    expect(header("Content-Type")).toBe("application/json");
  });
  it("GraphQL ad-hoc với variables là object", async () => {
    await callTool("http_request", { url: "https://x.test/gql", graphql: { query: "{ a }", variables: { n: 2 } } });
    expect(JSON.parse(sent().body!)).toEqual({ query: "{ a }", variables: { n: 2 } });
  });
  it("SOAP đã lưu → header 1.1", async () => {
    await callTool("http_request", { saved: "Soap" });
    expect(header("Content-Type")).toContain("text/xml");
    expect(header("SOAPAction")).toBe('"urn:Add"');
    expect(sent().body).toBe("<x/>");
  });
  it("request WebSocket → báo dùng công cụ websocket", async () => {
    const r = await callTool("http_request", { saved: "Sock" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("websocket");
  });
  it("báo biến chưa khai báo", async () => {
    const r = await callTool("http_request", { url: "https://x.test/{{nope}}" });
    expect(r.content[0].text).toContain("{{nope}}");
  });
});

describe("MCP websocket", () => {
  it("từ chối URL không phải ws://", async () => {
    const r = await callTool("websocket", { url: "https://x.test" });
    expect(r.isError).toBe(true);
  });
  it("request đã lưu không phải WebSocket → lỗi", async () => {
    expect((await callTool("websocket", { saved: "Get" })).isError).toBe(true);
  });
  it("environment PROD: gửi tin cần allowProdWrite", async () => {
    const r = await callTool("websocket", { url: "wss://{{host}}/ws", environment: "Live", messages: ["x"] });
    expect(r.isError).toBe(true);
    expect(calls.some((c) => c.cmd === "ws_connect")).toBe(false);
  });
  it("kết nối, gửi tin đã thay biến, rồi đóng", async () => {
    const r = await callTool("websocket", { saved: "Sock", messages: ["tok={{tok}}"], waitMs: 0 });
    expect(r.isError).toBeUndefined();
    const conn = calls.find((c) => c.cmd === "ws_connect")!.args;
    expect(conn.url).toBe("wss://env.test/ws");
    expect(calls.find((c) => c.cmd === "ws_send")!.args.text).toBe("tok=folder");
    expect(calls.some((c) => c.cmd === "ws_close")).toBe(true);
  });
});

describe("MCP mock", () => {
  it("start dựng route từ thư mục, bỏ WebSocket", async () => {
    const r = await callTool("mock", { action: "start", folder: "Api", port: 0 });
    expect(r.isError).toBeUndefined();
    const a = calls.find((c) => c.cmd === "mock_start")!.args as { id: string; port: number; cfg: { routes: { method: string; path: string }[]; cors: boolean } };
    expect(a.id).toBe("f1");
    expect(a.port).toBe(0);
    expect(a.cfg.cors).toBe(true);
    expect(a.cfg.routes.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /x", "POST /graphql", "POST /svc"]);
  });
  it("thư mục không có → lỗi kèm danh sách", async () => {
    const r = await callTool("mock", { action: "stop", folder: "Nope" });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain("Api");
  });
});

describe("MCP run_folder", () => {
  it("chạy mọi request của thư mục theo thứ tự, bỏ qua WebSocket, biến như app", async () => {
    const r = await callTool("run_folder", { folder: "Api" });
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(r.content[0].text);
    expect(out.summary).toMatchObject({ requests: 3, skipped: 3, failedRequests: 0 });
    const urls = calls.filter((c) => c.cmd === "http_send").map((c) => (c.args.req as { url: string }).url);
    expect(urls).toEqual(["https://env.test/x", "https://env.test/graphql", "https://env.test/svc"]);
    expect(out.results.map((x: { method: string }) => x.method)).toEqual(["GET", "GQL", "SOAP", "WS", "GRPC", "AMQP"]);
  });
  it("PROD có lệnh ghi → cần allowProdWrite", async () => {
    const bad = await callTool("run_folder", { folder: "Prod" });
    expect(bad.isError).toBe(true);
    expect(calls.some((c) => c.cmd === "http_send")).toBe(false);
    const ok = await callTool("run_folder", { folder: "Prod", allowProdWrite: true });
    expect(ok.isError).toBeUndefined();
  });
});

describe("MCP load_test", () => {
  it("chạy theo thời gian, trả tổng + theo request; PROD cần allowProdWrite kể cả GET", async () => {
    const r = await callTool("load_test", { folder: "Api", requests: ["Get"], vus: 2, durationSec: 1 });
    expect(r.isError).toBeUndefined();
    const out = JSON.parse(r.content[0].text);
    expect(out.total.requests).toBeGreaterThan(0);
    expect(out.total.errors).toBe(0);
    expect(out.perRequest[0]).toMatchObject({ name: "Get", badge: "GET" });
    const bad = await callTool("load_test", { folder: "Prod", durationSec: 1 });
    expect(bad.isError).toBe(true);
  }, 10000);
});

describe("MCP mq", () => {
  const pub = () => calls.find((c) => c.cmd === "mq_publish")!.args.args as Record<string, unknown>;
  it("publish request đã lưu: biến thư mục › env được thay ở URL, key, header, thân", async () => {
    const r = await callTool("mq", { action: "publish", saved: "Api / Queue" });
    expect(r.isError).toBeUndefined();
    expect(pub()).toMatchObject({ kind: "amqp", url: "amqp://env.test", target: "ex", key: "k.folder", payload: '{"t":"folder"}', headers: [["x-tok", "folder"]] });
  });
  it("tham số truyền vào đè lên request đã lưu", async () => {
    await callTool("mq", { action: "publish", saved: "q1", key: "other", payload: "p" });
    expect(pub()).toMatchObject({ key: "other", payload: "p" });
  });
  it("PROD: publish bị chặn, consume (chỉ nghe) được", async () => {
    const bad = await callTool("mq", { action: "publish", saved: "Prod / Pq" });
    expect(bad.isError).toBe(true);
    expect(calls.some((c) => c.cmd === "mq_publish")).toBe(false);
    const ok = await callTool("mq", { action: "consume", saved: "Pq", waitMs: 0 });
    expect(ok.isError).toBeUndefined();
    expect(calls.find((c) => c.cmd === "mq_subscribe")!.args.args).toMatchObject({ kind: "kafka", target: "orders", from: "latest" });
    expect(calls.some((c) => c.cmd === "mq_unsubscribe")).toBe(true);
  });
  it("request HTTP thường → lỗi; http_request với request MQ → báo dùng mq", async () => {
    expect((await callTool("mq", { action: "publish", saved: "Get" })).isError).toBe(true);
    const r = await callTool("http_request", { saved: "Queue" });
    expect(r.isError).toBe(true);
  });
});

describe("MCP grpc", () => {
  const call = () => calls.find((c) => c.cmd === "grpc_call")!.args as { target: Record<string, unknown>; method: string; body: string };
  it("call request đã lưu: biến được thay ở URL, metadata, tin; nguồn .proto + phương thức lấy từ request", async () => {
    const r = await callTool("grpc", { action: "call", saved: "Api / Rpc" });
    expect(r.isError).toBeUndefined();
    expect(call().method).toBe("demo.Greeter/Hello");
    expect(call().body).toBe('{"name":"folder"}');
    expect(call().target).toMatchObject({ url: "env.test:50051", headers: [["x-tok", "folder"]], protoFiles: ["C:/p/demo.proto"] });
  });
  it("body object + method truyền vào đè lên; describe không cần method", async () => {
    await callTool("grpc", { action: "call", saved: "Rpc", method: "demo.Greeter/Other", body: { name: "x" } });
    expect(call()).toMatchObject({ method: "demo.Greeter/Other", body: '{"name":"x"}' });
    const d = await callTool("grpc", { action: "describe", url: "localhost:1", protoFiles: [] });
    expect(d.isError).toBeUndefined();
    expect(calls.find((c) => c.cmd === "grpc_describe")!.args.target).toMatchObject({ url: "localhost:1", protoFiles: [] });
  });
  it("PROD: call bị chặn khi chưa allowProdWrite; request không phải gRPC → lỗi", async () => {
    const bad = await callTool("grpc", { action: "call", url: "h:1", method: "a.B/C", environment: "Live" });
    expect(bad.isError).toBe(true);
    expect(calls.some((c) => c.cmd === "grpc_call")).toBe(false);
    expect((await callTool("grpc", { action: "call", saved: "Get", method: "a.B/C" })).isError).toBe(true);
    expect((await callTool("http_request", { saved: "Rpc" })).isError).toBe(true);
  });
});
