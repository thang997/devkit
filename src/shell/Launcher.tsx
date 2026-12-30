import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { openShortcutsSheet } from "./ShortcutsSheet";
import { X } from "lucide-react";
import { APPS, appShortcut, loadApp, loadedApp, moveApp, orderedApps, resetAppOrder, subscribeAppOrder } from "../apps/registry";
import type { AppManifest, Command } from "../apps/types";
import { reopenClosedTab, useWorkbench } from "../store/workbench";
import { fold, Hl } from "./Highlight";
import { toast } from "./clipboard";
import { t, tIn, useLang, useT, type TKey } from "../store/lang";
import { checkForUpdate, useAppVersion } from "./updater";
import { exportConfig, importConfig } from "./configTransfer";
import { launchApp } from "./windows";
import { useHomeBg } from "../store/homeBg";
import { clearRecent, getRecent, removeRecent, subscribeRecent, type RecentItem } from "../store/recent";
import { initRecentBridge, openRecent } from "./recentOpen";
import { HomeDash } from "./HomeDash";
import { HomeDock } from "./HomeDock";
import { useHomeStyle } from "../store/homeStyle";

// Mỗi cửa sổ giao diện nạp Launcher (Shell import tĩnh) → nghe yêu cầu "mở mục gần đây" từ cửa sổ khác.
initRecentBridge();
/** Số mục "Gần đây" hiện khi ô tìm trống. */
const RECENT_SHOWN = 5;

/** Ảnh nền màn hình chính (Settings → Chung): ảnh phủ kín + lớp màu nền theme (làm tối) + làm mờ tuỳ chọn. */
function HomeBackdrop() {
  const { url, prefs } = useHomeBg();
  if (!url) return null;
  return (
    <div className="home-bg" aria-hidden="true" style={{ ["--home-dim" as string]: prefs.dim }}>
      <div className="home-bg-img" style={{ backgroundImage: `url("${url}")`, filter: prefs.blur ? `blur(${prefs.blur}px)` : undefined, transform: prefs.blur ? "scale(1.08)" : undefined }} />
    </div>
  );
}

/**
 * Ảnh nền trong app (ngoài màn hình chính): lớp ảnh mờ PHỦ LÊN toàn cửa sổ, không nhận chuột (kiểu extension "background"
 * của VS Code) — app nào cũng có nền đặc riêng (pane, lưới, terminal, editor…) nên đặt ảnh bên dưới sẽ không thấy.
 * Độ đậm theo thanh "Làm tối" × hệ số theo theme (`--app-bg-k` ở styles.css: tối 0.3, sáng 0.12 + multiply).
 */
export function AppBackdrop() {
  const { url, prefs } = useHomeBg();
  // Không có ảnh nền → phủ gradient xanh–tím của màn hình chính (blend screen/multiply: chỉ nhuộm nền, chữ giữ nguyên độ tương phản).
  if (!url) return <div className="app-grad" aria-hidden="true" />;
  return (
    <div className="app-bg" aria-hidden="true" style={{ ["--app-bg-a" as string]: 1 - prefs.dim }}>
      <div className="home-bg-img" style={{ backgroundImage: `url("${url}")`, filter: prefs.blur ? `blur(${prefs.blur}px)` : undefined, transform: prefs.blur ? "scale(1.08)" : undefined }} />
    </div>
  );
}

const matches = (hay: string, words: string[]) => {
  const h = fold(hay);
  return words.every((w) => h.includes(w));
};

/** Chạy xuất/nhập cấu hình: xong → ghi Output + thông báo nhỏ (đường dẫn file); lỗi → mở panel Output (không popup). */
async function runTransfer(s: ReturnType<typeof useWorkbench.getState>, job: () => Promise<{ msg: string; path: string } | null | false | undefined>) {
  try {
    const r = await job();
    if (r) { s.log(r.msg); toast(t("shell.configExported"), { detail: r.path }); }
  } catch (e) {
    s.log(`✗ ${e instanceof Error ? e.message : String(e)}`);
    if (!useWorkbench.getState().panelOpen) s.togglePanel();
  }
}

type Item = { kind: "recent"; r: RecentItem } | { kind: "app"; app: AppManifest } | { kind: "cmd"; cmd: Command };
const SECTION: Record<Item["kind"], TKey> = { recent: "shell.sectionRecent", app: "shell.sectionApps", cmd: "shell.sectionCommands" };

/**
 * Launcher: danh sách app + ô tìm kiếm.
 * - `inline`: màn hình chính khi chưa vào app nào.
 * - overlay (Ctrl+Space) khi đang ở trong app: chọn app khác hoặc chạy lệnh.
 */
export function Launcher({ inline = false }: { inline?: boolean }) {
  const mounted = useWorkbench((s) => s.mounted);
  const activeApp = useWorkbench((s) => s.activeApp);
  const lang = useLang();
  const tr = useT();
  const version = useAppVersion();
  const homeStyle = useHomeStyle();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** Lần đổi `sel` này do bàn phím (↑/↓, gõ lọc, Alt+↑/↓) → cuộn mục đang chọn vào tầm nhìn; rê chuột thì không cuộn. */
  const kbNav = useRef(false);
  const selKey = (fn: (s: number) => number) => { kbNav.current = true; setSel(fn); };
  const appOrder = useSyncExternalStore(subscribeAppOrder, orderedApps);
  const recent = useSyncExternalStore(subscribeRecent, getRecent);
  /** Kéo-thả sắp thứ tự app: app đang kéo + hàng đang rê lên (chèn trước hàng đó; null = cuối). */
  const [drag, setDrag] = useState<{ id: AppManifest["id"]; over: AppManifest["id"] | "end" | null } | null>(null);
  const appTitle = (a: AppManifest) => tr(`apps.${a.id}.title` as TKey);
  const appDesc = (a: AppManifest) => tr(`apps.${a.id}.description` as TKey);

  const commands = useMemo<Command[]>(() => {
    const s = useWorkbench.getState();
    const shell: Command[] = [
      { id: "shell.home", group: tr("shell.general"), title: tr("shell.goHome"), run: s.goHome },
      { id: "shell.panel", group: tr("shell.general"), title: tr("shell.toggleOutputPanel"), hint: "Ctrl+`", run: s.togglePanel },
      { id: "shell.update", group: tr("shell.general"), title: tr("shell.checkForUpdates"), run: () => void checkForUpdate(true) },
      { id: "shell.exportConfig", group: tr("shell.general"), title: tr("shell.exportConfigToFile"), run: () => void runTransfer(s, () => exportConfig().then((p) => (p ? { msg: tr("shell.exportedConfig", { p }), path: p } : null))) },
      { id: "shell.importConfig", group: tr("shell.general"), title: tr("shell.importConfigFromFile"), run: () => void runTransfer(s, () => importConfig().then(() => null)) },
      { id: "shell.resetAppOrder", group: tr("shell.general"), title: tr("shell.resetAppOrder"), run: resetAppOrder },
      { id: "shell.reopenTab", group: tr("shell.general"), title: tr("shell.reopenClosedTab"), hint: "Ctrl+Shift+T", run: () => { if (!reopenClosedTab()) toast(tr("shell.noClosedTab"), { kind: "info" }); } },
      { id: "shell.sidebar", group: tr("shell.general"), title: tr("shell.toggleAppSidebar"), hint: "Ctrl+B", run: s.toggleSidebar },
      { id: "shell.keys", group: tr("shell.general"), title: tr("keys.title"), hint: "F1", run: openShortcutsSheet },
      { id: "shell.clearRecent", group: tr("shell.general"), title: tr("shell.clearRecent"), run: () => clearRecent() },
      ...s.mounted.map((id) => {
        const a = APPS.find((x) => x.id === id)!;
        return {
          id: `shell.unload.${id}`,
          group: tr("shell.general"),
          title: `${tr("shell.closeApp")} ${appTitle(a)} ${tr("shell.freeMemoryCloseAllTabs")}`,
          run: () => s.unloadApp(id),
        };
      }),
    ];
    // Chỉ app đã tải mới góp lệnh — không tải app nặng chỉ để tìm kiếm.
    return [...APPS.flatMap((a) => loadedApp(a.id)?.commands?.() ?? []), ...shell];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted, lang]);

  const items = useMemo<Item[]>(() => {
    const words = fold(q).split(/\s+/).filter(Boolean);
    const apps: Item[] = appOrder.filter((a) =>
      matches(`${a.title} ${a.description} ${tIn("vi", `apps.${a.id}.title` as TKey)} ${tIn("vi", `apps.${a.id}.description` as TKey)} ${a.keywords ?? ""}`, words),
    ).map((app) => ({ kind: "app", app }));
    // Chưa gõ gì: vài mục gần đây + danh sách app (lệnh chỉ hiện khi gõ).
    if (!words.length) return [...recent.slice(0, RECENT_SHOWN).map((r): Item => ({ kind: "recent", r })), ...apps];
    const recents: Item[] = recent
      .filter((r) => matches(`${r.title} ${r.label ?? ""} ${tIn("en", `apps.${r.appId}.title` as TKey)} ${tIn("vi", `apps.${r.appId}.title` as TKey)}`, words))
      .map((r) => ({ kind: "recent", r }));
    const cmds: Item[] = commands
      .filter((c) => matches(`${c.group} ${c.title}`, words))
      .map((cmd) => ({ kind: "cmd", cmd }));
    return [...recents, ...apps, ...cmds];
  }, [q, commands, appOrder, recent]);
  const canReorder = !q.trim();

  useLayoutEffect(() => {
    if (!kbNav.current) return;
    kbNav.current = false;
    const el = listRef.current?.querySelector<HTMLElement>(".launcher-app.on, .launcher-cmd.on");
    // Mục đầu một nhóm → kéo cả tiêu đề nhóm vào tầm nhìn (lên đầu danh sách vẫn thấy tiêu đề "Gần đây"/"App").
    const head = el?.previousElementSibling;
    if (head?.classList.contains("launcher-head")) head.scrollIntoView({ block: "nearest" });
    el?.scrollIntoView({ block: "nearest" });
  }, [sel, items]);

  /** Alt+↑/↓: dời app đang chọn lên/xuống một bậc. */
  const nudge = (dir: -1 | 1) => {
    const it = items[sel];
    if (!canReorder || it?.kind !== "app") return;
    const i = appOrder.findIndex((a) => a.id === it.app.id);
    const j = i + dir;
    if (j < 0 || j >= appOrder.length) return;
    // Xuống: chèn trước app đứng sau app kế tiếp (hoặc về cuối).
    moveApp(it.app.id, dir < 0 ? appOrder[j].id : (appOrder[j + 1]?.id ?? null));
    // Chỉ số trong `items` = chỉ số trong appOrder + số mục "Gần đây" đứng trước.
    const first = items.findIndex((x) => x.kind === "app");
    selKey(() => first + j);
  };

  const run = (it: Item | undefined) => {
    if (!it) return;
    const s = useWorkbench.getState();
    if (it.kind === "app") void launchApp(it.app.id);
    else if (it.kind === "recent") void openRecent(it.r);
    else { s.setLauncher(false); it.cmd.run(); }
  };

  const box = (
    <div className={`launcher ${inline ? "inline" : ""} ${inline && !q.trim() ? "idle" : ""}`} onMouseDown={(e) => e.stopPropagation()}>
      <input
        autoFocus
        value={q}
        placeholder={tr("shell.searchAppsOrCommandsSelectEnter")}
        onChange={(e) => { setQ(e.target.value); selKey(() => 0); }}
        onKeyDown={(e) => {
          // Màn hình chính, ô tìm trống: danh sách kết quả ẩn → ↓ xuống khối "Tiếp tục" (HomeDash).
          if (inline && !q.trim() && e.key === "ArrowDown" && !e.altKey) {
            e.preventDefault();
            document.querySelector<HTMLElement>(".home-left .home-row, .home-dock .dock-app")?.focus();
          }
          else if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) { e.preventDefault(); nudge(e.key === "ArrowUp" ? -1 : 1); }
          else if (e.key === "ArrowDown") { e.preventDefault(); selKey((s) => Math.min(s + 1, items.length - 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); selKey((s) => Math.max(s - 1, 0)); }
          else if (e.key === "Enter") run(items[sel]);
        }}
      />
      <div
        ref={listRef}
        className={`launcher-list ${drag?.over === "end" ? "drop-end" : ""}`}
        onDragOver={(e) => { if (!drag) return; e.preventDefault(); if (drag.over !== "end") setDrag({ ...drag, over: "end" }); }}
        onDrop={(e) => { e.preventDefault(); if (drag) moveApp(drag.id, null); setDrag(null); }}
      >
        {items.map((it, i) => [
          // Tiêu đề nhóm: không chọn được, không nằm trong `items` → ↑/↓ tự bỏ qua.
          (i === 0 || items[i - 1].kind !== it.kind) && (
            <div key={`head.${it.kind}`} className="launcher-head" role="presentation">{tr(SECTION[it.kind])}</div>
          ),
          it.kind === "recent" ? (
            <div
              key={`recent.${it.r.key}`}
              className={`launcher-cmd launcher-recent ${i === sel ? "on" : ""}`}
              title={it.r.title}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(it)}
            >
              <span className="launcher-recent-ic">{APPS.find((a) => a.id === it.r.appId)?.iconNode}</span>
              {it.r.badge && <span className={`launcher-recent-badge ${it.r.badge.className ?? ""}`}>{it.r.badge.text}</span>}
              <span className="grow ellipsis"><Hl text={it.r.title} q={q} /></span>
              {it.r.danger && <span className="env-tag prod">PROD</span>}
              <span className="muted small">{tr(`apps.${it.r.appId}.title` as TKey)}</span>
              <button
                className="launcher-close"
                title={tr("shell.removeFromRecent")}
                aria-label={tr("shell.removeFromRecent")}
                onClick={(e) => { e.stopPropagation(); removeRecent(it.r.key); }}
              >
                <X />
              </button>
            </div>
          ) : it.kind === "app" ? (
            <div
              key={`app.${it.app.id}`}
              className={`launcher-app ${i === sel ? "on" : ""} ${drag?.id === it.app.id ? "dragging" : ""} ${drag && drag.over === it.app.id && drag.id !== it.app.id ? "drop-before" : ""}`}
              draggable={canReorder}
              title={canReorder ? tr("shell.dragToReorderApps") : undefined}
              onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", it.app.id); setDrag({ id: it.app.id, over: null }); }}
              onDragOver={(e) => { if (!drag) return; e.preventDefault(); e.stopPropagation(); if (drag.over !== it.app.id) setDrag({ ...drag, over: it.app.id }); }}
              onDrop={(e) => { e.preventDefault(); e.stopPropagation(); if (drag && drag.id !== it.app.id) moveApp(drag.id, it.app.id); setDrag(null); }}
              onDragEnd={() => setDrag(null)}
              onMouseEnter={() => { setSel(i); void loadApp(it.app.id).catch(() => {}); }}
              onClick={() => run(it)}
            >
              <span className="launcher-icon">{it.app.iconNode ?? it.app.icon}</span>
              <span className="grow">
                <div><Hl text={appTitle(it.app)} q={q} /></div>
                <div className="muted small"><Hl text={appDesc(it.app)} q={q} /></div>
              </span>
              {it.app.id === activeApp ? (
                <span className="badge">{tr("shell.viewing")}</span>
              ) : mounted.includes(it.app.id) ? (
                <span className="badge live">{tr("shell.running")}</span>
              ) : null}
              {mounted.includes(it.app.id) && (
                <button
                  className="launcher-close"
                  title={tr("shell.closeThisAppFreeMemoryClose")}
                  aria-label={tr("shell.closeThisAppFreeMemoryClose")}
                  onClick={(e) => { e.stopPropagation(); useWorkbench.getState().unloadApp(it.app.id); }}
                >
                  <X />
                </button>
              )}
              {appShortcut(it.app.id) && <kbd>{appShortcut(it.app.id)}</kbd>}
            </div>
          ) : (
            <div
              key={it.cmd.id}
              className={`launcher-cmd ${i === sel ? "on" : ""}`}
              onMouseEnter={() => setSel(i)}
              onClick={() => run(it)}
            >
              <span className="grow"><Hl text={it.cmd.title} q={q} /></span>
              <span className="muted small">{it.cmd.group}</span>
              {it.cmd.hint && <kbd>{it.cmd.hint}</kbd>}
            </div>
          ),
        ])}
        {!items.length && <div className="muted pad">{tr("shell.noMatchingAppsOrCommands")}</div>}
      </div>
    </div>
  );

  if (inline) {
    const Home = homeStyle === "dash" ? HomeDash : HomeDock;
    return <Home box={box} searching={!!q.trim()} version={version} backdrop={<HomeBackdrop />} />;
  }
  return (
    <div className="launcher-backdrop" onMouseDown={() => useWorkbench.getState().setLauncher(false)}>
      {box}
    </div>
  );
}
