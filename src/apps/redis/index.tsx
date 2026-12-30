import { Empty } from "../../shell/Empty";
import { Hl } from "../../shell/Highlight";
import { Zap } from "lucide-react";
import { Swap } from "../../shell/Swap";
import { Welcome } from "../../shell/Welcome";
import "./redis.css";
import { copyText } from "../../shell/clipboard";
import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent as RMouseEvent } from "react";
import { Braces, Check, ChevronDown, ChevronRight, ChevronsDown, Clock, Code, Copy, Folder, FolderOpen, FolderTree, Info, Infinity as InfinityIcon, KeyRound, List, ListTree, Minimize2, MoreHorizontal, Pencil, Plug, Plus, RefreshCw, Save, Search, Trash2, TriangleAlert, Unplug, WandSparkles, X } from "lucide-react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import type { AppModule, Tab } from "../types";
import { useWorkbench } from "../../store/workbench";
import { TabbedLayout } from "../../shell/TabbedLayout";
import { Modal } from "../../shell/Modal";
import { Picker } from "../../shell/Picker";
import { Loading, Skeleton } from "../../shell/Loading";
import { confirmDialog } from "../../shell/confirm";
import { listNav, rowKey } from "../../shell/listNav";
import { Splitter, useSplitSize } from "../../shell/Resizable";
import { describe, newConn, sessionPasswords, useConns, type Conn } from "./connections";
import { t, useT } from "../../store/lang";
import { JsonView, parseJsonValue } from "../../shell/JsonView";
import { JsonTree } from "../../shell/JsonTree";
import { ContextMenu, type CtxItem } from "../../shell/ContextMenu";
import { fmtBytes, keyMatcher, kindKey, kindLabel, parseTtl, scanPattern, shortTtl } from "./keyFilter";
import { sharedTunnelPort, type ForwardCfg } from "../../shell/sharedTunnel";

/** `types`/`ttls` (PTTL ms) cùng thứ tự `keys` — chỉ có khi gọi với `meta: true`, rỗng nếu server chặn. */
interface KeysPage { cursor: number; keys: string[]; types?: string[]; ttls?: number[] }
/** Kiểu + PTTL (ms) của key đã quét. */
interface KeyMeta { kind: string; ttl: number }
interface KeyDetail {
  key: string;
  kind: string;
  /** -1 = không hết hạn */
  ttl: number;
  size: number;
  columns: string[];
  rows: string[][];
  text: string | null;
  /** MEMORY USAGE (byte), null nếu server chặn. */
  mem?: number | null;
}

async function call<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  if (!isTauri()) throw new Error(t("redis.mustRunInsideTheAppNpm"));
  return invoke<T>(cmd, args);
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const SCAN_COUNT = 500;

async function pickRedisKey(set: (p: string) => void) {
  const f = await openDialog({ multiple: false, title: t("redis.chooseSshPrivateKey") });
  if (typeof f === "string") set(f);
}

/** Không nối được trong 5s (như app SSH) → Rust trả `__TIMEOUT__:<giây>`. */
const CONNECT_TIMEOUT_MS = 5000;
const connectTimeoutSecs = (e: unknown): number | null => {
  const m = /^__TIMEOUT__:(\d+)/.exec(e instanceof Error ? e.message : String(e));
  return m ? Number(m[1]) : null;
};
/** Lỗi xác thực — chỉ lỗi này mới hỏi mật khẩu; lỗi mạng / timeout / sai host → màn "chưa kết nối". */
const isAuthError = (msg: string) =>
  /NOAUTH|WRONGPASS|invalid (username-)?password|auth(entication)? (required|failed)|requires? (a )?password/i.test(msg);

/** Mở Redis, nếu bật SSH tunnel thì mở `ssh -L` tới một cổng local rồi nối Redis qua đó.
    Trả về id kết nối + id tunnel (để đóng khi disconnect). */
async function redisConnectMaybeTunnel(conn: Conn, password: string): Promise<{ id: string; tunnelId: string | null }> {
  if (!conn.ssh?.enabled) {
    const id = await call<string>("redis_connect", { cfg: { ...conn, password }, timeoutMs: CONNECT_TIMEOUT_MS });
    return { id, tunnelId: null };
  }
  const s = conn.ssh;
  const fwd: ForwardCfg = {
    id: "", host: s.host, port: s.port || 22, user: s.user, keyPath: s.keyPath,
    kind: "L", localPort: 40000 + Math.floor(Math.random() * 20000), remoteHost: conn.host || "127.0.0.1", remotePort: conn.port || 6379,
  };
  fwd.id = `redis:${conn.id}:${fwd.localPort}`;
  // Tunnel nền của app SSH đã forward tới đúng Redis này → dùng chung (không mở thêm ssh.exe), không đóng khi ngắt.
  const shared = await sharedTunnelPort(fwd);
  const localPort = shared ?? fwd.localPort;
  const tunnelId = shared == null ? fwd.id : null;
  if (tunnelId) await invoke("ssh_tunnel_open", { cfg: fwd });
  const cfg = { ...conn, host: "127.0.0.1", port: localPort, password };
  // Forward vừa mở có thể chưa sẵn sàng ngay → thử lại vài lần.
  // Thời hạn chung = SSH bắt tay + nối Redis (mỗi phần ~5s như app SSH). Hết hạn, quá thời gian hay sai mật khẩu → thôi.
  const deadline = Date.now() + 2 * CONNECT_TIMEOUT_MS;
  let lastErr: unknown;
  for (;;) {
    const left = deadline - Date.now();
    try {
      const id = await call<string>("redis_connect", { cfg, timeoutMs: Math.max(1000, Math.min(CONNECT_TIMEOUT_MS, left)) });
      return { id, tunnelId };
    } catch (e) {
      lastErr = e;
      if (connectTimeoutSecs(e) != null || isAuthError(errText(e)) || Date.now() + 400 >= deadline) break;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  if (tunnelId) await invoke("ssh_tunnel_close", { id: tunnelId }).catch(() => {});
  throw lastErr;
}

function openSession(c: Conn) {
  useWorkbench.getState().openTab({
    id: `redis:${c.id}`,
    appId: "redis",
    title: c.name,
    payload: { kind: "session", connId: c.id },
    danger: c.env === "prod",
  });
}

/* ── Cây key gấp theo dấu `:` (như RedisInsight) ── */
interface TreeRow {
  kind: "folder" | "leaf";
  path: string;   // đường dẫn folder, hoặc full key của leaf
  label: string;  // đoạn cuối
  depth: number;
  count: number;  // số key dưới folder
  full?: string;  // full key (leaf)
}
interface TNode { name: string; path: string; full?: string; children: Map<string, TNode>; count: number; sorted?: TNode[] }

/** Dựng cây key một lần cho mỗi danh sách key (mở/đóng folder chỉ đi lại cây, không dựng lại). */
function buildTree(keys: string[], sep = ":"): TNode {
  const root: TNode = { name: "", path: "", children: new Map(), count: 0 };
  for (const key of keys) {
    const parts = key.split(sep);
    let node = root;
    let acc = "";
    for (let i = 0; i < parts.length; i++) {
      acc = i === 0 ? parts[i] : acc + sep + parts[i];
      let child = node.children.get(parts[i]);
      if (!child) { child = { name: parts[i], path: acc, children: new Map(), count: 0 }; node.children.set(parts[i], child); }
      child.count++;
      if (i === parts.length - 1) child.full = key;
      node = child;
    }
  }
  return root;
}

/** Danh sách hàng hiển thị (phẳng, có depth) cho cây key, tôn trọng folder đang mở. */
function treeRows(root: TNode, isOpenAt: (path: string) => boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (n: TNode, depth: number) => {
    // Sắp con một lần rồi cache trên node (cây dựng lại khi danh sách key đổi).
    const entries = n.sorted ??= [...n.children.values()].sort((a, b) => {
      const fa = a.children.size > 0, fb = b.children.size > 0;
      if (fa !== fb) return fa ? -1 : 1; // folder trước
      return a.name.localeCompare(b.name);
    });
    for (const c of entries) {
      if (c.children.size > 0) {
        const isOpen = isOpenAt(c.path);
        rows.push({ kind: "folder", path: c.path, label: c.name, depth, count: c.count, full: c.full });
        if (isOpen) {
          if (c.full) rows.push({ kind: "leaf", path: c.full, label: c.name, depth: depth + 1, count: 1, full: c.full });
          walk(c, depth + 1);
        }
      } else {
        rows.push({ kind: "leaf", path: c.full!, label: c.name, depth, count: 1, full: c.full });
      }
    }
  };
  walk(root, 0);
  return rows;
}

/** Hành động của hàng key — ref ổn định để hàng (memo) không vẽ lại khi Session đổi state
 *  (gõ pattern, sửa giá trị, chọn key…). Chỉ hàng đổi `on`/`isOpen` mới vẽ lại. */
interface KeyRowApi { toggle: (path: string) => void; open: (key: string) => void; remove: (key: string) => void }

const TreeKeyRow = memo(function TreeKeyRow({ row, isOpen, on, kind, ttl, hl, api }: { row: TreeRow; isOpen: boolean; on: boolean; kind?: string; ttl?: number; hl?: string; api: { current: KeyRowApi } }) {
  const folder = row.kind === "folder";
  return (
    <div
      className={`rkey ${folder ? "rkey-folder" : ""} ${on ? "on" : ""}`}
      style={{ paddingLeft: 8 + row.depth * 14 }}
      tabIndex={0}
      data-key={folder ? undefined : row.full}
      onClick={() => (folder ? api.current.toggle(row.path) : api.current.open(row.full!))}
      onKeyDown={(e) => rowKey(e, folder ? {
        Enter: () => api.current.toggle(row.path),
        " ": () => api.current.toggle(row.path),
        ArrowLeft: () => { if (isOpen) api.current.toggle(row.path); },
        ArrowRight: () => { if (!isOpen) api.current.toggle(row.path); },
      } : {
        Enter: () => api.current.open(row.full!),
        Delete: () => api.current.remove(row.full!),
      })}
      title={row.kind === "leaf" ? row.full : `${row.path} (${row.count})`}
    >
      {row.kind === "folder" ? (
        <>
          <span className="rkey-caret">{isOpen ? <><ChevronDown /><FolderOpen /></> : <><ChevronRight /><Folder /></>}</span>
          <span className="ellipsis grow"><Hl text={row.label} q={hl} /></span>
          <span className="muted small rkey-count">{row.count}</span>
        </>
      ) : (
        <>
          {kind && <span className={`rtype k-${kindKey(kind)}`}>{kindLabel(kind)}</span>}
          <span className="mono ellipsis grow"><Hl text={row.label} q={hl} /></span>
          {ttl !== undefined && <span className="rkey-ttl">{shortTtl(ttl)}</span>}
        </>
      )}
    </div>
  );
}, (a, b) => {
  // treeRows tạo object hàng mới mỗi lần đi cây → so theo nội dung.
  const x = a.row, y = b.row;
  return a.isOpen === b.isOpen && a.on === b.on && a.api === b.api && a.kind === b.kind && a.ttl === b.ttl && a.hl === b.hl &&
    x.kind === y.kind && x.path === y.path && x.label === y.label && x.depth === y.depth && x.count === y.count && x.full === y.full;
});

const FlatKeyRow = memo(function FlatKeyRow({ k, on, kind, ttl, hl, api }: { k: string; on: boolean; kind?: string; ttl?: number; hl?: string; api: { current: KeyRowApi } }) {
  return (
    <div
      className={`rkey ${on ? "on" : ""}`}
      tabIndex={0}
      data-key={k}
      onClick={() => api.current.open(k)}
      onKeyDown={(e) => rowKey(e, { Enter: () => api.current.open(k), Delete: () => api.current.remove(k) })}
      title={k}
    >
      {kind && <span className={`rtype k-${kindKey(kind)}`}>{kindLabel(kind)}</span>}
      <span className="mono ellipsis grow"><Hl text={k} q={hl} /></span>
      {ttl !== undefined && <span className="rkey-ttl">{shortTtl(ttl)}</span>}
    </div>
  );
});

/** Bảng giá trị hash/list/set/zset/stream — memo: chỉ vẽ lại khi đổi key (không theo từng phím gõ ở Session). */
const DetailGrid = memo(function DetailGrid({ columns, rows }: { columns: string[]; rows: string[][] }) {
  return (
    <div className="grid-wrap">
      <table className="grid mono">
        <thead><tr>{columns.map((c, i) => <th key={i}>{c}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>{r.map((v, j) => <td key={j} title={v.length > 60 ? v : undefined}>{v}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

/* Form kết nối mở dạng MODAL (như app DB) — dùng store nhỏ để mở từ bất cứ đâu. */
let formReq: { connId?: string; seq: number } | null = null;
let formSeq = 0;
const formSubs = new Set<() => void>();
function openForm(connId?: string) {
  formReq = { connId, seq: ++formSeq };
  formSubs.forEach((f) => f());
}
function closeForm() {
  formReq = null;
  formSubs.forEach((f) => f());
}
const subForm = (cb: () => void) => { formSubs.add(cb); return () => { formSubs.delete(cb); }; };
const snapForm = () => formReq;
function useFormReq() {
  return useSyncExternalStore(subForm, snapForm);
}

/* ── Sidebar ───────────────────────────────────── */

function Sidebar() {
  const tr = useT();
  const conns = useConns((s) => s.conns);
  const [sel, setSel] = useState<string | null>(null);
  return (
    <div className="side-list" onKeyDown={(e) => { listNav(e, { row: ".side-item", select: true }); }}>
      <div className="side-head">
        <span>{tr("redis.redisConnections")}</span>
        <button className="icon-btn" title={tr("redis.newConnection")} onClick={() => openForm()}><Plus /></button>
      </div>
      {conns.map((c) => (
        <div
          key={c.id}
          className={`side-item ${c.env === "prod" ? "prod" : ""} ${sel === c.id ? "sel" : ""}`}
          tabIndex={0}
          onClick={() => setSel(c.id)}
          onDoubleClick={() => openSession(c)}
          onKeyDown={(e) => rowKey(e, { Enter: () => openSession(c) })}
          title={`${tr("redis.doubleClickToOpen")} · ${describe(c)}`}
        >
          <span className="grow ellipsis">{c.name}</span>
          <span className={`env-tag ${c.env}`}>{c.env.toUpperCase()}</span>
          <span className="muted small">{c.port}</span>
          <button className="icon-btn small" title={tr("redis.edit")} onClick={(e) => { e.stopPropagation(); openForm(c.id); }}><Pencil /></button>
        </div>
      ))}
      {!conns.length && (
        <Empty size="sm" icon={<Zap />} title={tr("redis.emptyConnTitle")} hint={tr("redis.emptyConnHint")}
          action={<button onClick={() => openForm()}><Plus />{tr("redis.newConnection")}</button>} />
      )}
    </div>
  );
}

/* ── Form kết nối ──────────────────────────────── */

function ConnForm({ connId, onClose }: { connId?: string; onClose: () => void }) {
  const tr = useT();
  const { conns, save, remove } = useConns();
  const editing = conns.find((c) => c.id === connId);
  const [c, setC] = useState<Conn>(editing ?? newConn());
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (patch: Partial<Conn>) => setC((x) => ({ ...x, ...patch }));

  const test = async () => {
    setStatus({ ok: true, text: c.ssh?.enabled ? tr("redis.openingSshTunnelTesting") : tr("redis.testingConnection") });
    try {
      const { id, tunnelId } = await redisConnectMaybeTunnel(c, password);
      const info = await call<string>("redis_info", { id, section: "server" });
      await call("redis_disconnect", { id });
      if (tunnelId) await invoke("ssh_tunnel_close", { id: tunnelId }).catch(() => {});
      const ver = /redis_version:(\S+)/.exec(info)?.[1];
      setStatus({ ok: true, text: `${tr("redis.connectedSuccessfully")}${ver ? ` — Redis ${ver}` : ""}` });
    } catch (e) {
      setStatus({ ok: false, text: errText(e) });
    }
  };
  const submit = () => {
    if (!c.name.trim()) return setStatus({ ok: false, text: tr("redis.enterAConnectionName") });
    save({ ...c, name: c.name.trim() });
    if (password) sessionPasswords.set(c.id, password);
    // Lưu mật khẩu NGAY lúc tạo: tick → keyring (lần sau tự nối); bỏ tick → xoá (lần sau mở modal hỏi).
    if (c.savePw) { if (password) void call("redis_save_password", { id: c.id, password }).catch(() => {}); }
    else void call("redis_forget_password", { id: c.id }).catch(() => {});
    onClose();
    openSession(c);
  };

  return (
    <Modal title={editing ? <><Pencil /> {tr("redis.editRedisConnection")}</> : <><Plus /> {tr("redis.newRedisConnection")}</>} width={560} onClose={onClose}>
      <div className="form account-form">
        <label>{tr("redis.name")}<input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="vd. Cache HRM staging" autoFocus /></label>
        <div className="form-row">
          <label className="grow">Host<input className="mono" value={c.host} onChange={(e) => set({ host: e.target.value })} /></label>
          <label style={{ width: 100 }}>Port<input type="number" value={c.port} onChange={(e) => set({ port: Number(e.target.value) || 6379 })} /></label>
        </div>
        <div className="form-row">
          <label className="grow">{tr("redis.password")}
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          <label style={{ width: 120 }}>Database
            <input type="number" min={0} value={c.db} onChange={(e) => set({ db: Math.max(0, Number(e.target.value) || 0) })} />
          </label>
        </div>
        <label className="check">
          <input type="checkbox" checked={c.tls} onChange={(e) => set({ tls: e.target.checked })} />
          {tr("redis.useTlsRediss")}
        </label>
        <label className="check">
          <input type="checkbox" checked={c.savePw !== false} onChange={(e) => set({ savePw: e.target.checked })} />
          {tr("redis.savePassword")}
        </label>
        <div className="field">
          <span className="field-cap">{tr("redis.environment")}</span>
          <div className="picker-field">
            <Picker
              label={<span className="ellipsis">{c.env}</span>}
              items={[
                { id: "dev", label: "dev", selected: c.env === "dev" },
                { id: "staging", label: "staging", selected: c.env === "staging" },
                { id: "prod", label: tr("redis.prodRedBorderConfirmBeforeDelete"), selected: c.env === "prod" },
              ]}
              onPick={(id) => set({ env: id as Conn["env"] })}
            />
          </div>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={!!c.ssh?.enabled}
            onChange={(e) => set({ ssh: { host: "", port: 22, user: "", keyPath: "", ...c.ssh, enabled: e.target.checked } })}
          /> {tr("redis.connectViaSshTunnel")}
        </label>
        {c.ssh?.enabled && (
          <div className="ssh-fields">
            <div className="form-row">
              <label className="grow">SSH Host<input className="mono" value={c.ssh.host} onChange={(e) => set({ ssh: { ...c.ssh!, host: e.target.value } })} placeholder="jump.example.com" /></label>
              <label style={{ width: 90 }}>Port<input className="mono" type="number" value={c.ssh.port} onChange={(e) => set({ ssh: { ...c.ssh!, port: Number(e.target.value) || 22 } })} /></label>
              <label className="grow">SSH User<input value={c.ssh.user} onChange={(e) => set({ ssh: { ...c.ssh!, user: e.target.value } })} placeholder="ubuntu" /></label>
            </div>
            <label>{tr("redis.privateKeyBatchmodeNeedsKeyAgent")}
              <div className="form-row">
                <input className="grow mono" value={c.ssh.keyPath} onChange={(e) => set({ ssh: { ...c.ssh!, keyPath: e.target.value } })} placeholder={tr("redis.emptyDefaultKeySshAgent")} />
                <button onClick={() => void pickRedisKey((p) => set({ ssh: { ...c.ssh!, keyPath: p } }))}><FolderOpen />{tr("redis.browse")}</button>
              </div>
            </label>
            <div className="muted small">{tr("redis.redisConnects127001")} <span className="mono">{c.host || "host"}:{c.port || 6379}</span> {tr("redis.viaTheSshServerAbove")}</div>
          </div>
        )}
        <div className="toolbar">
          <button onClick={test}><Plug />{tr("redis.testConnection")}</button>
          <span className="grow" />
          {editing && <button className="danger" onClick={() => void confirmDialog({ message: tr("redis.deleteConnectionNamed", { name: c.name || tr("redis.thisFallback") }) }).then((ok) => { if (!ok) return; remove(c.id); onClose(); })}><Trash2 />{tr("redis.delete")}</button>}
          <button onClick={onClose}><X />{tr("redis.cancel")}</button>
          <button className="primary" onClick={submit}><Save />{tr("redis.saveOpen")}</button>
        </div>
        {status && <div className={status.ok ? "muted" : "error-box"}>{status.text}</div>}
      </div>
    </Modal>
  );
}

/** Render modal form từ store (mở được cả khi không ở sidebar). */
function ConnFormHost() {
  const req = useFormReq();
  if (!req) return null;
  return <ConnForm key={req.seq} connId={req.connId} onClose={closeForm} />;
}

/* ── Phiên làm việc ────────────────────────────── */

function fmtTtl(ttl: number) {
  if (ttl === -1) return t("redis.noExpiry");
  if (ttl < 0) return "—";
  const d = Math.floor(ttl / 86400), h = Math.floor((ttl % 86400) / 3600), m = Math.floor((ttl % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${ttl % 60}s`;
  return `${ttl}s`;
}

/** Vỏ ngoài: kết nối bị xoá khi tab đang mở → gỡ hẳn phần thân (cleanup ngắt kết nối vẫn chạy) thay vì
 *  return sớm giữa chừng các hook (đổi thứ tự hook → React lỗi). */
function Session({ tab }: { tab: Tab }) {
  const exists = useConns((s) => s.conns.some((c) => c.id === tab.payload.connId));
  const tr = useT();
  if (!exists) return <div className="empty">{tr("redis.thisConnectionWasDeleted")}</div>;
  return <SessionBody tab={tab} />;
}

/** TTL trong khung giá trị: bấm để sửa (60, 15m, 2h, 1d), Enter = EXPIRE, nút ∞ = PERSIST. State riêng → gõ không vẽ lại Session. */
function TtlEditor({ ttl, onSet }: { ttl: number; onSet: (secs: number | null) => Promise<boolean> }) {
  const tr = useT();
  const [edit, setEdit] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  if (edit === null) {
    return (
      <button className="rttl" title={tr("redis.ttlEditHint")} onClick={() => { setBad(false); setEdit(ttl > 0 ? String(ttl) : ""); }}>
        <Clock />TTL {fmtTtl(ttl)}<Pencil className="rttl-pen" />
      </button>
    );
  }
  const apply = async () => {
    const secs = parseTtl(edit);
    if (secs === null) return setBad(true);
    if (await onSet(secs)) setEdit(null);
  };
  return (
    <span className="rttl-edit">
      <Clock />
      <input
        className="mono"
        autoFocus
        value={edit}
        placeholder={tr("redis.ttlPlaceholder")}
        onChange={(e) => { setEdit(e.target.value); setBad(false); }}
        onKeyDown={(e) => { if (e.key === "Enter") void apply(); else if (e.key === "Escape") { e.stopPropagation(); setEdit(null); } }}
      />
      <button onClick={() => void apply()}><Check />{tr("redis.setTtl")}</button>
      {ttl > 0 && <button onClick={() => void onSet(null).then((ok) => ok && setEdit(null))} title={tr("redis.persistHint")}><InfinityIcon />{tr("redis.persist")}</button>}
      <button className="icon-btn" title={tr("redis.cancel")} onClick={() => setEdit(null)}><X /></button>
      {bad && <span className="small rjson-bad"><TriangleAlert /> {tr("redis.ttlInvalid")}</span>}
    </span>
  );
}

type NewKeyKind = "string" | "hash" | "list" | "set" | "zset";
interface NewKey { key: string; kind: NewKeyKind; value: string; field: string; score: string; ttl: string }

/** Modal thêm key (string/hash/list/set/zset + TTL tuỳ chọn). Key đã tồn tại → báo lỗi, không ghi đè. */
function AddKeyModal({ prefix, onClose, onAdd }: { prefix: string; onClose: () => void; onAdd: (k: NewKey) => Promise<void> }) {
  const tr = useT();
  const [k, setK] = useState<NewKey>({ key: prefix, kind: "string", value: "", field: "", score: "0", ttl: "" });
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (p: Partial<NewKey>) => setK((x) => ({ ...x, ...p }));
  const submit = async () => {
    if (!k.key.trim()) return setErr(tr("redis.enterKeyName"));
    if (k.ttl.trim() && parseTtl(k.ttl) === null) return setErr(tr("redis.ttlInvalid"));
    if (k.kind === "hash" && !k.field) return setErr(tr("redis.enterField"));
    if (k.kind === "zset" && !Number.isFinite(Number(k.score))) return setErr(tr("redis.scoreInvalid"));
    setBusy(true); setErr("");
    try { await onAdd(k); onClose(); } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  return (
    <Modal title={<><Plus /> {tr("redis.addKey")}</>} width={520} onClose={onClose}>
      <div className="form account-form">
        <div className="form-row">
          <label className="grow">{tr("redis.keyName")}<input className="mono" autoFocus value={k.key} onChange={(e) => set({ key: e.target.value })} /></label>
          <div className="field" style={{ width: 120 }}>
            <span className="field-cap">{tr("redis.type")}</span>
            <div className="picker-field">
              <Picker
                label={<span className="ellipsis">{k.kind}</span>}
                items={(["string", "hash", "list", "set", "zset"] as NewKeyKind[]).map((x) => ({ id: x, label: x, selected: x === k.kind }))}
                onPick={(id) => set({ kind: id as NewKeyKind })}
              />
            </div>
          </div>
        </div>
        {k.kind === "hash" && <label>{tr("redis.field")}<input className="mono" value={k.field} onChange={(e) => set({ field: e.target.value })} /></label>}
        {k.kind === "zset" && <label>{tr("redis.score")}<input className="mono" value={k.score} onChange={(e) => set({ score: e.target.value })} /></label>}
        <label>{k.kind === "set" || k.kind === "zset" ? tr("redis.member") : tr("redis.value")}
          <textarea className="mono radd-value" value={k.value} onChange={(e) => set({ value: e.target.value })} spellCheck={false} />
        </label>
        <label>{tr("redis.ttlOptional")}<input className="mono" value={k.ttl} placeholder={tr("redis.ttlPlaceholder")} onChange={(e) => set({ ttl: e.target.value })} /></label>
        <div className="toolbar">
          <span className="grow" />
          <button onClick={onClose}><X />{tr("redis.cancel")}</button>
          <button className="primary" disabled={busy} onClick={() => void submit()}><Plus />{tr("redis.addKey")}</button>
        </div>
        {err && <div className="error-box">{err}</div>}
      </div>
    </Modal>
  );
}

type JsonMode = "tree" | "pretty" | "raw";
const KIND_ORDER = ["string", "hash", "list", "set", "zset", "stream", "json"];

function SessionBody({ tab }: { tab: Tab }) {
  const tr = useT();
  // Session (vỏ ngoài) chỉ render thân khi kết nối còn → luôn có.
  const conn = useConns((s) => s.conns.find((c) => c.id === tab.payload.connId))!;
  const log = useWorkbench((s) => s.log);
  const [dbId, setDbId] = useState<string | null>(null);
  const dbIdRef = useRef<string | null>(null);
  const tunnelIdRef = useRef<string | null>(null);
  const [password, setPassword] = useState(sessionPasswords.get(String(tab.payload.connId)) ?? "");
  const [remember, setRemember] = useState(true);
  const [connecting, setConnecting] = useState(false);
  const [needPw, setNeedPw] = useState(false);
  /** Không có phiên: vừa bấm Ngắt hoặc nối lỗi (không phải lỗi mật khẩu). Khác với lúc đang tự nối khi mở tab. */
  const [offline, setOffline] = useState(false);
  const autoTried = useRef(false);
  const [error, setError] = useState("");

  const [dbs, setDbs] = useState<number[]>([]);
  const [db, setDb] = useState(conn.db ?? 0);
  const [dbsize, setDbsize] = useState<number | null>(null);

  /** Ô tìm duy nhất: gõ = lọc key đã tải; Enter = SCAN server với pattern `scanPattern(query)`. */
  const [query, setQuery] = useState("");
  /** Pattern của lượt SCAN đang hiển thị (để "Tải thêm" dùng tiếp). */
  const [scanned, setScanned] = useState("*");
  const [keys, setKeys] = useState<string[]>([]);
  const [meta, setMeta] = useState<Map<string, KeyMeta>>(new Map());
  const [cursor, setCursor] = useState(0);
  const [loadingKeys, setLoadingKeys] = useState(false);
  const [typeFilter, setTypeFilter] = useState("");

  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<KeyDetail | null>(null);
  const [loadingKey, setLoadingKey] = useState(false);
  const [editValue, setEditValue] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null);
  const [adding, setAdding] = useState(false);
  /** Bề rộng cột key — kéo được, nhớ lại. */
  const [keysW, setKeysW] = useSplitSize("redis.keys", 320, 200, 640);
  /** Hiển thị key dạng cây (gấp theo `:`) hay danh sách phẳng. */
  const [treeView, setTreeView] = useState(() => localStorage.getItem("redis.treeView") !== "0");
  const [openFolders, setOpenFolders] = useState<Set<string>>(new Set());
  /** Khi đang lọc: mọi folder tự mở, tập này giữ folder người dùng gập lại. */
  const [closedWhileFiltering, setClosedWhileFiltering] = useState<Set<string>>(new Set());

  const dq = useDeferredValue(query);
  const matcher = useMemo(() => keyMatcher(dq), [dq]);
  const visibleKeys = useMemo(() => {
    if (!matcher && !typeFilter) return keys;
    return keys.filter((k) => (!matcher || matcher(k)) && (!typeFilter || kindKey(meta.get(k)?.kind ?? "") === typeFilter));
  }, [keys, matcher, typeFilter, meta]);
  const filtering = !!matcher || !!typeFilter;
  /** Chữ tô trên hàng: chỉ khi ô tìm là chữ thường (glob `* ? [` khớp cả chuỗi → không tô). Một chuỗi → hàng memo so được. */
  const hlq = matcher && !/[*?[]/.test(dq) ? dq.trim() : "";
  const autoOpen = filtering && visibleKeys.length <= 500;
  const kinds = useMemo(() => {
    const s = new Set<string>();
    meta.forEach((m) => { if (m.kind && m.kind !== "none") s.add(kindKey(m.kind)); });
    return [...s].sort((a, b) => {
      const ia = KIND_ORDER.indexOf(a), ib = KIND_ORDER.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || a.localeCompare(b);
    });
  }, [meta]);
  // Quét lại mà không còn key kiểu đang lọc → chip biến mất, bỏ lọc luôn (không thì danh sách trống khó hiểu).
  useEffect(() => { if (typeFilter && meta.size && !kinds.includes(typeFilter)) setTypeFilter(""); }, [kinds, typeFilter, meta]);

  const toggleFolder = (p: string) => {
    const upd = (s: Set<string>) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n; };
    if (autoOpen) setClosedWhileFiltering(upd); else setOpenFolders(upd);
  };
  useEffect(() => { if (!autoOpen) setClosedWhileFiltering(new Set()); }, [autoOpen]);
  // Cây dựng lại chỉ khi danh sách key (đã lọc) đổi; hàng hiển thị tính lại khi mở/đóng folder.
  const keyTree = useMemo(() => (treeView ? buildTree(visibleKeys) : null), [visibleKeys, treeView]);
  const rows = useMemo(() => {
    if (!keyTree) return [];
    return treeRows(keyTree, autoOpen ? (p) => !closedWhileFiltering.has(p) : (p) => openFolders.has(p));
  }, [keyTree, openFolders, closedWhileFiltering, autoOpen]);
  const isFolderOpen = (p: string) => (autoOpen ? !closedWhileFiltering.has(p) : openFolders.has(p));
  const keyRowApi = useRef<KeyRowApi>(null as unknown as KeyRowApi);
  /** Lượt mở key mới nhất — ↑/↓ mở key liên tục, bỏ kết quả về muộn của key cũ. */
  const openSeq = useRef(0);

  useEffect(() => () => {
    if (dbIdRef.current) void call("redis_disconnect", { id: dbIdRef.current }).catch(() => {});
    if (tunnelIdRef.current) void invoke("ssh_tunnel_close", { id: tunnelIdRef.current }).catch(() => {});
  }, []);

  const loadKeys = useCallback(async (id: string, pat: string, from = 0) => {
    setLoadingKeys(true);
    if (from === 0) setScanned(pat);
    try {
      const page = await call<KeysPage>("redis_scan", { id, cursor: from, pattern: pat, count: SCAN_COUNT, meta: true });
      setKeys((prev) => (from === 0 ? page.keys : [...prev, ...page.keys]));
      setMeta((prev) => {
        const m = from === 0 ? new Map<string, KeyMeta>() : new Map(prev);
        const types = page.types ?? [], ttls = page.ttls ?? [];
        if (types.length === page.keys.length) page.keys.forEach((k, i) => m.set(k, { kind: types[i], ttl: ttls[i] ?? -1 }));
        return m;
      });
      setCursor(page.cursor);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoadingKeys(false);
    }
  }, []);

  /** SCAN lại từ đầu với pattern của ô tìm. */
  const rescan = (q: string = query) => {
    if (!dbIdRef.current) return;
    setKeys([]); setCursor(0);
    void loadKeys(dbIdRef.current, scanPattern(q));
  };

  const connect = async (pw: string = password) => {
    setConnecting(true);
    setOffline(false);
    setError("");
    try {
      const { id, tunnelId } = await redisConnectMaybeTunnel(conn, pw);
      dbIdRef.current = id;
      tunnelIdRef.current = tunnelId;
      setDbId(id);
      if (pw) sessionPasswords.set(conn.id, pw);
      // Lưu/xoá mật khẩu theo tick "Lưu mật khẩu" (khi nối từ modal nhập).
      if (remember && pw) void call("redis_save_password", { id: conn.id, password: pw }).catch(() => {});
      else if (!remember) void call("redis_forget_password", { id: conn.id }).catch(() => {});
      const [count, size] = await Promise.all([
        call<number>("redis_databases", { id }),
        call<number>("redis_dbsize", { id }),
      ]);
      setDbs(Array.from({ length: count }, (_, i) => i));
      setDbsize(size);
      log(t("redis.logConnected", { name: conn.name, desc: describe(conn) }));
      await loadKeys(id, "*");
    } catch (e) {
      const msg = errText(e);
      const secs = connectTimeoutSecs(e);
      const shown = secs != null ? t("redis.connectTimeout", { s: secs }) : msg;
      setError(shown);
      // Chỉ lỗi xác thực mới hỏi mật khẩu; lỗi mạng / tunnel / sai host / timeout → màn "chưa kết nối" có Thử lại + Sửa cấu hình
      // (trước đây mọi lỗi đều bật modal mật khẩu → tưởng nhầm là sai mật khẩu) + hỏi đóng tab như app SSH.
      if (isAuthError(msg)) setNeedPw(true);
      else {
        setNeedPw(false);
        setOffline(true);
        useWorkbench.getState().focusTab(tab.id);
        void confirmDialog({
          title: t("redis.connectFailTitle"),
          message: t("redis.connectFailClose", { name: conn.name, reason: shown }),
          confirmLabel: t("redis.closeTab"),
        }).then((ok) => { if (ok) useWorkbench.getState().closeTab(tab.id); });
      }
    } finally {
      setConnecting(false);
    }
  };

  // Tự kết nối khi mở: có mật khẩu lưu (RAM/keyring) hoặc đã chọn "Lưu mật khẩu" (kể cả không mật khẩu) → khỏi hỏi.
  useEffect(() => {
    if (autoTried.current || dbIdRef.current) return;
    autoTried.current = true;
    void (async () => {
      const ram = sessionPasswords.get(conn.id);
      if (ram !== undefined) { setPassword(ram); return void connect(ram); }
      const saved = await call<string | null>("redis_get_password", { id: conn.id }).catch(() => null);
      if (saved != null) { setPassword(saved); sessionPasswords.set(conn.id, saved); return void connect(saved); }
      // Mặc định (chưa bỏ tick "Lưu mật khẩu") → tự nối với mật khẩu rỗng, kể cả Redis không có mật khẩu.
      if (conn.savePw !== false) return void connect("");
      setNeedPw(true); // ĐÃ bỏ tick lưu → mở modal nhập mật khẩu
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchDb = async (n: number) => {
    if (!dbId) return;
    setDb(n);
    setSelected(null); setDetail(null); setInfo(null); setKeys([]); setCursor(0);
    try {
      setDbsize(await call<number>("redis_select", { id: dbId, db: n }));
      await loadKeys(dbId, scanned);
    } catch (e) {
      setError(errText(e));
    }
  };

  const openKey = async (k: string) => {
    if (!dbId) return;
    const my = ++openSeq.current;
    setSelected(k);
    setEditValue(null);
    setInfo(null);
    setLoadingKey(true);
    setError("");
    try {
      const d = await call<KeyDetail>("redis_key", { id: dbId, key: k });
      if (my === openSeq.current) setDetail(d);
    } catch (e) {
      if (my !== openSeq.current) return;
      setDetail(null);
      setError(errText(e));
    } finally {
      if (my === openSeq.current) setLoadingKey(false);
    }
  };

  const del = async (key: string | null = selected) => {
    if (!dbId || !key) return;
    try {
      const n = await call<number>("redis_del", { id: dbId, keys: [key] });
      log(t("redis.logDeleted", { selected: key, n }));
      setKeys((ks) => ks.filter((k) => k !== key));
      setMeta((m) => { if (!m.has(key)) return m; const x = new Map(m); x.delete(key); return x; });
      if (key === selected) { setSelected(null); setDetail(null); }
      setDbsize((s) => (s === null ? s : Math.max(0, s - n)));
    } catch (e) {
      setError(errText(e));
    }
  };

  const isProd = conn.env === "prod";
  /** Hỏi rồi xoá key (cùng câu hỏi với nút xoá ở khung giá trị) — dùng cho phím Delete trên danh sách key. */
  const confirmDel = (key: string) => void confirmDialog({
    message: (isProd ? tr("redis.thisIsAProdConnection") : "") + tr("redis.permanentlyDeleteKey") + " " + key + "?",
    confirmLabel: tr("redis.deleteKey"),
  }).then((ok) => ok && void del(key));

  keyRowApi.current = { toggle: toggleFolder, open: (k) => void openKey(k), remove: confirmDel };

  /** Đặt TTL (giây) hoặc bỏ hết hạn (null). PROD hỏi trước. */
  const setTtl = async (secs: number | null): Promise<boolean> => {
    if (!dbId || !detail) return false;
    const key = detail.key;
    if (isProd && !(await confirmDialog({ message: tr("redis.thisIsAProdConnection") + tr("redis.confirmTtl", { key }), confirmLabel: tr("redis.setTtl"), icon: <Clock /> }))) return false;
    try {
      const r = await call<number>("redis_cmd", { id: dbId, args: secs === null ? ["PERSIST", key] : ["EXPIRE", key, String(secs)] });
      if (secs !== null && !r) throw new Error(tr("redis.keyMissing"));
      const ttl = secs ?? -1;
      setDetail((d) => (d && d.key === key ? { ...d, ttl } : d));
      setMeta((m) => { const cur = m.get(key); if (!cur) return m; const n = new Map(m); n.set(key, { ...cur, ttl: ttl < 0 ? -1 : ttl * 1000 }); return n; });
      log(t("redis.logTtl", { key, ttl: fmtTtl(ttl) }));
      return true;
    } catch (e) {
      setError(errText(e));
      return false;
    }
  };

  /** Thêm key mới — không ghi đè key đã có. */
  const addKey = async (k: NewKey) => {
    if (!dbId) return;
    const key = k.key;
    if (isProd && !(await confirmDialog({ message: tr("redis.thisIsAProdConnection") + tr("redis.confirmAdd", { key }), confirmLabel: tr("redis.addKey"), icon: <Plus /> }))) return;
    if (await call<number>("redis_cmd", { id: dbId, args: ["EXISTS", key] })) throw new Error(tr("redis.keyExists"));
    const args = {
      string: ["SET", key, k.value],
      hash: ["HSET", key, k.field, k.value],
      list: ["RPUSH", key, k.value],
      set: ["SADD", key, k.value],
      zset: ["ZADD", key, String(Number(k.score)), k.value],
    }[k.kind];
    await call("redis_cmd", { id: dbId, args });
    const secs = k.ttl.trim() ? parseTtl(k.ttl) : null;
    if (secs) await call("redis_cmd", { id: dbId, args: ["EXPIRE", key, String(secs)] });
    setKeys((ks) => [key, ...ks.filter((x) => x !== key)]);
    setMeta((m) => new Map(m).set(key, { kind: k.kind, ttl: secs ? secs * 1000 : -1 }));
    setDbsize((s) => (s === null ? s : s + 1));
    log(t("redis.logAdded", { key, kind: k.kind }));
    void openKey(key);
  };

  /** Giá trị JSON (string là JSON, hoặc RedisJSON) → Cây / Đẹp / Gốc (nhớ lựa chọn). */
  const [jsonMode, setJsonModeState] = useState<JsonMode>(() => {
    const v = localStorage.getItem("redis.jsonMode");
    return v === "pretty" || v === "raw" ? v : "tree";
  });
  const setJsonMode = (m: JsonMode) => { localStorage.setItem("redis.jsonMode", m); setJsonModeState(m); };
  const isRedisJson = detail?.kind === "ReJSON-RL";
  const json = useMemo(() => (detail?.kind === "string" || detail?.kind === "ReJSON-RL" ? parseJsonValue(detail.text) : undefined), [detail]);
  const isJson = json !== undefined;
  /** Bản gốc lưu dạng gọn (một dòng) → khi lưu thu gọn lại, không đổi định dạng dữ liệu vì đã sửa ở dạng đẹp. */
  const compactJson = isJson && !(detail?.text ?? "").includes("\n");
  const editJson = editValue !== null ? parseJsonValue(editValue) : undefined;
  const startEdit = () => setEditValue(isJson && jsonMode !== "raw" ? JSON.stringify(json, null, 2) : detail?.text ?? "");

  const onValueMenu = useCallback((path: string, value: unknown, e: RMouseEvent) => {
    setMenu({
      x: e.clientX, y: e.clientY,
      items: [
        { id: "cv", label: tr("redis.copyValueMenu"), icon: <Copy />, action: () => void copyText(typeof value === "string" ? value : JSON.stringify(value, null, 2)) },
        { id: "cp", label: tr("redis.copyPath"), icon: <Braces />, disabled: !path, action: () => void copyText(path) },
      ],
    });
  }, [tr]);

  const saveValue = async () => {
    if (!dbId || !detail || editValue === null) return;
    const parsed = compactJson ? parseJsonValue(editValue) : undefined;
    const value = parsed !== undefined ? JSON.stringify(parsed) : editValue;
    try {
      await call("redis_set_string", { id: dbId, key: detail.key, value });
      setDetail({ ...detail, text: value, size: new Blob([value]).size });
      setEditValue(null);
      log(t("redis.logSaved", { key: detail.key }));
    } catch (e) {
      setError(errText(e));
    }
  };

  const showInfo = async () => {
    if (!dbId) return;
    if (info !== null) return setInfo(null);
    try {
      setInfo(await call<string>("redis_info", { id: dbId }));
      setSelected(null); setDetail(null);
    } catch (e) {
      setError(errText(e));
    }
  };

  const disconnect = () => {
    if (dbIdRef.current) void call("redis_disconnect", { id: dbIdRef.current }).catch(() => {});
    if (tunnelIdRef.current) void invoke("ssh_tunnel_close", { id: tunnelIdRef.current }).catch(() => {});
    dbIdRef.current = null; tunnelIdRef.current = null; setDbId(null); setDetail(null); setKeys([]); setMeta(new Map());
    setError(""); setOffline(true);
  };

  const openMoreMenu = (e: RMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({
      x: r.right - 200, y: r.bottom + 2,
      items: [
        { id: "rescan", label: tr("redis.rescan"), icon: <RefreshCw />, action: () => rescan() },
        { id: "view", label: treeView ? tr("redis.showFlatList") : tr("redis.showTree"), icon: treeView ? <List /> : <FolderTree />, action: () => toggleTreeView() },
        { id: "s1", sep: true },
        { id: "disc", label: tr("redis.disconnect"), icon: <Unplug />, action: disconnect },
      ],
    });
  };
  const toggleTreeView = () => { const v = !treeView; setTreeView(v); localStorage.setItem("redis.treeView", v ? "1" : "0"); };

  if (!dbId) {
    const connectingScreen = (
      <div className="view">
        <Loading variant="wait" label={<><div>{tr("redis.connectingTo")} <b>{conn.name}</b>…</div><div className="muted small">Redis · {describe(conn)}</div></>} />
      </div>
    );
    if (!connecting && !needPw && offline) return (
      <div className="view">
        <div className="empty redis-offline">
          <Unplug />
          <div><b>{conn.name}</b> — {tr("redis.notConnected")}</div>
          <div className="muted small">Redis · {describe(conn)}</div>
          {error && <div className="error-box pre">{error}</div>}
          <div className="toolbar">
            <button onClick={() => useWorkbench.getState().closeTab(tab.id)}><X />{tr("redis.closeTab")}</button>
            <button onClick={() => openForm(conn.id)}><Pencil />{tr("redis.editConfig")}</button>
            <button className="primary" autoFocus onClick={() => void connect()}><Plug />{tr("redis.connect")}</button>
          </div>
        </div>
      </div>
    );
    if (connecting || !needPw) return connectingScreen;
    return (
      <>
        {connectingScreen}
        <Modal title={<><KeyRound /> {tr("redis.enterPassword")}</>} width={480} onClose={() => useWorkbench.getState().closeTab(tab.id)}>
          <div className="form account-form">
            <div className="muted small">{conn.name} — Redis · {describe(conn)}</div>
            <label>{tr("redis.password")}
              <input type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && !connecting) void connect(); }} placeholder={tr("redis.leaveEmptyIfNotNeeded")} />
            </label>
            <label className="check">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              {tr("redis.savePassword")}
            </label>
            {error && <div className="error-box">{error}</div>}
            <div className="toolbar">
              <button onClick={() => openForm(conn.id)}><Pencil />{tr("redis.editConfig")}</button>
              <span className="grow" />
              <button onClick={() => useWorkbench.getState().closeTab(tab.id)}><X />{tr("redis.cancel")}</button>
              <button className="primary" disabled={connecting} onClick={() => connect()}><Plug /><Swap on={connecting} a={tr("redis.connecting")} b={tr("redis.connect")} /></button>
            </div>
          </div>
        </Modal>
      </>
    );
  }

  const kind = detail?.kind ?? "";
  const canEdit = kind === "string";
  const searchDirty = scanPattern(query) !== scanned;

  return (
    <div className="view">
      <div className="toolbar rtoolbar">
        <Picker width={130}
          title={tr("redis.pickDatabase")}
          label={<span className="ellipsis">db{db} <span className="muted small">{dbsize ?? "…"}</span></span>}
          items={dbs.map((n) => ({ id: String(n), label: `db${n}`, selected: n === db }))}
          onPick={(id) => void switchDb(Number(id))}
        />
        <label className="rsearch grow">
          <Search />
          <input
            className="mono"
            value={query}
            placeholder={tr("redis.searchKeys")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") rescan();
              else if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); }
            }}
            spellCheck={false}
          />
          {query && (
            <button type="button" className="icon-btn rsearch-clear" title={tr("redis.clearSearch")} aria-label={tr("redis.clearSearch")}
              onClick={(e) => { e.preventDefault(); setQuery(""); }}><X /></button>
          )}
          <span className="rsearch-hint">{searchDirty ? tr("redis.searchHintEnter", { pattern: scanPattern(query) }) : tr("redis.searchHint")}</span>
        </label>
        <button className={`rtool ${info !== null ? "on" : ""}`} title={tr("redis.serverInfo")} aria-label={tr("redis.serverInfo")} onClick={() => void showInfo()}><Info /></button>
        <button className="rtool" title={tr("redis.addKey")} aria-label={tr("redis.addKey")} onClick={() => setAdding(true)}><Plus /></button>
        <button className="rtool" title={tr("redis.more")} aria-label={tr("redis.more")} onClick={openMoreMenu}><MoreHorizontal /></button>
      </div>

      {error && <div className="error-box pre">{error}</div>}

      <div className="split rsplit">
        <div className="pane rkeys" style={{ width: keysW, flex: "0 0 auto" }}>
          <div className="pane-title rchips" role="toolbar" aria-label={tr("redis.typeFilter")}>
            <div className="rchip-list">
              <button className={`rchip ${!typeFilter ? "on" : ""}`} aria-pressed={!typeFilter} onClick={() => setTypeFilter("")}>{tr("redis.allTypes")}</button>
              {kinds.map((k) => (
                <button key={k} className={`rchip k-${k} ${typeFilter === k ? "on" : ""}`} aria-pressed={typeFilter === k} onClick={() => setTypeFilter(typeFilter === k ? "" : k)}>
                  <span className="rchip-dot" />{k}
                </button>
              ))}
            </div>
            <button
              className="icon-btn"
              title={treeView ? tr("redis.treeViewFoldByClickFor") : tr("redis.flatListClickForTree")}
              onClick={toggleTreeView}
            >{treeView ? <FolderTree /> : <List />}</button>
          </div>
          <div
            className="rkey-list"
            onKeyDown={(e) => {
              // ↑/↓ chỉ chuyển focus; tới key (không phải folder) thì mở key đó — không bật/tắt folder khi đi qua.
              const before = document.activeElement;
              if (!listNav(e, { row: ".rkey" }) || document.activeElement === before) return;
              const k = (document.activeElement as HTMLElement | null)?.dataset.key;
              if (k) keyRowApi.current.open(k);
            }}
          >
            {treeView
              ? rows.map((row) => {
                  const m = row.kind === "leaf" ? meta.get(row.full!) : undefined;
                  return (
                    <TreeKeyRow
                      key={`${row.kind}:${row.path}`}
                      row={row}
                      isOpen={row.kind === "folder" && isFolderOpen(row.path)}
                      on={row.kind === "leaf" && row.full === selected}
                      kind={m?.kind}
                      ttl={m?.ttl}
                      hl={hlq}
                      api={keyRowApi}
                    />
                  );
                })
              : visibleKeys.map((k) => {
                  const m = meta.get(k);
                  return <FlatKeyRow key={k} k={k} on={k === selected} kind={m?.kind} ttl={m?.ttl} hl={hlq} api={keyRowApi} />;
                })}
            {loadingKeys && (keys.length ? <Loading variant="row" /> : <Skeleton kind="tree" rows={12} />)}
            {!keys.length && !loadingKeys && (
              <Empty size="sm" icon={<KeyRound />}
                title={tr("redis.noKeysMatchPattern", { pattern: scanned })}
                hint={<>{tr("redis.noKeysHint")} <span className="muted">(db{db} · {dbsize ?? "…"} {tr("redis.keys")})</span></>}
                action={scanned !== "*" && (
                  <button onClick={() => { setQuery(""); rescan(""); }}>
                    <Search />{tr("redis.showAllKeys")}
                  </button>
                )}
              />
            )}
            {keys.length > 0 && !visibleKeys.length && !loadingKeys && (
              <div className="muted small pad rkey-empty">
                <div>{tr("redis.noLoadedMatch")}</div>
                {matcher && <button className="rkey-empty-btn" onClick={() => rescan()}><Search />{tr("redis.scanServerFor", { pattern: scanPattern(query) })}</button>}
              </div>
            )}
          </div>
          <div className="rkeys-foot">
            <span className="ellipsis">
              {tr("redis.scannedOf", { n: keys.length, total: dbsize ?? "…" })}
              {filtering && ` · ${tr("redis.shownN", { n: visibleKeys.length })}`}
            </span>
            {!loadingKeys && cursor !== 0 && (
              <button className="link-btn" onClick={() => void loadKeys(dbId, scanned, cursor)}><ChevronsDown />{tr("redis.loadMore")}</button>
            )}
          </div>
        </div>
        <Splitter axis="x" live="prev" min={200} max={640} onResize={(d) => setKeysW((w) => w + d)} onReset={() => setKeysW(320)} />

        <div className="pane rvalue">
          {info !== null ? (
            <>
              <div className="pane-title">
                <span className="grow">{tr("redis.serverInfo")}</span>
                <button className="icon-btn" title={tr("redis.close")} onClick={() => setInfo(null)}><X /></button>
              </div>
              <pre className="io mono rinfo">{info}</pre>
            </>
          ) : loadingKey && !detail ? (
            <Skeleton kind="text" rows={10} label={tr("redis.reading")} />
          ) : !detail ? (
            <div className="rvalue-empty muted">{tr("redis.pickAKeyOnTheLeft")}</div>
          ) : (
            <>
              <div className="rvhead">
                <div className="rvhead-row">
                  <span className={`rtype k-${kindKey(kind)}`}>{kindKey(kind)}</span>
                  <span className="rvkey mono ellipsis" title={detail.key}>{detail.key}</span>
                  <button className="icon-btn" title={tr("redis.copyKeyName")} onClick={() => void copyText(detail.key)}><Copy /></button>
                  <span className="grow" />
                  <button title={tr("redis.reload")} aria-label={tr("redis.reload")} disabled={loadingKey} onClick={() => void openKey(detail.key)}><RefreshCw /></button>
                  <button className="danger" onClick={() => confirmDel(detail.key)}><Trash2 />{tr("redis.delete")}</button>
                </div>
                <div className="rvhead-row small">
                  <TtlEditor key={detail.key} ttl={detail.ttl} onSet={setTtl} />
                  <span className="muted">{kind === "string" || isRedisJson ? fmtBytes(detail.size) : `${detail.size} ${tr("redis.elements")}`}</span>
                  {detail.mem != null && <span className="muted" title={tr("redis.memoryUsageHint")}>{tr("redis.inMemory", { size: fmtBytes(detail.mem) })}</span>}
                  {isJson && <span className="badge">JSON</span>}
                  <span className="rvhead-actions">
                  {editValue === null ? (
                    <>
                      {isJson && (
                        <div className="ax-seg" role="group" aria-label={tr("redis.jsonViewMode")}>
                          <button className={jsonMode === "tree" ? "on" : ""} onClick={() => setJsonMode("tree")}><ListTree />{tr("redis.viewTree")}</button>
                          <button className={jsonMode === "pretty" ? "on" : ""} onClick={() => setJsonMode("pretty")}><Braces />{tr("redis.viewPretty")}</button>
                          <button className={jsonMode === "raw" ? "on" : ""} onClick={() => setJsonMode("raw")}><Code />{tr("redis.showRaw")}</button>
                        </div>
                      )}
                      {(kind === "string" || isRedisJson) && (
                        <button onClick={() => void copyText(isJson && jsonMode !== "raw" ? JSON.stringify(json, null, 2) : detail.text ?? "")}><Copy />{tr("redis.copyValue")}</button>
                      )}
                      {canEdit && <button className="primary" onClick={startEdit}><Pencil />{tr("redis.edit")}</button>}
                    </>
                  ) : (
                    <>
                      {isJson && editJson === undefined && <span className="small rjson-bad"><TriangleAlert /> {tr("redis.invalidJson")}</span>}
                      {compactJson && editJson !== undefined && <span className="muted">{tr("redis.savedCompactHint")}</span>}
                      {isProd && <span className="muted">{tr("redis.prodConnectionDoubleCheckBeforeSaving")}</span>}
                      {editJson !== undefined && <button onClick={() => setEditValue(JSON.stringify(editJson, null, 2))}><WandSparkles />{tr("redis.formatJson")}</button>}
                      {editJson !== undefined && <button onClick={() => setEditValue(JSON.stringify(editJson))}><Minimize2 />{tr("redis.minifyJson")}</button>}
                      <button onClick={() => setEditValue(null)}><X />{tr("redis.cancel")}</button>
                      <button className="primary" onClick={() => void saveValue()}><Save />{tr("redis.saveSetKeepTtl")}</button>
                    </>
                  )}
                  </span>
                </div>
              </div>

              {kind === "string" || isRedisJson ? (
                editValue === null && isJson && jsonMode === "tree" ? (
                  <JsonTree value={json} openDepth={2} onValueMenu={onValueMenu} className="rjson" />
                ) : editValue === null && isJson && jsonMode === "pretty" ? (
                  <JsonView value={json} className="io rjson" />
                ) : (
                  <textarea
                    className="io mono rvalue-text"
                    readOnly={editValue === null}
                    value={editValue ?? detail.text ?? ""}
                    onChange={(e) => setEditValue(e.target.value)}
                    spellCheck={false}
                  />
                )
              ) : detail.rows.length ? (
                <DetailGrid columns={detail.columns} rows={detail.rows} />
              ) : detail.text ? (
                <pre className="io mono">{detail.text}</pre>
              ) : (
                <div className="rvalue-empty muted">{tr("redis.noData")}</div>
              )}
            </>
          )}
        </div>
      </div>
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
      {adding && <AddKeyModal prefix={selected?.includes(":") ? selected.slice(0, selected.lastIndexOf(":") + 1) : ""} onClose={() => setAdding(false)} onAdd={addKey} />}
    </div>
  );
}

function TabView({ tab }: { tab: Tab }) {
  return <Session tab={tab} />;
}

const redisApp: AppModule = {
  View: () => (
    <>
      <TabbedLayout
        appId="redis"
        Sidebar={Sidebar}
        TabView={TabView}
        empty={
          <Welcome
            app="redis"
            subtitle={t("redis.browseKeysViewValuesDeleteKeys")}
            actions={<button className="primary" onClick={() => openForm()}><Plus /> {t("redis.newConnection")}</button>}
          />
        }
      />
      <ConnFormHost />
    </>
  ),
  commands: () => [
    { id: "redis.new", group: "Redis", title: t("redis.newRedisConnection2"), run: () => openForm() },
    ...useConns.getState().conns.map((c) => ({
      id: `redis.open.${c.id}`,
      group: "Redis",
      title: `${t("redis.openRedisConnection")} ${c.name}`,
      run: () => openSession(c),
    })),
  ],
};

export default redisApp;
