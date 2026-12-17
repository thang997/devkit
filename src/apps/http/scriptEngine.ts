import { useSyncExternalStore } from "react";
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSWASMModule } from "quickjs-emscripten-core";
import PRELUDE from "./scriptPrelude.js?raw";

/**
 * Máy chạy script Pre-request / After response: QuickJS (WebAssembly) thay cho `new Function`.
 * - CSP của app (`script-src 'self' 'wasm-unsafe-eval'`) cấm eval → `new Function` lỗi ở bản cài; WebAssembly thì được phép.
 * - Script (kể cả script trong collection Postman của người khác) chạy trong máy riêng: không thấy window, localStorage,
 *   lệnh Tauri — chỉ gọi được `__host` (đọc/ghi biến). Có giới hạn 3 giây + 64MB (vòng lặp vô hạn không treo app).
 * Module nạp lười một lần (`loadScriptEngine`); sau đó chạy đồng bộ.
 */
let mod: QuickJSWASMModule | null = null;
let loading: Promise<QuickJSWASMModule> | null = null;
const subs = new Set<() => void>();

export function loadScriptEngine(): Promise<QuickJSWASMModule> {
  if (mod) return Promise.resolve(mod);
  loading ??= import("@jitl/quickjs-singlefile-mjs-release-sync")
    .then((v) => newQuickJSWASMModuleFromVariant(v.default))
    .then((m) => { mod = m; subs.forEach((f) => f()); return m; })
    .catch((e) => { loading = null; throw e; });
  return loading;
}

/** true khi máy script đã nạp (để ô kiểm cú pháp chạy lại). */
export function useScriptEngineReady(): boolean {
  return useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => mod !== null);
}

export type HostFn = (op: string, a: string, b: string) => string;

/** Bọc script người dùng trong hàm (cho phép `return` như trước) — dòng 1 của script = dòng 2 của mã chạy. */
const wrap = (src: string) => `(function () { "use strict";\n${src}\n})();\nJSON.stringify(__tests)`;

function errText(e: unknown, lines = Infinity): string {
  if (e && typeof e === "object") {
    const o = e as { name?: string; message?: string; stack?: string };
    let msg = o.message ?? String(e);
    // Lỗi lúc chạy: QuickJS ghi "at <anonymous> (script.js:LINE:COL)" — trừ 1 dòng của phần bọc.
    const m = o.stack && /script\.js:(\d+)(?::(\d+))?/.exec(o.stack);
    // Thiếu dấu đóng ở cuối thì QuickJS báo ở dòng của phần bọc phía sau → kẹp về dòng cuối của script.
    if (m) msg += ` (line ${Math.max(1, Math.min(Number(m[1]) - 1, lines))})`;
    return o.name && o.name !== "Error" ? `${o.name}: ${msg}` : msg;
  }
  return String(e);
}

/** Kiểm cú pháp (chỉ dịch, không chạy). null = đúng hoặc máy chưa nạp. */
export function syntaxCheck(src: string): string | null {
  if (!mod) { void loadScriptEngine().catch(() => {}); return null; }
  const vm = mod.newContext();
  try {
    const r = vm.evalCode(wrap(src), "script.js", { compileOnly: true });
    if (r.error) { const e = vm.dump(r.error); r.error.dispose(); return errText(e, src.split("\n").length).replace(/^SyntaxError: /, ""); }
    r.value.dispose();
    return null;
  } finally {
    vm.dispose();
  }
}

/** Chạy script: trả kết quả pm.test, ném lỗi (chuỗi) nếu script lỗi. */
export async function runSandboxed(src: string, ctx: unknown, host: HostFn): Promise<{ name: string; ok: boolean; msg?: string }[]> {
  const m = await loadScriptEngine();
  const rt = m.newRuntime();
  rt.setMemoryLimit(64 * 1024 * 1024);
  rt.setMaxStackSize(1024 * 1024);
  rt.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + 3000));
  const vm = rt.newContext();
  try {
    const hostFn = vm.newFunction("__host", (op, a, b) => {
      const s = (h: typeof op | undefined) => (h ? vm.getString(h) : "");
      return vm.newString(host(s(op), s(a), s(b)));
    });
    vm.setProp(vm.global, "__host", hostFn);
    hostFn.dispose();
    const c = vm.newString(JSON.stringify(ctx));
    vm.setProp(vm.global, "__ctx", c);
    c.dispose();
    const pre = vm.evalCode(PRELUDE, "prelude.js");
    if (pre.error) { const e = vm.dump(pre.error); pre.error.dispose(); throw new Error(errText(e)); }
    pre.value.dispose();
    const r = vm.evalCode(wrap(src), "script.js");
    if (r.error) {
      const e = vm.dump(r.error);
      r.error.dispose();
      const text = errText(e, src.split("\n").length);
      throw new Error(/interrupted/i.test(text) ? "script ran longer than 3s — stopped" : text);
    }
    const out = vm.getString(r.value);
    r.value.dispose();
    return JSON.parse(out);
  } finally {
    vm.dispose();
    rt.dispose();
  }
}
