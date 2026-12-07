# Canon Billiard · Meja Billiard & Canon Cafe

Aplikasi operasional tempat billiard dengan cafe: sewa meja berbasis waktu (paket & main loss),
pesan F&B lewat QR di setiap meja, satu tagihan gabungan, dapur, dan laporan harian.
Tampilan mengikuti gaya postingan IG @canon_billiard (navy/royal blue, emas, huruf poster).

- Halaman staf: `/staf`
- Link pelanggan: `https://<domain>/m/<token-meja>` (ada di kartu QR tiap meja)

## Fitur

**Meja billiard (staf, tab "Meja billiard")**
- Peta meja pool & VIP: kosong / main / jeda / sisa ≤10 menit (kuning) / lewat waktu (merah) / tagihan / perawatan, timer berjalan.
- Mulai main: pilih **paket** yang berlaku di jam itu, atau **main loss** (per menit, dibulatkan per 15 menit, minimal 1 jam).
- Tambah waktu (+30 mnt / +1 jam), jeda/lanjut, pindah meja (waktu & F&B ikut pindah), stop & tagih, batalkan sesi salah input (wajib alasan, tercatat di audit log).
- Notifikasi saat paket tinggal 10 menit dan saat ada panggilan dari meja.

**Tarif & paket** (bisa diubah dari dashboard)
- Tarif per jam per jenis meja untuk 3 rentang: 11–14, 14–17, 17–03. Biaya dihitung per menit mengikuti jam berjalan.
- Paket awal sesuai postingan: 2 jam siang Rp30rb, sore Rp40rb, malam Rp50rb; Happy Hour beli 1 gratis 1 (Sen–Sab 11–17); Paket FnB A (meja 2 jam gratis).
- Lewat waktu paket: toleransi 5 menit, lalu dihitung tarif per jam.

**Pelanggan (scan QR meja)**
- Meja billiard: sisa waktu / lama main, tagihan sementara (meja + F&B), minta tambah waktu, minta bill, panggil operator; kalau meja belum aktif tampil daftar promo & tarif.
- Pesan F&B Canon Cafe: **masuk tagihan meja** (langsung ke dapur, bayar di akhir), QRIS, atau bayar di kasir.
- Meja cafe: pesan & bayar seperti biasa.

**Kasir, dapur, laporan**
- Satu tagihan per sesi (sewa meja + F&B + service 5% + PB1 10% untuk F&B), bayar tunai/QRIS, cetak struk 72 mm.
- Dapur melihat pesanan lunas dan pesanan tagihan meja.
- Laporan harian (hari usaha 05.00–05.00): sewa meja vs F&B, tunai vs QRIS, pemakaian per meja, jam ramai, menu terlaris.

## Struktur

| Path | Isi |
| --- | --- |
| `index.html`, `app.css`, `app.js` | Frontend (tanpa framework, tanpa build step) |
| `api/index.js` | Satu Vercel Function untuk semua API (`POST /api` dengan `{op, ...}`) |
| `vercel.json` | Rewrite `/m/:token` & `/staf`, header keamanan + CSP |
| `dev/server.mjs` | Server lokal yang meniru Vercel |
| `dev/apitest.mjs` | ±90 tes unit tarif + API & keamanan |

Tabel database dibuat/diperbarui otomatis saat request pertama (`migrate()` di `api/index.js`), termasuk
10 meja pool, 2 VIP, 4 meja cafe, 12 menu contoh, 6 paket, dan tarif awal. Data contoh hanya diisi bila tabelnya kosong.

## Environment variables (Vercel → Settings → Environment Variables)

| Nama | Wajib | Keterangan |
| --- | --- | --- |
| `DATABASE_URL` | ya | Otomatis dari integrasi Neon (Postgres) |
| `STAFF_PASSWORD` | ya | Password dashboard staf, minimal 8 karakter. Ganti = semua sesi staf keluar |
| `DEMO_PAYMENTS` | tidak | `1` = tombol simulasi QRIS pelanggan aktif. **Hapus di produksi** |

## Menjalankan lokal

```bash
docker run -d --name kedai-pg -e POSTGRES_PASSWORD=kedai -e POSTGRES_DB=kedai -p 5432:5432 postgres:16   # sekali saja
docker start kedai-pg
npm install
DATABASE_URL=postgres://postgres:kedai@localhost:5432/kedai STAFF_PASSWORD=uji-coba-123 DEMO_PAYMENTS=1 node dev/server.mjs
# buka http://localhost:3000/staf (Chrome/Firefox)
# tes (database KOSONG): STAFF_PASSWORD=uji-coba-123 node dev/apitest.mjs
```

## Data yang masih contoh (cek ke pemilik)

- Tarif VIP, harga menu Canon Cafe (selain Paket FnB A), jumlah meja.
- Tarif 17.00–19.00 (di postingan tidak terlihat; sementara ikut tarif malam).
- Logo memakai emblem SVG buatan; ganti dengan file logo resmi.

## Belum ada

- Payment gateway sungguhan (Midtrans/Xendit) + webhook; split bill & diskon member / Ladies Play.
- Booking meja online & waiting list, pendaftaran turnamen (Beginner Minggu, Bola 9 Rabu).
- Akun per staf & peran (kasir/operator/owner), shift kas, kontrol lampu meja otomatis (relay).
