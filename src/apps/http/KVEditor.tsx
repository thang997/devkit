import { Plus, X } from "lucide-react";
import { useT } from "../../store/lang";
import type { Header } from "./api";
import { VarField } from "./VarField";

/* ── Trình soạn header (danh sách name/value bật-tắt) ── */

export function KVEditor({ rows, onChange, addLabel }: { rows: Header[]; onChange: (r: Header[]) => void; addLabel: string }) {
  const tr = useT();
  const set = (i: number, patch: Partial<Header>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div className="kv">
      {rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <input type="checkbox" checked={r.on} title={tr("http.onOff")} onChange={(e) => set(i, { on: e.target.checked })} />
          <VarField className="kv-k" value={r.name} placeholder={tr("http.name")} onChange={(v) => set(i, { name: v })} />
          <VarField className="kv-v" value={r.value} placeholder={tr("http.value")} onChange={(v) => set(i, { value: v })} />
          <button className="icon-btn danger" title={tr("http.delete")} onClick={() => onChange(rows.filter((_, j) => j !== i))}><X /></button>
        </div>
      ))}
      <button className="kv-add" onClick={() => onChange([...rows, { name: "", value: "", on: true }])}><Plus /> {addLabel}</button>
    </div>
  );
}
