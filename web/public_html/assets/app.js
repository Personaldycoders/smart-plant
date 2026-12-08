(function () {
  'use strict';
  const API_BASE = '/api';
  const REFRESH_INTERVAL = 10000;
  const DEMO = new URLSearchParams(window.location.search).get('demo') === '1' && !document.getElementById('login-form');
  const byId = id => document.getElementById(id);
  const text = (id, value) => { const el = byId(id); if (el) el.textContent = value; };
  const valueText = value => typeof value === 'number' && Number.isFinite(value) ? String(Math.round(value)) : '--';
  const state = { mode: 'AUTO', pump: null, online: false, controlReady: false, modeChanging: false,
    waterPhase: 'idle', commandId: null, waterEndsAt: 0, history: [], historyError: '', events: [], refreshing: false };
  const charts = new Map();
  let toastTimer;
  let fastPoll;
  let countdownTimer;
  let themePreference = 'system';
  const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function readStorage(storage, key) { try { return storage.getItem(key); } catch { return null; } }
  function writeStorage(storage, key, value) { try { storage.setItem(key, value); } catch {} }
  function applyTheme() {
    document.documentElement.dataset.theme = themePreference === 'system' ? (systemTheme.matches ? 'dark' : 'light') : themePreference;
    renderCharts();
  }
  function setupTheme() {
    const saved = readStorage(localStorage, 'smart_plant_theme');
    if (['light', 'dark', 'system'].includes(saved)) themePreference = saved;
    applyTheme();
    systemTheme.addEventListener('change', applyTheme);
    const select = byId('theme-select');
    if (select) {
      select.value = themePreference;
      select.addEventListener('change', () => {
        themePreference = select.value;
        writeStorage(localStorage, 'smart_plant_theme', themePreference);
        applyTheme();
      });
    }
  }
  function formatDate(iso) {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? 'Waktu tidak tersedia' : date.toLocaleString('id-ID', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false
    });
  }
  function formatHour(timestamp) {
    return new Date(timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
  }
  function toast(message) {
    const el = byId('toast');
    if (!el) return;
    clearTimeout(toastTimer);
    el.textContent = message;
    el.hidden = false;
    toastTimer = setTimeout(() => { el.hidden = true; }, 5000);
  }

  // Ganti adapter ini bila sumber data berpindah; kontrak endpoint backend tetap sama.
  async function apiFetch(endpoint, options = {}) {
    if (DEMO && window.SmartPlantDemo) return window.SmartPlantDemo.request(endpoint, options);
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json', ...options.headers };
    const token = readStorage(sessionStorage, 'auth_token');
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(`${API_BASE}${endpoint}`, { ...options, headers, credentials: 'same-origin', signal: AbortSignal.timeout(8000) });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || 'Permintaan gagal. Coba lagi.');
      error.status = response.status;
      throw error;
    }
    return data;
  }

  function showPage(focus = false) {
    const requested = window.location.hash.slice(1);
    const pageId = ['home', 'grafik', 'riwayat', 'profil'].includes(requested) ? requested : 'home';
    document.querySelectorAll('.page').forEach(page => { page.hidden = page.id !== pageId; });
    document.querySelectorAll('.nav-item').forEach(link => {
      if (link.dataset.page === pageId) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    });
    document.title = `${byId(`${pageId}-title`).textContent} - Smart Plant`;
    byId('topbar').classList.remove('is-hidden');
    window.scrollTo({ top: 0, behavior: 'instant' });
    if (focus) byId('dashboard').focus({ preventScroll: true });
    if (pageId === 'grafik') requestAnimationFrame(renderCharts);
  }
  function setupNavigation() {
    showPage();
    window.addEventListener('hashchange', () => showPage(true));
    const nav = document.querySelector('.nav-shell');
    const updateNavSpace = () => {
      const height = nav.getBoundingClientRect().height;
      if (height > 0) document.documentElement.style.setProperty('--bottom-nav-height', `${Math.ceil(height)}px`);
    };
    updateNavSpace();
    if (window.ResizeObserver) new window.ResizeObserver(updateNavSpace).observe(nav);
    let lastY = Math.max(0, window.scrollY);
    let direction = 0;
    let travel = 0;
    window.addEventListener('scroll', () => {
      const y = Math.max(0, window.scrollY);
      const delta = y - lastY;
      const nextDirection = Math.sign(delta);
      if (nextDirection !== direction) travel = 0;
      travel += Math.abs(delta);
      direction = nextDirection;
      if (y < 24) byId('topbar').classList.remove('is-hidden');
      else if (travel > 8) byId('topbar').classList.toggle('is-hidden', delta > 0);
      lastY = y;
    }, { passive: true });
    let resizeTimer;
    window.addEventListener('resize', () => { updateNavSpace(); clearTimeout(resizeTimer); resizeTimer = setTimeout(renderCharts, 150); });
    document.fonts?.ready.then(renderCharts);
    byId('chart-library')?.addEventListener('load', renderCharts);
  }

  function renderPump(pump) {
    state.pump = pump;
    text('pump', pump === 1 ? 'NYALA' : pump === 0 ? 'MATI' : '--');
    byId('pump').classList.toggle('on', pump === 1);
    byId('pump').classList.toggle('off', pump === 0);
  }
  function renderControls() {
    document.body.dataset.mode = state.mode;
    document.querySelectorAll('.seg-btn').forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.mode === state.mode));
      btn.disabled = state.modeChanging || state.waterPhase !== 'idle';
    });
    text('profile-mode', state.mode === 'MANUAL' ? 'Manual' : 'Otomatis');
    const btn = byId('water-btn');
    btn.disabled = state.mode !== 'MANUAL' || !state.online || !state.controlReady || state.modeChanging || state.waterPhase !== 'idle' || state.pump !== 0;
    if (state.waterPhase === 'sending') { btn.textContent = 'Mengirim perintah...'; text('hint', 'Perintah penyiraman sedang dikirim.'); }
    else if (state.waterPhase === 'pending') { btn.textContent = 'Menunggu perangkat...'; text('hint', 'Perintah terkirim. Countdown dimulai saat pompa terdeteksi menyala.'); }
    else if (state.waterPhase === 'running') {
      const left = Math.max(0, Math.ceil((state.waterEndsAt - Date.now()) / 1000));
      btn.textContent = `Menyiram · ${left} detik`;
      text('hint', DEMO ? 'Simulasi penyiraman. Pompa mati otomatis setelah 10 detik.' : 'Perangkat menjalankan penyiraman 10 detik. Countdown adalah perkiraan.');
      byId('countdown-fill').style.width = `${left * 10}%`;
    } else if (state.waterPhase === 'settling') { btn.textContent = 'Memastikan pompa mati...'; text('hint', 'Menunggu pembacaan perangkat untuk memastikan pompa sudah mati.'); }
    else {
      btn.textContent = 'Siram 10 detik';
      if (!state.controlReady) text('hint', 'Memuat status kontrol sebelum penyiraman.');
      else if (state.mode !== 'MANUAL') text('hint', 'Mode MANUAL untuk mengaktifkan tombol siram.');
      else if (!state.online) text('hint', 'Perangkat terputus. Tunggu tersambung sebelum menyiram.');
      else if (state.pump !== 0) text('hint', state.pump === 1 ? 'Pompa sedang menyala. Tunggu hingga mati.' : 'Menunggu status pompa dari perangkat.');
      else text('hint', 'Tekan untuk menyiram selama 10 detik.');
    }
    byId('countdown-track').hidden = state.waterPhase !== 'running';
  }
  async function fetchSensorStatus() {
    try {
      const data = await apiFetch('/sensor-status');
      text('air_temp', valueText(data.temperature)); text('air_humidity', valueText(data.humidity)); text('soil_moisture', valueText(data.soil_moisture));
      const validSoil = typeof data.soil_moisture === 'number' && data.soil_moisture >= 0 && data.soil_moisture <= 100;
      const warn = validSoil && data.soil_moisture < 30;
      byId('soil_moisture').closest('.soil-cell').classList.toggle('warn', warn);
      text('soil-status', !validSoil ? 'Belum terbaca' : warn ? 'Di bawah 30%' : 'Cukup lembap');
      byId('soil-meter-fill').style.width = `${validSoil ? data.soil_moisture : 0}%`;
      renderPump(data.pump_state);
      state.online = Boolean(data.device_online);
      byId('conn-text').previousElementSibling.classList.toggle('online', state.online);
      byId('conn-text').previousElementSibling.classList.toggle('offline', !state.online);
      text('conn-text', DEMO ? 'Perangkat simulasi' : state.online ? 'Perangkat tersambung' : 'Perangkat terputus');
      text('profile-device', DEMO ? 'Simulasi' : state.online ? 'Tersambung' : 'Terputus');
      const hasData = [data.temperature, data.humidity, data.soil_moisture].some(v => typeof v === 'number');
      text('sensor-message', DEMO ? 'Pembacaan contoh untuk mencoba dashboard.' : !hasData ? 'Belum ada pembacaan. Tunggu perangkat mengirim data.' : !state.online ? `Data terakhir: ${data.time_ago || 'waktu tidak tersedia'}.` : 'Pembacaan terbaru dari perangkat.');
      document.body.dataset.refresh = 'ok';
      if (state.waterPhase === 'pending' && data.pump_state === 1 && state.online) startCountdown();
      else if (['running', 'settling'].includes(state.waterPhase) && data.pump_state === 0 && state.online) finishWater();
    } catch {
      state.online = false;
      renderPump(null);
      ['air_temp', 'air_humidity', 'soil_moisture'].forEach(id => text(id, '--'));
      byId('soil_moisture').closest('.soil-cell').classList.remove('warn');
      text('soil-status', 'Tidak tersedia');
      byId('soil-meter-fill').style.width = '0%';
      text('conn-text', 'Koneksi gagal'); text('profile-device', 'Koneksi gagal');
      byId('conn-text').previousElementSibling.classList.remove('online');
      byId('conn-text').previousElementSibling.classList.add('offline');
      text('sensor-message', 'Pembacaan gagal dimuat. Mencoba lagi pada pembaruan berikutnya.');
      document.body.dataset.refresh = 'error';
    }
    renderControls();
  }
  async function fetchControlStatus() {
    try {
      const data = await apiFetch('/control-status');
      state.controlReady = true;
      if (!state.modeChanging && ['AUTO', 'MANUAL'].includes(data.mode)) state.mode = data.mode;
      // Polling dashboard tidak menerima consumed=true; gunakan hilangnya perintah aktif.
      if (data.active_command?.command?.startsWith('MANUAL_PUMP') && state.waterPhase === 'idle') {
        state.waterPhase = 'pending'; state.commandId = data.active_command.id; beginFastPolling();
      }
    } catch {
      state.controlReady = false;
    }
    renderControls();
  }
  async function changeMode(mode) {
    if (state.modeChanging || state.waterPhase !== 'idle' || mode === state.mode) return;
    state.modeChanging = true; renderControls();
    try {
      const data = await apiFetch('/device', { method: 'POST', body: JSON.stringify({ action: 'set_mode', mode }) });
      state.mode = data.mode || mode;
      state.controlReady = true;
      toast(`Mode ${state.mode === 'MANUAL' ? 'Manual' : 'Otomatis'} aktif.`);
    } catch (error) { toast(`Gagal mengubah mode: ${error.message}`); }
    finally { state.modeChanging = false; renderControls(); }
  }
  function beginFastPolling() {
    if (fastPoll) return;
    let attempts = 0;
    fastPoll = setInterval(() => {
      refreshStatus();
      if (++attempts >= 45) {
        clearInterval(fastPoll); fastPoll = null;
        toast('Status pompa belum terkonfirmasi. Pembaruan tetap berjalan setiap 10 detik.');
      }
    }, 1000);
  }
  function stopWaterTimers() { clearInterval(fastPoll); clearInterval(countdownTimer); fastPoll = null; countdownTimer = null; }
  function startCountdown() {
    state.waterPhase = 'running'; state.waterEndsAt = Date.now() + 10000;
    clearInterval(countdownTimer);
    countdownTimer = setInterval(() => {
      if (Date.now() >= state.waterEndsAt) { state.waterPhase = 'settling'; clearInterval(countdownTimer); }
      renderControls();
    }, 250);
    renderControls();
  }
  function finishWater() {
    state.waterPhase = 'idle'; state.commandId = null; stopWaterTimers(); renderControls();
    toast(DEMO ? 'Simulasi selesai. Pompa sudah mati.' : 'Pompa terdeteksi mati.');
  }
  async function water() {
    if (byId('water-btn').disabled) return;
    state.waterPhase = 'sending'; byId('hint').classList.remove('error'); renderControls();
    try {
      const data = await apiFetch('/device', { method: 'POST', body: JSON.stringify({ action: 'manual_pump', duration: 10 }) });
      state.commandId = data.command_id; state.waterPhase = 'pending';
      state.events.unshift({ created_at: new Date().toISOString(), title: DEMO ? 'Penyiraman manual' : 'Perintah penyiraman manual', duration: 10 });
      state.events = state.events.slice(0, 20);
      if (!DEMO) writeStorage(sessionStorage, 'smart_plant_events', JSON.stringify(state.events));
      renderEvents(); renderControls(); beginFastPolling();
      await refreshStatus();
    } catch (error) {
      state.waterPhase = 'idle'; stopWaterTimers(); renderControls();
      text('hint', `Gagal mengirim perintah: ${error.message}`); byId('hint').classList.add('error'); toast('Perintah siram gagal dikirim.');
    }
  }
  async function refreshStatus() {
    if (state.refreshing) return;
    state.refreshing = true;
    try { await fetchSensorStatus(); await fetchControlStatus(); }
    finally { state.refreshing = false; }
  }

  function emptyRow(body, columns, message) {
    const row = document.createElement('tr'); const cell = document.createElement('td');
    cell.colSpan = columns; cell.className = 'empty-state'; cell.textContent = message;
    row.appendChild(cell); body.replaceChildren(row);
  }
  function appendCell(row, value, label) {
    const cell = document.createElement('td'); cell.textContent = value;
    if (label) cell.dataset.label = label;
    row.appendChild(cell);
  }
  function renderHistory() {
    const table = byId('log-body'); const chartTable = byId('chart-data-body');
    if (!state.history.length) {
      const message = state.historyError || 'Belum ada pembacaan. Riwayat muncul saat perangkat mengirim data.';
      emptyRow(table, 5, message); emptyRow(chartTable, 3, message); return;
    }
    table.replaceChildren(); chartTable.replaceChildren();
    state.history.forEach((item, i) => {
      const chartRow = document.createElement('tr');
      appendCell(chartRow, formatDate(item.created_at)); appendCell(chartRow, valueText(item.soil_moisture)); appendCell(chartRow, valueText(item.air_temp)); chartTable.appendChild(chartRow);
      if (i >= 10) return;
      const row = document.createElement('tr');
      appendCell(row, formatDate(item.created_at), 'Waktu'); appendCell(row, valueText(item.air_temp), 'Suhu (°C)');
      appendCell(row, valueText(item.air_humidity), 'Udara (%)'); appendCell(row, valueText(item.soil_moisture), 'Tanah (%)');
      appendCell(row, item.pump_state === 1 ? 'NYALA' : item.pump_state === 0 ? 'MATI' : '--', 'Pompa'); table.appendChild(row);
    });
  }
  function renderEvents() {
    const list = byId('event-list'); list.replaceChildren();
    if (!state.events.length) { const item = document.createElement('li'); item.className = 'empty-state'; item.textContent = 'Belum ada aktivitas penyiraman di sesi ini.'; list.appendChild(item); return; }
    state.events.forEach(event => {
      const row = document.createElement('li'); row.className = 'event-row';
      const icon = document.createElement('span'); icon.className = 'event-icon'; icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 3C9 7 5.5 11 5.5 14.5a6.5 6.5 0 0 0 13 0C18.5 11 15 7 12 3Z"/><path d="M9 14.5a3 3 0 0 0 3 3"/></svg>';
      const content = document.createElement('div'); content.className = 'event-content';
      const title = document.createElement('strong'); title.textContent = event.title;
      const time = document.createElement('time'); time.dateTime = event.created_at; time.textContent = formatDate(event.created_at);
      content.append(title, time);
      const duration = document.createElement('span'); duration.className = 'event-duration'; duration.textContent = `${event.duration} detik${DEMO ? '' : ' diminta'}`;
      row.append(icon, content, duration); list.appendChild(row);
    });
  }
  async function fetchHistory() {
    try {
      const data = await apiFetch('/history?hours=24'); state.historyError = '';
      state.history = (Array.isArray(data.history) ? data.history : []).filter(item => Number.isFinite(new Date(item.created_at).getTime())).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    } catch { state.history = []; state.historyError = 'Riwayat gagal dimuat. Mencoba lagi pada pembaruan berikutnya.'; }
    renderHistory(); renderCharts();
  }

  function renderCharts() {
    const page = byId('grafik'); if (!page) return;
    const style = getComputedStyle(document.documentElement);
    const color = name => style.getPropertyValue(name).trim();
    const end = Date.now(); const start = end - 24 * 3600000;
    const points = [...state.history].reverse().filter(item => new Date(item.created_at).getTime() >= start);
    const configs = [
      { id: 'chart-soil', key: 'soil_moisture', min: 0, max: 100, unit: '%', color: color('--chart-line-ok'), thresholds: [30, 60] },
      { id: 'chart-air', key: 'air_temp', min: -5, max: 40, unit: '°C', color: color('--chart-line-warn'), thresholds: [] }
    ];
    configs.forEach(config => {
      const canvas = byId(config.id); const empty = byId(`${config.id}-empty`);
      const values = points.filter(p => typeof p[config.key] === 'number' && Number.isFinite(p[config.key]));
      const ready = values.length >= 2;
      canvas.hidden = !ready; empty.hidden = ready;
      empty.textContent = state.historyError || 'Grafik muncul setelah ada minimal 2 pembacaan sensor.';
      const latest = values.at(-1); text(config.id === 'chart-soil' ? 'soil-chart-reading' : 'air-chart-reading', latest ? `${valueText(latest[config.key])}${config.unit}` : '--');
      if (page.hidden || !ready) return;
      if (config.key === 'air_temp') { config.min = Math.min(-5, Math.floor(Math.min(...values.map(p => p.air_temp)) / 5) * 5 - 5); config.max = Math.max(40, Math.ceil(Math.max(...values.map(p => p.air_temp)) / 5) * 5 + 5); }
      if (charts.has(canvas.id)) { charts.get(canvas.id).destroy(); charts.delete(canvas.id); }
      if (window.Chart) {
        const maxTimeLabels = Math.max(2, Math.min(5, Math.floor(canvas.parentElement.getBoundingClientRect().width / 85)));
        const datasets = [{ data: points.map(p => ({ x: new Date(p.created_at).getTime(), y: typeof p[config.key] === 'number' ? p[config.key] : null })), borderColor: config.color, borderWidth: 2, pointRadius: 2, tension: .25, spanGaps: false }];
        config.thresholds.forEach(value => datasets.push({ data: [{ x: start, y: value }, { x: end, y: value }], borderColor: color('--chart-threshold'), borderDash: [5, 5], borderWidth: 1, pointRadius: 0 }));
        charts.set(canvas.id, new window.Chart(canvas, { type: 'line', data: { datasets }, options: {
          responsive: true, maintainAspectRatio: false, animation: false,
          plugins: { legend: { display: false }, tooltip: { filter: item => item.datasetIndex === 0, callbacks: { title: items => formatHour(items[0].parsed.x), label: item => `${item.parsed.y}${config.unit}` } } },
          scales: { x: { type: 'linear', min: start, max: end, grid: { display: false }, ticks: { color: color('--chart-axis'), font: { size: 12 }, maxTicksLimit: maxTimeLabels, maxRotation: 0, minRotation: 0, callback: formatHour } }, y: { min: config.min, max: config.max, ticks: { color: color('--chart-axis'), font: { size: 12 }, maxTicksLimit: 6 }, grid: { color: color('--chart-grid') } } }
        } }));
      } else drawCanvasChart(canvas, points, config, start, end, color);
    });
  }
  // Fallback agar grafik tetap terbaca ketika Chart.js dari CDN tidak tersedia.
  function drawCanvasChart(canvas, points, config, start, end, color) {
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    const rect = canvas.getBoundingClientRect(); if (!rect.width) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = rect.width * dpr; canvas.height = rect.height * dpr; ctx.scale(dpr, dpr);
    const w = rect.width; const h = rect.height; const pad = { left: 40, right: 25, top: 16, bottom: 32 };
    const pw = w - pad.left - pad.right; const ph = h - pad.top - pad.bottom;
    const x = t => pad.left + (t - start) / (end - start) * pw;
    const y = v => pad.top + (1 - (v - config.min) / (config.max - config.min)) * ph;
    ctx.font = '12px system-ui'; ctx.lineWidth = 1;
    for (let i = 0; i <= 5; i++) {
      const value = config.min + (config.max - config.min) * i / 5;
      ctx.strokeStyle = color('--chart-grid'); ctx.beginPath(); ctx.moveTo(pad.left, y(value)); ctx.lineTo(w - pad.right, y(value)); ctx.stroke();
      ctx.fillStyle = color('--chart-axis'); ctx.textAlign = 'right'; ctx.fillText(Math.round(value), pad.left - 6, y(value) + 4);
    }
    config.thresholds.forEach(value => {
      ctx.setLineDash([5, 5]); ctx.strokeStyle = color('--chart-threshold'); ctx.beginPath(); ctx.moveTo(pad.left, y(value)); ctx.lineTo(w - pad.right, y(value)); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = color('--chart-threshold'); ctx.textAlign = 'right'; ctx.fillText(`${value}%`, w - pad.right, y(value) - 5);
    });
    ctx.fillStyle = color('--chart-axis'); ctx.textAlign = 'center';
    const timeSteps = Math.max(1, Math.min(4, Math.floor(pw / 85)));
    for (let i = 0; i <= timeSteps; i++) { const t = start + (end - start) * i / timeSteps; ctx.fillText(formatHour(t), x(t), h - 9); }
    ctx.save(); ctx.beginPath(); ctx.rect(pad.left, pad.top, pw, ph); ctx.clip(); ctx.strokeStyle = config.color; ctx.lineWidth = 2; ctx.beginPath();
    let connected = false;
    points.forEach(point => {
      const value = point[config.key];
      if (typeof value !== 'number' || !Number.isFinite(value)) { connected = false; return; }
      const px = x(new Date(point.created_at).getTime()); const py = y(value);
      if (connected) ctx.lineTo(px, py); else ctx.moveTo(px, py); connected = true;
    });
    ctx.stroke(); ctx.restore();
  }

  async function logout(event) {
    event.preventDefault();
    if (DEMO) { window.location.href = readStorage(sessionStorage, 'auth_token') ? '/' : '/login.html'; return; }
    try { await apiFetch('/logout', { method: 'POST' }); } catch {}
    try { sessionStorage.removeItem('auth_token'); sessionStorage.removeItem('smart_plant_events'); } catch {}
    window.location.href = '/login.html';
  }
  function setupLogin() {
    const form = byId('login-form'); const input = byId('password'); const error = byId('password-error'); const btn = byId('submit-btn');
    if (readStorage(sessionStorage, 'auth_token')) { window.location.href = '/'; return; }
    const showError = message => { input.setAttribute('aria-invalid', 'true'); error.hidden = false; error.textContent = message; };
    input.addEventListener('input', () => { input.removeAttribute('aria-invalid'); error.hidden = true; });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (btn.disabled) return;
      if (!input.value) { showError('Password diperlukan.'); input.focus(); return; }
      error.hidden = true; input.removeAttribute('aria-invalid'); btn.disabled = true; btn.classList.add('loading'); btn.setAttribute('aria-busy', 'true'); btn.textContent = 'Memeriksa...';
      try {
        const data = await apiFetch('/login', { method: 'POST', body: JSON.stringify({ password: input.value }) });
        if (!data.success || !data.token) throw new Error('Password salah.');
        writeStorage(sessionStorage, 'auth_token', data.token); window.location.href = '/';
      } catch (err) { showError(`Gagal masuk: ${err.message}`); }
      finally { btn.disabled = false; btn.classList.remove('loading'); btn.setAttribute('aria-busy', 'false'); btn.textContent = 'Masuk'; }
    });
  }
  function init() {
    setupTheme();
    if (byId('login-form')) { setupLogin(); return; }
    if (!DEMO && !readStorage(sessionStorage, 'auth_token')) { window.location.href = '/login.html'; return; }
    if (DEMO) {
      byId('demo-notice').hidden = false; text('logout-link', 'Tutup demo'); text('profile-logout', 'Tutup demo'); text('profile-session', 'Demo tanpa akun');
      text('event-source', 'Data contoh'); text('event-note', 'Contoh aktivitas penyiraman. Semua kontrol di mode demo disimulasikan.');
      state.events = [...window.SmartPlantDemo.events];
    } else {
      try { const saved = JSON.parse(readStorage(sessionStorage, 'smart_plant_events') || '[]'); if (Array.isArray(saved)) state.events = saved.filter(e => e && typeof e.title === 'string' && typeof e.duration === 'number' && typeof e.created_at === 'string').slice(0, 20); } catch {}
    }
    setupNavigation(); renderEvents();
    document.querySelectorAll('.seg-btn').forEach(btn => btn.addEventListener('click', () => changeMode(btn.dataset.mode)));
    byId('water-btn').addEventListener('click', water);
    byId('logout-link').addEventListener('click', logout); byId('profile-logout').addEventListener('click', logout);
    refreshStatus(); fetchHistory();
    setInterval(() => { refreshStatus(); fetchHistory(); }, REFRESH_INTERVAL);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
