const num = (v, def) => (Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : def);

export const config = {
  port: num(process.env.PORT, 8080),
  dataDir: process.env.DATA_DIR || '/data',
  backupDir: process.env.BACKUP_DIR || '/backups',
  // Caminho no host, apenas para exibicao na UI (o container so enxerga backupDir)
  hostBackupPath: process.env.HOST_BACKUP_PATH || '',
  tz: process.env.TZ || 'UTC',
  authEnabled: String(process.env.AUTH_ENABLED || 'true') !== 'false',
  authUser: process.env.AUTH_USER || 'admin',
  authPassword: process.env.AUTH_PASSWORD || '',
  sessionTtlHours: num(process.env.SESSION_TTL_HOURS, 12),
  maxRunLogs: num(process.env.MAX_RUN_LOGS, 200),
  trustProxy: String(process.env.TRUST_PROXY || 'false') === 'true',
};
