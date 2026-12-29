import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { useState } from "react";
import { FileCode, FilePlus, FolderPlus, Network, RefreshCw, Trash2 } from "lucide-react";
import { Picker } from "../../shell/Picker";
import { Spinner } from "../../shell/Loading";
import { useT } from "../../store/lang";
import { errText, httpErrText } from "./api";
import { grpcShape, type GrpcOpts, type GrpcServiceInfo } from "./protocols";

/** Danh sách dịch vụ đã đọc trong phiên, theo nguồn (URL khi dùng reflection / bộ file .proto). */
const describeCache = new Map<string, GrpcServiceInfo[]>();
export const grpcSourceKey = (url: string, o: GrpcOpts) => (o.protoFiles.length ? `proto:${o.protoFiles.join(";")}|${o.importPaths.join(";")}` : `refl:${url.trim()}`);
export const cachedServices = (key: string) => describeCache.get(key) ?? null;

/** Tham số `target` gửi Rust (đã thay biến ở URL / metadata). */
export interface GrpcTarget { url: string; insecure: boolean; headers: [string, string][]; protoFiles: string[]; importPaths: string[]; timeoutSecs: number | null }

export async function describeGrpc(key: string, target: GrpcTarget): Promise<GrpcServiceInfo[]> {
  const s = await invoke<GrpcServiceInfo[]>("grpc_describe", { target });
  describeCache.set(key, s);
  return s;
}

const baseName = (p: string) => p.split(/[/\\]/).pop() || p;

/** Hàng chọn phương thức ở tab Tin nhắn: Picker theo dịch vụ + Nạp lại + chèn JSON mẫu. */
export function GrpcMethodBar({ o, onChange, services, loading, onLoad }: {
  o: GrpcOpts; onChange: (p: Partial<GrpcOpts>) => void;
  services: GrpcServiceInfo[] | null; loading: boolean;
  onLoad: () => void;
}) {
  const tr = useT();
  const items = (services ?? []).flatMap((s) => s.methods.map((m) => ({ id: m.path, label: m.name, group: s.name, hint: grpcShape(m), selected: m.path === o.method })));
  const cur = services?.flatMap((s) => s.methods).find((m) => m.path === o.method);
  const label = o.method ? (cur ? `${cur.path.split("/")[0].split(".").pop()}/${cur.name}` : o.method) : tr("http.grpcPickMethod");
  return (
    <div className="mq-target">
      <span className="muted small">{tr("http.grpcMethod")}</span>
      <Picker
        label={label}
        width={320}
        items={items.length ? items : [{ id: "", label: services ? tr("http.grpcNoServices") : tr("http.grpcLoadFirst"), disabled: true }]}
        onPick={(id) => id && onChange({ method: id })}
        onOpen={() => { if (!services && !loading) onLoad(); }}
        filterPlaceholder={tr("http.grpcFilterMethods")}
        title={o.method || undefined}
      />
      {cur && <span className="muted small grpc-shape">{grpcShape(cur)} · {cur.input.split(".").pop()} → {cur.output.split(".").pop()}</span>}
      <span className="grow" />
      <span className="muted small grpc-src" title={o.protoFiles.join("\n") || undefined}>
        {o.protoFiles.length ? <><FileCode /> {tr("http.grpcSrcProto", { n: o.protoFiles.length })}</> : <><Network /> {tr("http.grpcSrcReflection")}</>}
      </span>
      <button className="ghost-sm" aria-busy={loading} disabled={loading} onClick={onLoad} title={tr("http.grpcLoadTitle")}>
        {loading ? <Spinner /> : <RefreshCw />} {services ? tr("http.grpcReload") : tr("http.grpcLoad")}
      </button>
    </div>
  );
}

/** Tab Tuỳ chọn: nguồn mô tả dịch vụ (server reflection / file .proto + thư mục import). */
export function GrpcOptionsEditor({ o, onChange }: { o: GrpcOpts; onChange: (p: Partial<GrpcOpts>) => void }) {
  const tr = useT();
  const [err, setErr] = useState("");
  const addFiles = async () => {
    setErr("");
    try {
      const picked = await openDialog({ multiple: true, filters: [{ name: "Protocol Buffers", extensions: ["proto"] }] });
      const list = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      if (list.length) onChange({ protoFiles: [...new Set([...o.protoFiles, ...list])] });
    } catch (e) {
      setErr(httpErrText(errText(e)));
    }
  };
  const addDir = async () => {
    setErr("");
    try {
      const d = await openDialog({ directory: true });
      if (typeof d === "string" && !o.importPaths.includes(d)) onChange({ importPaths: [...o.importPaths, d] });
    } catch (e) {
      setErr(httpErrText(errText(e)));
    }
  };
  const useProto = o.protoFiles.length > 0;
  return (
    <div className="mq-opts">
      <div className="mq-sec">{tr("http.grpcSource")}</div>
      <span className="muted small">{tr("http.grpcSourceFrom")}</span>
      <div className="mq-cell">
        <div className="ax-seg" role="radiogroup">
          <button role="radio" aria-checked={!useProto} className={!useProto ? "on" : ""} onClick={() => useProto && onChange({ protoFiles: [] })}>{tr("http.grpcSrcReflection")}</button>
          <button role="radio" aria-checked={useProto} className={useProto ? "on" : ""} onClick={() => !useProto && void addFiles()}>{tr("http.grpcSrcProtoFiles")}</button>
        </div>
        <span className="muted small">{useProto ? tr("http.grpcProtoHint") : tr("http.grpcReflectionHint")}</span>
      </div>
      {useProto && (
        <>
          <span className="muted small">{tr("http.grpcProtoFiles")}</span>
          <div className="grpc-files">
            {o.protoFiles.map((f) => (
              <div key={f} className="grpc-file" title={f}>
                <FileCode /><span className="ellipsis">{baseName(f)}</span><span className="muted small ellipsis grpc-dir">{f.slice(0, f.length - baseName(f).length)}</span>
                <button className="icon-btn danger" title={tr("http.delete")} onClick={() => onChange({ protoFiles: o.protoFiles.filter((x) => x !== f) })}><Trash2 /></button>
              </div>
            ))}
            <button className="kv-add" onClick={() => void addFiles()}><FilePlus /> {tr("http.grpcAddProto")}</button>
          </div>
          <span className="muted small">{tr("http.grpcImportPaths")}</span>
          <div className="grpc-files">
            {o.importPaths.map((d) => (
              <div key={d} className="grpc-file" title={d}>
                <FolderPlus /><span className="ellipsis">{d}</span>
                <button className="icon-btn danger" title={tr("http.delete")} onClick={() => onChange({ importPaths: o.importPaths.filter((x) => x !== d) })}><Trash2 /></button>
              </div>
            ))}
            <button className="kv-add" onClick={() => void addDir()}><FolderPlus /> {tr("http.grpcAddImport")}</button>
          </div>
        </>
      )}
      {err && <span className="mq-err small mq-note">{err}</span>}
      <span className="muted small mq-note">{tr("http.grpcUrlHint")}</span>
    </div>
  );
}
