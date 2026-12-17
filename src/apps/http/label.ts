/**
 * Chữ ngắn trên thanh tab request: đoạn cuối đường dẫn URL (`https://a.com/api/Auth/Token?x=1` → `…/Auth/Token`).
 * Không cần URL hợp lệ (`{{baseUrl}}/users/{id}` vẫn được). Rỗng → "" (tab dùng tên request).
 */
export function shortPath(url: string, keep = 2): string {
  const u = url.trim();
  if (!u) return "";
  const noScheme = u.replace(/^[a-z][\w+.-]*:\/\//i, "");
  const path = noScheme.split(/[?#]/)[0];
  const segs = path.split("/").slice(1).filter(Boolean); // bỏ host (hoặc {{baseUrl}})
  if (!segs.length) return path || u;
  if (segs.length <= keep) return `/${segs.join("/")}`;
  return `…/${segs.slice(-keep).join("/")}`;
}
