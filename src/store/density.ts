import { useSyncExternalStore } from "react";

/** Mật độ hiển thị: "comfortable" = Thoáng (mặc định, cỡ gốc), "compact" = Gọn (hàng / tab / ô bảng thấp hơn). */
export type Density = "comfortable" | "compact";

const KEY = "devkit.density";

function read(): Density {
  try {
    return globalThis.localStorage?.getItem(KEY) === "compact" ? "compact" : "comfortable";
  } catch {
    return "comfortable";
  }
}

let density: Density = read();
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** `<html data-density="compact">` → CSS `:root[data-density="compact"]` trong styles.css; Thoáng thì gỡ thuộc tính. */
function apply() {
  if (density === "compact") document.documentElement.dataset.density = "compact";
  else delete document.documentElement.dataset.density;
}

/** Gọi một lần lúc khởi động (main.tsx, cạnh initTheme) để áp trước lần vẽ đầu. */
export function initDensity() {
  apply();
  // Mỗi app một cửa sổ: đổi ở cửa sổ khác (localStorage dùng chung) → cửa sổ này đổi theo.
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    density = read();
    apply();
    emit();
  });
}

export function setDensity(d: Density) {
  density = d;
  try {
    globalThis.localStorage?.setItem(KEY, d);
  } catch {
    /* hết chỗ / riêng tư — vẫn đổi trong phiên này */
  }
  apply();
  emit();
}

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

export function useDensity(): Density {
  return useSyncExternalStore(sub, () => density);
}
