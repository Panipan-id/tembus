# Deployment server

Alamat: https://portofolio.serfia.my.id/

Repo di `/var/www/html/tembus`. Aplikasi berjalan sebagai pengguna `node`
di container `tembus`, melalui jaringan internal `dokploy-network`.
Port aplikasi tidak diterbitkan ke internet. Traefik menangani HTTPS dan
pengalihan HTTP, dengan konfigurasi di
`/etc/dokploy/traefik/dynamic/tembus.yml`.

```sh
cd /var/www/html/tembus
docker compose -f compose.production.yml up -d --build
docker compose -f compose.production.yml logs --tail 100
```

Container otomatis hidup setelah restart server. Data dan password tersimpan
di `data/`, cadangan data harian di `backups/` dengan retensi 30 hari.
Cadangan berada di server yang sama. Salin cadangan ke tempat lain untuk
melindungi dari kehilangan server. Cadangan kode awal tersedia sebagai
`backups/tembus-kode.bundle`; konfigurasi deployment disimpan terpisah dalam
`backups/deployment-files.tar.gz`. Cadangan harian di container hanya
menyimpan data aplikasi, bukan riwayat Git, `.env`, atau password.

Password awal sudah dibuat dari server. Ganti melalui Pengaturan dashboard.
Untuk mereset password, jalankan dari server lalu buat password baru melalui
modul Auth di container; pembuatan password melalui domain publik ditolak.
Jangan membuka endpoint setup publik atau mengganti Host proxy ke localhost.

Mode awal adalah simulasi (`paper`), bot berhenti. Tidak ada API key atau
token Telegram yang dikonfigurasi. Isi `.env` jika membutuhkan Binance
Testnet atau Telegram, kemudian jalankan kembali perintah deployment.

`LISTEN_HOST=0.0.0.0` hanya digunakan di jaringan container. Default aplikasi
tetap `127.0.0.1` untuk penggunaan lokal.
