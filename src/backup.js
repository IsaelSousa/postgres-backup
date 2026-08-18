import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { config } from './config.js';
import { decrypt } from './crypto.js';
import { db, save, addRun } from './store.js';
import { parseConnection, binFor, detectServerMajor, availableClients } from './pg.js';

const running = new Map(); // jobId -> { startedAt, child }

export const isRunning = (jobId) => running.has(jobId);
export const runningJobs = () => [...running.keys()];

export function slug(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'backup';
}

// Impede que o subdiretorio escolhido escape de BACKUP_DIR.
export function sanitizeSubdir(input) {
  return String(input || '')
    .split(/[/\\]+/)
    .filter((part) => part && part !== '.' && part !== '..')
    .map((part) => slug(part))
    .filter((part) => part && part !== '-')
    .slice(0, 4)
    .join('/');
}

export function jobDir(job) {
  const sub = sanitizeSubdir(job.subdir || slug(job.name));
  return path.join(config.backupDir, sub);
}

export function filePrefix(job) {
  return slug(job.name) + '_';
}

export function extensionFor(job) {
  if (job.format === 'plain') return job.gzip ? 'sql.gz' : 'sql';
  if (job.format === 'tar') return 'tar';
  return 'dump';
}

function stamp(tz) {
  // "2026-08-18 21:04:33" no fuso escolhido -> "20260818-210433"
  const s = new Date().toLocaleString('sv-SE', { timeZone: tz || config.tz });
  return s.replace(/[-:]/g, '').replace(' ', '-');
}

export function humanSize(bytes) {
  if (!Number.isFinite(bytes)) return '-';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return v.toFixed(v >= 10 || i === 0 ? 0 : 1) + ' ' + units[i];
}

function dumpArgs(job, outFile) {
  const args = ['-w', '--no-password'];
  if (job.noOwner !== false) args.push('--no-owner');
  if (job.noPrivileges !== false) args.push('--no-acl');
  if (job.schemaOnly) args.push('--schema-only');
  if (job.dataOnly) args.push('--data-only');
  if (job.clean) args.push('--clean', '--if-exists');
  if (job.createDatabase) args.push('--create');
  for (const s of job.schemas || []) args.push('-n', s);
  for (const t of job.excludeTables || []) args.push('-T', t);
  const fmt = job.format === 'plain' ? 'p' : job.format === 'tar' ? 't' : 'c';
  args.push('-F', fmt);
  if (fmt === 'c') args.push('-Z', String(job.compressionLevel == null ? 6 : job.compressionLevel));
  if (job.extraArgs) args.push(...String(job.extraArgs).split(/\s+/).filter(Boolean));
  if (outFile) args.push('-f', outFile);
  return args;
}

// Lista os arquivos de backup de um job, do mais recente para o mais antigo.
export async function listBackups(job) {
  const dir = jobDir(job);
  let names;
  try {
    names = await fsp.readdir(dir);
  } catch {
    return [];
  }
  const prefix = filePrefix(job);
  const out = [];
  for (const name of names) {
    if (!name.startsWith(prefix) || name.endsWith('.part')) continue;
    try {
      const st = await fsp.stat(path.join(dir, name));
      if (st.isFile()) out.push({ name, size: st.size, sizeHuman: humanSize(st.size), mtime: st.mtimeMs });
    } catch {
      // arquivo removido durante a listagem
    }
  }
  return out.sort((a, b) => b.mtime - a.mtime);
}

// Remove backups antigos conforme a politica de retencao (quantidade e/ou dias).
export async function applyRetention(job) {
  const keepCount = Number(job.keepCount || 0);
  const keepDays = Number(job.keepDays || 0);
  if (!keepCount && !keepDays) return [];
  const dir = jobDir(job);
  const entries = await listBackups(job);
  const cutoff = keepDays ? Date.now() - keepDays * 86400000 : 0;
  const removed = entries.filter((entry, index) => {
    const tooMany = keepCount > 0 && index >= keepCount;
    const tooOld = keepDays > 0 && entry.mtime < cutoff;
    return tooMany || tooOld;
  });
  for (const entry of removed) {
    try {
      await fsp.unlink(path.join(dir, entry.name));
    } catch (err) {
      console.error('[retencao] nao removeu ' + entry.name + ': ' + err.message);
    }
  }
  return removed.map((r) => r.name);
}

// Executa o pg_dump de um job e devolve o registro da execucao.
export async function runBackup(jobId, options = {}) {
  const trigger = options.trigger || 'manual';
  const job = db().jobs.find((j) => j.id === jobId);
  if (!job) throw new Error('Job nao encontrado');
  if (running.has(jobId)) throw new Error('Este backup ja esta em execucao');

  const startedAt = Date.now();
  const run = {
    id: crypto.randomUUID(),
    jobId,
    jobName: job.name,
    trigger,
    status: 'erro',
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: null,
    durationMs: 0,
    file: null,
    size: 0,
    sizeHuman: '-',
    removed: [],
    error: null,
  };

  running.set(jobId, { startedAt });
  let tmpFile = null;
  try {
    const connectionString = decrypt(job.connectionString);
    const parsed = parseConnection(connectionString);

    let major = job.pgVersion && job.pgVersion !== 'auto' ? Number(job.pgVersion) : null;
    if (!major) {
      try {
        major = await detectServerMajor(connectionString);
      } catch {
        major = availableClients().slice(-1)[0];
      }
    }
    const bin = binFor(major, 'pg_dump');

    const dir = jobDir(job);
    await fsp.mkdir(dir, { recursive: true });
    const fileName = filePrefix(job) + stamp(job.timezone) + '.' + extensionFor(job);
    const finalPath = path.join(dir, fileName);
    tmpFile = finalPath + '.part';

    const toStdout = job.format === 'plain';
    const args = dumpArgs(job, toStdout ? null : tmpFile);
    const child = spawn(bin, args, {
      env: { ...process.env, ...parsed.env, PGPASSFILE: '/dev/null' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    running.set(jobId, { startedAt, child });

    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-8192);
    });

    const limitMinutes = Number(job.timeoutMinutes || 120);
    const timer = setTimeout(() => {
      stderr += ' Tempo limite de ' + limitMinutes + ' minutos excedido.';
      child.kill('SIGKILL');
    }, limitMinutes * 60000);

    const writing = toStdout
      ? pipeline(
          ...[child.stdout, job.gzip ? zlib.createGzip({ level: 6 }) : null, fs.createWriteStream(tmpFile)].filter(Boolean),
        )
      : Promise.resolve(child.stdout.resume());

    const exitCode = await new Promise((resolve, reject) => {
      child.on('error', reject);
      child.on('close', resolve);
    });
    await writing;
    clearTimeout(timer);

    if (exitCode !== 0) throw new Error(stderr.trim() || 'pg_dump terminou com codigo ' + exitCode);

    const st = await fsp.stat(tmpFile);
    if (!st.size) throw new Error('pg_dump gerou um arquivo vazio');
    await fsp.rename(tmpFile, finalPath);
    tmpFile = null;

    run.status = 'sucesso';
    run.file = fileName;
    run.size = st.size;
    run.sizeHuman = humanSize(st.size);
    run.database = parsed.info.database;
    run.removed = await applyRetention(job);
    if (stderr.trim()) run.warning = stderr.trim().split('\n').slice(-5).join(' | ');
  } catch (err) {
    run.error = err.message;
    if (tmpFile) await fsp.rm(tmpFile, { force: true }).catch(() => {});
  } finally {
    running.delete(jobId);
    run.finishedAt = new Date().toISOString();
    run.durationMs = Date.now() - startedAt;
    const current = db().jobs.find((j) => j.id === jobId);
    if (current) {
      current.lastRun = {
        status: run.status,
        at: run.finishedAt,
        file: run.file,
        sizeHuman: run.sizeHuman,
        error: run.error,
        durationMs: run.durationMs,
      };
    }
    addRun(run);
    save();
  }
  return run;
}
