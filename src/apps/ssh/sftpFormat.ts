/** Định dạng cho panel SFTP (thuần → test `sftpFormat.test.ts`). */

/** Rust (`sftp.rs parse_ls`) trả mtime dạng `yyyy/mm/dd HH:MM` → Date (giờ địa phương); dạng lạ → null. */
export function parseMtime(s: string): Date | null {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2}) (\d{1,2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  return Number.isNaN(d.getTime()) ? null : d;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Ngày giờ sửa đổi theo ngôn ngữ: vi → `dd/MM/yyyy HH:mm`; ngôn ngữ khác → theo Intl (24 giờ). Không parse được → giữ chuỗi gốc. */
export function fmtMtime(s: string, lang: string): string {
  const d = parseMtime(s);
  if (!d) return s;
  if (lang === "vi") return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return new Intl.DateTimeFormat(lang, { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
}

/** Các đoạn breadcrumb của đường dẫn tuyệt đối: `/home/deploy` → [{name:"/",path:"/"},{name:"home",path:"/home"},{name:"deploy",path:"/home/deploy"}]. */
export function crumbs(path: string): { name: string; path: string }[] {
  const out = [{ name: "/", path: "/" }];
  let acc = "";
  for (const seg of path.split("/")) {
    if (!seg) continue;
    acc += `/${seg}`;
    out.push({ name: seg, path: acc });
  }
  return out;
}

/** Lọc theo tên (không phân biệt hoa thường; nhiều từ = phải khớp đủ). */
export function matchName(name: string, q: string): boolean {
  const ql = q.trim().toLowerCase();
  if (!ql) return true;
  const n = name.toLowerCase();
  return ql.split(/\s+/).every((w) => n.includes(w));
}
