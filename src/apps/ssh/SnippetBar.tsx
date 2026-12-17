import { memo, useRef, useState } from "react";
import { CornerDownLeft, Pencil, Play, Plus, Save, TextCursorInput, Trash2, X, Zap } from "lucide-react";
import { Modal } from "../../shell/Modal";
import { ContextMenu, type CtxItem } from "../../shell/ContextMenu";
import { confirmDialog } from "../../shell/confirm";
import { useT } from "../../store/lang";
import { uid } from "./hosts";
import { moveSnippet, removeSnippet, saveSnippet, snippetPayload, useSnippets, type Snippet } from "./snippets";
import type { TermControl } from "./Terminal";

/** Hành động của chip — ref ổn định để `SnipChip` (memo) không vẽ lại khi thanh đổi state. */
interface ChipApi {
  run: (s: Snippet, enter: boolean) => void;
  menu: (e: React.MouseEvent, s: Snippet) => void;
  drag: (id: string | null) => void;
  dragging: () => string | null;
}

const SnipChip = memo(function SnipChip({ s, api }: { s: Snippet; api: { current: ChipApi } }) {
  const tr = useT();
  return (
    <button
      className="ssh-snip"
      draggable
      title={`${s.cmd}\n${tr("ssh.snippetClickHint")}`}
      onClick={(e) => api.current.run(s, !e.shiftKey)}
      onContextMenu={(e) => api.current.menu(e, s)}
      onDragStart={(e) => { api.current.drag(s.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragEnd={() => api.current.drag(null)}
      onDragOver={(e) => { const d = api.current.dragging(); if (d && d !== s.id) { e.preventDefault(); e.currentTarget.classList.add("drop-before"); } }}
      onDragLeave={(e) => e.currentTarget.classList.remove("drop-before")}
      onDrop={(e) => { e.preventDefault(); e.currentTarget.classList.remove("drop-before"); const d = api.current.dragging(); if (d) moveSnippet(d, s.id); api.current.drag(null); }}
    >
      <span className="ellipsis">{s.label || s.cmd}</span>
    </button>
  );
});

/** Thanh lệnh nhanh dưới terminal: bấm chip = gửi lệnh + Enter; Shift+bấm = chỉ chèn (không Enter). Chuột phải = sửa / xoá. */
export function SnippetBar({ control }: { control: { current: TermControl | null } }) {
  const tr = useT();
  const list = useSnippets();
  const [edit, setEdit] = useState<Snippet | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: CtxItem[] } | null>(null);
  const dragRef = useRef<string | null>(null);
  const del = (s: Snippet) =>
    void confirmDialog({ message: tr("ssh.snippetDeleteConfirm", { name: s.label || s.cmd }) }).then((ok) => ok && removeSnippet(s.id));
  const api = useRef<ChipApi>(null as unknown as ChipApi);
  api.current = {
    run: (s, enter) => { control.current?.send(snippetPayload(s.cmd, enter)); },
    menu: (e, s) => {
      e.preventDefault();
      setMenu({ x: e.clientX, y: e.clientY, items: [
        { id: "run", icon: <Play />, label: tr("ssh.snippetRun"), action: () => api.current.run(s, true) },
        { id: "insert", icon: <TextCursorInput />, label: tr("ssh.snippetInsert"), action: () => api.current.run(s, false) },
        { id: "s0", sep: true },
        { id: "edit", icon: <Pencil />, label: tr("ssh.snippetEdit"), action: () => setEdit(s) },
        { id: "del", icon: <Trash2 />, label: tr("ssh.delete"), danger: true, action: () => del(s) },
      ] });
    },
    drag: (id) => { dragRef.current = id; },
    dragging: () => dragRef.current,
  };
  return (
    <div className="ssh-snips" role="toolbar" aria-label={tr("ssh.snippets")}>
      <span className="ssh-snips-label"><Zap />{tr("ssh.snippets")}</span>
      {list.map((s) => <SnipChip key={s.id} s={s} api={api} />)}
      {list.length === 0 ? (
        <button className="ssh-snip add" onClick={() => setEdit({ id: uid("sn"), label: "", cmd: "" })}><Plus />{tr("ssh.snippetAdd")}</button>
      ) : (
        <button className="icon-btn" title={tr("ssh.snippetAdd")} aria-label={tr("ssh.snippetAdd")} onClick={() => setEdit({ id: uid("sn"), label: "", cmd: "" })}><Plus /></button>
      )}
      {edit && <SnippetModal snippet={edit} isNew={!list.some((x) => x.id === edit.id)} onClose={() => setEdit(null)} onDelete={() => { const s = edit; setEdit(null); del(s); }} />}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={menu.items} onClose={() => setMenu(null)} />}
    </div>
  );
}

function SnippetModal({ snippet, isNew, onClose, onDelete }: { snippet: Snippet; isNew: boolean; onClose: () => void; onDelete: () => void }) {
  const tr = useT();
  const [label, setLabel] = useState(snippet.label);
  const [cmd, setCmd] = useState(snippet.cmd);
  const save = () => {
    if (!cmd.trim()) return;
    saveSnippet({ ...snippet, label: label.trim(), cmd: cmd.replace(/\s+$/, "") });
    onClose();
  };
  return (
    <Modal title={<><Zap /> {isNew ? tr("ssh.snippetAdd") : tr("ssh.snippetEdit")}</>} width={520} onClose={onClose}>
      <div className="form account-form">
        <label>{tr("ssh.snippetCommand")}
          <textarea
            autoFocus
            className="mono ssh-snip-cmd"
            rows={3}
            value={cmd}
            spellCheck={false}
            placeholder="docker ps"
            onChange={(e) => setCmd(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save(); } }}
          />
        </label>
        <label>{tr("ssh.snippetLabel")}
          <input value={label} placeholder={tr("ssh.snippetLabelPh")} onChange={(e) => setLabel(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") save(); }} />
        </label>
        <div className="muted small"><CornerDownLeft /> {tr("ssh.snippetClickHint")}</div>
        <div className="toolbar">
          <span className="grow" />
          {!isNew && <button className="danger" onClick={onDelete}><Trash2 />{tr("ssh.delete")}</button>}
          <button onClick={onClose}><X />{tr("ssh.cancel")}</button>
          <button className="primary" disabled={!cmd.trim()} onClick={save}><Save />{tr("ssh.save")}</button>
        </div>
      </div>
    </Modal>
  );
}
