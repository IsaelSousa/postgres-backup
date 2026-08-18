import crypto from 'node:crypto';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { execFile } from 'node:child_process';
import express from 'express';
import { config } from './config.js';
import { db, save } from './store.js';
import { encrypt, decrypt } from './crypto.js';
import { availableClients, maskConnection, serverInfo, parseConnection } from './pg.js';
import { runBackup, isRunning, listBackups, jobDir, sanitizeSubdir, slug, humanSize } from './backup.js';
import { scheduleJob, stopJob, reloadAll, nextRun, isValidCron } from './scheduler.js';
import {
  checkCredentials,
  createSession,
  destroySession,
  isValidSession,
  readCookie,
  setSessionCookie,
  clearSessionCookie,
  requireAuth,
  COOKIE,
} from './auth.js';

const FORMATS = new Set(['custom', 'plain', 'tar']);

const bool = (v, def = false) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : def);
const int = (v, def) => (v === '' || v == null || Number.isNaN(Number(v)) ? def : Math.trunc(Number(v)));
const list = (v) =>
  (Array.isArray(v) ? v : String(v || '').split(/[,\n]/))
    .map((s) => String(s).trim())
    .filter(Boolean)
    .slice(0, 50);

function publicJob(job) {
  const { connectionString, ...rest } = job;
  return {
    ...rest,
    connectionMasked: maskConnection(decrypt(connectionString)),
    subdirResolved: jobDir(job).replace(/\\/g, '/'),
    hostPath: config.hostBackupPath ? path.posix.join(config.hostBackupPath.replace(/\\/g, '/'), sanitizeSubdir(job.subdir || slug(job.name))) : '',
    nextRun: nextRun(job),
    running: isRunning(job.id),
  };
}

function normalizeJob(body, existing) {
  const name = String(body.name || '').trim();
  if (!name) throw new Error('Informe um nome para o job');
  const schedule = String(body.schedule || '').trim();
  if (!isValidCron(schedule)) throw new Error('Expressao cron invalida: ' + schedule);

  let connectionString = existing ? existing.connectionString : null;
  const incoming = String(body.connectionString || '').trim();
  if (incoming) {
    parseConnection(incoming); // valida antes de guardar
    connectionString = encrypt(incoming);
  }
  if (!connectionString) throw new Error('Informe a string de conexao');

  const format = FORMATS.has(body.format) ? body.format : 'custom';
  return {
    id: existing ? existing.id : crypto.randomUUID(),
    createdAt: existing ? existing.createdAt : new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastRun: existing ? existing.lastRun || null : null,
    name,
    connectionString,
    schedule,
    timezone: String(body.timezone || '').trim() || config.tz,
    enabled: bool(body.enabled, true),
    subdir: sanitizeSubdir(body.subdir || slug(name)),
    format,
    gzip: format === 'plain' ? bool(body.gzip, true) : false,
    compressionLevel: Math.min(9, Math.max(0, int(body.compressionLevel, 6))),
    keepCount: Math.max(0, int(body.keepCount, 7)),
    keepDays: Math.max(0, int(body.keepDays, 0)),
    timeoutMinutes: Math.max(1, int(body.timeoutMinutes, 120)),
    pgVersion: String(body.pgVersion || 'auto'),
    noOwner: bool(body.noOwner, true),
    noPrivileges: bool(body.noPrivileges, true),
    schemaOnly: bool(body.schemaOnly, false),
    dataOnly: bool(body.dataOnly, false),
    clean: bool(body.clean, false),
    createDatabase: bool(body.createDatabase, false),
    schemas: list(body.schemas),
    excludeTables: list(body.excludeTables),
    extraArgs: String(body.extraArgs || '').trim().slice(0, 300),
  };
}

function findJob(req, res) {
  const job = db().jobs.find((j) => j.id === req.params.id);
  if (!job) res.status(404).json({ error: 'Job nao encontrado' });
  return job;
}

// Bloqueia nomes de arquivo fora do diretorio do job.
async function safeBackupPath(job, fileName) {
  const dir = jobDir(job);
  const target = path.resolve(dir, fileName);
  if (path.dirname(target) !== path.resolve(dir)) throw new Error('Arquivo invalido');
  await fsp.access(target);
  return target;
}

function diskUsage(dir) {
  return new Promise((resolve) => {
    execFile('df', ['-Pk', dir], { timeout: 5000 }, (err, stdout) => {
      if (err) return resolve(null);
      const line = stdout.trim().split('\n').pop().split(/\s+/);
      const total = Number(line[1]) * 1024;
      const used = Number(line[2]) * 1024;
      const free = Number(line[3]) * 1024;
      if (!Number.isFinite(total)) return resolve(null);
      resolve({ total, used, free, totalHuman: humanSize(total), usedHuman: humanSize(used), freeHuman: humanSize(free), percent: line[4] });
    });
  });
}

export function buildRouter() {
  const router = express.Router();

  router.get('/health', (req, res) => res.json({ ok: true, jobs: db().jobs.length }));

  router.get('/me', (req, res) => {
    const authenticated = !config.authEnabled || isValidSession(readCookie(req, COOKIE));
    res.json({ authenticated, authEnabled: config.authEnabled, user: config.authUser });
  });

  router.post('/login', (req, res) => {
    const { user, password } = req.body || {};
    if (!config.authEnabled) return res.json({ ok: true });
    if (!checkCredentials(user || '', password || '')) {
      return res.status(401).json({ error: 'Usuario ou senha invalidos' });
    }
    setSessionCookie(res, createSession());
    res.json({ ok: true });
  });

  router.post('/logout', (req, res) => {
    destroySession(readCookie(req, COOKIE));
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  router.use(requireAuth);

  router.get('/settings', async (req, res) => {
    res.json({
      backupDir: config.backupDir,
      hostBackupPath: config.hostBackupPath,
      timezone: config.tz,
      clients: availableClients(),
      disk: await diskUsage(config.backupDir),
      version: process.env.APP_VERSION || '1.0.0',
    });
  });

  router.get('/jobs', (req, res) => {
    res.json(db().jobs.map(publicJob));
  });

  router.post('/jobs', (req, res) => {
    try {
      const job = normalizeJob(req.body || {}, null);
      db().jobs.push(job);
      save();
      scheduleJob(job);
      res.status(201).json(publicJob(job));
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  router.put('/jobs/:id', (req, res) => {
    const existing = findJob(req, res);
    if (!existing) return undefined;
    try {
      const updated = normalizeJob(req.body || {}, existing);
      const jobs = db().jobs;
      jobs[jobs.indexOf(existing)] = updated;
      save();
      scheduleJob(updated);
      return res.json(publicJob(updated));
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }
  });

  router.delete('/jobs/:id', async (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    stopJob(job.id);
    const store = db();
    store.jobs = store.jobs.filter((j) => j.id !== job.id);
    store.runs = store.runs.filter((r) => r.jobId !== job.id);
    save();
    if (String(req.query.deleteFiles) === 'true') {
      await fsp.rm(jobDir(job), { recursive: true, force: true }).catch(() => {});
    }
    return res.json({ ok: true });
  });

  router.post('/jobs/:id/toggle', (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    job.enabled = !job.enabled;
    job.updatedAt = new Date().toISOString();
    save();
    scheduleJob(job);
    return res.json(publicJob(job));
  });

  router.post('/jobs/:id/run', async (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    try {
      const run = await runBackup(job.id, { trigger: 'manual' });
      return res.json(run);
    } catch (err) {
      return res.status(409).json({ error: err.message });
    }
  });

  router.get('/jobs/:id/backups', async (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    return res.json({ dir: jobDir(job), backups: await listBackups(job) });
  });

  router.get('/jobs/:id/backups/:file/download', async (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    try {
      const target = await safeBackupPath(job, req.params.file);
      return res.download(target, req.params.file);
    } catch {
      return res.status(404).json({ error: 'Arquivo nao encontrado' });
    }
  });

  router.delete('/jobs/:id/backups/:file', async (req, res) => {
    const job = findJob(req, res);
    if (!job) return undefined;
    try {
      const target = await safeBackupPath(job, req.params.file);
      await fsp.unlink(target);
      return res.json({ ok: true });
    } catch {
      return res.status(404).json({ error: 'Arquivo nao encontrado' });
    }
  });

  router.post('/test-connection', async (req, res) => {
    try {
      let cs = String(req.body?.connectionString || '').trim();
      if (!cs && req.body?.jobId) {
        const job = db().jobs.find((j) => j.id === req.body.jobId);
        if (job) cs = decrypt(job.connectionString);
      }
      const info = await serverInfo(cs, req.body?.pgVersion || 'auto');
      return res.json({ ok: true, ...info });
    } catch (err) {
      return res.status(400).json({ ok: false, error: err.message });
    }
  });

  router.get('/runs', (req, res) => {
    const { jobId, limit } = req.query;
    let runs = db().runs;
    if (jobId) runs = runs.filter((r) => r.jobId === jobId);
    res.json(runs.slice(0, Math.min(500, int(limit, 100))));
  });

  router.post('/reload', (req, res) => {
    reloadAll();
    res.json({ ok: true });
  });

  return router;
}
