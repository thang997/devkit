/** Lưu biến từ response KHÔNG cần script: mỗi request có bảng quy tắc "tên biến ← nguồn", chạy sau mỗi lần gửi. */

export type ExtractFrom = "json" | "header" | "status";

export interface ExtractRule {
  on: boolean;
  /** Tên biến (dùng lại bằng {{tên}}). */
  name: string;
  from: ExtractFrom;
  /** JSON: đường dẫn `data.token`, `items[0].id`, `$.a.b`; header: tên header; status: bỏ qua. */
  path: string;
  /** Lưu vào biến chung 🔑, biến của thư mục chứa request, hay environment đang chọn. */
  scope: "global" | "folder" | "env";
}

export const newRule = (): ExtractRule => ({ on: true, name: "", from: "json", path: "", scope: "global" });

/** Chuẩn hoá dữ liệu lưu cũ / lạ thành danh sách quy tắc hợp lệ. */
export function asRules(v: unknown): ExtractRule[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
    .map((r) => ({
      on: r.on !== false,
      name: typeof r.name === "string" ? r.name : "",
      from: r.from === "header" || r.from === "status" ? r.from : "json",
      path: typeof r.path === "string" ? r.path : "",
      scope: r.scope === "folder" || r.scope === "env" ? r.scope : "global",
    }));
}

/** Tách đường dẫn JSON: `$.a.b[0]["x y"].c` → ["a","b","0","x y","c"]. */
export function splitPath(path: string): string[] {
  const out: string[] = [];
  const re = /\[\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|(-?\d+))\s*\]|([^.[\]]+)/g;
  const p = path.trim().replace(/^\$\.?/, "");
  let m: RegExpExecArray | null;
  while ((m = re.exec(p))) out.push(m[1] !== undefined ? m[1].replace(/\\(.)/g, "$1") : m[2] ?? m[3] ?? m[4].trim());
  return out.filter((s) => s !== "");
}

/** Lấy giá trị theo đường dẫn; thiếu → undefined. Chỉ số âm đếm từ cuối mảng. */
export function getPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const key of splitPath(path)) {
    if (cur === null || cur === undefined) return undefined;
    if (Array.isArray(cur)) {
      const i = Number(key);
      if (!Number.isInteger(i)) return undefined;
      cur = cur[i < 0 ? cur.length + i : i];
    } else if (typeof cur === "object") {
      if (!Object.prototype.hasOwnProperty.call(cur, key)) return undefined;
      cur = (cur as Record<string, unknown>)[key];
    } else return undefined;
  }
  return cur;
}

export interface RespLike {
  status: number;
  headers: [string, string][];
  body: string;
}

/** Giá trị của một quy tắc từ response (chuỗi giữ nguyên, số/bool/object → JSON); không lấy được → undefined. */
export function extractValue(rule: ExtractRule, resp: RespLike, json?: { v: unknown; ok: boolean }): string | undefined {
  if (rule.from === "status") return String(resp.status);
  if (rule.from === "header") {
    const want = rule.path.trim().toLowerCase();
    const vals = resp.headers.filter(([k]) => k.toLowerCase() === want).map(([, v]) => v);
    return vals.length ? vals.join(", ") : undefined;
  }
  let parsed = json;
  if (!parsed) { try { parsed = { v: JSON.parse(resp.body), ok: true }; } catch { parsed = { v: undefined, ok: false }; } }
  if (!parsed.ok) return undefined;
  const v = rule.path.trim() ? getPath(parsed.v, rule.path) : parsed.v;
  if (v === undefined) return undefined;
  return typeof v === "string" ? v : JSON.stringify(v);
}

/** Chạy mọi quy tắc đang bật; trả các cặp lấy được + tên biến không lấy được. Ghi biến do nơi gọi làm. */
export function runRules(rules: ExtractRule[], resp: RespLike): { got: { rule: ExtractRule; value: string }[]; missing: string[] } {
  const active = rules.filter((r) => r.on && r.name.trim());
  let json: { v: unknown; ok: boolean } | undefined;
  if (active.some((r) => r.from === "json")) {
    try { json = { v: JSON.parse(resp.body), ok: true }; } catch { json = { v: undefined, ok: false }; }
  }
  const got: { rule: ExtractRule; value: string }[] = [];
  const missing: string[] = [];
  for (const r of active) {
    const value = extractValue(r, resp, json);
    if (value === undefined) missing.push(r.name.trim());
    else got.push({ rule: r, value });
  }
  return { got, missing };
}

/** Tên biến gợi ý từ đường dẫn JSON: khoá cuối không phải chỉ số (`data.accessToken` → accessToken, `items[0]` → items). */
export function suggestVarName(path: string): string {
  const segs = splitPath(path).filter((x) => !/^-?\d+$/.test(x));
  const last = segs[segs.length - 1] ?? "";
  return /^[\w.$-]+$/.test(last) ? last : last.replace(/[^\w.$-]+/g, "_").replace(/^_+|_+$/g, "") || "value";
}
