//! MCP server (Model Context Protocol) — cho Claude Code / AI agent dùng DevStation: chạy query trên kết nối DB đã lưu,
//! lệnh Redis, lệnh trên host SSH, gửi request HTTP, bật/tắt tunnel… bằng chính cấu hình + mật khẩu (keyring) của app.
//!
//! - Transport "Streamable HTTP" tối giản: `POST http://127.0.0.1:<port>/mcp`, body JSON-RPC 2.0, trả `application/json`
//!   (không SSE). CHỈ nghe 127.0.0.1, bắt buộc `Authorization: Bearer <token>`, chặn `Origin` lạ (chống DNS rebinding:
//!   trang web trong trình duyệt không gọi được). Tắt mặc định — bật trong Settings (`mcp_settings_set`).
//! - Rust chỉ lo giao thức. Công cụ (danh sách + thực thi) nằm ở JS: cửa sổ ẨN `mcp` (`index.html?mcp=1`, `src/mcp/`)
//!   đọc kết nối đã lưu trong localStorage, gọi lệnh Tauri của từng app (cửa sổ này được cấp quyền db/redis/ssh/http —
//!   perms.rs). Cửa sổ mở lười ở lần gọi đầu, đăng ký công cụ bằng `mcp_register_tools`, trả kết quả `mcp_reply`.
//! - Cấu hình `%LOCALAPPDATA%/DevStation/mcp.json` {enabled, port, token}.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::oneshot;

pub const WINDOW: &str = "mcp";
const DEFAULT_PORT: u16 = 7717;
const PROTOCOL: &str = "2025-06-18";

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct McpSettings {
    pub enabled: bool,
    pub port: u16,
    pub token: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct McpStatus {
    #[serde(flatten)]
    pub settings: McpSettings,
    /// Đang nghe được cổng chưa (lỗi bind → `error`).
    pub running: bool,
    pub error: Option<String>,
    pub url: String,
}

#[derive(Default)]
pub struct McpState {
    settings: Mutex<Option<McpSettings>>,
    /// Huỷ server đang chạy (đổi cổng / tắt).
    stop: Mutex<Option<oneshot::Sender<()>>>,
    running: Mutex<Option<Result<(), String>>>,
    /// Danh sách công cụ do cửa sổ `mcp` đăng ký (định dạng MCP `tools/list`).
    tools: Mutex<Option<Value>>,
    tools_ready: tokio::sync::Notify,
    pending: Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>,
    next: AtomicU64,
}

fn settings_file() -> std::path::PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .map(|p| p.join("DevStation"))
        .unwrap_or_else(|| std::env::temp_dir().join("devstation"))
        .join("mcp.json")
}

fn new_token() -> String {
    let mut b = [0u8; 24];
    getrandom::getrandom(&mut b).expect("getrandom");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

fn load(state: &McpState) -> McpSettings {
    let mut cur = state.settings.lock().unwrap();
    if let Some(s) = cur.as_ref() {
        return s.clone();
    }
    let s = std::fs::read_to_string(settings_file())
        .ok()
        .and_then(|t| serde_json::from_str::<McpSettings>(&t).ok())
        .filter(|s| s.token.len() >= 32)
        .unwrap_or_else(|| McpSettings { enabled: false, port: DEFAULT_PORT, token: new_token() });
    *cur = Some(s.clone());
    s
}

fn save(state: &McpState, s: &McpSettings) -> Result<(), String> {
    let f = settings_file();
    if let Some(d) = f.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    std::fs::write(&f, serde_json::to_string_pretty(s).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    *state.settings.lock().unwrap() = Some(s.clone());
    Ok(())
}

fn status(state: &McpState) -> McpStatus {
    let s = load(state);
    let run = state.running.lock().unwrap().clone();
    McpStatus {
        url: format!("http://127.0.0.1:{}/mcp", s.port),
        running: matches!(run, Some(Ok(()))),
        error: match run {
            Some(Err(e)) => Some(e),
            _ => None,
        },
        settings: s,
    }
}

/// Lúc khởi động: bật server nếu cấu hình đang bật.
pub fn init(app: &AppHandle) {
    let s = load(&app.state::<McpState>());
    if s.enabled {
        restart(app);
    }
}

/// Dừng server cũ (nếu có) rồi mở lại theo cấu hình hiện tại.
fn restart(app: &AppHandle) {
    let state = app.state::<McpState>();
    if let Some(tx) = state.stop.lock().unwrap().take() {
        let _ = tx.send(());
    }
    *state.running.lock().unwrap() = None;
    let s = load(&state);
    if !s.enabled {
        return;
    }
    let (tx, rx) = oneshot::channel();
    *state.stop.lock().unwrap() = Some(tx);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        // Server cũ vừa nhả cổng có thể chưa kịp → thử vài lần.
        let mut listener = None;
        let mut last = String::new();
        for _ in 0..10 {
            match tokio::net::TcpListener::bind(("127.0.0.1", s.port)).await {
                Ok(l) => {
                    listener = Some(l);
                    break;
                }
                Err(e) => {
                    last = format!("Không mở được cổng {}: {e}", s.port);
                    tokio::time::sleep(Duration::from_millis(200)).await;
                }
            }
        }
        let st = app.state::<McpState>();
        let Some(listener) = listener else {
            *st.running.lock().unwrap() = Some(Err(last));
            let _ = app.emit("mcp-status", status(&st));
            return;
        };
        *st.running.lock().unwrap() = Some(Ok(()));
        let _ = app.emit("mcp-status", status(&st));
        let mut rx = rx;
        loop {
            tokio::select! {
                _ = &mut rx => break,
                acc = listener.accept() => {
                    let Ok((sock, _)) = acc else { continue };
                    let app = app.clone();
                    let token = s.token.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = handle_conn(app, sock, token).await;
                    });
                }
            }
        }
    });
}

/* ───────────────────────── HTTP tối giản ───────────────────────── */

struct Req {
    method: String,
    path: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
}

async fn read_req(sock: &mut tokio::net::TcpStream) -> Result<Option<Req>, String> {
    let mut buf = Vec::with_capacity(4096);
    let mut tmp = [0u8; 8192];
    let head_end = loop {
        if let Some(i) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break i;
        }
        if buf.len() > 64 * 1024 {
            return Err("header quá lớn".into());
        }
        let n = sock.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&tmp[..n]);
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.split("\r\n");
    let first = lines.next().unwrap_or_default();
    let mut parts = first.split_whitespace();
    let method = parts.next().unwrap_or_default().to_string();
    let path = parts.next().unwrap_or_default().to_string();
    let mut headers = HashMap::new();
    for l in lines {
        if let Some((k, v)) = l.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let len: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
    if len > 20 * 1024 * 1024 {
        return Err("body quá lớn".into());
    }
    let mut body = buf[head_end + 4..].to_vec();
    while body.len() < len {
        let n = sock.read(&mut tmp).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
    }
    body.truncate(len);
    Ok(Some(Req { method, path, headers, body }))
}

async fn respond(sock: &mut tokio::net::TcpStream, code: u16, reason: &str, ctype: &str, body: &[u8]) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: keep-alive\r\n\r\n",
        body.len()
    );
    sock.write_all(head.as_bytes()).await?;
    sock.write_all(body).await?;
    sock.flush().await
}

/// Origin hợp lệ: không có (client CLI) hoặc chính máy này. Trang web lạ trong trình duyệt → chặn (DNS rebinding).
fn origin_ok(h: &HashMap<String, String>) -> bool {
    match h.get("origin") {
        None => true,
        Some(o) => {
            let o = o.to_ascii_lowercase();
            o == "null" || o.starts_with("http://127.0.0.1") || o.starts_with("http://localhost") || o.starts_with("vscode-")
        }
    }
}

async fn handle_conn(app: AppHandle, mut sock: tokio::net::TcpStream, token: String) -> Result<(), String> {
    // keep-alive: phục vụ nhiều request trên một kết nối.
    while let Some(req) = read_req(&mut sock).await? {
        let path = req.path.split('?').next().unwrap_or("");
        if path != "/mcp" {
            respond(&mut sock, 404, "Not Found", "text/plain", b"not found").await.map_err(|e| e.to_string())?;
            continue;
        }
        if !origin_ok(&req.headers) {
            respond(&mut sock, 403, "Forbidden", "text/plain", b"origin not allowed").await.map_err(|e| e.to_string())?;
            continue;
        }
        let auth = req.headers.get("authorization").map(String::as_str).unwrap_or("");
        let given = auth.strip_prefix("Bearer ").or_else(|| auth.strip_prefix("bearer ")).unwrap_or("");
        if !ct_eq(given.as_bytes(), token.as_bytes()) {
            respond(&mut sock, 401, "Unauthorized", "application/json", br#"{"error":"invalid token"}"#).await.map_err(|e| e.to_string())?;
            continue;
        }
        match req.method.as_str() {
            "POST" => {
                let msg: Value = match serde_json::from_slice(&req.body) {
                    Ok(v) => v,
                    Err(e) => {
                        let b = json!({"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":format!("Parse error: {e}")}});
                        respond(&mut sock, 400, "Bad Request", "application/json", b.to_string().as_bytes()).await.map_err(|e| e.to_string())?;
                        continue;
                    }
                };
                // Batch (mảng) hoặc một message.
                let out = if let Value::Array(items) = msg {
                    let mut res = Vec::new();
                    for m in items {
                        if let Some(r) = handle_rpc(&app, m).await {
                            res.push(r);
                        }
                    }
                    if res.is_empty() { None } else { Some(Value::Array(res)) }
                } else {
                    handle_rpc(&app, msg).await
                };
                match out {
                    Some(v) => respond(&mut sock, 200, "OK", "application/json", v.to_string().as_bytes()).await,
                    // Notification / response → 202 không thân.
                    None => respond(&mut sock, 202, "Accepted", "application/json", b"").await,
                }
                .map_err(|e| e.to_string())?;
            }
            // Không hỗ trợ luồng SSE từ server → 405 (client tự bỏ qua).
            "GET" => respond(&mut sock, 405, "Method Not Allowed", "text/plain", b"").await.map_err(|e| e.to_string())?,
            "DELETE" => respond(&mut sock, 200, "OK", "text/plain", b"").await.map_err(|e| e.to_string())?,
            _ => respond(&mut sock, 405, "Method Not Allowed", "text/plain", b"").await.map_err(|e| e.to_string())?,
        }
    }
    Ok(())
}

/// So sánh thời gian hằng (token).
fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/* ───────────────────────── JSON-RPC / MCP ───────────────────────── */

fn ok(id: &Value, result: Value) -> Value {
    json!({"jsonrpc":"2.0","id":id,"result":result})
}
fn err(id: &Value, code: i64, message: impl Into<String>) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message.into()}})
}

async fn handle_rpc(app: &AppHandle, msg: Value) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str)?.to_string(); // không có method = response của client → bỏ
    let id = msg.get("id").cloned();
    let params = msg.get("params").cloned().unwrap_or(Value::Null);
    let id = match id {
        Some(i) => i,
        None => return None, // notification (notifications/initialized…)
    };
    Some(match method.as_str() {
        "initialize" => {
            let ver = params.get("protocolVersion").and_then(Value::as_str).unwrap_or(PROTOCOL).to_string();
            ok(
                &id,
                json!({
                    "protocolVersion": ver,
                    "capabilities": { "tools": { "listChanged": false } },
                    "serverInfo": { "name": "devstation", "version": app.package_info().version.to_string() },
                    "instructions": "DevStation: dùng kết nối ĐÃ LƯU trong app (DB, Redis, SSH host, HTTP collection, tunnel). Gọi devstation_list trước để biết tên kết nối. Kết nối PROD: lệnh ghi bị chặn trừ khi truyền allowProdWrite=true — chỉ làm khi người dùng yêu cầu rõ."
                }),
            )
        }
        "ping" => ok(&id, json!({})),
        "tools/list" => match tools(app).await {
            Ok(t) => ok(&id, json!({ "tools": t })),
            Err(e) => err(&id, -32603, e),
        },
        "tools/call" => {
            let name = params.get("name").and_then(Value::as_str).unwrap_or_default().to_string();
            let args = params.get("arguments").cloned().unwrap_or(json!({}));
            match call_js(app, &name, args).await {
                Ok(v) => ok(&id, v),
                // Lỗi công cụ → kết quả isError (để model đọc được), không phải lỗi giao thức.
                Err(e) => ok(&id, json!({ "content": [{ "type": "text", "text": e }], "isError": true })),
            }
        }
        "resources/list" => ok(&id, json!({ "resources": [] })),
        "prompts/list" => ok(&id, json!({ "prompts": [] })),
        _ => err(&id, -32601, format!("Method not found: {method}")),
    })
}

/// Bảo đảm cửa sổ ẩn `mcp` đang chạy và đã đăng ký công cụ.
async fn ensure_window(app: &AppHandle) -> Result<(), String> {
    let state = app.state::<McpState>();
    if state.tools.lock().unwrap().is_some() && app.get_webview_window(WINDOW).is_some() {
        return Ok(());
    }
    if app.get_webview_window(WINDOW).is_none() {
        *state.tools.lock().unwrap() = None;
        let app2 = app.clone();
        let (tx, rx) = oneshot::channel();
        // Tạo cửa sổ phải ở main thread.
        app.run_on_main_thread(move || {
            let r = WebviewWindowBuilder::new(&app2, WINDOW, WebviewUrl::App("index.html?mcp=1".into()))
                .title("DevStation MCP")
                .visible(false)
                .skip_taskbar(true)
                .build()
                .map(|_| ())
                .map_err(|e| e.to_string());
            let _ = tx.send(r);
        })
        .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())??;
    }
    let notified = state.tools_ready.notified();
    if state.tools.lock().unwrap().is_some() {
        return Ok(());
    }
    tokio::time::timeout(Duration::from_secs(30), notified).await.map_err(|_| "Cửa sổ MCP không khởi động được (quá 30s)".to_string())?;
    Ok(())
}

async fn tools(app: &AppHandle) -> Result<Value, String> {
    ensure_window(app).await?;
    Ok(app.state::<McpState>().tools.lock().unwrap().clone().unwrap_or(json!([])))
}

async fn call_js(app: &AppHandle, name: &str, args: Value) -> Result<Value, String> {
    ensure_window(app).await?;
    let state = app.state::<McpState>();
    let rid = state.next.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = oneshot::channel();
    state.pending.lock().unwrap().insert(rid, tx);
    app.emit_to(WINDOW, "mcp-call", json!({ "rid": rid, "name": name, "args": args })).map_err(|e| e.to_string())?;
    match tokio::time::timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(r)) => r,
        Ok(Err(_)) => Err("Cửa sổ MCP đã đóng giữa chừng".into()),
        Err(_) => {
            state.pending.lock().unwrap().remove(&rid);
            Err("Quá thời gian (10 phút)".into())
        }
    }
}

/* ───────────────────────── Lệnh Tauri ───────────────────────── */

/// Cửa sổ `mcp` đăng ký danh sách công cụ (định dạng MCP).
#[tauri::command]
pub fn mcp_register_tools(window: tauri::Window, state: State<McpState>, tools: Value) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("chỉ cửa sổ mcp".into());
    }
    *state.tools.lock().unwrap() = Some(tools);
    state.tools_ready.notify_waiters();
    Ok(())
}

/// Cửa sổ `mcp` trả kết quả một lượt gọi công cụ (`result` đã theo định dạng MCP CallToolResult).
#[tauri::command]
pub fn mcp_reply(window: tauri::Window, state: State<McpState>, rid: u64, result: Option<Value>, error: Option<String>) -> Result<(), String> {
    if window.label() != WINDOW {
        return Err("chỉ cửa sổ mcp".into());
    }
    if let Some(tx) = state.pending.lock().unwrap().remove(&rid) {
        let _ = tx.send(match error {
            Some(e) => Err(e),
            None => Ok(result.unwrap_or(json!({ "content": [] }))),
        });
    }
    Ok(())
}

#[tauri::command]
pub fn mcp_status(state: State<McpState>) -> McpStatus {
    status(&state)
}

/// Settings: bật/tắt, đổi cổng, tạo token mới.
#[tauri::command]
pub async fn mcp_settings_set(app: AppHandle, enabled: bool, port: u16, regenerate_token: bool) -> Result<McpStatus, String> {
    let state = app.state::<McpState>();
    let mut s = load(&state);
    if port < 1024 {
        return Err("Cổng phải ≥ 1024".into());
    }
    s.enabled = enabled;
    s.port = port;
    if regenerate_token {
        s.token = new_token();
    }
    save(&state, &s)?;
    restart(&app);
    // Chờ server bind xong để trả trạng thái thật.
    for _ in 0..30 {
        if !enabled || state.running.lock().unwrap().is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(status(&state))
}

/// Cửa sổ `mcp` bị đóng → bỏ danh sách công cụ, huỷ các lượt đang chờ.
pub fn on_window_destroyed(app: &AppHandle, label: &str) {
    if label != WINDOW {
        return;
    }
    let state = app.state::<McpState>();
    *state.tools.lock().unwrap() = None;
    state.pending.lock().unwrap().clear();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin() {
        let mut h = HashMap::new();
        assert!(origin_ok(&h));
        h.insert("origin".into(), "http://localhost:3000".into());
        assert!(origin_ok(&h));
        h.insert("origin".into(), "https://evil.example".into());
        assert!(!origin_ok(&h));
    }

    #[test]
    fn token_cmp() {
        assert!(ct_eq(b"abc", b"abc"));
        assert!(!ct_eq(b"abc", b"abd"));
        assert!(!ct_eq(b"abc", b"abcd"));
    }
}
