import { useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { History, Settings2, Upload, X } from "lucide-react";
import { APPS, appShortcut, loadApp, orderedApps, subscribeAppOrder } from "../apps/registry";
import type { AppManifest } from "../apps/types";
import { useWorkbench } from "../store/workbench";
import { useLang, useT, type TKey } from "../store/lang";
import { getRecent, removeRecent, subscribeRecent } from "../store/recent";
import { openRecent } from "./recentOpen";
import { launchApp } from "./windows";
import { listNav, rowKey } from "./listNav";
import { Empty } from "./Empty";
import { importConfig } from "./configTransfer";

/** Một tunnel đang bật (Rust `tunsup::tunnel_bg_home`, nhóm quyền shell). */
export interface HomeTunnel { id: string; name: string; status: string; localPort: number; host: string }

const GROUPS: { key: NonNullable<AppManifest["group"]>; label: TKey }[] = [
  { key: "dev", label: "shell.homeGroupDev" },
  { key: "infra", label: "shell.homeGroupInfra" },
  { key: "doc", label: "shell.homeGroupDoc" },
];
const RECENT_HOME = 8;

/** Tunnel nền đang chạy: đọc lúc mở + mỗi khi Rust báo đổi trạng thái (`ssh-tunnel-state` phát tới mọi cửa sổ). */
export function useHomeTunnels(): HomeTunnel[] {
  const [list, setList] = useState<HomeTunnel[]>([]);
  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = () => void invoke<HomeTunnel[]>("tunnel_bg_home").then((l) => { if (alive) setList(Array.isArray(l) ? l : []); }, () => {});
    load();
    // Gộp loạt sự kiện (mở nhiều tunnel cùng lúc) thành một lần đọc.
    const un = listen("ssh-tunnel-state", () => { clearTimeout(timer); timer = setTimeout(load, 250); });
    return () => { alive = false; clearTimeout(timer); void un.then((f) => f()); };
  }, []);
  return list;
}

/** "2 phút trước" theo ngôn ngữ app; cập nhật mỗi phút. `short` = dạng gọn ("2 min ago") cho chip nhỏ. */
export function useRelTime(short = false): (ts: number) => string {
  const lang = useLang();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(t); }, []);
  return useMemo(() => {
    const f = new Intl.RelativeTimeFormat(lang, { numeric: "auto", style: short ? "short" : "long" });
    return (ts: number) => {
      const s = Math.round((ts - now) / 1000);
      const a = Math.abs(s);
      if (a < 60) return f.format(0, "second");
      if (a < 3600) return f.format(Math.round(s / 60), "minute");
      if (a < 86400) return f.format(Math.round(s / 3600), "hour");
      return f.format(Math.round(s / 86400), "day");
    };
  }, [lang, now, short]);
}

/**
 * Màn hình chính (cổng chào) dạng bảng điều khiển hai cột — chỉ ở cửa sổ chưa vào app; Ctrl+Space trong app vẫn là danh sách.
 * Trái: tên + lời chào, ô tìm (`box` của Launcher — gõ chữ thì hiện danh sách kết quả như cũ, thay cho các khối bên dưới),
 * "Tiếp tục" (mục gần đây), "Đang chạy nền" (tunnel). Phải: app theo nhóm, chân trang Settings / nhập cấu hình / phím tắt.
 */
export function HomeDash({ box, searching, version, backdrop }: { box: ReactNode; searching: boolean; version: string | null; backdrop: ReactNode }) {
  const tr = useT();
  const recent = useSyncExternalStore(subscribeRecent, getRecent);
  const appOrder = useSyncExternalStore(subscribeAppOrder, orderedApps);
  const tunnels = useHomeTunnels();
  const rel = useRelTime();
  const h = new Date().getHours();
  const hello = tr(h < 12 ? "shell.helloMorning" : h < 18 ? "shell.helloAfternoon" : "shell.helloEvening");
  const appTitle = (a: AppManifest) => tr(`apps.${a.id}.title` as TKey);
  const appIcon = (id: string) => APPS.find((a) => a.id === id)?.iconNode;

  return (
    <div className="home home-dash">
      <div className="home-grad" aria-hidden="true" />
      {backdrop}
      <aside className="home-left">
        <div className="home-brand">
          <h1>Dev Kit{version && <span className="home-version">v{version}</span>}</h1>
          <div className="home-hello">{hello}</div>
        </div>
        {box}
        {!searching && (
          <>
            <section className="home-sec">
              <div className="home-label">{tr("shell.homeContinue")}</div>
              {recent.length ? (
                <div className="home-list" onKeyDown={(e) => listNav(e, { row: ".home-row" })}>
                  {recent.slice(0, RECENT_HOME).map((r) => (
                    <div
                      key={r.key}
                      className={`home-row ${r.danger ? "prod" : ""}`}
                      tabIndex={0}
                      title={r.title}
                      onClick={() => void openRecent(r)}
                      onKeyDown={(e) => rowKey(e, { Enter: () => void openRecent(r), Delete: () => removeRecent(r.key) })}
                    >
                      <span className="home-row-ic">{appIcon(r.appId)}</span>
                      <span className="home-row-text">
                        <span className="ellipsis">
                          {r.badge && <span className={`launcher-recent-badge ${r.badge.className ?? ""}`}>{r.badge.text}</span>}
                          {r.title}
                        </span>
                        <span className="home-row-sub ellipsis">{tr(`apps.${r.appId}.title` as TKey)} · {rel(r.ts)}</span>
                      </span>
                      {r.danger && <span className="env-tag prod">PROD</span>}
                      <button
                        className="launcher-close"
                        title={tr("shell.removeFromRecent")}
                        aria-label={tr("shell.removeFromRecent")}
                        onClick={(e) => { e.stopPropagation(); removeRecent(r.key); }}
                      >
                        <X />
                      </button>
                    </div>
                  ))}
                </div>
              ) : (
                <Empty size="sm" icon={<History />} title={tr("shell.homeNoRecentTitle")} hint={tr("shell.homeNoRecentHint")} />
              )}
            </section>
            {tunnels.length > 0 && (
              <section className="home-sec">
                <div className="home-label">{tr("shell.homeRunning")}</div>
                <div className="home-list" onKeyDown={(e) => listNav(e, { row: ".home-row" })}>
                  {tunnels.map((t) => (
                    <div
                      key={t.id}
                      className="home-row"
                      tabIndex={0}
                      title={tr("shell.homeOpenSsh")}
                      onClick={() => void launchApp("ssh")}
                      onKeyDown={(e) => rowKey(e, { Enter: () => void launchApp("ssh") })}
                    >
                      <span className={`home-dot ${t.status === "running" ? "ok" : "warn"}`} />
                      <span className="home-row-text">
                        <span className="ellipsis">{t.name}</span>
                        <span className="home-row-sub ellipsis">localhost:{t.localPort} · {t.host}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </>
        )}
      </aside>
      <main className="home-right">
        {GROUPS.map((g) => {
          const apps = appOrder.filter((a) => a.group === g.key);
          if (!apps.length) return null;
          return (
            <section key={g.key} className="home-sec">
              <div className="home-label">{tr(g.label)}</div>
              <div className="home-grid">
                {apps.map((a) => (
                  <button
                    key={a.id}
                    className="home-app"
                    onClick={() => void launchApp(a.id)}
                    onMouseEnter={() => void loadApp(a.id).catch(() => {})}
                    title={tr(`apps.${a.id}.description` as TKey)}
                  >
                    <span className="home-app-ic">{a.iconNode ?? a.icon}</span>
                    <span className="home-app-text">
                      <b className="ellipsis">{appTitle(a)}</b>
                      <span className="ellipsis">{tr(`apps.${a.id}.description` as TKey)}</span>
                    </span>
                    {appShortcut(a.id) && <kbd>{appShortcut(a.id)}</kbd>}
                  </button>
                ))}
              </div>
            </section>
          );
        })}
        <footer className="home-foot">
          <button onClick={() => void launchApp("settings")}><Settings2 />{tr("apps.settings.title")}</button>
          <button onClick={() => void importConfig().catch((e) => { const s = useWorkbench.getState(); s.log(`✗ ${e instanceof Error ? e.message : String(e)}`); if (!s.panelOpen) s.togglePanel(); })}>
            <Upload />{tr("shell.importConfigFromFile")}
          </button>
          <span className="grow" />
          <span className="muted small">
            <kbd>Ctrl</kbd>+<kbd>1</kbd>…<kbd>9</kbd> {tr("shell.jumpsStraightToAnApp")} · <kbd>F1</kbd> {tr("keys.title")}
          </span>
        </footer>
      </main>
    </div>
  );
}
