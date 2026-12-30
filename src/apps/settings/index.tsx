import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import "./settings.css";
import { invoke } from "@tauri-apps/api/core";
import { AppWindow, ImageIcon, ImageOff, LayoutDashboard, PanelLeft, Rows3 } from "lucide-react";
import { BLUR_MAX, DIM_MAX, clearHomeBg, pickHomeBg, setHomeBgLook, useHomeBg } from "../../store/homeBg";
import { Archive, Bot, Cable, Copy, Droplet, FolderOpen, Info, Keyboard, Layers, RotateCw, ScrollText, SunMoon, Eye, EyeOff, RefreshCw, Check, ExternalLink, FlaskConical, KeyRound, Languages, Palette, Plus, Save, Trash2, TriangleAlert, Upload, Download } from "lucide-react";
import type { AppId, AppModule } from "../types";
import { appById } from "../registry";
import { confirmDialog } from "../../shell/confirm";
import { Picker } from "../../shell/Picker";
import { Spinner } from "../../shell/Loading";
import { listNav, rowKey } from "../../shell/listNav";
import { launchApp } from "../../shell/windows";
import { exportConfig, importConfig } from "../../shell/configTransfer";
import { copyText } from "../../shell/clipboard";
import { Swap } from "../../shell/Swap";
import { checkForUpdate, openUpdateModal, useAppVersion, useUpdateState } from "../../shell/updater";
import { openShortcutsSheet } from "../../shell/ShortcutsSheet";
import { ACCENTS, setAccent, setCustomAccent, setThemePref, useAccent, useAccentCustom, useThemePref, type Accent, type ThemePref } from "../../store/theme";
import { setGlass, useGlass, type GlassMode } from "../../store/glass";
import { setDensity, useDensity } from "../../store/density";
import { setHomeStyle, useHomeStyle } from "../../store/homeStyle";
import { setRail, useRail } from "../../store/rail";
import { setWinMode, useWinMode } from "../../store/winMode";
import { setLang, t, useLang, useT, type TKey } from "../../store/lang";
import { useWorkbench } from "../../store/workbench";
import { AI_PROVIDERS, providerOf, readAiEntries, writeAiEntries, type AiEntry } from "../../store/ai";

/* App Settings — cấu hình dùng chung của cả project. Mỗi nhóm ghi rõ app nào dùng tới.
   Key / mật khẩu nằm trong kho mật khẩu của hệ điều hành (keyring), KHÔNG trả về giao diện: UI chỉ biết "đã lưu / chưa". */

type Section = "general" | "translate" | "ai" | "mcp" | "about";

const SECTIONS: { id: Section; icon: ReactNode; title: TKey; usedBy: AppId[] | "all" | null }[] = [
  { id: "general", icon: <Palette />, title: "settings.general", usedBy: "all" },
  { id: "translate", icon: <Languages />, title: "settings.translate", usedBy: ["translate", "vtrans"] },
  { id: "ai", icon: <Bot />, title: "settings.ai", usedBy: ["vtrans"] },
  { id: "mcp", icon: <Cable />, title: "settings.mcp", usedBy: ["db", "redis", "ssh", "http"] },
  { id: "about", icon: <Info />, title: "settings.about", usedBy: null },
];

const openUrl = (url: string) => invoke("pdf_open_url", { url }).catch(() => {});
const fmtNum = (n: number) => n.toLocaleString("vi-VN");
const errOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/* ───────── AI providers ───────── */


/* ───────── khung ───────── */

function UsedBy({ apps }: { apps: AppId[] | "all" }) {
  const tr = useT();
  if (apps === "all") return <span className="muted small">{tr("settings.usedByAll")}</span>;
  if (!apps.length) return <span className="muted small">{tr("settings.usedByNone")}</span>;
  return (
    <span className="set-used">
      <span className="muted small">{tr("settings.usedBy")}</span>
      {apps.map((id) => {
        const a = appById(id);
        return <button key={id} className="set-chip" title={tr("settings.openApp")} onClick={() => void launchApp(id)}>{a.iconNode}{tr(`apps.${id}.title` as TKey)}</button>;
      })}
    </span>
  );
}

function SettingsView() {
  const tr = useT();
  const [sec, setSec] = useState<Section>(() => (localStorage.getItem("devkit.settings.section") as Section) || "translate");
  const pick = (s: Section) => { setSec(s); localStorage.setItem("devkit.settings.section", s); };
  const cur = SECTIONS.find((s) => s.id === sec)!;
  return (
    <div className="set-app">
      <nav className="sidebar set-nav">
        <div className="side-list nav" role="listbox" aria-label={tr("settings.title")} onKeyDown={(e) => listNav(e, { row: ".side-item", select: true })}>
          <div className="side-head"><span>{tr("settings.title").toUpperCase()}</span></div>
          {SECTIONS.map((s) => (
            <div key={s.id} className={`side-item${s.id === sec ? " sel" : ""}`} tabIndex={0} role="option" aria-selected={s.id === sec}
              onClick={() => pick(s.id)} onKeyDown={(e) => rowKey(e, { Enter: () => pick(s.id) })}>
              {s.icon}{tr(s.title)}
            </div>
          ))}
        </div>
      </nav>
      <div className="set-main">
        <div className="set-box">
          <h2>{cur.icon} {tr(cur.title)}</h2>
          {cur.usedBy && <UsedBy apps={cur.usedBy} />}
          {sec === "general" && <GeneralSection />}
          {sec === "translate" && <TranslateSection />}
          {sec === "ai" && <AiSection />}
          {sec === "mcp" && <McpSection />}
          {sec === "about" && <AboutSection />}
        </div>
      </div>
    </div>
  );
}

/* ───────── MCP server (src-tauri/src/mcp.rs) ───────── */

interface McpStatus { enabled: boolean; port: number; token: string; running: boolean; error: string | null; url: string }

function McpSection() {
  const tr = useT();
  const [st, setSt] = useState<McpStatus | null>(null);
  const [port, setPort] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    void invoke<McpStatus>("mcp_status").then((s) => { setSt(s); setPort(String(s.port)); }).catch((e) => setErr(errOf(e)));
  }, []);
  const apply = async (enabled: boolean, regenerate = false) => {
    setBusy(true);
    setErr("");
    try {
      const s = await invoke<McpStatus>("mcp_settings_set", { enabled, port: Number(port) || st?.port || 7717, regenerateToken: regenerate });
      setSt(s);
      setPort(String(s.port));
    } catch (e) {
      setErr(errOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (!st) return err ? <div className="error-box">{err}</div> : null;
  const cmd = `claude mcp add --transport http --scope user devkit ${st.url} --header "Authorization: Bearer ${st.token}"`;
  const json = JSON.stringify({ mcpServers: { devkit: { type: "http", url: st.url, headers: { Authorization: `Bearer ${st.token}` } } } }, null, 2);
  // Che bằng đúng số ký tự của token (font mono) → ẩn/hiện không đổi bề rộng ô token và khối lệnh bên dưới
  const masked = show ? st.token : "•".repeat(st.token.length);
  return (
    <>
      <div className="webtr-msg">{tr("settings.mcpHint")}</div>
      <div className="vt-row">
        <div className="field">
          <span className="field-cap">{tr("settings.mcp")}</span>
          <div className="ax-seg" role="radiogroup">
            <button role="radio" aria-checked={st.enabled} className={st.enabled ? "on" : ""} disabled={busy} onClick={() => void apply(true)}>{tr("settings.mcpEnable")}</button>
            <button role="radio" aria-checked={!st.enabled} className={!st.enabled ? "on" : ""} disabled={busy} onClick={() => void apply(false)}>{tr("settings.mcpDisable")}</button>
          </div>
        </div>
        <div className="field">
          <span className="field-cap">{tr("settings.mcpPort")}</span>
          <div className="toolbar">
            <input className="set-mcp-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} />
            {String(st.port) !== port && <button disabled={busy} onClick={() => void apply(st.enabled)}><Check />{tr("settings.mcpApply")}</button>}
          </div>
        </div>
      </div>
      {st.enabled && st.running && <div className="set-saved"><Check />{tr("settings.mcpRunning", { url: st.url })}</div>}
      {!st.enabled && <div className="muted small">{tr("settings.mcpOff")}</div>}
      {(st.error || err) && <div className="error-box">{st.error || err}</div>}
      <div className="field">
        <span className="field-cap">{tr("settings.mcpToken")}</span>
        <div className="toolbar">
          <code className="set-mcp-token mono">{masked}</code>
          <button onClick={() => setShow((v) => !v)}>{show ? <EyeOff /> : <Eye />}<Swap on={show} a={tr("settings.mcpHide")} b={tr("settings.mcpShow")} /></button>
          <button onClick={() => void copyText(st.token, { secret: true })}><Copy />Copy</button>
          <button disabled={busy} onClick={() => void confirmDialog({ message: tr("settings.mcpRegenAsk") }).then((ok) => { if (ok) void apply(st.enabled, true); })}><RefreshCw />{tr("settings.mcpRegen")}</button>
        </div>
      </div>
      <div className="field">
        <span className="field-cap">{tr("settings.mcpConnect")}</span>
        <div className="webtr-msg">{tr("settings.mcpConnectHint")}</div>
        <pre className="set-mcp-code mono">{show ? cmd : cmd.replace(st.token, masked)}</pre>
        <div className="toolbar"><button className="primary" onClick={() => void copyText(cmd)}><Copy />{tr("settings.mcpCopyCmd")}</button></div>
        <div className="webtr-msg">{tr("settings.mcpJsonHint")}</div>
        <pre className="set-mcp-code mono">{show ? json : json.replace(st.token, masked)}</pre>
        <div className="toolbar"><button onClick={() => void copyText(json)}><Copy />{tr("settings.mcpCopyJson")}</button></div>
      </div>
      <div className="muted small">{tr("settings.mcpTools")}</div>
    </>
  );
}

/* ───────── Chung ───────── */

/** Một nhóm cài đặt: tiêu đề nhỏ + thẻ chứa các dòng. */
function SetGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="set-group">
      <h3 className="set-group-title">{title}</h3>
      <div className="set-card">{children}</div>
    </section>
  );
}

/** Một dòng: icon · tên + mô tả · điều khiển bên phải; `children` = phần mở rộng bên dưới (thẻ theme, ô màu…). */
function SetRow({ icon, title, desc, control, children }: { icon: ReactNode; title: string; desc?: ReactNode; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="set-row">
      <span className="set-row-ic">{icon}</span>
      <div className="set-row-text">
        <div className="set-row-title">{title}</div>
        {desc && <div className="set-row-desc">{desc}</div>}
      </div>
      {control && <div className="set-row-ctl">{control}</div>}
      {children && <div className="set-row-body">{children}</div>}
    </div>
  );
}

const ACCENT_LABEL: Record<Accent, TKey> = {
  blue: "settings.accentBlue", purple: "settings.accentPurple", pink: "settings.accentPink",
  orange: "settings.accentOrange", teal: "settings.accentTeal", gray: "settings.accentGray", custom: "settings.accentCustom",
};
type PresetAccent = Exclude<Accent, "custom">;

/** Màu tuỳ chỉnh: ô tròn cầu vồng (mở bảng chọn màu của Windows) + ô chọn màu + ô mã hex. */
function AccentCustom({ on }: { on: boolean }) {
  const tr = useT();
  const hex = useAccentCustom();
  const pick = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(hex);
  useEffect(() => setText(hex), [hex]);
  const commit = (v: string) => {
    const h = (v.startsWith("#") ? v : `#${v}`).trim();
    if (/^#[0-9a-f]{6}$/i.test(h)) setCustomAccent(h);
    else setText(hex);
  };
  return (
    <>
      <button role="radio" aria-checked={on} aria-label={tr("settings.accentCustom")} title={tr("settings.accentCustom")}
        className={`accent-dot accent-custom${on ? " on" : ""}`} style={on ? { background: hex } : undefined}
        onClick={() => { if (on) pick.current?.click(); else setCustomAccent(hex); }}>
        {on && <Check />}
      </button>
      <span className="accent-custom-edit">
        <span className="muted small">{tr("settings.accentCustom")}</span>
        <input ref={pick} type="color" className="accent-picker" value={hex} aria-label={tr("settings.accentCustom")}
          onChange={(e) => setCustomAccent(e.target.value)} />
        <input className="mono accent-hex" value={text} spellCheck={false} maxLength={7} aria-label="Hex"
          onChange={(e) => setText(e.target.value)} onBlur={(e) => commit(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") commit((e.target as HTMLInputElement).value); if (e.key === "Escape") setText(hex); }} />
      </span>
    </>
  );
}

/** Ảnh thu nhỏ một theme (màu cố định của theme đó, không theo theme đang dùng). */
function ThemePreview({ kind }: { kind: "light" | "dark" }) {
  return <span className={`theme-prev tp-${kind}`}><span className="tp-side"><i /><i /><i /></span><span className="tp-main"><i /><i /><i /><b /></span></span>;
}

function GeneralSection() {
  const tr = useT();
  const pref = useThemePref();
  const accent = useAccent();
  const customHex = useAccentCustom();
  const lang = useLang();
  const density = useDensity();
  const homeStyle = useHomeStyle();
  const railOn = useRail();
  const winMode = useWinMode();
  const [msg, setMsg] = useState("");
  const run = async (f: () => Promise<string | null | boolean>) => {
    setMsg("");
    try {
      const r = await f();
      if (typeof r === "string") setMsg(tr("shell.exportedConfig", { p: r }));
    } catch (e) {
      setMsg(errOf(e));
    }
  };
  const themes: { id: ThemePref; label: string }[] = [
    { id: "light", label: tr("settings.themeLight") },
    { id: "dark", label: tr("settings.themeDark") },
    { id: "system", label: tr("settings.themeSystem") },
  ];
  return (
    <>
      <SetGroup title={tr("settings.themeColor")}>
        <SetRow icon={<SunMoon />} title={tr("settings.theme")} desc={tr("settings.themeDesc")}>
          <div className="theme-cards" role="radiogroup" aria-label={tr("settings.theme")}>
            {themes.map((t) => (
              <button key={t.id} role="radio" aria-checked={pref === t.id} className={`theme-card${pref === t.id ? " on" : ""}`} onClick={() => setThemePref(t.id)}>
                {t.id === "system"
                  ? <span className="tp-system"><ThemePreview kind="light" /><ThemePreview kind="dark" /></span>
                  : <ThemePreview kind={t.id} />}
                <span className="theme-card-label">{pref === t.id && <Check />}{t.label}</span>
              </button>
            ))}
          </div>
        </SetRow>
        <SetRow icon={<Droplet />} title={tr("settings.accent")} desc={tr("settings.accentDesc")} control={<span className="muted small">{tr(ACCENT_LABEL[accent])}{accent === "custom" ? ` · ${customHex.toUpperCase()}` : ""}</span>}>
          <div className="accent-row" role="radiogroup" aria-label={tr("settings.accent")}>
            {(Object.keys(ACCENTS) as PresetAccent[]).map((a) => (
              <button key={a} role="radio" aria-checked={accent === a} aria-label={tr(ACCENT_LABEL[a])} title={tr(ACCENT_LABEL[a])}
                className={`accent-dot${accent === a ? " on" : ""}`} style={{ background: ACCENTS[a].primary }} onClick={() => setAccent(a)}>
                {accent === a && <Check />}
              </button>
            ))}
            <AccentCustom on={accent === "custom"} />
          </div>
        </SetRow>
        <GlassRow />
        <HomeBgRow />
      </SetGroup>
      <SetGroup title={tr("settings.groupInterface")}>
        <SetRow icon={<Languages />} title={tr("settings.language")} desc={tr("settings.languageDesc")} control={
          <div className="ax-seg" role="radiogroup" aria-label={tr("settings.language")}>
            <button role="radio" aria-checked={lang === "en"} className={lang === "en" ? "on" : ""} onClick={() => setLang("en")}>English</button>
            <button role="radio" aria-checked={lang === "vi"} className={lang === "vi" ? "on" : ""} onClick={() => setLang("vi")}>Tiếng Việt</button>
          </div>
        } />
        <SetRow icon={<Rows3 />} title={tr("settings.density")} desc={tr("settings.densityDesc")} control={
          <div className="ax-seg" role="radiogroup" aria-label={tr("settings.density")}>
            <button role="radio" aria-checked={density === "comfortable"} className={density === "comfortable" ? "on" : ""} onClick={() => setDensity("comfortable")}>{tr("settings.densityComfortable")}</button>
            <button role="radio" aria-checked={density === "compact"} className={density === "compact" ? "on" : ""} onClick={() => setDensity("compact")}>{tr("settings.densityCompact")}</button>
          </div>
        } />
        <SetRow icon={<LayoutDashboard />} title={tr("settings.homeStyle")} desc={tr("settings.homeStyleDesc")} control={
          <div className="ax-seg" role="radiogroup" aria-label={tr("settings.homeStyle")}>
            <button role="radio" aria-checked={homeStyle === "dock"} className={homeStyle === "dock" ? "on" : ""} onClick={() => setHomeStyle("dock")}>{tr("settings.homeStyleDock")}</button>
            <button role="radio" aria-checked={homeStyle === "dash"} className={homeStyle === "dash" ? "on" : ""} onClick={() => setHomeStyle("dash")}>{tr("settings.homeStyleDash")}</button>
          </div>
        } />
        <SetRow icon={<PanelLeft />} title={tr("settings.rail")} desc={tr("settings.railDesc")} control={
          <div className="ax-seg" role="radiogroup" aria-label={tr("settings.rail")}>
            <button role="radio" aria-checked={railOn} className={railOn ? "on" : ""} onClick={() => setRail(true)}>{tr("settings.railOn")}</button>
            <button role="radio" aria-checked={!railOn} className={!railOn ? "on" : ""} onClick={() => setRail(false)}>{tr("settings.railOff")}</button>
          </div>
        } />
        <SetRow icon={<AppWindow />} title={tr("settings.winMode")} desc={tr("settings.winModeDesc")} control={
          <div className="ax-seg" role="radiogroup" aria-label={tr("settings.winMode")}>
            <button role="radio" aria-checked={winMode === "same"} className={winMode === "same" ? "on" : ""} onClick={() => setWinMode("same")}>{tr("settings.winModeSame")}</button>
            <button role="radio" aria-checked={winMode === "separate"} className={winMode === "separate" ? "on" : ""} onClick={() => setWinMode("separate")}>{tr("settings.winModeSeparate")}</button>
          </div>
        } />
      </SetGroup>
      <SetGroup title={tr("settings.groupData")}>
        <SetRow icon={<Archive />} title={tr("settings.backup")} desc={tr("settings.backupHint")}>
          <div className="toolbar">
            <button onClick={() => void run(exportConfig)}><Download />{tr("shell.exportConfigToFile")}</button>
            <button onClick={() => void run(importConfig)}><Upload />{tr("shell.importConfigFromFile")}</button>
          </div>
          {msg && <div className="webtr-msg webtr-ok"><Check />{msg}</div>}
        </SetRow>
      </SetGroup>
    </>
  );
}

function GlassRow() {
  const tr = useT();
  const { mode, win11 } = useGlass();
  if (win11 === null || win11 === undefined) return null; // chưa dò xong
  // Mica / Acrylic chỉ có trên Windows 11 → Windows 10 chỉ hiện dòng giải thích, không có lựa chọn.
  if (!win11) return <SetRow icon={<Layers />} title={tr("settings.glass")} desc={tr("settings.glassNeedWin11")} />;
  const opts: { id: GlassMode; label: string }[] = [
    { id: "off", label: tr("settings.glassOff") },
    { id: "auto", label: tr("settings.glassAuto") },
    { id: "mica", label: "Mica" },
    { id: "acrylic", label: "Acrylic" },
  ];
  return (
    <SetRow icon={<Layers />} title={tr("settings.glass")} desc={tr("settings.glassHint")} control={
      <div className="ax-seg" role="radiogroup" aria-label={tr("settings.glass")}>
        {opts.map((o) => (
          <button key={o.id} role="radio" aria-checked={mode === o.id} className={mode === o.id ? "on" : ""} onClick={() => setGlass(o.id)}>{o.label}</button>
        ))}
      </div>
    } />
  );
}

/** Ảnh nền màn hình chính: chọn / bỏ ảnh + làm tối, làm mờ (store/homeBg.ts, Rust homebg.rs). */
function HomeBgRow() {
  const tr = useT();
  const { url, prefs } = useHomeBg();
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = async () => {
    setErr("");
    setBusy(true);
    try { await pickHomeBg(tr("settings.homeBgPick")); } catch (e) { setErr(errOf(e)); } finally { setBusy(false); }
  };
  const clear = async () => {
    if (!(await confirmDialog({ message: tr("settings.homeBgRemoveAsk") }))) return;
    setErr("");
    try { await clearHomeBg(); } catch (e) { setErr(errOf(e)); }
  };
  const has = prefs.v > 0;
  return (
    <SetRow icon={<ImageIcon />} title={tr("settings.homeBg")} desc={tr("settings.homeBgDesc")} control={
      <div className="toolbar">
        {has && <button className="danger" onClick={() => void clear()}><ImageOff />{tr("settings.homeBgRemove")}</button>}
        <button onClick={() => void pick()} disabled={busy}>{busy ? <Spinner /> : <FolderOpen />}{tr(has ? "settings.homeBgChange" : "settings.homeBgPick")}</button>
      </div>
    }>
      {err && <div className="error-box">{err}</div>}
      {has && (
        <div className="homebg-edit">
          <div className="homebg-prev" aria-hidden="true" style={{ ["--home-dim" as string]: prefs.dim }}>
            {url && <div className="homebg-prev-img" style={{ backgroundImage: `url("${url}")`, filter: prefs.blur ? `blur(${prefs.blur / 4}px)` : undefined }} />}
            <div className="homebg-prev-box" />
          </div>
          <div className="homebg-sliders">
            <label className="homebg-slider">
              <span>{tr("settings.homeBgDim")}</span>
              <input type="range" min={0} max={DIM_MAX} step={0.05} value={prefs.dim} onChange={(e) => setHomeBgLook({ dim: Number(e.target.value) })} />
              <span className="muted homebg-val">{Math.round(prefs.dim * 100)}%</span>
            </label>
            <label className="homebg-slider">
              <span>{tr("settings.homeBgBlur")}</span>
              <input type="range" min={0} max={BLUR_MAX} step={1} value={prefs.blur} onChange={(e) => setHomeBgLook({ blur: Number(e.target.value) })} />
              <span className="muted homebg-val">{prefs.blur}px</span>
            </label>
          </div>
        </div>
      )}
    </SetRow>
  );
}

/* ───────── Giới thiệu ───────── */

const REPO_URL = "https://github.com/thang997/devkit";

function AboutSection() {
  const tr = useT();
  const v = useAppVersion();
  const up = useUpdateState();
  const [dir, setDir] = useState("");
  useEffect(() => { void invoke<string>("app_data_dir").then(setDir, () => {}); }, []);
  const status =
    up.kind === "checking" ? tr("settings.updChecking")
    : up.kind === "none" ? tr("settings.updNone")
    : up.kind === "downloading" ? tr("settings.updDownloading", { v: up.update.version, pct: up.total ? Math.round((up.done / up.total) * 100) : 0 })
    : up.kind === "ready" ? tr("settings.updReady", { v: up.update.version })
    : up.kind === "installing" ? tr("settings.updInstalling")
    : up.kind === "error" ? up.message
    : tr("settings.updIdle");
  const busy = up.kind === "checking" || up.kind === "downloading" || up.kind === "installing";
  return (
    <>
      <div className="about-head">
        <img className="about-logo" src="/favicon.png" alt="" />
        <div className="about-info">
          <div className="about-name">Dev Kit</div>
          <div>{tr("settings.aboutTagline")}</div>
          <div className="muted small">{v ? tr("settings.aboutVersion", { v }) : tr("settings.aboutDevBuild")}</div>
          <div className="muted small">{tr("settings.aboutCopyright")}</div>
          <div className="toolbar">
            <button onClick={() => void openUrl(REPO_URL)}><ExternalLink />{tr("settings.aboutGithub")}</button>
          </div>
        </div>
      </div>
      <SetGroup title={tr("settings.updates")}>
        <SetRow icon={<Download />} title={tr("settings.updates")} desc={<>{tr("settings.updatesDesc")}<div className={up.kind === "error" ? "set-bad" : up.kind === "ready" || up.kind === "none" ? "about-ok" : ""}>{status}</div></>} control={
          up.kind === "ready"
            ? <button className="primary" onClick={openUpdateModal}><RotateCw />{tr("settings.restartToUpdate")}</button>
            : <button disabled={busy} onClick={() => void checkForUpdate(true)}>{busy ? <Spinner /> : <RefreshCw />}{tr("settings.checkUpdates")}</button>
        } />
        <SetRow icon={<ScrollText />} title={tr("settings.whatsNew")} desc={tr("settings.whatsNewDesc")}
          control={<button onClick={() => void openUrl(`${REPO_URL}/releases`)}><ExternalLink />{tr("settings.openReleases")}</button>} />
        <SetRow icon={<Keyboard />} title={tr("settings.shortcuts")} desc={tr("settings.shortcutsDesc")}
          control={<button onClick={openShortcutsSheet}><Keyboard />{tr("settings.showShortcuts")}</button>} />
      </SetGroup>
      <SetGroup title={tr("settings.groupFiles")}>
        <SetRow icon={<FolderOpen />} title={tr("settings.dataDir")} desc={<span className="mono">{dir}</span>}
          control={<button onClick={() => void invoke("app_open_data_dir").catch(() => {})}><FolderOpen />{tr("settings.openFolder")}</button>} />
      </SetGroup>
    </>
  );
}

/* ───────── Dịch ───────── */

interface DeeplUsage { hasKey: boolean; count: number | null; limit: number | null; quotaOut: boolean; error: string | null }

/** Ô key dùng chung: đã lưu → nhãn + Xoá; chưa → ô nhập mật khẩu + Lưu (+ link lấy key). */
function KeyField(p: {
  has: boolean | null; onSave: (k: string) => Promise<void>; onForget: () => Promise<void>; placeholder: string; getUrl?: string; status?: ReactNode;
  /** Có thì hiện nút Kiểm tra: `typed` = key đang gõ (chưa lưu), null = key đã lưu. */
  onTest?: (typed: string | null) => void; testing?: boolean; testDisabled?: boolean;
  /** Có thì hiện nút Copy key khi đã lưu. */
  onCopy?: () => Promise<void>;
}) {
  const tr = useT();
  const [val, setVal] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const save = async () => {
    if (!val.trim()) return;
    setBusy(true);
    setErr("");
    try {
      await p.onSave(val.trim());
      setVal("");
    } catch (e) {
      setErr(errOf(e));
    } finally {
      setBusy(false);
    }
  };
  if (p.has === null) return <Spinner />;
  return (
    <div className="set-key">
      {p.has ? (
        <div className="vt-inline">
          <span className="set-saved"><KeyRound />{tr("settings.keySaved")}</span>
          {p.onTest && <button disabled={p.testing || p.testDisabled} onClick={() => p.onTest!(null)}>{p.testing ? <Spinner /> : <FlaskConical />}{tr("settings.test")}</button>}
          {p.onCopy && <button onClick={() => void p.onCopy!().catch((e) => setErr(errOf(e)))}><Copy />{tr("settings.copyKey")}</button>}
          {p.status}
          <span className="grow" />
          <button onClick={() => void p.onForget()}><Trash2 />{tr("settings.forgetKey")}</button>
        </div>
      ) : (
        <div className="vt-inline">
          <input type="password" className="mono grow" value={val} placeholder={p.placeholder} aria-label={p.placeholder} autoComplete="off"
            onChange={(e) => setVal(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void save(); }} />
          {p.onTest && <button disabled={!val.trim() || p.testing || p.testDisabled} title={tr("settings.testTypedHint")} onClick={() => p.onTest!(val.trim())}>{p.testing ? <Spinner /> : <FlaskConical />}{tr("settings.test")}</button>}
          <button disabled={!val.trim() || busy} onClick={() => void save()}>{busy ? <Spinner /> : <Save />}{tr("settings.saveKey")}</button>
          {p.getUrl && <button onClick={() => void openUrl(p.getUrl!)}><ExternalLink />{tr("settings.getKey")}</button>}
        </div>
      )}
      {err && <div className="error-box">{err}</div>}
    </div>
  );
}

function TranslateSection() {
  const tr = useT();
  const [deepl, setDeepl] = useState<DeeplUsage | null>(null);
  const refresh = () => {
    void invoke<DeeplUsage>("webtr_deepl_usage").then(setDeepl, () => setDeepl(null));
  };
  useEffect(refresh, []);
  const forget = async (provider: string, name: string) => {
    if (!(await confirmDialog({ title: tr("settings.forgetTitle", { name }), message: tr("settings.forgetTranslate"), confirmLabel: tr("settings.forgetKey"), danger: true }))) return;
    await invoke("webtr_forget_key", { provider }).catch(() => {});
    refresh();
  };
  const deeplStatus = deepl?.error === "__BAD_KEY__" ? <span className="set-bad"><TriangleAlert />{tr("vtrans.deeplBadKey")}</span>
    : deepl?.quotaOut ? <span className="set-warn"><TriangleAlert />{tr("settings.deeplQuotaOut")}</span>
    : deepl?.count != null && deepl.limit != null ? <span className="muted small">{tr("settings.deeplLeft", { left: fmtNum(Math.max(0, deepl.limit - deepl.count)), limit: fmtNum(deepl.limit) })}</span>
    : null;
  return (
    <>
      <div className="field">
        <span className="field-cap">DeepL API key</span>
        <div className="webtr-msg">{tr("settings.deeplHint")}</div>
        <KeyField
          has={deepl ? deepl.hasKey : null}
          placeholder={tr("vtrans.deeplKeyPlaceholder")}
          getUrl="https://www.deepl.com/your-account/keys"
          status={deeplStatus}
          onSave={async (k) => { await invoke("webtr_save_key", { provider: "deepl", key: k }); refresh(); }}
          onForget={() => forget("deepl", "DeepL")}
        />
      </div>
      <div className="webtr-msg"><KeyRound />{tr("settings.keyStorage")}</div>
    </>
  );
}

/* ───────── AI ───────── */

interface ChatProbe { ok: boolean; ms: number; text: string }
interface KeyTestOut { models: number; sample: string[]; chat: ChatProbe | null }
/** Kết quả kiểm tra: dòng key (liệt kê model) + dòng model (hỏi thử một câu), hoặc lỗi. */
type TestResult = { ok: true; out: KeyTestOut; typed: boolean; model: string } | { ok: false; text: string };

const AiRow = memo(function AiRow({ e, has, onChange, onRemove, onKey }: {
  e: AiEntry; has: boolean; onChange: (e: AiEntry) => void; onRemove: (e: AiEntry) => void; onKey: () => void;
}) {
  const tr = useT();
  const p = providerOf(e.provider);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const base = e.baseUrl || p.base;
  const runTest = async (typed: string | null) => {
    setTesting(true);
    setTest(null);
    try {
      const out = await invoke<KeyTestOut>("ai_key_test", { id: e.id, baseUrl: base, auth: p.auth, key: typed, model: e.model?.trim() || null });
      setTest({ ok: true, out, typed: !!typed, model: e.model?.trim() ?? "" });
    } catch (err) {
      const t = errOf(err);
      setTest({ ok: false, text: t === "__NO_KEY__" ? tr("settings.testNoKey") : t });
    } finally {
      setTesting(false);
    }
  };
  return (
    <div className="set-ai">
      <div className="set-ai-head">
        <b>{p.name}</b>
        <input className="grow" value={e.label} placeholder={tr("settings.aiLabel")} aria-label={tr("settings.aiLabel")} onChange={(ev) => onChange({ ...e, label: ev.target.value })} />
        <button className="icon-btn danger" title={tr("settings.aiRemove")} aria-label={tr("settings.aiRemove")} onClick={() => onRemove(e)}><Trash2 /></button>
      </div>
      <div className="webtr-msg">{tr(p.free)}</div>
      {e.provider === "custom" && (
        <input value={e.baseUrl ?? ""} placeholder="https://…/v1" aria-label="Base URL" className="mono" onChange={(ev) => onChange({ ...e, baseUrl: ev.target.value })} />
      )}
      <div className="vt-row">
        <div className="field vt-grow">
          <span className="field-cap">{tr("settings.aiModel")}</span>
          <input className="mono" value={e.model ?? ""} placeholder={p.example ? tr("settings.aiModelHint", { example: p.example }) : tr("settings.aiModelOptional")} onChange={(ev) => onChange({ ...e, model: ev.target.value })} />
        </div>
      </div>
      <KeyField
        has={has}
        placeholder={tr("settings.aiKeyPlaceholder", { name: p.name })}
        getUrl={p.keyUrl}
        onTest={(typed) => void runTest(typed)}
        testing={testing}
        testDisabled={e.provider === "custom" && !base}
        onSave={async (k) => { await invoke("ai_key_save", { id: e.id, key: k }); setTest(null); onKey(); }}
        onCopy={async () => {
          try { await copyText(await invoke<string>("ai_key_reveal", { id: e.id }), { secret: true }); }
          catch (err) { throw new Error(errOf(err) === "__NO_KEY__" ? tr("settings.testNoKey") : errOf(err)); }
        }}
        onForget={async () => {
          if (!(await confirmDialog({ title: tr("settings.forgetTitle", { name: p.name }), message: tr("settings.forgetAi"), confirmLabel: tr("settings.forgetKey"), danger: true }))) return;
          await invoke("ai_key_forget", { id: e.id }).catch(() => {});
          setTest(null);
          onKey();
        }}
      />
      {test && (
        <div className="set-test" aria-live="polite">
          {test.ok ? (
            <>
              <div className="webtr-ok"><Check />{tr("settings.testKeyOk", { n: test.out.models })}{test.out.sample.length ? ` — ${test.out.sample.join(", ")}…` : ""}{test.typed ? ` ${tr("settings.testNotSaved")}` : ""}</div>
              {test.out.chat ? (
                test.out.chat.ok
                  ? <div className="webtr-ok"><Check />{tr("settings.testChatOk", { model: test.model, reply: test.out.chat.text, ms: test.out.chat.ms })}</div>
                  : <div className="set-bad"><TriangleAlert />{tr("settings.testChatFail", { model: test.model, error: test.out.chat.text })}</div>
              ) : <div className="muted">{tr("settings.testNoModel")}</div>}
            </>
          ) : <div className="set-bad"><TriangleAlert />{tr("settings.testKeyFail", { error: test.text })}</div>}
        </div>
      )}
    </div>
  );
});

function AiSection() {
  const tr = useT();
  const [list, setList] = useState<AiEntry[]>(readAiEntries);
  const [has, setHas] = useState<boolean[]>([]);
  const refreshHas = (l = list) => void invoke<boolean[]>("ai_key_has", { ids: l.map((x) => x.id) }).then(setHas, () => setHas([]));
  useEffect(() => refreshHas(), []);
  const save = (l: AiEntry[]) => { setList(l); writeAiEntries(l); };
  const add = (provider: string) => {
    const e: AiEntry = { id: `${provider}-${Math.random().toString(36).slice(2, 8)}`, provider, label: "" };
    const l = [...list, e];
    save(l);
    refreshHas(l);
  };
  const remove = async (e: AiEntry) => {
    const p = providerOf(e.provider);
    if (!(await confirmDialog({ title: tr("settings.aiRemoveTitle"), message: tr("settings.aiRemoveConfirm", { name: e.label || p.name }), confirmLabel: tr("settings.aiRemove"), danger: true }))) return;
    await invoke("ai_key_forget", { id: e.id }).catch(() => {});
    const l = list.filter((x) => x.id !== e.id);
    save(l);
    refreshHas(l);
    useWorkbench.getState().log(`${t("settings.aiRemoved")}: ${e.label || p.name}`);
  };
  return (
    <>
      <div className="webtr-msg"><Bot />{tr("settings.aiHint")}</div>
      {list.map((e, i) => (
        <AiRow key={e.id} e={e} has={!!has[i]} onChange={(x) => save(list.map((y) => (y.id === x.id ? x : y)))} onRemove={remove} onKey={() => refreshHas()} />
      ))}
      {list.length === 0 && <div className="muted small">{tr("settings.aiEmpty")}</div>}
      <div className="toolbar">
        <Picker
          label={<><Plus />{tr("settings.aiAdd")}</>}
          items={AI_PROVIDERS.map((p) => ({ id: p.id, label: p.name, hint: tr(p.free).split(" — ")[0] }))}
          onPick={add}
        />
      </div>
      <div className="webtr-msg"><KeyRound />{tr("settings.keyStorage")}</div>
    </>
  );
}

const settingsApp: AppModule = {
  View: SettingsView,
};

export default settingsApp;
