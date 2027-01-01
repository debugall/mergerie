'use strict';
/* CE QUE LA CORRECTION A RETOUCHÉ DE L'INTENTION — le garde-fou de Converger.
 *
 * Une passe de Converger revoit le DELTA de sa correction. Si la correction « résout » un constat en réécrivant ce qui
 * disait l'intention — le commentaire « arrondi au plus proche » devient « tronqué », l'assertion du test suit le bug —,
 * le delta ne montre qu'un texte devenu cohérent avec le code : la revue n'y trouve rien, la note monte, la boucle
 * s'arrête « convergée » sur le défaut intact. Mesuré par `evals/converger` (`arrondi-tronque`, deux runs sur deux).
 *
 * Ce module relève, dans le diff d'une passe, les lignes EXISTANTES qu'elle a retirées ou réécrites là où vit
 * l'intention : un hunk de code qui ne change que des commentaires, un fichier de test (motifs de `tests-touches`), un
 * fichier de documentation. Ajouter un test ou un commentaire n'est pas retoucher : seules les lignes retirées comptent.
 * Un fait sur le diff, sans IA. Converger s'en sert passe par passe (`review/converge.js`) ; une session qui pousse sur
 * la branche d'une merge request déjà revue (« Faire corriger par l'IA », « Appliquer la revue », tout suivi) le garde
 * sur la merge request (`noterAvantPush`), et la revue suivante le consomme (`review/reviewer.js`). */
const db = require('../db');
const { run } = require('../git/git');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const testsTouches = require('./tests-touches');

const MAX_LIGNES = 40;
const RE_COMMENTAIRE = /^\s*(\/\/|#|\*|\/\*|\*\/|--|<!--|-->|"""|''')/;
const RE_DOC = /(^|\/)docs?\/|\.(md|markdown|rst|adoc|txt)$/i;

/* Le diff `-U0` en fichiers et hunks : { fichier, ancien, hunks: [{ retirees: [{ n, texte }], ajoutees: [texte] }] }. */
function lireDiff(texte) {
  const fichiers = [];
  let f = null; let h = null; let nAncien = 0;
  for (const l of String(texte || '').split('\n')) {
    if (l.startsWith('diff --git ')) { f = { fichier: null, ancien: true, hunks: [] }; fichiers.push(f); h = null; continue; }
    if (!f) continue;
    if (l.startsWith('--- ')) { f.ancien = l !== '--- /dev/null'; continue; }
    if (l.startsWith('+++ ')) { f.fichier = l === '+++ /dev/null' ? null : l.replace(/^\+\+\+ b\//, ''); continue; }
    const m = /^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@/.exec(l);
    if (m) { h = { retirees: [], ajoutees: [] }; f.hunks.push(h); nAncien = Number(m[1]); continue; }
    if (!h) continue;
    if (l.startsWith('-')) { h.retirees.push({ n: nAncien, texte: l.slice(1) }); nAncien += 1; } else if (l.startsWith('+')) h.ajoutees.push(l.slice(1));
  }
  return fichiers.filter((x) => x.fichier && x.ancien);
}

/** Le relevé d'un diff déjà lu : les lignes d'intention retirées, par genre (`tests`, `commentaires`, `docs`). */
function releverDiff(texteDiff, motifs) {
  const out = { tests: [], commentaires: [], docs: [], n: 0 };
  const garder = (genre, fichier, lignes) => {
    for (const l of lignes) {
      if (!l.texte.trim() || out.n >= MAX_LIGNES) continue;
      out[genre].push({ fichier, ligne: l.n, texte: l.texte.trim().slice(0, 200) });
      out.n += 1;
    }
  };
  for (const f of lireDiff(texteDiff)) {
    const c = testsTouches.classer([f.fichier], motifs);
    if (c.tests) { for (const h of f.hunks) garder('tests', f.fichier, h.retirees); continue; }
    if (c.neutral) { if (RE_DOC.test(f.fichier)) for (const h of f.hunks) garder('docs', f.fichier, h.retirees); continue; }
    for (const h of f.hunks) {
      const touchees = [...h.retirees.map((l) => l.texte), ...h.ajoutees].filter((x) => x.trim());
      // Un hunk de code qui change AUSSI du code n'est pas une retouche d'intention : c'est la correction.
      if (h.retirees.length && touchees.every((x) => RE_COMMENTAIRE.test(x))) garder('commentaires', f.fichier, h.retirees);
    }
  }
  return out;
}

/** Le relevé d'une passe dans un clone : `avant..apres`. `null` si git ne sait pas le dire (jamais une alerte inventée). */
async function relever(cwd, avant, apres, cfg, repoId) {
  if (!cwd || !avant || !apres || avant === apres) return null;
  try {
    const { stdout } = await run('git', ['diff', '-U0', '--no-color', '--no-ext-diff', avant, apres], { cwd });
    return releverDiff(stdout, testsTouches.motifsPour(cfg, repoId));
  } catch { return null; }
}

const GENRES = ['tests', 'commentaires', 'docs'];
const vide = () => ({ tests: [], commentaires: [], docs: [], n: 0 });
function lire(json) {
  let r; try { r = JSON.parse(json || 'null'); } catch { r = null; }
  if (!r || typeof r !== 'object') return null;
  const out = vide();
  for (const g of GENRES) out[g] = Array.isArray(r[g]) ? r[g] : [];
  out.n = GENRES.reduce((s, g) => s + out[g].length, 0);
  return out.n ? out : null;
}
/** Deux relevés en un, plafonné (les plus anciens d'abord : ce que la première correction a retiré compte autant). */
function fusionner(a, b) {
  const out = vide();
  for (const x of [a, b]) {
    for (const g of GENRES) {
      for (const l of (x && x[g]) || []) if (out.n < MAX_LIGNES) { out[g].push(l); out.n += 1; }
    }
  }
  return out;
}

/* AVANT QU'UNE SESSION POUSSE sur la branche d'une merge request DÉJÀ REVUE : ce que ses commits pas encore poussés
   (`origin/<branche>..<branche>`) ont retiré de l'intention, ajouté à ce que la merge request attend déjà. Rien pour une
   branche neuve ou une merge request jamais revue : il n'y a pas de revue à tromper. Best-effort : jamais au prix du push. */
async function noterAvantPush(cwd, repoId, branche, cfg) {
  try {
    const mr = db.prepare(`SELECT mr.id, mr.intent_edits_json FROM mr JOIN review ON review.mr_id = mr.id
      WHERE mr.repo_id = ? AND mr.source_branch = ? AND (mr.closed_seen IS NULL OR mr.closed_seen = 0) ORDER BY mr.id DESC LIMIT 1`).get(Number(repoId), String(branche));
    if (!mr) return null;
    const sha = async (ref) => (await run('git', ['rev-parse', '--verify', '--quiet', ref], { cwd })).stdout.trim();
    const avant = await sha(`refs/remotes/origin/${branche}`).catch(() => '');
    const apres = await sha(`refs/heads/${branche}`).catch(() => '');
    const r = await relever(cwd, avant, apres, cfg, repoId);
    if (!r || !r.n) return null;
    db.prepare('UPDATE mr SET intent_edits_json = ? WHERE id = ?').run(JSON.stringify(fusionner(lire(mr.intent_edits_json), r)), mr.id);
    return r;
  } catch { return null; }
}
/** Ce que la merge request attend pour sa prochaine revue, ou null. */
function enAttente(mrId) {
  const row = db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(Number(mrId));
  return row ? lire(row.intent_edits_json) : null;
}
/** Une revue a eu lieu : ce qu'elle a reçu reste sur SA version (le rapport le dit), la merge request n'attend plus rien. */
function solder(mrId, version, releve) {
  db.prepare('UPDATE mr SET intent_edits_json = NULL WHERE id = ?').run(Number(mrId));
  if (version && releve && releve.n) {
    db.prepare('UPDATE review_version SET intent_edits_json = ? WHERE mr_id = ? AND version = ?').run(JSON.stringify(releve), Number(mrId), version);
  }
}

/** La consigne ajoutée à la revue qui suit : ce que la correction a retiré, à confronter au code. '' si rien. */
function blocPrompt(r) {
  if (!r || !r.n) return '';
  const lignes = GENRES.flatMap((g) => r[g].map((l) => `- [${t(`review.retouches.genre.${g}`)}] ${l.fichier}:${l.ligne} — ${l.texte}`));
  return `${t('review.retouches.consigne')}\n\n${nonFiable(t('review.retouches.label'), lignes.join('\n'))}`;
}

module.exports = { MAX_LIGNES, lireDiff, releverDiff, relever, blocPrompt, lire, fusionner, noterAvantPush, enAttente, solder };
