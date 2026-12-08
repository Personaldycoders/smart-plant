# Smart Plant

Sistem pemantauan tanaman dan penyiraman berbasis ESP8266. Dashboard web menampilkan suhu, kelembapan udara, kelembapan tanah, serta status pompa. Penyiraman dapat berjalan otomatis atau melalui kontrol manual.

## Video Demo

[Tonton video demo Smart Plant](smart-plant-720p.mp4)

## Komponen

| Komponen | Sambungan ESP8266 |
| --- | --- |
| DHT22 | DATA ke D4 / GPIO2 |
| Sensor kelembapan tanah | AO ke A0 |
| LCD I2C 16×2 | SDA ke D2 / GPIO4, SCL ke D1 / GPIO5 |
| Relay pompa | IN ke D5 / GPIO14 |
| Tombol pengaturan WiFi | D3 / GPIO0 (tombol FLASH) |

Firmware menggunakan board Wemos D1 mini di PlatformIO. Sesuaikan pengaturan board jika memakai varian ESP8266 lain. Periksa kebutuhan daya pompa dan polaritas relay sebelum menyalakan perangkat.

## Struktur Proyek

```text
firmware/
  src/main.cpp        Firmware ESP8266
  config.example.h    Template konfigurasi perangkat
  platformio.ini      Board dan dependency firmware
web/
  server.js           Backend Express dan API
  db.js               Penyimpanan database JSON
  public_html/        Dashboard dan halaman login
  package.json        Dependency dan perintah aplikasi
deploy/
  .env.example        Template konfigurasi backend
  secrets.example.env Template alternatif konfigurasi server
  deploy.sh           Skrip deploy SFTP/SSH
  backup.sh           Skrip backup database
smart-plant-720p.mp4   Video demo
```

## Menjalankan Dashboard

Butuh Node.js 18 atau lebih baru dan npm. Jalankan dari root proyek:

```bash
cp deploy/.env.example web/.env
cd web
npm ci
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
node -e "console.log(require('bcryptjs').hashSync('ganti-dengan-password-anda', 10))"
```

Edit `web/.env`:

- `DEVICE_TOKEN`: isi dengan token acak hasil perintah pertama. Gunakan token yang sama pada firmware.
- `ADMIN_PASSWORD_HASH`: isi dengan hash hasil perintah kedua, menggunakan password pilihan sendiri.
- `DB_DATA_DIR`: untuk lokal, gunakan `./data`. Untuk server, gunakan direktori privat di luar document root.
- `PORT`: untuk lokal, gunakan `3000`.
- `NODE_ENV`: untuk lokal, gunakan `development`.

Kemudian jalankan:

```bash
npm run dev
```

Buka <http://127.0.0.1:3000> dan login menggunakan password yang dibuat tadi. Database dan folder data dibuat otomatis saat aplikasi berjalan.

## Menyiapkan Firmware

Salin template konfigurasi ke folder sumber:

```bash
cp firmware/config.example.h firmware/src/config.h
```

Isi `WIFI_SSID`, `WIFI_PASS`, `SERVER_URL`, dan `DEVICE_TOKEN` di `firmware/src/config.h`. `SERVER_URL` harus mengarah ke backend yang dapat dijangkau ESP8266.

Kalibrasikan `SOIL_DRY_RAW` dan `SOIL_WET_RAW` dari pembacaan sensor pada kondisi kering dan basah. Periksa juga `RELAY_ACTIVE_LOW`, batas durasi pompa, dan cooldown sesuai perangkat yang dipakai.

Dari folder `firmware/`, gunakan PlatformIO untuk build, upload, dan melihat log serial:

```bash
pio run
pio run --target upload
pio device monitor
```

## Deploy dan Backup

Template kredensial SFTP tersedia di `.env.local.example`. Salin menjadi `.env.local` lalu isi sesuai server sendiri.

Sebelum memakai `deploy/deploy.sh`, sesuaikan path lokal, path remote, domain, serta konfigurasi `web/ecosystem.config.js`. Skrip yang tersedia masih menggunakan path instalasi tertentu. Siapkan `.env` di server secara terpisah, pasang dependency backend, dan jalankan dengan PM2. Aktifkan HTTPS pada domain backend.

`deploy/backup.sh` menyalin database JSON ke folder backup dan menghapus backup berumur lebih dari 14 hari. Sesuaikan `DB_DATA_DIR` sebelum menjalankannya.

## File Privat

`.gitignore` mengecualikan file `.env` beserta variannya, `config.h`, database dan sesi login, dependency, hasil build, serta dokumen internal. Template `.example` tetap disertakan agar konfigurasi dapat dibuat ulang. Isi template hanya dengan placeholder.

Video demo tetap disertakan agar tautan di atas dapat dibuka dari repository. Periksa isi video sebelum memublikasikannya.

Sebelum commit, periksa daftar file dengan `git status --short` dan isi perubahan dengan `git diff --cached`. `.gitignore` tidak menghapus rahasia yang sudah pernah masuk commit; jika pernah terpublikasi, cabut atau ganti kredensialnya.
