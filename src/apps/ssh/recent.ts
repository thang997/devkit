import { useSyncExternalStore } from "react";

/** Một lần kết nối gần đây (localStorage `devstation.ssh.recent`, mới nhất trước).
 *  `hostId` = host đã lưu; host tạm (ô kết nối nhanh) có `hostId` bắt đầu bằng `adhoc:` và giữ đủ thông tin để mở lại. */
export interface RecentConn {
  hostId: string;
  user: string;
  host: string;
  port: number;
  keyPath: string;
  ts: number;
}

const KEY = "devstation.ssh.recent";
/** Số mục giữ lại (sidebar chỉ hiện vài mục đầu). */
export const RECENT_MAX = 8;

function load(): RecentConn[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.hostId === "string") : [];
  } catch {
    return [];
  }
}

let list: RecentConn[] = load();
const subs = new Set<() => void>();

function commit(next: RecentConn[]) {
  list = next;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* hết chỗ */ }
  subs.forEach((f) => f());
}

/** Thêm vào đầu danh sách (trùng `hostId` thì dời lên đầu), cắt còn RECENT_MAX. Thuần để test. */
export function pushRecent(prev: RecentConn[], item: RecentConn, max = RECENT_MAX): RecentConn[] {
  return [item, ...prev.filter((x) => x.hostId !== item.hostId)].slice(0, max);
}

export function addRecent(item: Omit<RecentConn, "ts">) {
  commit(pushRecent(list, { ...item, ts: Date.now() }));
}

export function removeRecent(hostId: string) {
  commit(list.filter((x) => x.hostId !== hostId));
}

export function clearRecent() {
  commit([]);
}

const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const snapshot = () => list;

export function useRecent(): RecentConn[] {
  return useSyncExternalStore(subscribe, snapshot);
}
