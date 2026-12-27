# Tembus

Bot spot untuk Binance dengan dashboard web. Tahap 1: **simulasi dan Spot Testnet saja**, tidak ada jalur ke akun asli.

## Menjalankan

Butuh Node.js 20.12 atau lebih baru. Tidak ada paket yang perlu dipasang.

```bash
npm start
```

Buka http://localhost:8787. Mode bawaan adalah simulasi: harga asli, uang virtual 1.000 USDT, tanpa API key.

## Nyala otomatis (macOS)

```bash
npm run autostart
```

Aplikasi berjalan di latar belakang, menyala setiap Anda login ke Mac, dan hidup lagi kalau berhenti. Bot yang sedang berjalan ikut melanjutkan; bot yang sudah Anda hentikan tetap berhenti. Setelah mengubah `.env` atau kode, jalankan perintah yang sama untuk memuat ulang.

```bash
npm run autostart:off
```

Perintah itu mematikan nyala otomatis dan menghentikan aplikasi. Kalau lokasi Node.js berubah, jalankan `npm run autostart` sekali lagi. Catatan aplikasi ada di `data/app.log`.

## Memakai Binance Testnet

1. Buat API key di https://testnet.binance.vision
2. Salin `.env.example` menjadi `.env`, lalu isi key dan secret di sana.
3. Jalankan ulang bot, lalu pilih mode **Binance Testnet** di Pengaturan.

Jangan memakai key akun Binance asli. File `.env` disimpan sebagai teks biasa dan tidak ikut ke git.

## Cadangan

Selama aplikasi menyala, data dicadangkan sekali sehari ke `~/Tembus-Backup` (bisa diganti lewat `BACKUP_DIR` di `.env`). Isinya pengaturan, posisi, riwayat trade, dan riwayat Git kode ini. 30 hari terakhir disimpan.

**Tidak ikut dicadangkan:** `.env` (API key dan token Telegram) dan password dashboard. Simpan isi `.env` di pengelola password.

```bash
npm run backup
```

Mencadangkan sekarang juga. Untuk melihat daftar cadangan:

```bash
npm run restore
```

Untuk memulihkan, matikan aplikasi dengan `npm run autostart:off`, jalankan `npm run restore 2026-12-25` (ganti tanggalnya), lalu `npm run autostart`. Bot kembali dalam keadaan berhenti. Kalau cadangannya mencatat posisi terbuka, cocokkan dulu dengan Binance.

Memulihkan kode: `git clone ~/Tembus-Backup/tembus-kode.bundle bot-trading`

Folder bawaan ada di disk yang sama dengan proyek, jadi tidak menolong kalau disknya rusak atau Mac hilang. Salin ke tempat lain secara berkala.

## Login

Saat pertama dibuka di komputer ini, dashboard meminta Anda membuat password. Sesi berlaku 7 hari, dan 5 kali salah password mengunci login sementara. Ganti password ada di Pengaturan.

Lupa password:

```bash
npm run reset-password
```

Bot, posisi, dan riwayat tidak terpengaruh. Setelah itu buat password baru di http://localhost:8787.

## Membuka dari HP

Dashboard sengaja tidak dibuka ke jaringan Wi-Fi atau internet. Tailscale membuat jalur pribadi dan terenkripsi antara HP dan komputer Anda.

1. Pasang [Tailscale](https://tailscale.com/download) di komputer dan HP, lalu masuk dengan akun yang sama.
2. Di komputer, jalankan `tailscale serve --bg 8787` dan ikuti petunjuknya kalau diminta mengaktifkan HTTPS.
3. Salin nama alamat yang muncul, misalnya `macbook.nama-anda.ts.net`, ke `PUBLIC_HOST` di `.env` tanpa `https://`.
4. Jalankan ulang aplikasi, lalu buka alamat `https://` tersebut di HP.

Jangan memakai `tailscale funnel`, karena itu membuka dashboard ke seluruh internet.

## Notifikasi Telegram

1. Di Telegram, buka **@BotFather**, kirim `/newbot`, lalu ikuti langkahnya sampai mendapat token.
2. Salin `.env.example` menjadi `.env` kalau belum ada, isi `TELEGRAM_BOT_TOKEN`, lalu jalankan ulang aplikasi.
3. Kirim pesan apa saja ke bot baru Anda.
4. Buka Pengaturan, tekan **Cari chat ID**, lalu salin baris milik Anda ke `.env` dan jalankan ulang lagi.
5. Tekan **Kirim pesan tes**.

Yang dikirim: bot mulai dan berhenti, beli, jual, kunci risiko, gangguan lebih dari sekitar 1,5 menit, dan ringkasan setiap ganti hari.

### Laporan mingguan

Dikirim setiap Senin pukul 07.00 untuk Senin sampai Minggu sebelumnya, atau begitu aplikasi menyala lagi kalau komputer sedang mati. Tombol **Laporan** menampilkan minggu yang sedang berjalan.

Isinya hasil, daftar trade, dan pembanding: trade yang seharusnya terjadi menurut backtest dengan pengaturan sekarang. Testnet tidak memungut fee, jadi laporan juga menampilkan perkiraan setelah fee. Kalau bot berhenti dan tidak ada trade selama seminggu, laporan tidak dikirim.

### Kendali lewat chat

Kirim `/menu` ke bot Anda. Tombolnya: **Status**, **Laporan**, **Mulai bot**, **Hentikan**, dan **Tutup semua posisi**.

- Hanya akun di `TELEGRAM_CHAT_ID` lewat chat pribadi yang dilayani. Orang lain tidak dibalas.
- **Tutup semua posisi** meminta konfirmasi yang berlaku 60 detik.
- Perintah yang lebih tua dari 2 menit diabaikan, misalnya yang dikirim saat komputer mati.
- Pengaturan tidak bisa diubah lewat chat.

Siapa pun yang bisa membuka Telegram Anda, atau memegang token bot, bisa mengganggu bot. Pasang kunci layar dan verifikasi dua langkah di Telegram. Untuk mematikan kendali tanpa mematikan notifikasi, isi `TELEGRAM_CONTROL=off` di `.env`.

Kalau komputer mati atau internetnya putus, notifikasi juga tidak bisa terkirim. Tidak adanya ringkasan harian adalah tanda bot tidak berjalan.

## Beberapa koin sekaligus

Bot memantau 1 sampai 5 pasangan (bawaan: BTC, ETH, BNB, SOL, XRP). Setiap koin punya posisi, order, dan stop loss sendiri. Nominal berlaku per koin, jadi 25 USDT dengan lima koin berarti paling banyak 125 USDT terpakai.

Batas rugi harian dan rugi beruntun dihitung gabungan. Rugi berjalan semua posisi ikut memakan batas harian; untung berjalan tidak menambahnya. Batas gabungan ini dijaga bot, jadi butuh komputer menyala. Stop di Binance hanya menjaga tiap koin sendiri-sendiri: kalau komputer mati, total rugi bisa melewati batas harian.

Lima koin ini cenderung naik turun bersamaan, jadi memantau lima koin tidak berarti risikonya terbagi lima.

## Jarak ke sinyal beli

Untuk strategi Breakout, dashboard dan tombol **Status** di Telegram menampilkan berapa persen lagi harga harus naik. Batasnya adalah harga tertinggi 40 candle atau garis tren, mana yang lebih tinggi. Bot membeli hanya kalau candle **tutup** di atas batas itu; menyentuh sebentar tidak cukup. Batasnya bergeser setiap candle baru.

## Ekspor ke Excel

Tombol **Unduh Excel** ada di halaman Riwayat. Lembar **Trade** berisi semua trade, dan lembar **Ringkasan** berisi hasil per koin. Untuk Testnet, yang tidak memungut fee, ada kolom perkiraan fee dan hasil setelah fee dengan persentase fee dari Pengaturan.

## Peringatan kalau bot mati

Telegram tidak bisa mengabari kalau Mac mati atau internetnya putus. Untuk itu, aplikasi mengirim tanda hidup setiap 5 menit ke layanan pemantau di luar Mac. Kalau tandanya berhenti, layanan itu yang mengabari Anda.

1. Buat akun di https://healthchecks.io, lalu buat satu check.
2. Atur **Period** 5 menit dan **Grace Time** 15 menit.
3. Di halaman Integrations, pastikan email aktif, dan tambahkan Telegram kalau mau.
4. Salin alamat ping (`https://hc-ping.com/...`) ke `HEALTHCHECK_URL` di `.env`.
5. Jalankan `npm run autostart`, lalu cek kartunya di Pengaturan.

Tanda hidup juga ditahan kalau bot aktif tetapi gagal bekerja lebih dari 5 menit. Tidak ada data bot yang dikirim; layanan itu hanya melihat alamat IP dan waktunya. Alamat ping jangan dibagikan, karena siapa pun yang memilikinya bisa mengirim tanda palsu.

Peringatan juga muncul saat Mac sengaja dimatikan. Pakai tombol **Pause** di Healthchecks.io kalau tidak ingin dikabari.

## Strategi

| Strategi | Beli | Jual |
|---|---|---|
| Fast | Candle tutup naik | Candle tutup turun |
| Bounce | %K memotong %D ke atas dari area jenuh jual | %K memotong %D ke bawah dari area jenuh beli |
| Momentum | EMA cepat di atas EMA lambat dan dorongan cukup | EMA cepat di bawah EMA lambat |
| Breakout (bawaan) | Tutup di atas harga tertinggi 40 candle | Tutup di bawah harga terendah 20 candle |
| Signal | Sesuai jadwal | Sesuai jadwal |

Semua posisi juga bisa keluar lewat take profit, stop loss, batas rugi harian, atau batas waktu.

Filter tren (bawaan: EMA 200) menahan pembelian saat harga di bawah tren panjang. Trailing stop tersedia, bawaannya mati.

## Hasil uji strategi

38 kombinasi dibandingkan di BTC, ETH, BNB, SOL, dan XRP memakai data 2022-2024. Pilihan dikunci sebelum data 2025-2026 dibuka. Pilihan: Breakout 40/20, EMA 200, candle 4 jam, stop loss 8%, 50 USDT per entry, fee 0,1%, slippage 0,05%. Angka adalah total lima koin.

| Periode | Trade | Hasil (USDT) |
|---|---|---|
| 2022-2024 (dipakai memilih) | 209 | +348,1 |
| 2025 sampai 25 Des 2026 (data uji) | 134 | +12,6 |
| Data uji, biaya dua kali lipat | 135 | -14,6 |

Tabel di atas menjumlahkan tiap koin secara terpisah. Backtest gabungan dengan satu modal dan satu batas risiko, 25 USDT per koin, 20 Jan 2022 sampai 25 Des 2026: 342 trade, +181,2 USDT, penurunan terdalam 51,4 USDT. Per tahun: -31,8, +92,5, +114,1, +14,5, -8,1.

Kesimpulan: kerugiannya jauh lebih kecil daripada aturan lama (460 hari terakhir, lima koin: -26,9 USDT dibanding -770,4 USDT), tetapi **belum terbukti menguntungkan**. Tanpa tiga trade terbaik, hasil di data uji menjadi -41,0. Jangan menyetel ulang aturan memakai data 2025-2026, karena setelah itu data tersebut tidak lagi bisa dipakai sebagai ujian.

## Yang perlu diketahui

- **Mode Testnet: stop loss dipasang di Binance** setelah pembelian terisi, jadi tetap bekerja saat komputer mati. Dashboard dan Telegram memberi tahu kalau pemasangannya gagal.
- Yang tetap butuh bot menyala: sinyal jual strategi, take profit, batas waktu, dan penggeseran trailing stop. Saat bot mati, stop tetap di harga terakhirnya.
- Stop menjual di harga pasar setelah tersentuh. Saat harga jatuh cepat, harga jualnya bisa lebih rendah dari stop.
- Jangan membatalkan order stop itu di Binance; bot akan memasangnya lagi.
- **Mode simulasi: stop loss hanya dijaga bot.** Kalau komputer mati atau tidur, stop loss tidak bekerja.
- Harga dicek setiap sekitar 3 detik, jadi harga keluar bisa meleset dari batas saat pasar bergerak cepat.
- **Hentikan** menghentikan entry baru dan tetap menjaga posisi. **Tutup semua posisi** langsung menjual semua posisi.
- **Mode Testnet: sinyal dihitung dari candle pasar asli Binance**, karena riwayat Testnet terhapus setiap reset. Order, saldo, dan pengecekan stop loss tetap memakai Testnet, jadi harga belinya bisa sedikit berbeda dari harga sinyal.
- Testnet direset berkala oleh Binance. Kalau asetnya hilang, pakai tombol **Hapus catatan posisi**.
- Dashboard hanya melayani komputer ini, ditambah satu alamat Tailscale kalau `PUBLIC_HOST` diisi.
- Backtest Signal paling akurat kalau jam sinyal sejajar dengan batas candle.

## Struktur

- `src/strategies.js`, `src/risk.js`: aturan, dipakai bersama oleh bot dan backtest
- `src/engine.js`: putaran bot, order, dan pemulihan setelah koneksi putus
- `src/profile.js`: nama dan foto pemilik dashboard
- `src/live.js`: harga pasar asli per detik untuk grafik dashboard, tidak dipakai untuk trading
- `src/brokers.js`, `src/binance.js`: simulasi, Testnet, dan API Binance
- `src/backtest.js`: uji historis
- `data/`: state dan riwayat trade

```bash
npm test
```
