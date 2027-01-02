'use strict';
/* The state of the runs, in plain files: one folder per run, `etat/<id>/`, holding `etat.json`.
   — Atomic writes: `etat.json.tmp` then rename, after every change of a node.
   — One run at a time in this folder: `etat/verrou` holds the PID of the running process. A lock whose PID is
     dead is taken over; a live one refuses the second run. */
const fs = require('node:fs');
const path = require('node:path');
const { ROOT } = require('./config');
const { maskDeep } = require('./journal');
const { t } = require('./textes');

let STATE_DIR = path.join(ROOT, 'etat');
const setStateDir = (dir) => { STATE_DIR = dir; };
const stateDir = () => STATE_DIR;
const runDir = (id) => path.join(STATE_DIR, id);
const lockPath = () => path.join(STATE_DIR, 'verrou');

const pad = (n) => String(n).padStart(2, '0');
function newId(ticketKey, d = new Date()) {
  const base = String(ticketKey || 'manuel').replace(/[^A-Za-z0-9_-]/g, '-');
  const stampTxt = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let id = `${base}-${stampTxt}`;
  for (let i = 2; fs.existsSync(runDir(id)); i += 1) id = `${base}-${stampTxt}-${i}`;
  return id;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(maskDeep(value), null, 2)}\n`);
  fs.renameSync(tmp, file);
}
const readJson = (file, fallback = null) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } };

function save(run) { writeJsonAtomic(path.join(runDir(run.id), 'etat.json'), run); }
function load(id) { return readJson(path.join(runDir(id), 'etat.json')); }

function create(id, { inputs = {} } = {}) {
  fs.mkdirSync(path.join(runDir(id), 'rapports'), { recursive: true });
  fs.mkdirSync(path.join(runDir(id), 'agent'), { recursive: true });
  const run = { id, statut: 'en_cours', entrees: inputs, courant: null, noeuds: {}, depots: [], erreur: null, debut: new Date().toISOString(), fin: null };
  save(run);
  return run;
}

/* All runs, most recent first (the id ends with its timestamp; the folder date breaks ties). */
function list() {
  let names = [];
  try { names = fs.readdirSync(STATE_DIR, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
  return names.map((n) => ({ n, run: load(n), at: (() => { try { return fs.statSync(path.join(runDir(n), 'etat.json')).mtimeMs; } catch { return 0; } })() }))
    .filter((x) => x.run).sort((a, b) => b.at - a.at || b.n.localeCompare(a.n)).map((x) => x.run);
}
/* `--reprendre <id or ticket>`: an id, or the most recent run of that ticket that is not finished. */
function findForResume(what) {
  const w = String(what || '').trim();
  if (!w) return null;
  const exact = load(w);
  if (exact) return exact;
  const key = w.toUpperCase();
  return list().find((r) => r.statut !== 'fini' && r.entrees && Object.values(r.entrees).some((v) => v && typeof v === 'object' && String(v.key || '').toUpperCase() === key)) || null;
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
/* Take the lock, or throw `LOCKED`. A lock left by a dead process is taken over. */
function lock() {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const fd = fs.openSync(lockPath(), 'wx');
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const pid = Number(String(fs.readFileSync(lockPath(), 'utf8')).trim());
      if (pid && pid !== process.pid && alive(pid)) throw Object.assign(new Error(t('lock.busy', { pid })), { code: 'LOCKED' });
      try { fs.unlinkSync(lockPath()); } catch { /* someone else took it over */ }
    }
  }
  throw Object.assign(new Error(t('lock.busy', { pid: '?' })), { code: 'LOCKED' });
}
function unlock() {
  try {
    if (Number(fs.readFileSync(lockPath(), 'utf8').trim()) === process.pid) fs.unlinkSync(lockPath());
  } catch { /* already gone */ }
}

module.exports = { newId, save, load, create, list, findForResume, lock, unlock, runDir, stateDir, setStateDir, writeJsonAtomic, readJson, lockPath };
