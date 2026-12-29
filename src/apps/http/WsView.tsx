import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Copy, Plug, Search, Trash2, TriangleAlert, Unplug } from "lucide-react";
import { copyText } from "../../shell/clipboard";
import { useT } from "../../store/lang";

/** Một dòng trong nhật ký WebSocket (event `ws-event` của `src-tauri/src/ws.rs`). */
export interface WsMsg {
  n: number;
  kind: "open" | "in" | "out" | "close" | "error";
  text: string;
  binary: boolean;
  bytes: number;
  ts: number;
  /** Hàng đợi tin: nguồn (subject / exchange·key / topic·partition@offset) hiện trước nội dung. */
  meta?: string;
  /** Hàng đợi tin: header của tin (hiện khi mở dòng). */
  detail?: string;
}
interface WsEvent { id: string; kind: WsMsg["kind"]; text: string; binary: boolean; bytes: number; ts: number }

export type WsState = "idle" | "connecting" | "open";
const MAX_LOG = 2000;

/**
 * Một kết nối WebSocket cho một tab. Mỗi lần Kết nối dùng id mới (sự kiện "close" về muộn của lần trước không đè trạng thái).
 * Đóng tab → đóng kết nối; đóng cửa sổ → Rust tự đóng (owners).
 */
export function useWsConn(enabled: boolean) {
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
    void listen<WsEvent>("ws-event", (e) => {
      const p = e.payload;
      if (p.id !== idRef.current) return;
      push({ kind: p.kind, text: p.text, binary: p.binary, bytes: p.bytes, ts: p.ts });
      if (p.kind === "close") { idRef.current = null; setState("idle"); }
    }).then((f) => { if (dead) f(); else off = f; });
    return () => {
      dead = true;
      off?.();
      if (idRef.current) void invoke("ws_close", { id: idRef.current }).catch(() => {});
    };
  }, [push, enabled]);

  const connect = useCallback(async (url: string, headers: { name: string; value: string }[], insecure: boolean, timeoutSecs: number) => {
    if (idRef.current) void invoke("ws_close", { id: idRef.current }).catch(() => {});
    const id = `ws${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    idRef.current = id;
    setState("connecting");
    try {
      await invoke("ws_connect", { id, url, headers, insecure, timeoutSecs: timeoutSecs || null });
      if (idRef.current === id) setState("open");
    } catch (e) {
      if (idRef.current !== id) return;
      idRef.current = null;
      setState("idle");
      throw e;
    }
  }, []);

  const send = useCallback(async (text: string, binary: boolean) => {
    if (!idRef.current) throw new Error("__NOT_CONNECTED__");
    await invoke("ws_send", { id: idRef.current, text, binary });
  }, []);

  const close = useCallback(() => {
    const id = idRef.current;
    if (!id) return;
    void invoke("ws_close", { id }).catch(() => {});
  }, []);

  const clear = useCallback(() => setMsgs([]), []);
  return { state, msgs, connect, send, close, clear, push };
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const hhmmss = (ts: number) => {
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function pretty(text: string): string {
  const t = text.trim();
  if (!t || (t[0] !== "{" && t[0] !== "[")) return text;
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return text; }
}

const KIND_ICON = {
  in: <ArrowDownLeft />, out: <ArrowUpRight />, open: <Plug />, close: <Unplug />, error: <TriangleAlert />,
};

const WsRow = memo(function WsRow({ m, open, onToggle, label }: { m: WsMsg; open: boolean; onToggle: (n: number) => void; label: string }) {
  const tr = useT();
  const body = m.kind === "in" || m.kind === "out";
  return (
    <div className={`ws-row k-${m.kind}${open ? " open" : ""}`}>
      <div className="ws-line" role="button" tabIndex={0} onClick={() => body && onToggle(m.n)} onKeyDown={(e) => { if (body && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); onToggle(m.n); } }}>
        <span className="ws-ic">{KIND_ICON[m.kind]}</span>
        <span className="ws-time mono">{hhmmss(m.ts)}</span>
        {m.meta && <span className="ws-meta mono ellipsis" title={m.meta}>{m.meta}</span>}
        <span className="ws-text mono ellipsis">{body ? (m.binary ? `[binary] ${m.text}` : m.text) : label}</span>
        {body && <span className="ws-size muted">{fmtBytes(m.bytes)}</span>}
        {body && (
          <button className="icon-btn" title={tr("http.copy")} onClick={(e) => { e.stopPropagation(); void copyText(m.text); }}><Copy /></button>
        )}
      </div>
      {open && <pre className="ws-full mono">{m.detail ? <span className="ws-detail">{m.detail}{"\n"}</span> : null}{m.binary ? m.text : pretty(m.text)}</pre>}
    </div>
  );
});

/** Nhật ký tin WebSocket: lọc chữ, lọc chiều (tất cả / nhận / gửi), xoá; tự cuộn xuống khi đang ở cuối. */
export function WsLog({ msgs, onClear, state, labels }: {
  msgs: WsMsg[]; onClear: () => void; state: WsState;
  /** Đổi chữ trạng thái / màn trống (hàng đợi tin: Đang nghe / Chưa nghe). */
  labels?: { open: string; connecting: string; idle: string; empty: string };
}) {
  const tr = useT();
  const [q, setQ] = useState("");
  const [dir, setDir] = useState<"all" | "in" | "out">("all");
  const [openSet, setOpenSet] = useState<Set<number>>(() => new Set());
  const box = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);

  const shown = useMemo(() => {
    const ql = q.trim().toLowerCase();
    return msgs.filter((m) => (dir === "all" || m.kind === dir) && (!ql || m.text.toLowerCase().includes(ql) || !!m.meta?.toLowerCase().includes(ql)));
  }, [msgs, q, dir]);

  useEffect(() => {
    const el = box.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [shown]);

  const toggle = useCallback((n: number) => setOpenSet((s) => {
    const x = new Set(s);
    if (x.has(n)) x.delete(n); else x.add(n);
    return x;
  }), []);

  const inN = msgs.filter((m) => m.kind === "in").length;
  const outN = msgs.filter((m) => m.kind === "out").length;
  const labelOf = (m: WsMsg) =>
    m.kind === "open" ? tr("http.wsOpened", { info: m.text }) :
    m.kind === "close" ? (m.text ? tr("http.wsClosedReason", { reason: m.text }) : tr("http.wsClosed")) :
    m.text;

  return (
    <div className="pane ws-log">
      <div className="ws-log-bar">
        <span className={`ws-state s-${state}`}>{state === "open" ? labels?.open ?? tr("http.wsStateOpen") : state === "connecting" ? labels?.connecting ?? tr("http.wsStateConnecting") : labels?.idle ?? tr("http.wsStateIdle")}</span>
        <span className="muted small">{tr("http.wsCounts", { inN, outN })}</span>
        <span className="grow" />
        <div className="ax-seg" role="radiogroup">
          {(["all", "in", "out"] as const).map((d) => (
            <button key={d} role="radio" aria-checked={dir === d} className={dir === d ? "on" : ""} onClick={() => setDir(d)}>
              {d === "all" ? tr("http.wsAll") : d === "in" ? tr("http.wsReceived") : tr("http.wsSent")}
            </button>
          ))}
        </div>
        <label className="ws-search"><Search /><input value={q} placeholder={tr("http.wsFilter")} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="icon-btn" title={tr("http.wsClear")} disabled={!msgs.length} onClick={() => { onClear(); setOpenSet(new Set()); }}><Trash2 /></button>
      </div>
      <div className="ws-list" ref={box} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}>
        {shown.length === 0 && <div className="empty">{msgs.length ? tr("http.wsNoMatch") : labels?.empty ?? tr("http.wsEmpty")}</div>}
        {shown.map((m) => <WsRow key={m.n} m={m} open={openSet.has(m.n)} onToggle={toggle} label={labelOf(m)} />)}
      </div>
    </div>
  );
}
