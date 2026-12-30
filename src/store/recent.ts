import type { AppId, Tab } from "../apps/types";

/**
 * "Gần đây" của launcher (Ctrl+Space): tab người dùng mở gần đây ở MỌI cửa sổ (localStorage `devkit.recent`,
 * mới nhất trước, bỏ trùng theo `recentKey`, tối đa `RECENT_MAX`). Ghi ở `openTab` (store/workbench.ts); mở lại ở
 * src/shell/recentOpen.ts. Đồng bộ giữa cửa sổ qua sự kiện `storage`. Phần thuần (`recentKey`/`toRecent`/`pushRecent`) có test.
 */
export interface RecentItem {
  /** Khoá bỏ trùng: app + thứ định danh nội dung (request đã lưu, đường dẫn, kết nối, host…). */
  key: string;
  appId: AppId;
  /** id tab lúc mở — mở lại mà tab còn thì chuyển sang. */
  id: string;
  title: string;
  payload: Record<string, unknown>;
  danger?: boolean;
  label?: string;
  badge?: Tab["badge"];
  ts: number;
}

export const RECENT_KEY = "devkit.recent";
export const RECENT_MAX = 15;
/** App không ghi: Editor (đóng tab = xoá nội dung, có File gần đây riêng), Settings (không có tab nội dung). */
const SKIP_APPS: AppId[] = ["editor", "settings"];
/** Payload lớn hơn thế không ghi (tránh phình localStorage). */
const MAX_PAYLOAD = 32_000;

/** Khoá bỏ trùng của một tab: cùng request / file / kết nối / host → một mục. */
export function recentKey(tab: Pick<Tab, "appId" | "id" | "payload">): string {
  const p = tab.payload ?? {};
  const s = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
  const pick =
    s(p.savedId) ||
    (s(p.mockFolder) && `mock:${s(p.mockFolder)}`) ||
    (s(p.runFolder) && `run:${s(p.runFolder)}`) ||
    s(p.path) ||
    s(p.connId) ||
    s(p.tool) ||
    (s(p.hostId) && `${s(p.hostId)}|${s(p.container)}`);
  return `${tab.appId}:${pick || tab.id}`;
}

/** Tab → mục "gần đây"; null nếu không đáng/không thể ghi (tab nháp, payload không tuần tự hoá được…). */
export function toRecent(tab: Tab, now = Date.now()): RecentItem | null {
  if (SKIP_APPS.includes(tab.appId)) return null;
  if (tab.appId === "http" && tab.id.startsWith("http:new-")) return null; // request nháp chưa lưu
  if (tab.appId === "pdf" && !tab.payload?.path) return null; // PDF không có đường dẫn (mở từ bộ nhớ)
  let payload = tab.payload ?? {};
  // Tools: KHÔNG lưu dữ liệu đã dán (JWT, key…) — chỉ nhớ đang mở tool nào.
  if (tab.appId === "tools") payload = { ...payload, input: "" };
  let json: string;
  try { json = JSON.stringify(payload); } catch { return null; }
  if (!json || json.length > MAX_PAYLOAD) return null;
  // SSH đánh số "#2" cho tab thứ hai cùng host — tên gần đây bỏ số.
  const title = tab.appId === "ssh" ? tab.title.replace(/ #\d+$/, "") : tab.title;
  return {
    key: recentKey(tab),
    appId: tab.appId,
    id: tab.id,
    title,
    payload: JSON.parse(json),
    ...(tab.danger ? { danger: true } : {}),
    ...(tab.label ? { label: tab.label } : {}),
    ...(tab.badge ? { badge: tab.badge } : {}),
    ts: now,
  };
}

/** Thêm lên đầu, bỏ mục cùng khoá, cắt còn `max`. Thuần. */
export function pushRecent(list: RecentItem[], item: RecentItem, max = RECENT_MAX): RecentItem[] {
  return [item, ...list.filter((r) => r.key !== item.key)].slice(0, max);
}

function read(): RecentItem[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((r) => r && typeof r.key === "string" && typeof r.appId === "string") : [];
  } catch {
    return [];
  }
}

let snap: RecentItem[] = read();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
function write(list: RecentItem[]) {
  snap = list;
  try { globalThis.localStorage?.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* hết chỗ / riêng tư — chỉ mất ghi nhớ */ }
  emit();
}

export const getRecent = () => snap;
export function subscribeRecent(fn: () => void) {
  subs.add(fn);
  return () => { subs.delete(fn); };
}
/** Ghi tab vừa mở (gọi từ `openTab`). */
export function recordRecent(tab: Tab) {
  const item = toRecent(tab);
  if (!item) return;
  const top = snap[0];
  // Mục đang đứng đầu, cùng tên → khỏi ghi lại (openTab cũng được gọi khi chỉ chuyển sang tab đã mở).
  if (top && top.key === item.key && top.title === item.title) return;
  write(pushRecent(snap, item));
}
export const removeRecent = (key: string) => write(snap.filter((r) => r.key !== key));
export const clearRecent = () => write([]);

// Cửa sổ khác ghi → nạp lại.
if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== RECENT_KEY && e.key !== null) return;
    snap = read();
    emit();
  });
}
