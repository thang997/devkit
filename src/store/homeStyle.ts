import { useSyncExternalStore } from "react";

/**
 * Kiểu màn hình chính (cổng chào): "dock" = tối giản (đồng hồ + ô tìm + hàng icon app, HomeDock — mặc định),
 * "dash" = bảng điều khiển hai cột (HomeDash). Chọn ở Settings → Chung. localStorage `devkit.homeStyle`, đồng bộ cửa sổ qua `storage`.
 */
export type HomeStyle = "dock" | "dash";

const KEY = "devkit.homeStyle";
const read = (): HomeStyle => {
  try {
    return globalThis.localStorage?.getItem(KEY) === "dash" ? "dash" : "dock";
  } catch {
    return "dock";
  }
};

let style: HomeStyle = read();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    style = read();
    emit();
  });
}

export function setHomeStyle(s: HomeStyle) {
  style = s;
  try {
    globalThis.localStorage?.setItem(KEY, s);
  } catch {
    /* hết chỗ — chỉ đổi trong phiên này */
  }
  emit();
}

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const useHomeStyle = () => useSyncExternalStore(sub, () => style);
