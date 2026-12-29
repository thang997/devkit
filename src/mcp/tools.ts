/**
 * Công cụ MCP của DevStation (chạy trong cửa sổ ẨN `mcp`, xem src-tauri/src/mcp.rs).
 * Dùng kết nối ĐÃ LƯU của các app (đọc thẳng localStorage — cùng origin) + mật khẩu trong keyring, gọi lệnh Tauri
 * của từng app (cửa sổ `mcp` được cấp quyền db/redis/ssh/http — perms.rs).
 *
 * An toàn: kết nối / host / thư mục HTTP gắn PROD → lệnh GHI bị chặn trừ khi agent truyền `allowProdWrite: true`
 * (mô tả công cụ dặn chỉ làm khi người dùng yêu cầu rõ). Không bao giờ trả mật khẩu.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { cmdKind } from "../apps/ssh/cmdKind";
import { buildMockRoutes, DEFAULT_MOCK_PORT, type MockExample } from "../apps/http/mock";
import { asGrpcOpts, grpcBody, type GrpcCallResult, type GrpcOpts, type GrpcServiceInfo, KIND_BADGE, asKind, asMqOpts, graphqlBody, GRAPHQL_HEADERS, isMqKind, isStreamKind, mqArgs, soapHeaders, withDefaults, type MqKind, type MqOpts, type ReqKind, type SoapVersion } from "../apps/http/protocols";
import { sharedTunnelPort, type ForwardCfg } from "../shell/sharedTunnel";

type Json = Record<string, unknown>;
export interface ToolDef {
  name: string;
  description: string;
  inputSchema: Json;
  annotations?: Json;
  run: (args: Json) => Promise<unknown>;
}

/* ── đọc dữ liệu đã lưu ── */

const ls = <T,>(key: string, def: T): T => {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null");
    return v ?? def;
  } catch {
    return def;
  }
};

interface DbConn { id: string; name: string; driver: string; host: string; port?: number; user: string; database: string; file: string; env: string; ssh?: { enabled: boolean; host: string; port: number; user: string; keyPath: string }; savePw?: boolean }
interface RedisConn { id: string; name: string; host: string; port: number; db: number; tls: boolean; env: string; ssh?: { enabled: boolean; host: string; port: number; user: string; keyPath: string }; savePw?: boolean; user?: string }
interface Host { id: string; name: string; host: string; port: number; user: string; keyPath: string; prod: boolean; env?: string; jumpHostId?: string }
interface Tunnel { id: string; name: string; host: string; port: number; user: string; keyPath: string; kind: "L" | "R" | "D"; localPort: number; remoteHost: string; remotePort: number }
interface Header { name: string; value: string; on: boolean }
interface ReqNode { kind: "req"; id: string; name: string; req: { method: string; url: string; headers: Header[]; body: string; insecure: boolean; auth?: { type: string; token: string; username: string; password: string; key: string; value: string }; kind?: ReqKind; gqlVars?: string; soapVersion?: SoapVersion; soapAction?: string; examples?: MockExample[]; mq?: Partial<MqOpts>; grpc?: Partial<GrpcOpts> } }
interface FolderNode { kind: "folder"; id: string; name: string; children: (ReqNode | FolderNode)[]; prod?: boolean; env?: string; vars?: Record<string, string>; mock?: { port: number; lan?: boolean; cors?: boolean } }
interface HttpEnv { id: string; name: string; kind: string; vars: Record<string, string> }

const dbConns = () => ls<DbConn[]>("devstation.db.connections", []);
const redisConns = () => ls<RedisConn[]>("devstation.redis.connections", []);
const hosts = () => ls<Host[]>("devstation.ssh.hosts", []);
const tunnels = () => ls<Tunnel[]>("devstation.ssh.tunnels", []);
const httpTree = () => ls<(ReqNode | FolderNode)[]>("devstation.http.collections", []);
const httpVars = () => ls<Record<string, string>>("devstation.http.vars", {});
const httpEnvs = () => {
  const s = ls<{ list?: HttpEnv[]; active?: string | null }>("devstation.http.envs", {});
  return { list: Array.isArray(s.list) ? s.list.filter((e) => e && typeof e.id === "string") : [], active: s.active ?? null };
};

const hostEnv = (h: Host) => h.env ?? (h.prod ? "prod" : "dev");

/** Tìm theo id hoặc tên (không phân biệt hoa thường). Không thấy → lỗi kèm danh sách tên có sẵn. */
function pick<T extends { id: string; name: string }>(list: T[], key: unknown, what: string): T {
  const k = String(key ?? "").trim().toLowerCase();
  const hit = list.find((x) => x.id.toLowerCase() === k) ?? list.find((x) => x.name.trim().toLowerCase() === k);
  if (hit) return hit;
  const sub = list.filter((x) => x.name.toLowerCase().includes(k));
  if (sub.length === 1) return sub[0];
  throw new Error(`Không tìm thấy ${what} "${String(key)}". Có: ${list.map((x) => x.name).join(", ") || "(trống)"}`);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e));

/* ── Database ── */

const DEFAULT_PORT: Record<string, number> = { postgres: 5432, mysql: 3306, cassandra: 9042 };
const dbOpen = new Map<string, { id: string; tunnelId: string | null }>();

async function dbConnect(c: DbConn, fresh = false): Promise<string> {
  const cur = dbOpen.get(c.id);
  if (cur && !fresh) return cur.id;
  if (cur) await dbClose(c.id);
  const password = (await invoke<string | null>("db_get_password", { id: c.id }).catch(() => null)) ?? "";
  if (!password && c.driver !== "sqlite" && c.savePw === false) {
    throw new Error(`Kết nối "${c.name}" không lưu mật khẩu — hãy mở app Database, kết nối một lần và tick lưu mật khẩu.`);
  }
  let cfg: Json = { ...c, password };
  let tunnelId: string | null = null;
  if (c.ssh?.enabled && c.driver !== "sqlite") {
    const lp = 40000 + Math.floor(Math.random() * 20000);
    const fwd: ForwardCfg = { id: `db:mcp:${c.id}:${lp}`, host: c.ssh.host, port: c.ssh.port || 22, user: c.ssh.user, keyPath: c.ssh.keyPath, kind: "L", localPort: lp, remoteHost: c.host || "127.0.0.1", remotePort: c.port ?? DEFAULT_PORT[c.driver] ?? 5432 };
    // Tunnel nền của app SSH đã tới đúng đích → dùng chung, không đóng.
    const shared = await sharedTunnelPort(fwd);
    if (shared == null) {
      tunnelId = fwd.id;
      await invoke("ssh_tunnel_open", { cfg: fwd });
    }
    cfg = { ...cfg, host: "127.0.0.1", port: shared ?? lp };
  }
  let last: unknown;
  for (let i = 0; i < (tunnelId ? 10 : 1); i++) {
    try {
      const id = await invoke<string>("db_connect", { cfg, timeoutMs: 10000 });
      dbOpen.set(c.id, { id, tunnelId });
      return id;
    } catch (e) {
      last = e;
      if (!tunnelId || /password|authentication|access denied|__TIMEOUT__/i.test(errText(e))) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (tunnelId) await invoke("ssh_tunnel_close", { id: tunnelId }).catch(() => {});
  throw new Error(`Không kết nối được "${c.name}": ${errText(last)}`);
}

async function dbClose(connId: string) {
  const cur = dbOpen.get(connId);
  dbOpen.delete(connId);
  if (!cur) return;
  await invoke("db_disconnect", { id: cur.id }).catch(() => {});
  if (cur.tunnelId) await invoke("ssh_tunnel_close", { id: cur.tunnelId }).catch(() => {});
}

/** Chạy lệnh DB; kết nối đã đóng (server ngắt, timeout) → nối lại một lần. */
async function withDb<T>(c: DbConn, fn: (id: string) => Promise<T>): Promise<T> {
  try {
    return await fn(await dbConnect(c));
  } catch (e) {
    if (!/đã đóng|closed|broken pipe|reset|pool timed out|connection/i.test(errText(e))) throw e;
    return fn(await dbConnect(c, true));
  }
}

/** Bỏ comment + chuỗi rồi xét từng câu: chỉ SELECT/SHOW/DESCRIBE/EXPLAIN/WITH…/PRAGMA/VALUES là "đọc". */
export function sqlReadOnly(sql: string): boolean {
  // MySQL CHẠY nội dung `/*! … */` → coi là ghi. KHÔNG bỏ comment `#` (Postgres dùng `#>`/`#>>` — bỏ thì
  // `a #>> '{x}'; DELETE …` thành "chỉ đọc"); câu bắt đầu bằng `#` rơi vào nhánh "không rõ" = ghi.
  if (/\/\*[!+]/.test(sql)) return false;
  const s = sql
    .replace(/--[^\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:[^'\\]|\\.|'')*'|"(?:[^"\\]|\\.)*"|`[^`]*`/g, "''");
  const stmts = s.split(";").map((x) => x.trim()).filter(Boolean);
  if (!stmts.length) return true;
  return stmts.every((st) => {
    const w = st.split(/\s+/)[0].toLowerCase();
    if (["select", "show", "describe", "desc", "explain", "pragma", "values", "table"].includes(w)) {
      // SELECT … INTO tạo bảng (Postgres) / ghi file (MySQL); PRAGMA x = y đổi cấu hình (SQLite)
      if (w === "pragma" && st.includes("=")) return false;
      return !/\binto\b|\bfor\s+(update|share)\b/i.test(st);
    }
    if (w === "with") return !/\b(insert|update|delete|merge|into)\b/i.test(st);
    return false;
  });
}

function guardProd(env: string, write: boolean, allow: unknown, what: string) {
  if (env === "prod" && write && allow !== true) {
    throw new Error(`${what} là PROD — lệnh có GHI/thay đổi bị chặn. Chỉ khi người dùng yêu cầu rõ ràng mới gọi lại với allowProdWrite: true.`);
  }
}

/* ── Redis ── */

const redisOpen = new Map<string, { id: string; tunnelId: string | null }>();
const REDIS_READ = new Set(("get mget strlen getrange exists type ttl pttl keys scan hget hmget hgetall hkeys hvals hlen hexists hscan lrange llen lindex " +
  "smembers scard sismember smismember sscan srandmember zrange zrangebyscore zrevrange zrevrangebyscore zscore zcard zcount zrank zrevrank zscan " +
  "info dbsize ping echo time memory object xrange xrevrange xlen xinfo pfcount bitcount getbit type dump config_get client_list slowlog").split(/\s+/));

async function redisConnect(c: RedisConn, fresh = false): Promise<string> {
  const cur = redisOpen.get(c.id);
  if (cur && !fresh) return cur.id;
  if (cur) {
    redisOpen.delete(c.id);
    await invoke("redis_disconnect", { id: cur.id }).catch(() => {});
    if (cur.tunnelId) await invoke("ssh_tunnel_close", { id: cur.tunnelId }).catch(() => {});
  }
  const password = (await invoke<string | null>("redis_get_password", { id: c.id }).catch(() => null)) ?? "";
  let cfg: Json = { ...c, password };
  let tunnelId: string | null = null;
  if (c.ssh?.enabled) {
    const lp = 40000 + Math.floor(Math.random() * 20000);
    const fwd: ForwardCfg = { id: `redis:mcp:${c.id}:${lp}`, host: c.ssh.host, port: c.ssh.port || 22, user: c.ssh.user, keyPath: c.ssh.keyPath, kind: "L", localPort: lp, remoteHost: c.host || "127.0.0.1", remotePort: c.port || 6379 };
    const shared = await sharedTunnelPort(fwd);
    if (shared == null) {
      tunnelId = fwd.id;
      await invoke("ssh_tunnel_open", { cfg: fwd });
    }
    cfg = { ...cfg, host: "127.0.0.1", port: shared ?? lp };
  }
  let last: unknown;
  for (let i = 0; i < (tunnelId ? 10 : 1); i++) {
    try {
      const id = await invoke<string>("redis_connect", { cfg, timeoutMs: 10000 });
      redisOpen.set(c.id, { id, tunnelId });
      return id;
    } catch (e) {
      last = e;
      if (!tunnelId) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (tunnelId) await invoke("ssh_tunnel_close", { id: tunnelId }).catch(() => {});
  throw new Error(`Không kết nối được Redis "${c.name}": ${errText(last)}`);
}

/** Tách lệnh dạng chuỗi như redis-cli (hỗ trợ "..." và '...'). */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] != null ? m[1].replace(/\\(.)/g, "$1") : (m[2] ?? m[3]));
  return out;
}

/* ── SSH ── */

function sshCfg(h: Host) {
  const all = hosts();
  const j = h.jumpHostId && h.jumpHostId !== h.id ? all.find((x) => x.id === h.jumpHostId) : undefined;
  return {
    host: h.host.trim(), port: h.port || 22, user: h.user.trim(), keyPath: h.keyPath,
    jump: j && j.host.trim() ? { host: j.host.trim(), port: j.port || 22, user: j.user.trim(), keyPath: j.keyPath } : undefined,
  };
}

/** Lệnh shell có ghi/đổi gì không: mọi đoạn nối bằng && || ; | đều phải là "đọc" (cmdKind của app SSH). */
function shellReadOnly(cmd: string): boolean {
  if (/[^<>2&]>|>>|\btee\b/.test(cmd.replace(/\d?>\s*\/dev\/null/g, ""))) return false;
  return cmd.split(/&&|\|\||;|\||\n/).map((x) => x.trim()).filter(Boolean).every((part) => {
    const k = cmdKind(part);
    return k === "read" || k === null && /^(cat|ls|ll|pwd|whoami|id|hostname|uname|uptime|df|du|free|ps|top -b|grep|egrep|head|tail|wc|find|stat|date|env|printenv|echo|which|journalctl|docker (ps|logs|inspect|images|stats --no-stream)|kubectl (get|describe|logs)|systemctl (status|is-active|list-units)|ss|netstat|ip (a|addr|r|route)|nproc|lsblk|mount|cut|sort|uniq|awk|sed -n)\b/.test(part);
  });
}

/* ── HTTP ── */

interface FlatReq { node: ReqNode; path: string; prod: boolean; folders: FolderNode[] }
function flatReqs(nodes: (ReqNode | FolderNode)[], path: string[] = [], prod = false, folders: FolderNode[] = []): FlatReq[] {
  const out: FlatReq[] = [];
  for (const n of nodes) {
    if (n.kind === "req") out.push({ node: n, path: [...path, n.name].join(" / "), prod, folders });
    else out.push(...flatReqs(n.children ?? [], [...path, n.name], prod || n.env === "prod" || !!n.prod, [...folders, n]));
  }
  return out;
}

function findReq(saved: unknown): FlatReq {
  const all = flatReqs(httpTree());
  const k = String(saved).trim().toLowerCase();
  const hit = all.find((r) => r.node.id.toLowerCase() === k) ?? all.find((r) => r.path.toLowerCase() === k) ?? all.find((r) => r.node.name.toLowerCase() === k);
  if (!hit) throw new Error(`Không tìm thấy request "${String(saved)}". Có: ${all.map((r) => r.path).join(", ")}`);
  return hit;
}

/** Environment dùng cho lượt gọi: tên/id truyền vào, "none" = không dùng, bỏ trống = environment đang chọn trong app. */
function pickEnv(name: unknown): HttpEnv | null {
  const { list, active } = httpEnvs();
  if (name == null || name === "") return list.find((e) => e.id === active) ?? null;
  if (String(name).toLowerCase() === "none") return null;
  return pick(list, name, "environment HTTP");
}

/** Biến như app HTTP: biến chung 🔑 › environment › thư mục cha › thư mục gần nhất (sau đè trước). */
function varsFor(folders: FolderNode[], env: HttpEnv | null): Record<string, string> {
  return Object.assign({}, httpVars(), env?.vars ?? {}, ...folders.map((f) => f.vars ?? {}));
}

function dynamicVar(name: string): string | undefined {
  switch (name) {
    case "$guid":
    case "$randomUUID":
      return crypto.randomUUID();
    case "$timestamp":
      return String(Math.floor(Date.now() / 1000));
    case "$isoTimestamp":
      return new Date().toISOString();
    case "$randomInt":
      return String(Math.floor(Math.random() * 1001));
  }
}
/** Thay {{biến}}; biến chưa khai báo giữ nguyên chữ (agent thấy được cái thiếu). */
const subst = (s: string, vars: Record<string, string>) => s.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : dynamicVar(k) ?? m));
const unresolved = (...ss: string[]) => [...new Set(ss.join("\n").match(/\{\{\s*[\w.$-]+\s*\}\}/g) ?? [])];

type Hdr = { name: string; value: string };
function authOf(a: ReqNode["req"]["auth"], vars: Record<string, string>): Hdr | null {
  if (a?.type === "bearer" && a.token.trim()) return { name: "Authorization", value: `Bearer ${subst(a.token, vars)}` };
  if (a?.type === "basic") return { name: "Authorization", value: `Basic ${b64(`${subst(a.username, vars)}:${subst(a.password, vars)}`)}` };
  if (a?.type === "apikey" && a.key.trim()) return { name: subst(a.key, vars), value: subst(a.value, vars) };
  return null;
}
/** Đặt header (đè cùng tên, không phân biệt hoa thường). */
function setHeader(hs: Hdr[], h: Hdr): Hdr[] {
  return [...hs.filter((x) => x.name.toLowerCase() !== h.name.toLowerCase()), h];
}

/** Mọi thư mục HTTP kèm đường dẫn 'A / B' và chuỗi thư mục cha (gốc → nó). */
function flatFolders(nodes: (ReqNode | FolderNode)[], path: string[] = [], chain: FolderNode[] = []): { node: FolderNode; path: string; chain: FolderNode[] }[] {
  const out: { node: FolderNode; path: string; chain: FolderNode[] }[] = [];
  for (const n of nodes) {
    if (n.kind !== "folder") continue;
    const p = [...path, n.name];
    out.push({ node: n, path: p.join(" / "), chain: [...chain, n] });
    out.push(...flatFolders(n.children ?? [], p, [...chain, n]));
  }
  return out;
}

interface Resolved {
  kind: ReqKind; method: string; url: string; headers: Hdr[]; body: string; insecure: boolean;
  gqlVars: string; soapVersion: SoapVersion; soapAction: string;
  vars: Record<string, string>; env: HttpEnv | null;
  /** Lý do coi là PROD (thư mục / environment), null = không PROD. */
  prodWhy: string | null;
}

/** Request đã lưu (nếu có) + tham số của agent → request với header đã thay biến (url/body còn {{biến}} — nơi gọi thay theo kiểu). */
function resolveReq(a: Json, force?: ReqKind): Resolved {
  const hit = a.saved ? findReq(a.saved) : null;
  const q = hit?.node.req;
  const env = pickEnv(a.environment);
  const vars = varsFor(hit?.folders ?? [], env);
  const kind: ReqKind = force ?? (q ? asKind(q.kind) : a.graphql ? "graphql" : a.soap ? "soap" : "http");
  if (force && q && asKind(q.kind) !== force) throw new Error(`Request "${hit!.path}" không phải kiểu ${force}.`);
  let headers: Hdr[] = (q?.headers ?? []).filter((x) => x.on && x.name.trim()).map((x) => ({ name: subst(x.name, vars), value: subst(x.value, vars) }));
  const auth = authOf(q?.auth, vars);
  if (auth) headers = setHeader(headers, auth);
  for (const [k, v] of Object.entries((a.headers as Record<string, string>) ?? {})) headers = setHeader(headers, { name: k, value: subst(String(v), vars) });
  const url = a.url ? String(a.url) : q?.url ?? "";
  if (!url.trim()) throw new Error("Thiếu url (hoặc saved)");
  const prodWhy = hit?.prod ? `Request "${hit.path}" (thư mục PROD)` : env?.kind === "prod" ? `Environment "${env.name}" (PROD)` : null;
  return {
    kind, url: url.trim(), headers, env, vars, prodWhy,
    method: String(a.method ?? q?.method ?? "GET").toUpperCase(),
    body: a.body != null ? String(a.body) : q?.body ?? "",
    insecure: a.insecure != null ? !!a.insecure : !!q?.insecure,
    gqlVars: q?.gqlVars ?? "", soapVersion: q?.soapVersion === "1.2" ? "1.2" : "1.1", soapAction: q?.soapAction ?? "",
  };
}
const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

/* ── Kết quả ── */

const MAX_TEXT = 200_000;
function text(v: unknown) {
  let s = typeof v === "string" ? v : JSON.stringify(v, null, 1);
  if (s.length > MAX_TEXT) s = s.slice(0, MAX_TEXT) + `\n…(cắt bớt, tổng ${s.length} ký tự)`;
  return s;
}

const conn = { type: "string", description: "Tên hoặc id kết nối đã lưu (xem devstation_list)" };
const allowProd = { type: "boolean", description: "Cho phép lệnh GHI trên kết nối PROD. CHỈ đặt true khi người dùng yêu cầu rõ ràng." };

export const TOOLS: ToolDef[] = [
  {
    name: "devstation_list",
    description: "Liệt kê kết nối/đối tượng đã lưu trong Dev Kit: kết nối Database, Redis, host SSH, tunnel, request HTTP đã lưu. Không chứa mật khẩu.",
    inputSchema: { type: "object", properties: { kind: { type: "string", enum: ["all", "db", "redis", "ssh", "tunnel", "http"], description: "Mặc định all" } } },
    annotations: { readOnlyHint: true },
    run: async ({ kind = "all" }) => {
      const k = String(kind);
      const out: Json = {};
      if (k === "all" || k === "db") out.db = dbConns().map((c) => ({ name: c.name, id: c.id, driver: c.driver, host: c.driver === "sqlite" ? c.file : `${c.host}:${c.port ?? DEFAULT_PORT[c.driver] ?? ""}`, database: c.database, user: c.user, env: c.env, viaSsh: !!c.ssh?.enabled }));
      if (k === "all" || k === "redis") out.redis = redisConns().map((c) => ({ name: c.name, id: c.id, host: `${c.host}:${c.port}`, db: c.db, env: c.env, viaSsh: !!c.ssh?.enabled }));
      if (k === "all" || k === "ssh") out.ssh = hosts().map((h) => ({ name: h.name, id: h.id, host: `${h.user}@${h.host}:${h.port || 22}`, env: hostEnv(h), jump: !!h.jumpHostId }));
      if (k === "all" || k === "tunnel") {
        const live = await invoke<{ id: string; status: string; msg: string }[]>("tunnel_bg_list").catch(() => []);
        out.tunnel = tunnels().map((t) => ({ name: t.name, id: t.id, spec: t.kind === "D" ? `SOCKS :${t.localPort}` : `-${t.kind} ${t.localPort}:${t.remoteHost}:${t.remotePort}`, via: `${t.user}@${t.host}`, status: live.find((x) => x.id === t.id)?.status ?? "stopped" }));
      }
      if (k === "all" || k === "http") {
        out.http = flatReqs(httpTree()).map((r) => {
          const kind = asKind(r.node.req.kind);
          return { name: r.path, id: r.node.id, kind, method: kind === "http" ? r.node.req.method : KIND_BADGE[kind], url: r.node.req.url, prod: r.prod };
        });
        const { list, active } = httpEnvs();
        // Chỉ tên biến, không giá trị (có thể là token / mật khẩu).
        out.httpEnvironments = list.map((e) => ({ name: e.name, id: e.id, env: e.kind, active: e.id === active, vars: Object.keys(e.vars ?? {}) }));
      }
      return out;
    },
  },
  {
    name: "db_query",
    description: "Chạy SQL trên một kết nối Database đã lưu (Postgres/MySQL/SQLite/Cassandra; tự mở SSH tunnel nếu kết nối cấu hình vậy). Trả cột + dòng. Kết nối PROD: chỉ cho câu đọc (SELECT/SHOW/EXPLAIN…) trừ khi allowProdWrite.",
    inputSchema: {
      type: "object",
      properties: { connection: conn, sql: { type: "string" }, database: { type: "string", description: "Database/schema dùng để chạy (tuỳ chọn)" }, maxRows: { type: "number", description: "Mặc định 200, tối đa 5000" }, allowProdWrite: allowProd },
      required: ["connection", "sql"],
    },
    run: async ({ connection, sql, database, maxRows, allowProdWrite }) => {
      const c = pick(dbConns(), connection, "kết nối DB");
      guardProd(c.env, !sqlReadOnly(String(sql)), allowProdWrite, `Kết nối "${c.name}"`);
      const limit = Math.min(5000, Math.max(1, Number(maxRows) || 200));
      const r = await withDb(c, (id) => invoke<{ columns: string[]; rows: unknown[][]; rowsAffected: number; elapsedMs: number; truncated: boolean }>("db_query", {
        id, sql: String(sql), limit, timeoutSecs: 120, schema: database ? String(database) : null,
      }));
      return { columns: r.columns, rows: r.rows, rowCount: r.rows.length, rowsAffected: r.rowsAffected, truncated: r.truncated, elapsedMs: r.elapsedMs };
    },
  },
  {
    name: "db_schema",
    description: "Xem cấu trúc Database: không truyền database → danh sách database/schema; có database → danh sách bảng; có thêm table → các cột của bảng.",
    inputSchema: { type: "object", properties: { connection: conn, database: { type: "string" }, table: { type: "string" } }, required: ["connection"] },
    annotations: { readOnlyHint: true },
    run: async ({ connection, database, table }) => {
      const c = pick(dbConns(), connection, "kết nối DB");
      return withDb(c, async (id) => {
        if (!database && !table) return { databases: await invoke<string[]>("db_databases", { id }), defaultDatabase: c.database };
        if (!table) return { tables: await invoke("db_tables", { id, schema: String(database) }) };
        return { columns: await invoke("db_table_columns", { id, schema: String(database ?? c.database ?? ""), table: String(table) }) };
      });
    },
  },
  {
    name: "redis_command",
    description: "Chạy một lệnh Redis trên kết nối đã lưu, vd. [\"HGETALL\",\"user:1\"] hoặc chuỗi 'GET \"key name\"'. Kết nối PROD: chỉ lệnh đọc trừ khi allowProdWrite. Dùng SCAN thay KEYS trên dữ liệu lớn.",
    inputSchema: {
      type: "object",
      properties: { connection: conn, command: { description: "Mảng tham số hoặc một chuỗi kiểu redis-cli", anyOf: [{ type: "array", items: { type: "string" } }, { type: "string" }] }, db: { type: "number", description: "SELECT db trước khi chạy (tuỳ chọn)" }, allowProdWrite: allowProd },
      required: ["connection", "command"],
    },
    run: async ({ connection, command, db, allowProdWrite }) => {
      const c = pick(redisConns(), connection, "kết nối Redis");
      const args = Array.isArray(command) ? command.map(String) : splitArgs(String(command));
      if (!args.length) throw new Error("Thiếu lệnh");
      const name = args[0].toLowerCase();
      const read = REDIS_READ.has(name) || (name === "config" && args[1]?.toLowerCase() === "get") || (name === "client" && args[1]?.toLowerCase() === "list");
      guardProd(c.env, !read, allowProdWrite, `Redis "${c.name}"`);
      const run = async (fresh: boolean) => {
        const id = await redisConnect(c, fresh);
        if (db != null) await invoke("redis_select", { id, db: Number(db) });
        return invoke("redis_cmd", { id, args });
      };
      try {
        return await run(false);
      } catch (e) {
        if (!/đã đóng|closed|broken|reset/i.test(errText(e))) throw e;
        return run(true);
      }
    },
  },
  {
    name: "ssh_exec",
    description: "Chạy một lệnh shell trên host SSH đã lưu (dùng key / mật khẩu đã lưu, jump host). Trả output (stdout+stderr) + mã thoát. Host PROD: chỉ lệnh đọc (ls, cat, df, docker ps, journalctl…) trừ khi allowProdWrite. Không dùng lệnh tương tác (vim, top không -b).",
    inputSchema: {
      type: "object",
      properties: { host: { type: "string", description: "Tên hoặc id host đã lưu" }, command: { type: "string" }, timeoutSecs: { type: "number", description: "Mặc định 120" }, allowProdWrite: allowProd },
      required: ["host", "command"],
    },
    run: async ({ host, command, timeoutSecs, allowProdWrite }) => {
      const h = pick(hosts(), host, "host SSH");
      guardProd(hostEnv(h), !shellReadOnly(String(command)), allowProdWrite, `Host "${h.name}"`);
      return invoke("ssh_exec", { cfg: sshCfg(h), command: String(command), timeoutSecs: Number(timeoutSecs) || 120 });
    },
  },
  {
    name: "http_request",
    description: "Gửi request HTTP / GraphQL / SOAP từ máy người dùng (không CORS, vào được mạng nội bộ/VPN). Truyền `saved` (tên/id request đã lưu trong app HTTP) hoặc method+url; có thể ghi đè url/headers/body. Biến {{var}} thay như app: thư mục gần nhất › thư mục cha › environment (mặc định environment đang chọn trong app) › biến chung › biến tự sinh ($guid, $timestamp…). GraphQL: truyền `graphql` {query, variables}; SOAP: `soap` {version, action} + body là envelope (request đã lưu kiểu GraphQL/SOAP tự dựng đúng). Thư mục PROD hoặc environment PROD: lệnh ghi (POST/PUT/PATCH/DELETE, GraphQL mutation, mọi SOAP) cần allowProdWrite.",
    inputSchema: {
      type: "object",
      properties: {
        saved: { type: "string", description: "Tên (đường dẫn 'Thư mục / Tên') hoặc id request đã lưu" },
        environment: { type: "string", description: "Tên/id environment HTTP (xem devstation_list → httpEnvironments); 'none' = không dùng; bỏ trống = environment đang chọn trong app" },
        method: { type: "string" }, url: { type: "string" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: { type: "string" }, insecure: { type: "boolean", description: "Bỏ kiểm tra chứng chỉ TLS" },
        graphql: {
          type: "object", description: "Gửi dạng GraphQL (POST JSON). Với request đã lưu kiểu GraphQL thì ghi đè query/variables.",
          properties: { query: { type: "string" }, variables: { description: "Object hoặc chuỗi JSON", anyOf: [{ type: "object" }, { type: "string" }] }, operationName: { type: "string" } },
        },
        soap: { type: "object", description: "Gửi dạng SOAP (POST XML, body = envelope)", properties: { version: { type: "string", enum: ["1.1", "1.2"] }, action: { type: "string", description: "SOAPAction" } } },
        timeoutSecs: { type: "number" }, allowProdWrite: allowProd,
      },
    },
    run: async (a) => {
      const r = resolveReq(a);
      if (r.kind === "ws") throw new Error("Request này là WebSocket — dùng công cụ websocket.");
      if (r.kind === "grpc") throw new Error("Request này là gRPC — dùng công cụ grpc.");
      if (isStreamKind(r.kind)) throw new Error("Request này là RabbitMQ / NATS / Kafka — dùng công cụ mq.");
      const sub = (s: string) => subst(s, r.vars);
      let method = r.method;
      let headers = r.headers;
      let body: string | null;
      let write: boolean;
      if (r.kind === "graphql") {
        const g = (a.graphql ?? {}) as Json;
        const query = g.query != null ? String(g.query) : r.body;
        const vs = g.variables != null ? (typeof g.variables === "string" ? g.variables : JSON.stringify(g.variables)) : r.gqlVars;
        body = graphqlBody(sub(query), sub(vs), g.operationName != null ? String(g.operationName) : undefined);
        method = "POST";
        headers = withDefaults(headers, GRAPHQL_HEADERS);
        write = /\bmutation\b/.test(query);
      } else if (r.kind === "soap") {
        const s = (a.soap ?? {}) as Json;
        const version: SoapVersion = s.version === "1.2" ? "1.2" : s.version === "1.1" ? "1.1" : r.soapVersion;
        method = "POST";
        headers = withDefaults(headers, soapHeaders(version, sub(s.action != null ? String(s.action) : r.soapAction)));
        body = sub(r.body) || null;
        write = true;
      } else {
        body = ["GET", "HEAD"].includes(method) ? null : sub(r.body) || null;
        write = !["GET", "HEAD", "OPTIONS"].includes(method);
      }
      if (r.prodWhy) guardProd("prod", write, a.allowProdWrite, r.prodWhy);
      const url = sub(r.url);
      const unres = unresolved(url, body ?? "", ...headers.map((h) => h.value));
      const resp = await invoke<Json>("http_send", { req: { method, url, headers, body, insecure: r.insecure, timeoutSecs: Number(a.timeoutSecs) || 60 } });
      return { ...resp, ...(r.env ? { environment: r.env.name } : {}), ...(unres.length ? { unresolvedVars: unres } : {}) };
    },
  },
  {
    name: "websocket",
    description: "Mở WebSocket (ws:// / wss://) từ máy người dùng, gửi các tin trong `messages` rồi chờ tin trả về (tới khi đủ maxMessages, server đóng, hoặc hết waitMs), sau đó đóng. Trả bản ghi tin gửi/nhận. Truyền `saved` (request WebSocket đã lưu — dùng header/auth/biến của nó; không truyền messages thì gửi tin soạn sẵn) hoặc url. Thư mục / environment PROD: gửi tin cần allowProdWrite (chỉ nghe thì không).",
    inputSchema: {
      type: "object",
      properties: {
        saved: { type: "string", description: "Tên hoặc id request WebSocket đã lưu" },
        url: { type: "string" },
        environment: { type: "string", description: "Như http_request" },
        headers: { type: "object", additionalProperties: { type: "string" }, description: "Header lúc bắt tay" },
        messages: { type: "array", items: { type: "string" }, description: "Tin gửi lần lượt ({{biến}} được thay). Mảng rỗng = chỉ nghe." },
        binary: { type: "boolean", description: "messages là base64 của dữ liệu nhị phân" },
        waitMs: { type: "number", description: "Chờ tin về sau khi gửi xong, mặc định 3000, tối đa 60000" },
        maxMessages: { type: "number", description: "Dừng khi nhận đủ số tin này, mặc định 100" },
        insecure: { type: "boolean" }, allowProdWrite: allowProd,
      },
    },
    run: async (a) => {
      const r = resolveReq(a, "ws");
      if (!/^wss?:\/\//i.test(subst(r.url, r.vars))) throw new Error("URL WebSocket phải bắt đầu bằng ws:// hoặc wss://");
      const msgs = Array.isArray(a.messages) ? a.messages.map((m) => (typeof m === "string" ? m : JSON.stringify(m))) : a.saved && r.body.trim() ? [r.body] : [];
      if (r.prodWhy) guardProd("prod", msgs.length > 0, a.allowProdWrite, r.prodWhy);
      const url = subst(r.url, r.vars);
      const wait = Math.min(60_000, Math.max(0, Number(a.waitMs ?? 3000)));
      const max = Math.min(1000, Math.max(1, Number(a.maxMessages) || 100));
      const id = `mcp-ws-${crypto.randomUUID()}`;
      const transcript: { dir: string; text: string; binary?: boolean; bytes: number; ms: number }[] = [];
      let handshake = "";
      let closed: string | null = null;
      let error: string | null = null;
      let got = 0;
      let wake = () => {};
      const t0 = Date.now();
      const un = await listen<{ id: string; kind: string; text: string; binary: boolean; bytes: number; ts: number }>("ws-event", (e) => {
        const p = e.payload;
        if (p.id !== id) return;
        if (p.kind === "open") handshake = p.text;
        else if (p.kind === "close") closed = p.text || "closed";
        else if (p.kind === "error") error = p.text;
        else {
          if (p.kind === "in") got++;
          transcript.push({ dir: p.kind === "in" ? "received" : "sent", text: p.text, ...(p.binary ? { binary: true } : {}), bytes: p.bytes, ms: Date.now() - t0 });
        }
        wake();
      });
      try {
        await invoke("ws_connect", { id, url, headers: r.headers, insecure: r.insecure, timeoutSecs: 15 });
        for (const m of msgs) await invoke("ws_send", { id, text: a.binary ? m : subst(m, r.vars), binary: !!a.binary });
        const end = Date.now() + wait;
        await new Promise<void>((done) => {
          const timer = setInterval(() => wake(), 100);
          wake = () => {
            if (got >= max || closed != null || error != null || Date.now() >= end) {
              clearInterval(timer);
              wake = () => {};
              done();
            }
          };
          wake();
        });
      } finally {
        await invoke("ws_close", { id }).catch(() => {});
        un();
      }
      const unres = unresolved(url, ...msgs, ...r.headers.map((h) => h.value));
      return { url, handshake, sent: msgs.length, received: got, transcript, ...(closed ? { closedByServer: closed } : {}), ...(error ? { error } : {}), ...(unres.length ? { unresolvedVars: unres } : {}) };
    },
  },
  {
    name: "grpc",
    description: "Gọi gRPC từ máy người dùng (gọi động, không cần sinh mã). action describe: liệt kê dịch vụ + phương thức (kiểu unary / server stream / client stream / bidi) + JSON mẫu của tin đầu vào — đọc từ server reflection hoặc file .proto (protoFiles, đường dẫn tuyệt đối). action call: gọi `method` (\"pkg.Service/Method\") với `body` là JSON (client streaming / bidi: mảng JSON); trả status gRPC (0 = OK), header, trailer, các tin trả về. Truyền `saved` (request gRPC đã lưu ở app HTTP — dùng URL, phương thức, tin, metadata, Auth, nguồn .proto, biến của nó; tham số truyền vào đè lên) hoặc url. URL: host:port / grpc:// = không mã hoá · https:// / grpcs:// = TLS. headers = metadata. Thư mục / environment PROD: call cần allowProdWrite (không biết phương thức đọc hay ghi); describe thì không.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["describe", "call"] },
        saved: { type: "string", description: "Tên / đường dẫn / id request gRPC đã lưu" },
        url: { type: "string" },
        environment: { type: "string", description: "Như http_request" },
        method: { type: "string", description: "pkg.Service/Method" },
        body: { description: "Tin JSON (object, hoặc mảng cho client streaming) hoặc chuỗi JSON; {{biến}} được thay", anyOf: [{ type: "object" }, { type: "array" }, { type: "string" }] },
        headers: { type: "object", additionalProperties: { type: "string" }, description: "Metadata" },
        protoFiles: { type: "array", items: { type: "string" }, description: "File .proto (rỗng = server reflection)" },
        importPaths: { type: "array", items: { type: "string" } },
        insecure: { type: "boolean" }, timeoutSecs: { type: "number" }, allowProdWrite: allowProd,
      },
      required: ["action"],
    },
    run: async (a) => {
      const saved = a.saved ? findReq(a.saved).node.req : null;
      if (saved && asKind(saved.kind) !== "grpc") throw new Error("Request này không phải gRPC.");
      const r = resolveReq(a, "grpc");
      const sub = (s: string) => subst(s, r.vars);
      const g = asGrpcOpts({ ...saved?.grpc, ...(a.protoFiles != null ? { protoFiles: a.protoFiles } : {}), ...(a.importPaths != null ? { importPaths: a.importPaths } : {}) });
      const target = {
        url: sub(r.url), insecure: r.insecure, headers: r.headers.map((h) => [h.name, h.value]),
        protoFiles: g.protoFiles, importPaths: g.importPaths, timeoutSecs: Number(a.timeoutSecs) || 30,
      };
      const extra = r.env ? { environment: r.env.name } : {};
      if (a.action === "describe") {
        const services = await invoke<GrpcServiceInfo[]>("grpc_describe", { target });
        return { services, ...extra };
      }
      const method = String(a.method ?? g.method ?? "").trim();
      if (!method) throw new Error("Thiếu method (pkg.Service/Method) — gọi action describe để xem danh sách.");
      if (r.prodWhy) guardProd("prod", true, a.allowProdWrite, r.prodWhy);
      const raw = a.body == null ? saved?.body ?? "" : typeof a.body === "string" ? a.body : JSON.stringify(a.body);
      const body = sub(raw);
      const res = await invoke<GrpcCallResult>("grpc_call", { id: `mcp-grpc-${crypto.randomUUID()}`, target, method, body });
      const unres = unresolved(target.url, body, ...r.headers.map((h) => h.value));
      let messages: unknown;
      try { messages = JSON.parse(grpcBody(res, true)); } catch { messages = res.messages; }
      return {
        status: res.status, statusName: res.statusName, ...(res.message ? { message: res.message } : {}), ms: res.ms,
        headers: res.headers, trailers: res.trailers, count: res.count, messages, ...extra, ...(unres.length ? { unresolvedVars: unres } : {}),
      };
    },
  },
  {
    name: "mq",
    description: "Gửi / nghe tin RabbitMQ (AMQP 0-9-1), NATS, Kafka từ máy người dùng. action publish: gửi `payload` (không truyền thì dùng tin soạn sẵn của request đã lưu); NATS `request: true` = chờ một tin trả lời. action consume: nghe tới khi đủ maxMessages hoặc hết waitMs rồi dừng — RabbitMQ mặc định tạo hàng đợi tạm gắn vào exchange `target` với binding key `subKey` (mặc định #, KHÔNG lấy tin của ai); mode \"queue\" đọc thẳng hàng đợi `subKey` = LẤY tin đi; NATS nghe subject `subKey` (mặc định = target, có * >); Kafka nghe topic `target` từ latest (chỉ tin mới) / earliest / last (lastN tin gần nhất mỗi partition). Truyền `saved` (request RabbitMQ/NATS/Kafka đã lưu ở app HTTP — dùng URL, đích, key, header, tuỳ chọn, biến của nó; tham số truyền vào đè lên) hoặc kind + url. URL: amqp://user:pass@host:5672/%2f · nats://host:4222 · Kafka host:9092[,host2:9092]. Thư mục / environment PROD: publish và consume mode queue cần allowProdWrite.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["publish", "consume"] },
        saved: { type: "string", description: "Tên / đường dẫn / id request RabbitMQ/NATS/Kafka đã lưu" },
        kind: { type: "string", enum: ["amqp", "nats", "kafka"], description: "Khi không có saved" },
        url: { type: "string" },
        environment: { type: "string", description: "Như http_request" },
        target: { type: "string", description: "RabbitMQ: exchange (rỗng = exchange mặc định, key = tên hàng đợi) · NATS: subject · Kafka: topic" },
        key: { type: "string", description: "RabbitMQ: routing key · Kafka: key của tin" },
        payload: { type: "string", description: "Thân tin ({{biến}} được thay)" },
        binary: { type: "boolean", description: "payload là base64" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        contentType: { type: "string" },
        request: { type: "boolean", description: "NATS: chờ trả lời" },
        mode: { type: "string", enum: ["exchange", "queue"], description: "RabbitMQ consume" },
        subKey: { type: "string", description: "consume — RabbitMQ: binding key / tên hàng đợi (mode queue) · NATS: subject" },
        partition: { type: "number", description: "Kafka" },
        from: { type: "string", enum: ["latest", "earliest", "last"], description: "Kafka consume" },
        lastN: { type: "number" },
        waitMs: { type: "number", description: "consume: thời gian nghe, mặc định 5000, tối đa 60000" },
        maxMessages: { type: "number", description: "consume: dừng khi đủ, mặc định 50, tối đa 1000" },
        tls: { type: "boolean", description: "Kafka SSL" },
        sasl: { type: "string", enum: ["", "PLAIN", "SCRAM-SHA-256", "SCRAM-SHA-512"] },
        username: { type: "string" }, password: { type: "string" },
        insecure: { type: "boolean" }, allowProdWrite: allowProd,
      },
      required: ["action"],
    },
    run: async (a) => {
      const saved = a.saved ? findReq(a.saved).node.req : null;
      if (saved && !isMqKind(saved.kind)) throw new Error("Request này không phải RabbitMQ / NATS / Kafka.");
      const kind = (saved?.kind ?? a.kind) as MqKind;
      if (!isMqKind(kind)) throw new Error("Thiếu kind (amqp | nats | kafka) hoặc saved");
      const r = resolveReq(a, kind);
      const sub = (s: string) => subst(s, r.vars);
      const pick = <K extends keyof MqOpts>(k: K) => (a[k] != null ? a[k] : saved?.mq?.[k]);
      const o = asMqOpts(Object.fromEntries((["target", "key", "contentType", "request", "mode", "subKey", "from", "lastN", "tls", "sasl", "username", "password"] as const).map((k) => [k, pick(k)])));
      const part = a.partition != null ? String(a.partition) : saved?.mq?.partition ?? "";
      const so: MqOpts = { ...o, partition: part, target: sub(o.target), key: sub(o.key), subKey: sub(o.subKey), contentType: sub(o.contentType), username: sub(o.username), password: sub(o.password) };
      const url = sub(r.url);
      const publish = a.action === "publish";
      const payload = sub(a.payload != null ? String(a.payload) : saved?.body ?? "");
      const args = mqArgs(kind, url, so, { purpose: publish ? "pub" : "sub", payload: publish ? payload : undefined, binary: !!a.binary, headers: r.headers, insecure: r.insecure, timeoutSecs: 15 });
      if (r.prodWhy) guardProd("prod", publish || (kind === "amqp" && args.mode === "queue"), a.allowProdWrite, r.prodWhy);
      const unres = unresolved(url, so.target, so.key, so.subKey, ...(publish ? [payload] : []), ...r.headers.map((h) => h.value));
      const extra = { ...(r.env ? { environment: r.env.name } : {}), ...(unres.length ? { unresolvedVars: unres } : {}) };
      if (publish) {
        const res = await invoke<{ ms: number; info: string; reply: unknown }>("mq_publish", { args });
        return { kind, ...res, ...extra };
      }
      const wait = Math.min(60_000, Math.max(0, Number(a.waitMs ?? 5000)));
      const max = Math.min(1000, Math.max(1, Number(a.maxMessages) || 50));
      const id = `mcp-mq-${crypto.randomUUID()}`;
      const messages: unknown[] = [];
      let opened = "";
      let closed: string | null = null;
      const errors: string[] = [];
      let wake = () => {};
      const un = await listen<{ id: string; kind: string; text: string; msg: unknown }>("mq-event", (e) => {
        const p = e.payload;
        if (p.id !== id) return;
        if (p.kind === "open") opened = p.text;
        else if (p.kind === "close") closed = p.text || "closed";
        else if (p.kind === "error") errors.push(p.text);
        else if (p.msg) messages.push(p.msg);
        wake();
      });
      try {
        await invoke("mq_subscribe", { id, args });
        const end = Date.now() + wait;
        await new Promise<void>((done) => {
          const timer = setInterval(() => wake(), 100);
          wake = () => {
            if (messages.length >= max || closed != null || Date.now() >= end) {
              clearInterval(timer);
              wake = () => {};
              done();
            }
          };
          wake();
        });
      } finally {
        await invoke("mq_unsubscribe", { id }).catch(() => {});
        un();
      }
      return { kind, listening: opened, received: messages.length, messages, ...(errors.length ? { errors } : {}), ...(closed && !opened ? { closed } : {}), ...extra };
    },
  },
  {
    name: "mock",
    description: "Mock server của app HTTP (chạy trong Dev Kit, nghe 127.0.0.1): một thư mục collection = một server, mỗi request trong thư mục = một route (method + đường dẫn lấy từ URL, `{{id}}`/`:id` là tham số), trả response mẫu soạn ở tab Mock của request. action: list (thư mục đã cấu hình mock + server đang chạy), start (folder, port tuỳ chọn — mặc định cổng đã lưu hoặc 3000, 0 = cổng trống), stop, log (các request server đã nhận, mới nhất ở cuối). Dùng khi cần API giả để test code gọi HTTP.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "start", "stop", "log"] },
        folder: { type: "string", description: "Tên / đường dẫn 'A / B' / id thư mục HTTP (start / stop / log)" },
        port: { type: "number", description: "start: cổng nghe" },
        limit: { type: "number", description: "log: số dòng cuối, mặc định 50" },
      },
      required: ["action"],
    },
    run: async ({ action, folder, port, limit }) => {
      const live = await invoke<{ id: string; port: number; lan: boolean; routes: number }[]>("mock_list").catch(() => []);
      const all = flatFolders(httpTree());
      if (action === "list") {
        return all.filter((f) => f.node.mock || live.some((s) => s.id === f.node.id)).map((f) => {
          const s = live.find((x) => x.id === f.node.id);
          return { folder: f.path, id: f.node.id, running: !!s, port: s?.port ?? f.node.mock?.port ?? DEFAULT_MOCK_PORT, url: s ? `http://127.0.0.1:${s.port}` : undefined };
        });
      }
      const k = String(folder ?? "").trim().toLowerCase();
      const hit = all.find((f) => f.node.id.toLowerCase() === k) ?? all.find((f) => f.path.toLowerCase() === k) ?? all.find((f) => f.node.name.toLowerCase() === k);
      if (!hit) throw new Error(`Không tìm thấy thư mục HTTP "${String(folder ?? "")}". Có: ${all.map((f) => f.path).join(", ") || "(trống)"}`);
      const id = hit.node.id;
      if (action === "stop") {
        await invoke("mock_stop", { id });
        return { folder: hit.path, running: false };
      }
      if (action === "log") {
        const n = Math.min(500, Math.max(1, Number(limit) || 50));
        const rows = await invoke<Json[]>("mock_log", { id, after: null });
        return { folder: hit.path, running: live.some((s) => s.id === id), entries: rows.slice(-n) };
      }
      const base = varsFor(hit.chain.slice(0, -1), pickEnv(undefined));
      const build = buildMockRoutes(hit.node, base);
      const mock = hit.node.mock;
      const real = await invoke<number>("mock_start", {
        id, port: port != null ? Number(port) : mock?.port ?? DEFAULT_MOCK_PORT, lan: !!mock?.lan,
        cfg: { routes: build.routes, cors: mock?.cors !== false },
      }).catch((e) => {
        const m = errText(e).match(/__PORT_IN_USE__:(\d+)/);
        throw new Error(m ? `Cổng ${m[1]} đang bận — truyền port khác (0 = cổng trống bất kỳ).` : errText(e));
      });
      return {
        folder: hit.path, running: true, url: `http://127.0.0.1:${real}`,
        routes: build.routes.map((r) => ({ method: r.method, path: r.path, request: r.name, examples: r.examples.map((e) => `${e.status} ${e.name}`.trim()) })),
        ...(build.skipped.length ? { skipped: build.skipped.map((s) => `${s.name} (${s.reason})`) } : {}),
        note: "Route không có ví dụ trả 501; không khớp route trả 404 kèm danh sách route.",
      };
    },
  },
  {
    name: "run_folder",
    description: "Chạy bộ API test: gửi lần lượt mọi request trong một thư mục HTTP (như Collection Runner của Postman) — pre-request script, biến, bảng Vars, script sau response và pm.test y như khi bấm Gửi trong app; biến request trước lưu thì request sau dùng được. Dùng environment đang chọn trong app. Trả tổng đạt/trượt + từng request (status, ms, các pm.test, lỗi; request trượt kèm đoạn đầu response). WebSocket bị bỏ qua. Thư mục PROD hoặc environment PROD có lệnh ghi → cần allowProdWrite.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Tên / đường dẫn 'A / B' / id thư mục HTTP" },
        requests: { type: "array", items: { type: "string" }, description: "Chỉ chạy các request này (tên hoặc id), theo thứ tự trong thư mục; bỏ trống = tất cả" },
        iterations: { type: "number", description: "Số vòng (mặc định 1; có data thì = số phần tử data)" },
        data: { type: "array", items: { type: "object" }, description: "Dữ liệu mỗi vòng: mảng object, khoá = tên biến {{x}}" },
        stopOnFail: { type: "boolean" }, delayMs: { type: "number" }, timeoutSecs: { type: "number" },
        allowProdWrite: allowProd,
      },
      required: ["folder"],
    },
    run: async (a) => {
      const R = await import("../apps/http/runner");
      const all = flatFolders(httpTree());
      const k = String(a.folder ?? "").trim().toLowerCase();
      const hit = all.find((f) => f.node.id.toLowerCase() === k) ?? all.find((f) => f.path.toLowerCase() === k) ?? all.find((f) => f.node.name.toLowerCase() === k);
      if (!hit) throw new Error(`Không tìm thấy thư mục HTTP "${String(a.folder ?? "")}". Có: ${all.map((f) => f.path).join(", ") || "(trống)"}`);
      let items = R.collectRunItems(hit.node as unknown as { children: import("../apps/http/collections").TreeNode[] });
      if (Array.isArray(a.requests) && a.requests.length) {
        const want = (a.requests as unknown[]).map((x) => String(x).toLowerCase());
        items = items.filter((i) => want.includes(i.id.toLowerCase()) || want.includes(i.name.toLowerCase()));
      }
      if (!items.length) throw new Error("Không có request nào để chạy.");
      const env = pickEnv(undefined);
      const prodWhy = hit.chain.some((f) => f.prod || f.env === "prod") ? `Thư mục "${hit.path}" (PROD)` : env?.kind === "prod" ? `Environment "${env.name}" (PROD)` : null;
      if (prodWhy) guardProd("prod", R.anyWriteish(items), a.allowProdWrite, prodWhy);
      const data = Array.isArray(a.data) && a.data.length
        ? (a.data as unknown[]).map((o) => Object.fromEntries(Object.entries((o ?? {}) as Json).map(([x, v]) => [x, typeof v === "string" ? v : JSON.stringify(v)])))
        : null;
      const { results, summary } = await R.runFolder(
        { items, iterations: Number(a.iterations) || 1, data, delayMs: Number(a.delayMs) || 0, stopOnFail: !!a.stopOnFail, timeoutSecs: Number(a.timeoutSecs) || 60 },
        { send: (req) => invoke("http_send", { req }), onResult: () => {}, shouldStop: () => false },
      );
      return {
        folder: hit.path, ...(env ? { environment: env.name } : {}), summary,
        results: results.map((r) => ({
          request: r.path ? `${r.path} / ${r.name}` : r.name, ...(summary.iterations > 1 ? { iteration: r.iteration } : {}),
          method: r.badge, url: r.url, ...(r.skipped ? { skipped: "websocket" } : { status: r.status, ms: r.timeMs, passed: !R.failed(r) }),
          ...(r.tests.length ? { tests: r.tests } : {}), ...(r.error ? { error: r.error } : {}),
          ...(R.failed(r) && r.respBody ? { responseBody: r.respBody.slice(0, 2000) } : {}),
        })),
      };
    },
  },
  {
    name: "load_test",
    description: "Load test các request trong một thư mục HTTP: `vus` người dùng ảo chạy song song, mỗi người lặp chuỗi request theo thứ tự trong `durationSec` giây (tăng dần trong `rampSec`). Lỗi = lỗi mạng/timeout hoặc mã ≥ 400. Trả tổng + theo request: số lần, % lỗi, avg/p50/p90/p95/p99/max (ms), req/s, lỗi hay gặp, số liệu theo giây. Mặc định không chạy script (scripts=true để chạy pre-request/pm.test). Environment đang chọn trong app. Thư mục hoặc environment PROD → luôn cần allowProdWrite (tạo tải lên PROD).",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Tên / đường dẫn 'A / B' / id thư mục HTTP" },
        requests: { type: "array", items: { type: "string" }, description: "Chỉ các request này (tên hoặc id); bỏ trống = tất cả" },
        vus: { type: "number", description: "Số người dùng ảo (1–200, mặc định 10)" },
        durationSec: { type: "number", description: "Thời gian chạy (giây, mặc định 30, tối đa 600 qua MCP)" },
        rampSec: { type: "number" }, thinkMs: { type: "number" }, scripts: { type: "boolean" },
        data: { type: "array", items: { type: "object" }, description: "Dữ liệu: người dùng ảo thứ n dùng phần tử n % số phần tử" },
        timeoutSecs: { type: "number" }, allowProdWrite: allowProd,
      },
      required: ["folder"],
    },
    run: async (a) => {
      const R = await import("../apps/http/runner");
      const L = await import("../apps/http/loadtest");
      const all = flatFolders(httpTree());
      const k = String(a.folder ?? "").trim().toLowerCase();
      const hit = all.find((f) => f.node.id.toLowerCase() === k) ?? all.find((f) => f.path.toLowerCase() === k) ?? all.find((f) => f.node.name.toLowerCase() === k);
      if (!hit) throw new Error(`Không tìm thấy thư mục HTTP "${String(a.folder ?? "")}". Có: ${all.map((f) => f.path).join(", ") || "(trống)"}`);
      let items = R.collectRunItems(hit.node as unknown as { children: import("../apps/http/collections").TreeNode[] });
      if (Array.isArray(a.requests) && a.requests.length) {
        const want = (a.requests as unknown[]).map((x) => String(x).toLowerCase());
        items = items.filter((i) => want.includes(i.id.toLowerCase()) || want.includes(i.name.toLowerCase()));
      }
      if (!items.length) throw new Error("Không có request nào để chạy.");
      const env = pickEnv(undefined);
      const prodWhy = hit.chain.some((f) => f.prod || f.env === "prod") ? `Thư mục "${hit.path}" (PROD)` : env?.kind === "prod" ? `Environment "${env.name}" (PROD)` : null;
      if (prodWhy) guardProd("prod", true, a.allowProdWrite, prodWhy);
      const data = Array.isArray(a.data) && a.data.length
        ? (a.data as unknown[]).map((o) => Object.fromEntries(Object.entries((o ?? {}) as Json).map(([x, v]) => [x, typeof v === "string" ? v : JSON.stringify(v)])))
        : null;
      const cfg = { vus: Number(a.vus) || 10, durationSec: Math.min(600, Number(a.durationSec) || 30), rampSec: Number(a.rampSec) || 0, thinkMs: Number(a.thinkMs) || 0 };
      const lt = L.createLoadTest({ items, ...cfg, scripts: !!a.scripts, timeoutSecs: Number(a.timeoutSecs) || 30, data }, { send: (req) => invoke("http_send", { req }), shouldStop: () => false });
      const s = await lt.run();
      const secs = Math.max(1, s.elapsedMs / 1000);
      return {
        folder: hit.path, ...(env ? { environment: env.name } : {}), config: { ...cfg, vus: lt.vus },
        total: { requests: s.total.count, rps: +(s.total.count / secs).toFixed(1), errors: s.total.errors, errorRate: s.total.count ? +((s.total.errors / s.total.count) * 100).toFixed(2) : 0, avg: s.total.avg, p50: s.total.p50, p90: s.total.p90, p95: s.total.p95, p99: s.total.p99, max: s.total.max },
        perRequest: s.items.map(({ id: _id, ...x }) => x),
        topErrors: s.topErrors.map(([message, count]) => ({ message, count })),
        perSecond: s.buckets,
      };
    },
  },
  {
    name: "tunnel",
    description: "Quản lý tunnel SSH đã lưu (chạy nền trong Dev Kit): list / start / stop. Dùng khi cần nối tới dịch vụ sau tunnel (vd. DB nội bộ qua cổng local).",
    inputSchema: { type: "object", properties: { action: { type: "string", enum: ["list", "start", "stop"] }, name: { type: "string", description: "Tên hoặc id tunnel (start/stop)" } }, required: ["action"] },
    run: async ({ action, name }) => {
      const live = await invoke<{ id: string; status: string; msg: string }[]>("tunnel_bg_list").catch(() => []);
      if (action === "list") return tunnels().map((t) => ({ name: t.name, id: t.id, localPort: t.localPort, status: live.find((x) => x.id === t.id)?.status ?? "stopped" }));
      const t = pick(tunnels(), name, "tunnel");
      if (action === "stop") {
        await invoke("tunnel_bg_stop", { id: t.id });
        return { name: t.name, status: "stopped" };
      }
      await invoke("tunnel_bg_start", { cfg: { id: t.id, name: t.name, host: t.host, port: t.port, user: t.user, keyPath: t.keyPath, kind: t.kind, localPort: t.localPort, remoteHost: t.remoteHost, remotePort: t.remotePort } });
      // Chờ tối đa 15s tới khi chạy / lỗi.
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const st = (await invoke<{ id: string; status: string; msg: string }[]>("tunnel_bg_list").catch(() => [])).find((x) => x.id === t.id);
        if (st && st.status !== "starting") return { name: t.name, status: st.status, message: st.msg || undefined, localPort: t.localPort };
      }
      return { name: t.name, status: "starting", localPort: t.localPort };
    },
  },
];

/** Danh sách công cụ theo định dạng MCP `tools/list`. */
export const toolList = () => TOOLS.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, ...(annotations ? { annotations } : {}) }));

/** Chạy một công cụ → MCP CallToolResult. */
export async function callTool(name: string, args: Json) {
  const t = TOOLS.find((x) => x.name === name);
  if (!t) return { content: [{ type: "text", text: `Không có công cụ ${name}` }], isError: true };
  try {
    const v = await t.run(args ?? {});
    return { content: [{ type: "text", text: text(v) }] };
  } catch (e) {
    return { content: [{ type: "text", text: errText(e) }], isError: true };
  }
}
