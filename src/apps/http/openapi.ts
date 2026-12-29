/*
 * Import OpenAPI 3.x / Swagger 2.0 (JSON hoặc YAML) → cây thư mục + request + ví dụ Mock (response mẫu).
 * Trả cùng kiểu PmImport như import Postman → dùng chung đoạn dựng cây trong index.tsx. Thuần, có test.
 */
import { parse as parseYaml } from "yaml";
import type { Auth, Header } from "./api";
import type { MockExample } from "./mock";
import type { PmImport, PmNode } from "./postman";
import type { SavedReq } from "./collections";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const METHODS = ["get", "post", "put", "patch", "delete", "head", "options"];

function load(text: string): Any {
  const t = text.trim();
  if (t.startsWith("{")) return JSON.parse(t);
  return parseYaml(t);
}

/** File có phải đặc tả OpenAPI / Swagger không (đọc được + có trường openapi/swagger + paths). */
export function looksLikeOpenApi(text: string): boolean {
  const t = text.trimStart();
  if (!/^\{|^(openapi|swagger)\s*:|^#|^---/m.test(t.slice(0, 400)) && !/"(openapi|swagger)"\s*:/.test(t.slice(0, 2000))) return false;
  try {
    const j = load(text);
    return !!j && typeof j === "object" && (typeof j.openapi === "string" || String(j.swagger) === "2.0") && typeof j.paths === "object";
  } catch {
    return false;
  }
}

/** Giải `$ref` nội bộ (`#/components/schemas/X`, `#/definitions/X`…). Ref ngoài file → null. */
function makeResolver(root: Any) {
  return (node: Any, seen: Set<string> = new Set()): Any => {
    let n = node;
    let guard = 0;
    while (n && typeof n === "object" && typeof n.$ref === "string" && guard++ < 20) {
      const ref: string = n.$ref;
      if (!ref.startsWith("#/") || seen.has(ref)) return null;
      seen.add(ref);
      n = ref.slice(2).split("/").map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~")).reduce((o: Any, k) => (o == null ? o : o[k]), root);
    }
    return n ?? null;
  };
}

/** Dữ liệu mẫu từ schema: example › default › enum[0] › theo kiểu (đệ quy, chặn vòng lặp ref + độ sâu 6). */
export function sampleOf(schema: Any, resolve: (n: Any, s?: Set<string>) => Any, depth = 0, seen: Set<string> = new Set()): Any {
  const refKey = schema && typeof schema.$ref === "string" ? schema.$ref : null;
  if (refKey && seen.has(refKey)) return null;
  const s = resolve(schema, new Set());
  if (!s || typeof s !== "object" || depth > 6) return null;
  const nextSeen = refKey ? new Set([...seen, refKey]) : seen;
  if (s.example !== undefined) return s.example;
  if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
  if (s.default !== undefined) return s.default;
  if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
  if (s.const !== undefined) return s.const;
  if (Array.isArray(s.allOf)) {
    const parts = s.allOf.map((x: Any) => sampleOf(x, resolve, depth + 1, nextSeen));
    return parts.every((p: Any) => p && typeof p === "object" && !Array.isArray(p)) ? Object.assign({}, ...parts) : parts.find((p: Any) => p != null) ?? null;
  }
  const alt = s.oneOf ?? s.anyOf;
  if (Array.isArray(alt) && alt.length) return sampleOf(alt[0], resolve, depth + 1, nextSeen);
  const type = Array.isArray(s.type) ? s.type.find((x: string) => x !== "null") : s.type ?? (s.properties ? "object" : s.items ? "array" : undefined);
  switch (type) {
    case "object": {
      const out: Record<string, Any> = {};
      for (const [k, v] of Object.entries(s.properties ?? {})) out[k] = sampleOf(v, resolve, depth + 1, nextSeen);
      if (!s.properties && s.additionalProperties && typeof s.additionalProperties === "object") out.key = sampleOf(s.additionalProperties, resolve, depth + 1, nextSeen);
      return out;
    }
    case "array": {
      const it = sampleOf(s.items, resolve, depth + 1, nextSeen);
      return it == null ? [] : [it];
    }
    case "integer": return s.minimum ?? 0;
    case "number": return s.minimum ?? 0;
    case "boolean": return true;
    case "string":
      switch (s.format) {
        case "date-time": return "2026-01-01T00:00:00Z";
        case "date": return "2026-01-01";
        case "uuid": return "3fa85f64-5717-4562-b3fc-2c963f66afa6";
        case "email": return "user@example.com";
        case "uri": case "url": return "https://example.com";
        case "byte": return "ZXhhbXBsZQ==";
        default: return "string";
      }
    default: return null;
  }
}

const pretty = (v: Any) => (typeof v === "string" ? v : JSON.stringify(v, null, 2));

/** Base URL: servers[0] (thay biến server bằng giá trị mặc định) hoặc Swagger 2 scheme://host/basePath. */
function baseUrlOf(j: Any): string {
  if (Array.isArray(j.servers) && j.servers[0]?.url) {
    const sv = j.servers[0];
    return String(sv.url).replace(/\{(\w+)\}/g, (_: string, k: string) => String(sv.variables?.[k]?.default ?? k)).replace(/\/$/, "");
  }
  if (j.host) return `${(j.schemes?.[0] ?? "https")}://${j.host}${(j.basePath ?? "").replace(/\/$/, "")}`;
  return "http://localhost";
}

/** Auth của operation (security riêng › security chung) → cấu hình Auth của app với biến {{token}} / {{apiKey}} / {{username}}. */
function authOf(j: Any, op: Any, vars: Record<string, string>, resolve: (n: Any) => Any): { auth?: Auth; query?: [string, string] } {
  const sec = op.security ?? j.security;
  if (!Array.isArray(sec) || !sec.length) return {};
  const schemes = j.components?.securitySchemes ?? j.securityDefinitions ?? {};
  for (const req of sec) {
    for (const name of Object.keys(req ?? {})) {
      const s = resolve(schemes[name]);
      if (!s) continue;
      const base: Auth = { type: "none", token: "", username: "", password: "", key: "", value: "" };
      if ((s.type === "http" && s.scheme?.toLowerCase() === "bearer") || s.type === "oauth2" || s.type === "openIdConnect") {
        vars.token ??= "";
        return { auth: { ...base, type: "bearer", token: "{{token}}" } };
      }
      if ((s.type === "http" && s.scheme?.toLowerCase() === "basic") || s.type === "basic") {
        vars.username ??= ""; vars.password ??= "";
        return { auth: { ...base, type: "basic", username: "{{username}}", password: "{{password}}" } };
      }
      if (s.type === "apiKey") {
        vars.apiKey ??= "";
        if (s.in === "query") return { query: [s.name, "{{apiKey}}"] };
        if (s.in === "header") return { auth: { ...base, type: "apikey", key: s.name, value: "{{apiKey}}" } };
      }
    }
  }
  return {};
}

let exSeq = 0;
const exId = () => `oa${Date.now().toString(36)}${(++exSeq).toString(36)}`;

/** Ví dụ Mock từ phần responses: mỗi mã trạng thái (+ mỗi example có tên) một ví dụ; 2xx trước. */
function examplesOf(op: Any, swagger2: boolean, resolve: (n: Any) => Any): MockExample[] {
  const out: MockExample[] = [];
  const codes = Object.keys(op.responses ?? {}).sort((a, b) => (a.startsWith("2") ? 0 : 1) - (b.startsWith("2") ? 0 : 1) || a.localeCompare(b));
  for (const code of codes) {
    const r = resolve(op.responses[code]);
    if (!r) continue;
    const status = code === "default" ? 500 : Number(code.replace(/X/gi, "0")) || 200;
    const push = (ct: string | null, body: string, name: string) =>
      out.push({ id: exId(), name, status, headers: ct ? [{ name: "Content-Type", value: ct, on: true }] : [], body, delayMs: 0, conds: [] });
    if (swagger2) {
      const ex = r.examples && typeof r.examples === "object" ? Object.entries(r.examples)[0] : null;
      const body = ex ? pretty(ex[1]) : r.schema ? pretty(sampleOf(r.schema, resolve)) : "";
      push(ex ? ex[0] : r.schema ? "application/json" : null, body, r.description ? `${code} ${r.description}`.slice(0, 80) : code);
      continue;
    }
    const content = r.content ?? {};
    const ct = Object.keys(content).find((c) => /json/i.test(c)) ?? Object.keys(content)[0];
    if (!ct) { push(null, "", r.description ? `${code} ${r.description}`.slice(0, 80) : code); continue; }
    const media = content[ct] ?? {};
    const named = media.examples && typeof media.examples === "object" ? Object.entries(media.examples) : [];
    if (named.length) {
      for (const [n, e] of named) {
        const ev = resolve(e);
        push(ct, pretty(ev?.value ?? ev ?? ""), `${code} ${(ev?.summary as string) ?? n}`.slice(0, 80));
      }
    } else {
      const v = media.example !== undefined ? media.example : media.schema ? sampleOf(media.schema, resolve) : "";
      push(ct, v == null ? "" : pretty(v), r.description ? `${code} ${r.description}`.slice(0, 80) : code);
    }
  }
  return out;
}

/** Phân tích đặc tả. Ném lỗi nếu không đọc được / không phải OpenAPI. */
export function parseOpenApi(text: string): PmImport & { examples: number } {
  let j: Any;
  try { j = load(text); } catch (e) { throw new Error(`not JSON/YAML: ${e instanceof Error ? e.message : e}`); }
  if (!j || typeof j !== "object" || typeof j.paths !== "object" || !(typeof j.openapi === "string" || String(j.swagger) === "2.0")) throw new Error("not an OpenAPI / Swagger document");
  const swagger2 = String(j.swagger) === "2.0";
  const resolve = makeResolver(j);
  const vars: Record<string, string> = { baseUrl: baseUrlOf(j) };
  const folders = new Map<string, PmNode[]>();
  const loose: PmNode[] = [];
  let total = 0;
  let examples = 0;
  for (const [path, item0] of Object.entries(j.paths ?? {})) {
    const item = resolve(item0) ?? {};
    for (const m of METHODS) {
      const op = item[m];
      if (!op || typeof op !== "object") continue;
      const params: Any[] = [...(item.parameters ?? []), ...(op.parameters ?? [])].map((p) => resolve(p)).filter(Boolean);
      const headers: Header[] = [];
      const query: string[] = [];
      let body = "";
      for (const p of params) {
        if (p.in === "query" && (p.required || p.example !== undefined || p.schema?.example !== undefined)) {
          const v = p.example ?? p.schema?.example ?? p.default ?? p.schema?.default;
          query.push(`${encodeURIComponent(p.name)}=${v !== undefined ? encodeURIComponent(String(v)) : `{{${p.name}}}`}`);
        } else if (p.in === "header" && !/^(accept|content-type|authorization)$/i.test(p.name)) {
          headers.push({ name: p.name, value: String(p.example ?? p.schema?.example ?? `{{${p.name}}}`), on: !!p.required });
        } else if (p.in === "body" && swagger2) {
          body = pretty(sampleOf(p.schema, resolve));
          headers.push({ name: "Content-Type", value: (op.consumes ?? j.consumes ?? ["application/json"])[0], on: true });
        }
      }
      if (!swagger2 && op.requestBody) {
        const rb = resolve(op.requestBody) ?? {};
        const ct = Object.keys(rb.content ?? {}).find((c) => /json/i.test(c)) ?? Object.keys(rb.content ?? {})[0];
        if (ct) {
          const media = rb.content[ct] ?? {};
          const ex = media.example !== undefined ? media.example
            : media.examples && typeof media.examples === "object" ? resolve(Object.values(media.examples)[0])?.value
            : sampleOf(media.schema, resolve);
          if (/json/i.test(ct)) body = ex == null ? "" : pretty(ex);
          else if (/x-www-form-urlencoded/i.test(ct) && ex && typeof ex === "object") body = Object.entries(ex).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
          else body = ex == null ? "" : String(typeof ex === "object" ? JSON.stringify(ex) : ex);
          headers.unshift({ name: "Content-Type", value: ct, on: true });
        }
      }
      const a = authOf(j, op, vars, resolve);
      if (a.query) query.push(`${encodeURIComponent(a.query[0])}=${a.query[1]}`);
      const url = `{{baseUrl}}${path.replace(/\{([^}]+)\}/g, "{{$1}}")}${query.length ? `?${query.join("&")}` : ""}`;
      const exs = examplesOf(op, swagger2, resolve);
      examples += exs.length;
      const req: SavedReq = { method: m.toUpperCase(), url, headers, body, insecure: false, ...(a.auth ? { auth: a.auth } : {}), ...(exs.length ? { examples: exs } : {}) };
      const name = String(op.summary || op.operationId || `${m.toUpperCase()} ${path}`).slice(0, 120);
      const node: PmNode = { kind: "req", name, req };
      total++;
      const tag = Array.isArray(op.tags) && op.tags[0] ? String(op.tags[0]) : "";
      if (tag) { if (!folders.has(tag)) folders.set(tag, []); folders.get(tag)!.push(node); }
      else loose.push(node);
    }
  }
  const nodes: PmNode[] = [...[...folders.entries()].map(([name, children]): PmNode => ({ kind: "folder", name, children })), ...loose];
  return { name: String(j.info?.title ?? "OpenAPI"), nodes, vars, unsupportedBodies: 0, total, examples };
}
