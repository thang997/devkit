/**
 * Mock server — phần thuần (không React, không Tauri): kiểu dữ liệu ví dụ + dựng route từ một thư mục collection.
 * Dùng chung cho app HTTP (MockView.tsx) và công cụ MCP `mock` (src/mcp/tools.ts). Server chạy ở Rust (`src-tauri/src/mock.rs`).
 */
import { asKind, isStreamKind } from "./protocols";

/** Điều kiện chọn ví dụ: rỗng `value` = chỉ cần có. `body` + key rỗng = thân chứa `value`. */
export interface MockCond {
  in: "query" | "header" | "body";
  key: string;
  value: string;
}

/** Một response mẫu của request (lưu trong `SavedReq.examples`). */
export interface MockExample {
  id: string;
  name: string;
  status: number;
  headers: { name: string; value: string; on: boolean }[];
  body: string;
  delayMs?: number;
  conds?: MockCond[];
}

/** Cấu hình mock của một thư mục (`FolderNode.mock`). */
export interface MockCfg {
  port: number;
  /** Nghe mọi địa chỉ (máy khác trong LAN gọi được) thay vì chỉ 127.0.0.1. */
  lan?: boolean;
  /** Thêm header CORS + tự trả preflight OPTIONS (mặc định bật). */
  cors?: boolean;
}

export const DEFAULT_MOCK_PORT = 3000;

/** Kiểu tối thiểu của cây collection mà phần dựng route cần (tương thích collections.ts và dữ liệu đọc thẳng localStorage). */
interface Req {
  method: string;
  url: string;
  kind?: string;
  examples?: MockExample[];
}
interface Node {
  kind: "req" | "folder";
  id: string;
  name: string;
  req?: Req;
  children?: Node[];
  vars?: Record<string, string>;
}

/** Route gửi xuống Rust (khớp kiểu `mock::Route`). */
export interface WireRoute {
  name: string;
  method: string;
  path: string;
  /** id request trong collection — để UI mở lại request; Rust bỏ qua. */
  reqId: string;
  examples: { name: string; status: number; headers: { name: string; value: string }[]; body: string; delayMs: number; conds: MockCond[] }[];
}

export interface MockBuild {
  routes: WireRoute[];
  /** Request không thành route được (WebSocket, URL không có đường dẫn…). */
  skipped: { reqId: string; name: string; reason: "ws" | "noPath" }[];
}

/**
 * Đường dẫn route lấy từ URL của request: bỏ `{{biến}}` đứng đầu (base URL) và scheme://host, bỏ query/fragment;
 * đoạn `{{id}}` thành tham số `:id`. Trả "" nếu không xác định được.
 */
export function mockPath(url: string): string {
  let u = url.trim();
  if (!u) return "";
  u = u.replace(/^(\{\{[^}]+\}\})+/, "");
  u = u.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, "");
  // Không scheme nhưng có host (vd. `api.test/users`) → bỏ phần host.
  if (!u.startsWith("/") && /^[^/?#{}\s]+\.[^/?#{}\s]+(?=[/?#]|$)/.test(u)) u = u.replace(/^[^/?#]+/, "");
  u = u.split(/[?#]/)[0];
  if (!u.startsWith("/")) u = `/${u}`;
  const segs = u.split("/").map((s) => {
    const m = s.match(/^\{\{\s*([\w.$-]+)\s*\}\}$/);
    return m ? `:${m[1]}` : s;
  });
  const p = segs.join("/").replace(/\/{2,}/g, "/");
  return p.length > 1 ? p.replace(/\/$/, "") : p;
}

/** Thay `{{biến}}` ĐÃ khai báo; biến không biết (params.x, query.x, $guid…) để nguyên cho server điền lúc trả. */
export function substKnown(s: string, vars: Record<string, string>): string {
  return s.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (m, k: string) => (Object.prototype.hasOwnProperty.call(vars, k) ? vars[k] : m));
}

/**
 * Dựng danh sách route từ thư mục mock (gồm mọi thư mục con). `baseVars` = biến chung › environment › biến các thư mục
 * cha của thư mục mock; biến của thư mục mock và thư mục con được cộng dần khi đi xuống. Request GraphQL / SOAP = POST.
 */
export function buildMockRoutes(folder: Node, baseVars: Record<string, string> = {}): MockBuild {
  const out: MockBuild = { routes: [], skipped: [] };
  const walk = (n: Node, path: string[], vars: Record<string, string>) => {
    for (const c of n.children ?? []) {
      if (c.kind === "folder") {
        walk(c, [...path, c.name], { ...vars, ...(c.vars ?? {}) });
        continue;
      }
      const r = c.req;
      if (!r) continue;
      const name = [...path, c.name].join(" / ");
      if (isStreamKind(asKind(r.kind))) { out.skipped.push({ reqId: c.id, name, reason: "ws" }); continue; }
      const p = mockPath(substKnownPathOnly(r.url, vars));
      if (!p) { out.skipped.push({ reqId: c.id, name, reason: "noPath" }); continue; }
      const method = r.kind === "graphql" || r.kind === "soap" ? "POST" : (r.method || "GET").toUpperCase();
      out.routes.push({
        name, method, path: p, reqId: c.id,
        examples: (r.examples ?? []).map((e) => ({
          name: e.name,
          status: Number.isFinite(e.status) && e.status >= 100 && e.status <= 999 ? Math.trunc(e.status) : 200,
          headers: (e.headers ?? []).filter((h) => h.on !== false && h.name.trim()).map((h) => ({ name: substKnown(h.name, vars), value: substKnown(h.value, vars) })),
          body: substKnown(e.body ?? "", vars),
          delayMs: Math.max(0, Math.min(60_000, Math.trunc(Number(e.delayMs) || 0))),
          conds: (e.conds ?? []).filter((x) => x.key.trim() || (x.in === "body" && x.value)),
        })),
      });
    }
  };
  walk(folder, [], { ...baseVars, ...(folder.vars ?? {}) });
  return out;
}

/**
 * Chỉ thay biến nằm SAU phần đầu URL: `{{base}}/users/{{id}}` — `{{base}}` bị bỏ khi lấy đường dẫn, còn `{{id}}` nếu đã khai báo
 * (vd. id=5) thì thành `/users/5`; chưa khai báo thì giữ để thành tham số `:id`.
 */
function substKnownPathOnly(url: string, vars: Record<string, string>): string {
  const lead = url.trim().match(/^(\{\{[^}]+\}\})+/)?.[0] ?? "";
  const rest = url.trim().slice(lead.length);
  // Biến đầu URL chứa đường dẫn (vd. base = https://x/api/v1) → giữ phần đường dẫn của nó.
  const leadPath = lead ? mockPath(substKnown(lead, vars)).replace(/^\/$/, "") : "";
  return leadPath + substKnown(rest, vars);
}

/** Ví dụ mới từ một response thật: giữ Content-Type, thân (cắt 2MB). */
export function exampleFromResponse(resp: { status: number; statusText?: string; headers: [string, string][] | { name: string; value: string }[]; body: string }, id: string): MockExample {
  const list = (resp.headers as unknown[]).map((h) => (Array.isArray(h) ? { name: String(h[0]), value: String(h[1]) } : (h as { name: string; value: string })));
  const ct = list.find((h) => h.name.toLowerCase() === "content-type");
  return {
    id,
    name: `${resp.status}${resp.statusText ? ` ${resp.statusText}` : ""}`,
    status: resp.status,
    headers: ct ? [{ name: "Content-Type", value: ct.value, on: true }] : [],
    body: resp.body.length > 2 * 1024 * 1024 ? resp.body.slice(0, 2 * 1024 * 1024) : resp.body,
  };
}

/** Chuẩn hoá danh sách ví dụ đọc từ dữ liệu lưu (cũ / hỏng). */
export function asExamples(v: unknown): MockExample[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((e): e is Record<string, unknown> => !!e && typeof e === "object")
    .map((e, i) => ({
      id: typeof e.id === "string" ? e.id : `ex${i}`,
      name: typeof e.name === "string" ? e.name : "",
      status: Number(e.status) || 200,
      headers: Array.isArray(e.headers) ? (e.headers as MockExample["headers"]).filter((h) => h && typeof h.name === "string").map((h) => ({ name: h.name, value: String(h.value ?? ""), on: h.on !== false })) : [],
      body: typeof e.body === "string" ? e.body : "",
      ...(Number(e.delayMs) > 0 ? { delayMs: Number(e.delayMs) } : {}),
      ...(Array.isArray(e.conds) ? { conds: (e.conds as MockCond[]).filter((c) => c && (c.in === "query" || c.in === "header" || c.in === "body")).map((c) => ({ in: c.in, key: String(c.key ?? ""), value: String(c.value ?? "") })) } : {}),
    }));
}
