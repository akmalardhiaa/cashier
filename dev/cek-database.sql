-- Cek isi database Kedai Rindang (PostgreSQL / Neon)
-- Cara pakai: buka Neon Console → project → SQL Editor, tempel satu blok query, lalu Run.
-- Semua waktu ditampilkan dalam WIB (Asia/Jakarta), sama seperti di aplikasi.

-- 1. Omzet & jumlah nota bulan ini  (= kotak "Omzet <bulan>" di dashboard kasir)
SELECT to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM')                     AS bulan,
       count(*) FILTER (WHERE pay_status = 'paid' AND status <> 'batal')          AS nota_lunas,
       coalesce(sum(total) FILTER (WHERE pay_status = 'paid' AND status <> 'batal'), 0) AS omzet,
       count(*) FILTER (WHERE status = 'batal')                                   AS batal,
       count(*) FILTER (WHERE status = 'menunggu_bayar')                          AS belum_bayar
  FROM orders
 WHERE month_key = to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM');

-- 2. Omzet hari ini  (= kotak "Omzet dibayar hari ini")
SELECT count(*) FILTER (WHERE pay_status = 'paid' AND status <> 'batal')          AS nota_lunas,
       coalesce(sum(total) FILTER (WHERE pay_status = 'paid' AND status <> 'batal'), 0) AS omzet,
       coalesce(sum(total) FILTER (WHERE pay_status = 'paid' AND status <> 'batal' AND pay_method = 'qris'), 0)  AS qris,
       coalesce(sum(total) FILTER (WHERE pay_status = 'paid' AND status <> 'batal' AND pay_method = 'tunai'), 0) AS tunai
  FROM orders
 WHERE (created_at AT TIME ZONE 'Asia/Jakarta')::date = (now() AT TIME ZONE 'Asia/Jakarta')::date;

-- 3. Jumlah pesanan per status  (= angka di tab Kasir dan Dapur)
SELECT status, pay_method, count(*) AS jumlah
  FROM orders
 WHERE created_at > now() - interval '24 hours' OR status IN ('antri', 'diproses', 'siap')
 GROUP BY 1, 2
 ORDER BY 1, 2;

-- 4. 30 pesanan terakhir beserta isinya
SELECT 'INV/' || replace(o.month_key, '-', '/') || '/' || lpad(o.month_seq::text, 4, '0') AS no_nota,
       o.code, o.table_name AS meja, o.customer_name AS nama, o.status, o.pay_method AS bayar, o.total,
       to_char(o.created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS dipesan,
       to_char(o.paid_at    AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS dibayar,
       string_agg(i.qty || 'x ' || i.name, ', ' ORDER BY i.id) AS item
  FROM orders o
  JOIN order_items i ON i.order_id = o.id
 GROUP BY o.id
 ORDER BY o.created_at DESC
 LIMIT 30;

-- 5. Kalau angka "naik sendiri": siapa yang memesan dalam 24 jam terakhir?
--    ip_hash = sidik perangkat/jaringan (disamarkan), device_session = HP/browser pemesan.
SELECT ip_hash, count(DISTINCT device_session) AS perangkat, count(*) AS pesanan,
       string_agg(DISTINCT table_name, ', ') AS meja,
       to_char(min(created_at) AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS pertama,
       to_char(max(created_at) AT TIME ZONE 'Asia/Jakarta', 'HH24:MI') AS terakhir
  FROM orders
 WHERE created_at > now() - interval '24 hours'
 GROUP BY ip_hash
 ORDER BY pesanan DESC;

-- 6. Cek nomor nota: tidak boleh ganda atau bolong  (hasil benar: jumlah = nota_terakhir = nomor_unik)
SELECT month_key AS bulan, count(*) AS jumlah, min(month_seq) AS nota_pertama,
       max(month_seq) AS nota_terakhir, count(DISTINCT month_seq) AS nomor_unik
  FROM orders
 GROUP BY 1
 ORDER BY 1 DESC;

-- 7. Cek integritas: subtotal pesanan harus sama dengan jumlah item  (hasil benar: 0 baris)
SELECT o.id, o.code, o.subtotal, sum(i.qty * i.price) AS hitung_ulang
  FROM orders o
  JOIN order_items i ON i.order_id = o.id
 GROUP BY o.id
HAVING o.subtotal <> sum(i.qty * i.price);

-- 8. Log audit terakhir (login, terima tunai, batal, ubah harga, ganti QR, unduh laporan)
SELECT to_char(at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD HH24:MI:SS') AS waktu,
       action AS aktivitas, entity_id AS referensi, detail
  FROM audit_log
 ORDER BY at DESC
 LIMIT 50;

-- 9. Menu terlaris bulan ini
SELECT i.name AS menu, sum(i.qty) AS terjual, sum(i.qty * i.price) AS pendapatan
  FROM order_items i
  JOIN orders o ON o.id = i.order_id
 WHERE o.month_key = to_char(now() AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM')
   AND o.pay_status = 'paid' AND o.status <> 'batal'
 GROUP BY 1
 ORDER BY pendapatan DESC;

-- 10. Daftar meja dan link QR-nya
SELECT name AS meja, area, 'https://kedai-rindang-nine.vercel.app/m/' || qr_token AS link_qr
  FROM dining_tables
 WHERE active
 ORDER BY sort, name;

-- 11. Menu yang sedang ditandai habis
SELECT id, name, cat, price FROM menu_items WHERE NOT available ORDER BY sort;
