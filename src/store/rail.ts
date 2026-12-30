import { useSyncExternalStore } from "react";

/**
 * Thanh app dọc ở mép trái mọi cửa sổ app (shell/AppRail.tsx): bật mặc định. Ctrl+Alt+B hoặc Settings → Chung để ẩn/hiện.
 * localStorage `devkit.rail` ("0" = ẩn), đồng bộ giữa các cửa sổ qua `storage`.
 */
const KEY = "devkit.rail";
const read = () => {
  try {
    return globalThis.localStorage?.getItem(KEY) !== "0";
  } catch {
    return true;
  }
};

let on = read();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    on = read();
    emit();
  });
}

export function setRail(v: boolean) {
  on = v;
  try {
    globalThis.localStorage?.setItem(KEY, v ? "1" : "0");
  } catch {
    /* hết chỗ — chỉ đổi trong phiên này */
  }
  emit();
}
export const toggleRail = () => setRail(!on);

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const useRail = () => useSyncExternalStore(sub, () => on);
