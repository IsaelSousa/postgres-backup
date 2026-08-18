/* pg-backup - interface web */
'use strict';

var state = { jobs: [], runs: [], settings: null, filterJobId: null, timer: null };

var $ = function (id) { return document.getElementById(id); };

function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function toast(message, kind) {
  var el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = message;
  $('toasts').appendChild(el);
  setTimeout(function () { el.remove(); }, kind === 'err' ? 8000 : 4000);
}

function api(path, options) {
  var opts = options || {};
  return fetch('/api' + path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'Content-Type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  }).then(function (res) {
    if (res.status === 401) { showLogin(); throw new Error('Sessão expirada'); }
    var isJson = (res.headers.get('content-type') || '').indexOf('json') >= 0;
    return (isJson ? res.json() : res.text()).then(function (data) {
      if (!res.ok) throw new Error((data && data.error) || 'Erro ' + res.status);
      return data;
    });
  });
}

function fmtDate(value) {
  if (!value) return '-';
  var d = new Date(value);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
}

function fmtDuration(ms) {
  if (!ms) return '-';
  if (ms < 1000) return ms + 'ms';
  var s = Math.round(ms / 1000);
  if (s < 60) return s + 's';
  var m = Math.floor(s / 60);
  return m + 'm ' + (s % 60) + 's';
}

function relative(value) {
  if (!value) return '-';
  var diff = new Date(value).getTime() - Date.now();
  var abs = Math.abs(diff);
  var mins = Math.round(abs / 60000);
  var text;
  if (mins < 1) text = 'menos de 1 min';
  else if (mins < 60) text = mins + ' min';
  else if (mins < 1440) text = Math.round(mins / 60) + ' h';
  else text = Math.round(mins / 1440) + ' d';
  return diff >= 0 ? 'em ' + text : 'há ' + text;
}

function showLogin() {
  $('login').classList.remove('hidden');
  $('app').classList.add('hidden');
  if (state.timer) { clearInterval(state.timer); state.timer = null; }
}

function showApp() {
  $('login').classList.add('hidden');
  $('app').classList.remove('hidden');
  if (!state.timer) state.timer = setInterval(refresh, 15000);
}

function statusBadge(job) {
  if (job.running) return '<span class="badge run"><span class="spin">◐</span> executando</span>';
  if (!job.lastRun) return '<span class="badge idle">nunca executado</span>';
  if (job.lastRun.status === 'sucesso') return '<span class="badge ok">último: sucesso</span>';
  return '<span class="badge err">último: falhou</span>';
}

function jobCard(job) {
  var last = job.lastRun;
  var lastLine = last
    ? fmtDate(last.at) + ' · ' + (last.status === 'sucesso' ? last.sizeHuman + ' em ' + fmtDuration(last.durationMs) : esc(last.error || 'erro'))
    : 'sem execuções';
  var destino = job.hostPath || job.subdirResolved;
  return '' +
    '<article class="job ' + (job.enabled ? '' : 'off') + '">' +
      '<div class="job-top">' +
        '<div><div class="job-name">' + esc(job.name) + '</div>' +
        '<div class="muted mono">' + esc(job.connectionMasked) + '</div></div>' +
        statusBadge(job) +
      '</div>' +
      '<div class="job-meta">' +
        '<span>⏱ <b>' + esc(job.schedule) + '</b> (' + esc(job.timezone) + ')</span>' +
        '<span>▶ próxima: <b>' + (job.enabled ? fmtDate(job.nextRun) + ' · ' + relative(job.nextRun) : 'pausado') + '</b></span>' +
        '<span>📁 <b>' + esc(destino) + '</b></span>' +
        '<span>🗂 ' + esc(job.format) + (job.gzip ? ' + gzip' : '') + ' · retenção: ' +
          (job.keepCount ? job.keepCount + ' arquivos' : 'ilimitada') + (job.keepDays ? ' / ' + job.keepDays + ' dias' : '') + '</span>' +
        '<span>🕘 ' + esc(lastLine) + '</span>' +
      '</div>' +
      '<div class="job-actions">' +
        '<button class="btn small primary" data-act="run" data-id="' + job.id + '"' + (job.running ? ' disabled' : '') + '>Backup agora</button>' +
        '<button class="btn small" data-act="files" data-id="' + job.id + '">Arquivos</button>' +
        '<button class="btn small" data-act="edit" data-id="' + job.id + '">Editar</button>' +
        '<button class="btn small" data-act="toggle" data-id="' + job.id + '">' + (job.enabled ? 'Pausar' : 'Ativar') + '</button>' +
        '<button class="btn small" data-act="history" data-id="' + job.id + '">Histórico</button>' +
        '<button class="btn small danger" data-act="delete" data-id="' + job.id + '">Excluir</button>' +
      '</div>' +
    '</article>';
}

function renderJobs() {
  var box = $('jobs');
  box.innerHTML = state.jobs.map(jobCard).join('');
  $('jobs-empty').classList.toggle('hidden', state.jobs.length > 0);
  var ativos = state.jobs.filter(function (j) { return j.enabled; }).length;
  $('jobs-count').textContent = state.jobs.length + ' job(s) · ' + ativos + ' ativo(s)';
}

function renderRuns() {
  var runs = state.runs.filter(function (r) { return !state.filterJobId || r.jobId === state.filterJobId; });
  $('btn-clear-filter').classList.toggle('hidden', !state.filterJobId);
  if (!runs.length) {
    $('runs-body').innerHTML = '<tr><td colspan="7" class="muted">Nenhuma execução registrada.</td></tr>';
    return;
  }
  $('runs-body').innerHTML = runs.slice(0, 60).map(function (r) {
    var status = r.status === 'sucesso'
      ? '<span class="badge ok">sucesso</span>'
      : '<span class="badge err" title="' + esc(r.error) + '">falhou</span>';
    return '<tr>' +
      '<td>' + fmtDate(r.startedAt) + '</td>' +
      '<td>' + esc(r.jobName) + '</td>' +
      '<td>' + esc(r.trigger) + '</td>' +
      '<td>' + status + '</td>' +
      '<td class="wrap">' + esc(r.file || (r.error ? r.error.slice(0, 90) : '-')) + '</td>' +
      '<td>' + esc(r.sizeHuman) + '</td>' +
      '<td>' + fmtDuration(r.durationMs) + '</td>' +
    '</tr>';
  }).join('');
}

function renderSettings() {
  var s = state.settings;
  if (!s) return;
  var disk = s.disk ? s.disk.freeHuman + ' livres de ' + s.disk.totalHuman + ' (' + s.disk.percent + ' usado)' : 'indisponível';
  $('topbar-info').innerHTML =
    '<span>Destino: <b>' + esc(s.hostBackupPath || s.backupDir) + '</b></span>' +
    '<span>Disco: <b>' + esc(disk) + '</b></span>' +
    '<span>Fuso: <b>' + esc(s.timezone) + '</b></span>' +
    '<span>pg_dump: <b>' + esc(s.clients.length ? s.clients.join(', ') : 'padrão do sistema') + '</b></span>';
  $('dest-hint').textContent = 'Os arquivos ficam em ' + (s.hostBackupPath || s.backupDir) + '/<subpasta> no host.';
  var sel = $('job-pgversion');
  if (sel.options.length <= 1 && s.clients.length) {
    s.clients.forEach(function (v) {
      var opt = document.createElement('option');
      opt.value = String(v); opt.textContent = 'PostgreSQL ' + v;
      sel.appendChild(opt);
    });
  }
}

function refresh() {
  return Promise.all([api('/jobs'), api('/runs?limit=200'), api('/settings')])
    .then(function (res) {
      state.jobs = res[0]; state.runs = res[1]; state.settings = res[2];
      renderJobs(); renderRuns(); renderSettings();
    })
    .catch(function (err) { console.warn(err.message); });
}

function openModal(id) { $(id).classList.remove('hidden'); }
function closeModal(id) { $(id).classList.add('hidden'); }

function fillForm(job) {
  var j = job || {};
  $('job-id').value = j.id || '';
  $('job-name').value = j.name || '';
  $('job-timezone').value = j.timezone || (state.settings ? state.settings.timezone : '');
  $('job-conn').value = '';
  $('job-conn').required = !j.id;
  $('job-conn-hint').textContent = j.id
    ? 'Deixe em branco para manter a conexão atual (' + j.connectionMasked + ').'
    : 'Aceita URL ou formato host=... dbname=... — a senha é gravada criptografada.';
  $('job-schedule').value = j.schedule || '0 2 * * *';
  $('job-enabled').checked = j.enabled !== false;
  $('job-subdir').value = j.subdir || '';
  $('job-format').value = j.format || 'custom';
  $('job-gzip').checked = j.gzip !== false;
  $('job-compression').value = j.compressionLevel == null ? 6 : j.compressionLevel;
  $('job-pgversion').value = j.pgVersion || 'auto';
  $('job-keepcount').value = j.keepCount == null ? 7 : j.keepCount;
  $('job-keepdays').value = j.keepDays || 0;
  $('job-timeout').value = j.timeoutMinutes || 120;
  $('job-noowner').checked = j.noOwner !== false;
  $('job-noacl').checked = j.noPrivileges !== false;
  $('job-clean').checked = !!j.clean;
  $('job-create').checked = !!j.createDatabase;
  $('job-schemaonly').checked = !!j.schemaOnly;
  $('job-dataonly').checked = !!j.dataOnly;
  $('job-schemas').value = (j.schemas || []).join(', ');
  $('job-exclude').value = (j.excludeTables || []).join(', ');
  $('job-extra').value = j.extraArgs || '';
  $('job-error').textContent = '';
  $('test-result').textContent = '';
  $('job-modal-title').textContent = j.id ? 'Editar backup' : 'Novo backup';
  syncPreset();
  syncFormat();
}

function syncPreset() {
  var value = $('job-schedule').value.trim();
  var preset = $('job-preset');
  var found = Array.prototype.some.call(preset.options, function (o) {
    if (o.value === value) { preset.value = value; return true; }
    return false;
  });
  if (!found) preset.value = 'custom';
}

function syncFormat() {
  var isPlain = $('job-format').value === 'plain';
  $('gzip-wrap').classList.toggle('hidden', !isPlain);
  $('job-compression').closest('label').classList.toggle('hidden', isPlain);
}

function formToJob() {
  var listOf = function (id) { return $(id).value.split(',').map(function (s) { return s.trim(); }).filter(Boolean); };
  return {
    name: $('job-name').value,
    timezone: $('job-timezone').value,
    connectionString: $('job-conn').value,
    schedule: $('job-schedule').value,
    enabled: $('job-enabled').checked,
    subdir: $('job-subdir').value,
    format: $('job-format').value,
    gzip: $('job-gzip').checked,
    compressionLevel: $('job-compression').value,
    pgVersion: $('job-pgversion').value,
    keepCount: $('job-keepcount').value,
    keepDays: $('job-keepdays').value,
    timeoutMinutes: $('job-timeout').value,
    noOwner: $('job-noowner').checked,
    noPrivileges: $('job-noacl').checked,
    clean: $('job-clean').checked,
    createDatabase: $('job-create').checked,
    schemaOnly: $('job-schemaonly').checked,
    dataOnly: $('job-dataonly').checked,
    schemas: listOf('job-schemas'),
    excludeTables: listOf('job-exclude'),
    extraArgs: $('job-extra').value,
  };
}

function openFiles(job) {
  $('files-title').textContent = 'Arquivos · ' + job.name;
  $('files-body').innerHTML = '<tr><td colspan="4" class="muted">Carregando...</td></tr>';
  openModal('files-modal');
  api('/jobs/' + job.id + '/backups').then(function (data) {
    $('files-dir').textContent = (job.hostPath ? job.hostPath + '  (host)  ·  ' : '') + data.dir;
    if (!data.backups.length) {
      $('files-body').innerHTML = '<tr><td colspan="4" class="muted">Nenhum arquivo ainda.</td></tr>';
      return;
    }
    $('files-body').innerHTML = data.backups.map(function (b) {
      var url = '/api/jobs/' + job.id + '/backups/' + encodeURIComponent(b.name) + '/download';
      return '<tr>' +
        '<td class="wrap mono">' + esc(b.name) + '</td>' +
        '<td>' + esc(b.sizeHuman) + '</td>' +
        '<td>' + fmtDate(new Date(b.mtime).toISOString()) + '</td>' +
        '<td><a class="btn small" href="' + url + '">Baixar</a> ' +
        '<button class="btn small danger" data-file="' + esc(b.name) + '" data-job="' + job.id + '">Excluir</button></td>' +
      '</tr>';
    }).join('');
  }).catch(function (err) { toast(err.message, 'err'); });
}

function jobById(id) {
  return state.jobs.filter(function (j) { return j.id === id; })[0];
}

function handleJobAction(act, id) {
  var job = jobById(id);
  if (!job) return;
  if (act === 'edit') { fillForm(job); openModal('job-modal'); return; }
  if (act === 'files') { openFiles(job); return; }
  if (act === 'history') { state.filterJobId = id; renderRuns(); document.getElementById('runs-body').scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
  if (act === 'toggle') {
    api('/jobs/' + id + '/toggle', { method: 'POST' })
      .then(function (j) { toast(j.name + (j.enabled ? ' ativado' : ' pausado'), 'ok'); return refresh(); })
      .catch(function (err) { toast(err.message, 'err'); });
    return;
  }
  if (act === 'delete') {
    if (!confirm('Excluir o job "' + job.name + '"?\n\nOs arquivos já gerados serão mantidos no host.')) return;
    api('/jobs/' + id, { method: 'DELETE' })
      .then(function () { toast('Job excluído', 'ok'); return refresh(); })
      .catch(function (err) { toast(err.message, 'err'); });
    return;
  }
  if (act === 'run') {
    var btn = document.querySelector('[data-act="run"][data-id="' + id + '"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Executando...'; }
    toast('Backup de "' + job.name + '" iniciado...');
    api('/jobs/' + id + '/run', { method: 'POST' })
      .then(function (run) {
        if (run.status === 'sucesso') toast('Backup concluído: ' + run.file + ' (' + run.sizeHuman + ')', 'ok');
        else toast('Falhou: ' + run.error, 'err');
        return refresh();
      })
      .catch(function (err) { toast(err.message, 'err'); return refresh(); });
  }
}

function bind() {
  $('login-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    $('login-error').textContent = '';
    api('/login', { method: 'POST', body: { user: $('login-user').value, password: $('login-pass').value } })
      .then(function () { showApp(); return refresh(); })
      .catch(function (err) { $('login-error').textContent = err.message; });
  });

  $('btn-logout').addEventListener('click', function () {
    api('/logout', { method: 'POST' }).then(showLogin);
  });

  $('btn-refresh').addEventListener('click', function () { refresh().then(function () { toast('Atualizado'); }); });
  $('btn-new').addEventListener('click', function () { fillForm(null); openModal('job-modal'); });
  $('btn-new-empty').addEventListener('click', function () { fillForm(null); openModal('job-modal'); });
  $('btn-clear-filter').addEventListener('click', function () { state.filterJobId = null; renderRuns(); });

  document.addEventListener('click', function (ev) {
    var close = ev.target.getAttribute && ev.target.getAttribute('data-close');
    if (close) closeModal(close);
    if (ev.target.classList && ev.target.classList.contains('modal')) ev.target.classList.add('hidden');

    var act = ev.target.getAttribute && ev.target.getAttribute('data-act');
    if (act) handleJobAction(act, ev.target.getAttribute('data-id'));

    var file = ev.target.getAttribute && ev.target.getAttribute('data-file');
    if (file) {
      var jobId = ev.target.getAttribute('data-job');
      if (!confirm('Excluir definitivamente o arquivo ' + file + '?')) return;
      api('/jobs/' + jobId + '/backups/' + encodeURIComponent(file), { method: 'DELETE' })
        .then(function () { toast('Arquivo excluído', 'ok'); openFiles(jobById(jobId)); return refresh(); })
        .catch(function (err) { toast(err.message, 'err'); });
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') { closeModal('job-modal'); closeModal('files-modal'); }
  });

  $('job-preset').addEventListener('change', function () {
    if (this.value !== 'custom') { $('job-schedule').value = this.value; }
  });
  $('job-schedule').addEventListener('input', syncPreset);
  $('job-format').addEventListener('change', syncFormat);

  $('btn-test').addEventListener('click', function () {
    var el = $('test-result');
    el.className = 'test-result';
    el.textContent = 'Testando...';
    api('/test-connection', { method: 'POST', body: { connectionString: $('job-conn').value, jobId: $('job-id').value, pgVersion: $('job-pgversion').value } })
      .then(function (info) {
        el.className = 'test-result ok';
        el.textContent = 'OK · PostgreSQL ' + info.serverVersion + ' · banco ' + info.database + ' (' + info.databaseSize + ') · usuário ' + info.user;
        if (info.clientWarning) toast(info.clientWarning, 'err');
      })
      .catch(function (err) { el.className = 'test-result err'; el.textContent = err.message; });
  });

  $('job-form').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var id = $('job-id').value;
    $('job-error').textContent = '';
    $('btn-save').disabled = true;
    api(id ? '/jobs/' + id : '/jobs', { method: id ? 'PUT' : 'POST', body: formToJob() })
      .then(function (job) {
        closeModal('job-modal');
        toast('Job "' + job.name + '" salvo · próxima execução ' + fmtDate(job.nextRun), 'ok');
        return refresh();
      })
      .catch(function (err) { $('job-error').textContent = err.message; })
      .then(function () { $('btn-save').disabled = false; });
  });
}

function init() {
  bind();
  api('/me').then(function (me) {
    $('btn-logout').classList.toggle('hidden', !me.authEnabled);
    if (me.authenticated) { showApp(); refresh(); } else { showLogin(); }
  }).catch(function () { showLogin(); });
}

init();
