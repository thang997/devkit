//! Mock server của app HTTP: server HTTP/1.1 nhỏ (hyper) trả response mẫu theo route.
//!
//! - Cấu hình (route + ví dụ) do UI dựng từ thư mục collection (`src/apps/http/mock.ts`) rồi gửi xuống bằng
//!   `mock_start` / `mock_update` (đổi collection lúc đang chạy → cập nhật nóng, không cần khởi động lại).
//! - Không gắn cửa sổ: đóng cửa sổ HTTP server vẫn chạy (như tunnel nền) tới khi `mock_stop` hoặc tắt app.
//! - Mỗi request: khớp method + đường dẫn (`/users/:id`, `{id}`, `*`), chọn ví dụ ĐẦU TIÊN thoả điều kiện
//!   (query / header / body), điền giá trị động `{{params.id}}` `{{query.x}}` `{{header.x}}` `{{body.a.b[0]}}`
//!   `{{$guid}}` `{{$timestamp}}`…, trễ `delayMs`, CORS tuỳ chọn. Ghi nhật ký (500 dòng gần nhất) + event `mock-event`.
use std::collections::{HashMap, VecDeque};
use std::convert::Infallible;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex, OnceLock, RwLock};
use std::time::{Duration, Instant};

use bytes::Bytes;
use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Incoming;
use hyper::header::{HeaderName, HeaderValue};
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

const MAX_BODY: usize = 10 * 1024 * 1024;
const LOG_KEEP: usize = 500;
const LOG_BODY: usize = 64 * 1024;
const MAX_DELAY_MS: u64 = 60_000;

#[derive(Deserialize, Clone, Debug)]
pub struct Hdr {
    name: String,
    value: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Cond {
    /// "query" | "header" | "body"
    #[serde(rename = "in")]
    src: String,
    key: String,
    /// Rỗng = chỉ cần có (query/header/trường body tồn tại).
    #[serde(default)]
    value: String,
}

#[derive(Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Example {
    #[serde(default)]
    name: String,
    status: u16,
    #[serde(default)]
    headers: Vec<Hdr>,
    #[serde(default)]
    body: String,
    #[serde(default)]
    delay_ms: u64,
    #[serde(default)]
    conds: Vec<Cond>,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Route {
    name: String,
    method: String,
    path: String,
    #[serde(default)]
    examples: Vec<Example>,
}

#[derive(Deserialize, Clone, Debug, Default)]
pub struct Cfg {
    #[serde(default)]
    routes: Vec<Route>,
    #[serde(default)]
    cors: bool,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    seq: u64,
    ts: u64,
    method: String,
    path: String,
    status: u16,
    route: Option<String>,
    example: Option<String>,
    ms: u64,
    req_headers: Vec<(String, String)>,
    req_body: String,
    res_headers: Vec<(String, String)>,
    res_body: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct ServerInfo {
    id: String,
    port: u16,
    lan: bool,
    routes: usize,
}

struct Server {
    port: u16,
    lan: bool,
    cfg: Arc<RwLock<Cfg>>,
    log: Arc<Mutex<VecDeque<LogEntry>>>,
    stop: watch::Sender<bool>,
}

fn servers() -> &'static Mutex<HashMap<String, Server>> {
    static S: OnceLock<Mutex<HashMap<String, Server>>> = OnceLock::new();
    S.get_or_init(Default::default)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn emit_status(app: &AppHandle, id: &str, running: bool, port: u16) {
    let _ = app.emit("mock-status", serde_json::json!({ "id": id, "running": running, "port": port }));
}

/* ── lệnh ── */

/// Bật server (đang chạy thì tắt rồi bật lại). `port` 0 = cổng ngẫu nhiên. Trả cổng thật đang nghe.
#[tauri::command]
pub async fn mock_start(app: AppHandle, id: String, port: u16, lan: bool, cfg: Cfg) -> Result<u16, String> {
    mock_stop(app.clone(), id.clone());
    let ip = if lan { [0, 0, 0, 0] } else { [127, 0, 0, 1] };
    let listener = tokio::net::TcpListener::bind(SocketAddr::from((ip, port)))
        .await
        .map_err(|e| if e.kind() == std::io::ErrorKind::AddrInUse { format!("__PORT_IN_USE__:{port}") } else { e.to_string() })?;
    let real = listener.local_addr().map_err(|e| e.to_string())?.port();
    let cfg = Arc::new(RwLock::new(cfg));
    let log = Arc::new(Mutex::new(VecDeque::new()));
    let (stop, stopped) = watch::channel(false);
    servers().lock().unwrap().insert(id.clone(), Server { port: real, lan, cfg: cfg.clone(), log: log.clone(), stop });
    let (app2, id2) = (app.clone(), id.clone());
    let on_log: OnLog = Arc::new(move |e: &LogEntry| {
        let _ = app2.emit("mock-event", serde_json::json!({ "id": id2, "entry": e }));
    });
    tauri::async_runtime::spawn(serve(listener, cfg, log, stopped, on_log));
    emit_status(&app, &id, true, real);
    Ok(real)
}

type OnLog = Arc<dyn Fn(&LogEntry) + Send + Sync>;

/// Vòng nhận kết nối tới khi `stopped` đổi (tách khỏi lệnh Tauri để test được không cần AppHandle).
async fn serve(listener: tokio::net::TcpListener, cfg: Arc<RwLock<Cfg>>, log: Arc<Mutex<VecDeque<LogEntry>>>, mut stopped: watch::Receiver<bool>, on_log: OnLog) {
    let seq = Arc::new(std::sync::atomic::AtomicU64::new(0));
    loop {
        tokio::select! {
            _ = stopped.changed() => break,
            acc = listener.accept() => {
                let Ok((stream, _)) = acc else { continue };
                let (cfg, log, on_log, seq, mut stop_conn) = (cfg.clone(), log.clone(), on_log.clone(), seq.clone(), stopped.clone());
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(move |req| {
                        let (cfg, log, on_log, seq) = (cfg.clone(), log.clone(), on_log.clone(), seq.clone());
                        async move { Ok::<_, Infallible>(handle(req, cfg, log, on_log, seq).await) }
                    });
                    let conn = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), svc);
                    tokio::pin!(conn);
                    tokio::select! {
                        _ = conn.as_mut() => {}
                        _ = stop_conn.changed() => conn.as_mut().graceful_shutdown(),
                    }
                });
            }
        }
    }
}

/// Cập nhật route / CORS của server đang chạy (không đổi cổng).
#[tauri::command]
pub fn mock_update(id: String, cfg: Cfg) -> Result<(), String> {
    let map = servers().lock().unwrap();
    let s = map.get(&id).ok_or("__NOT_RUNNING__")?;
    *s.cfg.write().unwrap() = cfg;
    Ok(())
}

#[tauri::command]
pub fn mock_stop(app: AppHandle, id: String) {
    if let Some(s) = servers().lock().unwrap().remove(&id) {
        let _ = s.stop.send(true);
        emit_status(&app, &id, false, s.port);
    }
}

#[tauri::command]
pub fn mock_list() -> Vec<ServerInfo> {
    servers()
        .lock()
        .unwrap()
        .iter()
        .map(|(id, s)| ServerInfo { id: id.clone(), port: s.port, lan: s.lan, routes: s.cfg.read().unwrap().routes.len() })
        .collect()
}

/// Nhật ký gần nhất (mới nhất ở cuối). `after` = chỉ lấy dòng có seq lớn hơn.
#[tauri::command]
pub fn mock_log(id: String, after: Option<u64>) -> Vec<LogEntry> {
    let map = servers().lock().unwrap();
    let Some(s) = map.get(&id) else { return vec![] };
    let log = s.log.lock().unwrap();
    log.iter().filter(|e| after.map_or(true, |a| e.seq > a)).cloned().collect()
}

#[tauri::command]
pub fn mock_clear_log(id: String) {
    if let Some(s) = servers().lock().unwrap().get(&id) {
        s.log.lock().unwrap().clear();
    }
}

/* ── xử lý một request ── */

struct Ctx<'a> {
    method: &'a str,
    path: &'a str,
    params: HashMap<String, String>,
    query: Vec<(String, String)>,
    headers: &'a [(String, String)],
    body: &'a str,
    json: Option<serde_json::Value>,
}

async fn handle(
    req: Request<Incoming>,
    cfg: Arc<RwLock<Cfg>>,
    log: Arc<Mutex<VecDeque<LogEntry>>>,
    on_log: OnLog,
    seq: Arc<std::sync::atomic::AtomicU64>,
) -> Response<Full<Bytes>> {
    let t0 = Instant::now();
    let method = req.method().as_str().to_string();
    let uri = req.uri().clone();
    let path = uri.path().to_string();
    let full_path = uri.path_and_query().map(|p| p.as_str().to_string()).unwrap_or_else(|| path.clone());
    let headers: Vec<(String, String)> = req
        .headers()
        .iter()
        .map(|(k, v)| (k.as_str().to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned()))
        .collect();
    let preflight = method == "OPTIONS" && req.headers().contains_key("access-control-request-method");
    let body_bytes = match Limited::new(req.into_body(), MAX_BODY).collect().await {
        Ok(b) => b.to_bytes(),
        Err(_) => Bytes::new(),
    };
    let body = String::from_utf8_lossy(&body_bytes).into_owned();
    let query = parse_query(uri.query().unwrap_or(""));

    let cfg = cfg.read().unwrap().clone();
    let (status, mut res_headers, res_body, route, example, delay) = if preflight && cfg.cors {
        (204, vec![], String::new(), None, None, 0)
    } else {
        respond(&cfg, &method, &path, query, &headers, &body)
    };
    if cfg.cors {
        for (k, v) in [
            ("access-control-allow-origin", "*"),
            ("access-control-allow-methods", "*"),
            ("access-control-allow-headers", "*"),
            ("access-control-expose-headers", "*"),
        ] {
            if !res_headers.iter().any(|(n, _)| n.eq_ignore_ascii_case(k)) {
                res_headers.push((k.into(), v.into()));
            }
        }
    }
    if delay > 0 {
        tokio::time::sleep(Duration::from_millis(delay.min(MAX_DELAY_MS))).await;
    }

    let mut resp = Response::new(Full::new(Bytes::from(res_body.clone())));
    *resp.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::OK);
    for (k, v) in &res_headers {
        if let (Ok(n), Ok(v)) = (HeaderName::from_bytes(k.trim().as_bytes()), HeaderValue::from_str(v)) {
            resp.headers_mut().append(n, v);
        }
    }

    let entry = LogEntry {
        seq: seq.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1,
        ts: now_ms(),
        method,
        path: full_path,
        status,
        route,
        example,
        ms: t0.elapsed().as_millis() as u64,
        req_headers: headers,
        req_body: cut(&body),
        res_headers,
        res_body: cut(&res_body),
    };
    {
        let mut l = log.lock().unwrap();
        if l.len() >= LOG_KEEP {
            l.pop_front();
        }
        l.push_back(entry.clone());
    }
    on_log(&entry);
    resp
}

fn cut(s: &str) -> String {
    if s.len() <= LOG_BODY {
        return s.to_string();
    }
    let mut end = LOG_BODY;
    while !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

type Out = (u16, Vec<(String, String)>, String, Option<String>, Option<String>, u64);

/// Khớp route + chọn ví dụ + điền giá trị động. Tách khỏi hyper để test được.
fn respond(cfg: &Cfg, method: &str, path: &str, query: Vec<(String, String)>, headers: &[(String, String)], body: &str) -> Out {
    // Route khớp "cụ thể" nhất thắng: nhiều đoạn tĩnh hơn, ít `*` hơn; cùng điểm → route đứng trước.
    let mut best: Option<(&Route, HashMap<String, String>, (usize, usize))> = None;
    for r in &cfg.routes {
        if !(r.method.eq_ignore_ascii_case(method) || r.method == "*" || (method == "HEAD" && r.method.eq_ignore_ascii_case("GET"))) {
            continue;
        }
        if let Some((params, score)) = match_path(&r.path, path) {
            if best.as_ref().map_or(true, |b| score > b.2) {
                best = Some((r, params, score));
            }
        }
    }
    let Some((route, params, _)) = best else {
        let list: Vec<String> = cfg.routes.iter().map(|r| format!("{} {}", r.method, r.path)).collect();
        let body = serde_json::json!({ "error": "No mock route matches this request", "method": method, "path": path, "routes": list });
        return (404, vec![("content-type".into(), "application/json".into())], serde_json::to_string_pretty(&body).unwrap_or_default(), None, None, 0);
    };
    let json = serde_json::from_str::<serde_json::Value>(body).ok();
    let ctx = Ctx { method, path, params, query, headers, body, json };
    let Some(ex) = route.examples.iter().find(|e| e.conds.iter().all(|c| cond_ok(c, &ctx))) else {
        let msg = if route.examples.is_empty() { "This route has no example response yet" } else { "No example matches the conditions" };
        let body = serde_json::json!({ "error": msg, "route": route.name });
        return (501, vec![("content-type".into(), "application/json".into())], body.to_string(), Some(route.name.clone()), None, 0);
    };
    let mut hs: Vec<(String, String)> = ex.headers.iter().filter(|h| !h.name.trim().is_empty()).map(|h| (h.name.trim().to_string(), render(&h.value, &ctx))).collect();
    let out = render(&ex.body, &ctx);
    if !hs.iter().any(|(n, _)| n.eq_ignore_ascii_case("content-type")) && !out.is_empty() {
        let t = out.trim_start();
        let ct = if t.starts_with('{') || t.starts_with('[') {
            "application/json"
        } else if t.starts_with('<') {
            "application/xml; charset=utf-8"
        } else {
            "text/plain; charset=utf-8"
        };
        hs.push(("content-type".into(), ct.into()));
    }
    let body = if method == "HEAD" { String::new() } else { out };
    (ex.status, hs, body, Some(route.name.clone()), Some(ex.name.clone()), ex.delay_ms)
}

/// `/users/:id`, `/users/{id}`, `/files/*` (đuôi), `*` giữa = một đoạn bất kỳ. Bỏ `/` cuối. Trả tham số + điểm (tĩnh, -wildcard).
fn match_path(pattern: &str, path: &str) -> Option<(HashMap<String, String>, (usize, usize))> {
    let segs = |s: &str| s.trim_matches('/').split('/').filter(|x| !x.is_empty()).map(str::to_string).collect::<Vec<_>>();
    let p = segs(pattern);
    let a = segs(path);
    let mut params = HashMap::new();
    let (mut stat, mut wild) = (0usize, 0usize);
    for (i, seg) in p.iter().enumerate() {
        if seg == "*" && i == p.len() - 1 {
            wild += 1;
            params.insert("*".into(), a.get(i..).map(|r| r.join("/")).unwrap_or_default());
            return Some((params, (stat, usize::MAX - wild)));
        }
        let v = a.get(i)?;
        if seg == "*" {
            wild += 1;
        } else if let Some(name) = param_name(seg) {
            params.insert(name, pct_decode(v));
        } else if seg.eq_ignore_ascii_case(v) {
            stat += 1;
        } else {
            return None;
        }
    }
    (p.len() == a.len()).then_some((params, (stat, usize::MAX - wild)))
}

fn param_name(seg: &str) -> Option<String> {
    if let Some(n) = seg.strip_prefix(':') {
        return Some(n.to_string());
    }
    let s = seg.strip_prefix("{{").and_then(|x| x.strip_suffix("}}")).or_else(|| seg.strip_prefix('{').and_then(|x| x.strip_suffix('}')))?;
    Some(s.trim().to_string())
}

fn pct_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = |c: u8| (c as char).to_digit(16);
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push((h * 16 + l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(if b[i] == b'+' { b' ' } else { b[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn parse_query(q: &str) -> Vec<(String, String)> {
    q.split('&')
        .filter(|x| !x.is_empty())
        .map(|kv| {
            let (k, v) = kv.split_once('=').unwrap_or((kv, ""));
            (pct_decode(k), pct_decode(v))
        })
        .collect()
}

fn header_of<'a>(ctx: &'a Ctx, name: &str) -> Option<&'a str> {
    ctx.headers.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
}

fn json_at<'a>(v: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let mut cur = v;
    for part in path.trim_start_matches("$.").split('.').filter(|x| !x.is_empty()) {
        let (name, rest) = part.split_once('[').map(|(n, r)| (n, Some(r))).unwrap_or((part, None));
        if !name.is_empty() {
            cur = cur.get(name)?;
        }
        if let Some(rest) = rest {
            for idx in rest.split('[') {
                let i: usize = idx.trim_end_matches(']').parse().ok()?;
                cur = cur.get(i)?;
            }
        }
    }
    Some(cur)
}

fn val_str(v: &serde_json::Value) -> String {
    match v {
        serde_json::Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn cond_ok(c: &Cond, ctx: &Ctx) -> bool {
    let got: Option<String> = match c.src.as_str() {
        "query" => ctx.query.iter().find(|(k, _)| k == &c.key).map(|(_, v)| v.clone()),
        "header" => header_of(ctx, &c.key).map(str::to_string),
        "body" => {
            if c.key.trim().is_empty() {
                return c.value.is_empty() || ctx.body.contains(&c.value);
            }
            ctx.json.as_ref().and_then(|j| json_at(j, &c.key)).map(val_str)
        }
        _ => None,
    };
    match got {
        None => false,
        Some(v) => c.value.is_empty() || v == c.value,
    }
}

fn uuid_v4() -> String {
    let mut b = [0u8; 16];
    let _ = getrandom::getrandom(&mut b);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

fn rand_int(max: u32) -> u32 {
    let mut b = [0u8; 4];
    let _ = getrandom::getrandom(&mut b);
    u32::from_le_bytes(b) % (max + 1)
}

/// Điền `{{…}}`; biểu thức không biết giữ nguyên chữ.
fn render(s: &str, ctx: &Ctx) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find("{{") {
        out.push_str(&rest[..i]);
        let after = &rest[i + 2..];
        let Some(j) = after.find("}}") else {
            out.push_str(&rest[i..]);
            return out;
        };
        let expr = after[..j].trim();
        match eval(expr, ctx) {
            Some(v) => out.push_str(&v),
            None => out.push_str(&rest[i..i + 2 + j + 2]),
        }
        rest = &after[j + 2..];
    }
    out.push_str(rest);
    out
}

fn eval(expr: &str, ctx: &Ctx) -> Option<String> {
    match expr {
        "$guid" | "$randomUUID" => return Some(uuid_v4()),
        "$timestamp" => return Some((now_ms() / 1000).to_string()),
        "$isoTimestamp" => return Some(chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)),
        "$randomInt" => return Some(rand_int(1000).to_string()),
        "method" => return Some(ctx.method.to_string()),
        "path" => return Some(ctx.path.to_string()),
        "body" => return Some(ctx.body.to_string()),
        _ => {}
    }
    let (head, key) = expr.split_once('.')?;
    match head {
        "params" | "param" => ctx.params.get(key).cloned(),
        "query" => ctx.query.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone()),
        "header" | "headers" => header_of(ctx, key).map(str::to_string),
        "body" => ctx.json.as_ref().and_then(|j| json_at(j, key)).map(val_str),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ex(name: &str, status: u16, body: &str, conds: Vec<Cond>) -> Example {
        Example { name: name.into(), status, headers: vec![], body: body.into(), delay_ms: 0, conds }
    }
    fn cfg() -> Cfg {
        Cfg {
            cors: false,
            routes: vec![
                Route { name: "one".into(), method: "GET".into(), path: "/users/:id".into(), examples: vec![
                    ex("missing", 404, "{\"error\":\"nope\"}", vec![Cond { src: "query".into(), key: "missing".into(), value: "".into() }]),
                    ex("ok", 200, "{\"id\":\"{{params.id}}\",\"q\":\"{{query.x}}\",\"ua\":\"{{header.user-agent}}\",\"keep\":\"{{nope}}\"}", vec![]),
                ] },
                Route { name: "me".into(), method: "GET".into(), path: "/users/me".into(), examples: vec![ex("me", 200, "me", vec![])] },
                Route { name: "create".into(), method: "POST".into(), path: "/users".into(), examples: vec![
                    ex("admin", 201, "{\"name\":\"{{body.name}}\",\"first\":{{body.tags[0]}}}", vec![Cond { src: "body".into(), key: "role".into(), value: "admin".into() }]),
                ] },
                Route { name: "files".into(), method: "GET".into(), path: "/files/*".into(), examples: vec![ex("f", 200, "{{params.*}}", vec![])] },
                Route { name: "empty".into(), method: "GET".into(), path: "/empty".into(), examples: vec![] },
            ],
        }
    }
    fn hs() -> Vec<(String, String)> {
        vec![("User-Agent".into(), "t/1".into())]
    }

    #[test]
    fn khop_tham_so_va_dien_gia_tri() {
        let r = respond(&cfg(), "GET", "/users/a%20b/", parse_query("x=1"), &hs(), "");
        assert_eq!(r.0, 200);
        assert_eq!(r.2, "{\"id\":\"a b\",\"q\":\"1\",\"ua\":\"t/1\",\"keep\":\"{{nope}}\"}");
        assert!(r.1.iter().any(|(k, v)| k == "content-type" && v == "application/json"));
    }

    #[test]
    fn duong_dan_tinh_thang_tham_so() {
        assert_eq!(respond(&cfg(), "GET", "/users/me", vec![], &hs(), "").2, "me");
    }

    #[test]
    fn dieu_kien_query_chon_vi_du() {
        assert_eq!(respond(&cfg(), "GET", "/users/1", parse_query("missing"), &hs(), "").0, 404);
    }

    #[test]
    fn dieu_kien_body_va_json_path() {
        let r = respond(&cfg(), "POST", "/users", vec![], &hs(), "{\"name\":\"An\",\"role\":\"admin\",\"tags\":[7]}");
        assert_eq!((r.0, r.2.as_str()), (201, "{\"name\":\"An\",\"first\":7}"));
        assert_eq!(respond(&cfg(), "POST", "/users", vec![], &hs(), "{\"role\":\"user\"}").0, 501);
    }

    #[test]
    fn wildcard_duoi_va_khong_khop() {
        assert_eq!(respond(&cfg(), "GET", "/files/a/b.txt", vec![], &hs(), "").2, "a/b.txt");
        let r = respond(&cfg(), "DELETE", "/users/1", vec![], &hs(), "");
        assert_eq!(r.0, 404);
        assert!(r.2.contains("GET /users/:id"));
        assert_eq!(respond(&cfg(), "GET", "/empty", vec![], &hs(), "").0, 501);
    }

    #[test]
    fn head_dung_route_get_khong_than() {
        let r = respond(&cfg(), "HEAD", "/users/me", vec![], &hs(), "");
        assert_eq!((r.0, r.2.as_str()), (200, ""));
    }

    #[test]
    fn tham_so_kieu_postman_va_ngoac() {
        assert_eq!(match_path("/a/{{id}}/b/{x}", "/a/1/b/2").map(|(p, _)| (p["id"].clone(), p["x"].clone())), Some(("1".into(), "2".into())));
        assert!(uuid_v4().len() == 36);
    }

    #[tokio::test]
    async fn server_that_cors_nhat_ky_cap_nhat_nong() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let mut c = cfg();
        c.cors = true;
        c.routes[1].examples[0].headers = vec![Hdr { name: "X-Id".into(), value: "{{$guid}}".into() }];
        c.routes[1].examples[0].delay_ms = 50;
        let shared = Arc::new(RwLock::new(c));
        let log = Arc::new(Mutex::new(VecDeque::new()));
        let seen = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let seen2 = seen.clone();
        let (stop, stopped) = watch::channel(false);
        tokio::spawn(serve(listener, shared.clone(), log.clone(), stopped, Arc::new(move |_e: &LogEntry| {
            seen2.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        })));
        let base = format!("http://127.0.0.1:{port}");
        let http = reqwest::Client::new();

        // GET thường: thân + header CORS + header động + trễ.
        let t0 = Instant::now();
        let r = http.get(format!("{base}/users/me")).send().await.unwrap();
        assert!(t0.elapsed() >= Duration::from_millis(50));
        assert_eq!(r.headers()["access-control-allow-origin"], "*");
        assert_eq!(r.headers()["x-id"].len(), 36);
        assert_eq!(r.text().await.unwrap(), "me");

        // POST có thân JSON → điều kiện body + điền giá trị.
        let r = http.post(format!("{base}/users")).body("{\"name\":\"An\",\"role\":\"admin\",\"tags\":[3]}").send().await.unwrap();
        assert_eq!(r.status(), 201);
        assert_eq!(r.text().await.unwrap(), "{\"name\":\"An\",\"first\":3}");

        // Preflight trình duyệt.
        let r = http.request(reqwest::Method::OPTIONS, format!("{base}/users"))
            .header("Origin", "http://localhost:5173").header("Access-Control-Request-Method", "POST").send().await.unwrap();
        assert_eq!(r.status(), 204);
        assert_eq!(r.headers()["access-control-allow-methods"], "*");

        // Cập nhật nóng: đổi route, không khởi động lại.
        shared.write().unwrap().routes[1].examples[0].body = "me2".into();
        assert_eq!(http.get(format!("{base}/users/me")).send().await.unwrap().text().await.unwrap(), "me2");

        // Nhật ký: đủ 4 dòng, ghi route + ví dụ + thân request.
        {
            let l = log.lock().unwrap();
            assert_eq!(l.len(), 4);
            assert_eq!(l[1].route.as_deref(), Some("create"));
            assert_eq!(l[1].example.as_deref(), Some("admin"));
            assert!(l[1].req_body.contains("\"role\":\"admin\""));
            assert_eq!(l[2].status, 204);
        }
        assert_eq!(seen.load(std::sync::atomic::Ordering::SeqCst), 4);

        // Dừng: cổng không còn nhận kết nối.
        stop.send(true).unwrap();
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(reqwest::Client::new().get(format!("{base}/users/me")).timeout(Duration::from_secs(2)).send().await.is_err());
    }
}
