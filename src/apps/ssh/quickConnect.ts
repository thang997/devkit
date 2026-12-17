/** Ô kết nối nhanh ở đầu sidebar SSH: tách `user@host[:port]` / `ssh user@host -p 22` thành đích kết nối.
 *  Thuần (không React, không Tauri) → có test `quickConnect.test.ts`. */

export interface QuickTarget {
  user: string;
  host: string;
  port: number;
  /** `-i <file>` nếu người dùng gõ kèm. */
  keyPath: string;
}

/** Host hợp lệ: không rỗng, không bắt đầu bằng `-` (chống `-oProxyCommand=…`), không khoảng trắng / ký tự lạ. */
const HOST_RE = /^(?!-)[A-Za-z0-9._:%-]+$/;
const USER_RE = /^(?!-)[A-Za-z0-9._@\\$-]+$/;

/** Tách dòng lệnh theo khoảng trắng, giữ nguyên phần trong nháy đơn/kép (đường dẫn key có dấu cách). */
function tokens(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}

function parsePort(s: string): number | null {
  if (!/^\d{1,5}$/.test(s)) return null;
  const n = Number(s);
  return n >= 1 && n <= 65535 ? n : null;
}

/** `user@host`, `user@host:port`, `user@[::1]:22` → phần đích; sai → null. */
function parseDest(d: string): { user: string; host: string; port: number | null } | null {
  const at = d.lastIndexOf("@");
  if (at <= 0 || at === d.length - 1) return null;
  const user = d.slice(0, at);
  let rest = d.slice(at + 1);
  let port: number | null = null;
  if (rest.startsWith("[")) {
    // IPv6 trong ngoặc vuông, có thể kèm :port.
    const end = rest.indexOf("]");
    if (end < 0) return null;
    const after = rest.slice(end + 1);
    if (after) {
      if (!after.startsWith(":")) return null;
      port = parsePort(after.slice(1));
      if (port == null) return null;
    }
    rest = rest.slice(1, end);
  } else {
    const parts = rest.split(":");
    if (parts.length === 2) {
      port = parsePort(parts[1]);
      if (port == null) return null;
      rest = parts[0];
    } else if (parts.length > 2) {
      // IPv6 trần không ngoặc (không kèm cổng được).
    }
  }
  if (!USER_RE.test(user) || !HOST_RE.test(rest)) return null;
  return { user, host: rest, port };
}

/** Phân tích chuỗi người dùng gõ. Trả null nếu không phải lệnh kết nối (khi đó ô hoạt động như ô lọc host). */
export function parseQuickConnect(input: string): QuickTarget | null {
  const toks = tokens(input.trim());
  if (!toks.length) return null;
  if (toks[0] === "ssh" || toks[0] === "ssh.exe") toks.shift();
  let dest: string | null = null;
  let port: number | null = null;
  let user: string | null = null;
  let keyPath = "";
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t === "-p" || t === "-l" || t === "-i") {
      const v = toks[++i];
      if (v == null) return null;
      if (t === "-p") { port = parsePort(v); if (port == null) return null; }
      else if (t === "-l") user = v;
      else keyPath = v;
    } else if (/^-p\d+$/.test(t)) {
      port = parsePort(t.slice(2));
      if (port == null) return null;
    } else if (t.startsWith("-")) {
      return null; // tuỳ chọn khác của ssh — không hỗ trợ ở ô nhanh
    } else if (dest == null) {
      dest = t;
    } else {
      return null; // lệnh chạy từ xa / thừa đối số
    }
  }
  if (!dest) return null;
  let d = parseDest(dest);
  if (!d && user && USER_RE.test(user)) d = parseDest(`${user}@${dest}`);
  if (!d) return null;
  return { user: d.user, host: d.host, port: port ?? d.port ?? 22, keyPath };
}

/** Khoá ổn định của một đích (dùng cho host tạm + danh sách gần đây). */
export const targetKey = (t: { user: string; host: string; port: number }) => `${t.user}@${t.host}:${t.port}`;
