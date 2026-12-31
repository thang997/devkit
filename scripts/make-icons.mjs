// Sinh icon Dev Kit từ bản vẽ SVG (chọn 12/2026 — phương án "I": cửa sổ code + bảng DB + nhánh Git,
// nổi khối trên nền xanh; thay hộp đồ nghề xanh ngọc vẽ bằng SDF).
//   scripts/icon/devkit.svg        bản đầy đủ — cỡ ≥ 48px
//   scripts/icon/devkit-small.svg  bản rút gọn chỉ có "</>" — 16/24/32px (bản đầy đủ thu nhỏ bị nhoè)
// Chạy: node scripts/make-icons.mjs   (cần Chrome hoặc Edge — dựng SVG ra PNG nền trong suốt)
// Ghi ra src-tauri/icons/icon.ico (16..256, PNG nhúng), PNG 32/128/256/512, icon.icns, public/favicon.png.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = join(import.meta.dirname, "..");
const SVG_FULL = join(ROOT, "scripts/icon/devkit.svg");
const SVG_SMALL = join(ROOT, "scripts/icon/devkit-small.svg");

const exe = [
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
].find(existsSync);
if (!exe) {
  console.error("✗ Không tìm thấy Chrome/Edge để dựng SVG.");
  process.exit(1);
}

const tmp = mkdtempSync(join(tmpdir(), "devkit-icons-"));
const cache = new Map();
/** PNG cỡ size×size: SVG khung 256 → thu bằng device-scale-factor, nền trong suốt. */
function render(size) {
  if (cache.has(size)) return cache.get(size);
  const file = join(tmp, `${size}.png`);
  const svg = size <= 32 ? SVG_SMALL : SVG_FULL;
  spawnSync(exe, [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
    `--user-data-dir=${join(tmp, "profile")}`, "--default-background-color=00000000",
    `--force-device-scale-factor=${size / 256}`, "--window-size=256,256",
    `--screenshot=${file}`, pathToFileURL(svg).href,
  ], { stdio: "ignore" });
  const data = readFileSync(file);
  if (data.readUInt32BE(16) !== size || data[25] !== 6) throw new Error(`PNG ${size}px sai kích thước / không có alpha`);
  cache.set(size, data);
  return data;
}

/* ── ICO (các entry là PNG nhúng, Windows Vista+ đọc được) ── */

function ico(entries) {
  const head = Buffer.alloc(6);
  head.writeUInt16LE(0, 0);
  head.writeUInt16LE(1, 2); // 1 = icon
  head.writeUInt16LE(entries.length, 4);
  const dir = Buffer.alloc(16 * entries.length);
  let offset = head.length + dir.length;
  entries.forEach(({ size, data }, i) => {
    const o = i * 16;
    dir[o] = size >= 256 ? 0 : size;
    dir[o + 1] = size >= 256 ? 0 : size;
    dir[o + 2] = 0; // palette
    dir[o + 3] = 0;
    dir.writeUInt16LE(1, o + 4); // planes
    dir.writeUInt16LE(32, o + 6); // bpp
    dir.writeUInt32LE(data.length, o + 8);
    dir.writeUInt32LE(offset, o + 12);
    offset += data.length;
  });
  return Buffer.concat([head, dir, ...entries.map((e) => e.data)]);
}

/* ── ICNS (macOS; mỗi entry là PNG nhúng, macOS 10.7+ đọc được) ── */

function icns(entries) {
  // entries: [{ type: "ic07", data }]. Mỗi entry: type (4) + length (4, tính cả 8 byte) + data.
  const parts = [];
  for (const { type, data } of entries) {
    const head = Buffer.alloc(8);
    head.write(type, 0, 4, "ascii");
    head.writeUInt32BE(data.length + 8, 4);
    parts.push(head, data);
  }
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.write("icns", 0, 4, "ascii");
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

/* ── Ghi file ─────────────────────────────────── */

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const entries = SIZES.map((size) => ({ size, data: render(size) }));

const out = (name) => join(ROOT, "src-tauri/icons", name);
mkdirSync(join(ROOT, "src-tauri/icons"), { recursive: true });

// Windows
writeFileSync(out("icon.ico"), ico(entries));
writeFileSync(join(ROOT, "public/favicon.png"), render(256));

// Linux (Tauri đọc bộ PNG chuẩn này)
writeFileSync(out("32x32.png"), render(32));
writeFileSync(out("128x128.png"), render(128));
writeFileSync(out("128x128@2x.png"), render(256));
writeFileSync(out("icon.png"), render(512));

// macOS (.icns nhúng PNG, đủ kích thước cho Dock/Retina)
writeFileSync(
  out("icon.icns"),
  icns([
    { type: "ic07", data: render(128) }, // 128×128
    { type: "ic08", data: render(256) }, // 256×256
    { type: "ic09", data: render(512) }, // 512×512
  ]),
);

rmSync(tmp, { recursive: true, force: true });
console.log(`Đã ghi icon.ico (${SIZES.join(", ")}), PNG 32/128/256/512, icon.icns, public/favicon.png`);
