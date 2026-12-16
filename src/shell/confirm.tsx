import { useSyncExternalStore, type ReactNode } from "react";
import { Check, Save, Trash2, X } from "lucide-react";
import { Modal } from "./Modal";
import { t, useT } from "../store/lang";

interface Req {
  title: string;
  message: string;
  confirmLabel: string;
  danger: boolean;
  icon?: ReactNode;
  /** Nút thứ ba (vd. "Không lưu") đứng trước Huỷ — chỉ `choiceDialog`. */
  alt?: { label: string; icon: ReactNode };
  resolve: (v: Answer) => void;
}
type Answer = boolean | "alt";

let current: Req | null = null;
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

/** Hỏi xác nhận (dùng chung mọi app). Trả về Promise<boolean>. */
export function confirmDialog(opts: {
  title?: string;
  message: string;
  confirmLabel?: string;
  danger?: boolean;
  /** Icon nút xác nhận (mặc định: Trash2 khi danger, Check khi không) — vd. <Play /> cho "Chạy trên PROD". */
  icon?: ReactNode;
}): Promise<boolean> {
  let req: Req | null = null;
  const p = new Promise<boolean>((resolveAny) => {
    const resolve = (v: Answer) => resolveAny(v === true);
    // Nếu có hộp cũ chưa trả lời → coi như huỷ nó.
    current?.resolve(false);
    current = req = {
      title: opts.title ?? t("shell.confirm"),
      message: opts.message,
      confirmLabel: opts.confirmLabel ?? t("shell.delete"),
      danger: opts.danger ?? true,
      icon: opts.icon,
      resolve,
    };
    emit();
  });
  if (req) owners.set(req, p);
  return p;
}

/** Đóng (= Huỷ) hộp hỏi đang mở nếu nó vẫn là hộp `p` trả về — vd. tab hỏi "đóng tab?" đã bị đóng bằng tay. */
export function dismissConfirm(p: Promise<boolean>) {
  if (current && owners.get(current) === p) close(false);
}
const owners = new WeakMap<Req, Promise<boolean>>();

/** Hỏi "Lưu thay đổi?" ba lựa chọn: Lưu / Không lưu / Huỷ (đóng hộp = Huỷ). Thứ tự chân: Không lưu · Huỷ · Lưu. */
export function saveChangesDialog(opts: { title?: string; message: string }): Promise<"save" | "discard" | "cancel"> {
  return new Promise((resolve) => {
    current?.resolve(false);
    current = {
      title: opts.title ?? t("shell.unsavedTitle"),
      message: opts.message,
      confirmLabel: t("shell.save"),
      danger: false,
      icon: <Save />,
      alt: { label: t("shell.dontSave"), icon: <Trash2 /> },
      resolve: (v) => resolve(v === "alt" ? "discard" : v ? "save" : "cancel"),
    };
    emit();
  });
}

function close(ok: Answer) {
  const c = current;
  current = null;
  emit();
  c?.resolve(ok);
}

/** Đặt một lần ở gốc app (Shell). */
export function ConfirmHost() {
  const tr = useT();
  const req = useSyncExternalStore((cb) => { subs.add(cb); return () => { subs.delete(cb); }; }, () => current);
  if (!req) return null;
  return (
    <Modal title={req.title} width={420} onClose={() => close(false)}>
      <div className="form account-form">
        <div style={{ whiteSpace: "pre-line" }}>{req.message}</div>
        <div className="toolbar">
          <span className="grow" />
          {req.alt && <button className="danger" onClick={() => close("alt")}>{req.alt.icon}{req.alt.label}</button>}
          <button onClick={() => close(false)}><X />{tr("shell.cancel")}</button>
          <button className={`primary ${req.danger ? "danger" : ""}`} autoFocus onClick={() => close(true)}>{req.icon ?? (req.danger ? <Trash2 /> : <Check />)}{req.confirmLabel}</button>
        </div>
      </div>
    </Modal>
  );
}
