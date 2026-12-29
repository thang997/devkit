import { memo, useEffect, useMemo, useRef, useState } from "react";
import { ContextMenu } from "../../shell/ContextMenu";
import { Splitter, useSplitSize } from "../../shell/Resizable";
import { useT } from "../../store/lang";
import { Skeleton } from "../../shell/Loading";
import { listNav } from "../../shell/listNav";
import { AlignJustify, ChevronDown, ChevronRight, Columns2, Copy, SlidersHorizontal, Space } from "lucide-react";
import type { Commit } from "./api";
import { pairSplit, parseDiff, type DiffFile, type DiffLine } from "./diffParse";
import { setDiffView, toggleIgnoreWs, useDiffView, useIgnoreWs } from "./diffPrefs";
export { parseDiff };

/**
 * Hiển thị diff dễ đọc (kiểu GitHub Desktop): tách output `git diff` / `git show` thành từng file,
 * mỗi dòng có cột số dòng CŨ | MỚI, dòng thêm/xoá tô màu cả hàng, header hunk gọn.
 * Hai kiểu xem (nhớ lại, dùng chung mọi tab): Gộp (một cột) / Hai cột (cũ trái, mới phải — `pairSplit`).
 * Commit: phần đầu là thông tin commit (tiêu đề, thân, tác giả, thời gian, hash), dưới là
 * danh sách file thay đổi (trạng thái A/M/D/R + số dòng +/−) và diff của file đang chọn.
 */

const MAX_LINES = 5000;

/** Đầu khung diff: tên file + số dòng +/− + MỘT nút tuỳ chọn (menu: Gộp / Hai cột, Bỏ qua khoảng trắng). */
export const DiffHead = memo(function DiffHead({ title, add, del }: { title: string; add?: number; del?: number }) {
  const tr = useT();
  const view = useDiffView();
  const ws = useIgnoreWs();
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** ContextMenu đóng ở mousedown → click ngay sau trên chính nút không mở lại. */
  const closedAt = useRef(0);
  const mark = (on: boolean) => (on ? "✓" : undefined);
  return (
    <div className="dv-fhead diff-head">
      <span className="mono ellipsis diff-head-title" title={title}>{title}</span>
      {add !== undefined && <span className="cv-counts small"><span className="cv-add">+{add}</span> <span className="cv-del">−{del ?? 0}</span></span>}
      <span className="grow" />
      <button
        className={`icon-btn${menu ? " on" : ""}`}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        title={tr("git.diffOptions")}
        aria-label={tr("git.diffOptions")}
        onClick={(e) => {
          if (menu || Date.now() - closedAt.current < 250) return;
          const r = e.currentTarget.getBoundingClientRect();
          setMenu({ x: r.right - 220, y: r.bottom + 4 });
        }}
      ><SlidersHorizontal /></button>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => { setMenu(null); closedAt.current = Date.now(); }}
          items={[
            { id: "unified", icon: <AlignJustify />, label: tr("git.diffUnified"), hint: mark(view === "unified"), action: () => setDiffView("unified") },
            { id: "split", icon: <Columns2 />, label: tr("git.diffSplit"), hint: mark(view === "split"), action: () => setDiffView("split") },
            { id: "s1", sep: true },
            { id: "ws", icon: <Space />, label: tr("git.ignoreWhitespace"), hint: mark(ws), action: toggleIgnoreWs },
          ]}
        />
      )}
    </div>
  );
});

/** Một nửa hàng của diff hai cột (trống = bên kia không có dòng tương ứng). */
function SplitHalf({ l, side, gw }: { l?: DiffLine; side: "o" | "n"; gw: string }) {
  if (!l) return <div className="dv-half dv-empty"><span className="dv-g" style={{ width: gw }} /><span className="dv-s" /><span className="dv-t" /></div>;
  return (
    <div className={`dv-half dv-${l.k}`}>
      <span className="dv-g" style={{ width: gw }}>{l[side] ?? ""}</span>
      <span className="dv-s">{l.k === "add" ? "+" : l.k === "del" ? "−" : " "}</span>
      <span className="dv-t">{l.t || " "}</span>
    </div>
  );
}

/** Thân diff của MỘT file: gutter số dòng cũ | mới, tô màu cả hàng (Gộp) hoặc hai cột cũ | mới (Hai cột). */
export const DiffBody = memo(function DiffBody({ file }: { file: DiffFile }) {
  const tr = useT();
  const view = useDiffView();
  const shown = useMemo(() => file.lines.slice(0, MAX_LINES), [file]);
  const rows = useMemo(() => (view === "split" ? pairSplit(shown) : null), [view, shown]);
  if (file.binary) return <div className="git-diff-empty muted">{tr("git.binaryFileNoPreview")}</div>;
  if (!file.lines.length) return <div className="git-diff-empty muted">{file.status === "R" ? tr("git.renamedOnly") : tr("git.noTextualDifference")}</div>;
  const maxNo = shown.reduce((m, l) => Math.max(m, l.o ?? 0, l.n ?? 0), 0);
  const gw = `${String(maxNo).length + 1}ch`;
  const more = file.lines.length > MAX_LINES && <div className="dv-l dv-note"><span className="dv-t">{tr("git.moreLinesDiffTooLarge", { p: file.lines.length - MAX_LINES })}</span></div>;
  if (rows) {
    return (
      <div className="dv mono">
        <div className="dv-split">
          {rows.map((r, i) =>
            r.k === "pair" ? (
              <div key={i} className="dv-sr">
                <SplitHalf l={r.l} side="o" gw={gw} />
                <SplitHalf l={r.r} side="n" gw={gw} />
              </div>
            ) : (
              <div key={i} className={`dv-sr dv-wide dv-${r.k}`}>
                {r.k === "hunk" && <span className="dv-g" style={{ width: gw }}>⋯</span>}
                <span className="dv-t">{r.t || " "}</span>
              </div>
            ),
          )}
          {more}
        </div>
      </div>
    );
  }
  return (
    <div className="dv mono">
      <div className="dv-inner">
        {shown.map((l, i) =>
          l.k === "hunk" ? (
            <div key={i} className="dv-l dv-hunk">
              <span className="dv-g" style={{ width: gw }}>⋯</span>
              <span className="dv-g" style={{ width: gw }}>⋯</span>
              <span className="dv-t">{l.t || " "}</span>
            </div>
          ) : (
            <div key={i} className={`dv-l dv-${l.k}`}>
              <span className="dv-g" style={{ width: gw }}>{l.o ?? ""}</span>
              <span className="dv-g" style={{ width: gw }}>{l.n ?? ""}</span>
              <span className="dv-s">{l.k === "add" ? "+" : l.k === "del" ? "−" : " "}</span>
              <span className="dv-t">{l.t || " "}</span>
            </div>
          ),
        )}
        {more}
      </div>
    </div>
  );
});

/** Diff một file đang thay đổi (working tree) kèm đầu khung `DiffHead`. `text` rỗng = đang nạp (chỉ hiện đầu khung + `loading`).
 *  Không phải diff chuẩn (lỗi / thông báo) → hiện chữ thô. */
export const FileDiff = memo(function FileDiff({ text, title, loading }: { text: string; title: string; loading?: React.ReactNode }) {
  const parsed = useMemo(() => parseDiff(text), [text]);
  const [add, del] = useMemo(() => [parsed.files.reduce((a, f) => a + f.add, 0), parsed.files.reduce((a, f) => a + f.del, 0)], [parsed]);
  const has = parsed.files.length > 0;
  return (
    <>
      <DiffHead title={title} add={has ? add : undefined} del={del} />
      {!text ? loading
        : !has ? <div className="dv mono"><div className="dv-raw">{text}</div></div>
        : parsed.files.length === 1 ? <DiffBody file={parsed.files[0]} />
        : (
          <div className="dv-multi">
            {parsed.files.map((f, i) => (
              <div key={i}>
                <div className="dv-fhead mono">{f.path}</div>
                <DiffBody file={f} />
              </div>
            ))}
          </div>
        )}
    </>
  );
});

const STATUS_KEY = { A: "git.statusAdded", M: "git.statusModified", D: "git.statusDeleted", R: "git.statusRenamed", C: "git.statusCopied" } as const;

/** Tách phần thông tin commit (`git show --format=fuller`): người viết, ngày, message. */
function parseHead(head: string[]) {
  const get = (k: string) => head.find((l) => l.startsWith(`${k}:`))?.slice(k.length + 1).trim() ?? "";
  const msg: string[] = [];
  let started = false;
  for (const l of head) {
    if (l.startsWith("    ")) { started = true; msg.push(l.slice(4)); }
    else if (started && l === "") msg.push("");
    else if (started) break; // tới phần --stat
  }
  while (msg.length && !msg[msg.length - 1].trim()) msg.pop();
  const subject = msg[0] ?? "";
  const body = msg.slice(1).join("\n").replace(/^\n+/, "");
  return { author: get("Author"), committer: get("Commit"), merge: get("Merge"), subject, body };
}

/** memo: gõ message commit / tiến trình ở RepoView không vẽ lại khung commit (danh sách file + diff). */
export const CommitView = memo(function CommitView({ text, commit, onCopy }: { text: string; commit: Commit; onCopy: (s: string) => void }) {
  const tr = useT();
  const { head, files } = useMemo(() => parseDiff(text), [text]);
  const info = useMemo(() => parseHead(head), [head]);
  const [sel, setSel] = useState(0);
  const [listW, setListW] = useSplitSize("git.commitFiles", 280, 160, 600);
  /** Phần thông tin commit thu gọn (mặc định) / mở rộng — nhớ lại lựa chọn. */
  const [open, setOpen] = useState(() => localStorage.getItem("git.commitHeadOpen") === "1");
  const toggle = () => setOpen((v) => { localStorage.setItem("git.commitHeadOpen", v ? "0" : "1"); return !v; });
  useEffect(() => setSel(0), [commit.hash]);
  const file = files[Math.min(sel, files.length - 1)];
  // Không parse được (lỗi git…) → hiện chữ thô.
  if (!files.length && !info.subject) return <div className="dv mono"><div className="dv-raw">{text}</div></div>;
  const date = new Date(commit.time * 1000);
  const authorName = info.author.replace(/\s*<.*>$/, "") || commit.author;
  const email = /<(.*)>/.exec(info.author)?.[1] ?? "";
  const committerName = info.committer.replace(/\s*<.*>$/, "");
  return (
    <div className="cv">
      <div className={`cv-head ${open ? "open" : ""}`}>
        <div
          className="cv-subject-row"
          role="button"
          tabIndex={0}
          aria-expanded={open}
          onClick={toggle}
          onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggle(); } }}
          title={open ? tr("git.collapseCommitInfo") : tr("git.expandCommitInfo")}
        >
          <span className="cv-caret">{open ? <ChevronDown /> : <ChevronRight />}</span>
          <span className={`cv-subject ${open ? "" : "ellipsis"}`}>{info.subject || commit.subject}</span>
          {!open && (
            <span className="cv-mini muted small">
              {info.body && <span className="cv-more" title={info.body}>…</span>}
              <span>{authorName}</span>
              <span title={date.toString()}>· {date.toLocaleString()}</span>
              <span className="mono">· {commit.short}</span>
              <span>· {files.length} {tr("git.files")}</span>
            </span>
          )}
        </div>
        {open && info.body && <div className="cv-body">{info.body}</div>}
        {open && <div className="cv-meta muted small">
          <span className="cv-avatar">{(authorName[0] ?? "?").toUpperCase()}</span>
          <b className="cv-author" title={email}>{authorName}</b>
          {committerName && committerName !== authorName && <span>· {tr("git.committedBy", { name: committerName })}</span>}
          <span title={date.toString()}>· {date.toLocaleString()}</span>
          <span
            className="mono cv-hash"
            role="button"
            tabIndex={0}
            title={tr("git.copyFullHash")}
            onClick={() => onCopy(commit.hash)}
            onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onCopy(commit.hash); } }}
          >· {commit.short} <Copy /></span>
          {info.merge && <span className="mono">· merge {info.merge}</span>}
          <span className="grow" />
          <span>{tr("git.filesChangedCount", { n: files.length })}</span>
        </div>}
      </div>
      {files.length ? (
        <div className="cv-split">
          <div className="cv-files" style={{ width: listW }} role="listbox" onKeyDown={(e) => listNav(e, { row: ".cv-file", select: true })}>
            {files.map((f, i) => <CvFileRow key={`${f.path}${i}`} f={f} i={i} on={i === sel} onSelect={setSel} />)}
          </div>
          <Splitter axis="x" live="prev" min={160} max={600} onResize={(d) => setListW((w) => w + d)} onReset={() => setListW(280)} />
          <div className="cv-diff">
            {file && (
              <>
                <DiffHead title={`${file.oldPath ? `${file.oldPath} → ` : ""}${file.path}`} />
                <DiffBody file={file} />
              </>
            )}
          </div>
        </div>
      ) : <div className="git-diff-empty muted">{tr("git.noTextualDifference")}</div>}
    </div>
  );
});

/** Khung chờ của CommitView — CÙNG bố cục (dòng tiêu đề thật · danh sách file trái cùng bề rộng đã nhớ · diff phải) để nạp xong không nhảy chỗ. */
export function CommitSkeleton({ commit }: { commit: Commit }) {
  const [listW, setListW] = useSplitSize("git.commitFiles", 280, 160, 600);
  return (
    <div className="cv">
      <div className="cv-head">
        <div className="cv-subject-row">
          <span className="cv-caret"><ChevronRight /></span>
          <span className="cv-subject ellipsis">{commit.subject}</span>
          <span className="cv-mini muted small"><span>{commit.author}</span><span className="mono">· {commit.short}</span></span>
        </div>
      </div>
      <div className="cv-split">
        <div className="cv-files" style={{ width: listW }}><Skeleton rows={8} /></div>
        <Splitter axis="x" live="prev" min={160} max={600} onResize={(d) => setListW((w) => w + d)} onReset={() => setListW(280)} />
        <div className="cv-diff"><Skeleton kind="text" rows={14} /></div>
      </div>
    </div>
  );
}

/** Một dòng file của commit: memo → đổi file đang chọn / kéo splitter chỉ vẽ lại dòng đổi. */
const CvFileRow = memo(function CvFileRow({ f, i, on, onSelect }: { f: DiffFile; i: number; on: boolean; onSelect: (i: number) => void }) {
  const tr = useT();
  const slash = f.path.lastIndexOf("/");
  return (
    <div
      className={`cv-file ${on ? "on" : ""}`}
      tabIndex={0}
      role="option"
      aria-selected={on}
      onClick={() => onSelect(i)}
      title={f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
    >
      <span className={`cv-st st-${f.status}`} title={tr(STATUS_KEY[f.status])}>{f.status}</span>
      <span className="grow ellipsis">
        <span className="cv-fname">{f.path.slice(slash + 1)}</span>
        {slash > 0 && <span className="muted small"> {f.path.slice(0, slash)}</span>}
      </span>
    </div>
  );
});
