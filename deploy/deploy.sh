#!/usr/bin/env bash
# deploy/deploy.sh - Node.js version with PM2
# Upload web/ ke server serv00 lewat SFTP, install deps, restart PM2

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m'

die() { echo -e "${RED}Error: $1${NC}"; exit 1; }
info() { echo -e "${GREEN}INFO: $1${NC}"; }
warn() { echo -e "${YELLOW}WARNING: $1${NC}"; }

# 1. Baca .env.local
[ ! -f .env.local ] && die "File .env.local tidak ditemukan! Salin dari .env.local.example dan isi kredensial SFTP-nya."
export $(grep -v '^#' .env.local | xargs)

for var in SFTP_HOST SFTP_USER SFTP_REMOTE_DIR; do
    [ -z "${!var}" ] && die "Variabel $var di .env.local kosong!"
done
SFTP_PORT="${SFTP_PORT:-22}"

info "Memulai deploy ke $SFTP_HOST:$SFTP_PORT$SFTP_REMOTE_DIR..."

# 2. SSH key
SSH_KEY_PATH=""
PROJECT_KEY_PATH="$HOME/.ssh/smartplant_ed25519"

if [ -n "${SSH_KEY_PATH:-}" ] && [ -f "$SSH_KEY_PATH" ]; then
    info "Menggunakan SSH key dari environment variable: $SSH_KEY_PATH"
    SSH_KEY_PATH_USED="$SSH_KEY_PATH"
elif [ -f "$PROJECT_KEY_PATH" ]; then
    info "Menggunakan SSH key proyek: $PROJECT_KEY_PATH"
    SSH_KEY_PATH_USED="$PROJECT_KEY_PATH"
else
    info "Mencari kunci SSH alternate (kecuali ~/.ssh/id_rsa)..."
    for key in "$HOME/.ssh/id_ed25519" "$HOME/.ssh/id_ecdsa" "$HOME/.ssh/id_ed25519_sk"; do
        [ -f "$key" ] && { info "Ditemukan kunci: $key"; SSH_KEY_PATH_USED="$key"; break; }
    done
fi

[ -z "${SSH_KEY_PATH_USED:-}" ] && die "Tidak ada SSH key yang bisa dipakai. Setup key di panel serv00 atau set SSH_KEY_PATH."

# 3. known_hosts proyek
PROJECT_KNOWN_HOSTS="deploy/known_hosts"
[ ! -f "$PROJECT_KNOWN_HOSTS" ] && { touch "$PROJECT_KNOWN_HOSTS"; chmod 600 "$PROJECT_KNOWN_HOSTS"; info "Membuat known_hosts proyek di $PROJECT_KNOWN_HOSTS"; }
grep -q "$SFTP_HOST" "$PROJECT_KNOWN_HOSTS" 2>/dev/null || info "Host $SFTP_HOST belum ada di known_hosts proyek. Ketik 'yes' saat ditanya."

# 4. Upload files via SFTP
info "Upload file via SFTP..."

BATCH_FILE=$(mktemp)
trap "rm -f '$BATCH_FILE'" EXIT
chmod 600 "$BATCH_FILE"

cat > "$BATCH_FILE" <<EOF
# --- public_html (document root) ---
cd ${SFTP_REMOTE_DIR}
mkdir public_html
cd public_html
mkdir assets

# Upload Node.js backend files
put /home/dycoders/Documents/newproject/smart-plant/web/server.js server.js
put /home/dycoders/Documents/newproject/smart-plant/web/db.js db.js
put /home/dycoders/Documents/newproject/smart-plant/web/package.json package.json
put /home/dycoders/Documents/newproject/smart-plant/web/ecosystem.config.js ecosystem.config.js

# Upload frontend files
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/index.html index.html
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/login.html login.html
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/.htaccess .htaccess
cd assets
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/assets/style.css style.css
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/assets/app.js app.js
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/assets/demo.js demo.js
put /home/dycoders/Documents/newproject/smart-plant/web/public_html/assets/theme.js theme.js

# --- data directory (JSON database files) ---
cd ${SFTP_REMOTE_DIR}
mkdir data
mkdir logs

quit
EOF

if ! sftp -i "$SSH_KEY_PATH_USED" -P "$SFTP_PORT" -b "$BATCH_FILE" "${SFTP_USER}@${SFTP_HOST}"; then
    warn "Gagal upload file via SFTP"
    exit 1
fi

info "File terupload. Install dependencies dan restart PM2 via SSH..."

# 5. SSH commands to install deps and restart PM2
SSH_CMD=$(cat <<'ENDSSH'
set -e
cd /usr/home/hsjteam/domains/iot.idycoders.xyz/public_html

# Load environment variables
if [ -f .env ]; then
    export $(grep -v '^#' .env | xargs)
fi

# Install Node.js dependencies
echo "Installing npm dependencies..."
npm ci --production 2>&1 | tail -20

# Create .env if not exists (from example)
if [ ! -f .env ]; then
    echo "WARNING: .env not found. Copy from deploy/secrets.example.env and fill in values."
fi

# Ensure data directory exists
mkdir -p ../data ../logs

# Stop existing PM2 process
pm2 stop smart-plant-api 2>/dev/null || true
pm2 delete smart-plant-api 2>/dev/null || true

# Start with PM2
pm2 start ecosystem.config.js

# Save PM2 config
pm2 save

echo "PM2 status:"
pm2 status
ENDSSH
)

ssh -i "$SSH_KEY_PATH_USED" -P "$SFTP_PORT" "${SFTP_USER}@${SFTP_HOST}" "$SSH_CMD"

if [ $? -eq 0 ]; then
    info "========================================"
    echo -e "${GREEN}Deploy SUCCESS!${NC}"
    echo "Node.js API running on PM2"
    echo "Frontend: https://iot.idycoders.xyz/"
    echo "API: https://iot.idycoders.xyz/api/sensor-status"
    info "========================================"
else
    warn "Gagal menjalankan perintah SSH. Cek manual:"
    info "ssh -i $SSH_KEY_PATH_USED -P $SFTP_PORT ${SFTP_USER}@${SFTP_HOST}"
    exit 1
fi
