//! Icon ở khay hệ thống (system tray).
//!
//! - **Đóng cửa sổ cuối cùng = thu xuống khay** (không thoát): JS gọi `tray_close_request` trong `onCloseRequested`
//!   (windows.ts) → còn đúng một cửa sổ `main`/`app-*` đang hiện thì Rust ẩn nó và trả true (JS chặn huỷ cửa sổ).
//!   App vẫn chạy: phiên SSH, tunnel nền, kiểm tra cập nhật… Bấm icon = hiện lại. Tắt hẳn: menu "Thoát Dev Kit".
//!   Tắt tuỳ chọn → đóng cửa sổ cuối là thoát như cũ. Lưu ở `%LOCALAPPDATA%/DevStation/tray.json`.
//! - **Menu chuột phải**: mở DevStation · mở app (cửa sổ đang ẩn nhận `ds-tray-launch` → `launchApp`) · tunnel nền
//!   (bật/tắt từng cái, dừng tất cả — `tunsup.rs`) · đóng = thu xuống khay · khởi động cùng Windows (chạy ẩn `--tray`) · thoát.
//! - Ngôn ngữ menu theo app (`tray_set_lang`, cửa sổ gọi khi mở / đổi EN-VI).
//! - **Ctrl+Space khi Dev Kit không ở phía trước** = gọi Dev Kit lên (`hotkey_*`): phím tắt TOÀN HỆ THỐNG được đăng ký
//!   khi không còn cửa sổ nào của Dev Kit được focus (chuyển sang app khác, thu nhỏ, thu xuống khay, mở `--tray`), gỡ ngay
//!   khi một cửa sổ Dev Kit được focus → trong Dev Kit, Ctrl+Space vẫn là phím mở launcher của webview. Bấm khi đang ở
//!   khay = hiện + mở danh sách app (`ds-tray-home`); bấm khi cửa sổ chỉ nằm sau app khác / thu nhỏ = đưa cửa sổ dùng
//!   gần nhất lên trước (bấm thêm lần nữa mới mở launcher). Cái giá: lúc đó Ctrl+Space của app khác (gợi ý code của Zed…) bị chiếm.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, Wry};

const TRAY_ID: &str = "devstation";
/// Đối số khi Windows tự chạy app lúc đăng nhập: mở ẩn dưới khay.
pub const ARG_TRAY: &str = "--tray";
#[cfg(windows)]
const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";

/// (id, tên EN, tên VI) — cùng thứ tự launcher mặc định (registry.ts).
const APPS: &[(&str, &str, &str)] = &[
    ("git", "Git", "Git"),
    ("http", "HTTP Client", "HTTP Client"),
    ("ssh", "SSH", "SSH"),
    ("tools", "Tools", "Tiện ích"),
    ("db", "Database", "Database"),
    ("redis", "Redis", "Redis"),
    ("registry", "Registry", "Registry"),
    ("translate", "Web Translate", "Dịch trang web"),
    ("pdf", "PDF", "PDF"),
    ("editor", "Editor", "Editor"),
    ("vtrans", "Video Translate", "Video Translate"),
    ("settings", "Settings", "Settings"),
];

pub struct TrayState {
    vi: AtomicBool,
    close_to_tray: AtomicBool,
    /// Chỉ dựng lại menu khi nội dung đổi (trạng thái tunnel đổi liên tục khi đích lỗi).
    last_sig: Mutex<String>,
    /// Ctrl+Space toàn hệ thống đang được đăng ký (khi không cửa sổ nào của Dev Kit được focus).
    hotkey_on: AtomicBool,
    /// Cửa sổ main/app-* được focus gần nhất — Ctrl+Space từ app khác đưa đúng cửa sổ này lên.
    last_focused: Mutex<String>,
}

impl Default for TrayState {
    fn default() -> Self {
        Self {
            vi: AtomicBool::new(false),
            close_to_tray: AtomicBool::new(read_close_to_tray()),
            last_sig: Mutex::new(String::new()),
            hotkey_on: AtomicBool::new(false),
            last_focused: Mutex::new(String::new()),
        }
    }
}

/// Ctrl+Space (cả macOS — Cmd+Space là Spotlight) — cùng phím mở launcher trong app. Trước dùng Ctrl+G rồi Ctrl+Shift+G:
/// cả hai trùng phím của Zed (Go to Line, Git panel) / VS Code / trình duyệt khi phím toàn hệ thống được bật lúc ở khay.
fn hotkey() -> tauri_plugin_global_shortcut::Shortcut {
    use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut};
    Shortcut::new(Some(Modifiers::CONTROL), Code::Space)
}

/// Plugin phím tắt toàn hệ thống: bấm Ctrl+Space khi Dev Kit không ở phía trước → gọi lên; đang ở khay thì mở luôn danh sách app.
pub fn hotkey_plugin() -> tauri::plugin::TauriPlugin<Wry> {
    use tauri_plugin_global_shortcut::ShortcutState;
    tauri_plugin_global_shortcut::Builder::new()
        .with_handler(|app, sc, ev| {
            if ev.state() == ShortcutState::Pressed && *sc == hotkey() {
                hotkey_off(app);
                let in_tray = !app_windows(app).iter().any(|w| w.is_visible().unwrap_or(false));
                if let Some(w) = show_any(app) {
                    // Từ khay: cửa sổ đang chứa app → mở launcher (overlay); đang ở màn hình chính → đã là danh sách app.
                    if in_tray {
                        let _ = app.emit_to(w.label(), "ds-tray-home", ());
                    }
                }
            }
        })
        .build()
}

/// Có cửa sổ nào của Dev Kit (kể cả Web Translate, Bắt video…) đang được focus không.
fn any_focused(app: &AppHandle) -> bool {
    app.webview_windows().values().any(|w| w.is_visible().unwrap_or(false) && w.is_focused().unwrap_or(false))
}

/// Đăng ký Ctrl+Space toàn hệ thống — gọi khi Dev Kit mất focus / ẩn xuống khay. Phím đã bị app khác giữ → bỏ qua.
pub fn hotkey_on(app: &AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    let st = app.state::<TrayState>();
    if st.hotkey_on.load(Ordering::Relaxed) || any_focused(app) {
        return;
    }
    match app.global_shortcut().register(hotkey()) {
        Ok(()) => st.hotkey_on.store(true, Ordering::Relaxed),
        Err(e) => eprintln!("tray: không đăng ký được Ctrl+Space toàn hệ thống: {e}"),
    }
}

/// Gỡ Ctrl+Space toàn hệ thống — Dev Kit được focus thì Ctrl+Space về lại webview (mở launcher trong app).
pub fn hotkey_off(app: &AppHandle) {
    use tauri_plugin_global_shortcut::GlobalShortcutExt;
    if app.state::<TrayState>().hotkey_on.swap(false, Ordering::Relaxed) {
        let _ = app.global_shortcut().unregister(hotkey());
    }
}

/// Sự kiện focus của mọi cửa sổ (main.rs `on_window_event`). Được focus → gỡ phím, nhớ cửa sổ main/app-*. Mất focus →
/// chờ một nhịp rồi mới đăng ký: chuyển giữa hai cửa sổ Dev Kit cũng phát Focused(false) trước Focused(true) của cửa sổ kia.
pub fn on_focus(app: &AppHandle, label: &str, focused: bool) {
    if focused {
        hotkey_off(app);
        if label == "main" || label.starts_with("app-") {
            *app.state::<TrayState>().last_focused.lock().unwrap() = label.to_string();
        }
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(200));
        hotkey_on(&app);
    });
}

fn settings_file() -> std::path::PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .map(|p| p.join("DevStation"))
        .unwrap_or_else(|| std::env::temp_dir().join("devstation"))
        .join("tray.json")
}

fn read_close_to_tray() -> bool {
    std::fs::read_to_string(settings_file())
        .ok()
        .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
        .and_then(|v| v.get("closeToTray").and_then(|b| b.as_bool()))
        .unwrap_or(true)
}

fn write_close_to_tray(on: bool) {
    let f = settings_file();
    if let Some(d) = f.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    let _ = std::fs::write(f, serde_json::json!({ "closeToTray": on }).to_string());
}

#[cfg(windows)]
fn autostart_on() -> bool {
    crate::pdf::winreg::get(RUN_KEY, Some("DevStation")).is_some()
}
#[cfg(not(windows))]
fn autostart_on() -> bool {
    false
}

#[cfg(windows)]
fn set_autostart(on: bool) {
    if on {
        if let Ok(exe) = std::env::current_exe() {
            let _ = crate::pdf::winreg::set(RUN_KEY, Some("DevStation"), &format!("\"{}\" {ARG_TRAY}", exe.display()));
        }
    } else {
        crate::pdf::winreg::del_value(RUN_KEY, "DevStation");
    }
}

/// Chuỗi menu theo ngôn ngữ.
fn tx(vi: bool, key: &str) -> &'static str {
    match (key, vi) {
        ("open", false) => "Open Dev Kit",
        ("open", true) => "Mở Dev Kit",
        ("apps", false) => "Open app",
        ("apps", true) => "Mở app",
        ("tunnels", false) => "Tunnels",
        ("tunnels", true) => "Tunnel",
        ("noTunnel", false) => "No tunnels yet (create them in the SSH app)",
        ("noTunnel", true) => "Chưa có tunnel (tạo trong app SSH)",
        ("stopAll", false) => "Stop all tunnels",
        ("stopAll", true) => "Dừng tất cả tunnel",
        ("closeToTray", false) => "Closing the last window keeps Dev Kit in the tray",
        ("closeToTray", true) => "Đóng cửa sổ cuối = thu xuống khay",
        ("autostart", false) => "Start with Windows (hidden in tray)",
        ("autostart", true) => "Khởi động cùng Windows (ẩn dưới khay)",
        ("quit", false) => "Quit Dev Kit",
        ("quit", true) => "Thoát Dev Kit",
        ("running", false) => "running",
        ("running", true) => "đang chạy",
        ("starting", false) => "connecting…",
        ("starting", true) => "đang kết nối…",
        ("warn", false) => "target not reachable",
        ("warn", true) => "đích chưa nhận kết nối",
        ("retrying", false) => "reconnecting…",
        ("retrying", true) => "đang nối lại…",
        ("error", false) => "error",
        ("error", true) => "lỗi",
        ("tipTunnels", false) => "tunnel(s) running",
        ("tipTunnels", true) => "tunnel đang chạy",
        _ => "",
    }
}

fn build_menu(app: &AppHandle, vi: bool, tunnels: &[crate::tunsup::TrayTunnel]) -> tauri::Result<Menu<Wry>> {
    let sep = || PredefinedMenuItem::separator(app);
    let open = MenuItem::with_id(app, "open", tx(vi, "open"), true, None::<&str>)?;

    let app_items: Vec<MenuItem<Wry>> = APPS
        .iter()
        .map(|(id, en, v)| MenuItem::with_id(app, format!("app:{id}"), if vi { *v } else { *en }, true, None::<&str>))
        .collect::<tauri::Result<_>>()?;
    let app_refs: Vec<&dyn IsMenuItem<Wry>> = app_items.iter().map(|m| m as &dyn IsMenuItem<Wry>).collect();
    let apps = Submenu::with_id_and_items(app, "apps", tx(vi, "apps"), true, &app_refs)?;

    let mut tun_items: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();
    if tunnels.is_empty() {
        tun_items.push(Box::new(MenuItem::with_id(app, "tun-none", tx(vi, "noTunnel"), false, None::<&str>)?));
    } else {
        for t in tunnels {
            let label = match t.status.as_deref() {
                Some(s) => format!("{} — {}", t.name, tx(vi, s)),
                None => t.name.clone(),
            };
            // Tick = đang bật (kể cả đang nối lại); bấm để bật/tắt.
            tun_items.push(Box::new(CheckMenuItem::with_id(app, format!("tun:{}", t.id), label, true, t.status.is_some(), None::<&str>)?));
        }
        tun_items.push(Box::new(sep()?));
        let any = tunnels.iter().any(|t| t.status.is_some());
        tun_items.push(Box::new(MenuItem::with_id(app, "tun-stop-all", tx(vi, "stopAll"), any, None::<&str>)?));
    }
    let tun_refs: Vec<&dyn IsMenuItem<Wry>> = tun_items.iter().map(|b| b.as_ref()).collect();
    let running = tunnels.iter().filter(|t| t.status.is_some()).count();
    let tun_title = if running > 0 { format!("{} ({running})", tx(vi, "tunnels")) } else { tx(vi, "tunnels").to_string() };
    let tuns = Submenu::with_id_and_items(app, "tunnels", tun_title, true, &tun_refs)?;

    let close = CheckMenuItem::with_id(
        app,
        "close-to-tray",
        tx(vi, "closeToTray"),
        true,
        app.state::<TrayState>().close_to_tray.load(Ordering::Relaxed),
        None::<&str>,
    )?;
    let quit = MenuItem::with_id(app, "quit", tx(vi, "quit"), true, None::<&str>)?;

    let (s1, s2, s3) = (sep()?, sep()?, sep()?);
    let mut items: Vec<&dyn IsMenuItem<Wry>> = vec![&open, &s1, &apps, &tuns, &s2, &close];
    // Bản dev: KHÔNG cho đăng ký chạy cùng Windows (sẽ ghi đường dẫn exe trong target/debug).
    let auto = if cfg!(all(windows, not(debug_assertions))) {
        Some(CheckMenuItem::with_id(app, "autostart", tx(vi, "autostart"), true, autostart_on(), None::<&str>)?)
    } else {
        None
    };
    if let Some(a) = &auto {
        items.push(a);
    }
    items.push(&s3);
    items.push(&quit);
    Menu::with_items(app, &items)
}

/// Dựng lại menu + tooltip (tunnel đổi trạng thái, đổi ngôn ngữ, đổi tuỳ chọn). Không đổi gì → bỏ qua.
pub fn refresh(app: &AppHandle) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else { return };
    let st = app.state::<TrayState>();
    let vi = st.vi.load(Ordering::Relaxed);
    let tunnels = crate::tunsup::tray_list(app);
    let sig = format!(
        "{vi}|{}|{}|{}",
        st.close_to_tray.load(Ordering::Relaxed),
        autostart_on(),
        tunnels.iter().map(|t| format!("{}:{}:{:?}", t.id, t.name, t.status)).collect::<Vec<_>>().join(",")
    );
    {
        let mut last = st.last_sig.lock().unwrap();
        if *last == sig {
            return;
        }
        *last = sig;
    }
    if let Ok(menu) = build_menu(app, vi, &tunnels) {
        let _ = tray.set_menu(Some(menu));
    }
    let running = tunnels.iter().filter(|t| t.status.is_some()).count();
    let tip = if running > 0 { format!("Dev Kit — {running} {}", tx(vi, "tipTunnels")) } else { "Dev Kit".to_string() };
    let _ = tray.set_tooltip(Some(tip));
}

/// Cửa sổ chính/app (không tính cửa sổ Web Translate `webtr-*`, Bắt video `sniff-*`).
fn app_windows(app: &AppHandle) -> Vec<WebviewWindow> {
    let mut v: Vec<WebviewWindow> =
        app.webview_windows().into_values().filter(|w| w.label() == "main" || w.label().starts_with("app-")).collect();
    // main trước.
    v.sort_by_key(|w| (w.label() != "main", w.label().to_string()));
    v
}

/// Hiện lại DevStation: cửa sổ dùng gần nhất nếu còn hiện, không thì cửa sổ đang hiện/thu nhỏ (ưu tiên main), cửa sổ đang
/// ẩn; không còn cửa sổ nào → mở màn hình chính.
pub fn show_any(app: &AppHandle) -> Option<WebviewWindow> {
    let wins = app_windows(app);
    let last = app.state::<TrayState>().last_focused.lock().unwrap().clone();
    let visible = |w: &&WebviewWindow| w.is_visible().unwrap_or(false);
    let picked = wins.iter().filter(visible).find(|w| w.label() == last).or_else(|| wins.iter().find(visible)).or(wins.first());
    let w = match picked.cloned() {
        Some(w) => w,
        None => WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
            .title("Dev Kit")
            .inner_size(1280.0, 800.0)
            .min_inner_size(960.0, 600.0)
            .center()
            .background_color(tauri::window::Color(0x0d, 0x11, 0x17, 0xff))
            .disable_drag_drop_handler()
            .build()
            .ok()?,
    };
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
    hotkey_off(app);
    Some(w)
}

pub fn init(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(app, false, &crate::tunsup::tray_list(app))?;
    let mut b = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip("Dev Kit")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, ev| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                show_any(tray.app_handle());
            }
        })
        .on_menu_event(|app, ev| on_menu(app, ev.id().as_ref()));
    if let Some(icon) = app.default_window_icon() {
        b = b.icon(icon.clone());
    }
    b.build(app)?;
    Ok(())
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => {
            show_any(app);
        }
        "quit" => app.exit(0),
        "close-to-tray" => {
            let st = app.state::<TrayState>();
            let on = !st.close_to_tray.load(Ordering::Relaxed);
            st.close_to_tray.store(on, Ordering::Relaxed);
            write_close_to_tray(on);
            refresh(app);
        }
        #[cfg(windows)]
        "autostart" => {
            set_autostart(!autostart_on());
            refresh(app);
        }
        "tun-stop-all" => crate::tunsup::stop_all(app),
        _ => {
            if let Some(t) = id.strip_prefix("tun:") {
                crate::tunsup::toggle(app, t);
            } else if let Some(a) = id.strip_prefix("app:") {
                if let Some(w) = show_any(app) {
                    // Cửa sổ đó (JS windows.ts) tự quyết: chứa luôn app nếu đang trống, app đã có cửa sổ → đưa lên, chưa → cửa sổ mới.
                    let _ = app.emit_to(w.label(), "ds-tray-launch", a);
                }
            }
        }
    }
}

/// Cửa sổ sắp đóng (nút X / Ctrl+Shift+W): là cửa sổ app cuối cùng đang hiện + bật "thu xuống khay" → ẩn, trả true
/// (JS chặn huỷ). Còn cửa sổ khác → đóng như thường (tắt app đó).
#[tauri::command]
pub fn tray_close_request(app: AppHandle, window: tauri::Window) -> bool {
    if !app.state::<TrayState>().close_to_tray.load(Ordering::Relaxed) || app.tray_by_id(TRAY_ID).is_none() {
        return false;
    }
    let me = window.label().to_string();
    if me != "main" && !me.starts_with("app-") {
        return false;
    }
    let others = app_windows(&app).into_iter().any(|w| w.label() != me && w.is_visible().unwrap_or(false));
    if others {
        return false;
    }
    let _ = window.hide();
    hotkey_on(&app);
    true
}

/// Ngôn ngữ menu khay theo ngôn ngữ app.
#[tauri::command]
pub fn tray_set_lang(app: AppHandle, lang: String) {
    app.state::<TrayState>().vi.store(lang == "vi", Ordering::Relaxed);
    refresh(&app);
}

/// Cửa sổ app vừa bị huỷ (tắt "thu xuống khay" rồi đóng cửa sổ cuối): còn cửa sổ ẩn kiểu `mcp` thì Tauri KHÔNG tự thoát
/// (vẫn còn cửa sổ) → app chạy vô hình. Hết cửa sổ main/app-* → thoát như người dùng mong.
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    if label != "main" && !label.starts_with("app-") {
        return;
    }
    if app_windows(app).iter().all(|w| w.label() == label) && app.webview_windows().contains_key(crate::mcp::WINDOW) {
        app.exit(0);
    }
}
