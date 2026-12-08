const express = require('express');
const bcrypt = require('bcryptjs');
const cors = require('cors');
const helmet = require('helmet');
const path = require('path');
const crypto = require('crypto');
const { JsonDB } = require('./db.js');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(helmet({
  contentSecurityPolicy: false
}));
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Serve static files from public_html
app.use(express.static(path.join(__dirname, 'public_html')));

// Database setup - JSON file based (no native modules)
const dataDir = process.env.DB_DATA_DIR || path.join(__dirname, 'data');
const db = new JsonDB(dataDir);

// Initialize default settings
function initDatabase() {
  const settings = db.all('settings');
  if (settings.length === 0) {
    db.run('settings', { key: 'mode', value: 'AUTO' });
    db.run('settings', { key: 'last_pump_on', value: '' });
    db.run('settings', { key: 'pump_total_seconds_today', value: '0' });
  }
}

initDatabase();

// Helper functions
function getSetting(key) {
  const row = db.get('settings', { key });
  return row ? row.value : null;
}

function setSetting(key, value) {
  db.update('settings', { value }, { key });
}

function latestSensor() {
  const rows = db.all('sensor_logs');
  if (rows.length === 0) return null;
  return rows.reduce((latest, row) =>
    new Date(row.created_at) > new Date(latest.created_at) ? row : latest
  );
}

function checkRateLimit(ip) {
  const cutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
  const attempts = db.filter('login_attempts', { ip });
  return attempts.filter(a => a.attempted_at > cutoff).length < 5;
}

function recordLoginAttempt(ip) {
  db.run('login_attempts', { ip, attempted_at: new Date().toISOString() });
}

function clearLoginAttempts(ip) {
  db.delete('login_attempts', { ip });
}

function deviceTokenValid(req) {
  const token = req.headers['x-device-token'];
  const validToken = process.env.DEVICE_TOKEN;
  return Boolean(validToken) && token === validToken;
}

function validateDeviceToken(req, res, next) {
  if (!deviceTokenValid(req)) {
    return res.status(401).json({ error: 'Token perangkat tidak valid' });
  }
  next();
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function createSession() {
  const token = crypto.randomBytes(32).toString('hex');
  db.run('sessions', {
    token,
    created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + SESSION_TTL_MS).toISOString()
  });
  return token;
}

function sessionValid(req) {
  const header = req.headers['authorization'] || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return false;

  const session = db.get('sessions', { token });
  if (!session) return false;

  if (new Date(session.expires_at).getTime() < Date.now()) {
    db.delete('sessions', { token });
    return false;
  }
  return true;
}

// Endpoint kontrol dari dashboard: cukup sesi admin, bukan token perangkat.
function validateAdmin(req, res, next) {
  if (!sessionValid(req)) {
    return res.status(401).json({ error: 'Sesi berakhir, silakan login ulang' });
  }
  next();
}

function pruneSessions() {
  const now = Date.now();
  db.all('sessions')
    .filter(s => new Date(s.expires_at).getTime() < now)
    .forEach(s => db.delete('sessions', { token: s.token }));
}

// ========== API ROUTES ==========

// POST /api/sensor - Receive data from ESP8266
app.post('/api/sensor', validateDeviceToken, (req, res) => {
  const { suhu, kelembapan_udara, kelembapan_tanah, pompa } = req.body;

  // Validation
  if (typeof suhu !== 'number' || suhu < -40 || suhu > 80) {
    return res.status(400).json({ error: 'Suhu tidak valid (-40 sampai 80)' });
  }
  if (typeof kelembapan_udara !== 'number' || kelembapan_udara < 0 || kelembapan_udara > 100) {
    return res.status(400).json({ error: 'Kelembapan udara tidak valid (0-100)' });
  }
  // -1 berarti perangkat mengirim bacaan sensor tanah yang tidak valid.
  const soilInvalid = kelembapan_tanah === -1;
  if (!soilInvalid && (typeof kelembapan_tanah !== 'number' || kelembapan_tanah < 0 || kelembapan_tanah > 100)) {
    return res.status(400).json({ error: 'Kelembapan tanah tidak valid (0-100)' });
  }
  if (typeof pompa !== 'number' || (pompa !== 0 && pompa !== 1)) {
    return res.status(400).json({ error: 'Pompa harus 0 atau 1' });
  }

  const result = db.run('sensor_logs', {
    air_temp: suhu,
    air_humidity: kelembapan_udara,
    soil_moisture: soilInvalid ? null : kelembapan_tanah,
    pump_state: pompa,
    created_at: new Date().toISOString()
  });

  res.json({ success: true, id: result.lastInsertRowid });
});

// GET /api/sensor-status - Latest sensor data + device status
app.get('/api/sensor-status', (req, res) => {
  try {
    const latest = latestSensor();
    const mode = getSetting('mode') || 'AUTO';

    let timeAgo = 'sedang ini';
    let deviceOnline = false;

    if (latest) {
      const diff = Math.floor((Date.now() - new Date(latest.created_at).getTime()) / 1000);
      deviceOnline = diff < 60;

      if (diff < 60) {
        timeAgo = `>${diff} detik lalu`;
      } else if (diff < 3600) {
        timeAgo = `>${Math.round(diff / 60)} menit lalu`;
      } else {
        timeAgo = `>${Math.round(diff / 3600)} jam lalu`;
      }
    }

    res.json({
      success: true,
      temperature: latest ? Math.round(latest.air_temp) : null,
      humidity: latest ? Math.round(latest.air_humidity) : null,
      soil_moisture: latest ? latest.soil_moisture : null,
      pump_state: latest ? latest.pump_state : null,
      mode,
      device_online: deviceOnline,
      time_ago: timeAgo
    });
  } catch (e) {
    res.status(500).json({ error: 'Kesalahan database: ' + e.message });
  }
});

// GET /api/control-status - Mode and pending command
// Perintah hanya ditandai terpakai bila permintaan datang dengan token perangkat yang valid.
app.get('/api/control-status', (req, res) => {
  try {
    const isDevice = deviceTokenValid(req);
    const mode = getSetting('mode') || 'AUTO';

    const pending = db
      .filter('control_commands', null)
      .filter(c => !c.consumed_at)
      .sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    const command = pending[0] || null;

    if (command && isDevice) {
      db.update(
        'control_commands',
        { consumed_at: new Date().toISOString() },
        { id: command.id }
      );
    }

    const latest = latestSensor();

    res.json({
      success: true,
      mode,
      active_command: command ? {
        id: command.id,
        command: command.command,
        created_at: command.created_at
      } : null,
      consumed: Boolean(command && isDevice),
      pump_state: latest ? latest.pump_state : null
    });
  } catch (e) {
    res.status(500).json({ error: 'Kesalahan database: ' + e.message });
  }
});

// POST /api/device - Dipakai dashboard (sesi admin)
app.post('/api/device', validateAdmin, (req, res) => {
  const { action } = req.body;

  switch (action) {
    case 'set_mode': {
      const { mode } = req.body;
      if (mode !== 'AUTO' && mode !== 'MANUAL') {
        return res.status(400).json({ error: 'Mode tidak valid. Gunakan AUTO atau MANUAL' });
      }
      setSetting('mode', mode);
      return res.json({ mode, success: true });
    }

    case 'manual_pump': {
      let { duration } = req.body;
      duration = Math.min(Math.max(parseInt(duration) || 10, 1), 300);

      const result = db.run('control_commands', {
        command: `MANUAL_PUMP_${duration}`,
        consumed_at: null,
        created_at: new Date().toISOString()
      });

      return res.json({
        success: true,
        command_id: result.lastInsertRowid,
        duration_seconds: duration,
        message: `Perintah siram manual dikirim (${duration} detik)`
      });
    }

    case 'get_history': {
      let { hours } = req.body;
      hours = Math.min(Math.max(parseInt(hours) || 24, 1), 168);

      return res.json({ success: true, history: historySince(hours) });
    }

    default:
      return res.status(400).json({ error: 'Aksi tidak dikenal. Gunakan: set_mode, manual_pump, atau get_history' });
  }
});


function historySince(hours) {
  const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  return db
    .all('sensor_logs')
    .filter(l => l.created_at >= cutoff)
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
    .slice(0, 100);
}

// POST /api/login - Web login
app.post('/api/login', (req, res) => {
  const ip = req.ip || req.connection.remoteAddress;

  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: 'Terlalu banyak percobaan. Coba lagi 15 menit.' });
  }

  const { password } = req.body;
  if (!password) {
    recordLoginAttempt(ip);
    return res.status(400).json({ error: 'Password diperlukan' });
  }

  const passwordHash = process.env.ADMIN_PASSWORD_HASH;
  if (!passwordHash) {
    return res.status(500).json({ error: 'Server tidak dikonfigurasi dengan benar' });
  }

  if (bcrypt.compareSync(password, passwordHash)) {
    clearLoginAttempts(ip);
    pruneSessions();
    const token = createSession();
    return res.json({ success: true, token });
  }

  recordLoginAttempt(ip);
  return res.status(401).json({ error: 'Password salah' });
});

// GET /api/history - History for dashboard
app.get('/api/history', (req, res) => {
  const hours = Math.min(Math.max(parseInt(req.query.hours) || 24, 1), 168);
  res.json({ success: true, history: historySince(hours) });
});

// POST /api/logout - Web logout
app.post('/api/logout', (req, res) => {
  const header = req.headers['authorization'] || '';
  if (header.startsWith('Bearer ')) {
    db.delete('sessions', { token: header.slice(7).trim() });
  }
  res.json({ success: true });
});

// Serve index.html for root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public_html', 'index.html'));
});

// Serve login.html for /login
app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public_html', 'login.html'));
});
app.get('/login.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'public_html', 'login.html'));
});

// Graceful shutdown
process.on('SIGINT', () => {
  db.close();
  process.exit(0);
});
process.on('SIGTERM', () => {
  db.close();
  process.exit(0);
});

// Start server
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Smart Plant API running on port ${PORT}`);
  console.log(`Data directory: ${dataDir}`);
});