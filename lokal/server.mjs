// Server lokal Canon Billiard: jalan di satu komputer kafe (mini PC / laptop), dibuka lewat WiFi yang sama.
// Tidak butuh internet: database tertanam (PGlite) di folder data/, pustaka & font sudah dibundel.
//   Windows : klik dua kali start-lokal.bat
//   lainnya : npm run lokal
// Pengaturan lewat variabel lingkungan (opsional):
//   PORT=8282            port web (bukan 8080, karena 8080 sering dipakai Jenkins/Tomcat)
//   PUBLIC_URL=http://192.168.1.10:8282   alamat yang dicetak di QR meja (default: IP WiFi komputer ini)
//   DATA_DIR=./data      lokasi database & backup
//   BACKUP_KEEP=14       jumlah backup harian yang disimpan
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { openDatabase } from "./db.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PORT = Number(process.env.PORT || 8282);
const DATA = path.resolve(ROOT, process.env.DATA_DIR || "data");
const DB_DIR = path.join(DATA, "db");
const BACKUP_DIR = path.join(DATA, "backup");
const KEEP = Math.max(3, Number(process.env.BACKUP_KEEP || 14));

process.env.KR_LOCAL = "1";

// Alamat IPv4 komputer ini di jaringan lokal (WiFi/LAN).
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== "IPv4" || a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue;              // alamat sementara tanpa router
      if (/vEthernet|VirtualBox|VMware|WSL|Docker|Hyper-V/i.test(name)) continue;
      out.push({ name, address: a.address });
    }
  }
  const pri = a => /^192\.168\./.test(a) ? 0 : /^10\./.test(a) ? 1 : /^172\.(1[6-9]|2\d|3[01])\./.test(a) ? 2 : 3;
  return out.sort((x, y) => pri(x.address) - pri(y.address));
}
const lan = lanAddresses();
if (!process.env.PUBLIC_URL) process.env.KR_PUBLIC_URL = lan[0] ? `http://${lan[0].address}${PORT === 80 ? "" : ":" + PORT}` : `http://localhost:${PORT}`;

fs.mkdirSync(DB_DIR, { recursive: true });
fs.mkdirSync(BACKUP_DIR, { recursive: true });
// Penanda server sedang jalan (dicek oleh restore & supaya tidak ada dua server memakai data yang sama).
const PID_FILE = path.join(DATA, "server.pid");
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
try {
  const old = Number(fs.readFileSync(PID_FILE, "utf8"));
  if (old && old !== process.pid && alive(old)) { console.error(`Server lain (PID ${old}) sedang memakai folder data ini. Tutup dulu jendela server yang lama.`); process.exit(1); }
} catch {}
fs.writeFileSync(PID_FILE, String(process.pid));
const db = await openDatabase(DB_DIR);
const api = await import(new URL("../api/index.js", import.meta.url).href);
api.useDatabase(db);
const code = await api.setupCode();   // sekaligus menyiapkan tabel
const CODE_FILE = path.join(DATA, "KODE-SETUP.txt");
const genCode = code && /^\d{6}$/.test(code);   // kode acak dari server (bukan STAFF_PASSWORD)
if (genCode) {
  fs.writeFileSync(CODE_FILE, `KODE SETUP: ${code}\r\n\r\nMasukkan kode ini di halaman /staf untuk membuat akun pemilik (sekali saja).\r\n` +
    `File ini terhapus otomatis setelah akun pemilik dibuat.\r\n`);
  // Hapus file & beri tahu di layar begitu akun pemilik dibuat.
  const t = setInterval(async () => {
    try {
      if (await api.setupCode()) return;
      clearInterval(t); fs.rmSync(CODE_FILE, { force: true });
      console.log("\n  Akun pemilik sudah dibuat. Kode setup tidak berlaku lagi; semua orang masuk pakai username & password.\n");
    } catch {}
  }, 3000);
  t.unref();
} else fs.rmSync(CODE_FILE, { force: true });

/* ---------------- backup harian ---------------- */
async function backup(reason) {
  try {
    const file = await db.exclusive(pg => pg.dumpDataDir("gzip"));
    const buf = Buffer.from(await file.arrayBuffer());
    const stamp = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 19).replace(/[-:T]/g, "").replace(/^(\d{8})(\d{6})$/, "$1-$2");
    const out = path.join(BACKUP_DIR, `canon-${stamp}.tar.gz`);
    fs.writeFileSync(out + ".tmp", buf);
    fs.renameSync(out + ".tmp", out);
    const old = fs.readdirSync(BACKUP_DIR).filter(f => /^canon-\d{8}-\d{4,6}\.tar\.gz$/.test(f)).sort().reverse().slice(KEEP);
    for (const f of old) fs.rmSync(path.join(BACKUP_DIR, f), { force: true });
    console.log(`[backup] ${reason}: ${path.relative(ROOT, out)} (${(buf.length / 1024).toFixed(0)} KB)`);
  } catch (e) { console.error("[backup] GAGAL:", e.message); }
}

/* ---------------- web ---------------- */
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; object-src 'none'";
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8" };
const PUBLIC_FILES = new Set(["index.html", "app.css", "app.js"]);   // hanya file ini + folder vendor/ yang boleh diambil

function security(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", CSP);
}
function sendFile(res, rel) {
  const p = path.join(ROOT, rel);
  const ext = path.extname(p);
  let st; try { st = fs.statSync(p); } catch { res.statusCode = 404; return res.end("Tidak ditemukan"); }
  if (!st.isFile()) { res.statusCode = 404; return res.end("Tidak ditemukan"); }
  res.setHeader("Content-Type", TYPES[ext] || "application/octet-stream");
  res.setHeader("Cache-Control", rel.startsWith("vendor/") ? "public, max-age=604800" : "no-cache");
  fs.createReadStream(p).pipe(res);
}

const server = http.createServer(async (req, res) => {
  security(res);
  let u;
  try { u = new URL(req.url, "http://lokal"); } catch { res.statusCode = 400; return res.end(); }
  res.status = c => { res.statusCode = c; return res; };
  res.json = o => { res.setHeader("Content-Type", "application/json; charset=utf-8"); res.end(JSON.stringify(o)); return res; };
  if (u.pathname === "/api") {
    req.query = Object.fromEntries(u.searchParams);
    if (req.method === "POST") {
      let size = 0; const chunks = [];
      for await (const c of req) { size += c.length; if (size > 1_000_000) { res.statusCode = 413; return res.end(); } chunks.push(c); }
      try { req.body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {}; } catch { req.body = {}; }
    }
    try { return await api.default(req, res); }
    catch (e) { console.error(e); if (!res.headersSent) { res.statusCode = 500; res.end(); } return; }
  }
  if (req.method !== "GET" && req.method !== "HEAD") { res.statusCode = 405; return res.end(); }
  let p; try { p = decodeURIComponent(u.pathname); } catch { res.statusCode = 400; return res.end(); }
  if (p === "/" || p === "/staf" || /^\/m\/[A-Za-z0-9_-]{6,40}$/.test(p)) return sendFile(res, "index.html");
  const rel = p.slice(1);
  if (PUBLIC_FILES.has(rel) || (/^vendor\/[A-Za-z0-9._/-]+$/.test(rel) && !rel.includes(".."))) return sendFile(res, rel);
  res.statusCode = 404; res.end("Tidak ditemukan");
});

server.on("error", async e => {
  if (e.code === "EADDRINUSE" || e.code === "EACCES") {
    console.error(`\n  ! Port ${PORT} sudah dipakai program lain (mis. Jenkins, Tomcat, XAMPP) atau server ini sudah jalan di jendela lain.`);
    console.error(`    Kalau yang terbuka di http://localhost:${PORT} bukan Canon Billiard, ganti port:`);
    console.error(`    buka start-lokal.bat dengan Notepad, ubah angka di baris "set PORT=${PORT}" (mis. 8383), simpan, lalu jalankan lagi.\n`);
  } else console.error(e);
  try { await db.close(); } catch {}
  try { fs.rmSync(PID_FILE, { force: true }); } catch {}
  process.exit(1);
});

// Tanpa host: Node mendengar di IPv6 + IPv4 sekaligus, jadi bentrok port dengan program lain langsung ketahuan
// (bukan diam-diam terbagi: localhost ke program lain, WiFi ke sini).
server.listen(PORT, async () => {
  const base = process.env.PUBLIC_URL || process.env.KR_PUBLIC_URL;
  const line = "─".repeat(62);
  console.log(`\n${line}\n  Canon Billiard — server lokal sudah jalan\n${line}`);
  console.log(`  Dashboard staf   : ${base}/staf`);
  for (const a of lan.slice(1)) console.log(`  (alamat lain)    : http://${a.address}:${PORT}/staf  [${a.name}]`);
  console.log(`  Di komputer ini  : http://localhost:${PORT}/staf`);
  console.log(`  QR meja memakai  : ${base}`);
  if (!lan.length) console.log("\n  ! Komputer ini belum tersambung ke WiFi/LAN. Tablet & HP belum bisa membuka web.");
  console.log(`  Data & backup    : ${path.relative(ROOT, DATA) || "."}${path.sep}`);
  console.log(`${line}\n  Jangan tutup jendela ini selama kafe buka. Tekan Ctrl+C untuk mematikan.\n${line}\n`);
  await backup("saat mulai");
  // Kode setup dicetak paling akhir supaya tidak tertukar dengan angka lain (mis. jam di nama file backup).
  if (code) {
    console.log(`\n${line}\n  AKUN PEMILIK BELUM DIBUAT\n  Buka ${base}/staf lalu isi "Kode setup" dengan:\n`);
    console.log(`        KODE SETUP:  ${code}\n`);
    if (genCode) console.log(`  Kode yang sama juga ada di file ${path.relative(ROOT, CODE_FILE)}`);
    console.log(line + "\n");
  }
  setInterval(() => backup("harian"), 24 * 3600e3).unref();
});

let stopping = false;
async function shutdown() {
  if (stopping) return; stopping = true;
  console.log("\nMematikan server…");
  server.close();
  await backup("saat dimatikan");
  try { await db.close(); } catch {}
  try { fs.rmSync(PID_FILE, { force: true }); } catch {}
  process.exit(0);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
