#!/usr/bin/env node
'use strict';
/* `npm test` — la suite, puis ce qu'elle a joué.
 *
 * Lance `node --test` sur les fichiers du cœur et des plugins livrés, avec le traceur des issues de nœuds
 * préchargé dans chaque processus (`test/helpers/trace-issues.js`, par `NODE_OPTIONS`). La suite verte, il
 * compare ce qu'elle a réellement emprunté au catalogue (`scripts/couverture-issues.js`) : une issue de nœud
 * que personne n'a jouée fait échouer `npm test`, comme un test rouge.
 *
 * Des fichiers en argument (`npm test -- test/x.test.js`) : ceux-là seulement, et pas de contrôle de
 * couverture — une partie de la suite ne peut pas tout emprunter. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const TRACEUR = path.join(ROOT, 'test', 'helpers', 'trace-issues.js');

function fichiersDeLaSuite() {
  const dans = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.test.js')).sort().map((f) => path.join(dir, f)) : []);
  const plugins = path.join(ROOT, 'plugins');
  const desPlugins = fs.existsSync(plugins) ? fs.readdirSync(plugins).sort().flatMap((p) => dans(path.join(plugins, p, 'test'))) : [];
  return [...dans(path.join(ROOT, 'test')), ...desPlugins].map((f) => path.relative(ROOT, f));
}

const args = process.argv.slice(2);
const options = args.filter((a) => a.startsWith('-'));
const demandes = args.filter((a) => !a.startsWith('-'));
const complete = demandes.length === 0;
const trace = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-issues-')), 'trace.ndjson');

/* UN TEST BLOQUÉ ÉCHOUE, IL NE GÈLE PAS LA SUITE. Sans plafond, une promesse qui ne se résout jamais (dans un test
   ou un `before`) fige son fichier, et `node --test` attend sa fin sans rien dire. Le plafond vaut pour chaque test
   ET pour chaque fichier entier : 5 min — le plus long fichier sain en prend ~3 seul, et la suite entière ~15 sur
   le runner CI à 2 cœurs, où les fichiers passent un par un. `--test-timeout=…` le remplace. */
const PLAFOND = options.some((o) => o.startsWith('--test-timeout')) ? [] : ['--test-timeout=300000'];
/* TROIS FICHIERS À LA FOIS AU PLUS. Par défaut `node --test` en lance un par cœur moins un : 15 sur un poste à 16
   cœurs, chacun avec son serveur, souvent un Chromium et des centaines de `git`. Ce n'est pas le CPU qui sature :
   sur macOS, lancer des processus en rafale depuis plusieurs programmes à la fois devient 15 à 20× plus lent
   (`syspolicyd` revérifie chacun ; l'exemption « Outils de développement » n'y change rien, mesuré) — tout
   ralentit, et les attentes bornées des tests (30 s, 60 s) lâchent. Sur le runner CI à 2 cœurs, c'est déjà 1.
   `--test-concurrency=N` le remplace. */
const demandee = options.find((o) => o.startsWith('--test-concurrency'));
const CONCURRENCE = demandee ? Math.max(1, Number(demandee.split('=')[1]) || 1) : Math.max(1, Math.min(3, os.availableParallelism() - 1));
const optionsSansConcurrence = options.filter((o) => !o.startsWith('--test-concurrency'));

/* LES FICHIERS LOURDS EN GIT ONT LEUR PROPRE FILE. Les parties de la chaîne de validation font tourner, test après
   test, une vraie session, chaque vérificateur sur la base puis la branche et l'étape « tests » : des centaines de
   commandes git d'affilée (fetch, worktree, submodule, push). Ensemble, elles se gênent : seule, une partie prend
   ~1 à 2 min ; à six en même temps — l'ordre alphabétique les range côte à côte — plus de 5 min, et le plafond les
   coupe. Elles passent donc dans un second `node --test`, une à la fois, à côté du reste ; sa sortie est affichée à
   la fin, d'un bloc. Avec une seule place (runner CI à 2 cœurs), une seule file, comme avant. */
const LOURDS = /^test\/e2e-chaine-(tests|verif)-[a-z-]+\.test\.js$/;
const PLACES_LOURDS = 1;
const ENV = {
  ...process.env,
  MERGERIE_TRACE_ISSUES: trace,
  NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(TRACEUR)}`.trim(),
};
const lancer = (fichiers, places, sortie) => new Promise((resolve) => {
  const enfant = spawn(process.execPath, ['--test', ...PLAFOND, `--test-concurrency=${places}`, ...optionsSansConcurrence, ...fichiers], {
    cwd: ROOT, env: ENV, stdio: sortie ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  const morceaux = [];
  if (sortie) { enfant.stdout.on('data', (d) => morceaux.push(d)); enfant.stderr.on('data', (d) => morceaux.push(d)); }
  enfant.on('close', (code) => resolve({ code: code == null ? 1 : code, texte: Buffer.concat(morceaux).toString() }));
});

async function jouer() {
  const fichiers = complete ? fichiersDeLaSuite() : demandes;
  const lourds = CONCURRENCE > PLACES_LOURDS ? fichiers.filter((f) => LOURDS.test(f)) : [];
  const legers = fichiers.filter((f) => !lourds.includes(f));
  const [l, h] = await Promise.all([
    legers.length ? lancer(legers, Math.max(1, CONCURRENCE - PLACES_LOURDS * (lourds.length ? 1 : 0)), false) : { code: 0 },
    lourds.length ? lancer(lourds, PLACES_LOURDS, true) : null,
  ]);
  if (h) {
    process.stdout.write(`\n# ── Fichiers lourds en git (file à part, ${PLACES_LOURDS} à la fois) ──\n${h.texte}`);
  }
  return l.code || (h ? h.code : 0);
}

jouer().then((code) => {
  if (code !== 0 || !complete) process.exit(code);
  const c = spawnSync(process.execPath, [path.join(__dirname, 'couverture-issues.js'), trace], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, MERGERIE_DATA_DIR: '' } });
  try { fs.rmSync(path.dirname(trace), { recursive: true, force: true }); } catch { /* dossier temporaire */ }
  process.exit(c.status == null ? 1 : c.status);
});
