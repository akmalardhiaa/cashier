@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Canon Billiard - server lokal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js belum terpasang. Unduh versi LTS di https://nodejs.org lalu jalankan file ini lagi.
  pause
  exit /b 1
)
if not exist "node_modules\@electric-sql\pglite" (
  echo Memasang komponen untuk pertama kali, butuh internet sekali ini saja...
  call npm install --omit=dev --no-audit --no-fund
  if errorlevel 1 (
    echo Gagal memasang komponen. Periksa koneksi internet lalu coba lagi.
    pause
    exit /b 1
  )
)
node lokal\server.mjs
pause
