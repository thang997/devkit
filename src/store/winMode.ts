import { useSyncExternalStore } from "react";

/**
 * Cách mở app (Settings → Chung): "same" (mặc định, 12/2026) = các app làm việc chạy chung CỬA SỔ CHÍNH, chuyển bằng
 * thanh app như tab; Shift+bấm icon / chuột phải → "Mở trong cửa sổ riêng" khi cần đặt cạnh nhau. "separate" = kiểu cũ,
 * mỗi app một cửa sổ Windows. App mở nội dung lạ (PDF, Web Translate, Video Translate) luôn ở cửa sổ riêng (perms.rs).
 * localStorage `devkit.winMode`, đồng bộ giữa các cửa sổ qua `storage`.
 */
export type WinMode = "same" | "separate";
const KEY = "devkit.winMode";
const read = (): WinMode => {
  try {
    return globalThis.localStorage?.getItem(KEY) === "separate" ? "separate" : "same";
  } catch {
    return "same";
  }
};

let mode = read();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    mode = read();
    emit();
  });
}

export const getWinMode = () => mode;
export function setWinMode(v: WinMode) {
  mode = v;
  try {
    globalThis.localStorage?.setItem(KEY, v);
  } catch {
    /* hết chỗ — chỉ đổi trong phiên này */
  }
  emit();
}

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const useWinMode = () => useSyncExternalStore(sub, () => mode);
