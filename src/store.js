import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const file = () => path.join(config.dataDir, 'db.json');
const emptyDb = () => ({ jobs: [], runs: [] });

let data = emptyDb();
let writing = Promise.resolve();

export function load() {
  fs.mkdirSync(config.dataDir, { recursive: true });
  const f = file();
  if (fs.existsSync(f)) {
    try {
      data = { ...emptyDb(), ...JSON.parse(fs.readFileSync(f, 'utf8')) };
    } catch (err) {
      const bak = `${f}.corrompido.${Date.now()}`;
      fs.copyFileSync(f, bak);
      console.error(`[store] db.json invalido (${err.message}); copia salva em ${bak}`);
      data = emptyDb();
    }
  }
  return data;
}

export function db() {
  return data;
}

export function save() {
  const snapshot = JSON.stringify(data, null, 2);
  writing = writing
    .then(async () => {
      const tmp = `${file()}.tmp`;
      await fs.promises.writeFile(tmp, snapshot);
      await fs.promises.rename(tmp, file());
    })
    .catch((err) => console.error('[store] falha ao salvar:', err.message));
  return writing;
}

export function addRun(run) {
  data.runs.unshift(run);
  const perJob = new Map();
  data.runs = data.runs.filter((r) => {
    const n = (perJob.get(r.jobId) || 0) + 1;
    perJob.set(r.jobId, n);
    return n <= config.maxRunLogs;
  });
  save();
  return run;
}
