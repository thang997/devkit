/**
 * Công cụ MCP của DevStation (chạy trong cửa sổ ẨN `mcp`, xem src-tauri/src/mcp.rs).
 * Dùng kết nối ĐÃ LƯU của các app (đọc thẳng localStorage — cùng origin) + mật khẩu trong keyring, gọi lệnh Tauri
 * của từng app (cửa sổ `mcp` được cấp quyền db/redis/ssh/http — perms.rs).
 *
 * An toàn: kết nối / host / thư mục HTTP gắn PROD → lệnh GHI bị chặn trừ khi agent truyền `allowProdWrite: true`
 * (mô tả công cụ dặn chỉ làm khi người dùng yêu cầu rõ). Không bao giờ trả mật khẩu.
 */
import { invoke } from "@tauri-apps/api/core";
import { cmdKind } from "../apps/ssh/cmdKind";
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
interface ReqNode { kind: "req"; id: string; name: string; req: { method: string; url: string; headers: Header[]; body: string; insecure: boolean; auth?: { type: string; token: string; username: string; password: string; key: string; value: string } } }
interface FolderNode { kind: "folder"; id: string; name: string; children: (ReqNode | FolderNode)[]; prod?: boolean; env?: string }

const dbConns = () => ls<DbConn[]>("devstation.db.connections", []);
const redisConns = () => ls<RedisConn[]>("devstation.redis.connections", []);
const hosts = () => ls<Host[]>("devstation.ssh.hosts", []);
const tunnels = () => ls<Tunnel[]>("devstation.ssh.tunnels", []);
const httpTree = () => ls<(ReqNode | FolderNode)[]>("devstation.http.collections", []);
const httpVars = () => ls<Record<string, string>>("devstation.http.vars", {});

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

function flatReqs(nodes: (ReqNode | FolderNode)[], path: string[] = [], prod = false): { node: ReqNode; path: string; prod: boolean }[] {
  const out: { node: ReqNode; path: string; prod: boolean }[] = [];
  for (const n of nodes) {
    if (n.kind === "req") out.push({ node: n, path: [...path, n.name].join(" / "), prod });
    else out.push(...flatReqs(n.children ?? [], [...path, n.name], prod || n.env === "prod" || !!n.prod));
  }
  return out;
}

const subst = (s: string, vars: Record<string, string>) => s.replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (m, k) => (k in vars ? vars[k] : m));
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
      if (k === "all" || k === "http") out.http = flatReqs(httpTree()).map((r) => ({ name: r.path, id: r.node.id, method: r.node.req.method, url: r.node.req.url, prod: r.prod }));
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
    description: "Gửi request HTTP từ máy người dùng (không CORS, vào được mạng nội bộ/VPN). Truyền `saved` (tên/id request đã lưu trong app HTTP — dùng biến {{var}} của app) hoặc method+url. Có thể ghi đè url/headers/body. Request trong thư mục PROD với method ghi (POST/PUT/PATCH/DELETE) cần allowProdWrite.",
    inputSchema: {
      type: "object",
      properties: {
        saved: { type: "string", description: "Tên (đường dẫn 'Thư mục / Tên') hoặc id request đã lưu" },
        method: { type: "string" }, url: { type: "string" },
        headers: { type: "object", additionalProperties: { type: "string" } },
        body: { type: "string" }, insecure: { type: "boolean", description: "Bỏ kiểm tra chứng chỉ TLS" },
        timeoutSecs: { type: "number" }, allowProdWrite: allowProd,
      },
    },
    run: async ({ saved, method, url, headers, body, insecure, timeoutSecs, allowProdWrite }) => {
      const vars = httpVars();
      let m = String(method ?? "GET").toUpperCase();
      let u = url ? String(url) : "";
      let hs: { name: string; value: string }[] = [];
      let b = body != null ? String(body) : "";
      let ins = !!insecure;
      let prod = false;
      if (saved) {
        const all = flatReqs(httpTree());
        const k = String(saved).trim().toLowerCase();
        const hit = all.find((r) => r.node.id.toLowerCase() === k) ?? all.find((r) => r.path.toLowerCase() === k) ?? all.find((r) => r.node.name.toLowerCase() === k);
        if (!hit) throw new Error(`Không tìm thấy request "${String(saved)}". Có: ${all.map((r) => r.path).join(", ")}`);
        const q = hit.node.req;
        prod = hit.prod;
        if (!method) m = q.method.toUpperCase();
        if (!url) u = q.url;
        if (body == null) b = q.body ?? "";
        if (insecure == null) ins = !!q.insecure;
        hs = (q.headers ?? []).filter((x) => x.on && x.name.trim()).map((x) => ({ name: x.name, value: x.value }));
        const a = q.auth;
        if (a?.type === "bearer" && a.token.trim()) hs.push({ name: "Authorization", value: `Bearer ${subst(a.token, vars)}` });
        if (a?.type === "basic") hs.push({ name: "Authorization", value: `Basic ${b64(`${subst(a.username, vars)}:${subst(a.password, vars)}`)}` });
        if (a?.type === "apikey" && a.key.trim()) hs.push({ name: subst(a.key, vars), value: subst(a.value, vars) });
      }
      if (!u) throw new Error("Thiếu url (hoặc saved)");
      for (const [k, v] of Object.entries((headers as Record<string, string>) ?? {})) {
        hs = hs.filter((x) => x.name.toLowerCase() !== k.toLowerCase());
        hs.push({ name: k, value: String(v) });
      }
      guardProd(prod ? "prod" : "dev", !["GET", "HEAD", "OPTIONS"].includes(m), allowProdWrite, "Request (thư mục PROD)");
      return invoke("http_send", {
        req: { method: m, url: subst(u, vars), headers: hs.map((x) => ({ name: subst(x.name, vars), value: subst(x.value, vars) })), body: b ? subst(b, vars) : null, insecure: ins, timeoutSecs: Number(timeoutSecs) || 60 },
      });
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
