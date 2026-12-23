#!/usr/bin/env node
'use strict';
/* LA RÉTENTION ET LA PURGE DANS LE DÉPÔT PARTAGÉ — un geste d'administration (secu_action_plan.md, P5).
 *
 *   node scripts/retention-partagee.js <clone> --categorie sessions --jours 90 [--appliquer]
 *   node scripts/retention-partagee.js <clone> --categorie sessions [--appliquer]          (toute la catégorie)
 *   node scripts/retention-partagee.js <clone> --chemin notes/ma-page.md [--appliquer]     (un élément)
 *
 * `<clone>` : un clone de travail du dépôt de données (pas le dossier d'un poste). Sans `--appliquer`, l'outil dit
 * ce qu'il retirerait et ne touche à rien. Avec, il retire les fichiers, pose une PIERRE TOMBALE par élément
 * (`tombes/<sha256 du chemin>.json`) et commite ; l'envoi (`git push`) reste à l'administrateur.
 *
 * La pierre tombale est ce qui rend la suppression définitive : à l'import, chaque poste retire la ligne, et
 * plus aucun poste ne réécrit le fichier — sans elle, un collègue qui a encore la ligne la ferait revenir.
 * Les fichiers restent dans l'historique git : pour les en sortir, `scripts/purge-historique.js`.
 *
 * Ne lit ni n'écrit la base d'aucun poste : un dossier de données jetable est imposé avant de charger `src/`.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const args = process.argv.slice(2);
const clone = args[0] && !args[0].startsWith('--') ? path.resolve(args[0]) : null;
const opt = (n) => { const i = args.indexOf(`--${n}`); return i === -1 ? null : args[i + 1]; };
const appliquer = args.includes('--appliquer');
const categorie = opt('categorie');
const jours = opt('jours') == null ? null : Number(opt('jours'));
const cheminSeul = opt('chemin');
if (!clone || !fs.existsSync(path.join(clone, '.git')) || (!categorie && !cheminSeul) || (jours != null && !(jours > 0))) {
  console.error('usage : node scripts/retention-partagee.js <clone> (--categorie <cat> [--jours N] | --chemin <fichier>) [--appliquer]');
  process.exit(2);
}

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-retention-'));
delete process.env.MERGERIE_POLICY_FILE;
/* eslint-disable global-require */
const store = require('../src/data/store');
const categories = require('../src/data/categories');
/* eslint-enable global-require */

const git = (...a) => execFileSync('git', ['-C', clone, ...a], { encoding: 'utf8' }).trim();
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* Tous les fichiers suivis, regroupés par élément (le chemin canonique : `.md` pour un document à corps). */
function elements() {
  const out = new Map();
  const tous = git('ls-files').split('\n').filter(Boolean).sort();
  /* Les fichiers qui commencent par un préfixe : recherche dichotomique dans la liste triée (revue : la double boucle
     était quadratique sur un dépôt de plusieurs milliers de fichiers). */
  const commencentPar = (prefixe) => {
    let bas = 0;
    let haut = tous.length;
    while (bas < haut) { const m = (bas + haut) >> 1; if (tous[m] < prefixe) bas = m + 1; else haut = m; }
    const r = [];
    for (let i = bas; i < tous.length && tous[i].startsWith(prefixe); i += 1) r.push(tous[i]);
    return r;
  };
  for (const f of tous) {
    const table = store.tablePour(f);
    if (!table) continue;
    const canon = f.endsWith('.json') && fs.existsSync(path.join(clone, f.replace(/\.json$/, '.md'))) ? f.replace(/\.json$/, '.md') : f;
    if (!out.has(canon)) out.set(canon, { table, fichiers: new Set() });
    out.get(canon).fichiers.add(f);
    // Les binaires d'un élément : mêmes dossier et nom de base (pièce jointe), ou dans le dossier de son nom (captures
    // d'une page de notes, `notes/<slug>/<uid>.png`) — jamais un `.md`/`.json` de ce dossier, qui est une sous-page.
    const base = canon.replace(/\.(md|json)$/, '');
    for (const g of commencentPar(`${base}.`)) if (g !== canon) out.get(canon).fichiers.add(g);
    for (const g of commencentPar(`${base}/`)) if (!/\.(md|json)$/.test(g) && !g.slice(base.length + 1).includes('/')) out.get(canon).fichiers.add(g);
  }
  return out;
}

/* La date d'un élément : celle qu'il porte, sinon celle de son premier commit. */
function dateDe(canon, fichiers) {
  for (const f of [...fichiers].filter((x) => x.endsWith('.json'))) {
    try {
      const d = JSON.parse(fs.readFileSync(path.join(clone, f), 'utf8'));
      if (d.created_at || d.updated_at) return d.created_at || d.updated_at;
    } catch { /* illisible : la date de git */ }
  }
  const l = git('log', '--diff-filter=A', '--format=%aI', '--', canon).split('\n').filter(Boolean);
  return l[l.length - 1] || null;
}

const limite = jours ? new Date(Date.now() - jours * 24 * 3600 * 1000).toISOString() : null;
const cibles = [];
for (const [canon, e] of elements()) {
  if (cheminSeul && canon !== cheminSeul) continue;
  if (categorie) {
    const cat = categories.categorieDe(e.table);
    if ((categories.ALIAS[categorie] || categorie) !== cat) continue;
  }
  if (limite) {
    const d = dateDe(canon, e.fichiers);
    if (!d || d >= limite) continue;
  }
  cibles.push({ canon, ...e });
}

for (const c of cibles) console.log(`${appliquer ? 'retiré' : 'à retirer'} : ${c.canon}${c.fichiers.size > 1 ? ` (+${c.fichiers.size - 1})` : ''}`);
console.log(`${cibles.length} élément(s)${appliquer ? ' retiré(s)' : ' — rien n’est changé sans --appliquer'}`);
if (!appliquer || !cibles.length) process.exit(0);

const le = new Date().toISOString();
fs.mkdirSync(path.join(clone, 'tombes'), { recursive: true });
for (const c of cibles) {
  for (const f of c.fichiers) fs.rmSync(path.join(clone, f), { force: true });
  fs.writeFileSync(path.join(clone, 'tombes', `${sha(c.canon)}.json`),
    `${JSON.stringify({ chemin: c.canon, le, raison: cheminSeul ? 'purge' : `retention:${categorie}${jours ? `:${jours}j` : ''}` }, null, 2)}\n`);
}
git('add', '-A');
git('commit', '-q', '-m', cheminSeul ? `purge ${cheminSeul}` : `retention ${categorie}${jours ? ` ${jours}d` : ''}: ${cibles.length} item(s)`);
console.log(`commité. Envoi : git -C ${clone} push`);
