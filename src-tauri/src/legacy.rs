//! Chuyển dữ liệu từ tên nội bộ cũ "DevStation" (≤ 0.9.10) sang "DevKit" — chạy một lần lúc khởi động, an toàn khi chạy lại.
//! - Thư mục dữ liệu `%LOCALAPPDATA%/DevStation` → `%LOCALAPPDATA%/DevKit` (CHUYỂN từng mục, bỏ exe/uninstall của bản cài cũ —
//!   gỡ bản cũ thì NSIS xoá cả thư mục cũ, nên dữ liệu phải ra khỏi đó trước).
//! - Mật khẩu keyring `DevStation <nhóm>` → `DevKit <nhóm>`: không liệt kê được mục trong keyring → chuyển LƯỜI ở `secret()`
//!   (mục mới chưa có mà mục cũ có → chép sang, xoá mục cũ để "Xoá" về sau không bị chép lại).
//! - Registry (bản cài, Windows): giá trị HKCU Run, đăng ký "mở được PDF / file văn bản" của exe cũ.
//! - localStorage `devstation.*` → `devkit.*`: phía UI (`src/main.tsx`) và khi nhập file cấu hình cũ (`configTransfer.ts`).

/// Đặt `DevKit` / `devkit` → tên cũ tương ứng.
fn old_name(new: &str) -> Option<String> {
    if new.contains("DevKit") {
        Some(new.replacen("DevKit", "DevStation", 1))
    } else if new.contains("devkit") {
        Some(new.replacen("devkit", "devstation", 1))
    } else {
        None
    }
}

/// Chuyển nội dung thư mục dữ liệu cũ sang thư mục mới (mục đã có ở thư mục mới thì giữ, không ghi đè).
pub fn migrate_data_dir() {
    let new = crate::pdf::data_dir();
    let (Some(parent), Some(old_leaf)) = (new.parent(), new.file_name().and_then(|n| old_name(&n.to_string_lossy()))) else {
        return;
    };
    let old = parent.join(old_leaf);
    let marker = new.join(".migrated");
    if marker.exists() || !old.is_dir() {
        return;
    }
    let _ = std::fs::create_dir_all(&new);
    if let Ok(rd) = std::fs::read_dir(&old) {
        for e in rd.flatten() {
            let name = e.file_name();
            let lower = name.to_string_lossy().to_lowercase();
            // File của bản cài cũ (exe app + trình gỡ cài đặt) ở lại cho trình gỡ cài đặt cũ.
            if lower.ends_with(".exe") {
                continue;
            }
            let dst = new.join(&name);
            if dst.exists() {
                continue;
            }
            if std::fs::rename(e.path(), &dst).is_err() {
                let _ = copy_all(&e.path(), &dst);
            }
        }
    }
    let _ = std::fs::write(&marker, "DevStation");
}

fn copy_all(src: &std::path::Path, dst: &std::path::Path) -> std::io::Result<()> {
    if src.is_dir() {
        std::fs::create_dir_all(dst)?;
        for e in std::fs::read_dir(src)?.flatten() {
            copy_all(&e.path(), &dst.join(e.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(src, dst).map(|_| ())
    }
}

/// Mục keyring theo tên dịch vụ MỚI (`DevKit …`); mục mới chưa có thì lấy mật khẩu từ mục cũ (`DevStation …`).
pub fn secret(service: &str, user: &str) -> keyring::Result<keyring::Entry> {
    let entry = keyring::Entry::new(service, user)?;
    if matches!(entry.get_password(), Err(keyring::Error::NoEntry)) {
        if let Some(old_service) = old_name(service) {
            if let Ok(old) = keyring::Entry::new(&old_service, user) {
                if let Ok(pw) = old.get_password() {
                    if entry.set_password(&pw).is_ok() {
                        let _ = old.delete_credential();
                    }
                }
            }
        }
    }
    Ok(entry)
}

/// Bản cài Windows: gỡ đăng ký của exe cũ (`devstation.exe`) — giữ lựa chọn "Gỡ đăng ký" và "Khởi động cùng Windows".
#[cfg(all(windows, not(debug_assertions)))]
pub fn migrate_registry(exe: &str) {
    use crate::pdf::winreg::{del_tree, del_value, get, has_values, notify, set};
    const RUN_KEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    if get(RUN_KEY, Some("DevStation")).is_some() {
        del_value(RUN_KEY, "DevStation");
        let _ = set(RUN_KEY, Some("DevKit"), &format!("\"{exe}\" --tray"));
    }
    let had_reg = get("Software\\RegisteredApplications", Some("DevStation")).is_some();
    for opt in ["PdfUnregistered", "TextUnregistered"] {
        if let Some(v) = get("Software\\DevStation", Some(opt)) {
            let _ = set("Software\\DevKit", Some(opt), &v);
        }
    }
    let cmd = |p: &str| get(&format!("Software\\Classes\\{p}\\shell\\open\\command"), None).is_some();
    if !had_reg && !has_values("Software\\DevStation") && !cmd("DevStation.PDF") && !cmd("DevStation.Text") {
        return;
    }
    del_value("Software\\RegisteredApplications", "DevStation");
    del_tree("Software\\DevStation");
    for progid in ["DevStation.PDF", "DevStation.Text"] {
        del_tree(&format!("Software\\Classes\\{progid}"));
    }
    del_value("Software\\Classes\\.pdf\\OpenWithProgids", "DevStation.PDF");
    for ext in crate::editor::TEXT_EXTS {
        del_value(&format!("Software\\Classes\\{ext}\\OpenWithProgids"), "DevStation.Text");
    }
    del_tree("Software\\Classes\\Applications\\devstation.exe");
    notify();
}

#[cfg(test)]
mod tests {
    #[test]
    fn old_names() {
        assert_eq!(super::old_name("DevKit SSH").as_deref(), Some("DevStation SSH"));
        assert_eq!(super::old_name("devkit").as_deref(), Some("devstation"));
        assert_eq!(super::old_name("Other"), None);
    }
}
