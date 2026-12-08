(function () {
  'use strict';
  const hour = 60 * 60 * 1000;
  const startedAt = Date.now();
  let mode = 'AUTO';
  let pumpUntil = 0;
  let commandId = 0;
  let watered = false;

  const history = Array.from({ length: 25 }, (_, i) => ({
    created_at: new Date(startedAt - (24 - i) * hour).toISOString(),
    soil_moisture: Math.max(0, Math.round(48 - i * 2 + Math.sin(i / 2) * 8)),
    air_temp: Math.round((28 + Math.sin(i / 4) * 3) * 10) / 10,
    air_humidity: Math.round(66 + Math.cos(i / 4) * 7),
    pump_state: 0
  })).reverse();
  history[0] = { ...history[0], soil_moisture: 0, air_temp: 31, air_humidity: 66 };

  const events = [
    { created_at: new Date(startedAt - 2 * hour).toISOString(), title: 'Penyiraman otomatis', duration: 10 },
    { created_at: new Date(startedAt - 5 * hour).toISOString(), title: 'Penyiraman manual', duration: 10 },
    { created_at: new Date(startedAt - 9 * hour).toISOString(), title: 'Penyiraman otomatis', duration: 8 },
    { created_at: new Date(startedAt - 15 * hour).toISOString(), title: 'Penyiraman otomatis', duration: 10 }
  ];

  // Adapter demo hanya digunakan lewat ?demo=1; tidak pernah mengirim perintah ke API.
  window.SmartPlantDemo = {
    events,
    async request(endpoint, options = {}) {
      await new Promise(resolve => setTimeout(resolve, 180));
      const pump = Date.now() < pumpUntil ? 1 : 0;
      if (endpoint === '/sensor-status') {
        if (watered && !pump) history[0].soil_moisture = 38;
        return { temperature: 31, humidity: 66, soil_moisture: history[0].soil_moisture,
          pump_state: pump, mode, device_online: true, time_ago: 'baru saja' };
      }
      if (endpoint === '/control-status') return { mode, pump_state: pump, active_command: null };
      if (endpoint.startsWith('/history')) return { history };
      if (endpoint === '/device') {
        const body = JSON.parse(options.body);
        if (body.action === 'set_mode') mode = body.mode;
        if (body.action === 'manual_pump') {
          if (mode !== 'MANUAL' || pump) throw new Error('Pilih mode Manual dan tunggu pompa mati.');
          pumpUntil = Date.now() + body.duration * 1000;
          watered = true;
          return { success: true, command_id: ++commandId, duration_seconds: body.duration };
        }
        return { success: true, mode };
      }
      throw new Error('Aksi tidak tersedia dalam demo.');
    }
  };
})();
