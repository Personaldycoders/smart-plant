#!/usr/bin/env bash
# deploy/backup.sh
# Backup database JSON di server lewat SSH.
# Struktur: backup di luar public_html, nama file berisi tanggal, simpan 14 hari.

set -e

# Baca .env.local (jika ada di server)
if [ -f .env.local ]; then
    export $(grep -v '^#' .env.local | xargs)
fi

# Direktori data default jika tidak diset
DB_DATA_DIR="${DB_DATA_DIR:-/usr/home/hsjteam/domains/iot.idycoders.xyz/data}"
TABLES="sensor_logs settings control_commands login_attempts"

TANGGAL=$(date +"%Y%m%d_%H%M%S")

BACKUP_DIR="${DB_DATA_DIR}/backup"
mkdir -p "$BACKUP_DIR"

TARGET="$BACKUP_DIR/backup_${TANGGAL}"
mkdir -p "$TARGET"

for table in $TABLES; do
    src="${DB_DATA_DIR}/${table}.json"
    [ -f "$src" ] && cp "$src" "${TARGET}/${table}.json"
done

echo "Backup berhasil: $TARGET"

# Hapus backup yang lebih tua dari 14 hari
find "$BACKUP_DIR" -maxdepth 1 -name "backup_*" -type d -mtime +14 -exec rm -rf {} +

echo "Backup lama (>14 hari) telah dibersihkan."