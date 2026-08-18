import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from './config.js';
import { load, db } from './store.js';
import { initCrypto } from './crypto.js';
import { buildRouter } from './routes.js';
import { reloadAll } from './scheduler.js';
import { availableClients } from './pg.js';

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

function ensureDirs() {
  for (const dir of [config.dataDir, config.backupDir]) {
    fs.mkdirSync(dir, { recursive: true });
    try {
      fs.accessSync(dir, fs.constants.W_OK);
    } catch {
      console.error('[erro] sem permissao de escrita em ' + dir + ' (ajuste PUID/PGID ou as permissoes no host)');
    }
  }
}

function ensureAuth() {
  if (!config.authEnabled) {
    console.warn('[aviso] AUTH_ENABLED=false: a interface esta aberta a qualquer um que alcance a porta');
    return;
  }
  if (!config.authPassword) {
    config.authPassword = crypto.randomBytes(9).toString('base64url');
    console.log('\n=============================================');
    console.log(' AUTH_PASSWORD nao definido. Senha temporaria:');
    console.log('   usuario: ' + config.authUser);
    console.log('   senha:   ' + config.authPassword);
    console.log(' Defina AUTH_PASSWORD no .env para fixar a senha.');
    console.log('=============================================\n');
  }
}

function start() {
  ensureDirs();
  initCrypto();
  load();
  ensureAuth();

  const app = express();
  if (config.trustProxy) app.set('trust proxy', 1);
  app.use(express.json({ limit: '256kb' }));
  app.use('/api', buildRouter());
  app.use(express.static(publicDir, { index: 'index.html', maxAge: '1h' }));
  app.use((req, res) => res.status(404).json({ error: 'Rota nao encontrada' }));
  app.use((err, req, res, next) => {
    console.error('[http]', err.message);
    res.status(500).json({ error: err.message });
  });

  reloadAll();

  const server = app.listen(config.port, '0.0.0.0', () => {
    console.log('pg-backup rodando em http://0.0.0.0:' + config.port);
    console.log('  fuso horario ....: ' + config.tz);
    console.log('  destino backups .: ' + config.backupDir + (config.hostBackupPath ? ' (host: ' + config.hostBackupPath + ')' : ''));
    console.log('  clients pg_dump .: ' + (availableClients().join(', ') || 'usando o PATH'));
    console.log('  jobs carregados .: ' + db().jobs.length);
  });

  const shutdown = (sig) => {
    console.log('[' + sig + '] encerrando...');
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('unhandledRejection', (err) => console.error('[promise]', err));
}

start();
