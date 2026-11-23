// PM2 process definition for the RektaBuild HRM module on EC2.
// Usage: pm2 start ecosystem.config.cjs   (or: pm2 reload ecosystem.config.cjs)
// Requires Node.js 24 via NVM (see docs/DEPLOYMENT.md).
module.exports = {
  apps: [
    {
      name: "rektabuild-hrm",
      script: "index.js",
      cwd: __dirname,
      instances: 1,
      exec_mode: "fork",
      // Restart if memory grows unexpectedly; ~1 GiB instances should stay well under this.
      max_memory_restart: "400M",
      env: {
        NODE_ENV: "development",
      },
      env_production: {
        NODE_ENV: "production",
        // .env supplies PORT/HOST/DB_*/SESSION_SECRET/HRM_API_KEY.
        // HOST=127.0.0.1 keeps Node on loopback; Nginx is the only public face.
      },
      // Never log request headers/bodies — session cookies and API keys must
      // not end up in PM2 logs. Error stack traces only.
      error_file: "logs/pm2-error.log",
      out_file: "logs/pm2-out.log",
      log_date_format: "YYYY-MM-DD HH:mm:ss",
      merge_logs: true,
      kill_timeout: 5000,
      listen_timeout: 10000,
    },
  ],
};
