#!/usr/bin/env node
'use strict';
/* SORTIR DES FICHIERS DE L'HISTORIQUE DU DÉPÔT PARTAGÉ — procédure d'administration (secu_action_plan.md, P5).
 *
 *   node scripts/purge-historique.js <clone> --chemin sessions/<uid>/question.json [--chemin …] [--appliquer]
 *
 * Une purge ordinaire (`retention-partagee.js`) retire un fichier de la tête du dépôt ; il reste dans l'historique,
 * donc dans chaque clone. Ici, l'historique est RÉÉCRIT (`git filter-branch`) pour en retirer ces chemins, puis un
 * marqueur `.mergerie-reecriture.json` est commité : les postes Mergerie le reconnaissent et SE RECALENT (ils
 * repartent de la nouvelle histoire et réexportent ce qui n'y est pas, pierres tombales exceptées) au lieu
 * d'échouer sur une branche qui a divergé.
 *
 * Après : `git push --force` (l'administrateur), et, si la politique exige des commits signés, une nouvelle
 * version de la politique avec un `partage.signature.depuis` pris dans la NOUVELLE histoire (la réécriture change
 * tous les identifiants de commits). Les copies déjà faites ailleurs (sauvegardes, forks) ne sont pas touchées.
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
const clone = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null;
const chemins = args.flatMap((a, i) => (a === '--chemin' && args[i + 1] ? [args[i + 1]] : []));
const appliquer = args.includes('--appliquer');
if (!clone || !fs.existsSync(path.join(clone, '.git')) || !chemins.length) {
  console.error('usage : node scripts/purge-historique.js <clone> --chemin <fichier> [--chemin …] [--appliquer]');
  process.exit(2);
}
if (chemins.some((c) => c.startsWith('-') || c.includes('..') || path.isAbsolute(c))) {
  console.error('chemin refusé : relatif au dépôt, sans « .. »');
  process.exit(2);
}

const git = (...a) => execFileSync('git', ['-C', clone, ...a], { encoding: 'utf8', env: { ...process.env, FILTER_BRANCH_SQUELCH_WARNING: '1' } }).trim();
const touches = chemins.map((c) => ({ c, n: git('rev-list', '--all', '--count', '--', c) }));
for (const t of touches) console.log(`${t.c} : présent dans ${t.n} commit(s)`);
if (!appliquer) { console.log('rien n’est changé sans --appliquer'); process.exit(0); }

const avant = git('rev-parse', 'HEAD');
/* filter-branch passe son filtre à un shell : chaque chemin entre apostrophes échappées (et refusé plus haut s'il
   commence par `-`). Un document à corps (`.md`) emporte son `.json` jumeau. */
const aRetirer = [...new Set(chemins.flatMap((c) => (c.endsWith('.md') ? [c, c.replace(/\.md$/, '.json')] : [c])))];
const liste = aRetirer.map((c) => `'${c.replace(/'/g, "'\\''")}'`).join(' ');
git('filter-branch', '--force', '--index-filter', `git rm -q -r --cached --ignore-unmatch -- ${liste}`, '--prune-empty', '--', '--all');
for (const c of aRetirer) fs.rmSync(path.join(clone, c), { recursive: true, force: true });
/* Une pierre tombale par chemin, comme `retention-partagee.js` : au recalage, un poste qui a encore la ligne la
   retire au lieu de la réexporter. */
fs.mkdirSync(path.join(clone, 'tombes'), { recursive: true });
for (const c of chemins) {
  const t = path.join(clone, 'tombes', `${crypto.createHash('sha256').update(c).digest('hex')}.json`);
  if (!fs.existsSync(t)) fs.writeFileSync(t, `${JSON.stringify({ chemin: c, le: new Date().toISOString(), raison: 'purge-historique' }, null, 2)}\n`);
}
git('add', 'tombes');
const marqueur = {
  id: crypto.randomUUID(),
  le: new Date().toISOString(),
  avant,
  chemins: chemins.map((c) => crypto.createHash('sha256').update(c).digest('hex')),
};
fs.writeFileSync(path.join(clone, '.mergerie-reecriture.json'), `${JSON.stringify(marqueur, null, 2)}\n`);
git('add', '.mergerie-reecriture.json');
git('commit', '-q', '-m', 'rewrite history: purge');
// Les références de sauvegarde de filter-branch gardent l'ancienne histoire : on les retire, puis on compacte.
for (const ref of git('for-each-ref', '--format=%(refname)', 'refs/original/').split('\n').filter(Boolean)) git('update-ref', '-d', ref);
git('reflog', 'expire', '--expire=now', '--all');
git('gc', '-q', '--prune=now');
console.log(`historique réécrit (marqueur ${marqueur.id}). Envoi : git -C ${clone} push --force`);
