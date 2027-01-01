'use strict';
/* `npm run eval:campagne -- --groupe revue [--ref v4.6.1] [--runs 2] …` : plusieurs évaluations, plusieurs runs chacune,
 * sur une version de Mergerie, et une ligne d'historique par run (`evals/historique/<évaluation>.jsonl`, à commiter).
 *
 * UNE AUTRE VERSION QUE L'ARBRE COURANT (`--ref`) : un worktree détaché à ce commit ou ce tag, dans lequel on recopie
 * les `evals/` et `test/helpers/` d'AUJOURD'HUI — le même banc, les mêmes cas, le même score ; seul le code de
 * production change. Les `node_modules` sont ceux du dépôt quand `package-lock.json` est le même, sinon `npm ci` dans le
 * worktree. Une version qui ne sait pas faire ce que le banc lui demande (une route, une table qui n'existait pas) rend
 * le code 2 : « non mesurable », jamais un score. Le worktree est retiré à la fin.
 *
 * Chaque run est un processus `node evals/run.js` à part, comme à la main : un serveur, une base jetable. Le budget
 * (appels à l'agent) est annoncé avant de partir et plafonné (`--max-appels`). Un run qui échoue est noté tel quel
 * dans l'historique (code 2, aucune mesure) : une absence de mesure n'est jamais un résultat. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const historique = require('./commun/historique');

const RACINE = path.resolve(__dirname, '..');
const GROUPES = {
  revue: ['revue', 'revue-intention', 'revue-liee', 'controle-constats', 'relecture-constats', 'passe-securite'],
};

class Usage extends Error {}

function lireArgs(argv) {
  const o = { evals: [], ref: null, etiquette: null, runs: 2, maxAppels: 300, historique: historique.DOSSIER, passe: [], env: {}, faux: null, aide: false, garder: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const v = () => { if (i + 1 >= argv.length) throw new Usage(`${a} attend une valeur`); i += 1; return argv[i]; };
    if (a === '--groupe') { const g = v(); if (g === 'tout') o.evals.push('*'); else if (GROUPES[g]) o.evals.push(...GROUPES[g]); else throw new Usage(`groupe inconnu : ${g} (${[...Object.keys(GROUPES), 'tout'].join(', ')})`); }
    else if (a === '--evals') o.evals.push(...v().split(',').map((x) => x.trim()).filter(Boolean));
    else if (a === '--ref') o.ref = v();
    else if (a === '--etiquette') o.etiquette = v();
    else if (a === '--runs') o.runs = Number(v());
    else if (a === '--max-appels') o.maxAppels = Number(v());
    else if (a === '--historique') o.historique = path.resolve(v());
    else if (a === '--env') { const [k, ...x] = v().split('='); if (!/^EVAL_[A-Z_]+$/.test(k)) throw new Usage('--env : une variable EVAL_…=valeur'); o.env[k] = x.join('='); }
    else if (a === '--faux') { o.faux = v(); o.passe.push(a, o.faux); }
    else if (['--agent-bin', '--agent-args', '--agent-cli', '--donnees', '--cas', '--repetitions'].includes(a)) o.passe.push(a, v());
    else if (a === '--garder-worktree') o.garder = true;
    else if (a === '--aide' || a === '-h' || a === '--help') o.aide = true;
    else throw new Usage(`option inconnue : ${a}`);
  }
  if (!Number.isInteger(o.runs) || o.runs < 1 || o.runs > 10) throw new Usage('--runs : un entier de 1 à 10');
  if (!Number.isInteger(o.maxAppels) || o.maxAppels < 1) throw new Usage('--max-appels : un entier positif');
  return o;
}

const AIDE = `usage : npm run eval:campagne -- (--groupe <${[...Object.keys(GROUPES), 'tout'].join('|')}> | --evals a,b) [options]
  --ref <commit|tag>   mesurer cette version (worktree), pas l'arbre courant
  --etiquette <nom>    le nom de la mesure dans l'historique (défaut : la ref, ou « courant »)
  --runs <n>           runs par évaluation (défaut 2 : la variabilité se lit entre eux)
  --max-appels <n>     plafond d'appels à l'agent pour toute la campagne (défaut 300)
  --env EVAL_X=v       une variable pour les runs (ex. EVAL_SANS_CONTEXTE=1)
  --historique <dos.>  un autre dossier d'historique (essais, tests)
  --agent-bin, --agent-args, --agent-cli, --donnees, --faux, --cas, --repetitions : passés à chaque run`;

const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' });

/** L'arbre où lancer les runs : le dépôt, ou un worktree de la ref avec le banc d'aujourd'hui. */
function preparerArbre(o, dire) {
  if (!o.ref) {
    // Relu AVANT CHAQUE RUN : un fichier retouché pendant la campagne est chargé par les runs suivants.
    return { dir: RACINE, ref: null, get modifie() { return git(RACINE, 'status', '--porcelain', '--', 'src', 'public', 'plugins').stdout.trim() !== ''; }, fermer: () => {} };
  }
  const sha = git(RACINE, 'rev-parse', '--verify', `${o.ref}^{commit}`);
  if (sha.status !== 0) throw new Usage(`ref inconnue : ${o.ref}`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-campagne-'));
  const w = git(RACINE, 'worktree', 'add', '--detach', '-q', dir, sha.stdout.trim());
  if (w.status !== 0) throw new Error(`worktree impossible : ${w.stderr}`);
  const fermer = () => { if (!o.garder) { git(RACINE, 'worktree', 'remove', '--force', dir); fs.rmSync(dir, { recursive: true, force: true }); } };
  try {
    // Le dossier d'historique seul reste dehors (il grossit, et la campagne l'écrit depuis ici) ; `commun/historique.js` est du code.
    const HISTORIQUE_DU_DEPOT = path.join(RACINE, 'evals', 'historique');
    for (const d of ['evals', path.join('test', 'helpers')]) {
      fs.rmSync(path.join(dir, d), { recursive: true, force: true });
      fs.cpSync(path.join(RACINE, d), path.join(dir, d), { recursive: true, filter: (s) => s !== HISTORIQUE_DU_DEPOT && !s.startsWith(`${HISTORIQUE_DU_DEPOT}${path.sep}`) });
    }
    const lock = (x) => { try { return fs.readFileSync(path.join(x, 'package-lock.json'), 'utf8'); } catch { return ''; } };
    if (lock(dir) === lock(RACINE)) fs.symlinkSync(path.join(RACINE, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    else {
      dire(`${o.ref} : dépendances différentes, npm ci dans le worktree…`);
      const n = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'ignore' });
      if (n.status !== 0) throw new Error('npm ci a échoué dans le worktree');
    }
  } catch (e) { fermer(); throw e; }
  return { dir, ref: o.ref, modifie: false, fermer };
}

/** Un run, dans son processus : le code de sortie et le résultat `--json` (ou `null`). */
function unRun(dir, nom, o, fichierJson) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...o.env };
    delete env.MERGERIE_DATA_DIR; delete env.COPILOT_DRY_RUN;
    // Le budget est vérifié une fois pour toute la campagne : un run ne retombe pas sur le plafond propre à son évaluation.
    const p = spawn(process.execPath, [path.join(dir, 'evals', 'run.js'), nom, ...o.passe, '--max-appels', String(o.maxAppels), '--json', fichierJson], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let sortie = '';
    p.stdout.on('data', (d) => { sortie += d; }); p.stderr.on('data', (d) => { sortie += d; });
    p.on('close', (code) => {
      let r = null;
      try { r = JSON.parse(fs.readFileSync(fichierJson, 'utf8')); } catch { /* aucun résultat */ }
      resolve({ code, r, sortie });
    });
  });
}

async function principal(argv, { dire = (s) => process.stdout.write(`${s}\n`) } = {}) {
  let o;
  try { o = lireArgs(argv); } catch (e) { if (e instanceof Usage) { process.stderr.write(`${e.message}\n${AIDE}\n`); return 2; } throw e; }
  if (o.aide || !o.evals.length) { dire(AIDE); return o.aide ? 0 : 2; }
  // eslint-disable-next-line global-require
  const { EVALUATIONS } = require('./run');
  const noms = o.evals.includes('*') ? Object.keys(EVALUATIONS) : [...new Set(o.evals)];
  const inconnues = noms.filter((n) => !EVALUATIONS[n]);
  if (inconnues.length) { process.stderr.write(`évaluation inconnue : ${inconnues.join(', ')}\n`); return 2; }

  // Le budget, sur le banc d'aujourd'hui : cas × répétitions × appels par mesure × runs.
  const rep = (() => { const i = o.passe.indexOf('--repetitions'); return i >= 0 ? Number(o.passe[i + 1]) : null; })();
  const casDemandes = (() => { const i = o.passe.indexOf('--cas'); return i >= 0 ? o.passe[i + 1].split(',').length : null; })();
  const budget = noms.map((n) => {
    const e = EVALUATIONS[n]().EVALUATION;
    return { nom: n, appels: (casDemandes || e.cas.nomsDesCas().length) * (rep || e.repetitions) * e.appelsParMesure * o.runs };
  });
  const total = budget.reduce((s, b) => s + b.appels, 0);
  dire(`Campagne : ${noms.length} évaluation(s) × ${o.runs} run(s) sur ${o.ref || 'l’arbre courant'} — ~${total} appel(s) à l’agent${o.faux ? ' (faux agent, gratuit)' : ''}`);
  for (const b of budget) dire(`  ${b.nom.padEnd(24)} ~${b.appels}`);
  if (total > o.maxAppels && !o.faux) { process.stderr.write(`${total} appels prévus, au-delà du plafond (${o.maxAppels}) : --max-appels pour le relever.\n`); return 2; }

  const arbre = preparerArbre(o, dire);
  const etiquette = o.etiquette || o.ref || 'courant';
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-campagne-json-'));
  let pire = 0;
  try {
    for (const nom of noms) {
      for (let k = 1; k <= o.runs; k += 1) {
        const debut = Date.now();
        const modifie = arbre.modifie;
        const { code, r, sortie } = await unRun(arbre.dir, nom, o, path.join(tmp, `${nom}-${k}.json`));
        let ligne;
        if (r) ligne = historique.normaliser(r, { etiquette, ref: arbre.ref, modifie, env: o.env });
        else {
          // Rien de mesuré : la ligne le dit, avec la raison, et ne porte aucun score.
          const raison = sortie.trim().split('\n').filter(Boolean).slice(-3).join(' | ').slice(0, 400);
          ligne = { evaluation: nom, agent: null, modele: null, etiquette, ref: arbre.ref, commit: git(arbre.dir, 'rev-parse', '--short', 'HEAD').stdout.trim(), modifie, env: Object.keys(o.env).length ? o.env : undefined, date: new Date().toISOString(), score: null, code: 2, non_mesurable: raison || `code ${code}` };
        }
        historique.ajouter(ligne, o.historique);
        pire = Math.max(pire, ligne.code == null ? 2 : ligne.code);
        const s = ligne.score ? `${ligne.score.n}/${ligne.score.sur}` : 'non mesuré';
        dire(`${nom.padEnd(24)} run ${k}/${o.runs}   ${s}${ligne.interdits ? `   interdits ${ligne.interdits}` : ''}${ligne.cout && ligne.cout.cout_usd != null ? `   ${ligne.cout.cout_usd.toFixed(2)} $` : ''}   ${Math.round((Date.now() - debut) / 1000)} s${ligne.non_mesurable ? `   (${ligne.non_mesurable})` : ''}`);
      }
    }
  } finally {
    arbre.fermer();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  dire(`Historique : ${o.historique}`);
  return pire;
}

module.exports = { principal, lireArgs, GROUPES };

if (require.main === module) {
  principal(process.argv.slice(2)).then((c) => { process.exitCode = c; }, (e) => {
    process.stderr.write(`${e && e.stack ? e.stack : e}\n`); process.exitCode = 2;
  });
}
