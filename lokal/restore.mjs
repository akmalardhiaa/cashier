// Pulihkan database dari file backup. Matikan server dulu (tutup jendela start-lokal / Ctrl+C).
//   npm run restore -- data/backup/canon-20261210-0800.tar.gz
// Database yang sekarang tidak dihapus: dipindah ke data/db-sebelum-restore-<waktu>.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DATA = path.resolve(ROOT, process.env.DATA_DIR || "data");
const DB_DIR = path.join(DATA, "db");
const file = process.argv[2];
if (!file || !fs.existsSync(file)) {
  console.error("Pakai: npm run restore -- <file backup .tar.gz>");
  const dir = path.join(DATA, "backup");
  if (fs.existsSync(dir)) console.error("Backup yang ada:\n  " + fs.readdirSync(dir).filter(f => f.endsWith(".tar.gz")).sort().reverse().map(f => path.join(path.relative(ROOT, dir), f)).join("\n  "));
  process.exit(1);
}
try {
  const pid = Number(fs.readFileSync(path.join(DATA, "server.pid"), "utf8"));
  let up = false; try { process.kill(pid, 0); up = true; } catch (e) { up = e.code === "EPERM"; }
  if (pid && up) { console.error("Server masih jalan. Matikan dulu (Ctrl+C di jendela server), lalu ulangi."); process.exit(1); }
} catch {}
if (fs.existsSync(DB_DIR)) {
  const keep = DB_DIR + "-sebelum-restore-" + new Date().toISOString().replace(/[:.]/g, "-");
  fs.renameSync(DB_DIR, keep);
  console.log("Database lama dipindah ke", path.relative(ROOT, keep));
}
const blob = new Blob([fs.readFileSync(file)]);
const pg = new PGlite(DB_DIR, { loadDataDir: blob });
await pg.waitReady;
const { rows } = await pg.query("SELECT (SELECT count(*) FROM play_sessions)::int AS sesi, (SELECT count(*) FROM orders)::int AS pesanan, (SELECT count(*) FROM staff_users)::int AS akun");
await pg.close();
console.log(`Selesai. Isi backup: ${rows[0].sesi} sesi main, ${rows[0].pesanan} pesanan, ${rows[0].akun} akun staf. Jalankan server lagi.`);
