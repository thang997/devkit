/**
 * Dò lỗi cho ô soạn Body (JSON) và Script (JS) của app HTTP — thuần, không phụ thuộc CodeMirror (test `codeLint.test.ts`).
 * Trả vị trí [from, to) trong văn bản + thông báo để CodeField gạch đỏ đúng chỗ.
 */
export interface CodeIssue { from: number; to: number; message: string }

const VAR_RE = /\{\{\s*[\w.$-]+\s*\}\}/g;

/** Vị trí đầu dòng `line` (1-based) và cuối dòng đó. */
function lineRange(text: string, line: number): [number, number] {
  let start = 0;
  for (let l = 1; l < line; l++) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) break;
    start = nl + 1;
  }
  const end = text.indexOf("\n", start);
  return [start, end < 0 ? text.length : end];
}

/**
 * Lỗi JSON của body: chỉ kiểm khi body trông như JSON (bắt đầu `{` / `[`). `{{biến}}` được thay bằng số cùng độ dài trước
 * khi parse (`"a": {{n}}` vẫn hợp lệ, trong chuỗi cũng không sao). Vị trí lấy từ thông báo của JSON.parse
 * ("at position N" hoặc "line L column C"); không có → cuối văn bản.
 */
export function jsonIssue(text: string): CodeIssue | null {
  const t = text.trimStart();
  if (!t || (t[0] !== "{" && t[0] !== "[")) return null;
  const masked = text.replace(VAR_RE, (m) => "0" + " ".repeat(m.length - 1));
  try {
    JSON.parse(masked);
    return null;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    let pos = text.length;
    const p = /position (\d+)/.exec(msg);
    const lc = /line (\d+) column (\d+)/.exec(msg);
    if (p) pos = Number(p[1]);
    else if (lc) pos = lineRange(text, Number(lc[1]))[0] + Number(lc[2]) - 1;
    pos = Math.max(0, Math.min(pos, text.length));
    // Gạch ít nhất một ký tự; lỗi ở cuối văn bản → gạch ký tự cuối.
    const from = pos >= text.length ? Math.max(0, text.length - 1) : pos;
    const clean = msg.replace(/^JSON\.parse: /, "").replace(/ in JSON at position \d+.*$/, "").replace(/\s*\(line \d+ column \d+\)$/, "");
    return { from, to: Math.min(text.length, from + 1), message: clean };
  }
}

/** Lỗi cú pháp script (thông báo của máy QuickJS, kèm "(line n)") → gạch cả dòng đó (bỏ khoảng trắng đầu). */
export function scriptIssue(text: string, err: string | null): CodeIssue | null {
  if (!err) return null;
  const m = /\(line (\d+)\)/.exec(err);
  const line = m ? Number(m[1]) : text.split("\n").length;
  const [s, e] = lineRange(text, line);
  let from = s;
  while (from < e && /\s/.test(text[from])) from++;
  if (from >= e) from = s;
  return { from, to: Math.max(e, from), message: err.replace(/\s*\(line \d+\)/, "") };
}
