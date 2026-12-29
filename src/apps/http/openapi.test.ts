import { describe, expect, it } from "vitest";
import { looksLikeOpenApi, parseOpenApi } from "./openapi";

const oa3 = `
openapi: 3.0.3
info: { title: Pet Store }
servers:
  - url: https://{env}.pets.test/v1
    variables: { env: { default: api } }
security: [ { bearer: [] } ]
components:
  securitySchemes:
    bearer: { type: http, scheme: bearer }
    key: { type: apiKey, in: header, name: X-Key }
  schemas:
    Pet:
      type: object
      properties:
        id: { type: integer, example: 7 }
        name: { type: string }
        born: { type: string, format: date }
        tags: { type: array, items: { type: string } }
        parent: { $ref: '#/components/schemas/Pet' }
paths:
  /pets/{petId}:
    parameters:
      - { name: petId, in: path, required: true, schema: { type: integer } }
    get:
      tags: [pets]
      summary: Get a pet
      responses:
        '200':
          description: ok
          content: { application/json: { schema: { $ref: '#/components/schemas/Pet' } } }
        '404':
          description: not found
          content:
            application/json:
              examples:
                missing: { summary: Missing, value: { error: no pet } }
  /pets:
    post:
      tags: [pets]
      operationId: createPet
      security: [ { key: [] } ]
      parameters:
        - { name: dryRun, in: query, required: true, schema: { type: boolean } }
        - { name: X-Trace, in: header, schema: { type: string } }
      requestBody:
        content: { application/json: { example: { name: Rex } } }
      responses: { '201': { description: created } }
  /health:
    get: { responses: { '200': { description: ok } } }
`;

describe("OpenAPI 3 (YAML)", () => {
  it("nhận diện", () => {
    expect(looksLikeOpenApi(oa3)).toBe(true);
    expect(looksLikeOpenApi('{"info":{},"item":[]}')).toBe(false);
  });
  it("thư mục theo tag, URL có {{baseUrl}} + {{tham số path}}, query bắt buộc, header, body, auth", () => {
    const r = parseOpenApi(oa3);
    expect(r.name).toBe("Pet Store");
    expect(r.vars.baseUrl).toBe("https://api.pets.test/v1");
    expect(r.vars.token).toBe("");
    expect(r.vars.apiKey).toBe("");
    expect(r.total).toBe(3);
    const pets = r.nodes[0];
    expect(pets.kind === "folder" && pets.name).toBe("pets");
    const [get, post] = pets.kind === "folder" ? pets.children : [];
    if (get.kind !== "req" || post.kind !== "req") throw new Error("req");
    expect(get.name).toBe("Get a pet");
    expect(get.req.url).toBe("{{baseUrl}}/pets/{{petId}}");
    expect(get.req.auth?.type).toBe("bearer");
    expect(post.name).toBe("createPet");
    expect(post.req.url).toBe("{{baseUrl}}/pets?dryRun={{dryRun}}");
    expect(post.req.auth).toMatchObject({ type: "apikey", key: "X-Key", value: "{{apiKey}}" });
    expect(post.req.headers).toContainEqual({ name: "Content-Type", value: "application/json", on: true });
    expect(post.req.headers).toContainEqual({ name: "X-Trace", value: "{{X-Trace}}", on: false });
    expect(JSON.parse(post.req.body)).toEqual({ name: "Rex" });
    expect(r.nodes[1].kind === "req" && r.nodes[1].name).toBe("GET /health");
  });
  it("ví dụ Mock: schema → dữ liệu mẫu (ref vòng không treo), examples có tên", () => {
    const r = parseOpenApi(oa3);
    const get = r.nodes[0].kind === "folder" ? r.nodes[0].children[0] : null;
    if (!get || get.kind !== "req") throw new Error("req");
    const [ok, nf] = get.req.examples ?? [];
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ id: 7, name: "string", born: "2026-01-01", tags: ["string"], parent: null });
    expect(nf).toMatchObject({ status: 404, name: "404 Missing" });
    expect(JSON.parse(nf.body)).toEqual({ error: "no pet" });
    expect(r.examples).toBe(4);
  });
});

describe("Swagger 2 (JSON)", () => {
  it("host + basePath, body parameter, response schema", () => {
    const sw = JSON.stringify({
      swagger: "2.0", info: { title: "Old" }, host: "old.test", basePath: "/api/", schemes: ["http"],
      definitions: { U: { type: "object", properties: { id: { type: "string", format: "uuid" } } } },
      paths: { "/users": { post: { parameters: [{ in: "body", name: "b", schema: { $ref: "#/definitions/U" } }], responses: { 200: { description: "ok", schema: { $ref: "#/definitions/U" } } } } } },
    });
    expect(looksLikeOpenApi(sw)).toBe(true);
    const r = parseOpenApi(sw);
    expect(r.vars.baseUrl).toBe("http://old.test/api");
    const n = r.nodes[0];
    if (n.kind !== "req") throw new Error("req");
    expect(JSON.parse(n.req.body)).toEqual({ id: "3fa85f64-5717-4562-b3fc-2c963f66afa6" });
    expect(n.req.examples?.[0]).toMatchObject({ status: 200, headers: [{ name: "Content-Type", value: "application/json", on: true }] });
  });
  it("không phải OpenAPI → lỗi", () => {
    expect(() => parseOpenApi("hello: world")).toThrow();
  });
});
