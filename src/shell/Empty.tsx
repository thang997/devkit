import type { ReactNode } from "react";

/**
 * Trạng thái trống dùng chung: icon mờ + một câu nói rõ đang trống gì + (tuỳ chọn) gợi ý + nút bước tiếp theo.
 * `size="sm"` cho sidebar / khung hẹp (canh trái theo cột, đệm nhỏ); mặc định canh giữa khung.
 * Lỗi KHÔNG dùng cái này (lỗi = `.error-box`); đang tải dùng `<Loading>` / `<Skeleton>`.
 */
export function Empty({ icon, title, hint, action, size = "md", className }: {
  icon?: ReactNode;
  title: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  size?: "sm" | "md";
  className?: string;
}) {
  return (
    <div className={`empty-state ${size === "sm" ? "sm" : ""} ${className ?? ""}`}>
      {icon && <div className="empty-state-icon" aria-hidden="true">{icon}</div>}
      <div className="empty-state-title">{title}</div>
      {hint && <div className="empty-state-hint">{hint}</div>}
      {action && <div className="empty-state-actions">{action}</div>}
    </div>
  );
}
