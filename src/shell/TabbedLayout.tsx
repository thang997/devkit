import { memo, useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { Check, ChevronDown, Circle, CircleDot, CircleSlash, Copy, PanelLeft, X, SquareX } from "lucide-react";
import type { AppId, Tab } from "../apps/types";
import { requestCloseTabs, useWorkbench } from "../store/workbench";
import { Splitter, useSplitSize } from "./Resizable";
import { ContextMenu, type CtxItem } from "./ContextMenu";
import { useT } from "../store/lang";

const SIDEBAR_DEFAULT = 260;
const SIDEBAR_MIN = 260;
const SIDEBAR_MAX = 520;

/**
 * Bố cục dựng sẵn cho app: (sidebar tuỳ chọn) | thanh tab + nội dung tab.
 * App không bắt buộc dùng — app nào cần giao diện khác thì tự vẽ trong `View`.
 */
/** Một tab: memo → chuyển tab KHÔNG vẽ lại nội dung các tab (focusTab chỉ đổi activeTabId, object tab giữ nguyên).
 *  Trước đây mỗi lần chuyển tab mọi phiên (vd. DB MariaDB + Cassandra) đều dựng lại cây bảng → khựng. */
const TabSlot = memo(function TabSlot({ tab, TabView }: { tab: Tab; TabView: ComponentType<{ tab: Tab }> }) {
  return <TabView tab={tab} />;
});
/** Sidebar cũng memo: chuyển/mở/đóng tab không vẽ lại cây sidebar (DB, SSH, HTTP…) — sidebar tự subscribe store khi cần. */
const SidebarSlot = memo(function SidebarSlot({ Sidebar }: { Sidebar: ComponentType }) {
  return <Sidebar />;
});

export function TabbedLayout({
  appId,
  Sidebar,
  TabView,
  empty,
}: {
  appId: AppId;
  Sidebar?: ComponentType;
  TabView: ComponentType<{ tab: Tab }>;
  /** Hiện khi app chưa có tab nào. */
  empty?: ReactNode;
}) {
  const tr = useT();
  const app = useWorkbench((s) => s.apps[appId]);
  const focusTab = useWorkbench((s) => s.focusTab);
  const openTab = useWorkbench((s) => s.openTab);
  const toggleSidebar = useWorkbench((s) => s.toggleSidebar);
  const [sidebarW, setSidebarW] = useSplitSize("sidebar", SIDEBAR_DEFAULT, SIDEBAR_MIN, SIDEBAR_MAX);
  const [tabMenu, setTabMenu] = useState<{ x: number; y: number; tab: Tab } | null>(null);
  /** Menu "Tất cả tab" (nút ChevronDown khi thanh tab tràn ngang). */
  const [listMenu, setListMenu] = useState<{ x: number; y: number } | null>(null);
  const stripRef = useRef<HTMLDivElement>(null);
  const [overflow, setOverflow] = useState(false);
  /** Kéo-thả sắp tab: id tab đang kéo + chỗ thả (chèn trước tab `before`; null = cuối). */
  const dragId = useRef<string | null>(null);
  const [drop, setDrop] = useState<{ before: string | null } | null>(null);

  // Thanh tab tràn ngang → hiện nút danh sách. Đo lại khi khung đổi cỡ và sau mỗi lần vẽ (thêm/bớt/đổi tên tab);
  // setState chỉ khi kết quả đổi nên không vòng lặp.
  useLayoutEffect(() => {
    const el = stripRef.current;
    if (el) setOverflow(el.scrollWidth > el.clientWidth + 1);
  });
  useEffect(() => {
    const el = stripRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setOverflow(el.scrollWidth > el.clientWidth + 1));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Tab đang xem luôn nằm trong tầm nhìn (chọn từ danh sách, Ctrl+Tab, mở tab mới ở cuối).
  useEffect(() => {
    stripRef.current?.querySelector<HTMLElement>(".tab.on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [app.activeTabId, app.tabs.length]);

  const dropAt = (before: string | null) => {
    const id = dragId.current;
    dragId.current = null;
    setDrop(null);
    if (!id || id === before) return;
    const rest = app.tabs.filter((x) => x.id !== id);
    const to = before === null ? rest.length : rest.findIndex((x) => x.id === before);
    if (to >= 0) useWorkbench.getState().moveTab(id, to);
  };
  const listItems = (): CtxItem[] => app.tabs.map((t) => ({
    id: t.id,
    icon: t.id === app.activeTabId ? <Check /> : t.dirty ? <CircleDot /> : <Circle />,
    label: t.label ?? t.title,
    hint: t.dirty ? tr("shell.unsaved") : undefined,
    action: () => focusTab(t.id),
  }));

  /** Nhân đôi một tab: clone payload + title, id mới (cho phép nhiều tab cùng nguồn). */
  const duplicateTab = (t: Tab) => {
    const uid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    openTab({ ...t, id: `${t.id}~${uid}` });
  };
  const tabMenuItems = (t: Tab): CtxItem[] => [
    { id: "dup", icon: <Copy />, label: tr("shell.duplicate"), action: () => duplicateTab(t) },
    { id: "s1", sep: true },
    { id: "close", icon: <X />, label: tr("shell.closeTab"), action: () => void requestCloseTabs([t.id]) },
    { id: "others", icon: <CircleSlash />, label: tr("shell.closeOthers"), disabled: app.tabs.length < 2, action: () => void requestCloseTabs(app.tabs.filter((x) => x.id !== t.id).map((x) => x.id)).then(() => useWorkbench.getState().focusTab(t.id)) },
    { id: "all", icon: <SquareX />, label: tr("shell.closeAll"), danger: true, action: () => void requestCloseTabs(app.tabs.map((x) => x.id)) },
  ];

  return (
    <div className="tabbed">
      {Sidebar && app.sidebarOpen && (
        <>
          <aside className="sidebar" style={{ width: sidebarW, flex: "0 0 auto" }}>
            <SidebarSlot Sidebar={Sidebar} />
          </aside>
          <Splitter axis="x" live="prev" min={SIDEBAR_MIN} max={SIDEBAR_MAX} onResize={(d) => setSidebarW((w) => w + d)} onReset={() => setSidebarW(SIDEBAR_DEFAULT)} />
        </>
      )}
      <main className="main">
        <div className="tabbar" role="tablist"
          onKeyDown={(e) => {
            // ←/→ chuyển giữa các tab khi một tab đang có focus (Home/End: tab đầu/cuối).
            const t = e.target as HTMLElement;
            if (!t.classList.contains("tab")) return;
            const list = Array.from(e.currentTarget.querySelectorAll<HTMLElement>(".tab"));
            const i = list.indexOf(t);
            const j = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : -2;
            if (j === -2) return;
            e.preventDefault();
            const n = list[(j + list.length) % list.length];
            n?.focus(); n?.click();
          }}>
          {Sidebar && (
            <button
              className={`side-toggle ${app.sidebarOpen ? "on" : ""}`}
              title={`${app.sidebarOpen ? tr("shell.hide") : tr("shell.show")} ${tr("shell.list")} (Ctrl+B)`}
              onClick={toggleSidebar}
            >
              <PanelLeft />
            </button>
          )}
          <div
            className="tab-strip"
            ref={stripRef}
            // Thả vào khoảng trống sau tab cuối = đưa về cuối.
            onDragOver={(e) => { if (!dragId.current || e.target !== e.currentTarget) return; e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (drop?.before !== null) setDrop({ before: null }); }}
            onDrop={(e) => { if (e.target !== e.currentTarget) return; e.preventDefault(); dropAt(null); }}
          >
            {app.tabs.map((t, i) => (
              <div
                key={t.id}
                className={`tab ${t.id === app.activeTabId ? "on" : ""} ${t.danger ? "danger" : ""} ${t.dirty ? "dirty" : ""} ${drop && drop.before === t.id ? "drop-before" : ""} ${drop && drop.before === null && i === app.tabs.length - 1 ? "drop-after" : ""}`}
                role="tab"
                aria-selected={t.id === app.activeTabId}
                tabIndex={t.id === app.activeTabId ? 0 : -1}
                draggable
                onDragStart={(e) => { dragId.current = t.id; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("application/x-devkit-tab", t.id); /* kiểu riêng: thả nhầm vào ô soạn (Editor, body HTTP) không chèn chữ */ }}
                onDragEnd={() => { dragId.current = null; setDrop(null); }}
                onDragOver={(e) => {
                  if (!dragId.current) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "move";
                  // Nửa trái = chèn trước tab này, nửa phải = chèn trước tab kế (tab cuối → về cuối).
                  const r = e.currentTarget.getBoundingClientRect();
                  const before = e.clientX < r.left + r.width / 2 ? t.id : (app.tabs[i + 1]?.id ?? null);
                  if (drop?.before !== before) setDrop({ before });
                }}
                onDrop={(e) => { e.preventDefault(); e.stopPropagation(); dropAt(drop ? drop.before : t.id); }}
                onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Delete")) { e.preventDefault(); void requestCloseTabs([t.id]); } }}
                onClick={() => focusTab(t.id)}
                // Chuột giữa: chặn cuộn tự động của WebView ở mousedown, đóng ở auxclick (qua guard như nút X).
                onMouseDown={(e) => { if (e.button === 1) e.preventDefault(); }}
                onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); void requestCloseTabs([t.id]); } }}
                onContextMenu={(e) => { e.preventDefault(); setTabMenu({ x: e.clientX, y: e.clientY, tab: t }); }}
              >
                {t.badge && <span className={`tab-badge ${t.badge.className ?? ""}`}>{t.badge.text}</span>}
                <span className="ellipsis" title={t.label ? t.title : undefined}>{t.label ?? t.title}</span>
                {/* Tab chưa lưu: chấm nằm ĐÚNG chỗ nút X, rê chuột vào tab thì chấm đổi thành X (kiểu VS Code). */}
                <button className="x" tabIndex={-1} title={tr("shell.closeTab")} aria-label={t.dirty ? `${tr("shell.closeTab")} (${tr("shell.unsaved")})` : tr("shell.closeTab")} onClick={(e) => { e.stopPropagation(); void requestCloseTabs([t.id]); }}>
                  {t.dirty && <span className="tab-dirty" aria-hidden />}
                  <X />
                </button>
              </div>
            ))}
          </div>
          {overflow && (
            <button
              className="tab-list-btn"
              title={tr("shell.allTabs")}
              aria-label={tr("shell.allTabs")}
              aria-haspopup="menu"
              onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setListMenu({ x: r.right - 220, y: r.bottom + 2 }); }}
            >
              <ChevronDown />
            </button>
          )}
        </div>
        {tabMenu && <ContextMenu x={tabMenu.x} y={tabMenu.y} items={tabMenuItems(tabMenu.tab)} onClose={() => setTabMenu(null)} />}
        {listMenu && <ContextMenu x={listMenu.x} y={listMenu.y} items={listItems()} onClose={() => setListMenu(null)} />}
        <section className="workspace">
          {/* Giữ mọi tab trong DOM, chỉ ẩn tab không active — để terminal SSH
              và form request không mất trạng thái khi chuyển tab. */}
          {app.tabs.map((t) => (
            <div key={t.id} className="tab-host" hidden={t.id !== app.activeTabId}>
              <TabSlot tab={t} TabView={TabView} />
            </div>
          ))}
          {!app.tabs.length && (empty ?? <div className="empty">{tr("shell.pickAnItemInTheSidebar")}</div>)}
        </section>
      </main>
    </div>
  );
}
