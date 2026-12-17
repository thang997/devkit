/** Logic thuần của ô tìm key Redis (có test ở keyFilter.test.ts). */

const GLOB = /[*?[\]]/;

/** Ô tìm → pattern cho SCAN MATCH: trống → `*`; có ký tự glob → giữ nguyên; chữ thường → `*chữ*`. */
export function scanPattern(q: string): string {
  const s = q.trim();
  if (!s) return "*";
  if (GLOB.test(s)) return s;
  // Escape ký tự `\` để SCAN không hiểu nhầm.
  return `*${s.replace(/\\/g, "\\\\")}*`;
}

/** Glob Redis (`*`, `?`, `[abc]`, `\x`) → RegExp khớp cả chuỗi. */
export function globToRegExp(glob: string, flags = ""): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") re += ".*";
    else if (c === "?") re += ".";
    else if (c === "\\" && i + 1 < glob.length) re += escapeRe(glob[++i]);
    else if (c === "[") {
      const end = glob.indexOf("]", i + 1);
      if (end < 0) { re += "\\["; continue; }
      let body = glob.slice(i + 1, end);
      if (body.startsWith("^")) body = "^" + body.slice(1).replace(/[\\\]]/g, "\\$&");
      else body = body.replace(/[\\\]^]/g, "\\$&");
      re += `[${body}]`;
      i = end;
    } else re += escapeRe(c);
  }
  return new RegExp(`^${re}$`, flags);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/** Hàm lọc key đã tải khi gõ: có glob → khớp glob (không phân biệt hoa thường); chữ thường → chứa chuỗi. */
export function keyMatcher(q: string): ((key: string) => boolean) | null {
  const s = q.trim();
  if (!s || s === "*") return null;
  if (GLOB.test(s)) {
    let re: RegExp;
    try { re = globToRegExp(s, "i"); } catch { return null; }
    return (k) => re.test(k);
  }
  const low = s.toLowerCase();
  return (k) => k.toLowerCase().includes(low);
}

/** Nhãn ngắn của kiểu key cho cây (ReJSON-RL → json). */
export function kindLabel(kind: string): string {
  if (kind === "string") return "str";
  if (kind === "ReJSON-RL") return "json";
  return kind;
}

/** Kiểu để lọc / tô màu: ReJSON-RL gộp thành json. */
export const kindKey = (kind: string) => (kind === "ReJSON-RL" ? "json" : kind);

/** TTL gọn cho hàng key (ms): -1 → ∞, -2 → —. */
export function shortTtl(ms: number): string {
  if (ms === -1) return "∞";
  if (ms < 0) return "—";
  const s = Math.floor(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

/** Byte → chuỗi ngắn (412 B, 1.2 KB…). */
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/** Ô nhập TTL ("90", "15m", "2h", "1d") → giây; null = không hợp lệ. */
export function parseTtl(input: string): number | null {
  const m = /^\s*(\d+)\s*([smhd]?)\s*$/i.exec(input);
  if (!m) return null;
  const n = Number(m[1]);
  const mul = { "": 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase() as "" | "s" | "m" | "h" | "d"];
  const v = n * mul;
  return v > 0 ? v : null;
}
