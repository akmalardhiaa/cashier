# Canon Billiard · Meja Billiard & Canon Cafe

Aplikasi operasional tempat billiard dengan cafe: sewa meja berbasis waktu (paket & main loss),
pesan F&B lewat QR di setiap meja, satu tagihan gabungan, dapur, dan laporan harian.
Tampilan mengikuti gaya postingan IG @canon_billiard (navy/royal blue, emas, huruf poster).

- Halaman staf: `/staf` (login username + password, akun per orang)
- Link pelanggan: `https://<domain>/m/<token-meja>` (ada di kartu QR tiap meja)
- Bisa jalan di **Vercel + Postgres**, atau **offline di WiFi kafe** (satu komputer jadi server, lihat "Mode lokal").

## Mode lokal (WiFi kafe, tanpa internet)

Satu komputer di kafe (mini PC / laptop, Windows/Mac/Linux) menjalankan web + database. Tablet kasir, layar dapur,
HP pemilik, dan HP pelanggan membuka web lewat WiFi kafe. Internet hanya perlu sekali saat pemasangan.

1. Pasang **Node.js 22 LTS** dari nodejs.org.
2. Salin folder ini ke komputer server, lalu klik dua kali **`start-lokal.bat`** (Windows) atau jalankan `npm run lokal`.
   Pertama kali, komponen dipasang otomatis (butuh internet sekali). Kalau Windows Firewall bertanya, izinkan untuk **jaringan pribadi**.
3. Jendela server menampilkan alamat, mis. `http://192.168.1.10:8282/staf`, dan **kode setup**.
   Buka alamat itu, masukkan kode setup, lalu buat akun pemilik.
4. Di menu **Akun staf**, buat akun untuk tiap kasir dan dapur. Di menu **QR meja**, unduh dan cetak kartu QR.
5. Di router, atur **IP tetap** (DHCP reservation) untuk komputer server supaya alamat di kartu QR tidak berubah.

Catatan:
- Database tertanam (**PGlite**, Postgres di dalam Node.js) disimpan di `data/db`. Tidak perlu memasang Postgres.
- **Backup otomatis** ke `data/backup/` saat server dinyalakan, setiap 24 jam, dan saat dimatikan (14 terakhir disimpan).
  Salin folder `data/backup` ke flashdisk/cloud secara berkala. Pulihkan: matikan server, lalu `npm run restore -- data/backup/<file>.tar.gz`.
- Font, pustaka QR, dan ZIP sudah dibundel di `vendor/`, jadi tampilan tetap sama tanpa internet.
- Tanpa internet, QRIS dicatat manual: pelanggan scan QRIS statis kasir, kasir menekan **"Sudah bayar QRIS"** setelah notifikasi dana masuk terlihat di HP/EDC.
- Pengaturan opsional: `PORT` (default 8282, ubah di baris `set PORT=` dalam `start-lokal.bat`), `PUBLIC_URL` (alamat di QR, default IP WiFi komputer), `DATA_DIR`, `BACKUP_KEEP`.

## Akun staf & peran

| Peran | Bisa |
| --- | --- |
| Pemilik | Semua: laporan, tarif & paket, harga & foto menu, QR meja, akun staf, log aktivitas |
| Kasir | Meja billiard (mulai/tambah/jeda/pindah/stop/bayar), kasir F&B (terima tunai / QRIS), dapur, tandai menu habis |
| Dapur | Layar dapur (mulai buat, tandai siap) dan tandai menu habis |

- Akun pertama dibuat lewat **kode setup** (mode lokal: tampil di jendela server; di Vercel: nilai `STAFF_PASSWORD`). Hanya bisa sekali.
- Password disimpan sebagai hash scrypt. Login dikunci 15 menit setelah 5 kali salah per perangkat.
- Ganti password sendiri lewat tombol nama di kanan atas. Pemilik bisa reset password, ganti peran, atau menonaktifkan akun;
  semua sesi orang itu langsung keluar.
- Setiap aksi tercatat di log aktivitas beserta username pelakunya.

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
| `lokal/server.mjs`, `lokal/db.mjs` | Server mode lokal (WiFi kafe) + database tertanam PGlite + backup |
| `lokal/restore.mjs`, `start-lokal.bat` | Pulihkan backup; tombol start untuk Windows |
| `vendor/` | Font (OFL), qrcodejs (MIT), JSZip (MIT) yang dibundel untuk offline |
| `dev/server.mjs` | Server pengembangan yang meniru Vercel (Postgres) |
| `dev/apitest.mjs` | ±140 tes: tarif, API, akun & peran, keamanan |

Tabel database dibuat/diperbarui otomatis saat request pertama (`migrate()` di `api/index.js`), termasuk
10 meja pool, 2 VIP, 4 meja cafe, 12 menu contoh, 6 paket, dan tarif awal. Data contoh hanya diisi bila tabelnya kosong.

## Environment variables (Vercel → Settings → Environment Variables)

| Nama | Wajib | Keterangan |
| --- | --- | --- |
| `DATABASE_URL` | ya | Otomatis dari integrasi Neon (Postgres) |
| `STAFF_PASSWORD` | ya (setup) | Kode setup untuk membuat akun pemilik pertama (minimal 8 karakter). Setelah itu login memakai akun masing-masing |
| `DEMO_PAYMENTS` | tidak | `1` = tombol simulasi QRIS pelanggan aktif. **Hapus di produksi** |

## Menjalankan lokal

```bash
docker run -d --name kedai-pg -e POSTGRES_PASSWORD=kedai -e POSTGRES_DB=kedai -p 5432:5432 postgres:16   # sekali saja
docker start kedai-pg
npm install
DATABASE_URL=postgres://postgres:kedai@localhost:5432/kedai STAFF_PASSWORD=uji-coba-123 DEMO_PAYMENTS=1 node dev/server.mjs
# buka http://localhost:3000/staf (Chrome/Firefox)
# tes (database KOSONG): STAFF_PASSWORD=uji-coba-123 node dev/apitest.mjs

# mode lokal tanpa Postgres (database di ./data):
DEMO_PAYMENTS=1 npm run lokal
# tes (folder data KOSONG): SETUP_CODE=<kode di layar> BASE=http://localhost:8282 node dev/apitest.mjs
```

## Data yang masih contoh (cek ke pemilik)

- Tarif VIP, harga menu Canon Cafe (selain Paket FnB A), jumlah meja.
- Tarif 17.00–19.00 (di postingan tidak terlihat; sementara ikut tarif malam).
- Logo memakai emblem SVG buatan; ganti dengan file logo resmi.

## Belum ada

- Payment gateway sungguhan (Midtrans/Xendit) + webhook; split bill & diskon member / Ladies Play.
- Booking meja online & waiting list, pendaftaran turnamen (Beginner Minggu, Bola 9 Rabu).
- Shift kas (buka/tutup kasir), void/refund dengan PIN pemilik, kontrol lampu meja otomatis (relay).
- Laporan bulanan + Excel & nomor nota per bulan (ada di branch `main`, belum digabung ke sini).
- Sinkron ke cloud untuk mode lokal (pemilik cek laporan dari rumah).
