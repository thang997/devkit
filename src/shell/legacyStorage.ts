/**
 * Tên nội bộ cũ "DevStation" (≤ 0.9.10): khoá localStorage `devstation.*` → `devkit.*`.
 * Gọi ở `main.tsx` trước lần render đầu (origin dev `localhost:1430` còn khoá cũ) và khi nhập file cấu hình cũ.
 */
const OLD = "devstation.";
const NEW = "devkit.";

/** Khoá cũ → khoá mới; khoá khác giữ nguyên. */
export const legacyKey = (k: string) => (k.startsWith(OLD) ? NEW + k.slice(OLD.length) : k);

/** Chuyển các khoá `devstation.*` còn trong localStorage (khoá mới đã có thì giữ khoá mới), rồi xoá khoá cũ. */
export function migrateLegacyStorage() {
  const old: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k?.startsWith(OLD)) old.push(k);
  }
  for (const k of old) {
    const nk = legacyKey(k);
    if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k) ?? "");
    localStorage.removeItem(k);
  }
}

// Chạy ngay khi module được nạp: `main.tsx` import file này ĐẦU TIÊN, trước các store đọc localStorage lúc nạp module.
if (typeof localStorage !== "undefined") migrateLegacyStorage();
