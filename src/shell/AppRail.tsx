import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ArrowLeftRight, ExternalLink, X } from "lucide-react";
import { appById, appShortcut, orderedApps, subscribeAppOrder } from "../apps/registry";
import type { AppId } from "../apps/types";
import { runQuitGuards, useWorkbench } from "../store/workbench";
import { ContextMenu } from "./ContextMenu";
import { launchApp } from "./windows";
import { useT, type TKey } from "../store/lang";
import { useHomeTunnels, type HomeTunnel } from "./HomeDash";
import { goTo, prunePresence, usePresence, type PresApp } from "./presence";
import { openSwitcher, useSwitcherApp } from "./Switcher";

/**
 * Thanh app dọc ở mép trái mọi cửa sổ app (kiểu Activity Bar của VS Code): một cú bấm là sang app khác (đã có cửa sổ thì
 * đưa lên, chưa có thì mở), rê chuột xem tab/phiên bên trong app và bấm thẳng tới tab. Vạch trái = app đang mở ở một cửa
 * sổ nào đó; số trên icon SSH = tunnel đang chạy nền. Dữ liệu chung với Alt+Q (presence.ts). Ẩn/hiện: Ctrl+Alt+B /
 * Settings → Chung (store/rail.ts). Thứ tự theo `devkit.appOrder`; nhóm Tài liệu & media đứng sau vạch ngăn, Settings ở đáy.
 */
const POP_ROWS = 8;

export const AppRail = memo(function AppRail() {
  const tr = useT();
  const activeApp = useWorkbench((s) => s.activeApp);
  const order = useSyncExternalStore(subscribeAppOrder, orderedApps);
  const presence = usePresence();
  const tunnels = useHomeTunnels();
  const swApp = useSwitcherApp();
  const [hover, setHover] = useState<{ id: AppId; top: number } | null>(null);
  const [menu, setMenu] = useState<{ id: AppId; x: number; y: number } | null>(null);
  const mounted = useWorkbench((s) => s.mounted);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const running = (id: AppId): PresApp | undefined => {
    for (const p of presence) { const a = p.apps.find((x) => x.id === id); if (a) return a; }
    return undefined;
  };
  const enter = (id: AppId, el: HTMLElement) => {
    clearTimeout(timer.current);
    const top = el.getBoundingClientRect().top;
    // Đã mở popover của app khác → đổi ngay; chưa mở → chờ một nhịp (lướt chuột qua thanh không bật popover).
    if (hover) setHover({ id, top });
    else timer.current = setTimeout(() => { void prunePresence(); setHover({ id, top }); }, 250);
  };
  const leave = () => { clearTimeout(timer.current); timer.current = setTimeout(() => setHover(null), 160); };
  const keep = () => clearTimeout(timer.current);

  const main = order.filter((a) => a.id !== "settings" && a.group !== "doc");
  const docs = order.filter((a) => a.group === "doc");

  const item = (id: AppId) => {
    const run = running(id);
    const badge = id === "ssh" && tunnels.length ? tunnels.length : 0;
    const name = tr(`apps.${id}.title` as TKey);
    return (
      <button
        key={id}
        className={`rail-item${id === activeApp ? " on" : ""}${id === swApp || hover?.id === id ? " hov" : ""}`}
        aria-label={name}
        aria-current={id === activeApp ? "page" : undefined}
        onMouseEnter={(e) => enter(id, e.currentTarget)}
        onMouseLeave={leave}
        // Shift+bấm = mở trong cửa sổ riêng (đặt cạnh nhau / màn hình khác); chuột phải = menu.
        onClick={(e) => { setHover(null); void (e.shiftKey ? launchApp(id, { newWindow: true }) : goTo(id)); }}
        onContextMenu={(e) => { e.preventDefault(); setHover(null); setMenu({ id, x: e.clientX, y: e.clientY }); }}
      >
        {run && <span className="rail-run" />}
        {appById(id).iconNode}
        {badge > 0 && <span className="rail-n">{badge}</span>}
      </button>
    );
  };

  return (
    <nav className="app-rail" aria-label={tr("shell.railLabel")}>
      {main.map((a) => item(a.id))}
      {docs.length > 0 && <span className="rail-sep" />}
      {docs.map((a) => item(a.id))}
      <span className="grow" />
      <button className="rail-item" title={tr("shell.railSwitch")} aria-label={tr("shell.railSwitch")} onClick={() => openSwitcher(true)}><ArrowLeftRight /></button>
      {item("settings")}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            { id: "pop", icon: <ExternalLink />, label: tr("shell.railPopOut"), hint: "Shift+Click", action: () => void launchApp(menu.id, { newWindow: true }) },
            {
              id: "close",
              icon: <X />,
              label: tr("shell.railCloseApp"),
              disabled: !mounted.includes(menu.id),
              action: () => { const id = menu.id; void runQuitGuards(id).then((ok) => { if (ok) useWorkbench.getState().unloadApp(id); }); },
            },
          ]}
        />
      )}
      {hover && (
        <RailPop
          id={hover.id}
          top={hover.top}
          run={running(hover.id)}
          tunnels={hover.id === "ssh" ? tunnels : []}
          onEnter={keep}
          onLeave={leave}
          onPick={(tab) => { setHover(null); void goTo(hover.id, tab); }}
        />
      )}
    </nav>
  );
});

function RailPop({ id, top, run, tunnels, onEnter, onLeave, onPick }: {
  id: AppId; top: number; run?: PresApp; tunnels: HomeTunnel[];
  onEnter: () => void; onLeave: () => void; onPick: (tab?: string) => void;
}) {
  const tr = useT();
  const kb = appShortcut(id);
  const tabs = run?.tabs ?? [];
  // Không tràn khỏi đáy cửa sổ.
  const style = { top: Math.max(4, Math.min(top, window.innerHeight - 60 - Math.min(tabs.length, POP_ROWS) * 30 - (tunnels.length ? 30 : 0) - 70)) };
  return (
    <div className="rail-pop" style={style} onMouseEnter={onEnter} onMouseLeave={onLeave} role="menu">
      <div className="rail-pop-h">
        {appById(id).iconNode}
        <span className="ellipsis">{tr(`apps.${id}.title` as TKey)}</span>
        <span className="grow" />
        {kb && <kbd>{kb}</kbd>}
      </div>
      {tabs.slice(0, POP_ROWS).map((t) => (
        <button key={t.id} role="menuitem" className={`rail-pop-row${t.id === run?.activeTabId ? " cur" : ""}`} title={t.title} onClick={() => onPick(t.id)}>
          {t.badge && <span className={`sw-badge ${t.badge.className ?? ""}`}>{t.badge.text}</span>}
          <span className="ellipsis">{t.label ?? t.title}</span>
          {t.dirty && <span className="sw-dirty" />}
          {t.danger && <span className="env-tag prod">PROD</span>}
        </button>
      ))}
      {tabs.length > POP_ROWS && <div className="rail-pop-note">{tr("shell.railMore", { n: tabs.length - POP_ROWS })}</div>}
      {tunnels.length > 0 && (
        <button role="menuitem" className="rail-pop-row" onClick={() => onPick()}>
          <span className="sw-tun" />
          <span className="ellipsis">{tr("shell.railTunnels", { n: tunnels.length })}</span>
          <span className="muted small ellipsis">{tunnels.slice(0, 2).map((x) => `:${x.localPort}`).join(" ")}</span>
        </button>
      )}
      <div className="rail-pop-note">{tr(run ? (tabs.length ? "shell.railHint" : "shell.railNoTabs") : "shell.railNotOpen")}</div>
    </div>
  );
}
