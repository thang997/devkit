import { useEffect, useMemo, useSyncExternalStore } from "react";
import { ArrowLeftRight } from "lucide-react";
import { appById, appShortcut, orderedApps, subscribeAppOrder } from "../apps/registry";
import type { AppId } from "../apps/types";
import { useT, type TKey } from "../store/lang";
import { useHomeTunnels } from "./HomeDash";
import { goTo, prunePresence, runningApps, usePresence, type PresTab } from "./presence";
import { launchApp } from "./windows";

/**
 * Bảng chuyển nhanh kiểu Alt+Tab (Alt+Q): thẻ = app đang mở ở MỌI cửa sổ (cửa sổ focus gần nhất trước, cửa sổ này đầu
 * tiên), mỗi thẻ liệt kê tab bên trong → chọn đúng tab rồi thả Alt. Hàng dưới: app chưa mở.
 * Phím: giữ Alt bấm Q (Shift+Q lùi) · ←/→ app · ↑/↓ tab · thả Alt / Enter = mở · Esc huỷ. Nút ⇄ ở thanh app mở kiểu
 * "dính" (không cần giữ Alt: Enter / bấm chuột để mở).
 */
const MAX_ROWS = 4;

interface SwState { open: boolean; sticky: boolean; app: number; row: number }
let st: SwState = { open: false, sticky: false, app: 0, row: -1 };
const subs = new Set<() => void>();
const set = (p: Partial<SwState>) => { st = { ...st, ...p }; subs.forEach((f) => f()); };
const sub = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const useSw = () => useSyncExternalStore(sub, () => st);

/** Mở bảng chuyển nhanh (nút ⇄ ở thanh app → kiểu dính). Chọn sẵn app đứng sau app đang xem, như Alt+Tab. */
export function openSwitcher(sticky = true) {
  void prunePresence();
  set({ open: true, sticky, app: 1, row: -1 });
}
const close = () => set({ open: false });

/** App đang được chọn trong bảng (thanh app tô sáng icon tương ứng); null khi bảng đóng. */
export function useSwitcherApp(): AppId | null {
  const s = useSw();
  const presence = usePresence();
  if (!s.open) return null;
  const e = runningApps(presence);
  return e.length ? e[Math.min(s.app, e.length - 1)].id : null;
}

export function SwitcherHost() {
  const s = useSw();
  const presence = usePresence();
  const entries = useMemo(() => runningApps(presence), [presence]);
  const n = entries.length;
  const appIdx = n ? Math.min(s.app, n - 1) : 0;
  const cur = entries[appIdx];
  const rows = cur ? Math.min(cur.tabs.length, MAX_ROWS) : 0;
  const rowIdx = Math.min(s.row, rows - 1);

  // Phím (capture → chạy trước terminal SSH / CodeMirror). Đóng khi cửa sổ mất focus.
  useEffect(() => {
    const commit = () => {
      const e = entries[Math.min(st.app, entries.length - 1)];
      close();
      if (!e) return;
      const tab = st.row >= 0 ? e.tabs[Math.min(st.row, e.tabs.length - 1)]?.id : undefined;
      void goTo(e.id, tab);
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.code === "KeyQ") {
        e.preventDefault();
        e.stopPropagation();
        if (!st.open) { openSwitcher(false); return; }
        const len = Math.max(entries.length, 1);
        set({ app: (Math.min(st.app, len - 1) + (e.shiftKey ? len - 1 : 1)) % len, row: -1 });
        return;
      }
      if (!st.open) return;
      const len = Math.max(entries.length, 1);
      const a = Math.min(st.app, len - 1);
      const r = Math.min(entries[a]?.tabs.length ?? 0, MAX_ROWS);
      const k = e.key;
      if (k === "Escape") close();
      else if (k === "ArrowRight") set({ app: (a + 1) % len, row: -1 });
      else if (k === "ArrowLeft") set({ app: (a + len - 1) % len, row: -1 });
      else if (k === "ArrowDown") set({ row: r ? (st.row + 1 >= r ? -1 : st.row + 1) : -1 });
      else if (k === "ArrowUp") set({ row: r ? (st.row < 0 ? r - 1 : st.row - 1) : -1 });
      else if (k === "Enter") commit();
      else if (k === "Tab") set({ app: (a + (e.shiftKey ? len - 1 : 1)) % len, row: -1 });
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    const onUp = (e: KeyboardEvent) => { if (e.key === "Alt" && st.open && !st.sticky) { e.preventDefault(); commit(); } };
    const onBlur = () => { if (st.open) close(); };
    window.addEventListener("keydown", onDown, true);
    window.addEventListener("keyup", onUp, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onDown, true);
      window.removeEventListener("keyup", onUp, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [entries]);

  if (!s.open) return null;
  return <SwitcherView entries={entries} appIdx={appIdx} rowIdx={rowIdx} sticky={s.sticky} />;
}

type Entry = ReturnType<typeof runningApps>[number];

function SwitcherView({ entries, appIdx, rowIdx, sticky }: { entries: Entry[]; appIdx: number; rowIdx: number; sticky: boolean }) {
  const tr = useT();
  const tunnels = useHomeTunnels();
  const order = useSyncExternalStore(subscribeAppOrder, orderedApps);
  const others = order.filter((a) => !entries.some((e) => e.id === a.id));
  const pick = (id: AppId, tab?: string) => { close(); void goTo(id, tab); };
  const tabText = (t: PresTab) => t.label ?? t.title;

  return (
    <div className="switcher-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
      <div className="switcher" role="dialog" aria-label={tr("shell.swTitle")}>
        <div className="switcher-hint">
          <ArrowLeftRight />
          <span>{tr(sticky ? "shell.swHintSticky" : "shell.swHint")}</span>
          <span className="grow" />
          <span>{tr("shell.swRecentFirst")}</span>
        </div>
        {entries.length ? (
          <div className="switcher-cards">
            {entries.map((e, i) => {
              const app = appById(e.id);
              const unsaved = e.tabs.filter((t) => t.dirty).length;
              const kb = appShortcut(e.id);
              return (
                <div key={e.id} className={`sw-card${i === appIdx ? " on" : ""}`} onMouseDown={(ev) => ev.preventDefault()} onClick={() => pick(e.id)}>
                  <div className="sw-card-h">
                    {app.iconNode}
                    <span className="ellipsis">{tr(`apps.${e.id}.title` as TKey)}</span>
                    <span className="grow" />
                    {i === 0 ? <span className="muted small">{tr("shell.swCurrent")}</span> : kb && <kbd>{kb}</kbd>}
                  </div>
                  {e.tabs.slice(0, MAX_ROWS).map((t, r) => (
                    <button
                      key={t.id}
                      className={`sw-row${i === appIdx && r === rowIdx ? " pick" : ""}${t.id === e.activeTabId ? " cur" : ""}`}
                      title={t.title}
                      onClick={(ev) => { ev.stopPropagation(); pick(e.id, t.id); }}
                    >
                      {t.badge && <span className={`sw-badge ${t.badge.className ?? ""}`}>{t.badge.text}</span>}
                      <span className="ellipsis">{tabText(t)}</span>
                      {t.dirty && <span className="sw-dirty" aria-label={tr("shell.swUnsavedOne")} />}
                      {t.danger && <span className="env-tag prod">PROD</span>}
                    </button>
                  ))}
                  {e.tabs.length > MAX_ROWS && <div className="sw-more">{tr("shell.railMore", { n: e.tabs.length - MAX_ROWS })}</div>}
                  {e.id === "ssh" && tunnels.length > 0 && <div className="sw-more"><span className="sw-tun" />{tr("shell.railTunnels", { n: tunnels.length })}</div>}
                  <div className="sw-foot">
                    {e.tabs.length === 1 ? tr("shell.swTab1") : tr("shell.swTabs", { n: e.tabs.length })}
                    {unsaved > 0 && <> · {tr("shell.swUnsaved", { n: unsaved })}</>}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {others.length > 0 && (
          <div className="switcher-more">
            <span className="switcher-label">{tr("shell.swOpenOther")}</span>
            {others.map((a) => (
              <button key={a.id} onClick={() => { close(); void launchApp(a.id); }}>
                {a.iconNode}{tr(`apps.${a.id}.title` as TKey)}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
