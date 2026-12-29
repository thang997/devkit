//! Hàng đợi tin nhắn cho app HTTP (request kiểu `amqp` / `nats` / `kafka`): gửi một tin và nghe tin (event `mq-event`).
//!
//! - RabbitMQ (AMQP 0.9.1) — crate `amqprs`: gửi vào exchange + routing key; nghe bằng hàng đợi tạm (exclusive, server tự đặt
//!   tên) gắn vào exchange theo routing key → KHÔNG lấy mất tin của consumer thật; hoặc đọc thẳng một hàng đợi có sẵn (có lấy tin).
//! - NATS — crate `async-nats`: publish / request-reply; nghe subject (có wildcard `*` `>`).
//! - Kafka — crate `rskafka` (Rust thuần, không librdkafka): gửi vào topic (partition chọn hoặc băm theo key); nghe từ cuối
//!   (chỉ tin mới) / đầu / N tin gần nhất của mỗi partition, không dùng consumer group (không ghi offset của ai).
//! Mỗi lượt nghe một id do UI sinh, gắn với cửa sổ (`owners`, đóng cửa sổ → dừng).

use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::watch;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MqArgs {
    /// amqp | nats | kafka
    kind: String,
    /// amqp(s)://user:pass@host:5672/vhost · nats://[user:pass@]host:4222 (tls:// = TLS) · kafka: host:9092[,host2:9092]
    url: String,
    /// AMQP: exchange · NATS: subject · Kafka: topic.
    #[serde(default)]
    target: String,
    /// AMQP: routing key (gửi) / binding key (nghe) · Kafka: key của tin.
    #[serde(default)]
    key: String,
    #[serde(default)]
    payload: String,
    /// `payload` là base64 (tin nhị phân).
    #[serde(default)]
    binary: bool,
    #[serde(default)]
    headers: Vec<(String, String)>,
    #[serde(default)]
    content_type: String,
    /// NATS: gửi dạng request và chờ trả lời.
    #[serde(default)]
    request: bool,
    /// AMQP nghe: "exchange" (hàng đợi tạm, mặc định) | "queue" (đọc thẳng hàng đợi `target`, CÓ lấy tin).
    #[serde(default)]
    mode: String,
    /// Kafka: partition (None = băm theo key, không key → 0); nghe: None = mọi partition.
    #[serde(default)]
    partition: Option<i32>,
    /// Kafka nghe: "latest" (chỉ tin mới) | "earliest" | "last" (N tin gần nhất mỗi partition, N = `last_n`).
    #[serde(default)]
    from: String,
    #[serde(default)]
    last_n: Option<i64>,
    /// Kafka TLS (SSL) + SASL.
    #[serde(default)]
    tls: bool,
    #[serde(default)]
    insecure: bool,
    #[serde(default)]
    sasl: String,
    #[serde(default)]
    username: String,
    #[serde(default)]
    password: String,
    #[serde(default)]
    timeout_secs: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PubResult {
    ms: u64,
    /// Mô tả ngắn (offset/partition Kafka, "routed"…).
    info: String,
    /// NATS request: tin trả lời.
    reply: Option<MqMsg>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MqMsg {
    /// Subject / routing key / topic.
    source: String,
    key: Option<String>,
    text: String,
    /// `text` là base64.
    binary: bool,
    bytes: usize,
    headers: Vec<(String, String)>,
    partition: Option<i32>,
    offset: Option<i64>,
    /// ms epoch (Kafka: timestamp của tin; còn lại: lúc nhận).
    ts: u64,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct MqEvent {
    id: String,
    /// open | msg | error | close
    kind: &'static str,
    text: String,
    msg: Option<MqMsg>,
    ts: u64,
}

fn subs() -> &'static Mutex<HashMap<String, watch::Sender<bool>>> {
    static M: OnceLock<Mutex<HashMap<String, watch::Sender<bool>>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn emit(app: &AppHandle, id: &str, kind: &'static str, text: String, msg: Option<MqMsg>) {
    let _ = app.emit("mq-event", MqEvent { id: id.to_string(), kind, text, msg, ts: now_ms() });
}

/// Thân tin: chữ UTF-8 giữ nguyên, nhị phân → base64.
fn body_of(b: &[u8]) -> (String, bool) {
    match std::str::from_utf8(b) {
        Ok(s) => (s.to_string(), false),
        Err(_) => (base64::engine::general_purpose::STANDARD.encode(b), true),
    }
}

fn payload_bytes(a: &MqArgs) -> Result<Vec<u8>, String> {
    if a.binary {
        base64::engine::general_purpose::STANDARD.decode(a.payload.trim()).map_err(|e| format!("base64: {e}"))
    } else {
        Ok(a.payload.clone().into_bytes())
    }
}

fn secs(a: &MqArgs) -> u64 {
    a.timeout_secs.unwrap_or(15).clamp(1, 300)
}

async fn with_timeout<T>(s: u64, f: impl std::future::Future<Output = Result<T, String>>) -> Result<T, String> {
    tokio::time::timeout(Duration::from_secs(s), f).await.map_err(|_| format!("__TIMEOUT__:{s}"))?
}

/* ── RabbitMQ ── */

mod amqp {
    use super::*;
    use amqprs::channel::{BasicConsumeArguments, BasicPublishArguments, Channel, QueueBindArguments, QueueDeclareArguments};
    use amqprs::connection::{Connection, OpenConnectionArguments};
    use amqprs::{BasicProperties, FieldTable, FieldValue};

    pub async fn open(url: &str) -> Result<(Connection, Channel), String> {
        let args = OpenConnectionArguments::try_from(url.trim()).map_err(|e| e.to_string())?;
        let conn = Connection::open(&args).await.map_err(|e| e.to_string())?;
        let ch = conn.open_channel(None).await.map_err(|e| e.to_string())?;
        Ok((conn, ch))
    }

    pub async fn publish(a: &MqArgs) -> Result<String, String> {
        let (conn, ch) = open(&a.url).await?;
        let mut props = BasicProperties::default();
        if !a.content_type.trim().is_empty() {
            props.with_content_type(a.content_type.trim());
        }
        if !a.headers.is_empty() {
            let mut t = FieldTable::new();
            for (k, v) in &a.headers {
                if k.trim().is_empty() {
                    continue;
                }
                let name = k.trim().try_into().map_err(|_| format!("header: {k}"))?;
                let val = v.clone().try_into().map_err(|_| format!("header: {k}"))?;
                t.insert(name, FieldValue::S(val));
            }
            props.with_headers(t);
        }
        let res = ch.basic_publish(props.finish(), payload_bytes(a)?, BasicPublishArguments::new(&a.target, &a.key)).await;
        let _ = ch.close().await;
        let _ = conn.close().await;
        res.map_err(|e| e.to_string())?;
        Ok(if a.target.is_empty() { format!("→ queue \"{}\"", a.key) } else { format!("→ {} / {}", a.target, a.key) })
    }

    fn headers_of(p: &BasicProperties) -> Vec<(String, String)> {
        let mut out: Vec<(String, String)> = p
            .headers()
            .map(|h| h.as_ref().iter().map(|(k, v)| (k.to_string(), match v { FieldValue::S(s) => s.to_string(), o => o.to_string() })).collect())
            .unwrap_or_default();
        if let Some(ct) = p.content_type() {
            out.insert(0, ("content-type".into(), ct.clone()));
        }
        out
    }

    pub async fn subscribe(app: AppHandle, id: String, a: MqArgs, mut stop: watch::Receiver<bool>) -> Result<(), String> {
        let (conn, ch) = with_timeout(secs(&a), open(&a.url)).await?;
        let queue = if a.mode == "queue" {
            a.target.clone()
        } else {
            let (q, _, _) = ch
                .queue_declare(QueueDeclareArguments::exclusive_server_named().auto_delete(true).finish())
                .await
                .map_err(|e| e.to_string())?
                .ok_or("queue_declare: no reply")?;
            let key = if a.key.is_empty() { "#" } else { a.key.as_str() };
            ch.queue_bind(QueueBindArguments::new(&q, &a.target, key)).await.map_err(|e| e.to_string())?;
            q
        };
        let (_tag, mut rx) = ch
            .basic_consume_rx(BasicConsumeArguments::new(&queue, "").auto_ack(true).exclusive(a.mode != "queue").finish())
            .await
            .map_err(|e| e.to_string())?;
        emit(&app, &id, "open", if a.mode == "queue" { format!("queue {queue}") } else { format!("{} ← {} ({queue})", a.target, if a.key.is_empty() { "#" } else { &a.key }) }, None);
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                m = rx.recv() => {
                    let Some(m) = m else { emit(&app, &id, "close", "channel closed".into(), None); break; };
                    let content = m.content.unwrap_or_default();
                    let (text, binary) = body_of(&content);
                    let source = m.deliver.as_ref().map(|d| if d.exchange().is_empty() { d.routing_key().clone() } else { format!("{} / {}", d.exchange(), d.routing_key()) }).unwrap_or_default();
                    let headers = m.basic_properties.as_ref().map(headers_of).unwrap_or_default();
                    emit(&app, &id, "msg", String::new(), Some(MqMsg { source, key: None, text, binary, bytes: content.len(), headers, partition: None, offset: None, ts: now_ms() }));
                }
            }
        }
        let _ = ch.close().await;
        let _ = conn.close().await;
        Ok(())
    }
}

/* ── NATS ── */

mod nats {
    use super::*;
    use async_nats::{ConnectOptions, HeaderMap};

    pub async fn connect(a: &MqArgs) -> Result<async_nats::Client, String> {
        let mut url = a.url.trim().to_string();
        let mut opts = ConnectOptions::new().connection_timeout(Duration::from_secs(secs(a))).request_timeout(Some(Duration::from_secs(secs(a))));
        if url.starts_with("tls://") || a.tls {
            opts = opts.require_tls(true).tls_client_config((*crate::ws::tls_config(a.insecure)).clone());
            if let Some(rest) = url.strip_prefix("tls://") {
                url = format!("nats://{rest}");
            }
        }
        if !a.username.is_empty() {
            opts = opts.user_and_password(a.username.clone(), a.password.clone());
        } else if !a.password.is_empty() {
            opts = opts.token(a.password.clone());
        }
        opts.connect(url).await.map_err(|e| e.to_string())
    }

    fn header_map(h: &[(String, String)], ct: &str) -> Option<HeaderMap> {
        let mut m = HeaderMap::new();
        for (k, v) in h {
            if !k.trim().is_empty() {
                m.insert(k.trim(), v.as_str());
            }
        }
        if !ct.trim().is_empty() {
            m.insert("Content-Type", ct.trim());
        }
        (!h.is_empty() || !ct.trim().is_empty()).then_some(m)
    }

    pub fn msg_of(m: &async_nats::Message) -> MqMsg {
        let (text, binary) = body_of(&m.payload);
        let headers = m
            .headers
            .as_ref()
            .map(|h| h.iter().flat_map(|(k, vs)| vs.iter().map(move |v| (k.to_string(), v.to_string()))).collect())
            .unwrap_or_default();
        MqMsg { source: m.subject.to_string(), key: m.reply.as_ref().map(|r| r.to_string()), text, binary, bytes: m.payload.len(), headers, partition: None, offset: None, ts: now_ms() }
    }

    pub async fn publish(a: &MqArgs) -> Result<(String, Option<MqMsg>), String> {
        let c = connect(a).await?;
        let body = payload_bytes(a)?;
        let hm = header_map(&a.headers, &a.content_type);
        if a.request {
            let r = match hm {
                Some(h) => c.request_with_headers(a.target.clone(), h, body.into()).await,
                None => c.request(a.target.clone(), body.into()).await,
            }
            .map_err(|e| e.to_string())?;
            return Ok((format!("reply ← {}", r.subject), Some(msg_of(&r))));
        }
        match hm {
            Some(h) => c.publish_with_headers(a.target.clone(), h, body.into()).await,
            None => c.publish(a.target.clone(), body.into()).await,
        }
        .map_err(|e| e.to_string())?;
        c.flush().await.map_err(|e| e.to_string())?;
        Ok((format!("→ {}", a.target), None))
    }

    pub async fn subscribe(app: AppHandle, id: String, a: MqArgs, mut stop: watch::Receiver<bool>) -> Result<(), String> {
        let c = with_timeout(secs(&a), connect(&a)).await?;
        let mut sub = c.subscribe(a.target.clone()).await.map_err(|e| e.to_string())?;
        emit(&app, &id, "open", a.target.clone(), None);
        loop {
            tokio::select! {
                _ = stop.changed() => break,
                m = sub.next() => {
                    let Some(m) = m else { emit(&app, &id, "close", "subscription closed".into(), None); break; };
                    emit(&app, &id, "msg", String::new(), Some(msg_of(&m)));
                }
            }
        }
        let _ = sub.unsubscribe().await;
        Ok(())
    }
}

/* ── Kafka ── */

mod kafka {
    use super::*;
    use rskafka::client::partition::{Compression, OffsetAt, UnknownTopicHandling};
    use rskafka::client::{Client, ClientBuilder, Credentials, SaslConfig};
    use rskafka::record::Record;

    pub async fn client(a: &MqArgs) -> Result<Client, String> {
        let brokers: Vec<String> = a
            .url
            .split(',')
            .map(|s| s.trim().trim_start_matches("kafka://").trim_start_matches("PLAINTEXT://").trim_start_matches("SSL://").to_string())
            .filter(|s| !s.is_empty())
            .collect();
        if brokers.is_empty() {
            return Err("bootstrap servers?".into());
        }
        let mut b = ClientBuilder::new(brokers).client_id("devkit");
        if a.tls {
            b = b.tls_config(crate::ws::tls_config(a.insecure));
        }
        if !a.username.is_empty() {
            let cred = Credentials::new(a.username.clone(), a.password.clone());
            b = b.sasl_config(match a.sasl.to_ascii_uppercase().as_str() {
                "SCRAM-SHA-256" => SaslConfig::ScramSha256(cred),
                "SCRAM-SHA-512" => SaslConfig::ScramSha512(cred),
                _ => SaslConfig::Plain(cred),
            });
        }
        b.build().await.map_err(|e| e.to_string())
    }

    pub async fn partitions(c: &Client, topic: &str) -> Result<Vec<i32>, String> {
        let t = c.list_topics().await.map_err(|e| e.to_string())?;
        t.into_iter().find(|x| x.name == topic).map(|x| x.partitions.into_iter().collect()).ok_or_else(|| format!("topic \"{topic}\" not found"))
    }

    /// Partition cho tin: chọn sẵn › băm key (FNV-1a — không trùng thuật toán murmur2 của client Java, chỉ để rải đều) › 0.
    fn pick_partition(parts: &[i32], key: &str, chosen: Option<i32>) -> i32 {
        if let Some(p) = chosen {
            return p;
        }
        if key.is_empty() || parts.is_empty() {
            return parts.first().copied().unwrap_or(0);
        }
        let mut h: u32 = 0x811c9dc5;
        for b in key.bytes() {
            h ^= b as u32;
            h = h.wrapping_mul(0x01000193);
        }
        parts[(h as usize) % parts.len()]
    }

    pub async fn publish(a: &MqArgs) -> Result<String, String> {
        let c = client(a).await?;
        let parts = partitions(&c, &a.target).await?;
        let p = pick_partition(&parts, &a.key, a.partition);
        let pc = c.partition_client(a.target.clone(), p, UnknownTopicHandling::Error).await.map_err(|e| e.to_string())?;
        let mut headers = BTreeMap::new();
        for (k, v) in &a.headers {
            if !k.trim().is_empty() {
                headers.insert(k.trim().to_string(), v.clone().into_bytes());
            }
        }
        if !a.content_type.trim().is_empty() {
            headers.insert("content-type".into(), a.content_type.trim().as_bytes().to_vec());
        }
        let rec = Record {
            key: (!a.key.is_empty()).then(|| a.key.clone().into_bytes()),
            value: Some(payload_bytes(a)?),
            headers,
            timestamp: rskafka::chrono::Utc::now(),
        };
        let offs = pc.produce(vec![rec], Compression::NoCompression).await.map_err(|e| e.to_string())?;
        Ok(format!("→ {} · partition {p} · offset {}", a.target, offs.first().copied().unwrap_or(-1)))
    }

    pub async fn topics(a: &MqArgs) -> Result<Vec<(String, usize)>, String> {
        let c = client(a).await?;
        let mut t: Vec<(String, usize)> = c.list_topics().await.map_err(|e| e.to_string())?.into_iter().map(|x| (x.name, x.partitions.len())).collect();
        t.sort();
        Ok(t)
    }

    pub async fn subscribe(app: AppHandle, id: String, a: MqArgs, mut stop: watch::Receiver<bool>) -> Result<(), String> {
        let c = with_timeout(secs(&a), client(&a)).await?;
        let all = partitions(&c, &a.target).await?;
        let parts: Vec<i32> = match a.partition { Some(p) => vec![p], None => all };
        let mut cursors = Vec::new();
        for p in &parts {
            let pc = c.partition_client(a.target.clone(), *p, UnknownTopicHandling::Error).await.map_err(|e| e.to_string())?;
            let latest = pc.get_offset(OffsetAt::Latest).await.map_err(|e| e.to_string())?;
            let start = match a.from.as_str() {
                "earliest" => pc.get_offset(OffsetAt::Earliest).await.map_err(|e| e.to_string())?,
                "last" => {
                    let earliest = pc.get_offset(OffsetAt::Earliest).await.map_err(|e| e.to_string())?;
                    (latest - a.last_n.unwrap_or(20).max(1)).max(earliest)
                }
                _ => latest,
            };
            cursors.push((*p, pc, start));
        }
        emit(&app, &id, "open", format!("{} · partitions {:?}", a.target, parts), None);
        let mut idle = 0u32;
        loop {
            if *stop.borrow() {
                break;
            }
            let mut got = 0usize;
            for (p, pc, off) in cursors.iter_mut() {
                let wait = if cursors_len_hint(parts.len()) { 100 } else { 500 };
                let res = tokio::select! {
                    _ = stop.changed() => return Ok(()),
                    r = pc.fetch_records(*off, 1..4_000_000, wait) => r,
                };
                match res {
                    Ok((recs, _hw)) => {
                        for r in recs {
                            *off = r.offset + 1;
                            got += 1;
                            let v = r.record.value.unwrap_or_default();
                            let (text, binary) = body_of(&v);
                            let headers = r.record.headers.iter().map(|(k, v)| (k.clone(), String::from_utf8_lossy(v).into_owned())).collect();
                            let key = r.record.key.as_ref().map(|k| String::from_utf8_lossy(k).into_owned());
                            emit(&app, &id, "msg", String::new(), Some(MqMsg {
                                source: a.target.clone(), key, text, binary, bytes: v.len(), headers, partition: Some(*p), offset: Some(r.offset),
                                ts: r.record.timestamp.timestamp_millis().max(0) as u64,
                            }));
                        }
                    }
                    Err(e) => {
                        emit(&app, &id, "error", e.to_string(), None);
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                }
            }
            idle = if got == 0 { idle.saturating_add(1) } else { 0 };
            if got == 0 && idle > 3 {
                tokio::select! { _ = stop.changed() => break, _ = tokio::time::sleep(Duration::from_millis(300)) => {} }
            }
        }
        Ok(())
    }

    /// Nhiều partition → chờ ngắn mỗi partition để vòng quét không chậm.
    fn cursors_len_hint(n: usize) -> bool {
        n > 2
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        #[test]
        fn chon_partition() {
            assert_eq!(pick_partition(&[0, 1, 2], "", None), 0);
            assert_eq!(pick_partition(&[0, 1, 2], "k", Some(2)), 2);
            let a = pick_partition(&[0, 1, 2], "user-1", None);
            assert_eq!(a, pick_partition(&[0, 1, 2], "user-1", None));
            assert!([0, 1, 2].contains(&a));
        }
    }
}

/* ── Lệnh ── */

/// Gửi một tin (mỗi lần một kết nối mới — đơn giản, không giữ kết nối ngầm).
#[tauri::command]
pub async fn mq_publish(args: MqArgs) -> Result<PubResult, String> {
    let t0 = Instant::now();
    let s = secs(&args);
    let (info, reply) = match args.kind.as_str() {
        "amqp" => (with_timeout(s, amqp::publish(&args)).await?, None),
        "nats" => with_timeout(s, nats::publish(&args)).await?,
        "kafka" => (with_timeout(s, kafka::publish(&args)).await?, None),
        k => return Err(format!("unknown kind {k}")),
    };
    Ok(PubResult { ms: t0.elapsed().as_millis() as u64, info, reply })
}

/// Kafka: danh sách topic + số partition.
#[tauri::command]
pub async fn mq_topics(args: MqArgs) -> Result<Vec<(String, usize)>, String> {
    if args.kind != "kafka" {
        return Err("topics: Kafka only".into());
    }
    let s = secs(&args);
    with_timeout(s, kafka::topics(&args)).await
}

/// Bắt đầu nghe; trả về ngay, tin về qua event `mq-event` {id, kind: open|msg|error|close}.
#[tauri::command]
pub fn mq_subscribe(app: AppHandle, window: tauri::Window, id: String, args: MqArgs) -> Result<(), String> {
    mq_unsubscribe(id.clone());
    let (tx, rx) = watch::channel(false);
    subs().lock().unwrap().insert(id.clone(), tx);
    crate::owners::track(&app, window.label(), crate::owners::Kind::Mq, &id);
    tauri::async_runtime::spawn(async move {
        let r = match args.kind.as_str() {
            "amqp" => amqp::subscribe(app.clone(), id.clone(), args, rx).await,
            "nats" => nats::subscribe(app.clone(), id.clone(), args, rx).await,
            "kafka" => kafka::subscribe(app.clone(), id.clone(), args, rx).await,
            k => Err(format!("unknown kind {k}")),
        };
        if let Err(e) = r {
            emit(&app, &id, "error", e, None);
        }
        subs().lock().unwrap().remove(&id);
        emit(&app, &id, "close", String::new(), None);
    });
    Ok(())
}

#[tauri::command]
pub fn mq_unsubscribe(id: String) {
    if let Some(tx) = subs().lock().unwrap().remove(&id) {
        let _ = tx.send(true);
    }
}
