// Nhiều tab query trong một phiên kết nối (kiểu Navicat/DBeaver): mỗi tab một ô SQL + kết quả riêng.
// Danh sách tab + nội dung SQL lưu localStorage theo kết nối (`devstation.db.qtabs.<connId>`), mở lại tab kết nối là có lại.

export interface QTab {
  id: string;
  /** Nhãn tab (đổi tên bằng double-click / F2). */
  name: string;
  sql: string;
  /** Tên query đã lưu (Queries) đang mở trong tab — Ctrl+S lưu đè vào đúng query này. */
  saved?: string;
}
export interface QTabsState { tabs: QTab[]; active: string }

const key = (connId: string) => `devstation.db.qtabs.${connId}`;
export const newQTabId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** Tên tab mới: `<base> N` với N = lớn nhất đang có + 1 (đóng tab giữa không làm trùng số). */
export function nextQueryName(tabs: { name: string }[], base: string): string {
  const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} (\\d+)$`);
  let max = 0;
  for (const t of tabs) {
    const m = re.exec(t.name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `${base} ${max + 1}`;
}

/** Đọc + kiểm dữ liệu đã lưu; hỏng/trống → một tab rỗng. */
export function parseQTabs(raw: string | null, base: string): QTabsState {
  try {
    const v = raw ? JSON.parse(raw) : null;
    const tabs: QTab[] = Array.isArray(v?.tabs)
      ? v.tabs
          .filter((t: unknown): t is QTab => !!t && typeof (t as QTab).id === "string" && typeof (t as QTab).name === "string")
          .map((t: QTab) => ({ id: t.id, name: t.name, sql: typeof t.sql === "string" ? t.sql : "", ...(typeof t.saved === "string" && t.saved ? { saved: t.saved } : {}) }))
      : [];
    if (tabs.length) return { tabs, active: tabs.some((t) => t.id === v.active) ? v.active : tabs[0].id };
  } catch { /* hỏng → tab mới */ }
  const id = newQTabId();
  return { tabs: [{ id, name: `${base} 1`, sql: "" }], active: id };
}

export function loadQTabs(connId: string, base: string): QTabsState {
  let raw: string | null = null;
  try { raw = localStorage.getItem(key(connId)); } catch { /* không có localStorage */ }
  return parseQTabs(raw, base);
}

export function storeQTabs(connId: string, st: QTabsState) {
  try { localStorage.setItem(key(connId), JSON.stringify(st)); } catch { /* hết chỗ */ }
}
