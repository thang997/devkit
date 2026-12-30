//! Ảnh nền màn hình chính (Settings → Chung → "Ảnh nền màn hình chính").
//! Ảnh người dùng chọn được CHÉP vào `<thư mục dữ liệu>/home-bg` (không giữ đường dẫn gốc — file gốc có thể bị xoá/đổi chỗ);
//! màn hình chính đọc lại dạng data URL (`home_bg_get`, nhóm quyền shell — chỉ đọc đúng file này). Chọn / xoá thuộc nhóm settings.
//! Tuỳ chọn hiển thị (làm tối, làm mờ) + mốc phiên bản ở localStorage `devkit.homeBg` (src/store/homeBg.ts).

use base64::Engine as _;

const MAX_BYTES: u64 = 25 << 20;

fn bg_file() -> std::path::PathBuf {
    crate::pdf::data_dir().join("home-bg")
}

/// Loại ảnh theo vài byte đầu (không tin đuôi file). None = không phải ảnh hỗ trợ.
fn mime_of(b: &[u8]) -> Option<&'static str> {
    if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if b.starts_with(&[0xFF, 0xD8, 0xFF]) {
        Some("image/jpeg")
    } else if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        Some("image/webp")
    } else if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if b.starts_with(b"BM") {
        Some("image/bmp")
    } else {
        None
    }
}

/// Hỏi chọn ảnh rồi chép vào thư mục dữ liệu. Ok(false) = người dùng huỷ.
#[tauri::command]
pub async fn home_bg_pick(app: tauri::AppHandle, title: String) -> Result<bool, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog().file().set_title(title).add_filter("Image", &["png", "jpg", "jpeg", "webp", "gif", "bmp"]).blocking_pick_file()
    })
    .await
    .map_err(|e| e.to_string())?;
    let Some(p) = picked.and_then(|p| p.into_path().ok()) else { return Ok(false) };
    if std::fs::metadata(&p).map(|m| m.len()).unwrap_or(0) > MAX_BYTES {
        return Err(format!("Ảnh quá lớn (tối đa {} MB)", MAX_BYTES >> 20));
    }
    let bytes = std::fs::read(&p).map_err(|e| format!("Không đọc được {}: {e}", p.display()))?;
    if mime_of(&bytes).is_none() {
        return Err("Không phải ảnh PNG / JPEG / WebP / GIF / BMP".into());
    }
    let dst = bg_file();
    if let Some(d) = dst.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(&dst, &bytes).map_err(|e| format!("Không lưu được ảnh: {e}"))?;
    Ok(true)
}

/// Ảnh nền đang dùng dạng `data:<mime>;base64,…`; None = chưa đặt (hoặc file hỏng).
#[tauri::command]
pub async fn home_bg_get() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let bytes = std::fs::read(bg_file()).ok()?;
        let mime = mime_of(&bytes)?;
        Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
    })
    .await
    .ok()
    .flatten()
}

/// Bỏ ảnh nền (xoá file đã chép).
#[tauri::command]
pub fn home_bg_clear() -> Result<(), String> {
    match std::fs::remove_file(bg_file()) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn mime_by_magic() {
        assert_eq!(super::mime_of(b"\x89PNG\r\n\x1a\nxxxx"), Some("image/png"));
        assert_eq!(super::mime_of(&[0xFF, 0xD8, 0xFF, 0xE0]), Some("image/jpeg"));
        assert_eq!(super::mime_of(b"RIFF\0\0\0\0WEBPVP8 "), Some("image/webp"));
        assert_eq!(super::mime_of(b"GIF89a"), Some("image/gif"));
        assert_eq!(super::mime_of(b"<svg"), None);
        assert_eq!(super::mime_of(b""), None);
    }
}
