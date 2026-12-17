import { useSyncExternalStore } from "react";

/** Tuỳ chọn xem diff dùng chung mọi tab Git: Gộp / Hai cột + bỏ qua khoảng trắng (`-w`). Nhớ trong localStorage. */
export type DiffView = "unified" | "split";

const KEY_VIEW = "devstation.git.diffView";
const KEY_WS = "devstation.git.ignoreWs";

function pref<T extends string>(key: string, parse: (s: string | null) => T) {
  let v = parse(localStorage.getItem(key));
  const subs = new Set<() => void>();
  const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
  // Cửa sổ khác đổi → cập nhật theo (mỗi cửa sổ một JS context, chung localStorage).
  window.addEventListener("storage", (e) => {
    if (e.key !== key) return;
    const nv = parse(e.newValue);
    if (nv !== v) { v = nv; subs.forEach((f) => f()); }
  });
  return {
    get: () => v,
    set: (x: T) => { if (x === v) return; v = x; localStorage.setItem(key, x); subs.forEach((f) => f()); },
    use: () => useSyncExternalStore(subscribe, () => v),
  };
}

const view = pref<DiffView>(KEY_VIEW, (s) => (s === "split" ? "split" : "unified"));
const ws = pref<"0" | "1">(KEY_WS, (s) => (s === "1" ? "1" : "0"));

export const useDiffView = view.use;
export const setDiffView = view.set;
export const useIgnoreWs = () => ws.use() === "1";
export const toggleIgnoreWs = () => ws.set(ws.get() === "1" ? "0" : "1");
