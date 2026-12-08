module.exports = {
  apps: [{
    name: 'smart-plant-api',
    script: 'server.js',
    cwd: '/usr/home/hsjteam/domains/iot.idycoders.xyz/public_html',
    instances: 1,
    autorestart: true,
    watch: false,
    max_memory_restart: '150M',
    env: {
      NODE_ENV: 'production',
      PORT: 3000,
      DB_DATA_DIR: '/usr/home/hsjteam/domains/iot.idycoders.xyz/data',
      DEVICE_TOKEN: process.env.DEVICE_TOKEN || '',
      ADMIN_PASSWORD_HASH: process.env.ADMIN_PASSWORD_HASH || ''
    },
    error_file: '/usr/home/hsjteam/domains/iot.idycoders.xyz/logs/err.log',
    out_file: '/usr/home/hsjteam/domains/iot.idycoders.xyz/logs/out.log',
    log_file: '/usr/home/hsjteam/domains/iot.idycoders.xyz/logs/combined.log',
    time: true,
    merge_logs: true,
    log_date_format: 'YYYY-MM-DD HH:mm:ss Z'
  }]
};