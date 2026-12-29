import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useLang, useT } from "../store/lang";

/**
 * "Đang tải" DÙNG CHUNG cho mọi app. Chọn theo LOẠI chờ, không theo app:
 * - `<Spinner />` — thao tác ngắn trên nút (thay icon), hoặc dòng "đang tải thêm" (`Loading variant="row"`), cùng dòng chữ (`inline`).
 * - `<Skeleton />` — lần nạp ĐẦU của nội dung đã biết hình dạng (danh sách, cây, lưới, mã): khung xám nhấp nháy đúng chỗ dữ liệu sắp hiện.
 * - `<Loading variant="wait" />` — đang chờ KHÔNG biết bao lâu (chờ response, đang kết nối, query đang chạy): vạch chạy 2px + chữ + số giây đã chờ.
 * - `<Progress value />` — biết được tiến độ (tải image, bản cập nhật, xử lý video); value null = chưa biết tổng → vạch chạy.
 * `center` (mặc định cũ) vẫn giữ cho chỗ chờ rất ngắn (nạp mã app).
 */
export function Spinner({ className, title }: { className?: string; title?: string }) {
  return <span className={`spinner ${className ?? ""}`} title={title} aria-hidden />;
}

/** Số giây đã chờ (cập nhật 10 lần/giây, chỉ vẽ lại chính nó). Hiện từ giây thứ 1 trở đi. */
function Elapsed() {
  const lang = useLang();
  const t0 = useRef(performance.now());
  const [ms, setMs] = useState(0);
  useEffect(() => {
    const h = window.setInterval(() => setMs(performance.now() - t0.current), 100);
    return () => window.clearInterval(h);
  }, []);
  if (ms < 1000) return null;
  return <span className="loading-elapsed">{(ms / 1000).toLocaleString(lang, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}s</span>;
}

export function Loading({ label, variant = "center", className, style, title }: {
  label?: ReactNode;
  variant?: "center" | "row" | "inline" | "wait";
  className?: string;
  style?: CSSProperties;
  title?: string;
}) {
  const tr = useT();
  const text = label ?? tr("shell.loadingDots");
  const cls = `loading loading-${variant} ${className ?? ""}`;
  if (variant === "wait") {
    return (
      <div className={cls} style={style} title={title} role="status" aria-busy="true">
        <div className="busy-bar" aria-hidden><div /></div>
        <div className="loading-text">{text}<Elapsed /></div>
      </div>
    );
  }
  if (variant === "inline") return <span className={cls} style={style} title={title} role="status"><Spinner /><span className="loading-text">{text}</span></span>;
  return <div className={cls} style={style} title={title} role="status"><Spinner /><span className="loading-text">{text}</span></div>;
}

/**
 * Khung chờ có hình dạng nội dung: `rows` = danh sách (icon + chữ), `tree` = cây (thụt lề so le), `text` = mã / văn bản
 * (dòng dài ngắn khác nhau), `grid` = bảng (nhiều cột). Độ dài từng dòng cố định theo chỉ số → không nhảy giữa các lần vẽ.
 */
export function Skeleton({ kind = "rows", rows = 6, cols = 4, className, label }: {
  kind?: "rows" | "tree" | "text" | "grid";
  rows?: number;
  cols?: number;
  className?: string;
  /** Chữ cho trình đọc màn hình (mặc định "Đang tải…"). */
  label?: string;
}) {
  const tr = useT();
  const W = [72, 54, 86, 63, 40, 78, 58, 91, 47, 69];
  return (
    <div className={`skeleton sk-${kind} ${className ?? ""}`} role="status" aria-busy="true" aria-label={label ?? tr("shell.loadingDots")}>
      {Array.from({ length: rows }, (_, i) =>
        kind === "grid" ? (
          <div key={i} className="sk-line">{Array.from({ length: cols }, (_, c) => <span key={c} className="sk-bar" style={{ width: `${W[(i + c * 3) % W.length]}%` }} />)}</div>
        ) : (
          <div key={i} className="sk-line" style={kind === "tree" ? { paddingLeft: `${(i % 3 === 0 ? 0 : 1) * 16 + 8}px` } : undefined}>
            {kind !== "text" && <span className="sk-dot" />}
            <span className="sk-bar" style={{ width: `${W[i % W.length]}%` }} />
          </div>
        ),
      )}
    </div>
  );
}

/** Thanh tiến độ: value 0..1; null/undefined = chưa biết tổng (vạch chạy). */
export function Progress({ value, className, label }: { value?: number | null; className?: string; label?: string }) {
  const known = value != null && Number.isFinite(value);
  const pct = known ? Math.max(0, Math.min(100, value! * 100)) : 0;
  return (
    <div className={`update-bar progress${known ? "" : " indeterminate"} ${className ?? ""}`} role="progressbar" aria-label={label}
      aria-valuemin={0} aria-valuemax={100} aria-valuenow={known ? Math.round(pct) : undefined}>
      <div style={known ? { width: `${pct}%` } : undefined} />
    </div>
  );
}
