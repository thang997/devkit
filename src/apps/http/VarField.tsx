import { createContext, useContext, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useT } from "../../store/lang";

/** Giá trị + nguồn của một biến (thư mục nào / biến chung / tự sinh). null = chưa khai báo. */
export interface VarInfo { value: string; source: string }
export type VarLookup = (name: string) => VarInfo | null;

/** Tab request cung cấp hàm tra biến (biến chung + biến các thư mục chứa request + biến động). */
export const VarsCtx = createContext<VarLookup>(() => null);

const VAR_RE = /\{\{\s*([\w.$-]+)\s*\}\}/g;

/** Thuộc tính chữ / khung cần chép từ ô nhập sang lớp tô màu để chữ trùng khít từng pixel. */
const COPY = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "lineHeight", "letterSpacing", "textIndent", "tabSize",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
] as const;

/**
 * Ô nhập / textarea tô màu `{{biến}}` kiểu Postman: biến đã khai báo màu xanh lá, rê chuột vào hiện giá trị + nguồn;
 * chưa khai báo màu đỏ, không hiện gì. Cách làm: lớp chữ tô màu (`.varf-back`, pointer-events none) nằm ĐÈ lên ô nhập,
 * chữ thật của ô nhập trong suốt (con trỏ + vùng chọn vẫn của ô nhập), cuộn đồng bộ. Không có `{{` → ô nhập thường.
 * `className` đặt cho khung bọc (bố cục: grow, kv-k…), `inputClassName` cho ô nhập (kiểu chữ: url, mono…).
 */
export function VarField(p: {
  value: string;
  onChange: (v: string) => void;
  multiline?: boolean;
  className?: string;
  inputClassName?: string;
  placeholder?: string;
  onKeyDown?: (e: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
  onPaste?: (e: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => void;
}) {
  const tr = useT();
  const lookup = useContext(VarsCtx);
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const [tip, setTip] = useState<{ x: number; y: number; name: string; info: VarInfo } | null>(null);
  const has = p.value.includes("{{");

  const sync = () => {
    const el = ref.current, b = back.current;
    if (el && b) { b.scrollTop = el.scrollTop; b.scrollLeft = el.scrollLeft; }
  };

  useLayoutEffect(() => {
    const el = ref.current, b = back.current;
    if (!has || !el || !b) return;
    const cs = getComputedStyle(el);
    for (const k of COPY) b.style[k] = cs[k];
    if (p.multiline) {
      // Chừa chỗ thanh cuộn dọc của textarea để chữ xuống dòng y hệt.
      const bw = parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
      const sb = el.offsetWidth - el.clientWidth - bw;
      b.style.paddingRight = `${parseFloat(cs.paddingRight) + Math.max(0, sb)}px`;
    }
    sync();
  });

  const parts: ReactNode[] = [];
  if (has) {
    let last = 0;
    for (const m of p.value.matchAll(VAR_RE)) {
      parts.push(p.value.slice(last, m.index));
      const info = lookup(m[1]);
      // Đã khai báo nhưng rỗng (vd. script/Vars chưa lấy được giá trị) → màu vàng, tooltip ghi rõ "trống".
      const cls = info === null ? "bad" : info.value === "" ? "ok empty" : "ok";
      parts.push(<span key={m.index} className={`varf-var ${cls}`} data-name={m[1]}>{m[0]}</span>);
      last = m.index + m[0].length;
    }
    parts.push(p.value.slice(last));
    if (p.multiline) parts.push("\n"); // giữ chiều cao dòng trống cuối
  }

  const onMove = (e: React.MouseEvent) => {
    const b = back.current;
    if (!has || !b) { if (tip) setTip(null); return; }
    for (const s of b.querySelectorAll<HTMLSpanElement>(".varf-var.ok")) {
      for (const r of s.getClientRects()) {
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom) {
          const name = s.dataset.name!;
          const info = lookup(name);
          if (!info) break;
          if (tip?.name !== name || tip.x !== r.left) setTip({ x: r.left, y: r.bottom + 4, name, info });
          return;
        }
      }
    }
    if (tip) setTip(null);
  };

  const common = {
    ref,
    value: p.value,
    placeholder: p.placeholder,
    className: p.inputClassName,
    spellCheck: false,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => p.onChange(e.target.value),
    onScroll: sync,
    onKeyDown: p.onKeyDown,
    onKeyUp: sync,
    onSelect: sync,
    onPaste: p.onPaste,
  };
  return (
    <div className={`varf ${p.multiline ? "area" : ""} ${has ? "has" : ""} ${p.className ?? ""}`} onMouseMove={onMove} onMouseLeave={() => tip && setTip(null)}>
      {p.multiline ? <textarea {...common} /> : <input {...common} />}
      {has && <div className="varf-back" ref={back} aria-hidden>{parts}</div>}
      {tip && createPortal(
        <div className="varf-tip" style={{ left: Math.max(8, Math.min(tip.x, window.innerWidth - 428)), top: tip.y }} role="tooltip">
          <div className="varf-tip-head"><span className="mono">{tip.name}</span><span className="varf-tip-src">{tip.info.source}</span></div>
          {tip.info.value === "" ? <div className="varf-tip-empty">{tr("http.varEmpty")}</div> : <div className="mono varf-tip-val">{tip.info.value}</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}
