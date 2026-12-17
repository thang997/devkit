/** Nút đồng bộ chính trên thanh công cụ (kiểu GitHub Desktop): MỘT nút đổi theo trạng thái nhánh (thuần, có test). */

export type SyncKind = "push" | "pull" | "publish" | "fetch";

export interface SyncState {
  kind: SyncKind;
  /** Số commit cần đẩy / kéo (0 với fetch / publish). */
  n: number;
}

/**
 * - chưa có status / detached HEAD → Fetch
 * - nhánh chưa có upstream → Publish branch
 * - remote có commit mới (kể cả khi hai bên lệch nhau) → Pull trước
 * - có commit chưa đẩy → Push
 * - còn lại → Fetch
 */
export function syncState(s: { branch: string | null; upstream: string | null; ahead: number; behind: number } | null): SyncState {
  if (!s || !s.branch) return { kind: "fetch", n: 0 };
  if (!s.upstream) return { kind: "publish", n: 0 };
  if (s.behind > 0) return { kind: "pull", n: s.behind };
  if (s.ahead > 0) return { kind: "push", n: s.ahead };
  return { kind: "fetch", n: 0 };
}

/** Giới hạn độ dài dòng tiêu đề commit (quy ước git: ≤ 72 ký tự). */
export const SUMMARY_LIMIT = 72;

/** Ghép tiêu đề + mô tả thành message commit (mô tả rỗng → chỉ tiêu đề). */
export function joinMessage(summary: string, description: string): string {
  const s = summary.trim();
  const d = description.replace(/\s+$/, "").replace(/^\n+/, "");
  return d.trim() ? `${s}\n\n${d}` : s;
}

/** Tách message commit thành tiêu đề (dòng đầu) + mô tả (phần còn lại, bỏ dòng trống đầu). */
export function splitMessage(msg: string): { summary: string; description: string } {
  const i = msg.indexOf("\n");
  if (i < 0) return { summary: msg.trim(), description: "" };
  return { summary: msg.slice(0, i).trim(), description: msg.slice(i + 1).replace(/^\s*\n/, "").replace(/\s+$/, "") };
}
