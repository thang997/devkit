import { useSyncExternalStore } from "react";
import { isTauri } from "@tauri-apps/api/core";
import type { AppId, Tab } from "../apps/types";
import { useWorkbench } from "../store/workbench";
import { focusWindow, launchApp } from "./windows";

/**
 * "Cửa sổ nào đang chứa app gì, có những tab nào" — dữ liệu chung của thanh app (AppRail) và bảng chuyển nhanh
 * Alt+Q (Switcher). Mỗi cửa sổ là một JS context riêng → mỗi cửa sổ tự phát bản tóm tắt của mình qua event Tauri
 * `ds-presence` mỗi khi app/tab đổi hoặc cửa sổ được focus; cửa sổ mới mở phát `ds-presence-query` để các cửa sổ
 * khác phát lại. Cửa sổ bị đóng: `ds-presence-bye` (beforeunload) + `prune()` đối chiếu danh sách cửa sổ thật
 * (đóng bằng X có thể không kịp chạy beforeunload).
 * Chỉ tóm tắt hiển thị (tên tab, nhãn, chấm chưa lưu, PROD) — KHÔNG gửi payload của tab.
 */
export interface PresTab {
  id: string;
  title: string;
  label?: string;
  badge?: { text: string; className?: string };
  dirty?: boolean;
  danger?: boolean;
}
export interface PresApp { id: AppId; tabs: PresTab[]; activeTabId: string | null }
export interface Presence {
  label: string;
  /** App đang hiển thị trong cửa sổ (null = màn hình chính). */
  active: AppId | null;
  apps: PresApp[];
  /** Lần cuối cửa sổ được focus (sắp "gần nhất trước" cho Alt+Q). */
  focusedAt: number;
}

let me = "main";
let focusedAt = Date.now();
const all = new Map<string, Presence>();
let snapshot: Presence[] = [];
const subs = new Set<() => void>();
const changed = () => { snapshot = [...all.values()]; subs.forEach((f) => f()); };

const tabSummary = (t: Tab): PresTab => ({ id: t.id, title: t.title, label: t.label, badge: t.badge, dirty: t.dirty || undefined, danger: t.danger || undefined });

function mine(): Presence {
  const s = useWorkbench.getState();
  return {
    label: me,
    active: s.activeApp,
    apps: s.mounted.map((id) => ({ id, tabs: s.apps[id].tabs.map(tabSummary), activeTabId: s.apps[id].activeTabId })),
    focusedAt,
  };
}

/** Nhận bản tóm tắt của một cửa sổ (từ event; cảnh chụp màn hình gọi thẳng để giả lập cửa sổ khác). */
export function receivePresence(p: Presence) {
  if (!p.apps.length) all.delete(p.label);
  else all.set(p.label, p);
  changed();
}

let lastSent = "";
let sendTimer: ReturnType<typeof setTimeout> | undefined;
function publish(now = false) {
  clearTimeout(sendTimer);
  const run = () => {
    const p = mine();
    const json = JSON.stringify(p);
    // Bản của chính cửa sổ này luôn cập nhật tại chỗ (cũng là đường duy nhất khi chạy ngoài Tauri).
    receivePresence(p);
    if (json === lastSent || !isTauri()) return;
    lastSent = json;
    void import("@tauri-apps/api/event").then(({ emit }) => emit("ds-presence", p)).catch(() => {});
  };
  if (now) run(); else sendTimer = setTimeout(run, 150);
}

/** Bỏ các cửa sổ không còn tồn tại. */
export async function prunePresence() {
  if (!isTauri()) return;
  try {
    const { getAllWebviewWindows } = await import("@tauri-apps/api/webviewWindow");
    const live = new Set((await getAllWebviewWindows()).map((w) => w.label));
    let drop = false;
    for (const l of all.keys()) if (!live.has(l)) { all.delete(l); drop = true; }
    if (drop) changed();
  } catch { /* bỏ qua */ }
}

let started = false;
/** Gọi một lần ở mỗi cửa sổ giao diện (Shell). */
export function initPresence() {
  if (started) return;
  started = true;
  // Chỉ phát khi phần liên quan đổi (app / tab / nhãn tab), không phải mỗi lần log hay panel đổi.
  let prev = useWorkbench.getState();
  useWorkbench.subscribe((s) => {
    if (s.activeApp === prev.activeApp && s.mounted === prev.mounted && s.apps === prev.apps) return;
    prev = s;
    publish();
  });
  window.addEventListener("focus", () => { focusedAt = Date.now(); publish(true); void prunePresence(); });
  if (!isTauri()) { publish(true); return; }
  void (async () => {
    const [{ getCurrentWebviewWindow }, { listen, emit }] = await Promise.all([import("@tauri-apps/api/webviewWindow"), import("@tauri-apps/api/event")]);
    me = getCurrentWebviewWindow().label;
    if (me === "mcp") return;
    await listen<Presence>("ds-presence", (e) => { if (e.payload.label !== me) receivePresence(e.payload); });
    await listen<string>("ds-presence-query", (e) => { if (e.payload !== me) { lastSent = ""; publish(true); } });
    await listen<string>("ds-presence-bye", (e) => { if (all.delete(e.payload)) changed(); });
    await listen<{ label: string; app: AppId; tab?: string }>("ds-presence-go", (e) => { if (e.payload.label === me) goLocal(e.payload.app, e.payload.tab); });
    window.addEventListener("beforeunload", () => { void emit("ds-presence-bye", me); });
    publish(true);
    await emit("ds-presence-query", me);
  })().catch(() => {});
}

function goLocal(app: AppId, tab?: string) {
  const s = useWorkbench.getState();
  s.setLauncher(false);
  if (s.activeApp !== app) s.openApp(app);
  if (tab && s.apps[app].tabs.some((t) => t.id === tab)) s.focusTab(tab);
}

/** Đi tới app (và tab, nếu có): ở cửa sổ này → chuyển tại chỗ; ở cửa sổ khác → bảo nó chuyển + đưa lên trước;
 *  chưa mở ở đâu → `launchApp` (mở cửa sổ mới). */
export async function goTo(app: AppId, tab?: string) {
  const s = useWorkbench.getState();
  if (s.activeApp === app || s.mounted.includes(app)) return goLocal(app, tab);
  const owner = snapshot.find((p) => p.label !== me && p.apps.some((a) => a.id === app));
  if (owner && isTauri()) {
    const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    const w = await WebviewWindow.getByLabel(owner.label);
    if (w) {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("ds-presence-go", { label: owner.label, app, tab });
      await focusWindow(w);
      return;
    }
    all.delete(owner.label);
    changed();
  }
  await launchApp(app);
}

const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
export const usePresence = () => useSyncExternalStore(sub, () => snapshot);
export const myWindowLabel = () => me;

/** Mọi app đang mở (mọi cửa sổ), cửa sổ focus gần nhất trước; cửa sổ này luôn đứng đầu. */
export function runningApps(list: Presence[]): (PresApp & { label: string; focusedAt: number })[] {
  const out: (PresApp & { label: string; focusedAt: number })[] = [];
  const sorted = [...list].sort((a, b) => (a.label === me ? -1 : b.label === me ? 1 : b.focusedAt - a.focusedAt));
  for (const p of sorted) {
    // Trong một cửa sổ: app đang hiển thị trước.
    const apps = [...p.apps].sort((a, b) => (a.id === p.active ? -1 : b.id === p.active ? 1 : 0));
    for (const a of apps) if (!out.some((o) => o.id === a.id)) out.push({ ...a, label: p.label, focusedAt: p.focusedAt });
  }
  return out;
}
