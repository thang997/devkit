//! Tunnel người dùng (app SSH) chạy NỀN, không phụ thuộc cửa sổ SSH.
//!
//! Trước đây tunnel đi theo cửa sổ SSH (đóng cửa sổ là tắt) và việc tự nối lại nằm ở JS của cửa sổ đó → muốn
//! tunnel chạy phải mở app SSH. Giờ Rust giữ trọn vòng đời: mở `ssh -N`, đọc stderr, phân loại lỗi, tự nối lại
//! (3s, 6s, 12s… tối đa 60s), mở các tunnel ⚡ autostart ngay khi DevKit khởi động. Cửa sổ SSH chỉ là nơi
//! xem/điều khiển: `tunnel_bg_list` lấy trạng thái hiện tại, event `ssh-tunnel-state` cập nhật.
//! Sống tới khi tắt hẳn DevKit (đóng cửa sổ cuối cùng) — `kill_all` + Job Object (procjob.rs) dọn tiến trình.
//!
//! Tunnel phụ của DB/Redis KHÔNG ở đây (vẫn `ssh_tunnel_open`, đi theo cửa sổ DB/Redis).

use std::collections::HashMap;
use std::io::BufRead;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};

use crate::ssh::{spawn_tunnel, TunnelCfg};

/// Lỗi không tự hết khi thử lại (sai key, sai host key, sai tên máy, cổng local bận…) → dừng, chờ người dùng sửa.
fn is_fatal(msg: &str) -> bool {
    let m = msg.to_lowercase();
    [
        "permission denied", "host key verification", "could not resolve", "no such identity", "invalid format",
        "bad configuration", "address already in use", "cổng local", "không hợp lệ", "không tìm thấy ssh",
        "thiếu cổng đích",
    ]
    .iter()
    .any(|k| m.contains(k))
}

/// Lỗi mở kênh tới đích khi ssh vẫn chạy (dịch vụ đích tắt / từ chối) — chỉ cảnh báo.
fn is_channel_fail(line: &str) -> bool {
    let m = line.to_lowercase();
    (m.contains("channel ") && m.contains("open failed")) || m.contains("connect failed") || m.contains("administratively prohibited")
}

/// Dòng stderr đáng nhớ làm "lý do" khi ssh thoát.
fn is_error_line(line: &str) -> bool {
    let m = line.to_lowercase();
    ["denied", "refused", "failed", "cannot", "error", "address already", "timed out", "could not", "closed by", "reset by"]
        .iter()
        .any(|k| m.contains(k))
}

/// Lần thử thứ `attempt` (từ 1) chờ bao lâu: 3, 6, 12, 24, 48, 60, 60… giây.
fn backoff_secs(attempt: u32) -> u64 {
    (3u64 << attempt.saturating_sub(1).min(5)).min(60)
}

#[derive(Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct TunState {
    pub id: String,
    /// starting | running | warn | retrying | error (stopped = không có trong danh sách).
    pub status: String,
    /// Dòng lỗi / lý do (thô, tiếng Anh của ssh hoặc lỗi Rust) — UI tự dịch phần khung.
    pub msg: String,
    /// retrying: chờ bao nhiêu giây, lần thử thứ mấy.
    pub secs: u64,
    pub attempt: u32,
}

struct Entry {
    /// Mỗi lần start/stop tăng thế hệ → vòng lặp cũ thấy lệch thì tự thoát.
    gen: u64,
    child: Option<Arc<Mutex<std::process::Child>>>,
    state: TunState,
    /// Số lần cảnh báo "channel open failed" — hẹn giờ hạ cảnh báo chỉ áp dụng cho cảnh báo mới nhất.
    warn_seq: u64,
    /// Cấu hình đang chạy — `shared_port` tìm tunnel cùng đích cho DB/Redis dùng chung.
    cfg: TunnelCfg,
}

#[derive(Default)]
pub struct TunSup {
    map: Mutex<HashMap<String, Entry>>,
    next_gen: Mutex<u64>,
    /// Đã mở các tunnel autostart trong lần chạy này chưa (lúc khởi động đọc file, hoặc lần đầu app SSH đồng bộ).
    autostarted: Mutex<bool>,
    /// Cấu hình mọi tunnel đã biết (đã chạy trong lượt này / có trong danh sách app SSH gửi) — menu khay bật lại được
    /// tunnel đang dừng mà không cần mở app SSH. Giữ thứ tự app SSH gửi.
    known: Mutex<Vec<TunnelCfg>>,
}

/// Một dòng tunnel trong menu khay: `status` None = đang dừng.
pub struct TrayTunnel {
    pub id: String,
    pub name: String,
    pub status: Option<String>,
}

fn remember(sup: &TunSup, cfg: &TunnelCfg) {
    let mut k = sup.known.lock().unwrap();
    match k.iter_mut().find(|c| c.id == cfg.id) {
        Some(c) => *c = cfg.clone(),
        None => k.push(cfg.clone()),
    }
}

/// Một tunnel đang bật — khối "Đang chạy nền" ở màn hình chính (nhóm quyền shell: không lộ cấu hình, chỉ tên + cổng).
#[derive(Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HomeTunnel {
    pub id: String,
    pub name: String,
    pub status: String,
    pub local_port: u16,
    pub host: String,
}

/// Tunnel người dùng đang bật (starting/running/warn/retrying), theo thứ tự app SSH gửi. Tunnel lỗi hẳn / đang dừng bỏ qua.
#[tauri::command]
pub fn tunnel_bg_home(state: State<TunSup>) -> Vec<HomeTunnel> {
    let known = state.known.lock().unwrap().clone();
    let map = state.map.lock().unwrap();
    known
        .into_iter()
        .filter_map(|c| {
            let st = map.get(&c.id)?.state.status.clone();
            if st == "error" {
                return None;
            }
            Some(HomeTunnel {
                name: c.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("{}@{}:{}", c.user, c.host, c.local_port)),
                status: st,
                local_port: c.local_port,
                host: c.host.clone(),
                id: c.id,
            })
        })
        .collect()
}

/// Danh sách cho menu khay (tunnel đã biết + trạng thái hiện tại).
pub fn tray_list(app: &AppHandle) -> Vec<TrayTunnel> {
    let sup = app.state::<TunSup>();
    let known = sup.known.lock().unwrap().clone();
    let map = sup.map.lock().unwrap();
    known
        .into_iter()
        .map(|c| TrayTunnel {
            name: c.name.clone().filter(|n| !n.trim().is_empty()).unwrap_or_else(|| format!("{}@{}:{}", c.user, c.host, c.local_port)),
            status: map.get(&c.id).map(|e| e.state.status.clone()),
            id: c.id,
        })
        .collect()
}

/// Menu khay: đang bật → dừng; đang dừng → mở.
pub fn toggle(app: &AppHandle, id: &str) {
    let running = app.state::<TunSup>().map.lock().unwrap().contains_key(id);
    if running {
        stop(app, id);
        return;
    }
    let cfg = app.state::<TunSup>().known.lock().unwrap().iter().find(|c| c.id == id).cloned();
    if let Some(cfg) = cfg {
        start(app, cfg);
    }
}

pub fn stop_all(app: &AppHandle) {
    let ids: Vec<String> = app.state::<TunSup>().map.lock().unwrap().keys().cloned().collect();
    for id in ids {
        stop(app, &id);
    }
}

fn emit(app: &AppHandle, st: &TunState) {
    let _ = app.emit("ssh-tunnel-state", st);
    crate::tray::refresh(app); // tự bỏ qua khi menu không đổi
}

/// Cập nhật trạng thái nếu vòng lặp còn hiệu lực (đúng thế hệ). Trả false = đã bị dừng / thay.
fn set(app: &AppHandle, id: &str, gen: u64, f: impl FnOnce(&mut TunState)) -> bool {
    let sup = app.state::<TunSup>();
    let snap = {
        let mut map = sup.map.lock().unwrap();
        let Some(e) = map.get_mut(id).filter(|e| e.gen == gen) else { return false };
        f(&mut e.state);
        e.state.clone()
    };
    emit(app, &snap);
    true
}

fn alive(app: &AppHandle, id: &str, gen: u64) -> bool {
    app.state::<TunSup>().map.lock().unwrap().get(id).is_some_and(|e| e.gen == gen)
}

fn kill_child(c: Option<Arc<Mutex<std::process::Child>>>) {
    if let Some(c) = c {
        let mut c = c.lock().unwrap();
        let _ = c.kill();
        let _ = c.wait(); // chờ nhả cổng local trước khi mở lại
    }
}

/// Bắt đầu (hoặc khởi động lại) một tunnel nền.
pub fn start(app: &AppHandle, cfg: TunnelCfg) {
    let sup = app.state::<TunSup>();
    remember(&sup, &cfg);
    let gen = {
        let mut g = sup.next_gen.lock().unwrap();
        *g += 1;
        *g
    };
    let old = {
        let mut map = sup.map.lock().unwrap();
        let st = TunState { id: cfg.id.clone(), status: "starting".into(), ..Default::default() };
        map.insert(cfg.id.clone(), Entry { gen, child: None, state: st, warn_seq: 0, cfg: cfg.clone() }).and_then(|e| e.child)
    };
    let app = app.clone();
    std::thread::spawn(move || {
        kill_child(old);
        run(app, cfg, gen);
    });
}

/// Vòng đời một tunnel: mở → đọc stderr tới khi ssh thoát → lỗi cố định thì dừng, không thì chờ rồi mở lại.
fn run(app: AppHandle, cfg: TunnelCfg, gen: u64) {
    let id = cfg.id.clone();
    let mut attempt: u32 = 0;
    loop {
        if !set(&app, &id, gen, |s| {
            s.status = "starting".into();
            s.msg.clear();
        }) {
            return;
        }
        let started = Instant::now();
        let mut last_err = String::new();
        match spawn_tunnel(&cfg) {
            Err(e) => {
                if is_fatal(&e) {
                    set(&app, &id, gen, |s| {
                        s.status = "error".into();
                        s.msg = e;
                    });
                    return;
                }
                last_err = e;
            }
            Ok(mut child) => {
                let stderr = child.stderr.take();
                let child = Arc::new(Mutex::new(child));
                {
                    let sup = app.state::<TunSup>();
                    let mut map = sup.map.lock().unwrap();
                    match map.get_mut(&id).filter(|e| e.gen == gen) {
                        Some(e) => e.child = Some(child.clone()),
                        None => {
                            drop(map);
                            kill_child(Some(child));
                            return;
                        }
                    }
                }
                set(&app, &id, gen, |s| {
                    s.status = "running".into();
                    s.msg.clear();
                });
                if let Some(stderr) = stderr {
                    for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
                        let line = line.trim().to_string();
                        if line.is_empty() {
                            continue;
                        }
                        if is_channel_fail(&line) {
                            // Đích chưa nhận kết nối — ssh vẫn chạy; 30s không lỗi mới thì về running.
                            let seq = {
                                let sup = app.state::<TunSup>();
                                let mut map = sup.map.lock().unwrap();
                                let Some(e) = map.get_mut(&id).filter(|e| e.gen == gen) else { break };
                                e.warn_seq += 1;
                                e.warn_seq
                            };
                            set(&app, &id, gen, |s| {
                                s.status = "warn".into();
                                s.msg = line.clone();
                            });
                            let (app2, id2) = (app.clone(), id.clone());
                            std::thread::spawn(move || {
                                std::thread::sleep(Duration::from_secs(30));
                                let sup = app2.state::<TunSup>();
                                let snap = {
                                    let mut map = sup.map.lock().unwrap();
                                    let Some(e) = map.get_mut(&id2).filter(|e| e.gen == gen) else { return };
                                    if e.state.status != "warn" || e.warn_seq != seq {
                                        return;
                                    }
                                    e.state.status = "running".into();
                                    e.state.msg.clear();
                                    e.state.clone()
                                };
                                emit(&app2, &snap);
                            });
                            continue;
                        }
                        if is_error_line(&line) {
                            last_err = line;
                        }
                    }
                }
                let _ = child.lock().unwrap().wait();
                if !alive(&app, &id, gen) {
                    return; // người dùng dừng / mở lại
                }
                if is_fatal(&last_err) {
                    set(&app, &id, gen, |s| {
                        s.status = "error".into();
                        s.msg = last_err;
                    });
                    return;
                }
            }
        }
        // Chạy ổn được một lúc rồi mới rớt → đếm lại từ đầu.
        attempt = if started.elapsed() > Duration::from_secs(30) { 1 } else { attempt + 1 };
        let secs = backoff_secs(attempt);
        if !set(&app, &id, gen, |s| {
            s.status = "retrying".into();
            s.msg = last_err.clone();
            s.secs = secs;
            s.attempt = attempt;
        }) {
            return;
        }
        // Ngủ từng nhịp ngắn để bấm Dừng / mở lại có hiệu lực ngay.
        let until = Instant::now() + Duration::from_secs(secs);
        while Instant::now() < until {
            std::thread::sleep(Duration::from_millis(250));
            if !alive(&app, &id, gen) {
                return;
            }
        }
    }
}

pub fn stop(app: &AppHandle, id: &str) {
    let e = app.state::<TunSup>().map.lock().unwrap().remove(id);
    if let Some(e) = e {
        // Báo cửa sổ SSH (dừng từ menu khay) — trước khi kill để UI đổi ngay.
        emit(app, &TunState { id: id.to_string(), status: "stopped".into(), ..Default::default() });
        // Đồng bộ (kill + chờ thoát): mở lại ngay sau đó cần cổng local đã được nhả.
        kill_child(e.child);
    }
}

/// Tắt app: kill mọi tunnel nền.
pub fn kill_all(sup: &TunSup) {
    for (_, e) in sup.map.lock().unwrap().drain() {
        if let Some(c) = e.child {
            let _ = c.lock().unwrap().kill();
        }
    }
}

fn data_file(name: &str) -> std::path::PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(std::path::PathBuf::from)
        .map(|p| p.join("DevKit"))
        .unwrap_or_else(|| std::env::temp_dir().join("devkit"))
        .join(name)
}

fn autostart_file() -> std::path::PathBuf {
    data_file("tunnels-autostart.json")
}

/// Lúc DevKit khởi động: mở các tunnel ⚡ đã lưu (file do app SSH ghi qua `tunnel_bg_autostart_save`).
/// Bản dev (`app:dev`) bỏ qua — chạy song song bản cài sẽ tranh cổng; đặt `DS_TUNNEL_AUTOSTART=1` để thử.
pub fn init(app: &AppHandle) {
    // Danh sách tunnel cho menu khay (mọi bản, kể cả dev).
    if let Some(list) = std::fs::read_to_string(data_file("tunnels-known.json")).ok().and_then(|t| serde_json::from_str::<Vec<TunnelCfg>>(&t).ok()) {
        *app.state::<TunSup>().known.lock().unwrap() = list;
    }
    if cfg!(debug_assertions) && std::env::var_os("DS_TUNNEL_AUTOSTART").is_none() {
        return;
    }
    let Ok(text) = std::fs::read_to_string(autostart_file()) else { return };
    let Ok(list) = serde_json::from_str::<Vec<TunnelCfg>>(&text) else { return };
    *app.state::<TunSup>().autostarted.lock().unwrap() = true;
    for c in &list {
        remember(&app.state::<TunSup>(), c);
    }
    for cfg in list {
        start(app, cfg);
    }
}

#[tauri::command]
pub fn tunnel_bg_start(app: AppHandle, cfg: TunnelCfg) {
    start(&app, cfg);
}

#[tauri::command]
pub fn tunnel_bg_stop(app: AppHandle, id: String) {
    stop(&app, &id);
}

/// Tunnel nền đang chạy (running/warn) forward tới đúng đích của `cfg` (cùng server SSH, user, key, đích) → cổng local
/// của nó. DB/Redis/MCP gọi trước khi tự mở tunnel phụ: dùng chung thay vì thêm một tiến trình ssh + kết nối SSH nữa
/// (trước đây người dùng bật tunnel 3306 rồi mở DB qua SSH → hai ssh.exe tới cùng đích).
#[tauri::command]
pub fn ssh_tunnel_shared(state: State<TunSup>, cfg: TunnelCfg) -> Option<u16> {
    let map = state.map.lock().unwrap();
    map.values()
        .find(|e| matches!(e.state.status.as_str(), "running" | "warn") && e.cfg.same_forward(&cfg))
        .map(|e| e.cfg.local_port)
}

/// Trạng thái mọi tunnel nền (cửa sổ SSH mở sau gọi để hiện đúng).
#[tauri::command]
pub fn tunnel_bg_list(state: State<TunSup>) -> Vec<TunState> {
    state.map.lock().unwrap().values().map(|e| e.state.clone()).collect()
}

/// App SSH gửi TOÀN BỘ danh sách tunnel (menu khay bật/tắt được mọi tunnel) — mỗi lần danh sách đổi.
#[tauri::command]
pub fn tunnel_bg_known(app: AppHandle, state: State<TunSup>, cfgs: Vec<TunnelCfg>) {
    // Lưu lại → lần chạy sau menu khay có đủ danh sách ngay cả khi chưa mở app SSH.
    if let Ok(text) = serde_json::to_string(&cfgs) {
        let f = data_file("tunnels-known.json");
        if let Some(d) = f.parent() {
            let _ = std::fs::create_dir_all(d);
        }
        let _ = std::fs::write(f, text);
    }
    *state.known.lock().unwrap() = cfgs;
    crate::tray::refresh(&app);
}

/// App SSH ghi lại danh sách tunnel ⚡ (mỗi lần danh sách đổi) để lần chạy sau Rust tự mở lúc khởi động.
/// Lần đầu trong lượt chạy mà lúc khởi động chưa mở (chưa có file — vừa cập nhật lên bản này) → mở luôn.
#[tauri::command]
pub fn tunnel_bg_autostart_save(app: AppHandle, state: State<TunSup>, cfgs: Vec<TunnelCfg>) -> Result<(), String> {
    let f = autostart_file();
    if let Some(dir) = f.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let text = serde_json::to_string(&cfgs).map_err(|e| e.to_string())?;
    std::fs::write(&f, text).map_err(|e| e.to_string())?;
    let first = {
        let mut done = state.autostarted.lock().unwrap();
        !std::mem::replace(&mut *done, true)
    };
    if first {
        let running: Vec<String> = state.map.lock().unwrap().keys().cloned().collect();
        for cfg in cfgs.into_iter().filter(|c| !running.contains(&c.id)) {
            start(&app, cfg);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backoff() {
        assert_eq!((1..=8).map(backoff_secs).collect::<Vec<_>>(), vec![3, 6, 12, 24, 48, 60, 60, 60]);
    }

    #[test]
    fn classify() {
        assert!(is_fatal("user@h: Permission denied (publickey)."));
        assert!(is_fatal("Cổng local 3307 đang được chương trình khác dùng"));
        assert!(is_fatal("Host không hợp lệ: \"-oProxyCommand=x\""));
        assert!(!is_fatal("Connection closed by 1.2.3.4 port 22"));
        assert!(!is_fatal("ssh: connect to host h port 22: Connection timed out"));
        assert!(is_channel_fail("channel 2: open failed: connect failed: Connection refused"));
        assert!(!is_channel_fail("Connection closed by 1.2.3.4 port 22"));
        assert!(is_error_line("Connection closed by 1.2.3.4 port 22"));
        assert!(!is_error_line("Warning: Permanently added 'h' to the list of known hosts."));
    }
}
