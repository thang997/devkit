import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";

/** Theme đang hiện (luôn là sáng hoặc tối). */
export type Theme = "dark" | "light";
/** Lựa chọn của người dùng: sáng / tối / theo Windows. */
export type ThemePref = Theme | "system";

const KEY = "devkit.theme";
const ACCENT_KEY = "devkit.accent";

const mq = () => globalThis.matchMedia?.("(prefers-color-scheme: light)");

function readPref(): ThemePref {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === "light" || v === "system" ? v : "dark";
  } catch {
    return "dark";
  }
}

const resolve = (p: ThemePref): Theme => (p === "system" ? (mq()?.matches ? "light" : "dark") : p);

let pref: ThemePref = readPref();
let theme: Theme = resolve(pref);
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/* ── Màu nhấn (accent) ──
   "blue" = bảng màu gốc trong styles.css (không ghi đè). Màu khác ghi đè --primary / --accent / --sel trên <html>.
   primary: nền nút chính chữ trắng (≥4.5:1 với #fff); dark/light: màu chữ / link / vòng focus trên nền từng theme (≥4.5:1).
   Không có đỏ (Red Means Danger) và vàng (trùng cảnh báo). */
export const ACCENTS = {
  blue: { primary: "#1f6feb", dark: "#2f81f7", light: "#0969da" },
  purple: { primary: "#8250df", dark: "#a371f7", light: "#6f42c1" },
  pink: { primary: "#bf3989", dark: "#db61a2", light: "#a8306f" },
  orange: { primary: "#bc4c00", dark: "#f0883e", light: "#a34100" },
  teal: { primary: "#0f7b83", dark: "#39c5cf", light: "#126b73" },
  gray: { primary: "#57606a", dark: "#8b949e", light: "#57606a" },
} as const;
export type Accent = keyof typeof ACCENTS | "custom";
type Palette = { primary: string; dark: string; light: string };

const CUSTOM_KEY = "devkit.accentCustom";
const HEX_RE = /^#[0-9a-f]{6}$/i;

/* ── Màu tuỳ chỉnh: từ MỘT màu người dùng chọn suy ra 3 biến thể đủ tương phản (WCAG ≥4.5:1) ── */
const rgbOf = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hexOf = (c: number[]) => "#" + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, "0")).join("");
const lum = (h: string) => {
  const [r, g, b] = rgbOf(h).map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
/** Trộn dần về đích (đen để đậm hơn, trắng để nhạt hơn) tới khi đạt tương phản với nền `bg`. */
function until(hex: string, toward: "#000000" | "#ffffff", bg: string, min = 4.5): string {
  const a = rgbOf(hex), b = rgbOf(toward);
  for (let t = 0; t <= 1.0001; t += 0.02) {
    const c = hexOf(a.map((v, i) => v + (b[i] - v) * t));
    if (contrast(c, bg) >= min) return c;
  }
  return toward;
}
/** primary: nền nút chữ trắng; dark: chữ trên nền tối (#0d1117, bậc hover #21262d); light: chữ trên nền sáng (bậc tối nhất #e4e4e7). */
export function derivePalette(hex: string): Palette {
  const h = HEX_RE.test(hex) ? hex.toLowerCase() : "#1f6feb";
  return {
    primary: until(h, "#000000", "#ffffff"),
    dark: until(h, "#ffffff", "#21262d"),
    light: until(h, "#000000", "#e4e4e7"),
  };
}

function readAccent(): Accent {
  try {
    const v = globalThis.localStorage?.getItem(ACCENT_KEY) as Accent | null;
    return v && (v in ACCENTS || v === "custom") ? v : "blue";
  } catch {
    return "blue";
  }
}
function readCustom(): string {
  try {
    const v = globalThis.localStorage?.getItem(CUSTOM_KEY) ?? "";
    return HEX_RE.test(v) ? v.toLowerCase() : "#c2410c";
  } catch {
    return "#c2410c";
  }
}
let accent: Accent = readAccent();
let customHex = readCustom();

function applyAccent() {
  const s = document.documentElement.style;
  // Tab / tab con đang mở dùng nền --sel (như hàng sidebar) → tự theo màu nhấn.
  const names = ["--primary", "--primary-hover", "--accent", "--accent-dim", "--sel"];
  if (accent === "blue") { names.forEach((n) => s.removeProperty(n)); return; }
  const a: Palette = accent === "custom" ? derivePalette(customHex) : ACCENTS[accent];
  const text = theme === "light" ? a.light : a.dark;
  s.setProperty("--primary", a.primary);
  s.setProperty("--primary-hover", `color-mix(in srgb, ${a.primary} 86%, #000)`);
  s.setProperty("--accent", text);
  s.setProperty("--accent-dim", a.primary);
  s.setProperty("--sel", `color-mix(in srgb, ${a.primary} ${theme === "light" ? 14 : 22}%, transparent)`);
}

/** Áp theme vào DOM (biến CSS qua data-theme) và vào thanh tiêu đề gốc của cửa sổ. */
function apply(t: Theme) {
  document.documentElement.dataset.theme = t;
  document.documentElement.style.colorScheme = t;
  applyAccent();
  if (isTauri()) {
    // Thanh tiêu đề native (Windows) đổi theo; lỗi quyền thì bỏ qua, UI vẫn đổi.
    // QUAN TRỌNG: theme native của cửa sổ cũng là thứ WebView2 trả lời cho `prefers-color-scheme` — đặt "light"/"dark"
    // thì media query báo đúng giá trị đó chứ không phải Windows. Chế độ "Theo hệ thống" phải đặt null (cửa sổ theo
    // Windows) → media query đổi về theme thật của Windows → sự kiện change → refresh() áp lại.
    const native = pref === "system" ? null : t;
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().setTheme(native))
      .catch(() => {});
  }
}

function refresh() {
  const t = resolve(pref);
  const changed = t !== theme;
  theme = t;
  apply(t);
  if (changed) emit();
}

/** Gọi một lần lúc khởi động để áp theme đã lưu trước khi render. */
export function initTheme() {
  apply(theme);
  // Windows đổi sáng/tối → theo nếu đang chọn "Theo hệ thống".
  mq()?.addEventListener("change", () => { if (pref === "system") refresh(); });
  // Mỗi app một cửa sổ: đổi theme / màu nhấn ở cửa sổ khác (localStorage dùng chung) → cửa sổ này đổi theo.
  window.addEventListener("storage", (e) => {
    if (e.key === KEY) {
      pref = readPref();
      refresh();
      emit();
    } else if (e.key === ACCENT_KEY || e.key === CUSTOM_KEY) {
      accent = readAccent();
      customHex = readCustom();
      applyAccent();
      emit();
    }
  });
}

export function setThemePref(p: ThemePref) {
  pref = p;
  try {
    globalThis.localStorage?.setItem(KEY, p);
  } catch {
    /* hết chỗ / riêng tư — vẫn đổi trong phiên này */
  }
  refresh();
  emit();
}

/** Đặt thẳng sáng / tối (nút ở status bar). */
export const setTheme = (t: Theme) => setThemePref(t);

export function toggleTheme() {
  setThemePref(theme === "dark" ? "light" : "dark");
}

/** Chọn màu tuỳ chỉnh (#rrggbb) và bật chế độ tuỳ chỉnh. */
export function setCustomAccent(hex: string) {
  if (!HEX_RE.test(hex)) return;
  customHex = hex.toLowerCase();
  try {
    globalThis.localStorage?.setItem(CUSTOM_KEY, customHex);
  } catch {
    /* như dưới */
  }
  setAccent("custom");
}

export function setAccent(a: Accent) {
  accent = a;
  try {
    globalThis.localStorage?.setItem(ACCENT_KEY, a);
  } catch {
    /* như trên */
  }
  applyAccent();
  emit();
}

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };

/** Lựa chọn đã lưu, đọc ngoài React (windows.ts dựng cửa sổ mới). */
export const getThemePref = (): ThemePref => pref;

/** Theme đang hiện (sáng / tối). */
export function useTheme(): Theme {
  return useSyncExternalStore(sub, () => theme);
}

/** Lựa chọn đã lưu (sáng / tối / theo hệ thống). */
export function useThemePref(): ThemePref {
  return useSyncExternalStore(sub, () => pref);
}

export function useAccentCustom(): string {
  return useSyncExternalStore(sub, () => customHex);
}

export function useAccent(): Accent {
  return useSyncExternalStore(sub, () => accent);
}
