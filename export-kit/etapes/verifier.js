'use strict';
/* VERIFICATION: the commands of `verificateurs.json`, run in the work tree of each repository of the perimeter —
   on the BASE branch first (`rejouer_sur_base`, unless the step only plays the branch), then on the BRANCH. The
   verdict comes from exit codes: the first command that fails stops its verifier; past `delai_s` it is stopped
   and counts as a failure; a red side is tried `essais` times before it is believed.
   Outcomes: `vert`; `base_cassee` (the base is already red: the branch is not the cause); `branche_cassee`;
   `echec` (the file is unreadable, a verifier the step names is missing from it, the work tree is gone).
   With no `verificateurs.json`, or an empty one, the step is skipped — outcome `vert` — and the log says so.

   THE COMMANDS RUN WITH THE WHOLE ENVIRONMENT of the program (the terminal's plus the .env, tokens included): they
   are the team's commands, not the agent's — but they run code the agent wrote (README, « Verification »).
   What stays closed: git is never run by them on our repository — the work tree holds files only, its
   repository is in `etat/depots/`, and GIT_CEILING_DIRECTORIES stops their own git at the work tree; the work
   tree is reset and cleaned (`clean -ffdx`) after each attempt, so nothing a command wrote (a dump of its
   environment) stays in `travail/`; every output is masked before it is saved, logged, or given to an agent.
   VERIF_COTE (`base` or `branche`) tells a command which side it runs on. */
const fs = require('node:fs');
const path = require('node:path');
const cfgModule = require('../lib/config');
const git = require('../lib/git');
const etat = require('../lib/etat');
const { current } = require('../lib/deroule');
const { log, mask } = require('../lib/journal');
const { t } = require('../lib/textes');
const { runCommand } = require('../lib/commandes');

const FILE = 'verificateurs.json';
const EXTRACT_MAX = 6000;

const oneLine = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').trim();
const tail = (s, n) => (String(s).length > n ? `[…]\n${String(s).slice(-n)}` : String(s));

/* The file, checked: `{ verificateurs: [{ nom, depots, commandes, delai_s, rejouer_sur_base }], essais }`.
   Absent, or without any verifier: null (the step is skipped). Anything malformed throws, naming the file. */
function loadVerifiers(root = cfgModule.ROOT) {
  const file = path.join(root, FILE);
  if (!fs.existsSync(file)) return null;
  const bad = (detail) => new Error(t('verify.file-invalid', { file: FILE, detail }));
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw bad(e.message); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw bad('{ "verificateurs": [...] }');
  const list = raw.verificateurs == null ? [] : raw.verificateurs;
  if (!Array.isArray(list)) throw bad('"verificateurs" is not a list');
  const essais = raw.essais == null ? 2 : Number(raw.essais);
  if (!Number.isInteger(essais) || essais < 1 || essais > 5) throw bad('"essais": a whole number from 1 to 5');
  const seen = new Set();
  const verifiers = list.map((v, i) => {
    const where = `verificateurs[${i}]`;
    if (!v || typeof v !== 'object') throw bad(where);
    const nom = oneLine(v.nom);
    if (!nom) throw bad(`${where}.nom`);
    if (seen.has(nom)) throw bad(`${where}.nom « ${nom} » twice`);
    seen.add(nom);
    const depots = v.depots == null ? ['*'] : v.depots;
    if (!Array.isArray(depots) || !depots.length || depots.some((d) => d !== '*' && !/^DEPOT_[1-9]\d*$/.test(String(d)))) throw bad(`${where}.depots: "*" or DEPOT_1, DEPOT_2…`);
    if (!Array.isArray(v.commandes) || !v.commandes.length || v.commandes.some((c) => typeof c !== 'string' || !c.trim())) throw bad(`${where}.commandes`);
    const delai = v.delai_s == null ? 900 : Number(v.delai_s);
    if (!Number.isFinite(delai) || delai <= 0) throw bad(`${where}.delai_s`);
    if (v.rejouer_sur_base != null && typeof v.rejouer_sur_base !== 'boolean') throw bad(`${where}.rejouer_sur_base: true or false`);
    return { nom, depots: depots.map(String), commandes: v.commandes.map((c) => c.trim()), delai_s: delai, rejouer_sur_base: v.rejouer_sur_base !== false };
  });
  if (!verifiers.length) return null;
  return { verifiers, essais };
}

const slug = (s) => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'verificateur';

/* One attempt of one side of one verifier, on every target: the work tree at `ref` (from the program's
   repository), its commands in order, then the work tree reset and cleaned. → { ok, output, command, depot } */
async function attempt({ verifier, targets, side, logName, home }) {
  // A throwaway HOME (`home_jetable`): empty at each attempt, gone after it.
  const env = home ? { HOME: home, USERPROFILE: home } : {};
  if (home) { fs.rmSync(home, { recursive: true, force: true }); fs.mkdirSync(home, { recursive: true }); }
  try {
    return await attemptIn({ verifier, targets, side, logName, env });
  } finally {
    if (home) fs.rmSync(home, { recursive: true, force: true });
  }
}
async function attemptIn({ verifier, targets, side, logName, env }) {
  const cfg = cfgModule.config;
  const deadline = Date.now() + verifier.delai_s * 1000;
  let all = '';
  for (const p of targets) {
    const repo = cfg.repos.find((r) => r.name === p.depot) || { name: p.depot, dir: p.dossier };
    const dir = git.absDir(repo);
    const sha = side === 'base' ? (await git.run(['rev-parse', '--verify', '-q', `origin/${p.base}^{commit}`], { cwd: dir, allowFail: true })).out.trim() : p.sha; // eslint-disable-line no-await-in-loop
    if (!/^[0-9a-f]{40,64}$/.test(String(sha || ''))) throw new Error(t('verify.no-ref', { repo: repo.name, side }));
    await git.run(['checkout', '-q', '--detach', sha], { cwd: dir }); // eslint-disable-line no-await-in-loop
    await git.resetTo(dir, sha); // eslint-disable-line no-await-in-loop
    let failed = null;
    try {
      for (const command of verifier.commandes) {
        const left = Math.ceil((deadline - Date.now()) / 1000);
        const r = left > 0 ? await runCommand(command, { cwd: dir, timeoutS: left, side, env }) : { code: 124, output: '', timedOut: true }; // eslint-disable-line no-await-in-loop
        all += `$ ${command}   (${repo.name}, ${side})\n${r.output}\n`;
        if (r.timedOut) { all += `${t('verify.timeout', { seconds: verifier.delai_s })}\n`; failed = command; break; }
        if (r.code !== 0) { all += `[exit ${r.code}]\n`; failed = command; break; }
      }
    } finally {
      // Whatever the commands wrote — build outputs, a dump of their environment — leaves the work tree.
      await git.resetTo(dir, sha); // eslint-disable-line no-await-in-loop
    }
    if (failed) {
      const output = mask(all);
      fs.writeFileSync(logName, output);
      return { ok: false, output, command: failed, depot: repo.name };
    }
  }
  fs.writeFileSync(logName, mask(all));
  return { ok: true, output: mask(all) };
}

/* A side (`base` or `branche`) of a verifier: tried until it passes, `essais` times at most. */
async function playSide({ verifier, targets, side, essais, prefix, home }) {
  let last = null;
  for (let i = 1; i <= essais; i += 1) {
    last = await attempt({ verifier, targets, side, logName: `${prefix}-${side}-${i}.log`, home }); // eslint-disable-line no-await-in-loop
    log(t(last.ok ? 'verify.side-ok' : 'verify.side-red', { name: verifier.nom, side, n: i, of: essais }));
    if (last.ok) return last;
  }
  return last;
}

/* The perimeter verified: the one received, with the repositories where tests were written (same repository: the
   later entry wins), each at the last head this run pushed. */
function targetsOf(perimeter, testsPerimeter) {
  const { run } = current();
  const by = new Map();
  for (const p of [...(perimeter || []), ...(testsPerimeter || [])]) if (p && p.depot && p.head) by.set(p.depot, p);
  return [...by.values()].map((p) => {
    const known = ((run.depots || []).find((d) => d.nom === p.depot) || {}).commit || p.head_sha;
    return { ...p, sha: known };
  });
}

async function verify({ perimeter = [], testsPerimeter = [], verifiers = [], sides = 'base_puis_branche', allSteps = false, isolatedHome = false } = {}) {
  const { step, run } = current();
  const perimetre = [...new Map([...(perimeter || []), ...(testsPerimeter || [])].filter(Boolean).map((p) => [p.depot, p])).values()];
  const file = loadVerifiers();
  if (!file) {
    log(t('verify.skipped', { file: FILE }));
    return { issue: 'vert', outputs: { verdict: { ok: true, verdict: 'vert', verificateur: null, commande: null, depot: null, extrait_log: '', resultats: [], saute: true }, casses: [], extrait_log: '', perimetre } };
  }
  const targets = targetsOf(perimeter, testsPerimeter);
  if (!targets.length) throw new Error(t('verify.no-perimeter'));
  const missing = (verifiers || []).filter((n) => !file.verifiers.some((v) => v.nom === n));
  if (missing.length) throw new Error(t('verify.missing', { names: missing.join(', '), file: FILE }));
  const chosen = (verifiers || []).length ? verifiers.map((n) => file.verifiers.find((v) => v.nom === n)) : file.verifiers;
  const cfg = cfgModule.config;
  // Fetched once per step: the base is compared as it is on the forge now.
  for (const p of targets) await git.ensureClone(cfg.repos.find((r) => r.name === p.depot) || { name: p.depot, dir: p.dossier, url: '' }); // eslint-disable-line no-await-in-loop
  const dir = path.join(etat.runDir(run.id), 'verifications');
  fs.mkdirSync(dir, { recursive: true });
  const round = step.round == null ? 1 : step.round + 1;
  const home = isolatedHome ? path.join(dir, 'home') : null;
  const results = [];
  try {
    for (const v of chosen) {
      const mine = targets.filter((p) => v.depots.includes('*') || v.depots.includes(p.depot));
      if (!mine.length) { log(t('verify.no-repo', { name: v.nom })); results.push({ nom: v.nom, issue: 'vert', saute: true }); continue; }
      const prefix = path.join(dir, `${slug(step.key)}-${round}-${slug(v.nom)}`);
      let issue = 'vert';
      let red = null;
      if (sides !== 'branche' && v.rejouer_sur_base) {
        const b = await playSide({ verifier: v, targets: mine, side: 'base', essais: file.essais, prefix, home }); // eslint-disable-line no-await-in-loop
        if (!b.ok) { issue = 'base_cassee'; red = b; }
      }
      if (issue === 'vert') {
        const h = await playSide({ verifier: v, targets: mine, side: 'branche', essais: file.essais, prefix, home }); // eslint-disable-line no-await-in-loop
        if (!h.ok) { issue = 'branche_cassee'; red = h; }
      }
      results.push({ nom: v.nom, issue, red });
      if (issue !== 'vert' && !allSteps) break;
    }
  } finally {
    // The branches back as the next step expects them: checked out at their last head.
    for (const p of targets) {
      const repo = cfg.repos.find((r) => r.name === p.depot) || { name: p.depot, dir: p.dossier };
      try { await git.checkout(git.absDir(repo), p.head); if (p.sha) await git.resetTo(git.absDir(repo), p.sha); } catch (e) { log(t('verify.restore-failed', { repo: repo.name, detail: mask(e.message) })); } // eslint-disable-line no-await-in-loop
    }
  }
  const fautif = results.find((r) => r.issue === 'branche_cassee') || results.find((r) => r.issue === 'base_cassee') || null;
  const issue = fautif ? fautif.issue : 'vert';
  const extrait = fautif ? tail(fautif.red.output, EXTRACT_MAX) : '';
  const verdict = {
    ok: issue === 'vert', verdict: issue, verificateur: fautif ? fautif.nom : null, commande: fautif ? fautif.red.command : null,
    depot: fautif ? fautif.red.depot : null, extrait_log: extrait, resultats: results.map((r) => ({ nom: r.nom, issue: r.issue, ...(r.saute ? { saute: true } : {}) })),
  };
  const outputs = { verdict, casses: [], extrait_log: extrait, perimetre };
  if (!fautif) return { issue, outputs };
  return { issue, outputs, reason: t(`verify.${issue}`, { name: fautif.nom, command: fautif.red.command, repo: fautif.red.depot }) };
}

module.exports = verify;
module.exports.loadVerifiers = loadVerifiers;
module.exports.FILE = FILE;
