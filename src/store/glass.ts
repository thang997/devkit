import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";

/** Hiệu ứng kính của khung cửa sổ (phương án A): thanh tiêu đề / sidebar / status bar / màn hình chính trong mờ,
 *  vùng làm việc (tab, bảng, ô soạn) giữ nền đặc. Windows vẽ phần mờ (DWM) → gần như không tốn gì cho webview.
 *  Cửa sổ khai báo `transparent: true` lúc tạo; tắt kính thì nền cửa sổ + webview tô đặc lại như cũ. */
export type GlassMode = "off" | "auto" | "mica" | "acrylic";
type Effect = "mica" | "acrylic";

const KEY = "devstation.glass";
const MODES: GlassMode[] = ["off", "auto", "mica", "acrylic"];

function read(): GlassMode {
  try {
    const v = globalThis.localStorage?.getItem(KEY) as GlassMode | null;
    return v && MODES.includes(v) ? v : "auto";
  } catch {
    return "auto";
  }
}

let mode: GlassMode = read();
let win11: boolean | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Windows 11 (Mica chỉ có từ 11): Chromium báo platformVersion ≥ 13 cho Windows 11, ≤ 10 cho Windows 10. */
async function detectWin11(): Promise<boolean> {
  if (win11 !== null) return win11;
  try {
    const uad = (navigator as unknown as { userAgentData?: { platform: string; getHighEntropyValues(h: string[]): Promise<{ platformVersion?: string }> } }).userAgentData;
    if (!uad || uad.platform !== "Windows") return (win11 = false);
    const { platformVersion = "" } = await uad.getHighEntropyValues(["platformVersion"]);
    win11 = parseInt(platformVersion, 10) >= 13;
  } catch {
    win11 = false;
  }
  emit();
  return win11;
}

/** Hiệu ứng thực sự dùng — CHỈ Windows 11 (Windows 10: không có Mica, Acrylic giật khi kéo/đổi cỡ cửa sổ → luôn nền đặc).
 *  Tự động = Mica. (Blur đã bỏ: giá trị cũ "blur" trong localStorage đọc lại thành "auto".) */
function effectFor(m: GlassMode, w11: boolean): Effect | null {
  if (!w11 || m === "off") return null;
  return m === "acrylic" ? "acrylic" : "mica";
}

let applied = 0;
async function apply() {
  const seq = ++applied;
  const w11 = await detectWin11();
  if (seq !== applied) return;
  const eff = isTauri() && navigator.userAgent.includes("Windows") ? effectFor(mode, w11) : null;
  const root = document.documentElement;
  const light = root.dataset.theme === "light";
  if (eff) root.dataset.glass = eff;
  else delete root.dataset.glass;
  if (!isTauri()) return;
  try {
    const [{ getCurrentWindow, Effect }, { getCurrentWebviewWindow }] = await Promise.all([
      import("@tauri-apps/api/window"),
      import("@tauri-apps/api/webviewWindow"),
    ]);
    const w = getCurrentWindow();
    if (!eff) {
      await w.clearEffects();
      await getCurrentWebviewWindow().setBackgroundColor(light ? [248, 248, 249, 255] : [13, 17, 23, 255]);
      return;
    }
    await getCurrentWebviewWindow().setBackgroundColor([0, 0, 0, 0]);
    const tint: [number, number, number, number] = light ? [240, 240, 242, 150] : [13, 17, 23, 160];
    await w.setEffects({
      effects: [eff === "mica" ? Effect.Mica : Effect.Acrylic],
      color: eff === "mica" ? undefined : tint,
    });
  } catch {
    // Thiếu quyền / nền tảng không hỗ trợ: bỏ kính, giữ nền đặc.
    delete root.dataset.glass;
  }
}

/** Gọi một lần lúc khởi động, SAU initTheme (màu tô phụ thuộc theme). */
export function initGlass() {
  void apply();
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    mode = read();
    emit();
    void apply();
  });
  // Đổi theme trong chính cửa sổ này (data-theme đổi) → tô lại màu kính / nền.
  new MutationObserver(() => void apply()).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
}

export function setGlass(m: GlassMode) {
  mode = m;
  try {
    globalThis.localStorage?.setItem(KEY, m);
  } catch {
    /* vẫn đổi trong phiên */
  }
  emit();
  void apply();
}

/** { mode, win11 } — win11 null khi chưa dò xong. */
export function useGlass(): { mode: GlassMode; win11: boolean | null } {
  const m = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => mode);
  const w = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => win11);
  return { mode: m, win11: w };
}
