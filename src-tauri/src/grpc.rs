//! gRPC cho app HTTP — gọi ĐỘNG (không sinh mã): mô tả dịch vụ lấy từ file `.proto` (biên dịch bằng `protox`, thuần Rust)
//! hoặc từ **server reflection** (grpc.reflection v1, lùi về v1alpha), thân tin là JSON ↔ `prost_reflect::DynamicMessage`.
//! Chuyển tải: `tonic::client::Grpc` trên client hyper HTTP/2 + rustls ring (dùng chung `ws::tls_config` → `insecure` bỏ kiểm
//! chứng chỉ). URL: `https://` / `grpcs://` = TLS · `http://` / `grpc://` / `host:port` = không mã hoá (h2c).
//! Hỗ trợ đủ 4 kiểu: unary, server streaming (tin về phát event `grpc-event` ngay khi tới), client streaming và bidi
//! (thân = mảng JSON, gửi hết rồi đọc trả lời). Lỗi gRPC (status ≠ OK) là KẾT QUẢ bình thường (`CallResult.status`),
//! chỉ lỗi dựng / kết nối mới là Err.

use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use base64::Engine;
use prost::Message;
use prost_reflect::{DescriptorPool, DynamicMessage, Kind as FKind, MessageDescriptor, MethodDescriptor, SerializeOptions};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Emitter};
use tokio::sync::Notify;
use tonic::codec::{Codec, DecodeBuf, Decoder, EncodeBuf, Encoder};
use tonic::codegen::http::uri::PathAndQuery;
use tonic::codegen::http::Uri;
use tonic::metadata::{AsciiMetadataValue, BinaryMetadataValue, MetadataKey, MetadataMap};
use tonic::{Code, Status};

type Svc = hyper_util::client::legacy::Client<hyper_rustls::HttpsConnector<hyper_util::client::legacy::connect::HttpConnector>, tonic::body::Body>;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Target {
    url: String,
    #[serde(default)]
    insecure: bool,
    /// Metadata gửi kèm (cả lúc hỏi reflection). Tên kết thúc `-bin` → giá trị là base64.
    #[serde(default)]
    headers: Vec<(String, String)>,
    /// File .proto (đường dẫn tuyệt đối). Rỗng = dùng server reflection.
    #[serde(default)]
    proto_files: Vec<String>,
    /// Thư mục import thêm (ngoài thư mục chứa từng file).
    #[serde(default)]
    import_paths: Vec<String>,
    #[serde(default)]
    timeout_secs: Option<u64>,
}

/* ── Địa chỉ + chuyển tải ── */

/// (origin cho tonic, có TLS không). `host:port` trơn = h2c.
fn origin_of(url: &str) -> Result<(Uri, bool), String> {
    let u = url.trim().trim_end_matches('/');
    if u.is_empty() {
        return Err("url".into());
    }
    let (tls, rest) = if let Some(r) = u.strip_prefix("https://").or_else(|| u.strip_prefix("grpcs://")) {
        (true, r)
    } else if let Some(r) = u.strip_prefix("http://").or_else(|| u.strip_prefix("grpc://")) {
        (false, r)
    } else {
        (false, u)
    };
    // Bỏ đường dẫn (gRPC luôn gọi /pkg.Service/Method ở gốc).
    let host = rest.split('/').next().unwrap_or(rest);
    let s = format!("{}://{}", if tls { "https" } else { "http" }, host);
    Uri::from_str(&s).map(|o| (o, tls)).map_err(|e| format!("url: {e}"))
}

fn transport(insecure: bool) -> Svc {
    let mut cfg = (*crate::ws::tls_config(insecure)).clone();
    cfg.alpn_protocols.clear(); // hyper-rustls tự đặt "h2" (enable_http2), báo lỗi nếu đã có sẵn
    let https = hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(cfg).https_or_http().enable_http2().build();
    hyper_util::client::legacy::Client::builder(hyper_util::rt::TokioExecutor::new()).http2_only(true).build(https)
}

fn metadata(headers: &[(String, String)]) -> Result<MetadataMap, String> {
    let mut m = MetadataMap::new();
    for (k, v) in headers {
        let k = k.trim().to_ascii_lowercase();
        if k.is_empty() {
            continue;
        }
        if k.ends_with("-bin") {
            let key = MetadataKey::from_bytes(k.as_bytes()).map_err(|_| format!("metadata key \"{k}\""))?;
            let raw = base64::engine::general_purpose::STANDARD.decode(v.trim()).map_err(|e| format!("metadata {k}: base64: {e}"))?;
            m.append_bin(key, BinaryMetadataValue::from_bytes(&raw));
        } else {
            let key = MetadataKey::from_bytes(k.as_bytes()).map_err(|_| format!("metadata key \"{k}\""))?;
            let val = AsciiMetadataValue::try_from(v.as_str()).map_err(|_| format!("metadata {k}: ASCII only (use a -bin key for binary)"))?;
            m.append(key, val);
        }
    }
    Ok(m)
}

fn secs(t: &Target) -> u64 {
    t.timeout_secs.filter(|s| *s > 0).unwrap_or(30).min(3600)
}

/* ── Codec động ── */

#[derive(Clone)]
struct DynCodec(MessageDescriptor);
struct DynEnc;
struct DynDec(MessageDescriptor);

impl Codec for DynCodec {
    type Encode = DynamicMessage;
    type Decode = DynamicMessage;
    type Encoder = DynEnc;
    type Decoder = DynDec;
    fn encoder(&mut self) -> DynEnc {
        DynEnc
    }
    fn decoder(&mut self) -> DynDec {
        DynDec(self.0.clone())
    }
}
impl Encoder for DynEnc {
    type Item = DynamicMessage;
    type Error = Status;
    fn encode(&mut self, item: DynamicMessage, dst: &mut EncodeBuf<'_>) -> Result<(), Status> {
        item.encode(dst).map_err(|e| Status::internal(e.to_string()))
    }
}
impl Decoder for DynDec {
    type Item = DynamicMessage;
    type Error = Status;
    fn decode(&mut self, src: &mut DecodeBuf<'_>) -> Result<Option<DynamicMessage>, Status> {
        DynamicMessage::decode(self.0.clone(), src).map(Some).map_err(|e| Status::internal(e.to_string()))
    }
}

/* ── Mô tả dịch vụ: .proto hoặc reflection ── */

fn pools() -> &'static Mutex<HashMap<String, DescriptorPool>> {
    static M: OnceLock<Mutex<HashMap<String, DescriptorPool>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn pool_key(t: &Target) -> String {
    if t.proto_files.is_empty() {
        format!("refl:{}", t.url.trim())
    } else {
        format!("proto:{}|{}", t.proto_files.join(";"), t.import_paths.join(";"))
    }
}

/// Biên dịch các file .proto (import tìm trong thư mục của từng file + `import_paths` + kiểu chuẩn google/protobuf).
fn compile_protos(files: &[String], imports: &[String]) -> Result<DescriptorPool, String> {
    let mut inc: Vec<std::path::PathBuf> = imports.iter().filter(|s| !s.trim().is_empty()).map(|s| s.into()).collect();
    for f in files {
        if let Some(p) = std::path::Path::new(f).parent() {
            if !inc.iter().any(|x| x == p) {
                inc.push(p.to_path_buf());
            }
        }
    }
    let mut c = protox::Compiler::new(&inc).map_err(|e| e.to_string())?;
    c.include_imports(true);
    for f in files {
        c.open_file(f).map_err(|e| e.to_string())?;
    }
    Ok(c.descriptor_pool())
}

macro_rules! reflect_impl {
    ($name:ident, $pb:path) => {
        /// Hỏi reflection theo từng loạt: mỗi loạt một luồng gửi hết rồi ĐÓNG (có máy chủ — vd grpc-node — chỉ trả lời
        /// khi phía gửi đóng luồng; giữ luồng mở chờ từng câu thì treo tới hết giờ).
        async fn $name(svc: Svc, origin: Uri, md: MetadataMap, s: u64) -> Result<DescriptorPool, Status> {
            use $pb as pb;
            use pb::server_reflection_request::MessageRequest as Rq;
            use pb::server_reflection_response::MessageResponse as Rs;
            let mut client = pb::server_reflection_client::ServerReflectionClient::with_origin(svc, origin);
            let mut ask = async |reqs: Vec<Rq>| -> Result<Vec<Rs>, Status> {
                let n = reqs.len();
                let items: Vec<pb::ServerReflectionRequest> = reqs.into_iter().map(|m| pb::ServerReflectionRequest { host: String::new(), message_request: Some(m) }).collect();
                let mut req = tonic::Request::new(futures_util::stream::iter(items));
                *req.metadata_mut() = md.clone();
                req.set_timeout(Duration::from_secs(s));
                let mut stream = client.server_reflection_info(req).await?.into_inner();
                let mut out = Vec::with_capacity(n);
                while let Some(x) = stream.message().await? {
                    match x.message_response {
                        // Lỗi cho một câu (vd không tìm thấy file) — bỏ qua câu đó, các câu khác vẫn dùng được.
                        Some(Rs::ErrorResponse(_)) if n > 1 => {}
                        Some(Rs::ErrorResponse(e)) => return Err(Status::new(Code::from_i32(e.error_code), e.error_message)),
                        Some(m) => out.push(m),
                        None => {}
                    }
                }
                Ok(out)
            };
            let services: Vec<String> = match ask(vec![Rq::ListServices(String::new())]).await?.into_iter().next() {
                Some(Rs::ListServicesResponse(l)) => l.service.into_iter().map(|s| s.name).filter(|n| !n.starts_with("grpc.reflection.")).collect(),
                // Có máy chủ trả OK mà không gửi gì (cài reflection sai) → báo rõ để người dùng chọn file .proto.
                _ => return Err(Status::unimplemented("__REFLECTION_EMPTY__")),
            };
            let mut files: HashMap<String, prost_types::FileDescriptorProto> = HashMap::new();
            let take = |resps: Vec<Rs>, files: &mut HashMap<String, prost_types::FileDescriptorProto>| -> Result<(), Status> {
                for r in resps {
                    if let Rs::FileDescriptorResponse(fd) = r {
                        for raw in fd.file_descriptor_proto {
                            let f = prost_types::FileDescriptorProto::decode(raw.as_slice()).map_err(|e| Status::internal(e.to_string()))?;
                            files.insert(f.name().to_string(), f);
                        }
                    }
                }
                Ok(())
            };
            if !services.is_empty() {
                let r = ask(services.iter().map(|s| Rq::FileContainingSymbol(s.clone())).collect()).await?;
                take(r, &mut files)?;
            }
            // File phụ thuộc server chưa gửi kèm (trừ kiểu chuẩn google/protobuf — pool gốc đã có) → hỏi theo tên.
            let wkt = DescriptorPool::global();
            let mut asked: HashSet<String> = HashSet::new();
            for _ in 0..8 {
                let missing: Vec<String> = files
                    .values()
                    .flat_map(|f| f.dependency.iter().cloned())
                    .filter(|d| !files.contains_key(d) && wkt.get_file_by_name(d).is_none() && !asked.contains(d))
                    .collect::<HashSet<_>>()
                    .into_iter()
                    .collect();
                if missing.is_empty() {
                    break;
                }
                asked.extend(missing.iter().cloned());
                let r = ask(missing.into_iter().map(Rq::FileByFilename).collect()).await?;
                take(r, &mut files)?;
            }
            let mut pool = wkt;
            pool.add_file_descriptor_protos(files.into_values()).map_err(|e| Status::internal(e.to_string()))?;
            Ok(pool)
        }
    };
}
reflect_impl!(reflect_v1, tonic_reflection::pb::v1);
reflect_impl!(reflect_v1alpha, tonic_reflection::pb::v1alpha);

async fn load_pool(t: &Target) -> Result<DescriptorPool, String> {
    if !t.proto_files.is_empty() {
        let (files, imports) = (t.proto_files.clone(), t.import_paths.clone());
        return tokio::task::spawn_blocking(move || compile_protos(&files, &imports)).await.map_err(|e| e.to_string())?;
    }
    let (origin, _) = origin_of(&t.url)?;
    let md = metadata(&t.headers)?;
    let s = secs(t);
    let svc = transport(t.insecure);
    let fut = async {
        match reflect_v1(svc.clone(), origin.clone(), md.clone(), s).await {
            Err(e) if e.code() == Code::Unimplemented => reflect_v1alpha(svc, origin, md, s).await,
            r => r,
        }
    };
    match tokio::time::timeout(Duration::from_secs(s), fut).await {
        Err(_) => Err(format!("__TIMEOUT__:{s}")),
        Ok(Err(e)) if e.code() == Code::Unimplemented && e.message() == "__REFLECTION_EMPTY__" => Err("__REFLECTION_EMPTY__".into()),
        Ok(Err(e)) if e.code() == Code::Unimplemented => Err("__NO_REFLECTION__".into()),
        Ok(Err(e)) => Err(status_text(&e)),
        Ok(Ok(p)) => Ok(p),
    }
}

async fn pool_for(t: &Target, fresh: bool) -> Result<DescriptorPool, String> {
    let key = pool_key(t);
    if !fresh {
        if let Some(p) = pools().lock().unwrap().get(&key) {
            return Ok(p.clone());
        }
    }
    let p = load_pool(t).await?;
    pools().lock().unwrap().insert(key, p.clone());
    Ok(p)
}

fn status_text(s: &Status) -> String {
    let mut m = s.message().to_string();
    // Lỗi kết nối: tonic chỉ ghi "client error (Connect)" — nối thêm nguyên nhân thật (DNS, TLS, từ chối kết nối…).
    let mut src = std::error::Error::source(s);
    while let Some(e) = src {
        let t = e.to_string();
        if !m.contains(&t) {
            m = if m.is_empty() { t } else { format!("{m}: {t}") };
        }
        src = e.source();
    }
    if m.is_empty() {
        format!("{:?}", s.code())
    } else {
        format!("{:?}: {m}", s.code())
    }
}

/* ── Mẫu JSON cho tin đầu vào ── */

fn sample_of(m: &MessageDescriptor, depth: usize) -> Value {
    match m.full_name() {
        "google.protobuf.Timestamp" => return json!("1970-01-01T00:00:00Z"),
        "google.protobuf.Duration" => return json!("0s"),
        "google.protobuf.Struct" | "google.protobuf.Any" => return json!({}),
        "google.protobuf.Value" => return Value::Null,
        "google.protobuf.ListValue" => return json!([]),
        "google.protobuf.Empty" => return json!({}),
        "google.protobuf.FieldMask" => return json!(""),
        n if n.starts_with("google.protobuf.") && n.ends_with("Value") => {
            if let Some(f) = m.get_field_by_name("value") {
                return scalar_sample(&f.kind(), depth);
            }
        }
        _ => {}
    }
    let mut o = Map::new();
    if depth > 3 {
        return Value::Object(o);
    }
    for f in m.fields() {
        // oneof: chỉ điền trường đầu tiên của nhóm.
        if let Some(one) = f.containing_oneof() {
            if one.fields().next().map(|x| x.number()) != Some(f.number()) {
                continue;
            }
        }
        let v = if f.is_map() {
            json!({})
        } else {
            let s = scalar_sample(&f.kind(), depth);
            if f.is_list() {
                json!([s])
            } else {
                s
            }
        };
        o.insert(f.json_name().to_string(), v);
    }
    Value::Object(o)
}

fn scalar_sample(k: &FKind, depth: usize) -> Value {
    match k {
        FKind::Double | FKind::Float => json!(0.0),
        FKind::Int32 | FKind::Sint32 | FKind::Sfixed32 | FKind::Uint32 | FKind::Fixed32 => json!(0),
        // 64-bit là chuỗi trong JSON chuẩn của protobuf.
        FKind::Int64 | FKind::Sint64 | FKind::Sfixed64 | FKind::Uint64 | FKind::Fixed64 => json!("0"),
        FKind::Bool => json!(false),
        FKind::String => json!(""),
        FKind::Bytes => json!(""),
        FKind::Enum(e) => e.values().next().map(|v| json!(v.name())).unwrap_or(json!(0)),
        FKind::Message(m) => sample_of(m, depth + 1),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MethodInfo {
    name: String,
    /// "pkg.Service/Method" — dùng làm `method` khi gọi.
    path: String,
    client_streaming: bool,
    server_streaming: bool,
    input: String,
    output: String,
    /// JSON mẫu của tin đầu vào (client streaming / bidi: mảng một phần tử).
    template: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceInfo {
    name: String,
    methods: Vec<MethodInfo>,
}

pub fn describe_pool(p: &DescriptorPool) -> Vec<ServiceInfo> {
    let mut out: Vec<ServiceInfo> = p
        .services()
        .filter(|s| !s.full_name().starts_with("grpc.reflection."))
        .map(|s| ServiceInfo {
            name: s.full_name().to_string(),
            methods: s
                .methods()
                .map(|m| {
                    let t = sample_of(&m.input(), 0);
                    let t = if m.is_client_streaming() { json!([t]) } else { t };
                    MethodInfo {
                        name: m.name().to_string(),
                        path: format!("{}/{}", s.full_name(), m.name()),
                        client_streaming: m.is_client_streaming(),
                        server_streaming: m.is_server_streaming(),
                        input: m.input().full_name().to_string(),
                        output: m.output().full_name().to_string(),
                        template: serde_json::to_string_pretty(&t).unwrap_or_default(),
                    }
                })
                .collect(),
        })
        .collect();
    out.sort_by(|a, b| a.name.cmp(&b.name));
    out
}

/// Danh sách dịch vụ + phương thức (đọc lại .proto / hỏi lại reflection — cũng làm mới bộ nhớ đệm dùng khi gọi).
#[tauri::command]
pub async fn grpc_describe(target: Target) -> Result<Vec<ServiceInfo>, String> {
    let p = pool_for(&target, true).await?;
    Ok(describe_pool(&p))
}

/* ── Gọi ── */

fn find_method(p: &DescriptorPool, path: &str) -> Result<MethodDescriptor, String> {
    let path = path.trim().trim_start_matches('/');
    let (svc, m) = path.rsplit_once('/').or_else(|| path.rsplit_once('.')).ok_or_else(|| format!("__NO_METHOD__:{path}"))?;
    p.get_service_by_name(svc)
        .and_then(|s| s.methods().find(|x| x.name() == m))
        .ok_or_else(|| format!("__NO_METHOD__:{path}"))
}

/// Thân JSON → các tin đầu vào. Unary / server streaming: một object; client streaming / bidi: mảng (object lẻ = một tin).
pub fn parse_inputs(desc: &MessageDescriptor, body: &str, many: bool) -> Result<Vec<DynamicMessage>, String> {
    let b = body.trim();
    let v: Value = if b.is_empty() { json!({}) } else { serde_json::from_str(b).map_err(|e| format!("__BAD_JSON__:{e}"))? };
    let items = match (many, v) {
        (true, Value::Array(a)) => a,
        (false, Value::Array(_)) => return Err("__BAD_JSON__:expected a JSON object (this method takes one message)".into()),
        (_, x) => vec![x],
    };
    items
        .into_iter()
        .map(|x| DynamicMessage::deserialize(desc.clone(), x).map_err(|e| format!("__BAD_JSON__:{e}")))
        .collect()
}

fn to_json(m: &DynamicMessage) -> String {
    let opts = SerializeOptions::new().skip_default_fields(false);
    let mut out = Vec::new();
    let mut ser = serde_json::Serializer::with_formatter(&mut out, serde_json::ser::PrettyFormatter::with_indent(b"  "));
    match m.serialize_with_options(&mut ser, &opts) {
        Ok(()) => String::from_utf8(out).unwrap_or_default(),
        Err(e) => format!("<{e}>"),
    }
}

fn md_pairs(m: &MetadataMap) -> Vec<(String, String)> {
    m.iter()
        .map(|kv| match kv {
            tonic::metadata::KeyAndValueRef::Ascii(k, v) => (k.to_string(), v.to_str().unwrap_or("").to_string()),
            tonic::metadata::KeyAndValueRef::Binary(k, v) => (k.to_string(), base64::engine::general_purpose::STANDARD.encode(v.as_encoded_bytes())),
        })
        .collect()
}

#[derive(Serialize, Default, Debug)]
#[serde(rename_all = "camelCase")]
pub struct CallResult {
    ms: u64,
    /// Mã gRPC (0 = OK).
    status: i32,
    status_name: String,
    message: String,
    headers: Vec<(String, String)>,
    trailers: Vec<(String, String)>,
    /// Tin trả về (JSON đẹp). Streaming giữ tối đa 1000 tin.
    messages: Vec<String>,
    /// Tổng số tin đã nhận (kể cả phần bị cắt).
    count: usize,
}

#[derive(Serialize, Clone)]
struct GrpcEvent {
    id: String,
    text: String,
    ts: u64,
}

const MAX_KEEP: usize = 1000;

fn cancels() -> &'static Mutex<HashMap<String, Arc<Notify>>> {
    static M: OnceLock<Mutex<HashMap<String, Arc<Notify>>>> = OnceLock::new();
    M.get_or_init(Default::default)
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn result_of(r: &mut CallResult, s: &Status) {
    r.status = s.code() as i32;
    r.status_name = format!("{:?}", s.code());
    r.message = s.message().to_string();
    if r.trailers.is_empty() {
        r.trailers = md_pairs(s.metadata());
    }
}

/// `on_live`: mỗi tin của phương thức server streaming / bidi (JSON đẹp) ngay khi tới.
async fn run_call(t: &Target, method: &str, body: &str, on_live: &(dyn Fn(String) + Send + Sync)) -> Result<CallResult, String> {
    let pool = pool_for(t, false).await?;
    let m = match find_method(&pool, method) {
        Ok(m) => m,
        // Đệm cũ (proto vừa sửa / server vừa thêm hàm) → nạp lại một lần.
        Err(_) => find_method(&pool_for(t, true).await?, method)?,
    };
    let inputs = parse_inputs(&m.input(), body, m.is_client_streaming())?;
    let (origin, _) = origin_of(&t.url)?;
    let md = metadata(&t.headers)?;
    let path = PathAndQuery::from_str(&format!("/{}/{}", m.parent_service().full_name(), m.name())).map_err(|e| e.to_string())?;
    let codec = DynCodec(m.output());
    let mut grpc = tonic::client::Grpc::with_origin(transport(t.insecure), origin);
    grpc.ready().await.map_err(|e| e.to_string())?;
    let t0 = Instant::now();
    let mut res = CallResult { status_name: "OK".into(), ..Default::default() };
    let s = secs(t);
    fn mk<T>(msg: T, md: &MetadataMap, s: u64) -> tonic::Request<T> {
        let mut r = tonic::Request::new(msg);
        *r.metadata_mut() = md.clone();
        r.set_timeout(Duration::from_secs(s));
        r
    }
    let push = |res: &mut CallResult, msg: &DynamicMessage, live: bool| {
        let j = to_json(msg);
        if live {
            on_live(j.clone());
        }
        res.count += 1;
        if res.messages.len() < MAX_KEEP {
            res.messages.push(j);
        }
    };
    if m.is_server_streaming() {
        let resp = if m.is_client_streaming() {
            grpc.streaming(mk(futures_util::stream::iter(inputs), &md, s), path, codec).await
        } else {
            grpc.server_streaming(mk(inputs.into_iter().next().unwrap(), &md, s), path, codec).await
        };
        match resp {
            Err(e) => result_of(&mut res, &e),
            Ok(r) => {
                res.headers = md_pairs(r.metadata());
                let mut st = r.into_inner();
                loop {
                    match st.message().await {
                        Ok(Some(msg)) => push(&mut res, &msg, true),
                        Ok(None) => {
                            if let Ok(Some(tr)) = st.trailers().await {
                                res.trailers = md_pairs(&tr);
                            }
                            break;
                        }
                        Err(e) => {
                            result_of(&mut res, &e);
                            break;
                        }
                    }
                }
            }
        }
    } else {
        let resp = if m.is_client_streaming() {
            grpc.client_streaming(mk(futures_util::stream::iter(inputs), &md, s), path, codec).await
        } else {
            grpc.unary(mk(inputs.into_iter().next().unwrap(), &md, s), path, codec).await
        };
        match resp {
            Err(e) => result_of(&mut res, &e),
            Ok(r) => {
                res.headers = md_pairs(r.metadata());
                push(&mut res, r.get_ref(), false);
            }
        }
    }
    res.ms = t0.elapsed().as_millis() as u64;
    Ok(res)
}

/// Gọi một phương thức (`method` = "pkg.Service/Method"). Huỷ bằng `grpc_cancel(id)`; hết `timeoutSecs` → DeadlineExceeded.
#[tauri::command]
pub async fn grpc_call(app: AppHandle, window: tauri::Window, id: String, target: Target, method: String, body: String) -> Result<CallResult, String> {
    let n = Arc::new(Notify::new());
    cancels().lock().unwrap().insert(id.clone(), n.clone());
    crate::owners::track(&app, window.label(), crate::owners::Kind::Grpc, &id);
    let s = secs(&target) + 5;
    let live = |text: String| {
        let _ = app.emit("grpc-event", GrpcEvent { id: id.clone(), text, ts: now_ms() });
    };
    let r = tokio::select! {
        r = run_call(&target, &method, &body, &live) => r,
        _ = n.notified() => Err("__CANCELLED__".into()),
        _ = tokio::time::sleep(Duration::from_secs(s)) => Err(format!("__TIMEOUT__:{}", s - 5)),
    };
    cancels().lock().unwrap().remove(&id);
    r
}

#[tauri::command]
pub fn grpc_cancel(id: String) {
    if let Some(n) = cancels().lock().unwrap().remove(&id) {
        n.notify_one();
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    const PROTO: &str = r#"
syntax = "proto3";
package demo.v1;
import "google/protobuf/timestamp.proto";
enum Color { COLOR_UNSPECIFIED = 0; RED = 1; }
message Item { string sku = 1; int64 qty = 2; }
message Req {
  string name = 1;
  repeated Item items = 2;
  Color color = 3;
  map<string, string> tags = 4;
  google.protobuf.Timestamp at = 5;
  oneof pick { string a = 6; int32 b = 7; }
}
message Resp { string greeting = 1; }
service Greeter {
  rpc Hello (Req) returns (Resp);
  rpc Watch (Req) returns (stream Resp);
  rpc Upload (stream Req) returns (Resp);
}
"#;

    pub fn tests_pool() -> DescriptorPool {
        static N: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!("devkit-grpc-test-{}-{}", std::process::id(), N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("demo.proto");
        std::fs::write(&f, PROTO).unwrap();
        compile_protos(&[f.to_string_lossy().into_owned()], &[]).unwrap()
    }

    #[test]
    fn dia_chi() {
        assert_eq!(origin_of("https://api.x:443/").unwrap(), (Uri::from_static("https://api.x:443"), true));
        assert_eq!(origin_of("grpcs://api.x").unwrap().1, true);
        assert_eq!(origin_of("localhost:50051").unwrap(), (Uri::from_static("http://localhost:50051"), false));
        assert_eq!(origin_of("grpc://h:1/x/y").unwrap().0, Uri::from_static("http://h:1"));
        assert!(origin_of("  ").is_err());
    }

    #[test]
    fn mo_ta_va_mau() {
        let p = tests_pool();
        let d = describe_pool(&p);
        assert_eq!(d.len(), 1);
        assert_eq!(d[0].name, "demo.v1.Greeter");
        let hello = d[0].methods.iter().find(|m| m.name == "Hello").unwrap();
        assert_eq!(hello.path, "demo.v1.Greeter/Hello");
        assert!(!hello.client_streaming && !hello.server_streaming);
        let t: Value = serde_json::from_str(&hello.template).unwrap();
        assert_eq!(t["name"], "");
        assert_eq!(t["items"][0]["qty"], "0");
        assert_eq!(t["color"], "COLOR_UNSPECIFIED");
        assert_eq!(t["tags"], json!({}));
        assert_eq!(t["at"], "1970-01-01T00:00:00Z");
        assert!(t.get("a").is_some() && t.get("b").is_none(), "oneof chỉ điền trường đầu");
        let up = d[0].methods.iter().find(|m| m.name == "Upload").unwrap();
        assert!(up.client_streaming);
        assert!(serde_json::from_str::<Value>(&up.template).unwrap().is_array());
        // Mẫu phải đọc lại được thành tin.
        let m = find_method(&p, "/demo.v1.Greeter/Hello").unwrap();
        assert_eq!(parse_inputs(&m.input(), &hello.template, false).unwrap().len(), 1);
    }

    #[test]
    fn doc_than() {
        let p = tests_pool();
        let m = find_method(&p, "demo.v1.Greeter.Hello").unwrap();
        let v = parse_inputs(&m.input(), r#"{"name":"An","items":[{"sku":"x","qty":"2"}],"color":"RED"}"#, false).unwrap();
        let j: Value = serde_json::from_str(&to_json(&v[0])).unwrap();
        assert_eq!(j["name"], "An");
        assert_eq!(j["items"][0]["qty"], "2");
        assert_eq!(j["color"], "RED");
        assert!(parse_inputs(&m.input(), "", false).unwrap().len() == 1, "thân rỗng = tin rỗng");
        assert!(parse_inputs(&m.input(), "[{}]", false).unwrap_err().starts_with("__BAD_JSON__"));
        assert!(parse_inputs(&m.input(), r#"{"nope":1}"#, false).unwrap_err().starts_with("__BAD_JSON__"));
        let up = find_method(&p, "demo.v1.Greeter/Upload").unwrap();
        assert_eq!(parse_inputs(&up.input(), r#"[{"name":"a"},{"name":"b"}]"#, true).unwrap().len(), 2);
        assert_eq!(parse_inputs(&up.input(), r#"{"name":"a"}"#, true).unwrap().len(), 1);
        assert!(find_method(&p, "demo.v1.Greeter/Nope").unwrap_err().starts_with("__NO_METHOD__"));
    }

    #[test]
    fn metadata_bin() {
        let m = metadata(&[("X-Token".into(), "abc".into()), ("trace-bin".into(), "AAE=".into()), ("".into(), "skip".into())]).unwrap();
        assert_eq!(m.get("x-token").unwrap(), "abc");
        assert_eq!(m.get_bin("trace-bin").unwrap().to_bytes().unwrap().as_ref(), &[0u8, 1]);
        assert!(metadata(&[("x".into(), "a\nb".into())]).is_err());
    }
}

/// Đầu-cuối với máy chủ gRPC cục bộ (hyper h2c): reflection CHỈ có v1alpha (thử luôn đường lùi từ v1), unary + metadata,
/// lỗi status, server streaming, client streaming.
#[cfg(test)]
mod local {
    use super::tests::tests_pool as pool;
    use super::*;
    use std::future::Future;
    use std::pin::Pin;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use futures_util::stream::BoxStream;
    use futures_util::StreamExt;
    use prost_reflect::Value as PV;
    use tonic::codegen::Service;

    type Fut<T> = Pin<Box<dyn Future<Output = Result<T, Status>> + Send>>;
    fn msg(d: &MessageDescriptor, greeting: String) -> DynamicMessage {
        let mut m = DynamicMessage::new(d.clone());
        m.set_field_by_name("greeting", PV::String(greeting));
        m
    }

    struct Hello(MessageDescriptor);
    impl tonic::server::UnaryService<DynamicMessage> for Hello {
        type Response = DynamicMessage;
        type Future = Fut<tonic::Response<DynamicMessage>>;
        fn call(&mut self, req: tonic::Request<DynamicMessage>) -> Self::Future {
            let out = self.0.clone();
            Box::pin(async move {
                let tok = req.metadata().get("x-token").and_then(|v| v.to_str().ok()).unwrap_or("").to_string();
                let name = req.get_ref().get_field_by_name("name").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
                if name == "boom" {
                    return Err(Status::not_found("no boom"));
                }
                Ok(tonic::Response::new(msg(&out, format!("hi {name} {tok}"))))
            })
        }
    }
    struct Watch(MessageDescriptor);
    impl tonic::server::ServerStreamingService<DynamicMessage> for Watch {
        type Response = DynamicMessage;
        type ResponseStream = BoxStream<'static, Result<DynamicMessage, Status>>;
        type Future = Fut<tonic::Response<Self::ResponseStream>>;
        fn call(&mut self, _req: tonic::Request<DynamicMessage>) -> Self::Future {
            let out = self.0.clone();
            Box::pin(async move { Ok(tonic::Response::new(futures_util::stream::iter((0..3).map(move |i| Ok(msg(&out, format!("n{i}"))))).boxed())) })
        }
    }
    struct Count(MessageDescriptor);
    impl tonic::server::ClientStreamingService<DynamicMessage> for Count {
        type Response = DynamicMessage;
        type Future = Fut<tonic::Response<DynamicMessage>>;
        fn call(&mut self, req: tonic::Request<tonic::Streaming<DynamicMessage>>) -> Self::Future {
            let out = self.0.clone();
            Box::pin(async move {
                let mut s = req.into_inner();
                let mut n = 0;
                while s.message().await?.is_some() {
                    n += 1;
                }
                Ok(tonic::Response::new(msg(&out, format!("got {n}"))))
            })
        }
    }

    async fn serve(p: DescriptorPool) -> std::net::SocketAddr {
        let fds = prost_types::FileDescriptorSet { file: p.file_descriptor_protos().cloned().collect() }.encode_to_vec();
        let refl = tonic_reflection::server::Builder::configure()
            .register_encoded_file_descriptor_set(Box::leak(fds.into_boxed_slice()))
            .build_v1alpha()
            .unwrap();
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = l.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let (sock, _) = l.accept().await.unwrap();
                let (refl, p) = (refl.clone(), p.clone());
                tokio::spawn(async move {
                    let svc = hyper::service::service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                        let (mut refl, p) = (refl.clone(), p.clone());
                        async move {
                            let path = req.uri().path().to_string();
                            let resp: hyper::Response<tonic::body::Body> = if path.starts_with("/grpc.reflection.v1alpha.") {
                                refl.call(req).await.unwrap()
                            } else if let Ok(m) = find_method(&p, &path) {
                                let mut g = tonic::server::Grpc::new(DynCodec(m.input()));
                                if m.is_server_streaming() {
                                    g.server_streaming(Watch(m.output()), req).await
                                } else if m.is_client_streaming() {
                                    g.client_streaming(Count(m.output()), req).await
                                } else {
                                    g.unary(Hello(m.output()), req).await
                                }
                            } else {
                                Status::unimplemented(format!("no {path}")).into_http()
                            };
                            Ok::<_, std::convert::Infallible>(resp)
                        }
                    });
                    let _ = hyper::server::conn::http2::Builder::new(hyper_util::rt::TokioExecutor::new())
                        .serve_connection(hyper_util::rt::TokioIo::new(sock), svc)
                        .await;
                });
            }
        });
        addr
    }

    #[tokio::test]
    async fn reflection_unary_streaming() {
        let addr = serve(pool()).await;
        let t = Target {
            url: format!("{addr}"),
            insecure: false,
            headers: vec![("X-Token".into(), "t1".into())],
            proto_files: vec![],
            import_paths: vec![],
            timeout_secs: Some(10),
        };
        let d = describe_pool(&pool_for(&t, true).await.expect("reflection v1alpha"));
        assert_eq!(d.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(), ["demo.v1.Greeter"]);
        let none = |_: String| {};

        let r = run_call(&t, "demo.v1.Greeter/Hello", r#"{"name":"An"}"#, &none).await.unwrap();
        assert_eq!((r.status, r.count), (0, 1));
        assert!(r.messages[0].contains("hi An t1"), "{:?}", r.messages);

        let r = run_call(&t, "demo.v1.Greeter/Hello", r#"{"name":"boom"}"#, &none).await.unwrap();
        assert_eq!((r.status, r.status_name.as_str(), r.message.as_str()), (5, "NotFound", "no boom"));

        let live = AtomicUsize::new(0);
        let r = run_call(&t, "/demo.v1.Greeter/Watch", "{}", &|_| { live.fetch_add(1, Ordering::SeqCst); }).await.unwrap();
        assert_eq!((r.status, r.count, live.load(Ordering::SeqCst)), (0, 3, 3));
        assert!(r.messages[2].contains("n2"));

        let r = run_call(&t, "demo.v1.Greeter/Upload", r#"[{"name":"a"},{"name":"b"}]"#, &none).await.unwrap();
        assert!(r.messages[0].contains("got 2"));

        assert!(run_call(&t, "demo.v1.Greeter/Hello", "{oops", &none).await.unwrap_err().starts_with("__BAD_JSON__"));
        assert!(run_call(&t, "demo.v1.Greeter/Nope", "{}", &none).await.unwrap_err().starts_with("__NO_METHOD__"));

        // Không có máy chủ → lỗi kết nối (Err hoặc status Unavailable), không treo.
        let dead = Target { url: "127.0.0.1:1".into(), ..t.clone() };
        let gone = run_call(&dead, "demo.v1.Greeter/Hello", "{}", &none).await;
        assert!(gone.is_err() || gone.unwrap().status != 0);
    }
}
