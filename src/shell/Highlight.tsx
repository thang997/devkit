import { memo, type ReactNode } from "react";

/** Bỏ dấu tiếng Việt + chữ thường — dùng chung cho ô tìm ("tien ich" khớp "Tiện ích"). */
export const fold = (s: string) =>
  s.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D").toLowerCase();

/**
 * Các đoạn [bắt đầu, kết thúc) trong `text` khớp một trong các từ của `q` (so sau khi bỏ dấu, không phân biệt hoa thường).
 * Ánh xạ từng ký tự gốc → phần đã bỏ dấu để vị trí tô đúng trên chữ có dấu. Thuần — có test.
 */
export function matchRanges(text: string, q: string): [number, number][] {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length || !text) return [];
  let folded = "";
  const owner: number[] = []; // vị trí ký tự gốc của từng ký tự đã bỏ dấu
  for (let i = 0; i < text.length; i++) {
    const f = fold(text[i]);
    for (let k = 0; k < f.length; k++) owner.push(i);
    folded += f;
  }
  const hit = new Array<boolean>(text.length).fill(false);
  for (const w of words) {
    for (let at = folded.indexOf(w); at >= 0; at = folded.indexOf(w, at + 1)) {
      for (let k = at; k < at + w.length; k++) hit[owner[k]] = true;
    }
  }
  const out: [number, number][] = [];
  for (let i = 0; i < text.length; i++) {
    if (!hit[i]) continue;
    const s = i;
    while (i < text.length && hit[i]) i++;
    out.push([s, i]);
  }
  return out;
}

/** Chữ có tô phần khớp ô tìm (`<mark class="hl">`). `q` rỗng → chữ thường. */
export const Hl = memo(function Hl({ text, q }: { text: string; q?: string }) {
  const ranges = q ? matchRanges(text, q) : [];
  if (!ranges.length) return <>{text}</>;
  const parts: ReactNode[] = [];
  let last = 0;
  for (const [s, e] of ranges) {
    if (s > last) parts.push(text.slice(last, s));
    parts.push(<mark key={s} className="hl">{text.slice(s, e)}</mark>);
    last = e;
  }
  if (last < text.length) parts.push(text.slice(last));
  return <>{parts}</>;
});
