import { describe, expect, it } from "vitest";
import { asExamples, buildMockRoutes, exampleFromResponse, mockPath, substKnown } from "./mock";

describe("mockPath", () => {
  it("bỏ base URL, host, query", () => {
    expect(mockPath("{{base}}/users/1?x=2")).toBe("/users/1");
    expect(mockPath("https://api.test:8080/v1/items/#a")).toBe("/v1/items");
    expect(mockPath("api.test/users")).toBe("/users");
    expect(mockPath("/a//b/")).toBe("/a/b");
    expect(mockPath("https://api.test")).toBe("/");
    expect(mockPath("")).toBe("");
  });
  it("đoạn {{id}} thành :id", () => {
    expect(mockPath("{{host}}/users/{{userId}}/orders")).toBe("/users/:userId/orders");
  });
});

describe("substKnown", () => {
  it("chỉ thay biến đã khai báo", () => {
    expect(substKnown("{{a}}-{{params.id}}-{{$guid}}", { a: "1" })).toBe("1-{{params.id}}-{{$guid}}");
  });
});

const tree = {
  kind: "folder" as const, id: "f", name: "Api", vars: { base: "https://x.test/api/v1", tok: "T" },
  children: [
    { kind: "req" as const, id: "r1", name: "Get user", req: { method: "get", url: "{{base}}/users/{{id}}", examples: [
      { id: "e1", name: "ok", status: 200, headers: [{ name: "X-Tok", value: "{{tok}}", on: true }, { name: "Off", value: "1", on: false }], body: "{\"id\":\"{{params.id}}\",\"t\":\"{{tok}}\"}", conds: [{ in: "query" as const, key: "", value: "" }] },
    ] } },
    { kind: "folder" as const, id: "f2", name: "Sub", vars: { tok: "S" }, children: [
      { kind: "req" as const, id: "r2", name: "Gql", req: { method: "GET", url: "https://x.test/graphql", kind: "graphql", examples: [{ id: "e", name: "", status: 9999, headers: [], body: "{{tok}}", delayMs: 99999 }] } },
      { kind: "req" as const, id: "r3", name: "Sock", req: { method: "GET", url: "wss://x/ws", kind: "ws" } },
    ] },
  ],
};

describe("buildMockRoutes", () => {
  const b = buildMockRoutes(tree, { tok: "global" });
  it("dựng route + thay biến đã biết, giữ biến của server", () => {
    expect(b.routes[0]).toMatchObject({ name: "Get user", method: "GET", path: "/api/v1/users/:id", reqId: "r1" });
    expect(b.routes[0].examples[0].headers).toEqual([{ name: "X-Tok", value: "T" }]);
    expect(b.routes[0].examples[0].body).toBe("{\"id\":\"{{params.id}}\",\"t\":\"T\"}");
    expect(b.routes[0].examples[0].conds).toEqual([]);
  });
  it("thư mục con đè biến; GraphQL = POST; kẹp status/delay", () => {
    expect(b.routes[1]).toMatchObject({ name: "Sub / Gql", method: "POST", path: "/graphql" });
    expect(b.routes[1].examples[0]).toMatchObject({ body: "S", status: 200, delayMs: 60000 });
  });
  it("bỏ WebSocket", () => {
    expect(b.skipped).toEqual([{ reqId: "r3", name: "Sub / Sock", reason: "ws" }]);
  });
});

describe("ví dụ", () => {
  it("từ response giữ Content-Type", () => {
    const e = exampleFromResponse({ status: 201, statusText: "Created", headers: [["content-type", "application/json"], ["date", "x"]], body: "{}" }, "id1");
    expect(e).toEqual({ id: "id1", name: "201 Created", status: 201, headers: [{ name: "Content-Type", value: "application/json", on: true }], body: "{}" });
  });
  it("chuẩn hoá dữ liệu hỏng", () => {
    expect(asExamples(null)).toEqual([]);
    expect(asExamples([{ status: "404", conds: [{ in: "x" }, { in: "query", key: "a" }] }, 3])).toEqual([
      { id: "ex0", name: "", status: 404, headers: [], body: "", conds: [{ in: "query", key: "a", value: "" }] },
    ]);
  });
});

describe("import Postman giữ response mẫu", async () => {
  const { parsePostman } = await import("./postman");
  it("item.response → examples", () => {
    const pm = parsePostman(JSON.stringify({
      info: { name: "C" },
      item: [{ name: "Get", request: { method: "GET", url: "{{base}}/a/:id" }, response: [
        { name: "OK", code: 200, header: [{ key: "Content-Type", value: "application/json" }, { key: "X", value: "1", disabled: true }], body: "{\"a\":1}" },
      ] }],
    }));
    const n = pm.nodes[0];
    expect(n.kind === "req" && n.req.examples?.map(({ id: _id, ...e }) => e)).toEqual([
      { name: "OK", status: 200, headers: [{ name: "Content-Type", value: "application/json", on: true }], body: "{\"a\":1}" },
    ]);
  });
});
