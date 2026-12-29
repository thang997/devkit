import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { List } from "lucide-react";
import { ContextMenu } from "../../shell/ContextMenu";
import { Spinner } from "../../shell/Loading";
import { useT } from "../../store/lang";
import type { MqKind, MqOpts } from "./protocols";
import { VarField } from "./VarField";
import type { WsMsg, WsState } from "./WsView";

/** Tin nhận được (khớp `MqMsg` của src-tauri/src/mq.rs). */
export interface MqMsg {
  source: string;
  key: string | null;
  text: string;
  binary: boolean;
  bytes: number;
  headers: [string, string][];
  partition: number | null;
  offset: number | null;
  ts: number;
}
interface MqEvent { id: string; kind: "open" | "msg" | "error" | "close"; text: string; msg: MqMsg | null; ts: number }
export interface MqPubResult { ms: number; info: string; reply: MqMsg | null }

const MAX_LOG = 2000;

/** Nguồn tin hiện trước nội dung: subject / exchange·key / topic p0@12 (+ key). */
export function mqMeta(m: MqMsg): string {
  const where = m.partition != null ? `${m.source} p${m.partition}${m.offset != null ? `@${m.offset}` : ""}` : m.source;
  return m.key ? `${where} · ${m.key}` : where;
}
export const mqDetail = (m: MqMsg) => m.headers.map(([k, v]) => `${k}: ${v}`).join("\n");

/** Dòng nhật ký từ tin nhận được. */
export function mqLogOf(m: MqMsg, kind: "in" | "out" = "in"): Omit<WsMsg, "n"> {
  return { kind, text: m.text, binary: m.binary, bytes: m.bytes, ts: m.ts, meta: mqMeta(m), detail: mqDetail(m) || undefined };
}

/**
 * Nghe tin cho một tab (một lượt nghe một id; bấm Nghe lại = id mới, sự kiện muộn của lượt trước bị bỏ).
 * Đóng tab → dừng; đóng cửa sổ → Rust tự dừng (owners::Kind::Mq).
 */
export function useMqConn(enabled: boolean) {
  const [state, setState] = useState<WsState>("idle");
  const [msgs, setMsgs] = useState<WsMsg[]>([]);
  const idRef = useRef<string | null>(null);
  const seq = useRef(0);

  const push = useCallback((m: Omit<WsMsg, "n">) => {
    setMsgs((l) => {
      const next = [...l, { ...m, n: ++seq.current }];
      return next.length > MAX_LOG ? next.slice(next.length - MAX_LOG) : next;
    });
  }, []);

  useEffect(() => {
    if (!enabled || !isTauri()) return;
    let off: (() => void) | undefined;
    let dead = false;
    void listen<MqEvent>("mq-event", (e) => {
      const p = e.payload;
      if (p.id !== idRef.current) return;
      if (p.kind === "msg" && p.msg) push(mqLogOf(p.msg));
      else if (p.kind === "open") { setState("open"); push({ kind: "open", text: p.text, binary: false, bytes: 0, ts: p.ts }); }
      else if (p.kind === "error") push({ kind: "error", text: p.text, binary: false, bytes: 0, ts: p.ts });
      else if (p.kind === "close") {
        idRef.current = null;
        setState("idle");
        push({ kind: "close", text: p.text, binary: false, bytes: 0, ts: p.ts });
      }
    }).then((f) => { if (dead) f(); else off = f; });
    return () => {
      dead = true;
      off?.();
      if (idRef.current) void invoke("mq_unsubscribe", { id: idRef.current }).catch(() => {});
    };
  }, [push, enabled]);

  const subscribe = useCallback(async (args: unknown) => {
    if (idRef.current) void invoke("mq_unsubscribe", { id: idRef.current }).catch(() => {});
    const id = `mq${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    idRef.current = id;
    setState("connecting");
    try {
      await invoke("mq_subscribe", { id, args });
    } catch (e) {
      if (idRef.current === id) { idRef.current = null; setState("idle"); }
      throw e;
    }
  }, []);

  const stop = useCallback(() => {
    const id = idRef.current;
    if (id) void invoke("mq_unsubscribe", { id }).catch(() => {});
  }, []);

  const clear = useCallback(() => setMsgs([]), []);
  return { state, msgs, subscribe, stop, clear, push };
}

const TARGET_LABEL = { amqp: "http.mqExchange", nats: "http.mqSubject", kafka: "http.mqTopic" } as const;
const TARGET_HINT = { amqp: "amq.topic", nats: "orders.created", kafka: "orders" } as const;

/** Hàng đích ở tab Tin nhắn: exchange + routing key / subject (+ chờ trả lời) / topic + key + partition. */
export function MqTargetBar({ kind, o, onChange, loadTopics }: {
  kind: MqKind; o: MqOpts; onChange: (p: Partial<MqOpts>) => void;
  /** Kafka: đọc danh sách topic (cùng URL / TLS / SASL). */
  loadTopics?: () => Promise<[string, number][]>;
}) {
  const tr = useT();
  const [menu, setMenu] = useState<{ x: number; y: number; topics: [string, number][] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState("");
  const pickTopics = async (el: HTMLElement) => {
    if (!loadTopics) return;
    setLoading(true);
    setErr("");
    try {
      const topics = (await loadTopics()).sort((a, b) => a[0].localeCompare(b[0]));
      const r = el.getBoundingClientRect();
      setMenu({ x: r.left, y: r.bottom + 2, topics });
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };
  return (
    <div className="mq-target">
      <label className="mq-field">
        <span className="muted small">{tr(TARGET_LABEL[kind])}</span>
        <VarField className="mq-input" value={o.target} placeholder={kind === "amqp" ? tr("http.mqDefaultExchange") : TARGET_HINT[kind]} onChange={(v) => onChange({ target: v })} />
      </label>
      {kind === "kafka" && loadTopics && (
        <button className="ghost-sm" aria-busy={loading} title={tr("http.mqTopicsTitle")} onClick={(e) => void pickTopics(e.currentTarget)}>
          {loading ? <Spinner /> : <List />} {tr("http.mqTopics")}
        </button>
      )}
      {kind !== "nats" && (
        <label className="mq-field">
          <span className="muted small">{kind === "amqp" ? tr("http.mqRoutingKey") : tr("http.mqKey")}</span>
          <VarField className="mq-input" value={o.key} placeholder={kind === "amqp" ? "orders.created" : tr("http.mqKeyHint")} onChange={(v) => onChange({ key: v })} />
        </label>
      )}
      {kind === "kafka" && (
        <label className="mq-field mq-narrow">
          <span className="muted small">{tr("http.mqPartition")}</span>
          <input className="mq-num" inputMode="numeric" value={o.partition} placeholder={tr("http.mqAuto")} onChange={(e) => onChange({ partition: e.target.value.replace(/[^\d]/g, "") })} />
        </label>
      )}
      {kind === "nats" && (
        <label className="mq-check" title={tr("http.mqRequestTitle")}>
          <input type="checkbox" checked={o.request} onChange={(e) => onChange({ request: e.target.checked })} /> {tr("http.mqRequest")}
        </label>
      )}
      {err && <span className="mq-err small">{err}</span>}
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)}
          items={menu.topics.length
            ? menu.topics.slice(0, 300).map(([name, n]) => ({ id: name, label: name, hint: `${n}p`, icon: <List />, action: () => onChange({ target: name }) }))
            : [{ id: "none", label: tr("http.mqNoTopics"), icon: <List />, disabled: true }]} />
      )}
    </div>
  );
}

/** Tab Tuỳ chọn: cách nghe + Content-Type + (Kafka) TLS / SASL. */
export function MqOptionsEditor({ kind, o, onChange }: { kind: MqKind; o: MqOpts; onChange: (p: Partial<MqOpts>) => void }) {
  const tr = useT();
  const seg = <T extends string>(val: T, opts: { id: T; label: string }[], set: (v: T) => void) => (
    <div className="ax-seg" role="radiogroup">
      {opts.map((x) => (
        <button key={x.id} role="radio" aria-checked={val === x.id} className={val === x.id ? "on" : ""} onClick={() => set(x.id)}>{x.label}</button>
      ))}
    </div>
  );
  return (
    <div className="mq-opts">
      <div className="mq-sec">{tr("http.mqSubscribe")}</div>
      {kind === "amqp" && (
        <>
          <span className="muted small">{tr("http.mqSubMode")}</span>
          <div className="mq-cell">
            {seg(o.mode, [{ id: "exchange", label: tr("http.mqModeExchange") }, { id: "queue", label: tr("http.mqModeQueue") }], (v) => onChange({ mode: v }))}
            <span className="muted small">{o.mode === "queue" ? tr("http.mqModeQueueHint") : tr("http.mqModeExchangeHint")}</span>
          </div>
          <span className="muted small">{o.mode === "queue" ? tr("http.mqQueue") : tr("http.mqBindingKey")}</span>
          <VarField className="mq-input" value={o.subKey} placeholder={o.mode === "queue" ? "orders" : "#"} onChange={(v) => onChange({ subKey: v })} />
        </>
      )}
      {kind === "nats" && (
        <>
          <span className="muted small">{tr("http.mqSubject")}</span>
          <div className="mq-cell">
            <VarField className="mq-input" value={o.subKey} placeholder={o.target || "orders.>"} onChange={(v) => onChange({ subKey: v })} />
            <span className="muted small">{tr("http.mqNatsSubHint")}</span>
          </div>
        </>
      )}
      {kind === "kafka" && (
        <>
          <span className="muted small">{tr("http.mqFrom")}</span>
          <div className="mq-cell">
            {seg(o.from, [{ id: "latest", label: tr("http.mqFromLatest") }, { id: "last", label: tr("http.mqFromLast") }, { id: "earliest", label: tr("http.mqFromEarliest") }], (v) => onChange({ from: v }))}
            {o.from === "last" && (
              <input className="mq-num" inputMode="numeric" value={o.lastN} aria-label={tr("http.mqFromLast")} onChange={(e) => onChange({ lastN: Math.max(1, Number(e.target.value.replace(/[^\d]/g, "")) || 1) })} />
            )}
            <span className="muted small">{tr("http.mqKafkaSubHint")}</span>
          </div>
        </>
      )}

      {/* Kafka không có content type (dùng header) → bỏ mục này. */}
      {kind !== "kafka" && (
        <>
          <div className="mq-sec">{tr("http.mqPublish")}</div>
          <span className="muted small">Content-Type</span>
          <input className="mq-input" value={o.contentType} placeholder="application/json" onChange={(e) => onChange({ contentType: e.target.value })} />
        </>
      )}

      {kind === "kafka" && (
        <>
          <div className="mq-sec">{tr("http.mqConnection")}</div>
          <span className="muted small">TLS</span>
          <label className="mq-check"><input type="checkbox" checked={o.tls} onChange={(e) => onChange({ tls: e.target.checked })} /> {tr("http.mqTls")}</label>
          <span className="muted small">SASL</span>
          {seg(o.sasl, [{ id: "", label: tr("http.mqSaslNone") }, { id: "PLAIN", label: "PLAIN" }, { id: "SCRAM-SHA-256", label: "SCRAM-256" }, { id: "SCRAM-SHA-512", label: "SCRAM-512" }], (v) => onChange({ sasl: v }))}
          {o.sasl && (
            <>
              <span className="muted small">{tr("http.mqUsername")}</span>
              <VarField className="mq-input" value={o.username} onChange={(v) => onChange({ username: v })} />
              <span className="muted small">{tr("http.mqPassword")}</span>
              <div className="mq-cell">
                <input className="mq-input" type="password" value={o.password} placeholder="{{kafkaPassword}}" onChange={(e) => onChange({ password: e.target.value })} />
                <span className="muted small">{tr("http.mqPasswordHint")}</span>
              </div>
            </>
          )}
        </>
      )}
      {kind !== "kafka" && <span className="muted small mq-note">{kind === "amqp" ? tr("http.mqAmqpUrlHint") : tr("http.mqNatsUrlHint")}</span>}
    </div>
  );
}
