import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

const CLIENT_ROOT = process.env.PG_CLIENT_ROOT || '/usr/lib/postgresql';

const URL_KEYS = {
  sslmode: 'PGSSLMODE',
  sslrootcert: 'PGSSLROOTCERT',
  sslcert: 'PGSSLCERT',
  sslkey: 'PGSSLKEY',
  application_name: 'PGAPPNAME',
  connect_timeout: 'PGCONNECT_TIMEOUT',
  options: 'PGOPTIONS',
  target_session_attrs: 'PGTARGETSESSIONATTRS',
};

const KV_KEYS = {
  host: 'PGHOST',
  hostaddr: 'PGHOSTADDR',
  port: 'PGPORT',
  user: 'PGUSER',
  password: 'PGPASSWORD',
  dbname: 'PGDATABASE',
  ...URL_KEYS,
};

/** Versoes de client PostgreSQL instaladas na imagem (13, 14, 15...). */
export function availableClients() {
  try {
    return fs
      .readdirSync(CLIENT_ROOT)
      .filter((d) => /^\d+$/.test(d) && fs.existsSync(path.join(CLIENT_ROOT, d, 'bin', 'pg_dump')))
      .map(Number)
      .sort((a, b) => a - b);
  } catch {
    return [];
  }
}

/** Caminho do binario (pg_dump/psql) para a versao pedida; cai no maior disponivel. */
export function binFor(major, name) {
  const list = availableClients();
  if (!list.length) return name; // usa o que estiver no PATH
  const wanted = Number(major);
  const chosen = list.includes(wanted) ? wanted : list[list.length - 1];
  return path.join(CLIENT_ROOT, String(chosen), 'bin', name);
}

/**
 * Converte a string de conexao em variaveis de ambiente libpq.
 * Aceita URL (postgres://...) e formato chave=valor (host=... dbname=...).
 * A senha nunca vai para argv, apenas para PGPASSWORD.
 */
export function parseConnection(connectionString) {
  const raw = String(connectionString || '').trim();
  if (!raw) throw new Error('String de conexao vazia');
  const env = {};

  if (/^postgres(ql)?:\/\//i.test(raw)) {
    let u;
    try {
      u = new URL(raw);
    } catch {
      throw new Error('String de conexao invalida (URL malformada)');
    }
    if (u.hostname) env.PGHOST = decodeURIComponent(u.hostname);
    if (u.port) env.PGPORT = u.port;
    if (u.username) env.PGUSER = decodeURIComponent(u.username);
    if (u.password) env.PGPASSWORD = decodeURIComponent(u.password);
    const dbname = decodeURIComponent(u.pathname.replace(/^\//, ''));
    if (dbname) env.PGDATABASE = dbname;
    for (const [k, v] of u.searchParams) {
      const mapped = URL_KEYS[k.toLowerCase()];
      if (mapped) env[mapped] = v;
    }
  } else if (/=/.test(raw)) {
    const re = /([A-Za-z_]+)\s*=\s*('[^']*'|[^\s]+)/g;
    let m;
    while ((m = re.exec(raw))) {
      const mapped = KV_KEYS[m[1].toLowerCase()];
      if (!mapped) continue;
      let val = m[2];
      if (val.startsWith("'") && val.endsWith("'")) val = val.slice(1, -1);
      env[mapped] = val;
    }
  } else {
    throw new Error('Formato nao reconhecido: use postgresql://usuario:senha@host:5432/banco');
  }

  if (!env.PGDATABASE) throw new Error('String de conexao sem nome do banco');
  if (!env.PGHOST) env.PGHOST = 'localhost';
  if (!env.PGPORT) env.PGPORT = '5432';
  if (!env.PGCONNECT_TIMEOUT) env.PGCONNECT_TIMEOUT = '15';

  return {
    env,
    info: {
      host: env.PGHOST,
      port: env.PGPORT,
      user: env.PGUSER || '',
      database: env.PGDATABASE,
      sslmode: env.PGSSLMODE || '',
    },
  };
}

/** Versao mascarada para exibir na UI sem vazar a senha. */
export function maskConnection(connectionString) {
  try {
    const { info } = parseConnection(connectionString);
    const user = info.user ? `${info.user}:••••@` : '';
    return `postgresql://${user}${info.host}:${info.port}/${info.database}`;
  } catch {
    return '(string de conexao invalida)';
  }
}

function run(bin, args, env, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(
      bin,
      args,
      { env: { ...process.env, ...env, PGPASSFILE: '/dev/null' }, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err) {
          const msg = (stderr || err.message || '').toString().trim().split('\n').slice(-3).join(' ');
          reject(new Error(msg || 'falha ao executar comando'));
        } else {
          resolve(stdout.toString());
        }
      },
    );
  });
}

/** Testa a conexao e devolve versao do servidor e tamanho do banco. */
export async function serverInfo(connectionString, pgVersion = 'auto') {
  const { env, info } = parseConnection(connectionString);
  const clients = availableClients();
  const major = pgVersion === 'auto' ? clients[clients.length - 1] : Number(pgVersion);
  const psql = binFor(major, 'psql');
  const sql =
    "SELECT current_setting('server_version'), current_setting('server_version_num'), " +
    'pg_size_pretty(pg_database_size(current_database())), current_user';
  const out = await run(psql, ['-X', '-w', '-t', '-A', '-F', '|', '-c', sql], env);
  const [version, versionNum, size, user] = out.trim().split('|');
  const serverMajor = Math.floor(Number(versionNum) / 10000);
  return {
    ...info,
    user: user || info.user,
    serverVersion: version,
    serverMajor,
    databaseSize: size,
    clientUsed: clients.includes(serverMajor) ? serverMajor : major,
    clientWarning:
      clients.length && serverMajor > (clients[clients.length - 1] || 0)
        ? `Servidor ${serverMajor} e mais novo que o maior pg_dump instalado (${clients[clients.length - 1]}).`
        : '',
  };
}

/** Descobre a major version do servidor (usado no modo "auto"). */
export async function detectServerMajor(connectionString) {
  const { env } = parseConnection(connectionString);
  const clients = availableClients();
  const psql = binFor(clients[clients.length - 1], 'psql');
  const out = await run(psql, ['-X', '-w', '-t', '-A', '-c', 'SHOW server_version_num'], env);
  return Math.floor(Number(out.trim()) / 10000);
}
