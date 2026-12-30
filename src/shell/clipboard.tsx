import { useSyncExternalStore } from "react";
import { Check, CircleX, Info } from "lucide-react";
import { t } from "../store/lang";

/**
 * Thông báo nhỏ góc trên bên phải (một cái mỗi cửa sổ, `<CopyToast/>` đặt ở Shell). CHỈ dùng khi: lỗi không có chỗ hiện,
 * việc CHẠY xong mà màn hình không đổi (bật tunnel, xuất file cấu hình…), hoặc báo "không có gì để làm" (không có tab để
 * mở lại). Thao tác thường (lưu, đóng tab, dừng, xoá danh sách…) KHÔNG báo — giao diện đã đổi là đủ. Copy = một dòng nhỏ.
 */
interface ToastAction { label: string; run: () => void }
type Kind = "ok" | "bad" | "info";
interface Toast { id: number; kind: Kind; title?: string; text: string; action?: ToastAction }

let current: Toast | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let seq = 0;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

function show(kind: Kind, text: string, title?: string, action?: ToastAction, ms?: number) {
  current = { id: ++seq, kind, text, title, action };
  emit();
  clearTimeout(timer);
  timer = setTimeout(() => { current = null; emit(); }, ms ?? (action ? 6000 : kind === "ok" ? 2500 : 4000));
}

/** Thông báo nhỏ dùng chung: `title` (một câu) + `detail` (chữ phụ, mono, cắt …) + nút hành động tuỳ chọn (giữ 5s).
 *  `kind`: ok = đã xong (mặc định), info = không có gì để làm, bad = không làm được. */
export function toast(title: string, opts?: { detail?: string; kind?: Kind; action?: ToastAction }) {
  show(opts?.kind ?? "ok", opts?.detail ? preview(opts.detail) : "", title, opts?.action);
}

/** Đoạn xem trước gọn một dòng (tối đa ~60 ký tự). */
function preview(s: string): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > 60 ? `${one.slice(0, 57)}…` : one;
}

/** Copy vào clipboard + một dòng nhỏ "Đã copy" (1,2s, không kèm nội dung) hoặc lỗi. Dùng cho MỌI nút/menu Copy.
 *  `secret` giữ lại cho tương thích (không còn hiện nội dung nên không cần che). */
export async function copyText(text: string, _opts?: { secret?: boolean }): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    show("ok", "", undefined, undefined, 1200);
    return true;
  } catch {
    show("bad", "");
    return false;
  }
}

export function CopyToast() {
  const toast = useSyncExternalStore(
    (f) => { subs.add(f); return () => subs.delete(f); },
    () => current,
  );
  if (!toast) return null;
  return (
    <div key={toast.id} className={`copy-toast ${toast.kind}${toast.action ? " has-action" : ""}`} role="status">
      {toast.kind === "ok" ? <Check /> : toast.kind === "info" ? <Info /> : <CircleX />}
      <span>{toast.title ?? (toast.kind === "ok" ? t("shell.copied") : t("shell.copyFailed"))}</span>
      {toast.text && <span className="copy-toast-text mono">{toast.text}</span>}
      {toast.action && (
        <button className="copy-toast-btn" onClick={() => { const a = toast.action!; current = null; emit(); a.run(); }}>{toast.action.label}</button>
      )}
    </div>
  );
}
