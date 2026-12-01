# AWX CLIP — Instant 3D Auto-Clip & Direct MP4

Paket siap deploy untuk memotong & mengedit video dari tautan secara otomatis menjadi klip vertikal 9:16 dengan subtitle Bahasa Indonesia dan langsung mengunduh file MP4 tanpa tahap ekspor terpisah.

## Prasyarat Server
1. Node.js (disarankan v20+)
2. `ffmpeg` dan `ffprobe` terpasang di `PATH`
3. `yt-dlp` terpasang di `PATH` (atau atur `YTDLP_PATH` di `.env`)
4. `GEMINI_API_KEY` di `.env`

## Menjalankan Aplikasi
```bash
npm install
cp .env.example .env
# Isi GEMINI_API_KEY di .env
npm run build
npm start
```
