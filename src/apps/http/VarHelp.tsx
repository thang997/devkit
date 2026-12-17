import { useState } from "react";
import { CircleHelp } from "lucide-react";
import { Modal } from "../../shell/Modal";
import { useT, type TKey } from "../../store/lang";

/** Một dòng bảng nhớ: mã (giữ nguyên, không dịch) + giải thích (khoá dịch). */
type Row = [code: string, note: TKey];

const SECTIONS: { title: TKey; rows: Row[] }[] = [
  {
    title: "http.vhUse",
    rows: [
      ["{{token}}", "http.vhUseVar"],
      ["{{token}}", "http.vhColorOk"],
      ["{{token}}", "http.vhColorEmpty"],
      ["{{token}}", "http.vhColorBad"],
    ],
  },
  {
    title: "http.vhDynamic",
    rows: [
      ["{{$guid}}", "http.vhGuid"],
      ["{{$timestamp}}", "http.vhTimestamp"],
      ["{{$isoTimestamp}}", "http.vhIso"],
      ["{{$randomInt}}", "http.vhRandomInt"],
    ],
  },
  {
    title: "http.vhWhere",
    rows: [
      ["🔑", "http.vhWhereGlobal"],
      ["Folder", "http.vhWhereFolder"],
      ["Environment", "http.vhWhereEnv"],
      ["Vars", "http.vhWhereVarsTab"],
      ["folder › env › 🔑 › $", "http.vhOrder"],
    ],
  },
  {
    title: "http.vhScript",
    rows: [
      ['setFolderVar("token", json.accessToken)', "http.vhSetFolder"],
      ['setGlobalVar("token", json.accessToken)', "http.vhSetGlobal"],
      ['setVar("token", json.accessToken)', "http.vhSetVar"],
      ['pm.environment.set("token", json.accessToken)', "http.vhSetEnv"],
      ['getVar("token")', "http.vhGetVar"],
      ['pm.variables.replaceIn("{{$guid}}")', "http.vhJsGuid"],
      ["Math.floor(Date.now() / 1000)", "http.vhJsTs"],
    ],
  },
  {
    title: "http.vhResp",
    rows: [
      ["json.accessToken", "http.vhJson"],
      ["resp.status", "http.vhStatus"],
      ['resp.headers["x-request-id"]', "http.vhHeader"],
      ["resp.body", "http.vhBody"],
    ],
  },
  {
    title: "http.vhPath",
    rows: [
      ["data.token", "http.vhPathDot"],
      ["items[0].id", "http.vhPathIndex"],
      ["items[-1].id", "http.vhPathLast"],
      ['data["full name"]', "http.vhPathQuoted"],
    ],
  },
];

/** Màu mẫu cho bốn dòng đầu (khớp tô màu thật của VarField). */
const SAMPLE_CLASS = ["", "varf-var ok", "varf-var ok blank", "varf-var bad"];

/** Bảng nhớ biến của HTTP: cú pháp, biến tự sinh, nơi đặt biến, hàm script, đọc response, đường dẫn JSON. */
export function VarHelpModal({ onClose }: { onClose: () => void }) {
  const tr = useT();
  return (
    <Modal title={<><CircleHelp /> {tr("http.vhTitle")}</>} width={880} onClose={onClose}>
      <div className="key-grid var-help">
        {SECTIONS.map((s, si) => (
          <section key={s.title}>
            <h4>{tr(s.title)}</h4>
            {s.rows.map(([code, note], i) => (
              <div className="row" key={note}>
                <code className={`mono ${si === 0 ? SAMPLE_CLASS[i] : ""}`}>{code}</code>
                <span className="vh-note">{tr(note)}</span>
              </div>
            ))}
          </section>
        ))}
      </div>
    </Modal>
  );
}

/** Nút "?" mở bảng nhớ. `label` = hiện kèm chữ (dùng trong tab Vars / Script), không có = nút icon. */
export function VarHelpButton({ label }: { label?: boolean }) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      {label
        ? <button className="link vh-link" onClick={() => setOpen(true)}><CircleHelp />{tr("http.vhTitle")}</button>
        : <button className="icon-btn" title={tr("http.vhTitle")} onClick={() => setOpen(true)}><CircleHelp /></button>}
      {open && <VarHelpModal onClose={() => setOpen(false)} />}
    </>
  );
}
