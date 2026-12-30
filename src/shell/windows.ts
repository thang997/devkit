import { isTauri } from "@tauri-apps/api/core";
import type { AppId, Tab } from "../apps/types";
import { runQuitGuards, useWorkbench } from "../store/workbench";
import { t, type TKey } from "../store/lang";
import { getThemePref } from "../store/theme";
import { getWinMode } from "../store/winMode";

/**
 * Cửa sổ của app (12/2026: mặc định MỘT cửa sổ chính, tách ra khi cần — store/winMode.ts):
 *
 * - Cửa sổ đầu tiên (label "main") mở lên là màn hình chính; chọn app ở đó thì CHÍNH cửa sổ này thành app đó.
 * - Kiểu "same" (mặc định): mở app khác (thanh app / Ctrl+Space / Ctrl+1..9) → chạy luôn trong cửa sổ `main` (giữ trong
 *   `mounted`, chuyển như tab). Đang ở cửa sổ đã tách (`app-<id>`) thì nhờ `main` mở (`ds-main-launch`) rồi đưa
 *   `main` lên. App đã tách ra cửa sổ riêng thì đưa cửa sổ đó lên. `main` không nhận app (perms.rs `may_claim`: PDF /
 *   Web Translate / Video Translate, hoặc `main` đang chứa một trong ba app đó) → mở cửa sổ riêng như kiểu cũ.
 * - Tách ra: `launchApp(id, { newWindow: true })` (Shift+bấm icon / chuột phải trên thanh app) — app đang chạy ở cửa sổ
 *   này thì chuyển các tab sang cửa sổ mới (bản chụp payload như "Gần đây") rồi gỡ khỏi cửa sổ này.
 * - Kiểu "separate" (kiểu cũ): app đã có cửa sổ thì đưa lên trước, chưa có thì mở cửa sổ mới
 *   `index.html?app=<id>` (label `app-<id>`).
 * - Sổ đăng ký cửa sổ→app nằm ở localStorage (dùng chung mọi cửa sổ, cùng origin); luôn kiểm tra lại
 *   cửa sổ còn tồn tại trước khi dùng (sổ có thể còn mục cũ nếu app bị tắt ngang).
 */

const REG_KEY = "devkit.windowApps"; // { [label]: AppId }

/** App mà cửa sổ này được mở cho (?app=<id>), null = cửa sổ màn hình chính. */
export const windowAppParam = (() => {
  try { return new URLSearchParams(location.search).get("app") as AppId | null; } catch { return null; }
})();

let label = "main";
let labelReady: Promise<string> = Promise.resolve(label);
if (isTauri()) {
  labelReady = import("@tauri-apps/api/webviewWindow")
    .then((m) => { label = m.getCurrentWebviewWindow().label; return label; })
    .catch(() => label);
}
/**
 * Xin quyền chạy app trong cửa sổ này (src-tauri/src/perms.rs): cửa sổ `app-<id>` có sẵn quyền của app đó; cửa sổ
 * `main` được cấp quyền app ĐẦU TIÊN nó chứa, app sau phải mở ở cửa sổ riêng. Kết quả nhớ theo app.
 */
const claims = new Map<AppId, Promise<boolean>>();
export function claimApp(id: AppId): Promise<boolean> {
  if (!isTauri()) return Promise.resolve(true);
  let p = claims.get(id);
  if (!p) {
    p = import("@tauri-apps/api/core").then((m) => m.invoke<boolean>("app_claim", { app: id })).catch(() => false);
    claims.set(id, p);
  }
  return p;
}

/** Cửa sổ chính (chạy việc nền một lần: kiểm tra cập nhật; tunnel ⚡ do Rust mở — tunsup.rs). */
export const isMainWindow = async () => (await labelReady) === "main";

function readReg(): Record<string, AppId> {
  try { return JSON.parse(localStorage.getItem(REG_KEY) || "{}"); } catch { return {}; }
}
function writeReg(r: Record<string, AppId>) {
  try { localStorage.setItem(REG_KEY, JSON.stringify(r)); } catch { /* bỏ qua */ }
}

/** Ghi nhận cửa sổ này đang chứa app nào (+ đặt tiêu đề cửa sổ). */
export async function registerWindowApp(id: AppId | null) {
  if (!isTauri()) return;
  const l = await labelReady;
  const reg = readReg();
  if (id) reg[l] = id; else delete reg[l];
  writeReg(reg);
  try {
    const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
    await getCurrentWebviewWindow().setTitle(id ? `Dev Kit — ${t(`apps.${id}.title` as TKey)}` : "Dev Kit");
  } catch { /* bỏ qua */ }
}

/** Đưa một cửa sổ lên trước (bỏ thu nhỏ, hiện, focus). */
export async function focusWindow(w: { unminimize(): Promise<void>; show(): Promise<void>; setFocus(): Promise<void> }) {
  await w.unminimize().catch(() => {});
  await w.show().catch(() => {});
  await w.setFocus().catch(() => {});
}

/* ── Hỏi "cửa sổ nào đang chứa app X?" qua event Tauri (phát tới mọi cửa sổ) ──
 * Mỗi cửa sổ nghe `ds-app-query`; cửa sổ nào đang có app đó (đang xem hoặc còn giữ trong `mounted`)
 * thì trả `ds-app-here` kèm nhãn của mình. Không ai trả lời trong ~400ms → coi như chưa mở. */
interface AppQuery { id: AppId; nonce: string; from: string }
interface AppHere { nonce: string; label: string; active: boolean }
if (isTauri()) {
  void import("@tauri-apps/api/event").then(({ listen, emit }) =>
    listen<AppQuery>("ds-app-query", async (ev) => {
      const me = await labelReady;
      if (ev.payload.from === me) return;
      const s = useWorkbench.getState();
      if (s.activeApp === ev.payload.id || s.mounted.includes(ev.payload.id)) {
        await emit("ds-app-here", { nonce: ev.payload.nonce, label: me, active: s.activeApp === ev.payload.id } satisfies AppHere);
      }
    }),
  ).catch(() => {});
}

async function askOwner(id: AppId, me: string): Promise<string | null> {
  const { listen, emit } = await import("@tauri-apps/api/event");
  const nonce = Math.random().toString(36).slice(2);
  const found: AppHere[] = [];
  const un = await listen<AppHere>("ds-app-here", (ev) => { if (ev.payload.nonce === nonce) found.push(ev.payload); });
  try {
    await emit("ds-app-query", { id, nonce, from: me } satisfies AppQuery);
    for (let t = 0; t < 8 && !found.some((f) => f.active); t++) await new Promise((r) => setTimeout(r, 50));
  } finally {
    un();
  }
  // Ưu tiên cửa sổ đang HIỂN THỊ app đó; nếu chỉ còn giữ ở nền thì cửa sổ đó cũng tự chuyển sang app (xem ds-app-show).
  const hit = found.find((f) => f.active) ?? found[0];
  if (hit && !hit.active) await emit("ds-app-show", { id, label: hit.label });
  return hit?.label ?? null;
}
if (isTauri()) {
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen<{ id: AppId; label: string }>("ds-app-show", async (ev) => {
      if (ev.payload.label === (await labelReady)) useWorkbench.getState().openApp(ev.payload.id);
    }),
  ).catch(() => {});
}

/**
 * Mở một app (xem đầu file). Trả nhãn cửa sổ đang chứa app sau khi mở (chính cửa sổ này / cửa sổ khác được đưa lên
 * trước); null = vừa mở cửa sổ MỚI (nó tự xử lý khi nạp xong — vd. app PDF tự lấy file trong hàng đợi).
 */
export async function launchApp(id: AppId, opts: { newWindow?: boolean } = {}): Promise<string | null> {
  const s = useWorkbench.getState();
  s.setLauncher(false);
  if (!isTauri()) {
    s.openApp(id);
    return labelReady;
  }
  const me = await labelReady;
  if (opts.newWindow) return popOut(id, me);
  // App đã chạy ngay trong cửa sổ này (đang xem hoặc giữ ở nền) → chỉ chuyển sang.
  if (s.activeApp === id || s.mounted.includes(id)) { s.openApp(id); return me; }
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const same = getWinMode() === "same";
  // App đã được tách ra cửa sổ riêng → đưa cửa sổ đó lên.
  if (same) {
    const popped = await WebviewWindow.getByLabel(`app-${id}`);
    if (popped && popped.label !== me) { await focusWindow(popped); return popped.label; }
  }
  // Cửa sổ đang trống (màn hình chính), hoặc cửa sổ chính ở kiểu "same" → chứa luôn app này nếu được cấp quyền.
  if ((!s.activeApp && !s.mounted.length) || (same && me === "main")) {
    if (await claimApp(id)) {
      useWorkbench.getState().openApp(id);
      return me;
    }
  }
  // Kiểu "same" mà đang ở cửa sổ đã tách → nhờ cửa sổ chính mở (nó tự quyết: chứa luôn / mở cửa sổ riêng).
  if (same && me !== "main") {
    const main = await WebviewWindow.getByLabel("main");
    if (main) {
      const { emit } = await import("@tauri-apps/api/event");
      await emit("ds-main-launch", { id });
      await focusWindow(main);
      return "main";
    }
  }
  return openSeparate(id, me);
}

/** Kiểu cũ: app đã có cửa sổ (hỏi trực tiếp / sổ đăng ký) thì đưa lên, chưa có thì mở cửa sổ `app-<id>`. */
async function openSeparate(id: AppId, me: string): Promise<string | null> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  // 1) Hỏi trực tiếp các cửa sổ đang chạy (sự thật hiện tại, không phụ thuộc sổ localStorage có thể lệch).
  const owner = await askOwner(id, me);
  if (owner) {
    const w = await WebviewWindow.getByLabel(owner);
    if (w) { await focusWindow(w); return owner; }
  }
  // 1b) Dự phòng: sổ đăng ký trong localStorage.
  for (const [l, app] of Object.entries(readReg())) {
    if (app !== id || l === me) continue;
    const w = await WebviewWindow.getByLabel(l);
    if (w) { await focusWindow(w); return l; }
  }
  return openAppWindow(id);
}

/** Đưa lên / mở mới cửa sổ `app-<id>`. */
async function openAppWindow(id: AppId): Promise<string | null> {
  const { WebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  const l = `app-${id}`;
  const existing = await WebviewWindow.getByLabel(l);
  if (existing) { await focusWindow(existing); return l; }
  const w = new WebviewWindow(l, {
    url: `index.html?app=${id}`,
    title: `Dev Kit — ${t(`apps.${id}.title` as TKey)}`,
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    center: true,
    // "Theo hệ thống": KHÔNG ép theme native (ép thì WebView2 báo prefers-color-scheme theo giá trị ép, không theo Windows).
    theme: getThemePref() === "system" ? undefined : (document.documentElement.dataset.theme === "light" ? "light" : "dark"),
    backgroundColor: document.documentElement.dataset.theme === "light" ? "#f8f8f9" : "#0d1117",
    transparent: true, // hiệu ứng kính (store/glass.ts); tắt kính thì nền vẫn tô đặc bằng backgroundColor
    dragDropEnabled: false,
  });
  w.once("tauri://error", (e) => {
    useWorkbench.getState().log(`✗ ${t("shell.cannotOpenWindow")}: ${String(e.payload)}`);
  });
  // Tạo xong thì đưa lên trước: khi mở từ Explorer (file .pdf) không cửa sổ nào của app đang được focus → Windows có thể
  // mở cửa sổ mới ở SAU các cửa sổ khác.
  w.once("tauri://created", () => void focusWindow(w));
  return null;
}

/* ── Tách app ra cửa sổ riêng ── */
const POP_KEY = "devkit.popout"; // { app, tabs, active, ts } — cửa sổ mới đọc lúc khởi động (adoptPoppedTabs)

/** Tách app ra cửa sổ riêng; app đang chạy ở cửa sổ này thì mang tab theo (hỏi lưu trước nếu có dữ liệu chưa lưu). */
async function popOut(id: AppId, me: string): Promise<string | null> {
  if (me === `app-${id}`) return me; // đã là cửa sổ riêng của app
  const s = useWorkbench.getState();
  if (s.mounted.includes(id)) {
    if (!(await runQuitGuards(id))) return me;
    const a = useWorkbench.getState().apps[id];
    const tabs: Tab[] = a.tabs.map(({ id, appId, title, payload, danger, label, badge }) => ({ id, appId, title, payload, danger, label, badge }));
    try { localStorage.setItem(POP_KEY, JSON.stringify({ app: id, tabs, active: a.activeTabId, ts: Date.now() })); } catch { /* bỏ qua */ }
    useWorkbench.getState().unloadApp(id);
  }
  return openAppWindow(id);
}

/** Cửa sổ `app-<id>` vừa mở: nhận các tab mà cửa sổ cũ chuyển sang khi tách (≤ 30s). */
export function adoptPoppedTabs(id: AppId) {
  try {
    const p = JSON.parse(localStorage.getItem(POP_KEY) ?? "null") as { app: AppId; tabs: Tab[]; active: string | null; ts: number } | null;
    if (!p || p.app !== id) return;
    localStorage.removeItem(POP_KEY);
    if (Date.now() - p.ts > 30_000) return;
    const s = useWorkbench.getState();
    for (const tab of p.tabs) s.openTab(tab);
    if (p.active) s.focusTab(p.active);
  } catch { /* bỏ qua */ }
}

/** Cửa sổ chính nhận yêu cầu mở app từ cửa sổ đã tách (kiểu "same"). */
if (isTauri()) {
  void import("@tauri-apps/api/event").then(({ listen }) =>
    listen<{ id: AppId }>("ds-main-launch", async (ev) => {
      if ((await labelReady) === "main") void launchApp(ev.payload.id);
    }),
  ).catch(() => {});
}

/** Cửa sổ app: tắt app = đóng cửa sổ; trước khi đóng gỡ khỏi sổ đăng ký. */
export async function closeThisWindow() {
  await registerWindowApp(null);
  if (!isTauri()) return;
  const { getCurrentWebviewWindow } = await import("@tauri-apps/api/webviewWindow");
  await getCurrentWebviewWindow().close().catch(() => {});
}

/** Gỡ cửa sổ này khỏi sổ đăng ký khi bị đóng (nút X của Windows).
 *  Cửa sổ app CUỐI CÙNG đang hiện + bật "thu xuống khay" → Rust ẩn nó (`tray_close_request` trả true), KHÔNG huỷ:
 *  app vẫn chạy dưới khay (tray.rs), bấm icon là hiện lại nguyên trạng. */
export function unregisterOnClose() {
  if (!isTauri()) return;
  const drop = () => { const reg = readReg(); delete reg[label]; writeReg(reg); };
  window.addEventListener("beforeunload", drop);
  void Promise.all([import("@tauri-apps/api/webviewWindow"), import("@tauri-apps/api/core")]).then(([m, core]) => {
    const me = m.getCurrentWebviewWindow();
    void me.onCloseRequested(async (e) => {
      const hidden = await core.invoke<boolean>("tray_close_request").catch(() => false);
      if (hidden) { e.preventDefault(); return; }
      // Cửa sổ sắp bị huỷ (không thu khay) → app có dữ liệu chưa lưu được hỏi trước (HTTP).
      if (!(await runQuitGuards())) { e.preventDefault(); return; }
      drop();
    });
    // Menu khay "Mở app" → Rust hiện cửa sổ này rồi báo; cửa sổ tự quyết (chứa luôn / đưa cửa sổ của app lên / mở mới).
    void me.listen<AppId>("ds-tray-launch", (ev) => void launchApp(ev.payload));
    // Ctrl+Space toàn hệ thống khi app nằm dưới khay (tray.rs) → Rust hiện cửa sổ này; đang trong app thì mở danh sách app
    // (như Ctrl+Space), đang ở màn hình chính thì đó đã là danh sách app.
    void me.listen("ds-tray-home", () => {
      const s = useWorkbench.getState();
      if (s.activeApp) s.setLauncher(true);
    });
  }).catch(() => {});
}
