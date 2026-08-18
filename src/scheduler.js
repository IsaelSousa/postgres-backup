import cron from 'node-cron';
import parser from 'cron-parser';
import { config } from './config.js';
import { db } from './store.js';
import { runBackup } from './backup.js';

const tasks = new Map(); // jobId -> cron task

export function isValidCron(expression) {
  if (!expression || !cron.validate(expression)) return false;
  try {
    parser.parseExpression(expression, { tz: config.tz });
    return true;
  } catch {
    return false;
  }
}

export function nextRun(job) {
  if (!job.enabled || !isValidCron(job.schedule)) return null;
  try {
    const it = parser.parseExpression(job.schedule, { tz: job.timezone || config.tz });
    return it.next().toDate().toISOString();
  } catch {
    return null;
  }
}

export function stopJob(jobId) {
  const task = tasks.get(jobId);
  if (task) {
    task.stop();
    tasks.delete(jobId);
  }
}

export function scheduleJob(job) {
  stopJob(job.id);
  if (!job.enabled) return;
  if (!isValidCron(job.schedule)) {
    console.error('[agendador] expressao cron invalida no job "' + job.name + '": ' + job.schedule);
    return;
  }
  const task = cron.schedule(
    job.schedule,
    () => {
      runBackup(job.id, { trigger: 'agendado' })
        .then((run) => {
          const label = run.status === 'sucesso' ? run.file + ' (' + run.sizeHuman + ')' : run.error;
          console.log('[agendador] ' + job.name + ': ' + run.status + ' - ' + label);
        })
        .catch((err) => console.error('[agendador] ' + job.name + ': ' + err.message));
    },
    { scheduled: true, timezone: job.timezone || config.tz },
  );
  tasks.set(job.id, task);
}

export function reloadAll() {
  for (const id of [...tasks.keys()]) stopJob(id);
  for (const job of db().jobs) scheduleJob(job);
  console.log('[agendador] ' + tasks.size + ' job(s) agendado(s)');
}
