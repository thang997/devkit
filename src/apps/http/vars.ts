import { useSyncExternalStore } from "react";
import { t } from "../../store/lang";
import { runSandboxed, syntaxCheck, type HostFn } from "./scriptEngine";
import { activeEnvVars, setActiveEnvVar } from "./envs";

/** Biến môi trường dùng chung cho mọi request: thay {{tên}} lúc gửi, set bằng Script sau response. */
const KEY = "devstation.http.vars";

function load(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "{}");
    return v && typeof v === "object" ? v : {};
  } catch {
    return {};
  }
}

let vars: Record<string, string> = load();
const subs = new Set<() => void>();
// Cửa sổ khác vừa ghi biến chung → nạp lại.
if (typeof window !== "undefined") window.addEventListener("storage", (e) => { if (e.key === KEY) { vars = load(); subs.forEach((f) => f()); } });

function commit(next: Record<string, string>) {
  vars = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(vars));
  } catch {
    /* hết chỗ */
  }
  subs.forEach((f) => f());
}

export function getVars(): Record<string, string> {
  return vars;
}

export function setVar(name: string, value: string) {
  commit({ ...vars, [name]: value });
}

export function removeVar(name: string) {
  const next = { ...vars };
  delete next[name];
  commit(next);
}

export function useVars(): Record<string, string> {
  return useSyncExternalStore(
    (cb) => { subs.add(cb); return () => { subs.delete(cb); }; },
    () => vars,
  );
}

/** Tên biến động có sẵn (không cần khai báo) — dùng cho tô màu {{biến}}. */
export const DYNAMIC_VARS = ["$guid", "$randomUUID", "$timestamp", "$isoTimestamp", "$randomInt"];

/** Biến động kiểu Postman: {{$guid}}, {{$timestamp}}, {{$isoTimestamp}}, {{$randomInt}}… (mỗi lần thay một giá trị mới). */
function dynamicVar(name: string): string | undefined {
  switch (name) {
    case "$guid":
    case "$randomUUID":
      return crypto.randomUUID();
    case "$timestamp":
      return String(Math.floor(Date.now() / 1000));
    case "$isoTimestamp":
      return new Date().toISOString();
    case "$randomInt":
      return String(Math.floor(Math.random() * 1001));
    default:
      return undefined;
  }
}

/** Thay mọi {{tên}} trong chuỗi bằng giá trị biến (thiếu thì để rỗng). */
export function substitute(text: string, v: Record<string, string> = vars): string {
  return text.replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, (_, name) => v[name] ?? dynamicVar(name) ?? "");
}

/*
 * Script chạy trong máy QuickJS riêng (scriptEngine.ts + scriptPrelude.js — lớp tương thích Postman pm.* nằm trong prelude),
 * không dùng `new Function`: CSP của app cấm eval (bản cài báo "unsafe-eval is not allowed") và script trong collection
 * Postman của người khác không được đụng tới lệnh Tauri. Ở đây chỉ còn phần đọc/ghi biến cấp cho máy script qua `__host`.
 */

export type TestResult = { name: string; ok: boolean; msg?: string };

/** Kết quả một lần chạy script: `tests` = các pm.test (Runner dùng để đếm đạt/trượt). */
export type ScriptOutcome = { ok: boolean; message: string; tests: TestResult[] };

/**
 * Biến của thư mục chứa request, cho script (vars.ts không phụ thuộc collections.ts — nơi gọi truyền vào).
 * `folderVars` đọc MỚI mỗi lần (script vừa ghi thì getVar thấy ngay).
 * `setFolder`: "owner" = thư mục gần nhất ĐANG có biến đó, "nearest" = thư mục gần nhất, "root" = thư mục ngoài cùng
 * (collection Postman). Trả false nếu không có thư mục phù hợp → nơi gọi lùi về biến chung. value null = xoá.
 */
export interface FolderScope {
  folderVars: () => Record<string, string>;
  setFolder: (name: string, value: string | null, where: "owner" | "nearest" | "root") => boolean;
}

/**
 * Hàm `__host` cho máy script: đọc = biến chung ‹ environment đang chọn ‹ biến thư mục (gần nhất thắng);
 * ghi = vào thư mục đang có biến đó → environment đang có biến đó → biến chung (tránh ghi chỗ thấp rồi bị lớp trên che).
 */
function scriptHost(scope: FolderScope | undefined, onSet: () => void): HostFn {
  const merged = () => ({ ...vars, ...activeEnvVars(), ...(scope?.folderVars() ?? {}) });
  const write = (name: string, val: string, fallback: "owner" | "nearest" | "root" | "env") => {
    onSet();
    if (scope?.setFolder(name, val, "owner")) return;
    if ((fallback === "env" || name in activeEnvVars()) && setActiveEnvVar(name, val)) return;
    if ((fallback === "nearest" || fallback === "root") && scope?.setFolder(name, val, fallback)) return;
    setVar(name, val);
  };
  return (op, a, b) => {
    switch (op) {
      case "merged": return JSON.stringify(merged());
      case "get": return merged()[a] ?? "";
      case "set": write(a, b, "owner"); return "";
      /** pm.environment.set: environment đang chọn (không chọn → như setVar). */
      case "setEnv": write(a, b, "env"); return "";
      /** Thư mục gần nhất chứa request (request chưa lưu vào thư mục → biến chung). */
      case "setFolder": write(a, b, "nearest"); return "";
      case "setCollection": write(a, b, "root"); return "";
      /** Luôn ghi vào biến chung 🔑 (bỏ qua biến thư mục / environment). */
      case "setGlobal": onSet(); setVar(a, b); return "";
      case "unset":
        if (scope?.setFolder(a, null, "owner")) return "";
        if (a in activeEnvVars() && setActiveEnvVar(a, null)) return "";
        removeVar(a);
        return "";
      case "dyn": return dynamicVar(a) ?? "";
      case "log": console.log("[http script]", a); return "";
      default: return "";
    }
  };
}

/**
 * Kiểm cú pháp script lúc gõ (chỉ dịch, KHÔNG chạy): trả thông báo lỗi hoặc null.
 * Dịch bằng chính máy chạy script, nên lỗi gì ở đây thì lúc gửi cũng lỗi y vậy. Máy chưa nạp xong → null (nạp ngầm).
 */
export function scriptSyntaxError(src: string): string | null {
  if (!src.trim()) return null;
  return syntaxCheck(src);
}

/** Gộp kết quả pm.test vào thông báo. */
function testsSummary(tests: TestResult[]): string {
  if (!tests.length) return "";
  const bad = tests.filter((x) => !x.ok);
  return " · " + t("http.testsSummary", { passed: tests.length - bad.length, failed: bad.length }) + (bad.length ? ` — ${bad.map((x) => `${x.name}: ${x.msg}`).join("; ")}` : "");
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Chạy script TRƯỚC khi gửi (pre-request — giống Postman "Pre-request Script").
 * Có sẵn: `req` {method, url, body, headers} (đọc), `vars`, `setVar(tên,giá trị)`, `getVar(tên)`, `setFolderVar`, `setGlobalVar`, `pm`.
 * Thường dùng để tính timestamp/nonce/chữ ký rồi `setVar` để chèn qua {{tên}} vào URL/header/body.
 */
export async function runPreScript(
  src: string,
  req: { method: string; url: string; body: string; headers: Record<string, string> },
  scope?: FolderScope,
): Promise<ScriptOutcome> {
  let count = 0;
  try {
    const tests = await runSandboxed(src, { req }, scriptHost(scope, () => count++));
    return { ok: !tests.some((x) => !x.ok), message: (count ? t("http.preScriptDoneVars", { count }) : t("http.preScriptDone")) + testsSummary(tests), tests };
  } catch (e) {
    return { ok: false, message: t("http.preScriptError", { msg: errMsg(e) }), tests: [] };
  }
}

/**
 * Chạy script sau response (giống phần Tests của Postman nhưng tối giản).
 * Có sẵn: `resp` {status, headers, body}, `json` (body đã parse hoặc null), `setVar`, `getVar`, `vars`, `pm`.
 */
export async function runScript(
  src: string,
  resp: { status: number; headers: [string, string][]; body: string },
  scope?: FolderScope,
): Promise<ScriptOutcome> {
  const headers: Record<string, string> = {};
  for (const [k, val] of resp.headers) headers[k.toLowerCase()] = val;
  let count = 0;
  try {
    const tests = await runSandboxed(src, { resp: { status: resp.status, headers, body: resp.body } }, scriptHost(scope, () => count++));
    return { ok: !tests.some((x) => !x.ok), message: (count ? t("http.scriptDoneVars", { count }) : t("http.scriptDone")) + testsSummary(tests), tests };
  } catch (e) {
    return { ok: false, message: t("http.scriptError", { msg: errMsg(e) }), tests: [] };
  }
}
