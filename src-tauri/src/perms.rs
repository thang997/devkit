//! Phân quyền lệnh theo cửa sổ (bảng ở `perms_table.rs`).
//!
//! Vì sao: một app chứa nhiều thứ không tin cậy (PDF, HTML, phản hồi HTTP, file mở trong Editor) mà cùng tiến trình có
//! quyền vào SSH / DB / keyring. Trước đây MỌI cửa sổ gọi được cả ~200 lệnh → một lỗi chèn script ở bất kỳ app nào là
//! chạm được server PROD. Giờ (`build.rs` khai báo app manifest → Tauri bắt buộc kiểm quyền từng lệnh):
//! - Mọi cửa sổ (nguồn local — trang web ngoài trong `webtr-*` / `sniff-*` KHÔNG được): chỉ lệnh nhóm `shell`.
//! - Cửa sổ `app-<id>`: thêm lệnh của app đó.
//! - Cửa sổ `main` (cửa sổ chính, chứa NHIỀU app chuyển bằng thanh app — 12/2026): xin quyền từng app bằng `app_claim`
//!   (`may_claim`): các app làm việc (git, http, ssh, db, redis, registry, tools, editor, settings) dùng chung được; app MỞ
//!   NỘI DUNG LẠ (`ISOLATED`: pdf — file người khác gửi, translate — trang web ngoài, vtrans — luồng/trang web) chỉ vào
//!   `main` khi `main` CHƯA có app nào, và khi đã có thì `main` không nhận thêm app nào nữa → app đó luôn tách khỏi các
//!   app có quyền SSH / DB / keyring. Tauri không thu hồi được quyền đã cấp nên quy tắc này là chốt chặn.

use crate::perms_table::APP_COMMANDS;
use std::sync::Mutex;
use tauri::ipc::CapabilityBuilder;
use tauri::Manager;

fn perms_of(group: &str) -> Vec<String> {
    APP_COMMANDS
        .iter()
        .filter(|(g, _)| *g == group)
        .flat_map(|(_, cmds)| cmds.iter())
        .map(|c| format!("allow-{}", c.replace('_', "-")))
        .collect()
}

/// Nhóm lệnh cấp cho cửa sổ `mcp`.
const MCP_GROUPS: &[&str] = &["mcp", "db", "redis", "ssh", "http"];

fn is_app(id: &str) -> bool {
    id != "shell" && id != "mcp" && APP_COMMANDS.iter().any(|(g, _)| *g == id)
}

fn grant(app: &tauri::AppHandle, cap_id: String, windows: Vec<String>, group: &str) -> tauri::Result<()> {
    let mut b = CapabilityBuilder::new(cap_id).local(true).windows(windows);
    for p in perms_of(group) {
        b = b.permission(p);
    }
    app.add_capability(b)
}

/// Lúc khởi động (setup): quyền chung cho mọi cửa sổ + quyền từng app cho cửa sổ `app-<id>` của nó.
pub fn init(app: &tauri::AppHandle) -> tauri::Result<()> {
    grant(app, "ds-shell".into(), vec!["*".into()], "shell")?;
    for (g, _) in APP_COMMANDS {
        if *g != "shell" && *g != "mcp" {
            grant(app, format!("ds-app-{g}"), vec![format!("app-{g}")], g)?;
        }
    }
    // Cửa sổ ẩn `mcp` (MCP server cho AI agent — người dùng tự bật trong Settings): chạy công cụ trên kết nối đã lưu.
    for g in MCP_GROUPS {
        grant(app, format!("ds-mcp-{g}"), vec![crate::mcp::WINDOW.into()], g)?;
    }
    app.manage(MainClaim(Mutex::new(Vec::new())));
    Ok(())
}

/// Các app mà cửa sổ `main` đã được cấp quyền.
pub struct MainClaim(Mutex<Vec<String>>);

/// App hiển thị nội dung KHÔNG tin cậy — không ở chung cửa sổ với app khác.
const ISOLATED: &[&str] = &["pdf", "translate", "vtrans"];
fn isolated(app: &str) -> bool {
    ISOLATED.contains(&app)
}

/// `main` đang có `cur` có được nhận thêm `app` không.
fn may_claim(cur: &[String], app: &str) -> bool {
    if cur.iter().any(|a| a == app) {
        return true;
    }
    if isolated(app) {
        cur.is_empty()
    } else {
        !cur.iter().any(|a| isolated(a))
    }
}

/// Cửa sổ xin chạy app `app`. `true` = được (cửa sổ `app-<app>` đã có sẵn quyền; `main` theo `may_claim`).
#[tauri::command]
pub fn app_claim(window: tauri::Window, app: String, state: tauri::State<'_, MainClaim>) -> Result<bool, String> {
    if !is_app(&app) {
        return Err(format!("app không hợp lệ: {app}"));
    }
    let label = window.label();
    if label == format!("app-{app}") {
        return Ok(true);
    }
    if label != "main" {
        return Ok(false);
    }
    let mut cur = state.0.lock().unwrap();
    if cur.contains(&app) {
        return Ok(true);
    }
    if !may_claim(&cur, &app) {
        return Ok(false);
    }
    grant(window.app_handle(), format!("ds-main-{app}"), vec!["main".into()], &app).map_err(|e| e.to_string())?;
    cur.push(app);
    Ok(true)
}

// ───────────────────────── xuất / nhập cấu hình ─────────────────────────
// Trước đây UI chọn đường dẫn rồi gọi `write_text_file` / `http_read_file` (đọc/ghi file BẤT KỲ) — nằm trong quyền
// chung của mọi cửa sổ. Giờ Rust tự mở hộp thoại: script chỉ ghi được nội dung cấu hình vào file NGƯỜI DÙNG chọn.

/// Hỏi chỗ lưu rồi ghi `content` (JSON cấu hình). Trả đường dẫn, hoặc None nếu huỷ.
#[tauri::command]
pub async fn config_export(app: tauri::AppHandle, content: String, file_name: String, title: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let name: String = file_name.chars().filter(|c| c.is_alphanumeric() || "-_.".contains(*c)).collect();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title(title).set_file_name(if name.is_empty() { "devkit-config.json".into() } else { name }).add_filter("JSON", &["json"]).blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(p) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    std::fs::write(&p, content).map_err(|e| format!("Không ghi được {}: {e}", p.display()))?;
    Ok(Some(p.to_string_lossy().into_owned()))
}

/// Hỏi file rồi trả nội dung (≤ 50 MB). None nếu huỷ.
#[tauri::command]
pub async fn config_import(app: tauri::AppHandle, title: String) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || app.dialog().file().set_title(title).add_filter("JSON", &["json"]).blocking_pick_file())
        .await
        .map_err(|e| e.to_string())?;
    let Some(p) = picked.and_then(|p| p.into_path().ok()) else { return Ok(None) };
    if std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0) > 50 << 20 {
        return Err("File quá lớn".into());
    }
    std::fs::read_to_string(&p).map(Some).map_err(|e| format!("Không đọc được {}: {e}", p.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Mọi lệnh trong generate_handler! (main.rs) phải có trong bảng quyền và ngược lại — lệch là lệnh bị chặn
    /// (thiếu trong bảng) hoặc build.rs khai báo lệnh không tồn tại.
    #[test]
    fn table_matches_handler() {
        let main = include_str!("main.rs");
        let start = main.find("generate_handler![").unwrap();
        let body = &main[start + 18..start + main[start..].find("])").unwrap()];
        let mut handler: Vec<&str> = body
            .split(',')
            .map(|s| s.trim())
            .filter(|s| !s.is_empty() && !s.starts_with("//"))
            .map(|s| s.rsplit("::").next().unwrap().trim())
            .collect();
        handler.sort();
        handler.dedup();
        let mut table: Vec<&str> = APP_COMMANDS.iter().flat_map(|(_, c)| c.iter().copied()).collect();
        table.sort();
        table.dedup();
        let missing: Vec<_> = handler.iter().filter(|c| !table.contains(c)).collect();
        let extra: Vec<_> = table.iter().filter(|c| !handler.contains(c)).collect();
        assert!(missing.is_empty(), "lệnh chưa có trong perms_table.rs: {missing:?}");
        assert!(extra.is_empty(), "perms_table.rs có lệnh không đăng ký: {extra:?}");
    }

    #[test]
    fn main_claim_rules() {
        let v = |xs: &[&str]| xs.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert!(may_claim(&v(&[]), "git"));
        assert!(may_claim(&v(&["git", "ssh"]), "db"));
        assert!(may_claim(&v(&[]), "pdf"));
        assert!(!may_claim(&v(&["git"]), "pdf"), "app mở nội dung lạ không vào chung với app có quyền");
        assert!(!may_claim(&v(&["pdf"]), "git"), "main đã chứa pdf thì không nhận app khác");
        assert!(may_claim(&v(&["pdf"]), "pdf"));
        assert!(!may_claim(&v(&["translate"]), "vtrans"));
        for (g, _) in APP_COMMANDS {
            if is_app(g) && !isolated(g) {
                assert!(may_claim(&v(&["git"]), g), "{g}");
            }
        }
    }

    #[test]
    fn perm_names() {
        assert!(perms_of("git").contains(&"allow-git-status".to_string()));
        assert!(perms_of("shell").contains(&"allow-app-claim".to_string()));
        assert!(!perms_of("shell").iter().any(|p| p.contains("write-text-file") || p.contains("read-file")));
        assert!(is_app("pdf") && !is_app("shell") && !is_app("x"));
    }
}
