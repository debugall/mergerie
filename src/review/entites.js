'use strict';
/* LA CARTE DES ENTITÉS — ce que la merge request change, fonction par fonction, qui l'appelle EN DEHORS
 * du diff, et quels tests l'atteignent. Calculée par `sem` (Ataraxy Labs, MIT/Apache), un binaire
 * externe que Mergerie ne livre pas : réglage de poste `sem_bin`, interrupteur `sem_enabled`, décoché.
 *
 * Un diff montre ce qui change ; il ne montre pas l'appelant resté intact qui dépend de l'ancien
 * comportement — l'oubli le plus fréquent d'une review. `sem impact` le trouve par le graphe des
 * références (tree-sitter), sans IA ni réseau. La carte est un FAIT donné au prompt, pas un verdict :
 * l'IA relit les appelants, l'écran les liste.
 *
 * Tout est best-effort : binaire absent, délai dépassé, JSON illisible → une ligne au journal et la
 * review continue sans carte. Le graphe se calcule dans un worktree détaché sur la tête, hors du clone
 * et supprimé aussitôt — avant que l'agent ne tourne, donc hors de la preuve de lecture seule. */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const proc = require('../core/proc');
const git = require('../git/git');
const { TMP_DIR, ensureDir } = require('../core/paths');
const { t } = require('../core/i18n');
const testsTouches = require('./tests-touches');

/* Une minute ; `MERGERIE_SEM_TIMEOUT_MS` ne sert qu'aux tests, qui éprouvent le dépassement. */
// Relu à chaque appel : un test peut le changer entre deux reviews.
const delaiMs = () => Number(process.env.MERGERIE_SEM_TIMEOUT_MS) || 60 * 1000;
const MAX_SORTIE = 64 * 1024 * 1024;
const MAX_ENTITES = 60;
const MAX_APPELANTS = 10;
const MAX_TESTS = 5;
/* Ce qui n'est pas du code qu'on appelle : un titre de Markdown, le niveau module d'un fichier. */
const TYPES_IGNORES = new Set(['heading', 'orphan']);

const actif = (cfg) => String((cfg && cfg.sem_enabled) || '0') === '1' && !!String((cfg && cfg.sem_bin) || '').trim();

/* Environnement MINIMAL, comme un vérificateur : sem lit du code du dépôt, il n'a rien à savoir des
   secrets de Mergerie (jetons de forge, de Jira…). */
const envSem = () => ({ PATH: process.env.PATH || '/usr/bin:/bin', HOME: process.env.HOME || '', LANG: process.env.LANG || 'C.UTF-8', NO_COLOR: '1' });

/* sem passe par `proc` comme git et l'agent : le Stop du job tue son groupe, et le délai aussi. */
function lancer(bin, args, cwd) {
  return new Promise((resolve, reject) => {
    if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
    let child;
    try { child = spawn(bin, args, proc.options({ cwd, env: envSem(), stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) { return reject(e); }
    proc.setActive(child);
    let stdout = ''; let stderr = ''; let taille = 0; let raison = null;
    const arreter = (r) => { if (!raison) { raison = r; proc.tuerGroupe(child, 'SIGKILL'); } };
    const delai = delaiMs();
    const minuteur = setTimeout(() => arreter(t('log.review.entities-timeout', { s: delai / 1000 })), delai);
    child.stdout.on('data', (d) => { taille += d.length; if (taille > MAX_SORTIE) arreter('stdout maxBuffer'); else stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 64 * 1024) stderr += d; });
    const fin = () => { clearTimeout(minuteur); proc.clearActive(child); };
    child.on('error', (e) => { fin(); reject(e); });
    child.on('close', (code) => {
      fin();
      if (proc.isCancelled()) return reject(new Error(t('err.job.stopped')));
      if (raison) return reject(new Error(raison));
      if (code !== 0) return reject(new Error(String(stderr || `${bin} : code ${code}`).split('\n')[0]));
      resolve(stdout);
    });
  });
}

/* « Tester » : le binaire répond-il, et est-ce bien CE sem ? GNU Parallel installe aussi un `sem`. */
async function tester(bin) {
  const b = String(bin || '').trim();
  if (!b) return { ok: false, error: t('err.sem.no-bin') };
  try {
    const out = (await lancer(b, ['--version'], os.tmpdir())).trim();
    if (!/^sem \d/.test(out)) return { ok: false, error: t('err.sem.not-sem', { out: out.split('\n')[0].slice(0, 120) }) };
    return { ok: true, version: out.split('\n')[0] };
  } catch (e) { return { ok: false, error: e.message }; }
}

/* `sem impact --format json` écrit UN objet JSON PAR LIGNE ; une ligne illisible est sautée. */
function lignesJson(texte) {
  const out = [];
  for (const l of String(texte || '').split('\n')) {
    if (!l.trim()) continue;
    try { out.push(JSON.parse(l)); } catch { /* ligne sautée */ }
  }
  return out;
}

const cle = (file, name) => `${file}\u0000${name}`;

/* Le cœur, PUR : la sortie de `sem diff` et celle de `sem impact` → la carte. Testé sans binaire. */
function construire(diffJson, impacts, motifs) {
  const changes = (diffJson && Array.isArray(diffJson.changes)) ? diffJson.changes : [];
  const touchees = new Set(changes.map((c) => cle(c.filePath, c.entityName)));
  const estCode = (p) => testsTouches.classer([p], motifs).code === 1;
  const parEntite = new Map();
  for (const i of impacts || []) {
    if (i && i.entity) parEntite.set(cle(i.entity.file, i.entity.name), i);
  }
  const entites = [];
  for (const c of changes) {
    if (c.structuralChange === false || TYPES_IGNORES.has(c.entityType) || !estCode(c.filePath)) continue;
    const i = parEntite.get(cle(c.filePath, c.entityName));
    /* Un dépendant dans un fichier de test est un TEST qui l'atteint, pas un appelant à relire. */
    const deps = i ? (i.dependents || []).filter((d) => !touchees.has(cle(d.file, d.name))) : [];
    const dehors = deps.filter((d) => estCode(d.file));
    const tests = [];
    const vus = new Set();
    for (const x of [...(i ? i.tests || [] : []), ...deps.filter((d) => !estCode(d.file) && testsTouches.classer([d.file], motifs).tests === 1)]) {
      const k = cle(x.file || '', x.name || x.entity || '');
      if (!vus.has(k)) { vus.add(k); tests.push(x); }
    }
    entites.push({
      name: c.entityName,
      type: c.entityType,
      change: c.changeType,
      file: c.filePath,
      lines: [c.startLine || null, c.endLine || null],
      old_name: c.oldEntityName || null,
      old_file: c.oldFilePath || null,
      analysed: !!i,
      callers_outside: dehors.slice(0, MAX_APPELANTS).map((d) => ({ name: d.name, type: d.type, file: d.file, line: (d.lines || [])[0] || null })),
      callers_outside_total: dehors.length,
      possible_callers: i ? (Array.isArray(i.possibleCallers) ? i.possibleCallers.length : Number(i.possibleCallers) || 0) : 0,
      callers_complete: i ? !!i.callersComplete : false,
      tests: tests.slice(0, MAX_TESTS).map((x) => ({ name: x.name || x.entity || '', file: x.file || '' })),
      tests_total: tests.length,
    });
  }
  // Ce qui a des appelants hors du diff d'abord : c'est la raison d'être de la carte.
  entites.sort((a, b) => b.callers_outside_total - a.callers_outside_total);
  const gardees = entites.slice(0, MAX_ENTITES);
  return {
    entities: gardees,
    truncated: entites.length - gardees.length,
    summary: {
      entities: entites.length,
      with_outside_callers: entites.filter((e) => e.callers_outside_total > 0).length,
      outside_callers: entites.reduce((n, e) => n + e.callers_outside_total, 0),
      untested: entites.filter((e) => e.analysed && e.tests_total === 0).length,
    },
  };
}

/* Calcule la carte de `base..head` dans le clone `cwd`. `null` si rien n'a pu être établi. */
async function calculer(cfg, { cwd, base, head, repoId, onLog = () => {} }) {
  if (!base || !head) { onLog(t('log.review.entities-no-range')); return null; }
  /* UN CLONE PARTIEL (blobless) n'a pas les fichiers : le worktree irait les chercher en réseau à
     chaque review, jusqu'au délai, pour repartir sans carte. On le dit et on s'en passe — c'est le
     clone qui compte, pas le réglage du jour : un clone créé partiel le reste. */
  const partiel = await git.run('git', ['config', '--get', 'extensions.partialclone'], { cwd, okCodes: [1] }).catch(() => null);
  if (partiel && partiel.code === 0 && partiel.stdout.trim()) { onLog(t('log.review.entities-blobless')); return null; }
  const bin = String(cfg.sem_bin || '').trim();
  const dir = fs.mkdtempSync(path.join(ensureDir(TMP_DIR), 'sem-'));
  const debut = Date.now();
  try {
    await git.run('git', ['worktree', 'add', '--detach', dir, head], { cwd, timeoutMs: delaiMs() });
    const diffJson = JSON.parse(await lancer(bin, ['diff', '--from', base, '--to', head, '--format', 'json'], dir));
    const motifs = testsTouches.motifsPour(cfg, repoId);
    const aCode = (diffJson.changes || []).some((c) => c.structuralChange !== false && !TYPES_IGNORES.has(c.entityType) && testsTouches.classer([c.filePath], motifs).code === 1);
    const impacts = aCode ? lignesJson(await lancer(bin, ['impact', '--diff', `${base}..${head}`, '--format', 'json'], dir)) : [];
    const carte = { version: 1, base, head, generated_at: new Date().toISOString(), ...construire(diffJson, impacts, motifs) };
    onLog(t('log.review.entities', {
      n: carte.summary.entities, count: carte.summary.entities,
      callers: carte.summary.outside_callers, ms: Date.now() - debut,
    }));
    return carte;
  } catch (e) {
    onLog(t('log.review.entities-error', { raison: String(e.message).split('\n')[0] }));
    return null;
  } finally {
    /* Le ménage se fait même après un Stop : dans un contexte neuf, que l'annulation du job ne
       refuse pas — sinon le worktree resterait inscrit dans le clone. */
    await proc.dans({ cancelled: false, activeChild: null }, async () => {
      try { await git.run('git', ['worktree', 'remove', '--force', dir], { cwd }); } catch { /* déjà parti */ }
      try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* best-effort */ }
      try { await git.run('git', ['worktree', 'prune'], { cwd }); } catch { /* best-effort */ }
    });
  }
}

/* Le fichier donné à l'IA : compact, une entrée par entité, les appelants hors diff en premier. */
function markdown(carte) {
  const L = [`# ${t('review.entities.md-title')}`, '', t('review.entities.md-intro'), ''];
  for (const e of carte.entities) {
    const lignes = e.lines[0] ? `:${e.lines[0]}-${e.lines[1]}` : '';
    const ancien = e.old_name && e.old_name !== e.name ? ` (${t('review.entities.md-was', { name: e.old_name })})` : '';
    L.push(`## ${e.type} \`${e.name}\` — ${e.change}${ancien}`, `\`${e.file}${lignes}\``);
    if (!e.analysed) { L.push(`- ${t('review.entities.md-not-analysed')}`, ''); continue; }
    if (e.callers_outside_total) {
      L.push(`- ${t('review.entities.md-callers', { n: e.callers_outside_total })}`);
      for (const c of e.callers_outside) L.push(`  - \`${c.name}\` — \`${c.file}${c.line ? `:${c.line}` : ''}\``);
      if (e.callers_outside_total > e.callers_outside.length) L.push(`  - … +${e.callers_outside_total - e.callers_outside.length}`);
    } else L.push(`- ${t('review.entities.md-no-callers')}`);
    if (!e.callers_complete && e.possible_callers) L.push(`- ${t('review.entities.md-possible', { n: e.possible_callers })}`);
    if (e.tests_total) L.push(`- ${t('review.entities.md-tests', { list: e.tests.map((x) => `\`${x.name}\``).join(', ') + (e.tests_total > e.tests.length ? ` +${e.tests_total - e.tests.length}` : '') })}`);
    else L.push(`- ${t('review.entities.md-no-test')}`);
    L.push('');
  }
  if (carte.truncated) L.push(t('review.entities.md-truncated', { n: carte.truncated }));
  return L.join('\n');
}

/* Rangée à côté du rapport de la même version : `review-v3.md` → `entites-v3.json`. */
function cheminPour(mdPath) {
  if (!mdPath) return null;
  const m = /review-v(\d+)\.md$/.exec(mdPath);
  return m ? path.join(path.dirname(mdPath), `entites-v${m[1]}.json`) : null;
}
function ecrire(mdPath, carte) {
  const p = cheminPour(mdPath);
  if (!p || !carte) return;
  try { fs.writeFileSync(p, JSON.stringify(carte), 'utf8'); } catch { /* best-effort */ }
}
function lire(mdPath) {
  const p = cheminPour(mdPath);
  if (!p) return null;
  try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; }
}

module.exports = { actif, tester, construire, lignesJson, calculer, markdown, cheminPour, ecrire, lire };
