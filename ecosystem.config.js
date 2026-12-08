module.exports = {
  apps: [
    {
      name: 'digit-be',
      script: 'src/server.js',
      instances: 1,
      exec_mode: 'fork',
      autorestart: false, // User requested: manual restart on crash
      watch: false,
      max_memory_restart: '1G',
      env: {
        NODE_ENV: 'production'
      }
    }
  ]
};
