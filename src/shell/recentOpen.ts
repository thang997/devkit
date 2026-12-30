import { isTauri } from "@tauri-apps/api/core";
import { recentKey, type RecentItem } from "../store/recent";
import { useWorkbench } from "../store/workbench";
import { launchApp } from "./windows";

/**
 * Mở lại một mục "Gần đây" của launcher. App của mục đang chạy trong cửa sổ này → mở tại chỗ; không thì `launchApp`
 * (đưa cửa sổ của app lên / mở cửa sổ mới) rồi nhờ cửa sổ đó mở tab: event `ds-recent-open` (cửa sổ đang chạy) +
 * mốc localStorage `devkit.recent.pending` (cửa sổ vừa tạo chưa kịp nghe event — đọc lúc khởi động, hạn 20s).
 * Mở hai lần không sao: `openLocal` thấy tab đã có thì chỉ chuyển sang.
 */
const PENDING_KEY = "devkit.recent.pending";

/** Mở tab của mục trong cửa sổ NÀY: tab còn (cùng id hoặc cùng nội dung) → chuyển sang; không thì mở tab mới cùng payload. */
export function openLocal(r: RecentItem) {
  const s = useWorkbench.getState();
  const tabs = s.apps[r.appId]?.tabs ?? [];
  const hit = tabs.find((t) => t.id === r.id) ?? tabs.find((t) => recentKey(t) === r.key);
  if (hit) s.focusTab(hit.id);
  // fromRecent: app tự lấy lại bản đang lưu nếu có (HTTP: request đã lưu theo savedId — payload ở đây là bản chụp lúc mở).
  else s.openTab({ id: r.id, appId: r.appId, title: r.title, payload: { ...r.payload, fromRecent: true }, danger: r.danger, label: r.label, badge: r.badge });
}

async function myLabel() {
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  return getCurrentWebviewWindow().label;
}

export async function openRecent(r: RecentItem) {
  const s = useWorkbench.getState();
  s.setLauncher(false);
  if (!isTauri() || s.activeApp === r.appId || s.mounted.includes(r.appId)) return openLocal(r);
  // null = vừa tạo cửa sổ mới `app-<id>` (xem launchApp).
  const target = (await launchApp(r.appId)) ?? `app-${r.appId}`;
  const me = await myLabel();
  if (target === me) return openLocal(r);
  try { localStorage.setItem(PENDING_KEY, JSON.stringify({ label: target, item: r, ts: Date.now() })); } catch { /* bỏ qua */ }
  const { emitTo } = await import("@tauri-apps/api/event");
  await emitTo(target, "ds-recent-open", r).catch(() => {});
}

function takePending(me: string): RecentItem | null {
  try {
    const p = JSON.parse(localStorage.getItem(PENDING_KEY) ?? "null") as { label: string; item: RecentItem; ts: number } | null;
    if (!p || p.label !== me) return null;
    localStorage.removeItem(PENDING_KEY);
    return Date.now() - p.ts < 20_000 ? p.item : null;
  } catch {
    return null;
  }
}

let started = false;
/** Nghe yêu cầu mở mục gần đây từ cửa sổ khác (gọi một lần ở mỗi cửa sổ giao diện — Launcher.tsx cấp module). */
export function initRecentBridge() {
  if (started || !isTauri()) return;
  started = true;
  void (async () => {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const w = getCurrentWebviewWindow();
    if (w.label === "mcp") return;
    await w.listen<RecentItem>("ds-recent-open", (e) => { takePending(w.label); openLocal(e.payload); });
    const p = takePending(w.label);
    if (p) openLocal(p);
  })().catch(() => {});
}
