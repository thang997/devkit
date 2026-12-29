/**
 * Kiểu request ngoài HTTP thường (GraphQL, SOAP, WebSocket): dựng thân / header gửi đi, mẫu envelope, định dạng XML,
 * đọc WSDL. Thuần (không React, không Tauri) — có test `protocols.test.ts`.
 */

export type ReqKind = "http" | "graphql" | "soap" | "ws" | "grpc" | "amqp" | "nats" | "kafka";
export const REQ_KINDS: ReqKind[] = ["http", "graphql", "ws", "soap", "grpc", "amqp", "nats", "kafka"];
export type MqKind = "amqp" | "nats" | "kafka";
export const MQ_KINDS: MqKind[] = ["amqp", "nats", "kafka"];
export const isMqKind = (k: unknown): k is MqKind => k === "amqp" || k === "nats" || k === "kafka";
/** Kiểu không đi qua `http_send` (WebSocket, hàng đợi tin, gRPC): Runner / Load test / Mock bỏ qua. */
export const isStreamKind = (k: ReqKind) => k === "ws" || k === "grpc" || isMqKind(k);
export type SoapVersion = "1.1" | "1.2";

/** Nhãn ngắn trên tab / cây (thay cho method). */
export const KIND_BADGE: Record<Exclude<ReqKind, "http">, string> = { graphql: "GQL", soap: "SOAP", ws: "WS", grpc: "GRPC", amqp: "AMQP", nats: "NATS", kafka: "KAFKA" };

export const asKind = (v: unknown): ReqKind => (v === "graphql" || v === "soap" || v === "ws" || v === "grpc" || isMqKind(v) ? v : "http");

/* ── gRPC — lệnh Rust `grpc_*` (src-tauri/src/grpc.rs) ── */

export interface GrpcOpts {
  /** "pkg.Service/Method". */
  method: string;
  /** File .proto (đường dẫn tuyệt đối). Rỗng = server reflection. */
  protoFiles: string[];
  /** Thư mục import thêm. */
  importPaths: string[];
}
export const GRPC_DEFAULTS: GrpcOpts = { method: "", protoFiles: [], importPaths: [] };
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && !!x.trim()) : []);
export function asGrpcOpts(v: unknown): GrpcOpts {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { method: typeof o.method === "string" ? o.method : "", protoFiles: strList(o.protoFiles), importPaths: strList(o.importPaths) };
}
export function compactGrpcOpts(o: GrpcOpts): Partial<GrpcOpts> {
  return { ...(o.method ? { method: o.method } : {}), ...(o.protoFiles.length ? { protoFiles: o.protoFiles } : {}), ...(o.importPaths.length ? { importPaths: o.importPaths } : {}) };
}

export interface GrpcMethodInfo { name: string; path: string; clientStreaming: boolean; serverStreaming: boolean; input: string; output: string; template: string }
export interface GrpcServiceInfo { name: string; methods: GrpcMethodInfo[] }
export interface GrpcCallResult {
  ms: number; status: number; statusName: string; message: string;
  headers: [string, string][]; trailers: [string, string][]; messages: string[]; count: number;
}

/** Kiểu gọi để hiện cạnh tên phương thức. */
export const grpcShape = (m: Pick<GrpcMethodInfo, "clientStreaming" | "serverStreaming">) =>
  m.clientStreaming && m.serverStreaming ? "bidi" : m.clientStreaming ? "client stream" : m.serverStreaming ? "server stream" : "unary";

/** Mã gRPC → nhóm màu badge (2 = OK, 4 = lỗi phía gọi, 5 = lỗi máy chủ / mạng) — cùng lớp `.sb-N` với mã HTTP. */
export function grpcBadgeGroup(code: number): 2 | 4 | 5 {
  if (code === 0) return 2;
  return [1, 3, 5, 6, 7, 9, 11, 16].includes(code) ? 4 : 5;
}

/** Thân response hiển thị: một tin = object; nhiều tin (streaming) = mảng; lỗi không có tin = {code, message}. */
export function grpcBody(r: Pick<GrpcCallResult, "status" | "statusName" | "message" | "messages">, streaming: boolean): string {
  if (!r.messages.length && r.status !== 0) return JSON.stringify({ code: r.statusName, message: r.message }, null, 2);
  if (!streaming && r.messages.length <= 1) return r.messages[0] ?? "{}";
  return `[\n${r.messages.join(",\n")}\n]`;
}

/* ── Hàng đợi tin: RabbitMQ (AMQP 0-9-1) / NATS / Kafka — lệnh Rust `mq_*` (src-tauri/src/mq.rs) ── */

export interface MqOpts {
  /** AMQP: exchange (rỗng = exchange mặc định, routing key = tên hàng đợi) · NATS: subject · Kafka: topic. */
  target: string;
  /** AMQP: routing key · Kafka: key của tin. */
  key: string;
  contentType: string;
  /** NATS: gửi dạng request, chờ trả lời. */
  request: boolean;
  /** AMQP nghe: "exchange" = hàng đợi tạm gắn vào exchange (không lấy mất tin của ai) · "queue" = đọc thẳng hàng đợi (CÓ lấy tin). */
  mode: "exchange" | "queue";
  /** Nghe — AMQP exchange: binding key (rỗng = #) · AMQP queue: tên hàng đợi · NATS: subject (có thể * >; rỗng = subject gửi). */
  subKey: string;
  /** Kafka: partition ("" = tự chọn khi gửi / mọi partition khi nghe). */
  partition: string;
  /** Kafka nghe từ: tin mới · đầu topic · N tin gần nhất mỗi partition. */
  from: "latest" | "earliest" | "last";
  lastN: number;
  /** Kafka: SSL + SASL (rỗng = không xác thực). */
  tls: boolean;
  sasl: "" | "PLAIN" | "SCRAM-SHA-256" | "SCRAM-SHA-512";
  username: string;
  password: string;
}

export const MQ_DEFAULTS: MqOpts = {
  target: "", key: "", contentType: "", request: false, mode: "exchange", subKey: "", partition: "", from: "latest", lastN: 20,
  tls: false, sasl: "", username: "", password: "",
};

export function asMqOpts(v: unknown): MqOpts {
  const o = (v && typeof v === "object" ? v : {}) as Partial<Record<keyof MqOpts, unknown>>;
  const s = (x: unknown) => (typeof x === "string" ? x : "");
  const n = Number(o.lastN);
  return {
    target: s(o.target), key: s(o.key), contentType: s(o.contentType), request: o.request === true,
    mode: o.mode === "queue" ? "queue" : "exchange", subKey: s(o.subKey), partition: s(o.partition),
    from: o.from === "earliest" || o.from === "last" ? o.from : "latest", lastN: Number.isFinite(n) && n > 0 ? Math.floor(n) : 20,
    tls: o.tls === true, sasl: o.sasl === "PLAIN" || o.sasl === "SCRAM-SHA-256" || o.sasl === "SCRAM-SHA-512" ? o.sasl : "",
    username: s(o.username), password: s(o.password),
  };
}

/** Chỉ giữ trường khác mặc định (lưu gọn vào collection). */
export function compactMqOpts(o: MqOpts): Partial<MqOpts> {
  const out: Partial<MqOpts> = {};
  for (const k of Object.keys(MQ_DEFAULTS) as (keyof MqOpts)[]) if (o[k] !== MQ_DEFAULTS[k]) (out as Record<string, unknown>)[k] = o[k];
  return out;
}

export const MQ_URL_HINT: Record<MqKind, string> = {
  amqp: "amqp://guest:guest@localhost:5672/%2f",
  nats: "nats://localhost:4222",
  kafka: "localhost:9092",
};

/** Tham số gửi cho `mq_publish` / `mq_subscribe` (đã thay biến ở ngoài). Thiếu đích → lỗi (không gửi). */
export function mqArgs(
  kind: MqKind, url: string, o: MqOpts,
  x: { purpose: "pub" | "sub"; payload?: string; binary?: boolean; headers?: { name: string; value: string }[]; insecure?: boolean; timeoutSecs?: number },
) {
  if (!url.trim()) throw new Error("url");
  const part = o.partition.trim();
  const partition = part === "" ? null : Number(part);
  if (partition !== null && (!Number.isInteger(partition) || partition < 0)) throw new Error("partition");
  let target = o.target.trim();
  let key = o.key.trim();
  let mode = "";
  if (x.purpose === "sub") {
    if (kind === "amqp") {
      mode = o.mode;
      if (o.mode === "queue") { target = o.subKey.trim(); key = ""; }
      else key = o.subKey.trim();
    } else if (kind === "nats") target = o.subKey.trim() || target;
  }
  const needTarget = kind !== "amqp" || (x.purpose === "sub") || !key;
  if (needTarget && !target) throw new Error("target");
  return {
    kind, url: url.trim(), target, key, payload: x.payload ?? "", binary: !!x.binary,
    headers: (x.headers ?? []).filter((h) => h.name.trim()).map((h) => [h.name.trim(), h.value] as [string, string]),
    contentType: o.contentType.trim(), request: kind === "nats" && o.request, mode, partition,
    from: o.from, lastN: o.lastN, tls: o.tls, insecure: !!x.insecure, sasl: o.sasl, username: o.sasl ? o.username : "", password: o.sasl ? o.password : "",
    timeoutSecs: x.timeoutSecs || null,
  };
}

/** Thêm header mặc định khi người dùng chưa tự đặt (so tên không phân biệt hoa thường). */
export function withDefaults(hdrs: { name: string; value: string }[], defs: { name: string; value: string }[]) {
  const have = new Set(hdrs.map((h) => h.name.trim().toLowerCase()));
  return [...hdrs, ...defs.filter((d) => !have.has(d.name.toLowerCase()))];
}

/* ── GraphQL ── */

/** Thân POST GraphQL chuẩn: {query, variables?, operationName?}. Biến không phải JSON object → lỗi (không gửi). */
export function graphqlBody(query: string, variables: string, operationName?: string): string {
  const v = variables.trim();
  let vars: unknown;
  if (v) {
    try {
      vars = JSON.parse(v);
    } catch (e) {
      throw new Error(`variables: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (vars === null || typeof vars !== "object" || Array.isArray(vars)) throw new Error("variables: must be a JSON object");
  }
  const op = operationName?.trim();
  return JSON.stringify({ query, ...(vars ? { variables: vars } : {}), ...(op ? { operationName: op } : {}) });
}

export const GRAPHQL_HEADERS = [{ name: "Content-Type", value: "application/json" }];

/* ── SOAP ── */

const NS: Record<SoapVersion, string> = {
  "1.1": "http://schemas.xmlsoap.org/soap/envelope/",
  "1.2": "http://www.w3.org/2003/05/soap-envelope",
};

/** Header bắt buộc theo phiên bản: 1.1 = text/xml + SOAPAction (có nháy); 1.2 = application/soap+xml; action="…". */
export function soapHeaders(version: SoapVersion, action: string): { name: string; value: string }[] {
  const a = action.trim();
  if (version === "1.2") {
    return [{ name: "Content-Type", value: `application/soap+xml; charset=utf-8${a ? `; action="${a}"` : ""}` }];
  }
  return [{ name: "Content-Type", value: "text/xml; charset=utf-8" }, { name: "SOAPAction", value: `"${a}"` }];
}

/** Envelope rỗng (hoặc bọc `inner` vào Body). */
export function soapEnvelope(version: SoapVersion, inner = "<!-- request -->", nsDecl = ""): string {
  return [
    `<soap:Envelope xmlns:soap="${NS[version]}"${nsDecl}>`,
    "  <soap:Header/>",
    "  <soap:Body>",
    ...inner.split("\n").map((l) => `    ${l}`),
    "  </soap:Body>",
    "</soap:Envelope>",
  ].join("\n");
}

/** Đổi namespace envelope khi chuyển phiên bản (giữ nguyên phần còn lại). */
export function switchSoapVersion(xml: string, to: SoapVersion): string {
  const from = to === "1.1" ? NS["1.2"] : NS["1.1"];
  return xml.split(from).join(NS[to]);
}

/** Thụt lề XML (2 dấu cách). Giữ nguyên nội dung text/CDATA/comment; text ngắn nằm cùng dòng với thẻ. */
export function formatXml(xml: string): string {
  const tokens = xml.replace(/>\s+</g, "><").trim().match(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) ?? [];
  const out: string[] = [];
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    const pad = "  ".repeat(depth);
    if (/^<\//.test(tk)) {
      depth = Math.max(0, depth - 1);
      out.push("  ".repeat(depth) + tk);
    } else if (/^<[^!?]/.test(tk) && !/\/>$/.test(tk)) {
      // <a>text</a> → một dòng
      const text = tokens[i + 1];
      const close = tokens[i + 2];
      if (text && !text.startsWith("<") && close && /^<\//.test(close)) {
        out.push(pad + tk + text.trim() + close);
        i += 2;
      } else {
        out.push(pad + tk);
        depth++;
      }
    } else {
      out.push(pad + tk.trim());
    }
  }
  return out.join("\n");
}

/* ── WSDL ── */

export interface WsdlOperation {
  name: string;
  soapAction: string;
  version: SoapVersion;
  /** Địa chỉ dịch vụ (soap:address location). */
  address: string;
  /** Envelope mẫu với phần tử đầu vào + các phần tử con (một mức) để điền. */
  envelope: string;
}

type El = Element;
const local = (e: El) => e.localName;
const kids = (e: El) => Array.from(e.children) as El[];
const all = (root: Document | El, name: string): El[] =>
  (Array.from(root.getElementsByTagName("*")) as El[]).filter((e) => local(e) === name);
const strip = (q: string | null) => (q ?? "").replace(/^.*:/, "");

/** Đọc WSDL 1.1 (document/literal, phổ biến nhất): mỗi operation của binding SOAP → action + envelope mẫu. */
export function parseWsdl(text: string, parser: { parseFromString(s: string, t: "text/xml"): Document }): WsdlOperation[] {
  const doc = parser.parseFromString(text, "text/xml");
  if (doc.getElementsByTagName("parsererror").length) throw new Error("WSDL: invalid XML");
  const defs = doc.documentElement;
  const tns = defs.getAttribute("targetNamespace") ?? "";

  // message name → element (qname) của part đầu tiên
  const msgEl = new Map<string, string>();
  for (const m of all(doc, "message")) {
    const part = kids(m).find((k) => local(k) === "part");
    if (part) msgEl.set(m.getAttribute("name") ?? "", part.getAttribute("element") ?? part.getAttribute("type") ?? "");
  }
  // portType: operation → input message
  const opInput = new Map<string, string>();
  for (const pt of all(doc, "portType")) {
    for (const op of kids(pt).filter((k) => local(k) === "operation")) {
      const input = kids(op).find((k) => local(k) === "input");
      opInput.set(op.getAttribute("name") ?? "", strip(input?.getAttribute("message") ?? ""));
    }
  }
  // schema elements: name → {ns, children}
  const schemaEls = new Map<string, { ns: string; children: string[] }>();
  const complexTypes = new Map<string, El>();
  for (const sc of all(doc, "schema")) {
    const ns = sc.getAttribute("targetNamespace") ?? tns;
    for (const ct of kids(sc).filter((k) => local(k) === "complexType")) complexTypes.set(ct.getAttribute("name") ?? "", ct);
    for (const el of kids(sc).filter((k) => local(k) === "element")) {
      schemaEls.set(el.getAttribute("name") ?? "", { ns, children: [] });
    }
  }
  const fieldsOf = (el: El | undefined): string[] => {
    if (!el) return [];
    const seq = all(el, "element").filter((e) => e.getAttribute("name"));
    return seq.map((e) => e.getAttribute("name") ?? "");
  };
  for (const sc of all(doc, "schema")) {
    for (const el of kids(sc).filter((k) => local(k) === "element")) {
      const name = el.getAttribute("name") ?? "";
      const inline = kids(el).find((k) => local(k) === "complexType");
      const typed = complexTypes.get(strip(el.getAttribute("type")));
      const entry = schemaEls.get(name);
      if (entry) entry.children = fieldsOf(inline ?? typed);
    }
  }
  // service: binding → address + version
  const bindAddr = new Map<string, { address: string; version: SoapVersion }>();
  for (const port of all(doc, "port")) {
    const addr = kids(port).find((k) => local(k) === "address");
    if (!addr) continue;
    const v: SoapVersion = (addr.namespaceURI ?? "").includes("soap12") ? "1.2" : "1.1";
    bindAddr.set(strip(port.getAttribute("binding")), { address: addr.getAttribute("location") ?? "", version: v });
  }

  const ops: WsdlOperation[] = [];
  const seen = new Set<string>();
  for (const b of all(doc, "binding")) {
    const bname = b.getAttribute("name") ?? "";
    const soapB = kids(b).find((k) => local(k) === "binding");
    if (!soapB) continue; // binding HTTP / không phải SOAP
    const version: SoapVersion = (soapB.namespaceURI ?? "").includes("soap12") ? "1.2" : "1.1";
    const svc = bindAddr.get(bname);
    for (const op of kids(b).filter((k) => local(k) === "operation")) {
      const name = op.getAttribute("name") ?? "";
      const key = `${name}|${version}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const sop = kids(op).find((k) => local(k) === "operation");
      const elName = strip(msgEl.get(opInput.get(name) ?? "") ?? "") || name;
      const info = schemaEls.get(elName);
      const ns = info?.ns || tns;
      const fields = info?.children ?? [];
      const inner = fields.length
        ? [`<tns:${elName}>`, ...fields.map((f) => `  <tns:${f}>?</tns:${f}>`), `</tns:${elName}>`].join("\n")
        : `<tns:${elName}/>`;
      ops.push({
        name,
        soapAction: sop?.getAttribute("soapAction") ?? "",
        version,
        address: svc?.address ?? "",
        envelope: soapEnvelope(version, inner, ns ? ` xmlns:tns="${ns}"` : ""),
      });
    }
  }
  return ops;
}

/** URL WSDL gợi ý từ URL dịch vụ (thêm ?wsdl nếu chưa có). */
export function wsdlUrlOf(url: string): string {
  const u = url.trim();
  if (!u || /[?&]wsdl\b/i.test(u) || /\.wsdl$/i.test(u)) return u;
  return `${u}${u.includes("?") ? "&" : "?"}wsdl`;
}
