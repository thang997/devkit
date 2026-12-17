import { useSyncExternalStore } from "react";

/** Lệnh nhanh (snippet) dưới terminal SSH — dùng chung mọi host, localStorage `devstation.ssh.snippets`. */
export interface Snippet {
  id: string;
  /** Nhãn hiển thị trên chip (trống = hiện chính lệnh). */
  label: string;
  cmd: string;
}

const KEY = "devstation.ssh.snippets";

function load(): Snippet[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((x) => x && typeof x.cmd === "string") : [];
  } catch {
    return [];
  }
}

let list: Snippet[] = load();
const subs = new Set<() => void>();

function commit(next: Snippet[]) {
  list = next;
  try { localStorage.setItem(KEY, JSON.stringify(list)); } catch { /* hết chỗ */ }
  subs.forEach((f) => f());
}

export function saveSnippet(s: Snippet) {
  const i = list.findIndex((x) => x.id === s.id);
  commit(i >= 0 ? list.map((x) => (x.id === s.id ? s : x)) : [...list, s]);
}

export function removeSnippet(id: string) {
  commit(list.filter((x) => x.id !== id));
}

/** Dời snippet `id` tới trước `beforeId` (null = cuối) — kéo-thả sắp thứ tự. */
export function moveSnippet(id: string, beforeId: string | null) {
  const cur = list.find((x) => x.id === id);
  if (!cur || id === beforeId) return;
  const rest = list.filter((x) => x.id !== id);
  const i = beforeId ? rest.findIndex((x) => x.id === beforeId) : -1;
  rest.splice(i < 0 ? rest.length : i, 0, cur);
  commit(rest);
}

/** Chuỗi gửi vào terminal: xuống dòng trong lệnh nhiều dòng → `\r` (Enter của PTY); `enter` = thêm Enter cuối. Thuần để test. */
export function snippetPayload(cmd: string, enter: boolean): string {
  const body = cmd.replace(/\r\n|\n/g, "\r").replace(/\r+$/, "");
  return enter ? `${body}\r` : body;
}

const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const snapshot = () => list;

export function useSnippets(): Snippet[] {
  return useSyncExternalStore(subscribe, snapshot);
}
