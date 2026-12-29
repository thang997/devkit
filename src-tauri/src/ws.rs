//! WebSocket client cho app HTTP (request kiểu `ws`): kết nối, gửi tin, nhận tin qua event `ws-event`.
//!
//! Mỗi kết nối một id do UI sinh; gắn với cửa sổ đã mở (`owners`, đóng cửa sổ → đóng kết nối).
//! TLS dùng rustls (cùng nhà cung cấp `ring` với reqwest); `insecure` = bỏ kiểm chứng chỉ (wss self-signed).

use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::{HeaderName, HeaderValue};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::Connector;

#[derive(Deserialize)]
pub struct WsHeader {
    name: String,
    value: String,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct WsEvent {
    id: String,
    /// open | in | out | close | error
    kind: &'static str,
    text: String,
    /// Tin nhị phân: `text` là base64.
    binary: bool,
    bytes: usize,
    /// ms từ epoch.
    ts: u64,
}

enum Cmd {
    Send(Message),
    Close,
}

fn conns() -> &'static Mutex<HashMap<String, mpsc::UnboundedSender<Cmd>>> {
    static M: OnceLock<Mutex<HashMap<String, mpsc::UnboundedSender<Cmd>>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn emit(app: &AppHandle, id: &str, kind: &'static str, text: String, binary: bool, bytes: usize) {
    let _ = app.emit("ws-event", WsEvent { id: id.to_string(), kind, text, binary, bytes, ts: now_ms() });
}

/// Bỏ kiểm chứng chỉ (chỉ khi người dùng bật "Bỏ qua kiểm tra TLS").
#[derive(Debug)]
struct NoVerify(Arc<rustls::crypto::CryptoProvider>);

impl rustls::client::danger::ServerCertVerifier for NoVerify {
    fn verify_server_cert(
        &self,
        _: &rustls::pki_types::CertificateDer<'_>,
        _: &[rustls::pki_types::CertificateDer<'_>],
        _: &rustls::pki_types::ServerName<'_>,
        _: &[u8],
        _: rustls::pki_types::UnixTime,
    ) -> Result<rustls::client::danger::ServerCertVerified, rustls::Error> {
        Ok(rustls::client::danger::ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &rustls::pki_types::CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &rustls::pki_types::CertificateDer<'_>,
        d: &rustls::DigitallySignedStruct,
    ) -> Result<rustls::client::danger::HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(m, c, d, &self.0.signature_verification_algorithms)
    }
    fn supported_verify_schemes(&self) -> Vec<rustls::SignatureScheme> {
        self.0.signature_verification_algorithms.supported_schemes()
    }
}

fn connector(insecure: bool) -> Connector {
    Connector::Rustls(tls_config(insecure))
}

/// Cấu hình rustls dùng chung (WebSocket, NATS, Kafka): gốc tin cậy webpki, hoặc bỏ kiểm chứng chỉ khi `insecure`.
pub fn tls_config(insecure: bool) -> Arc<rustls::ClientConfig> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let builder = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_safe_default_protocol_versions()
        .expect("rustls protocol versions");
    let cfg = if insecure {
        builder.dangerous().with_custom_certificate_verifier(Arc::new(NoVerify(provider))).with_no_client_auth()
    } else {
        let roots = rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
        builder.with_root_certificates(roots).with_no_client_auth()
    };
    Arc::new(cfg)
}

/// Mở kết nối; trả về khi bắt tay xong (lỗi → Err). Tin nhận về đi qua event `ws-event`.
#[tauri::command]
pub async fn ws_connect(
    app: AppHandle,
    window: tauri::Window,
    id: String,
    url: String,
    headers: Vec<WsHeader>,
    insecure: bool,
    timeout_secs: Option<u64>,
) -> Result<(), String> {
    ws_close(id.clone());
    let mut req = url.as_str().into_client_request().map_err(|e| e.to_string())?;
    for h in headers {
        if h.name.trim().is_empty() {
            continue;
        }
        let name = HeaderName::from_bytes(h.name.trim().as_bytes()).map_err(|e| format!("{}: {e}", h.name))?;
        let value = HeaderValue::from_str(&h.value).map_err(|e| format!("{}: {e}", h.name))?;
        req.headers_mut().insert(name, value);
    }
    let secs = timeout_secs.unwrap_or(15).clamp(1, 300);
    let fut = tokio_tungstenite::connect_async_tls_with_config(req, None, false, Some(connector(insecure)));
    let (stream, resp) = tokio::time::timeout(std::time::Duration::from_secs(secs), fut)
        .await
        .map_err(|_| format!("__TIMEOUT__:{secs}"))?
        .map_err(|e| e.to_string())?;

    let (tx, mut rx) = mpsc::unbounded_channel::<Cmd>();
    conns().lock().unwrap().insert(id.clone(), tx);
    crate::owners::track(&app, window.label(), crate::owners::Kind::Ws, &id);
    let proto = resp
        .headers()
        .get("sec-websocket-protocol")
        .and_then(|v| v.to_str().ok())
        .map(|p| format!(" · {p}"))
        .unwrap_or_default();
    emit(&app, &id, "open", format!("{}{proto}", resp.status()), false, 0);

    let (mut sink, mut read) = stream.split();
    tauri::async_runtime::spawn(async move {
        let reason: String = loop {
            tokio::select! {
                cmd = rx.recv() => match cmd {
                    Some(Cmd::Send(m)) => {
                        let (text, binary, bytes) = describe(&m);
                        if let Err(e) = sink.send(m).await {
                            break e.to_string();
                        }
                        emit(&app, &id, "out", text, binary, bytes);
                    }
                    Some(Cmd::Close) | None => {
                        let _ = sink.send(Message::Close(Some(CloseFrame { code: CloseCode::Normal, reason: "".into() }))).await;
                        break String::new();
                    }
                },
                msg = read.next() => match msg {
                    Some(Ok(Message::Close(f))) => {
                        break f.map(|f| format!("{} {}", u16::from(f.code), f.reason)).unwrap_or_default();
                    }
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) | Some(Ok(Message::Frame(_))) => {}
                    Some(Ok(m)) => {
                        let (text, binary, bytes) = describe(&m);
                        emit(&app, &id, "in", text, binary, bytes);
                    }
                    Some(Err(e)) => {
                        emit(&app, &id, "error", e.to_string(), false, 0);
                        break String::new();
                    }
                    None => break String::new(),
                },
            }
        };
        conns().lock().unwrap().remove(&id);
        emit(&app, &id, "close", reason.trim().to_string(), false, 0);
    });
    Ok(())
}

fn describe(m: &Message) -> (String, bool, usize) {
    use base64::Engine;
    match m {
        Message::Text(t) => (t.to_string(), false, t.len()),
        Message::Binary(b) => (base64::engine::general_purpose::STANDARD.encode(b), true, b.len()),
        _ => (String::new(), false, 0),
    }
}

/// Gửi tin văn bản (hoặc nhị phân khi `binary` = true, `text` là base64).
#[tauri::command]
pub fn ws_send(id: String, text: String, binary: Option<bool>) -> Result<(), String> {
    let m = if binary.unwrap_or(false) {
        use base64::Engine;
        let b = base64::engine::general_purpose::STANDARD.decode(text.trim()).map_err(|e| format!("base64: {e}"))?;
        Message::Binary(b.into())
    } else {
        Message::Text(text.into())
    };
    let g = conns().lock().unwrap();
    let tx = g.get(&id).ok_or_else(|| "__NOT_CONNECTED__".to_string())?;
    tx.send(Cmd::Send(m)).map_err(|_| "__NOT_CONNECTED__".to_string())
}

/// Đóng kết nối (không có thì thôi).
#[tauri::command]
pub fn ws_close(id: String) {
    if let Some(tx) = conns().lock().unwrap().remove(&id) {
        let _ = tx.send(Cmd::Close);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dung_connector() {
        // Không panic khi dựng cấu hình TLS (cả hai chế độ).
        let _ = connector(false);
        let _ = connector(true);
    }

    /// Chạy tay (cần mạng): `cargo test ws::tests::echo_that -- --ignored`
    #[tokio::test]
    #[ignore]
    async fn echo_that() {
        let req = "wss://echo.websocket.org".into_client_request().unwrap();
        let (mut s, resp) = tokio_tungstenite::connect_async_tls_with_config(req, None, false, Some(connector(false))).await.unwrap();
        assert_eq!(resp.status().as_u16(), 101);
        s.send(Message::Text("xin chao".into())).await.unwrap();
        let mut got = Vec::new();
        for _ in 0..3 {
            if let Some(Ok(Message::Text(t))) = s.next().await {
                got.push(t.to_string());
                if t.as_str() == "xin chao" {
                    break;
                }
            }
        }
        assert!(got.iter().any(|t| t == "xin chao"), "{got:?}");
    }
}
