// Chụp ảnh màn hình cho README bằng dữ liệu GIẢ (không đụng kết nối thật):
//   npm run dev                                          (Vite cổng 1430, để chạy ở cửa sổ khác)
//   node scripts/readme-shots/shoot.mjs                  (mọi file trong scenes/)
//   node scripts/readme-shots/shoot.mjs scenes/git.mjs   (một file)   [--only tên-cảnh,…]
// Chạy giao diện trong Chrome/Edge headless, giả lập lệnh Tauri (mock.js + `handlers` của từng cảnh).
// Ảnh ghi vào docs/screenshots/<tên>.png.
//
// Một cảnh: { name, query ("?app=git"), theme, lang, storage {khoá localStorage: giá trị}, handlers () => ({ lệnh: giá trị | (args) => giá trị }),
//            load (ms chờ sau khi tải, mặc định 2500), run (chuỗi JS chạy trong trang, có sẵn helper bên dưới), wait (ms chờ trước khi chụp) }
// `handlers` được chuyển thành chuỗi và chạy TRONG trang → không dùng biến bên ngoài hàm.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { tmpdir } from "node:os";

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, "../../docs/screenshots");
mkdirSync(out, { recursive: true });
const BASE = process.env.SHOOT_BASE || "http://localhost:1430/"; // SHOOT_BASE=http://localhost:1431/ khi Vite chạy cổng khác
const W = Number(process.env.SHOOT_W) || 1440, H = Number(process.env.SHOOT_H) || 860; // SHOOT_W/SHOOT_H: chụp cỡ cửa sổ khác (kiểm bố cục hẹp)

const argv = process.argv.slice(2);
const oi = argv.indexOf("--only");
const only = oi >= 0 ? argv.splice(oi, 2)[1].split(",") : [];
const files = argv.length ? argv : readdirSync(join(here, "scenes")).filter((f) => f.endsWith(".mjs")).map((f) => "scenes/" + f);
const scenes = [];
for (const f of files) scenes.push(...(await import(pathToFileURL(resolve(here, f)).href)).scenes);

const exe = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(existsSync);
const port = 9300 + Math.floor(Math.random() * 600);
const proc = spawn(exe, ["--headless=new", `--remote-debugging-port=${port}`, `--user-data-dir=${join(tmpdir(), "devkit-shots-" + port)}`,
  `--window-size=${W},${H}`, "--hide-scrollbars", "--force-device-scale-factor=1", "--no-first-run", "--lang=en-US", "about:blank"], { stdio: "ignore" });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/json/version`); break; } catch { await sleep(200); } }
const mock = readFileSync(join(here, "mock.js"), "utf8");

async function openPage() {
  const t = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: "PUT" })).json();
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener("open", r, { once: true }));
  let id = 0; const pend = new Map(); const logs = [];
  ws.addEventListener("message", (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { const p = pend.get(m.id); pend.delete(m.id); m.error ? p.rej(new Error(m.error.message)) : p.res(m.result); }
    else if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") logs.push(m.params.args.map((a) => a.value ?? a.description).join(" "));
    else if (m.method === "Runtime.exceptionThrown") logs.push("EXC " + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
  });
  const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
  await send("Runtime.enable"); await send("Page.enable");
  await send("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile: false });
  const evaluate = async (expr) => {
    const r = await send("Runtime.evaluate", { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  return { send, evaluate, logs, close: () => send("Target.closeTarget", { targetId: t.id }).catch(() => {}) };
}

// Helper dùng trong `run` của từng cảnh.
const helpers = `const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));const $=(q)=>document.querySelector(q);const $$=(q)=>[...document.querySelectorAll(q)];
const byText=(q,t)=>$$(q).find(e=>e.textContent.trim().includes(t));
const click=(el)=>{if(!el)throw new Error("element not found");el.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));el.dispatchEvent(new MouseEvent("mouseup",{bubbles:true}));el.click();};
const dbl=(el)=>{if(!el)throw new Error("element not found");el.dispatchEvent(new MouseEvent("dblclick",{bubbles:true}));};
const key=(el,k,o={})=>el.dispatchEvent(new KeyboardEvent("keydown",{key:k,bubbles:true,cancelable:true,...o}));
const type=(el,v)=>{const d=Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value");d.set.call(el,v);el.dispatchEvent(new Event("input",{bubbles:true}));};
const until=async(f,ms=5000)=>{for(let t=0;t<ms;t+=100){const v=f();if(v)return v;await sleep(100);}throw new Error("timeout waiting: "+f);};`;

try {
  for (const s of scenes) {
    if (only.length && !only.includes(s.name)) continue;
    const p = await openPage();
    try {
      const handlers = `window.__mockHandlers=(${(s.handlers ?? (() => ({}))).toString()})();`;
      // localStorage chỉ ghi được khi đã có origin → mở một file tĩnh cùng origin trước.
      await p.send("Page.navigate", { url: BASE + "favicon.png" }); await sleep(300);
      const storage = { "devstation.theme": s.theme ?? "dark", "devstation.lang": s.lang ?? "en", ...(s.storage ?? {}) };
      await p.evaluate("localStorage.clear();" + Object.entries(storage)
        .map(([k, v]) => `localStorage.setItem(${JSON.stringify(k)},${JSON.stringify(typeof v === "string" ? v : JSON.stringify(v))});`).join(""));
      await p.send("Page.addScriptToEvaluateOnNewDocument", { source: handlers + "\n" + mock });
      await p.send("Page.navigate", { url: BASE + (s.query ?? "") });
      await sleep(s.load ?? 2500);
      if (s.run) await p.evaluate(helpers + s.run);
      await sleep(s.wait ?? 800);
      const calls = await p.evaluate("return [...new Set(window.__mockCalls)]");
      const shot = await p.send("Page.captureScreenshot", { format: "png" });
      writeFileSync(join(out, s.name + ".png"), Buffer.from(shot.data, "base64"));
      console.log(`✓ ${s.name}  calls: ${calls.join(", ")}`);
    } catch (e) {
      console.log(`✗ ${s.name}: ${e.message}`);
    }
    if (p.logs.length) console.log("   logs:\n   " + p.logs.slice(0, 15).join("\n   "));
    await p.close();
  }
} finally {
  proc.kill();
  setTimeout(() => process.exit(0), 300);
}
