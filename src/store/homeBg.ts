import { useSyncExternalStore } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";

/**
 * Ảnh nền màn hình chính. Ảnh nằm ở `<thư mục dữ liệu>/home-bg` (Rust `homebg.rs`, chọn / xoá ở Settings → Chung);
 * localStorage `devkit.homeBg` giữ tuỳ chọn hiển thị + mốc `v` (đổi ảnh → tăng `v` → cửa sổ khác thấy sự kiện `storage`
 * và đọc lại ảnh). `v = 0` = không có ảnh.
 */
export interface HomeBgPrefs {
  v: number;
  /** Lớp phủ màu nền theme lên ảnh, 0..0.85 — giữ chữ ở màn hình chính đọc được. */
  dim: number;
  /** Làm mờ ảnh (px), 0..24. */
  blur: number;
}

const KEY = "devkit.homeBg";
const DEFAULTS: HomeBgPrefs = { v: 0, dim: 0.5, blur: 0 };
export const DIM_MAX = 0.85;
export const BLUR_MAX = 24;

const clamp = (n: unknown, lo: number, hi: number, d: number) => (typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d);

function read(): HomeBgPrefs {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return { v: clamp(j.v, 0, Number.MAX_SAFE_INTEGER, 0), dim: clamp(j.dim, 0, DIM_MAX, DEFAULTS.dim), blur: clamp(j.blur, 0, BLUR_MAX, DEFAULTS.blur) };
  } catch {
    return { ...DEFAULTS };
  }
}

interface State { prefs: HomeBgPrefs; url: string | null }
let state: State = { prefs: typeof localStorage === "undefined" ? { ...DEFAULTS } : read(), url: null };
let loadedV = -1;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Đọc lại ảnh khi `v` đổi (một lần cho mỗi phiên bản ảnh). */
function syncImage() {
  const v = state.prefs.v;
  if (v === loadedV) return;
  loadedV = v;
  if (!v || !isTauri()) {
    if (state.url) { state = { ...state, url: null }; emit(); }
    return;
  }
  void invoke<string | null>("home_bg_get").then(
    (url) => { if (loadedV === v) { state = { ...state, url: url ?? null }; emit(); } },
    () => {},
  );
}

function save(p: HomeBgPrefs) {
  state = { ...state, prefs: p };
  try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* hết chỗ — chỉ mất ghi nhớ */ }
  syncImage();
  emit();
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY) return;
    state = { ...state, prefs: read() };
    syncImage();
    emit();
  });
}

const subscribe = (f: () => void) => {
  subs.add(f);
  syncImage(); // nạp ảnh lười: chỉ khi có component cần (màn hình chính / Settings)
  return () => { subs.delete(f); };
};

/** Ảnh (data URL, null = không có) + tuỳ chọn hiển thị. */
export const useHomeBg = () => useSyncExternalStore(subscribe, () => state);

/** Mở hộp thoại chọn ảnh (Rust chép vào thư mục dữ liệu). false = huỷ. Lỗi (ảnh quá lớn, không phải ảnh) ném ra. */
export async function pickHomeBg(title: string): Promise<boolean> {
  const ok = await invoke<boolean>("home_bg_pick", { title });
  if (ok) save({ ...state.prefs, v: Date.now() });
  return ok;
}

export async function clearHomeBg(): Promise<void> {
  await invoke("home_bg_clear");
  save({ ...state.prefs, v: 0 });
}

export function setHomeBgLook(patch: Partial<Pick<HomeBgPrefs, "dim" | "blur">>) {
  const p = state.prefs;
  save({ ...p, dim: clamp(patch.dim ?? p.dim, 0, DIM_MAX, p.dim), blur: clamp(patch.blur ?? p.blur, 0, BLUR_MAX, p.blur) });
}
