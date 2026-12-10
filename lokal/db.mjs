// Database tertanam untuk mode lokal: PGlite (Postgres yang jalan di dalam Node.js, data disimpan di folder).
// Tidak perlu memasang Postgres di komputer kafe. Semua query dijalankan bergiliran lewat satu kunci,
// karena PGlite hanya punya satu koneksi; transaksi memegang kunci sampai COMMIT/ROLLBACK.
import { PGlite } from "@electric-sql/pglite";

export async function openDatabase(dir, options = {}) {
  const pg = new PGlite(dir, options);
  await pg.waitReady;
  let chain = Promise.resolve();
  function lock() {
    let release;
    const held = new Promise(r => { release = r; });
    const turn = chain.then(() => release);
    chain = chain.then(() => held);
    return turn;
  }
  async function run(text, params) {
    if (params && params.length) {
      const r = await pg.query(text, params);
      return { rows: r.rows, rowCount: r.affectedRows || r.rows.length };
    }
    // Tanpa parameter boleh beberapa perintah sekaligus (dipakai migrasi).
    const all = await pg.exec(text);
    const last = all[all.length - 1] || { rows: [], affectedRows: 0 };
    return { rows: last.rows, rowCount: last.affectedRows || last.rows.length };
  }
  return {
    pg,
    async query(text, params) {
      const release = await lock();
      try { return await run(text, params); } finally { release(); }
    },
    async connect() {
      const release = await lock();
      let done = false;
      return { query: (t, p) => run(t, p), release: () => { if (!done) { done = true; release(); } } };
    },
    // Jalankan sesuatu saat tidak ada query lain (mis. backup).
    async exclusive(fn) {
      const release = await lock();
      try { return await fn(pg); } finally { release(); }
    },
    async close() {
      const release = await lock();
      try { await pg.close(); } finally { release(); }
    }
  };
}
