// Canon Billiard — satu Vercel Function untuk seluruh API.
// Pelanggan (QR di meja): cek waktu main & tagihan, pesan F&B (masuk tagihan meja atau bayar langsung), panggil operator.
// Staf (wajib login): peta meja + timer, mulai/tambah/jeda/pindah/stop main, tagihan, kasir F&B, dapur, tarif & paket, laporan.
// Akun per orang (pemilik / kasir / dapur). Bisa jalan di Vercel + Postgres, atau di komputer kafe (lokal/server.mjs + PGlite).
import pg from "pg";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";

const { Pool } = pg;
const TAX_RATE = 0.10;          // PB1 (F&B)
const SERVICE_RATE = 0.05;      // service charge (F&B)
const QR_TTL_MIN = 10;          // masa berlaku QRIS dinamis
const CASH_TTL_MIN = 30;        // pesanan tunai belum dibayar dibatalkan otomatis
const MAX_QTY = 20;
const SESSION_HOURS = 12;
const TZ_MS = 7 * 3600e3;       // WIB (UTC+7, tanpa DST)
const DAY_START_H = 5;          // hari usaha dimulai 05:00 WIB (buka 11:00 – 03:00)

const DEFAULT_MENU = [
  ["f01","Paket FnB A","Paket",100000,"2 Nasi Goreng Spesial, 2 Ice Tea, 2 jam meja (all service)"],
  ["f02","Nasi Goreng Spesial","Makanan",30000,"Telur mata sapi, ayam, kerupuk, acar"],
  ["f03","Mie Goreng Spesial","Makanan",28000,"Mie telur, sayur, ayam suwir"],
  ["f04","Indomie Telur Kornet","Makanan",20000,"Rebus atau goreng"],
  ["f05","Roti Bakar Cokelat Keju","Camilan",20000,"Roti tebal, cokelat, keju parut"],
  ["f06","Kentang Goreng","Camilan",22000,"Saus sambal dan mayones"],
  ["f07","Pisang Goreng Keju","Camilan",20000,"Lima potong, keju dan susu kental"],
  ["f08","Ice Tea","Minuman",8000,"Gratis 1 untuk setiap main"],
  ["f09","Lemon Tea","Minuman",15000,"Panas atau es"],
  ["f10","Kopi Susu Gula Aren","Minuman",22000,"Andalan Canon Cafe"],
  ["f11","Americano","Minuman",20000,"Panas atau es"],
  ["f12","Cokelat","Minuman",22000,"Panas atau es"]
];
const DEFAULT_RESTO = [["Cafe 01","Canon Cafe"],["Cafe 02","Canon Cafe"],["Cafe 03","Canon Cafe"],["Cafe 04","Canon Cafe"]];
const DEFAULT_BILLIARD = [
  ...Array.from({ length: 10 }, (_, i) => ["P" + (i + 1), "Lantai 1", "pool"]),
  ["VIP 1","VIP Room","vip"],["VIP 2","VIP Room","vip"]
];
// [id, nama, menit, harga, jenis meja, hari (0=Min..6=Sab), jam mulai, jam akhir (jam usaha; 27 = 03:00), catatan]
const DEFAULT_PACKAGES = [
  ["pk1","Paket 2 Jam Siang",120,30000,"pool","0123456",11,14,"Mulai main 11:00–14:00"],
  ["pk2","Paket 2 Jam Sore",120,40000,"pool","0123456",14,17,"Mulai main 14:00–17:00"],
  ["pk3","Paket 2 Jam Malam",120,50000,"pool","0123456",17,27,"Mulai main 17:00–03:00"],
  ["pk4","Happy Hour Beli 1 Gratis 1 (Siang)",120,15000,"pool","123456",11,14,"Main 2 jam bayar 1 jam · Senin–Sabtu"],
  ["pk5","Happy Hour Beli 1 Gratis 1 (Sore)",120,20000,"pool","123456",14,17,"Main 2 jam bayar 1 jam · Senin–Sabtu"],
  ["pk6","Paket FnB A · 2 Jam Meja",120,0,"pool","0123456",11,27,"Meja gratis dengan pembelian Paket FnB A (Rp100.000)"]
];
// Tarif main loss per jam: [11–14, 14–17, 17–03]
const DEFAULT_RATES = { pool: [15000, 20000, 25000], vip: [25000, 30000, 35000], block: 15, minMin: 60, grace: 5 };
const BANDS = [["Siang", 11, 14], ["Sore", 14, 17], ["Malam", 17, 27]];

/* ---------------- infrastruktur ---------------- */
// Database: Postgres (DATABASE_URL, mis. Neon) atau penyedia lain yang dipasang lewat useDatabase()
// — dipakai mode lokal untuk PGlite. Penyedia cukup punya query(text, params) dan connect().
let pool = null, provider = null;
export function useDatabase(p) { provider = p; readyP = null; secretCache = null; }
function db() {
  if (provider) return provider;
  if (!process.env.DATABASE_URL) throw fail(503, "Database belum tersambung. Pasang Neon di Vercel dan hubungkan ke project ini, lalu deploy ulang.");
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, idleTimeoutMillis: 10000 });
    // Neon memutus koneksi idle (scale-to-zero). Tanpa listener ini, Node menganggapnya error fatal dan proses mati.
    pool.on("error", e => console.error("pg idle client:", e.message));
  }
  return pool;
}
const isLocal = () => process.env.KR_LOCAL === "1";
function fail(status, message, extra) { const e = new Error(message); e.status = status; e.expose = true; if (extra) e.extra = extra; return e; }
const token = (n = 9) => crypto.randomBytes(n).toString("base64url");
// Query di dalam tx() otomatis memakai koneksi transaksi itu (penting untuk PGlite yang hanya punya satu koneksi).
const txStore = new AsyncLocalStorage();
const q = (text, params) => (txStore.getStore() || db()).query(text, params);
async function tx(fn) {
  const c = await db().connect();
  try { await c.query("BEGIN"); const r = await txStore.run(c, () => fn(c)); await c.query("COMMIT"); return r; }
  catch (e) { try { await c.query("ROLLBACK"); } catch {} throw e; }
  finally { c.release(); }
}

let readyP = null;
function ready() {
  if (!readyP) readyP = migrate().catch(e => { readyP = null; throw e; });
  return readyP;
}
async function migrate() {
  await tx(async c => {
    await c.query("SELECT pg_advisory_xact_lock(820417)");
    await c.query(`
      CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value text NOT NULL);
      CREATE TABLE IF NOT EXISTS dining_tables (
        id text PRIMARY KEY, name text NOT NULL, area text, qr_token text NOT NULL UNIQUE,
        active boolean NOT NULL DEFAULT true, sort integer NOT NULL DEFAULT 0, created_at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE dining_tables ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'resto';
      ALTER TABLE dining_tables ADD COLUMN IF NOT EXISTS maint boolean NOT NULL DEFAULT false;
      ALTER TABLE dining_tables DROP CONSTRAINT IF EXISTS dining_tables_kind_check;
      ALTER TABLE dining_tables ADD CONSTRAINT dining_tables_kind_check CHECK (kind IN ('pool','vip','resto'));
      CREATE TABLE IF NOT EXISTS menu_items (
        id text PRIMARY KEY, name text NOT NULL, cat text NOT NULL, price integer NOT NULL CHECK (price > 0),
        descr text, available boolean NOT NULL DEFAULT true, sort integer NOT NULL DEFAULT 0,
        photo text, photo_ver integer NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS packages (
        id text PRIMARY KEY, name text NOT NULL, minutes integer NOT NULL CHECK (minutes BETWEEN 15 AND 720),
        price integer NOT NULL CHECK (price >= 0), kind text NOT NULL DEFAULT 'pool' CHECK (kind IN ('pool','vip','all')),
        days text NOT NULL DEFAULT '0123456', from_h integer NOT NULL DEFAULT 11, to_h integer NOT NULL DEFAULT 27,
        note text, active boolean NOT NULL DEFAULT true, sort integer NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS play_sessions (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL,
        table_id text NOT NULL REFERENCES dining_tables(id), table_name text NOT NULL,
        kind text NOT NULL CHECK (kind IN ('pool','vip')), mode text NOT NULL CHECK (mode IN ('paket','loss')),
        package_id text, package_name text, package_price integer NOT NULL DEFAULT 0 CHECK (package_price >= 0),
        planned_min integer NOT NULL DEFAULT 0, extra_min integer NOT NULL DEFAULT 0, extra_charge integer NOT NULL DEFAULT 0,
        customer_name text,
        status text NOT NULL DEFAULT 'main' CHECK (status IN ('main','jeda','tagihan','lunas','batal')),
        started_at timestamptz NOT NULL DEFAULT now(), paused_at timestamptz, paused_ms bigint NOT NULL DEFAULT 0,
        ended_at timestamptz, played_min integer, table_charge integer, fnb_total integer, total integer,
        pay_method text CHECK (pay_method IN ('tunai','qris')), pay_ref text, paid_at timestamptz, cancel_reason text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        CHECK (total IS NULL OR total = table_charge + fnb_total));
      CREATE UNIQUE INDEX IF NOT EXISTS play_one_active ON play_sessions (table_id) WHERE status IN ('main','jeda');
      CREATE INDEX IF NOT EXISTS play_open ON play_sessions (status) WHERE status IN ('main','jeda','tagihan');
      CREATE INDEX IF NOT EXISTS play_paid ON play_sessions (paid_at) WHERE status = 'lunas';
      CREATE TABLE IF NOT EXISTS orders (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), code text NOT NULL,
        table_id text NOT NULL REFERENCES dining_tables(id), table_name text NOT NULL,
        customer_name text, note text,
        subtotal integer NOT NULL, service integer NOT NULL, tax integer NOT NULL,
        total integer NOT NULL CHECK (total = subtotal + service + tax),
        pay_method text NOT NULL,
        pay_status text NOT NULL DEFAULT 'unpaid',
        status text NOT NULL DEFAULT 'menunggu_bayar' CHECK (status IN ('menunggu_bayar','antri','diproses','siap','selesai','batal')),
        device_session text NOT NULL, idem text NOT NULL UNIQUE, ip_hash text,
        pay_ref text, cancelled_by text,
        created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
        paid_at timestamptz, expires_at timestamptz);
      ALTER TABLE orders ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES play_sessions(id);
      ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_pay_method_check;
      ALTER TABLE orders ADD CONSTRAINT orders_pay_method_check CHECK (pay_method IN ('qris','tunai','tab'));
      ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_pay_status_check;
      ALTER TABLE orders ADD CONSTRAINT orders_pay_status_check CHECK (pay_status IN ('unpaid','paid','tab'));
      CREATE INDEX IF NOT EXISTS orders_board ON orders (created_at DESC);
      CREATE INDEX IF NOT EXISTS orders_session ON orders (device_session, created_at DESC);
      CREATE INDEX IF NOT EXISTS orders_play ON orders (session_id) WHERE session_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS orders_paid ON orders (paid_at) WHERE pay_status = 'paid';
      CREATE TABLE IF NOT EXISTS order_items (
        id bigserial PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id),
        menu_id text NOT NULL, name text NOT NULL, price integer NOT NULL,
        qty smallint NOT NULL CHECK (qty BETWEEN 1 AND 20));
      CREATE INDEX IF NOT EXISTS order_items_order ON order_items (order_id);
      CREATE TABLE IF NOT EXISTS waiter_calls (
        table_id text PRIMARY KEY REFERENCES dining_tables(id), table_name text NOT NULL,
        active boolean NOT NULL DEFAULT true, at timestamptz NOT NULL DEFAULT now());
      ALTER TABLE waiter_calls ADD COLUMN IF NOT EXISTS reason text NOT NULL DEFAULT 'pelayan';
      CREATE TABLE IF NOT EXISTS audit_log (
        id bigserial PRIMARY KEY, action text NOT NULL, entity_id text, detail jsonb, ip_hash text,
        at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS login_attempts (
        ip_hash text PRIMARY KEY, fails integer NOT NULL DEFAULT 0, window_start timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS staff_users (
        id text PRIMARY KEY, username text NOT NULL UNIQUE CHECK (username ~ '^[a-z0-9._-]{3,30}$'),
        name text NOT NULL, role text NOT NULL CHECK (role IN ('pemilik','kasir','dapur')),
        pass_hash text NOT NULL, active boolean NOT NULL DEFAULT true, token_ver integer NOT NULL DEFAULT 1,
        created_at timestamptz NOT NULL DEFAULT now(), last_login timestamptz);
      ALTER TABLE audit_log ADD COLUMN IF NOT EXISTS actor text;
      CREATE INDEX IF NOT EXISTS audit_at ON audit_log (at DESC);
    `);
    const { rows: [m] } = await c.query("SELECT count(*)::int AS n FROM menu_items");
    if (m.n === 0) {
      let i = 0;
      for (const [id, name, cat, price, descr] of DEFAULT_MENU)
        await c.query("INSERT INTO menu_items (id,name,cat,price,descr,sort) VALUES ($1,$2,$3,$4,$5,$6)", [id, name, cat, price, descr, i++]);
    }
    const { rows: [t] } = await c.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE kind IN ('pool','vip'))::int AS b FROM dining_tables");
    if (t.b === 0) {
      let i = 0;
      for (const [name, area, kind] of DEFAULT_BILLIARD)
        await c.query("INSERT INTO dining_tables (id,name,area,qr_token,sort,kind) VALUES ($1,$2,$3,$4,$5,$6)", ["t" + token(6), name, area, token(9), i++, kind]);
    }
    if (t.n === 0) {
      let i = 100;
      for (const [name, area] of DEFAULT_RESTO)
        await c.query("INSERT INTO dining_tables (id,name,area,qr_token,sort,kind) VALUES ($1,$2,$3,$4,$5,'resto')", ["t" + token(6), name, area, token(9), i++]);
    }
    const { rows: [p] } = await c.query("SELECT count(*)::int AS n FROM packages");
    if (p.n === 0) {
      let i = 0;
      for (const [id, name, minutes, price, kind, days, from, to, note] of DEFAULT_PACKAGES)
        await c.query("INSERT INTO packages (id,name,minutes,price,kind,days,from_h,to_h,note,sort) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)", [id, name, minutes, price, kind, days, from, to, note, i++]);
    }
    await c.query("INSERT INTO settings (key,value) VALUES ('brand','Canon Billiard') ON CONFLICT DO NOTHING");
    await c.query("INSERT INTO settings (key,value) VALUES ('rates',$1) ON CONFLICT DO NOTHING", [JSON.stringify(DEFAULT_RATES)]);
    // Kunci penanda tangan cookie staf: acak, disimpan di database (tidak bergantung pada password).
    await c.query("INSERT INTO settings (key,value) VALUES ('session_secret',$1) ON CONFLICT DO NOTHING", [crypto.randomBytes(32).toString("base64url")]);
    // Kode setup untuk membuat akun pemilik pertama (mode lokal; di Vercel dipakai STAFF_PASSWORD).
    const { rows: [u] } = await c.query("SELECT count(*)::int AS n FROM staff_users");
    if (u.n === 0) await c.query("INSERT INTO settings (key,value) VALUES ('setup_code',$1) ON CONFLICT DO NOTHING", [String(crypto.randomInt(100000, 1000000))]);
  });
}
// Untuk server lokal: tampilkan kode setup di layar selama akun pemilik belum dibuat.
export async function setupCode() {
  await ready();
  const { rows: [u] } = await q("SELECT count(*)::int AS n FROM staff_users");
  if (u.n > 0) return null;
  const env = process.env.STAFF_PASSWORD || "";
  if (env.length >= 8) return env;
  const { rows: [s] } = await q("SELECT value FROM settings WHERE key='setup_code'");
  return s?.value || null;
}
export { ready };

/* ---------------- helpers ---------------- */
function ipHash(req) {
  // Di jaringan lokal tidak ada proxy tepercaya: header X-Forwarded-For bisa dipalsukan, jadi pakai alamat soket.
  const fwd = isLocal() ? "" : String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const ip = fwd || req.socket?.remoteAddress || "";
  return crypto.createHash("sha256").update("kr-ip:" + ip).digest("hex").slice(0, 24);
}
function str(v, max, field) {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length > max) throw fail(400, `${field} terlalu panjang (maks. ${max} karakter).`);
  return s;
}
function need(re, v, msg) { if (typeof v !== "string" || !re.test(v)) throw fail(400, msg); return v; }
function int(v, min, max, msg) { const n = Number(v); if (!Number.isInteger(n) || n < min || n > max) throw fail(400, msg); return n; }
const RE_SESSION = /^[A-Za-z0-9_-]{16,64}$/;
const RE_TOKEN = /^[A-Za-z0-9_-]{6,40}$/;
const RE_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const RE_ID = /^[A-Za-z0-9_-]{2,40}$/;
const ms = d => (d ? new Date(d).getTime() : null);
const demoPay = () => process.env.DEMO_PAYMENTS === "1";
const brand = async () => (await q("SELECT value FROM settings WHERE key='brand'")).rows[0]?.value || "Canon Billiard";

/* ---------------- waktu usaha & tarif ---------------- */
// Jam usaha: 00:00–04:59 dihitung 24–28 supaya 17:00–03:00 jadi satu rentang.
export function bizHour(t) { const d = new Date(t + TZ_MS); const h = d.getUTCHours() + d.getUTCMinutes() / 60; return h < DAY_START_H ? h + 24 : h; }
export function bizWeekday(t) { return new Date(t + TZ_MS - DAY_START_H * 3600e3).getUTCDay(); }
export function bizDate(t) { return new Date(t + TZ_MS - DAY_START_H * 3600e3).toISOString().slice(0, 10); }
function bandIndex(h) { return h >= 11 && h < 14 ? 0 : h >= 14 && h < 17 ? 1 : 2; }
export function rateAt(kind, t, R) { const arr = R[kind] || R.pool; return arr[bandIndex(bizHour(t))]; }
// Biaya `minutes` menit mulai `startMs`, per menit mengikuti tarif jam berjalan, dibulatkan ke atas Rp500.
export function chargeRange(kind, startMs, minutes, R) {
  let s = 0;
  for (let i = 0; i < minutes; i++) s += rateAt(kind, startMs + i * 60000, R) / 60;
  return Math.ceil(Math.round(s) / 500) * 500;
}
function pkgAvailable(p, kind, t) {
  if (!p || !p.active) return false;
  if (p.kind !== "all" && p.kind !== kind) return false;
  const h = bizHour(t);
  return String(p.days).includes(String(bizWeekday(t))) && h >= p.from_h && h < p.to_h;
}
async function getRates(c) {
  const { rows: [r] } = await (c || db()).query("SELECT value FROM settings WHERE key='rates'");
  let v = {}; try { v = JSON.parse(r?.value || "{}"); } catch {}
  return { ...DEFAULT_RATES, ...v };
}
// Hitung status sesi main pada waktu `now`.
export function sessionCalc(s, R, now) {
  const start = ms(s.started_at);
  const end = s.ended_at ? ms(s.ended_at) : s.paused_at ? ms(s.paused_at) : now;
  const elapsedMs = Math.max(0, end - start - Number(s.paused_ms || 0));
  const elapsedMin = elapsedMs / 60000;
  const planMin = s.mode === "paket" ? s.planned_min + s.extra_min : 0;
  let charge, overtime = 0;
  if (s.mode === "loss") {
    const billable = Math.max(R.minMin, Math.ceil(elapsedMin / R.block) * R.block);
    charge = chargeRange(s.kind, start, billable, R);
  } else {
    const over = elapsedMin - planMin;
    if (over > R.grace) overtime = chargeRange(s.kind, start + Number(s.paused_ms || 0) + planMin * 60000, Math.ceil(over / R.block) * R.block, R);
    charge = s.package_price + s.extra_charge + overtime;
  }
  return { elapsedSec: Math.floor(elapsedMs / 1000), planSec: planMin * 60, charge, overtime, playedMin: Math.round(elapsedMin) };
}
function sessionOut(s, fnb, R, now) {
  const live = ["main", "jeda"].includes(s.status);
  const k = live ? sessionCalc(s, R, now) : { elapsedSec: (s.played_min || 0) * 60, planSec: (s.planned_min + s.extra_min) * 60, charge: s.table_charge || 0, overtime: 0 };
  const f = s.status === "lunas" ? (s.fnb_total || 0) : Number(fnb || 0);
  return {
    id: s.id, code: s.code, tableId: s.table_id, tableName: s.table_name, kind: s.kind, mode: s.mode,
    packageName: s.package_name || "", packagePrice: s.package_price, extraMin: s.extra_min, extraCharge: s.extra_charge,
    customerName: s.customer_name || "", status: s.status, startedAt: ms(s.started_at), endedAt: ms(s.ended_at),
    elapsedSec: k.elapsedSec, planSec: k.planSec, tableCharge: k.charge, overtime: k.overtime, fnbTotal: f,
    total: k.charge + f, payMethod: s.pay_method || "", payRef: s.pay_ref || "", paidAt: ms(s.paid_at)
  };
}
const SESS_SQL = `SELECT s.*, coalesce(f.fnb,0)::int AS fnb FROM play_sessions s
  LEFT JOIN (SELECT session_id, sum(total) AS fnb FROM orders WHERE session_id IS NOT NULL AND status <> 'batal' GROUP BY 1) f ON f.session_id = s.id`;
function pkgOut(p, kind, now) {
  return { id: p.id, name: p.name, minutes: p.minutes, price: p.price, kind: p.kind, days: p.days, fromH: p.from_h, toH: p.to_h,
    note: p.note || "", active: p.active, availableNow: kind ? pkgAvailable(p, kind, now) : undefined };
}

function menuOut(r) {
  return { id: r.id, name: r.name, cat: r.cat, price: r.price, desc: r.descr || "", available: r.available,
    photoUrl: r.has_photo ? `/api?photo=${encodeURIComponent(r.id)}&v=${r.photo_ver}` : null };
}
const MENU_SQL = "SELECT id,name,cat,price,descr,available,sort,photo_ver,(photo IS NOT NULL AND photo <> '') AS has_photo FROM menu_items ORDER BY sort, name";

async function loadOrders(where, params, limit = 300) {
  const { rows } = await q(`SELECT * FROM orders WHERE ${where} ORDER BY created_at DESC LIMIT ${limit}`, params);
  if (!rows.length) return [];
  const { rows: items } = await q("SELECT order_id, menu_id, name, price, qty FROM order_items WHERE order_id = ANY($1::uuid[]) ORDER BY id", [rows.map(r => r.id)]);
  const by = new Map(rows.map(r => [r.id, []]));
  for (const i of items) by.get(i.order_id)?.push({ menuId: i.menu_id, name: i.name, price: i.price, qty: i.qty });
  return rows.map(r => ({
    id: r.id, code: r.code, tableId: r.table_id, tableName: r.table_name,
    customerName: r.customer_name || "", note: r.note || "",
    subtotal: r.subtotal, service: r.service, tax: r.tax, total: r.total,
    payMethod: r.pay_method, payStatus: r.pay_status, status: r.status, payRef: r.pay_ref || "",
    cancelledBy: r.cancelled_by || "", sessionId: r.session_id || null,
    createdAt: ms(r.created_at), paidAt: ms(r.paid_at), expiresAt: ms(r.expires_at), items: by.get(r.id) || []
  }));
}
async function tableByToken(tok) {
  need(RE_TOKEN, tok, "Kode QR tidak valid.");
  const { rows: [t] } = await q("SELECT id,name,area,kind,maint FROM dining_tables WHERE qr_token=$1 AND active", [tok]);
  if (!t) throw fail(404, "QR tidak dikenali. Minta bantuan kasir, dan jangan membayar ke QR lain.");
  return t;
}
// Sesi main yang sedang berjalan / menunggu bayar di meja ini (untuk layar pelanggan; tanpa nama pemain).
async function playOf(t) {
  if (!["pool", "vip"].includes(t.kind)) return null;
  const { rows: [s] } = await q(`${SESS_SQL} WHERE s.table_id=$1 AND (s.status IN ('main','jeda') OR (s.status='tagihan' AND s.ended_at > now() - interval '3 hours'))
    ORDER BY s.status IN ('main','jeda') DESC, s.started_at DESC LIMIT 1`, [t.id]);
  if (!s) return null;
  const o = sessionOut(s, s.fnb, await getRates(), Date.now());
  delete o.customerName; delete o.payRef;
  return o;
}
async function audit(req, action, entityId, detail, actor) {
  await q("INSERT INTO audit_log (action, entity_id, detail, ip_hash, actor) VALUES ($1,$2,$3,$4,$5)",
    [action, entityId || null, detail ? JSON.stringify(detail) : null, ipHash(req), actor || req.user?.username || null]);
}
function uniqueViolation(e) { return e && e.code === "23505"; }

/* ---------------- laporan ---------------- */
async function report(date) {
  // Hari usaha = 05:00 WIB tanggal itu s.d. 05:00 WIB besoknya (buka 11:00–03:00).
  const inR = col => `${col} >= (($1::date + time '05:00') AT TIME ZONE 'Asia/Jakarta') AND ${col} < (($1::date + 1 + time '05:00') AT TIME ZONE 'Asia/Jakarta')`;
  const [{ rows: [ses] }, { rows: [fnb] }, { rows: perTable }, { rows: hours }, { rows: top }, { rows: [pay] }] = await Promise.all([
    q(`SELECT count(*)::int AS n, coalesce(sum(table_charge),0)::int AS tbl, coalesce(sum(played_min),0)::int AS mins FROM play_sessions WHERE status='lunas' AND ${inR("paid_at")}`, [date]),
    q(`SELECT count(*)::int AS n, coalesce(sum(total),0)::int AS total FROM orders WHERE pay_status='paid' AND ${inR("paid_at")}`, [date]),
    q(`SELECT table_name AS name, kind, count(*)::int AS n, coalesce(sum(played_min),0)::int AS mins, coalesce(sum(table_charge),0)::int AS tbl
         FROM play_sessions WHERE status='lunas' AND ${inR("paid_at")} GROUP BY 1,2 ORDER BY 1`, [date]),
    q(`SELECT extract(hour FROM started_at AT TIME ZONE 'Asia/Jakarta')::int AS h, count(*)::int AS n
         FROM play_sessions WHERE status IN ('lunas','tagihan','main','jeda') AND ${inR("started_at")} GROUP BY 1`, [date]),
    q(`SELECT i.name, sum(i.qty)::int AS qty, sum(i.qty*i.price)::int AS amount FROM order_items i JOIN orders o ON o.id=i.order_id
         WHERE o.pay_status='paid' AND ${inR("o.paid_at")} GROUP BY 1 ORDER BY 2 DESC, 3 DESC LIMIT 5`, [date]),
    q(`SELECT
         (SELECT coalesce(sum(total),0) FROM play_sessions WHERE status='lunas' AND pay_method='tunai' AND ${inR("paid_at")})
         + (SELECT coalesce(sum(total),0) FROM orders WHERE pay_status='paid' AND pay_method='tunai' AND ${inR("paid_at")}) AS tunai,
         (SELECT coalesce(sum(total),0) FROM play_sessions WHERE status='lunas' AND pay_method='qris' AND ${inR("paid_at")})
         + (SELECT coalesce(sum(total),0) FROM orders WHERE pay_status='paid' AND pay_method='qris' AND ${inR("paid_at")}) AS qris`, [date])
  ]);
  const { rows: tables } = await q("SELECT name, kind FROM dining_tables WHERE active AND kind IN ('pool','vip') ORDER BY sort, name");
  const by = new Map(perTable.map(r => [r.name, r]));
  const openMin = 16 * 60; // 11:00–03:00
  return {
    date, tableRevenue: ses.tbl, fnbRevenue: fnb.total, total: ses.tbl + fnb.total, sessions: ses.n, fnbOrders: fnb.n,
    avgMin: ses.n ? Math.round(ses.mins / ses.n) : 0, tunai: Number(pay.tunai), qris: Number(pay.qris),
    tables: tables.map(t => { const r = by.get(t.name) || { n: 0, mins: 0, tbl: 0 }; return { name: t.name, kind: t.kind, sessions: r.n, minutes: r.mins, revenue: r.tbl, util: Math.min(1, r.mins / openMin) }; }),
    hours: Array.from({ length: 24 }, (_, h) => ({ h, n: hours.find(x => x.h === h)?.n || 0 })),
    topItems: top
  };
}

/* ---------------- akun & sesi staf ---------------- */
// Peran: pemilik = semua; kasir = operasional meja, kasir, dapur; dapur = layar dapur & stok menu.
const ROLES = ["pemilik", "kasir", "dapur"];
const ROLE_LABEL = { pemilik: "Pemilik", kasir: "Kasir", dapur: "Dapur" };
const ROLE_OPS = {
  kasir: new Set(["board", "status", "cashpaid", "resolveCall", "tarif", "sessionStart", "sessionExtend", "sessionPause", "sessionResume",
    "sessionMove", "sessionStop", "sessionPay", "sessionCancel", "sessionDetail", "tableMaint", "menuAll", "menuUpdate", "passwordChange"]),
  dapur: new Set(["board", "status", "menuAll", "menuUpdate", "passwordChange"])
};
const canDo = (role, op) => role === "pemilik" || !!ROLE_OPS[role]?.has(op);
const RE_USER = /^[a-z0-9._-]{3,30}$/;
const SCRYPT = { N: 16384, r: 8, p: 1, len: 32 };
function scryptAsync(pw, salt, o) {
  return new Promise((ok, no) => crypto.scrypt(pw, salt, o.len, { N: o.N, r: o.r, p: o.p, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? no(e) : ok(k)));
}
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const k = await scryptAsync(pw, salt, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${k.toString("base64url")}`;
}
async function verifyPassword(pw, stored) {
  const [alg, N, r, p, salt, hash] = String(stored || "").split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64url");
  const got = await scryptAsync(String(pw), Buffer.from(salt, "base64url"), { N: Number(N), r: Number(r), p: Number(p), len: want.length });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
// Hash palsu supaya waktu respons sama meski username tidak ada.
let dummyHash = null;
async function checkLogin(username, pw) {
  const { rows: [u] } = await q("SELECT * FROM staff_users WHERE username=$1", [username]);
  if (!dummyHash) dummyHash = await hashPassword("tidak-dipakai-" + token(6));
  const ok = await verifyPassword(pw, u ? u.pass_hash : dummyHash);
  return ok && u && u.active ? u : null;
}
function newPassword(v, label = "Password") {
  const pw = typeof v === "string" ? v : "";
  if (pw.length < 8) throw fail(400, `${label} minimal 8 karakter.`);
  if (pw.length > 128) throw fail(400, `${label} terlalu panjang.`);
  return pw;
}
let secretCache = null;
async function sessKey() {
  if (!secretCache) {
    const { rows: [s] } = await q("SELECT value FROM settings WHERE key='session_secret'");
    secretCache = crypto.createHash("sha256").update("kr-session:" + (s?.value || "")).digest();
  }
  return secretCache;
}
async function signSession(u) {
  const p = Buffer.from(JSON.stringify({ u: u.id, v: u.token_ver, e: Date.now() + SESSION_HOURS * 3600e3 })).toString("base64url");
  return p + "." + crypto.createHmac("sha256", await sessKey()).update(p).digest("base64url");
}
function readCookie(req, name) {
  for (const part of String(req.headers.cookie || "").split(";")) {
    const i = part.indexOf("="); if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
// Akun staf dari cookie: tanda tangan valid, belum kedaluwarsa, akun aktif, dan versi token sama
// (ganti password / nonaktifkan akun / ganti peran langsung mengeluarkan semua sesi lama orang itu).
async function staffUser(req) {
  const tok = readCookie(req, "kr_staff"); if (!tok) return null;
  const [p, mac] = tok.split("."); if (!p || !mac) return null;
  const good = Buffer.from(crypto.createHmac("sha256", await sessKey()).update(p).digest("base64url"));
  const got = Buffer.from(mac);
  if (got.length !== good.length || !crypto.timingSafeEqual(got, good)) return null;
  let d; try { d = JSON.parse(Buffer.from(p, "base64url").toString()); } catch { return null; }
  if (!d || !(Number(d.e) > Date.now()) || typeof d.u !== "string") return null;
  const { rows: [u] } = await q("SELECT id, username, name, role, active, token_ver FROM staff_users WHERE id=$1", [d.u]);
  return u && u.active && u.token_ver === d.v ? u : null;
}
// Cookie "Secure" wajib di HTTPS (Vercel). Di WiFi kafe server lokal memakai http biasa,
// dan browser menolak cookie Secure lewat http, jadi atribut itu hanya dipasang bila koneksinya HTTPS.
function setSessionCookie(req, res, value, maxAge) {
  const secure = !isLocal() || !!req.socket?.encrypted;
  res.setHeader("Set-Cookie", `kr_staff=${value}; HttpOnly;${secure ? " Secure;" : ""} SameSite=Strict; Path=/; Max-Age=${maxAge}`);
}
async function loginRateCheck(ip) {
  const { rows: [a] } = await q("SELECT fails, window_start > now() - interval '15 minutes' AS recent FROM login_attempts WHERE ip_hash=$1", [ip]);
  if (a && a.recent && a.fails >= 5) throw fail(429, "Terlalu banyak percobaan. Coba lagi 15 menit lagi.");
}
async function loginFailed(ip) {
  await q(`INSERT INTO login_attempts (ip_hash, fails, window_start) VALUES ($1,1,now())
           ON CONFLICT (ip_hash) DO UPDATE SET
             fails = CASE WHEN login_attempts.window_start > now() - interval '15 minutes' THEN login_attempts.fails + 1 ELSE 1 END,
             window_start = CASE WHEN login_attempts.window_start > now() - interval '15 minutes' THEN login_attempts.window_start ELSE now() END`, [ip]);
}
const userOut = u => ({ id: u.id, username: u.username, name: u.name, role: u.role, roleLabel: ROLE_LABEL[u.role],
  active: u.active, lastLogin: ms(u.last_login), createdAt: ms(u.created_at) });
const publicUrl = () => String(process.env.PUBLIC_URL || process.env.KR_PUBLIC_URL || "").replace(/\/+$/, "");

/* ---------------- operasi publik (pelanggan) ---------------- */
const CALL_REASONS = ["pelayan", "mulai", "perpanjang", "bill"];
const PUBLIC = {
  async table(b) {
    const t = await tableByToken(b.token);
    const { rows } = await q(MENU_SQL);
    const now = Date.now();
    let packages = [];
    if (["pool", "vip"].includes(t.kind)) {
      const { rows: ps } = await q("SELECT * FROM packages WHERE active ORDER BY sort, name");
      packages = ps.filter(p => p.kind === "all" || p.kind === t.kind).map(p => pkgOut(p, t.kind, now));
    }
    const R = await getRates();
    return { table: { id: t.id, name: t.name, area: t.area, kind: t.kind, maint: t.maint }, brand: await brand(), demoPay: demoPay(),
      menu: rows.map(menuOut), play: await playOf(t), packages, rates: { pool: R.pool, vip: R.vip, block: R.block, minMin: R.minMin }, bands: BANDS };
  },

  async order(b, req) {
    const t = await tableByToken(b.token);
    const session = need(RE_SESSION, b.session, "Sesi tidak valid. Muat ulang halaman.");
    const idem = need(/^[A-Za-z0-9_-]{8,64}$/, b.idem, "Permintaan tidak valid.");
    const pay = ["tunai", "qris", "tab"].includes(b.pay) ? b.pay : null;
    if (!pay) throw fail(400, "Pilih cara bayar.");
    if (pay === "qris" && !demoPay()) throw fail(400, "Pembayaran QRIS belum aktif. Pilih bayar di kasir.");
    const name = str(b.name, 40, "Nama"), note = str(b.note, 200, "Catatan");
    if (!Array.isArray(b.items) || !b.items.length || b.items.length > 30) throw fail(400, "Keranjang kosong atau terlalu banyak item.");
    const want = new Map();
    for (const it of b.items) {
      const id = need(RE_ID, it && it.menuId, "Item tidak valid.");
      const qty = Number(it.qty);
      if (!Number.isInteger(qty) || qty < 1) throw fail(400, "Jumlah item tidak valid.");
      want.set(id, Math.min(MAX_QTY, (want.get(id) || 0) + qty));
    }
    const ip = ipHash(req);
    return await tx(async c => {
      const { rows: [dupe] } = await c.query("SELECT id FROM orders WHERE idem=$1", [idem]);
      if (dupe) return { order: (await loadOrders("id=$1", [dupe.id]))[0] };
      let playId = null;
      if (pay === "tab") {
        // Kunci sesi agar tidak bisa distop/dibayar bersamaan dengan pesanan masuk.
        const { rows: [s] } = await c.query("SELECT id FROM play_sessions WHERE table_id=$1 AND status IN ('main','jeda') FOR UPDATE", [t.id]);
        if (!s) throw fail(409, "Meja ini belum mulai main, jadi pesanan belum bisa masuk tagihan meja. Pilih bayar di kasir.", { refresh: true });
        playId = s.id;
      } else {
        const { rows: [pending] } = await c.query(
          `SELECT id, code FROM orders WHERE device_session=$1 AND status='menunggu_bayar'
             AND ((pay_method='qris' AND expires_at > now()) OR (pay_method='tunai' AND created_at > now() - interval '${CASH_TTL_MIN} minutes'))
           LIMIT 1`, [session]);
        if (pending) throw fail(409, `Selesaikan dulu pembayaran pesanan ${pending.code}.`, { orderId: pending.id });
      }
      const { rows: [rate] } = await c.query("SELECT count(*)::int AS n FROM orders WHERE ip_hash=$1 AND created_at > now() - interval '10 minutes'", [ip]);
      if (rate.n >= 8) throw fail(429, "Terlalu banyak pesanan dari perangkat ini. Tunggu beberapa menit atau pesan di kasir.");
      const { rows: menu } = await c.query("SELECT id,name,price,available FROM menu_items WHERE id = ANY($1::text[])", [[...want.keys()]]);
      const byId = new Map(menu.map(m => [m.id, m]));
      const items = [];
      for (const [id, qty] of want) {
        const m = byId.get(id);
        if (!m) throw fail(409, "Ada menu yang sudah tidak tersedia. Muat ulang menu.", { refresh: true });
        if (!m.available) throw fail(409, `${m.name} baru saja habis. Hapus dari keranjang dulu.`, { refresh: true });
        items.push({ id, name: m.name, price: m.price, qty });
      }
      const subtotal = items.reduce((s, i) => s + i.price * i.qty, 0);
      const service = Math.round(subtotal * SERVICE_RATE);
      const tax = Math.round((subtotal + service) * TAX_RATE);
      const total = subtotal + service + tax;
      const prefix = t.kind === "resto" ? "C" : "B";
      let code = null;
      for (let k = 0; k < 6 && !code; k++) {
        const cand = prefix + "-" + crypto.randomInt(100, 1000);
        const { rows: [x] } = await c.query("SELECT 1 FROM orders WHERE code=$1 AND created_at > now() - interval '18 hours'", [cand]);
        if (!x) code = cand;
      }
      code = code || prefix + "-" + crypto.randomInt(1000, 10000);
      const tab = pay === "tab";
      const { rows: [o] } = await c.query(
        `INSERT INTO orders (code, table_id, table_name, customer_name, note, subtotal, service, tax, total, pay_method,
           device_session, idem, ip_hash, expires_at, session_id, status, pay_status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13, CASE WHEN $10='qris' THEN now() + interval '${QR_TTL_MIN} minutes' END, $14, $15, $16)
         RETURNING id`,
        [code, t.id, t.name, name || null, note || null, subtotal, service, tax, total, pay, session, idem, ip, playId,
          tab ? "antri" : "menunggu_bayar", tab ? "tab" : "unpaid"]);
      for (const i of items)
        await c.query("INSERT INTO order_items (order_id, menu_id, name, price, qty) VALUES ($1,$2,$3,$4,$5)", [o.id, i.id, i.name, i.price, i.qty]);
      return { orderId: o.id };
    }).then(async r => r.order ? r : { order: (await loadOrders("id=$1", [r.orderId]))[0] });
  },

  async mine(b) {
    const t = await tableByToken(b.token);
    const session = need(RE_SESSION, b.session, "Sesi tidak valid.");
    return { orders: await loadOrders("device_session=$1 AND table_id=$2 AND created_at > now() - interval '24 hours'", [session, t.id], 20), play: await playOf(t) };
  },

  async cancel(b) {
    const session = need(RE_SESSION, b.session, "Sesi tidak valid.");
    const id = need(RE_UUID, b.id, "Pesanan tidak valid.");
    const { rowCount } = await q("UPDATE orders SET status='batal', cancelled_by='pelanggan', updated_at=now() WHERE id=$1 AND device_session=$2 AND status='menunggu_bayar'", [id, session]);
    if (!rowCount) throw fail(409, "Pesanan ini sudah dibayar atau sudah dibatalkan.");
    return { ok: true };
  },

  async simpay(b) {
    if (!demoPay()) throw fail(403, "Simulasi pembayaran dimatikan.");
    const session = need(RE_SESSION, b.session, "Sesi tidak valid.");
    const id = need(RE_UUID, b.id, "Pesanan tidak valid.");
    const { rowCount } = await q(
      `UPDATE orders SET pay_status='paid', status='antri', paid_at=now(), updated_at=now(), pay_ref=$3
        WHERE id=$1 AND device_session=$2 AND status='menunggu_bayar' AND pay_method='qris' AND expires_at > now()`,
      [id, session, "SIM-QRIS-" + token(6).toUpperCase()]);
    if (!rowCount) throw fail(409, "QR sudah kedaluwarsa atau pesanan sudah diproses.");
    return { ok: true };
  },

  async renew(b) {
    const session = need(RE_SESSION, b.session, "Sesi tidak valid.");
    const id = need(RE_UUID, b.id, "Pesanan tidak valid.");
    const { rowCount } = await q(
      `UPDATE orders SET expires_at = now() + interval '${QR_TTL_MIN} minutes', updated_at=now()
        WHERE id=$1 AND device_session=$2 AND status='menunggu_bayar' AND pay_method='qris' AND created_at > now() - interval '1 hour'`, [id, session]);
    if (!rowCount) throw fail(409, "Pesanan ini tidak menunggu pembayaran.");
    return { ok: true };
  },

  async call(b) {
    const t = await tableByToken(b.token);
    const reason = CALL_REASONS.includes(b.reason) ? b.reason : "pelayan";
    await q(`INSERT INTO waiter_calls (table_id, table_name, active, at, reason) VALUES ($1,$2,true,now(),$3)
             ON CONFLICT (table_id) DO UPDATE SET active=true, at=now(), table_name=EXCLUDED.table_name, reason=EXCLUDED.reason
             WHERE waiter_calls.active=false OR waiter_calls.at < now() - interval '60 seconds' OR waiter_calls.reason <> EXCLUDED.reason`, [t.id, t.name, reason]);
    return { ok: true };
  },

  async me(b, req) {
    const u = await staffUser(req);
    const { rows: [n] } = await q("SELECT count(*)::int AS n FROM staff_users");
    return { staff: !!u, user: u ? userOut(u) : null, setup: n.n === 0, local: isLocal(), publicUrl: publicUrl(), brand: await brand() };
  },

  async login(b, req, res) {
    const ip = ipHash(req);
    await loginRateCheck(ip);
    const username = String(b.username || "").trim().toLowerCase().slice(0, 40);
    const u = RE_USER.test(username) ? await checkLogin(username, String(b.password || "").slice(0, 200)) : null;
    if (!u) {
      await loginFailed(ip);
      await audit(req, "login_gagal", null, { username }, username || null);
      throw fail(401, "Username atau password salah.");
    }
    await q("DELETE FROM login_attempts WHERE ip_hash=$1", [ip]);
    await q("UPDATE staff_users SET last_login=now() WHERE id=$1", [u.id]);
    setSessionCookie(req, res, await signSession(u), SESSION_HOURS * 3600);
    await audit(req, "login", null, null, u.username);
    return { staff: true, user: userOut(u) };
  },

  // Membuat akun pemilik pertama. Hanya bisa sekali (selama belum ada akun) dan wajib kode setup:
  // di server lokal kode tampil di layar komputer server; di Vercel pakai nilai STAFF_PASSWORD.
  async setup(b, req, res) {
    const ip = ipHash(req);
    await loginRateCheck(ip);
    const code = await setupCode();
    if (!code) throw fail(409, "Akun pemilik sudah dibuat. Silakan masuk.");
    const given = crypto.createHash("sha256").update(String(b.code || "")).digest();
    if (!crypto.timingSafeEqual(given, crypto.createHash("sha256").update(code).digest())) {
      await loginFailed(ip);
      await audit(req, "setup_gagal");
      throw fail(401, isLocal()
        ? "Kode setup salah. Pakai 6 angka setelah tulisan KODE SETUP di jendela server (bukan angka di nama file backup), atau buka file data\\KODE-SETUP.txt di folder aplikasi."
        : "Kode setup salah.");
    }
    const name = str(b.name, 40, "Nama"); if (!name) throw fail(400, "Nama wajib diisi.");
    const username = need(RE_USER, String(b.username || "").trim().toLowerCase(), "Username 3–30 karakter: huruf kecil, angka, titik, minus, atau garis bawah.");
    const hash = await hashPassword(newPassword(b.password));
    const u = await tx(async c => {
      await c.query("SELECT pg_advisory_xact_lock(820418)");
      const { rows: [n] } = await c.query("SELECT count(*)::int AS n FROM staff_users");
      if (n.n > 0) throw fail(409, "Akun pemilik sudah dibuat. Silakan masuk.");
      const { rows: [x] } = await c.query(
        "INSERT INTO staff_users (id, username, name, role, pass_hash, last_login) VALUES ($1,$2,$3,'pemilik',$4,now()) RETURNING *",
        ["u" + token(6), username, name, hash]);
      await c.query("DELETE FROM settings WHERE key='setup_code'");
      return x;
    });
    await q("DELETE FROM login_attempts WHERE ip_hash=$1", [ip]);
    setSessionCookie(req, res, await signSession(u), SESSION_HOURS * 3600);
    await audit(req, "buat_pemilik", null, { username }, u.username);
    return { staff: true, user: userOut(u) };
  },

  async logout(b, req, res) { setSessionCookie(req, res, "", 0); return { staff: false }; }
};

/* ---------------- operasi staf ---------------- */
const NEXT = { diproses: ["antri"], siap: ["diproses"], selesai: ["siap"], batal: ["menunggu_bayar"] };
async function lockSession(c, id, statuses) {
  const { rows: [s] } = await c.query("SELECT * FROM play_sessions WHERE id=$1 AND status = ANY($2::text[]) FOR UPDATE", [id, statuses]);
  if (!s) throw fail(409, "Status meja sudah berubah. Daftar dimuat ulang.");
  return s;
}
async function freeTable(c, id) {
  const { rows: [t] } = await c.query("SELECT id,name,kind,maint FROM dining_tables WHERE id=$1 AND active", [id]);
  if (!t) throw fail(404, "Meja tidak ditemukan.");
  if (!["pool", "vip"].includes(t.kind)) throw fail(400, `${t.name} adalah meja cafe, bukan meja billiard.`);
  if (t.maint) throw fail(409, `${t.name} sedang perawatan.`);
  return t;
}
const STAFF = {
  async board(b, req) {
    await q(`UPDATE orders SET status='batal', cancelled_by='sistem', updated_at=now()
              WHERE status='menunggu_bayar' AND ((pay_method='tunai' AND created_at < now() - interval '${CASH_TTL_MIN} minutes')
                 OR (pay_method='qris' AND expires_at < now() - interval '30 minutes'))`);
    const now = Date.now();
    const R = await getRates();
    const [orders, { rows: calls }, { rows: tables }, { rows: sess }] = await Promise.all([
      loadOrders("created_at > now() - interval '24 hours' OR status IN ('antri','diproses','siap')", []),
      q("SELECT table_id, table_name, at, reason FROM waiter_calls WHERE active ORDER BY at"),
      q("SELECT id,name,area,kind,maint FROM dining_tables WHERE active ORDER BY sort, name"),
      q(`${SESS_SQL} WHERE s.status IN ('main','jeda','tagihan') ORDER BY s.started_at`)
    ]);
    return {
      now, orders, brand: await brand(), demoPay: demoPay(),
      calls: calls.map(c => ({ tableId: c.table_id, tableName: c.table_name, at: ms(c.at), reason: c.reason })),
      floor: tables.map(t => ({ id: t.id, name: t.name, area: t.area || "", kind: t.kind, maint: t.maint })),
      sessions: sess.map(s => sessionOut(s, s.fnb, R, now)),
      // Ringkasan pendapatan tidak dikirim ke akun dapur.
      today: req.user?.role === "dapur" ? null : await report(bizDate(now))
    };
  },
  async status(b, req) {
    const id = need(RE_UUID, b.id, "Pesanan tidak valid.");
    if (typeof b.to !== "string" || !Object.hasOwn(NEXT, b.to)) throw fail(400, "Status tidak valid.");
    if (req.user?.role === "dapur" && !["diproses", "siap"].includes(b.to)) throw fail(403, "Akun dapur hanya bisa menandai pesanan dibuat dan siap.");
    // Pesanan "masuk tagihan meja" belum dibayar, jadi masih boleh dibatalkan selama belum mulai dibuat.
    const cond = b.to === "batal" ? "(status='menunggu_bayar' OR (status='antri' AND pay_status='tab'))" : "status = ANY($3::text[])";
    const params = b.to === "batal" ? [id, b.to] : [id, b.to, NEXT[b.to]];
    const { rows: [o] } = await q(
      `UPDATE orders SET status=$2, updated_at=now(), cancelled_by = CASE WHEN $2='batal' THEN 'kasir' ELSE cancelled_by END
        WHERE id=$1 AND ${cond} RETURNING code`, params);
    if (!o) throw fail(409, "Status pesanan sudah berubah. Daftar dimuat ulang.");
    await audit(req, "status_" + b.to, id, { code: o.code });
    return { ok: true };
  },
  // Pesanan "bayar di kasir": kasir menerima tunai, atau pelanggan scan QRIS statis kasir
  // (ditekan setelah notifikasi dana masuk terlihat di HP/EDC kasir).
  async cashpaid(b, req) {
    const id = need(RE_UUID, b.id, "Pesanan tidak valid.");
    const qris = b.method === "qris";
    const { rows: [o] } = await q(
      `UPDATE orders SET pay_status='paid', status='antri', paid_at=now(), updated_at=now(), pay_ref=$2, pay_method=$3
        WHERE id=$1 AND status='menunggu_bayar' AND pay_method='tunai' RETURNING code, total`, [id, qris ? "QRIS-KASIR" : "TUNAI", qris ? "qris" : "tunai"]);
    if (!o) throw fail(409, "Pesanan ini sudah dibayar atau dibatalkan.");
    await audit(req, qris ? "terima_qris_kasir" : "terima_tunai", id, { code: o.code, total: o.total });
    return { ok: true };
  },
  async resolveCall(b) {
    const id = need(RE_ID, b.id, "Meja tidak valid.");
    await q("UPDATE waiter_calls SET active=false WHERE table_id=$1", [id]);
    return { ok: true };
  },

  /* ----- sesi main billiard ----- */
  async tarif() {
    const now = Date.now();
    const { rows } = await q("SELECT * FROM packages ORDER BY sort, name");
    return { rates: await getRates(), bands: BANDS, packages: rows.map(p => ({ ...pkgOut(p, null, now), availPool: pkgAvailable(p, "pool", now), availVip: pkgAvailable(p, "vip", now) })) };
  },
  async sessionStart(b, req) {
    const tableId = need(RE_ID, b.tableId, "Meja tidak valid.");
    const mode = b.mode === "paket" ? "paket" : b.mode === "loss" ? "loss" : null;
    if (!mode) throw fail(400, "Pilih paket atau main loss.");
    const name = str(b.name, 40, "Nama pemain");
    const now = Date.now();
    const s = await tx(async c => {
      const t = await freeTable(c, tableId);
      let p = null;
      if (mode === "paket") {
        const { rows: [x] } = await c.query("SELECT * FROM packages WHERE id=$1", [need(RE_ID, b.packageId, "Paket tidak valid.")]);
        if (!pkgAvailable(x, t.kind, now)) throw fail(409, "Paket ini tidak berlaku untuk meja ini atau jam sekarang.");
        p = x;
      }
      try {
        const { rows: [s] } = await c.query(
          `INSERT INTO play_sessions (code, table_id, table_name, kind, mode, package_id, package_name, package_price, planned_min, customer_name)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, code, table_name`,
          ["S-" + crypto.randomInt(1000, 10000), t.id, t.name, t.kind, mode, p?.id || null, p?.name || null, p?.price || 0, p?.minutes || 0, name || null]);
        await c.query("UPDATE waiter_calls SET active=false WHERE table_id=$1 AND reason='mulai'", [t.id]);
        return s;
      } catch (e) { if (uniqueViolation(e)) throw fail(409, `${t.name} sedang dipakai.`); throw e; }
    });
    await audit(req, "mulai_main", s.id, { meja: s.table_name, mode, paket: b.packageId || null });
    return { ok: true, id: s.id };
  },
  async sessionExtend(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const minutes = int(b.minutes, 15, 240, "Tambahan waktu 15–240 menit.");
    const r = await tx(async c => {
      const s = await lockSession(c, id, ["main", "jeda"]);
      if (s.mode !== "paket") throw fail(409, "Main loss dihitung sampai stop, tidak perlu tambah waktu.");
      const R = await getRates(c);
      const from = ms(s.started_at) + Number(s.paused_ms) + (s.planned_min + s.extra_min) * 60000;
      const add = chargeRange(s.kind, from, minutes, R);
      await c.query("UPDATE play_sessions SET extra_min=extra_min+$2, extra_charge=extra_charge+$3, updated_at=now() WHERE id=$1", [id, minutes, add]);
      await c.query("UPDATE waiter_calls SET active=false WHERE table_id=$1 AND reason='perpanjang'", [s.table_id]);
      return { add, table: s.table_name };
    });
    await audit(req, "tambah_waktu", id, { meja: r.table, menit: minutes, biaya: r.add });
    return { ok: true, charge: r.add };
  },
  async sessionPause(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const { rowCount } = await q("UPDATE play_sessions SET status='jeda', paused_at=now(), updated_at=now() WHERE id=$1 AND status='main'", [id]);
    if (!rowCount) throw fail(409, "Status meja sudah berubah.");
    await audit(req, "jeda_main", id);
    return { ok: true };
  },
  async sessionResume(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const { rowCount } = await q(`UPDATE play_sessions SET status='main', paused_ms = paused_ms + (extract(epoch FROM now() - paused_at) * 1000)::bigint,
      paused_at=NULL, updated_at=now() WHERE id=$1 AND status='jeda'`, [id]);
    if (!rowCount) throw fail(409, "Status meja sudah berubah.");
    await audit(req, "lanjut_main", id);
    return { ok: true };
  },
  async sessionMove(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const to = need(RE_ID, b.toTableId, "Meja tujuan tidak valid.");
    const r = await tx(async c => {
      const s = await lockSession(c, id, ["main", "jeda"]);
      const t = await freeTable(c, to);
      if (t.id === s.table_id) throw fail(400, "Pilih meja lain.");
      try { await c.query("UPDATE play_sessions SET table_id=$2, table_name=$3, kind=$4, updated_at=now() WHERE id=$1", [id, t.id, t.name, t.kind]); }
      catch (e) { if (uniqueViolation(e)) throw fail(409, `${t.name} sedang dipakai.`); throw e; }
      // Pesanan F&B yang belum diantar ikut pindah meja.
      await c.query("UPDATE orders SET table_id=$2, table_name=$3, updated_at=now() WHERE session_id=$1 AND status IN ('antri','diproses','siap')", [id, t.id, t.name]);
      return { from: s.table_name, to: t.name };
    });
    await audit(req, "pindah_meja", id, { dari: r.from, ke: r.to });
    return { ok: true };
  },
  async sessionStop(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const r = await tx(async c => {
      await lockSession(c, id, ["main", "jeda"]);
      const { rows: [s] } = await c.query("UPDATE play_sessions SET ended_at=coalesce(paused_at, now()), status='tagihan', updated_at=now() WHERE id=$1 RETURNING *", [id]);
      const k = sessionCalc(s, await getRates(c), Date.now());
      const { rows: [f] } = await c.query("SELECT coalesce(sum(total),0)::int AS fnb FROM orders WHERE session_id=$1 AND status<>'batal'", [id]);
      await c.query("UPDATE play_sessions SET played_min=$2, table_charge=$3, fnb_total=$4 WHERE id=$1", [id, k.playedMin, k.charge, f.fnb]);
      return { table: s.table_name, charge: k.charge, fnb: f.fnb, min: k.playedMin };
    });
    await audit(req, "stop_main", id, { meja: r.table, menit: r.min, meja_rp: r.charge, fnb_rp: r.fnb });
    return { ok: true, total: r.charge + r.fnb };
  },
  async sessionPay(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const method = b.method === "qris" ? "qris" : b.method === "tunai" ? "tunai" : null;
    if (!method) throw fail(400, "Pilih cara bayar.");
    const ref = method === "tunai" ? "TUNAI" : "QRIS-" + token(6).toUpperCase();
    const r = await tx(async c => {
      const s = await lockSession(c, id, ["tagihan"]);
      const { rows: [f] } = await c.query("SELECT coalesce(sum(total),0)::int AS fnb FROM orders WHERE session_id=$1 AND status<>'batal'", [id]);
      const total = s.table_charge + f.fnb;
      await c.query(`UPDATE play_sessions SET status='lunas', pay_method=$2, pay_ref=$3, paid_at=now(), fnb_total=$4, total=$5, updated_at=now() WHERE id=$1`,
        [id, method, ref, f.fnb, total]);
      await c.query(`UPDATE orders SET pay_status='paid', paid_at=now(), pay_ref=$2, updated_at=now() WHERE session_id=$1 AND pay_status='tab' AND status<>'batal'`, [id, ref]);
      await c.query("UPDATE waiter_calls SET active=false WHERE table_id=$1 AND reason='bill'", [s.table_id]);
      return { table: s.table_name, total };
    });
    await audit(req, "bayar_meja", id, { meja: r.table, total: r.total, cara: method });
    return { ok: true, total: r.total };
  },
  async sessionCancel(b, req) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const reason = str(b.reason, 120, "Alasan");
    if (reason.length < 3) throw fail(400, "Tulis alasan pembatalan.");
    const r = await tx(async c => {
      const s = await lockSession(c, id, ["main", "jeda"]);
      const { rows: [f] } = await c.query("SELECT count(*)::int AS n FROM orders WHERE session_id=$1 AND status<>'batal'", [id]);
      if (f.n) throw fail(409, "Sesi ini sudah punya pesanan F&B. Stop dan tagih, jangan dibatalkan.");
      await c.query("UPDATE play_sessions SET status='batal', ended_at=now(), cancel_reason=$2, table_charge=0, fnb_total=0, updated_at=now() WHERE id=$1", [id, reason]);
      return { table: s.table_name };
    });
    await audit(req, "batal_main", id, { meja: r.table, alasan: reason });
    return { ok: true };
  },
  async sessionDetail(b) {
    const id = need(RE_UUID, b.id, "Sesi tidak valid.");
    const { rows: [s] } = await q(`${SESS_SQL} WHERE s.id=$1`, [id]);
    if (!s) throw fail(404, "Sesi tidak ditemukan.");
    return { session: sessionOut(s, s.fnb, await getRates(), Date.now()), orders: (await loadOrders("session_id=$1 AND status<>'batal'", [id])).reverse(), brand: await brand() };
  },
  async tableMaint(b, req) {
    const id = need(RE_ID, b.id, "Meja tidak valid.");
    const on = !!b.on;
    const { rows: [busy] } = await q("SELECT 1 FROM play_sessions WHERE table_id=$1 AND status IN ('main','jeda')", [id]);
    if (on && busy) throw fail(409, "Meja sedang dipakai. Stop dulu sebelum perawatan.");
    const { rowCount } = await q("UPDATE dining_tables SET maint=$2 WHERE id=$1 AND kind IN ('pool','vip')", [id, on]);
    if (!rowCount) throw fail(404, "Meja tidak ditemukan.");
    await audit(req, on ? "meja_perawatan" : "meja_siap", id);
    return { ok: true };
  },
  async ratesSave(b, req) {
    const price = (v, l) => int(v, 1000, 1000000, `Tarif ${l} harus Rp1.000–Rp1.000.000 per jam.`);
    const arr = (a, l) => { if (!Array.isArray(a) || a.length !== 3) throw fail(400, "Tarif tidak lengkap."); return a.map(v => price(v, l)); };
    const next = { pool: arr(b.pool, "pool"), vip: arr(b.vip, "VIP"),
      block: [1, 5, 10, 15, 30, 60].includes(Number(b.block)) ? Number(b.block) : fail400("Pembulatan tidak valid."),
      minMin: [0, 15, 30, 60, 120].includes(Number(b.minMin)) ? Number(b.minMin) : fail400("Minimum main tidak valid."),
      grace: int(b.grace ?? 5, 0, 30, "Toleransi 0–30 menit.") };
    const old = await getRates();
    await q("INSERT INTO settings (key,value) VALUES ('rates',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify(next)]);
    await audit(req, "ubah_tarif", null, { dari: old, ke: next });
    return { ok: true };
  },
  async packageUpdate(b, req) {
    const id = need(RE_ID, b.id, "Paket tidak valid.");
    const { rows: [old] } = await q("SELECT price, active FROM packages WHERE id=$1", [id]);
    if (!old) throw fail(404, "Paket tidak ditemukan.");
    if (b.price !== undefined) {
      const p = int(b.price, 0, 2000000, "Harga paket Rp0–Rp2.000.000.");
      await q("UPDATE packages SET price=$2 WHERE id=$1", [id, p]);
      await audit(req, "ubah_harga_paket", id, { dari: old.price, ke: p });
    }
    if (b.active !== undefined) {
      await q("UPDATE packages SET active=$2 WHERE id=$1", [id, !!b.active]);
      await audit(req, b.active ? "paket_aktif" : "paket_nonaktif", id);
    }
    return { ok: true };
  },
  async report(b) {
    const date = need(/^\d{4}-\d{2}-\d{2}$/, b.date, "Tanggal tidak valid.");
    if (Number.isNaN(Date.parse(date))) throw fail(400, "Tanggal tidak valid.");
    return { report: await report(date) };
  },

  /* ----- menu & meja ----- */
  async menuAll() { const { rows } = await q(MENU_SQL); return { menu: rows.map(menuOut) }; },
  async menuUpdate(b, req) {
    const id = need(RE_ID, b.id, "Menu tidak valid.");
    if (b.price !== undefined && req.user?.role !== "pemilik") throw fail(403, "Hanya pemilik yang bisa mengubah harga.");
    if (b.price !== undefined) {
      const p = Number(b.price);
      if (!Number.isInteger(p) || p < 1000 || p > 1000000) throw fail(400, "Harga harus antara Rp1.000 dan Rp1.000.000.");
      const { rows: [old] } = await q("SELECT price FROM menu_items WHERE id=$1", [id]);
      if (!old) throw fail(404, "Menu tidak ditemukan.");
      await q("UPDATE menu_items SET price=$2 WHERE id=$1", [id, p]);
      await audit(req, "ubah_harga", id, { dari: old.price, ke: p });
    }
    if (b.available !== undefined) {
      await q("UPDATE menu_items SET available=$2 WHERE id=$1", [id, !!b.available]);
      await audit(req, b.available ? "menu_tersedia" : "menu_habis", id);
    }
    return { ok: true };
  },
  async menuPhoto(b, req) {
    const id = need(RE_ID, b.id, "Menu tidak valid.");
    const d = typeof b.data === "string" ? b.data : "";
    const pre = "data:image/jpeg;base64,";
    if (!d.startsWith(pre) || d.length > 400000) throw fail(400, "Foto harus JPEG dan di bawah 300 KB.");
    const buf = Buffer.from(d.slice(pre.length), "base64");
    if (buf.length < 100 || buf[0] !== 0xff || buf[1] !== 0xd8) throw fail(400, "File foto rusak atau bukan JPEG.");
    const { rowCount } = await q("UPDATE menu_items SET photo=$2, photo_ver=photo_ver+1 WHERE id=$1", [id, d]);
    if (!rowCount) throw fail(404, "Menu tidak ditemukan.");
    await audit(req, "ganti_foto", id);
    return { ok: true };
  },
  async menuResetPhoto(b, req) {
    const id = need(RE_ID, b.id, "Menu tidak valid.");
    await q("UPDATE menu_items SET photo=NULL, photo_ver=photo_ver+1 WHERE id=$1", [id]);
    await audit(req, "hapus_foto", id);
    return { ok: true };
  },
  async tables() {
    const { rows } = await q("SELECT id,name,area,kind,qr_token FROM dining_tables WHERE active ORDER BY sort, name");
    return { tables: rows.map(r => ({ id: r.id, name: r.name, area: r.area || "", kind: r.kind, token: r.qr_token })) };
  },
  async tableAdd(b, req) {
    const kind = ["pool", "vip", "resto"].includes(b.kind) ? b.kind : "pool";
    const { rows: [n] } = await q("SELECT count(*)::int AS n, coalesce(max(sort),0)+1 AS s FROM dining_tables WHERE active AND kind=$1", [kind]);
    const def = kind === "pool" ? "P" + (n.n + 1) : kind === "vip" ? "VIP " + (n.n + 1) : "Cafe " + String(n.n + 1).padStart(2, "0");
    const name = str(b.name, 30, "Nama meja") || def;
    const area = str(b.area, 20, "Area") || (kind === "pool" ? "Lantai 1" : kind === "vip" ? "VIP Room" : "Canon Cafe");
    const id = "t" + token(6);
    await q("INSERT INTO dining_tables (id,name,area,qr_token,sort,kind) VALUES ($1,$2,$3,$4,$5,$6)", [id, name, area, token(9), n.s + (kind === "resto" ? 100 : 0), kind]);
    await audit(req, "tambah_meja", id, { name, kind });
    return { ok: true };
  },
  async tableRotate(b, req) {
    const id = need(RE_ID, b.id, "Meja tidak valid.");
    const { rowCount } = await q("UPDATE dining_tables SET qr_token=$2 WHERE id=$1", [id, token(9)]);
    if (!rowCount) throw fail(404, "Meja tidak ditemukan.");
    await audit(req, "ganti_qr", id);
    return { ok: true };
  },
  async settingsSave(b, req) {
    const name = str(b.brand, 40, "Nama tempat");
    if (!name) throw fail(400, "Nama tempat wajib diisi.");
    await q("INSERT INTO settings (key,value) VALUES ('brand',$1) ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value", [name]);
    await audit(req, "ubah_nama", null, { name });
    return { ok: true };
  },

  /* ----- akun staf (pemilik), ganti password sendiri (semua) ----- */
  async users() {
    const { rows } = await q("SELECT * FROM staff_users ORDER BY active DESC, CASE role WHEN 'pemilik' THEN 0 WHEN 'kasir' THEN 1 ELSE 2 END, name");
    return { users: rows.map(userOut), roles: ROLES.map(r => ({ id: r, label: ROLE_LABEL[r] })) };
  },
  async userAdd(b, req) {
    const name = str(b.name, 40, "Nama"); if (!name) throw fail(400, "Nama wajib diisi.");
    const username = need(RE_USER, String(b.username || "").trim().toLowerCase(), "Username 3–30 karakter: huruf kecil, angka, titik, minus, atau garis bawah.");
    if (!ROLES.includes(b.role)) throw fail(400, "Pilih peran: pemilik, kasir, atau dapur.");
    const hash = await hashPassword(newPassword(b.password));
    try { await q("INSERT INTO staff_users (id, username, name, role, pass_hash) VALUES ($1,$2,$3,$4,$5)", ["u" + token(6), username, name, b.role, hash]); }
    catch (e) { if (uniqueViolation(e)) throw fail(409, `Username ${username} sudah dipakai.`); throw e; }
    await audit(req, "tambah_akun", username, { nama: name, peran: b.role });
    return { ok: true };
  },
  async userUpdate(b, req) {
    const id = need(RE_ID, b.id, "Akun tidak valid.");
    const r = await tx(async c => {
      const { rows: [u] } = await c.query("SELECT * FROM staff_users WHERE id=$1 FOR UPDATE", [id]);
      if (!u) throw fail(404, "Akun tidak ditemukan.");
      if (b.role !== undefined && !ROLES.includes(b.role)) throw fail(400, "Peran tidak valid.");
      const role = b.role ?? u.role, active = b.active === undefined ? u.active : !!b.active;
      const name = b.name === undefined ? u.name : str(b.name, 40, "Nama");
      if (!name) throw fail(400, "Nama wajib diisi.");
      if (u.id === req.user.id && (role !== u.role || !active)) throw fail(400, "Peran dan status akun sendiri tidak bisa diubah. Minta pemilik lain.");
      if (u.role === "pemilik" && u.active && (role !== "pemilik" || !active)) {
        const { rows: [n] } = await c.query("SELECT count(*)::int AS n FROM staff_users WHERE role='pemilik' AND active AND id<>$1", [id]);
        if (!n.n) throw fail(409, "Harus ada minimal satu pemilik yang aktif.");
      }
      // Ganti peran / nonaktifkan: semua sesi lama orang itu langsung keluar.
      const bump = role !== u.role || active !== u.active ? 1 : 0;
      await c.query("UPDATE staff_users SET role=$2, active=$3, name=$4, token_ver=token_ver+$5 WHERE id=$1", [id, role, active, name, bump]);
      return { u, role, active, name };
    });
    const d = {};
    if (r.role !== r.u.role) d.peran = { dari: r.u.role, ke: r.role };
    if (r.active !== r.u.active) d.aktif = r.active;
    if (r.name !== r.u.name) d.nama = { dari: r.u.name, ke: r.name };
    await audit(req, "ubah_akun", r.u.username, d);
    return { ok: true };
  },
  async userResetPassword(b, req, res) {
    const id = need(RE_ID, b.id, "Akun tidak valid.");
    const hash = await hashPassword(newPassword(b.password, "Password baru"));
    const { rows: [u] } = await q("UPDATE staff_users SET pass_hash=$2, token_ver=token_ver+1 WHERE id=$1 RETURNING *", [id, hash]);
    if (!u) throw fail(404, "Akun tidak ditemukan.");
    if (u.id === req.user.id) setSessionCookie(req, res, await signSession(u), SESSION_HOURS * 3600);
    await audit(req, "reset_password", u.username);
    return { ok: true };
  },
  async passwordChange(b, req, res) {
    const ip = ipHash(req);
    await loginRateCheck(ip);
    const { rows: [u] } = await q("SELECT * FROM staff_users WHERE id=$1", [req.user.id]);
    if (!(await verifyPassword(String(b.old || "").slice(0, 200), u.pass_hash))) {
      await loginFailed(ip);
      throw fail(401, "Password lama salah.");
    }
    const pw = newPassword(b.password, "Password baru");
    if (pw === b.old) throw fail(400, "Password baru harus berbeda dari yang lama.");
    const { rows: [x] } = await q("UPDATE staff_users SET pass_hash=$2, token_ver=token_ver+1 WHERE id=$1 RETURNING *", [u.id, await hashPassword(pw)]);
    setSessionCookie(req, res, await signSession(x), SESSION_HOURS * 3600);   // perangkat ini tetap masuk, perangkat lain keluar
    await audit(req, "ganti_password", u.username);
    return { ok: true };
  },
  async auditLog() {
    const { rows } = await q("SELECT at, actor, action, entity_id, detail FROM audit_log ORDER BY at DESC, id DESC LIMIT 150");
    return { log: rows.map(r => ({ at: ms(r.at), actor: r.actor || "", action: r.action, entity: r.entity_id || "", detail: r.detail || null })) };
  }
};
function fail400(msg) { throw fail(400, msg); }

/* ---------------- foto menu (GET, bisa di-cache) ---------------- */
async function sendPhoto(req, res) {
  const id = String(req.query.photo || "");
  if (!RE_ID.test(id)) return res.status(400).end();
  await ready();
  const { rows: [r] } = await q("SELECT photo FROM menu_items WHERE id=$1", [id]);
  const pre = "data:image/jpeg;base64,";
  if (!r || !r.photo || !r.photo.startsWith(pre)) return res.status(404).end();
  res.setHeader("Content-Type", "image/jpeg");
  res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
  res.status(200).end(Buffer.from(r.photo.slice(pre.length), "base64"));
}

/* ---------------- handler ---------------- */
export default async function handler(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  try {
    if (req.method === "GET" && req.query && req.query.photo) return await sendPhoto(req, res);
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") return res.status(405).json({ error: "Gunakan POST." });
    if (!String(req.headers["content-type"] || "").includes("application/json")) return res.status(415).json({ error: "Body harus JSON." });
    await ready();
    const b = req.body && typeof req.body === "object" ? req.body : {};
    const op = String(b.op || "");
    let fn = Object.hasOwn(PUBLIC, op) ? PUBLIC[op] : null;
    if (!fn && Object.hasOwn(STAFF, op)) {
      const u = await staffUser(req);
      if (!u) return res.status(401).json({ error: "Sesi staf habis. Silakan masuk lagi.", code: "auth" });
      if (!canDo(u.role, op)) return res.status(403).json({ error: `Akun ${ROLE_LABEL[u.role]} tidak punya akses untuk ini. Minta pemilik.` });
      req.user = u;
      fn = STAFF[op];
    }
    if (!fn) return res.status(404).json({ error: "Operasi tidak dikenal." });
    const out = await fn(b, req, res);
    return res.status(200).json(out || { ok: true });
  } catch (e) {
    const status = e.status || 500;
    if (status >= 500 && !e.expose) console.error(e);
    return res.status(status).json({ error: e.expose ? e.message : "Terjadi kesalahan di server. Coba lagi.", ...(e.extra || {}) });
  }
}
