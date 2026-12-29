import { useSyncExternalStore } from "react";
import type { Env } from "../../shell/env";

/**
 * Environment của app HTTP (kiểu Postman): nhiều bộ biến DEV / STAGING / PROD, chọn MỘT bộ đang dùng cho mọi tab.
 * Thứ tự ưu tiên khi cùng tên: thư mục gần nhất › thư mục cha › environment đang chọn › biến chung 🔑 › biến tự sinh.
 * Environment PROD: tab request viền đỏ + gửi method ghi phải xác nhận (như thư mục PROD).
 * Lưu localStorage `devstation.http.envs`. Không phụ thuộc collections.ts / vars.ts (vars.ts đọc lớp này cho script).
 */
export interface HttpEnv {
  id: string;
  name: string;
  /** Mức môi trường (nhãn màu + cảnh báo PROD). */
  kind: Env;
  vars: Record<string, string>;
}

export interface EnvState {
  list: HttpEnv[];
  /** Id environment đang chọn; null = không dùng environment. */
  active: string | null;
}

const KEY = "devstation.http.envs";
const KINDS: Env[] = ["dev", "staging", "prod"];

/** Chuẩn hoá dữ liệu đọc từ localStorage (cũ / hỏng) thành trạng thái hợp lệ. */
export function asEnvState(v: unknown): EnvState {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const list: HttpEnv[] = Array.isArray(o.list)
    ? o.list
      .filter((e): e is Record<string, unknown> => !!e && typeof e === "object" && typeof (e as { id?: unknown }).id === "string")
      .map((e) => ({
        id: e.id as string,
        name: typeof e.name === "string" ? e.name : "",
        kind: KINDS.includes(e.kind as Env) ? (e.kind as Env) : "dev",
        vars: e.vars && typeof e.vars === "object" ? Object.fromEntries(Object.entries(e.vars as Record<string, unknown>).map(([k, x]) => [k, String(x ?? "")])) : {},
      }))
    : [];
  const active = typeof o.active === "string" && list.some((e) => e.id === o.active) ? o.active : null;
  return { list, active };
}

function load(): EnvState {
  try {
    return asEnvState(JSON.parse(localStorage.getItem(KEY) || "{}"));
  } catch {
    return { list: [], active: null };
  }
}

let state: EnvState = load();
const subs = new Set<() => void>();
// Cửa sổ khác vừa ghi (vd. Runner chạy từ MCP lưu biến vào environment) → nạp lại.
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === KEY) { state = load(); subs.forEach((f) => f()); } });

function commit(next: EnvState) {
  state = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    /* hết chỗ */
  }
  subs.forEach((f) => f());
}

export function getEnvState(): EnvState {
  return state;
}

export function useEnvs(): EnvState {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => state);
}

/** Environment đang chọn (null = không dùng). */
export function activeEnv(s: EnvState = state): HttpEnv | null {
  return s.active ? s.list.find((e) => e.id === s.active) ?? null : null;
}

/** Biến của environment đang chọn ({} nếu không chọn). */
export function activeEnvVars(): Record<string, string> {
  return activeEnv()?.vars ?? {};
}

export function setActiveEnv(id: string | null) {
  commit({ ...state, active: id && state.list.some((e) => e.id === id) ? id : null });
}

const uid = () => `env-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function addEnv(name: string, kind: Env = "dev"): string {
  const id = uid();
  commit({ ...state, list: [...state.list, { id, name, kind, vars: {} }] });
  return id;
}

export function updateEnv(id: string, patch: Partial<Pick<HttpEnv, "name" | "kind">>) {
  commit({ ...state, list: state.list.map((e) => (e.id === id ? { ...e, ...patch } : e)) });
}

export function removeEnv(id: string) {
  commit({ list: state.list.filter((e) => e.id !== id), active: state.active === id ? null : state.active });
}

/** Đặt / xoá (value null) một biến của environment `id`. */
export function setEnvVar(id: string, name: string, value: string | null) {
  commit({
    ...state,
    list: state.list.map((e) => {
      if (e.id !== id) return e;
      const vars = { ...e.vars };
      if (value === null) delete vars[name];
      else vars[name] = value;
      return { ...e, vars };
    }),
  });
}

/** Ghi vào environment đang chọn; không chọn environment nào → false (nơi gọi lùi về biến chung). */
export function setActiveEnvVar(name: string, value: string | null): boolean {
  const e = activeEnv();
  if (!e) return false;
  setEnvVar(e.id, name, value);
  return true;
}

/** Một lớp biến kèm nhãn nguồn (dùng cho tooltip / bảng kế thừa). Thứ tự: thấp → cao. */
export interface VarLayer { source: string; vars: Record<string, string> }

/** Gộp các lớp biến: lớp sau đè lớp trước (global → env → thư mục gốc → thư mục gần nhất). */
export function mergeLayers(layers: VarLayer[]): Record<string, string> {
  return Object.assign({}, ...layers.map((l) => l.vars));
}

/** Tìm biến trong các lớp, lớp cao nhất thắng: trả giá trị + nguồn, không có → null. */
export function lookupLayers(layers: VarLayer[], name: string): { value: string; source: string } | null {
  for (let i = layers.length - 1; i >= 0; i--) {
    const v = layers[i].vars;
    if (Object.prototype.hasOwnProperty.call(v, name)) return { value: v[name], source: layers[i].source };
  }
  return null;
}
