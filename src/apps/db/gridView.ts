// Logic thuần cho lưới kết quả DB: lọc nhanh phía UI, xuất CSV, nhận cột số, nhận giá trị JSON.

type Cell = string | null;

/** Lọc nhanh các dòng đã tải: trả chỉ số dòng (theo mảng gốc) có ô chứa `q` (không phân biệt hoa thường,
 *  gõ "null" khớp ô NULL). Ô lọc trống → null (= không lọc, giữ nguyên mọi dòng). */
export function filterRowIdx(rows: Cell[][], q: string): number[] | null {
  const s = q.trim().toLowerCase();
  if (!s) return null;
  const nullHit = "null".includes(s);
  const out: number[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    for (let j = 0; j < r.length; j++) {
      const v = r[j];
      if (v === null ? nullHit : v.toLowerCase().includes(s)) { out.push(i); break; }
    }
  }
  return out;
}

/** Một ô CSV (RFC 4180): bọc nháy khi có dấu phẩy / nháy kép / xuống dòng / khoảng trắng đầu-cuối; NULL = rỗng. */
export function csvField(v: Cell): string {
  if (v === null) return "";
  return /[",\r\n]|^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

/** Bảng → CSV (dòng tiêu đề + dữ liệu, xuống dòng CRLF như Excel). */
export function toCsv(columns: string[], rows: Cell[][]): string {
  const lines = [columns.map(csvField).join(",")];
  for (const r of rows) lines.push(r.map(csvField).join(","));
  return lines.join("\r\n") + "\r\n";
}

const NUM_RE = /^[-+]?(\d+(\.\d*)?|\.\d+)([eE][-+]?\d+)?$/;

/** "1"/"0" theo từng cột: cột số (mọi ô khác NULL trong ≤`scan` dòng đầu là số, có ít nhất một ô) → căn phải. */
export function numericMask(columns: string[], rows: Cell[][], scan = 2000): string {
  const n = columns.length;
  const seen = new Array<boolean>(n).fill(false);
  const bad = new Array<boolean>(n).fill(false);
  const lim = Math.min(rows.length, scan);
  for (let i = 0; i < lim; i++) {
    const r = rows[i];
    for (let j = 0; j < n; j++) {
      if (bad[j]) continue;
      const v = r[j];
      if (v === null || v === undefined) continue;
      if (NUM_RE.test(v)) seen[j] = true; else bad[j] = true;
    }
  }
  return seen.map((s, j) => (s && !bad[j] ? "1" : "0")).join("");
}

/** Giá trị ô là JSON object/mảng → trả giá trị đã parse (để vẽ JsonTree), không thì undefined. */
export function parseJsonCell(v: Cell): unknown {
  if (v === null) return undefined;
  const s = v.trim();
  if (s.length < 2 || !((s[0] === "{" && s.endsWith("}")) || (s[0] === "[" && s.endsWith("]")))) return undefined;
  try { return JSON.parse(s); } catch { return undefined; }
}
