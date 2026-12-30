import { useEffect, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { APPS, appShortcut, loadApp, orderedApps, subscribeAppOrder } from "../apps/registry";
import { useLang, useT, type TKey } from "../store/lang";
import { getRecent, removeRecent, subscribeRecent } from "../store/recent";
import { openRecent } from "./recentOpen";
import { launchApp } from "./windows";
import { useHomeTunnels, useRelTime } from "./HomeDash";

const RECENT_DOCK = 5;

/** Giờ:phút hiện tại, cập nhật đúng lúc sang phút mới. */
function useClock(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    let t: ReturnType<typeof setTimeout>;
    const tick = () => { setNow(new Date()); t = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50); };
    t = setTimeout(tick, 60_000 - (Date.now() % 60_000) + 50);
    return () => clearTimeout(t);
  }, []);
  return now;
}

/** ←/→ (và Home/End) đi giữa các nút trong dock; ↑ về ô tìm. */
function dockKeys(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(".dock-app")];
  const i = items.indexOf(document.activeElement as HTMLElement);
  let j = -1;
  if (e.key === "ArrowRight") j = Math.min(i + 1, items.length - 1);
  else if (e.key === "ArrowLeft") j = Math.max(i - 1, 0);
  else if (e.key === "Home") j = 0;
  else if (e.key === "End") j = items.length - 1;
  else if (e.key === "ArrowUp") { e.preventDefault(); document.querySelector<HTMLElement>(".home-dock .launcher input")?.focus(); return; }
  else if (e.key === "ArrowDown") { e.preventDefault(); document.querySelector<HTMLElement>(".home-dock .dock-chip")?.focus(); return; }
  if (j < 0) return;
  e.preventDefault();
  items[j]?.focus();
}

/**
 * Màn hình chính kiểu tối giản (Settings → Chung → Kiểu màn hình chính = Tối giản): đồng hồ lớn + ngày, ô tìm (chính `box` của
 * Launcher — gõ chữ thì danh sách kết quả hiện ngay dưới, ẩn dock), hàng icon app kiểu dock (thứ tự `orderedApps`), chip
 * "Gần đây", chip tunnel đang chạy. Nền gradient `.home-grad` / ảnh nền người dùng.
 */
export function HomeDock({ box, searching, version, backdrop }: { box: ReactNode; searching: boolean; version: string | null; backdrop: ReactNode }) {
  const tr = useT();
  const lang = useLang();
  const now = useClock();
  const recent = useSyncExternalStore(subscribeRecent, getRecent);
  const appOrder = useSyncExternalStore(subscribeAppOrder, orderedApps);
  const tunnels = useHomeTunnels();
  const rel = useRelTime(true);
  const time = now.toLocaleTimeString(lang, { hour: "2-digit", minute: "2-digit", hour12: false });
  const date = now.toLocaleDateString(lang, { weekday: "long", day: "numeric", month: "long" });

  return (
    <div className={`home home-dock ${searching ? "searching" : ""}`}>
      <div className="home-grad" aria-hidden="true" />
      {backdrop}
      <div className="dock-wrap">
        <div className="dock-clock">
          <div className="dock-time">{time}</div>
          <div className="dock-date">{date} · Dev Kit{version && ` v${version}`}</div>
        </div>
        {box}
        {!searching && (
          <>
            <div className="dock" role="toolbar" aria-label={tr("shell.sectionApps")} onKeyDown={dockKeys}>
              {appOrder.map((a) => (
                <button
                  key={a.id}
                  className="dock-app"
                  title={`${tr(`apps.${a.id}.description` as TKey)}${appShortcut(a.id) ? ` (${appShortcut(a.id)})` : ""}`}
                  onClick={() => void launchApp(a.id)}
                  onMouseEnter={() => void loadApp(a.id).catch(() => {})}
                  onFocus={() => void loadApp(a.id).catch(() => {})}
                >
                  <span className="dock-ic">{a.iconNode ?? a.icon}</span>
                  <span className="dock-name">{tr(`apps.${a.id}.title` as TKey)}</span>
                </button>
              ))}
            </div>
            {(recent.length > 0 || tunnels.length > 0) && (
              <div className="dock-chips">
                {recent.slice(0, RECENT_DOCK).map((r) => (
                  <span
                    key={r.key}
                    className={`dock-chip ${r.danger ? "prod" : ""}`}
                    tabIndex={0}
                    role="button"
                    title={`${tr(`apps.${r.appId}.title` as TKey)} · ${rel(r.ts)}`}
                    onClick={() => void openRecent(r)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") void openRecent(r);
                      else if (e.key === "Delete") removeRecent(r.key);
                      else if (e.key === "ArrowUp") { e.preventDefault(); document.querySelector<HTMLElement>(".home-dock .dock-app")?.focus(); }
                    }}
                  >
                    <span className="dock-chip-ic">{APPS.find((a) => a.id === r.appId)?.iconNode}</span>
                    {r.badge && <span className={`launcher-recent-badge ${r.badge.className ?? ""}`}>{r.badge.text}</span>}
                    <span className="ellipsis">{r.title}</span>
                    {r.danger && <span className="env-tag prod">PROD</span>}
                    <span className="dock-chip-time">{rel(r.ts)}</span>
                    <button
                      className="launcher-close"
                      tabIndex={-1}
                      title={tr("shell.removeFromRecent")}
                      aria-label={tr("shell.removeFromRecent")}
                      onClick={(e) => { e.stopPropagation(); removeRecent(r.key); }}
                    >
                      <X />
                    </button>
                  </span>
                ))}
                {tunnels.length > 0 && (
                  <span
                    className="dock-chip"
                    tabIndex={0}
                    role="button"
                    title={tunnels.map((t) => `${t.name} — localhost:${t.localPort}`).join("\n")}
                    onClick={() => void launchApp("ssh")}
                    onKeyDown={(e) => { if (e.key === "Enter") void launchApp("ssh"); }}
                  >
                    <span className={`home-dot ${tunnels.every((t) => t.status === "running") ? "ok" : "warn"}`} />
                    {tr("shell.homeTunnelsRunning", { n: tunnels.length })}
                  </span>
                )}
              </div>
            )}
            <div className="dock-hint">
              {tr("shell.dockHint")} · <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> {tr("shell.jumpsStraightToAnApp")}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
