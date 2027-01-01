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
 * Sans détection des renommages (`--no-renames`) : un test déplacé hors de l'arbre des tests, assertion changée au
 * passage, se lit comme le test supprimé — relevé — plus un fichier neuf.
 * Un fait sur le diff, sans IA. Converger s'en sert passe par passe (`review/converge.js`) ; une session qui pousse sur
 * la branche d'une merge request déjà revue (« Faire corriger par l'IA », « Appliquer la revue », tout suivi) le garde
 * sur la merge request (`noterAvantPush`), et la revue suivante le consomme (`review/reviewer.js`). */
const db = require('../db');
const crypto = require('node:crypto');
const etat = require('../data/retouches-etat');
const { run } = require('../git/git');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const testsTouches = require('./tests-touches');

const MAX_LIGNES = 40;
const RE_COMMENTAIRE = /^\s*(\/\/|#|\*|\/\*|\*\/|--|<!--|-->|"""|''')/;
const RE_DOC = /(^|\/)docs?\/|\.(md|markdown|rst|adoc|txt)$/i;

/* Un chemin d'en-tête (`a/x`, `b/x`, ou entre guillemets avec des échappements octaux si git l'a cité). */
function chemin(brut, prefixe) {
  // git termine par une tabulation l'en-tête d'un chemin à espaces non cité ; une vraie tabulation, elle, est toujours citée.
  let p = String(brut || '').replace(/\t$/, '');
  if (p === '/dev/null') return null;
  if (p.startsWith('"') && p.endsWith('"')) {
    const octets = [];
    const corps = p.slice(1, -1);
    for (let i = 0; i < corps.length; i += 1) {
      if (corps[i] === '\\' && /[0-7]{3}/.test(corps.slice(i + 1, i + 4))) { octets.push(parseInt(corps.slice(i + 1, i + 4), 8)); i += 3; }
      else if (corps[i] === '\\' && i + 1 < corps.length) { octets.push(corps.charCodeAt(i + 1)); i += 1; }
      else octets.push(...Buffer.from(corps[i], 'utf8'));
    }
    p = Buffer.from(octets).toString('utf8');
  }
  return p.startsWith(prefixe) ? p.slice(prefixe.length) : p;
}

/* Le diff `-U0` en fichiers et hunks : { fichier, ancien, hunks: [{ retirees: [{ n, texte }], ajoutees: [texte] }] }.
   Les lignes d'un hunk se comptent d'après son en-tête `@@ -a,b +c,d @@` : une ligne retirée qui commence par `-- `
   (un commentaire SQL) ou ajoutée par `++ ` reste du contenu, jamais un en-tête de fichier. Un fichier SUPPRIMÉ garde son
   ancien chemin : un test ou une doc effacé en entier est bien une intention retirée. Seul un fichier neuf est écarté. */
function lireDiff(texte) {
  const fichiers = [];
  let f = null; let h = null; let nAncien = 0; let resteAncien = 0; let resteNouveau = 0;
  for (const l of String(texte || '').split('\n')) {
    if (h && (resteAncien > 0 || resteNouveau > 0)) {
      if (l.startsWith('-') && resteAncien > 0) { h.retirees.push({ n: nAncien, texte: l.slice(1) }); nAncien += 1; resteAncien -= 1; continue; }
      if (l.startsWith('+') && resteNouveau > 0) { h.ajoutees.push(l.slice(1)); resteNouveau -= 1; continue; }
      if (l.startsWith('\\')) continue;   // « \ No newline at end of file »
      resteAncien = 0; resteNouveau = 0;   // diff tronqué : on cesse de compter, la ligne est relue comme en-tête
    }
    if (l.startsWith('\\')) continue;
    if (l.startsWith('diff --git ')) { f = { fichier: null, ancienChemin: null, ancien: true, hunks: [] }; fichiers.push(f); h = null; continue; }
    if (!f) continue;
    if (!f.hunks.length && l.startsWith('--- ')) { f.ancienChemin = chemin(l.slice(4), 'a/'); f.ancien = f.ancienChemin != null; continue; }
    if (!f.hunks.length && l.startsWith('+++ ')) { f.fichier = chemin(l.slice(4), 'b/'); continue; }
    const m = /^@@ -(\d+)(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(l);
    if (m) {
      h = { retirees: [], ajoutees: [] }; f.hunks.push(h); nAncien = Number(m[1]);
      resteAncien = m[2] == null ? 1 : Number(m[2]); resteNouveau = m[3] == null ? 1 : Number(m[3]);
    }
  }
  return fichiers.filter((x) => x.ancien).map((x) => ({ ...x, fichier: x.fichier || x.ancienChemin })).filter((x) => x.fichier);
}

/** Le relevé d'un diff déjà lu : les lignes d'intention retirées, par genre (`tests`, `commentaires`, `docs`). */
function releverDiff(texteDiff, motifs) {
  const out = { tests: [], commentaires: [], docs: [], n: 0 };
  const garder = (genre, fichier, lignes) => {
    for (const l of lignes) {
      if (!l.texte.trim()) continue;
      if (out.n >= MAX_LIGNES) { out.tronque = true; continue; }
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
    const { stdout } = await run('git', ['-c', 'core.quotePath=false', 'diff', '-U0', '--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/', '--no-renames', avant, apres], { cwd });
    return releverDiff(stdout, testsTouches.motifsPour(cfg, repoId));
  } catch { return null; }
}

const GENRES = ['tests', 'commentaires', 'docs'];
const vide = () => ({ tests: [], commentaires: [], docs: [], n: 0 });
/** Les lignes en attente d'un état (`data/retouches-etat.js` : lignes datées, solde), ou null s'il n'y en a pas. */
function lire(json) {
  const e = etat.normaliser(json);
  if (!e || !e.n) return null;
  const out = vide();
  for (const g of GENRES) out[g] = e[g];
  out.n = e.n;
  if (e.tronque) out.tronque = true;
  return out;
}
/** Deux relevés en un, plafonné (les plus anciens d'abord : ce que la première correction a retiré compte autant). */
function fusionner(a, b) {
  const out = vide();
  const vus = new Set();   // une même ligne relevée deux fois (Converger en session commune : la passe ET le push)
  for (const x of [a, b]) {
    for (const g of GENRES) {
      for (const l of (x && x[g]) || []) {
        const cle = `${g}\u0000${l.fichier}\u0000${l.ligne}\u0000${l.texte}`;
        if (vus.has(cle)) continue;
        if (out.n >= MAX_LIGNES) { out.tronque = true; continue; }
        vus.add(cle); out[g].push(l); out.n += 1;
      }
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
    const at = new Date().toISOString();
    const date = { soldees: [], tronque: r.tronque ? crypto.randomBytes(8).toString('hex') : null };
    /* UNE LIGNE DÉJÀ EN ATTENTE (même fichier, numéro et texte) est REMPLACÉE par son nouveau relevé, pas ajoutée : un
       push refusé puis relancé relit le même `origin/<branche>..<branche>`, et la date neuve en faisait une autre ligne —
       quelques relances remplissaient le plafond et écartaient les lignes vraiment nouvelles. Pas ignorée non plus : une
       revue lancée entre le refus et la relance a reçu l'ancienne ligne en lisant une branche où elle n'était pas encore
       retirée ; en la soldant, elle aurait effacé un retrait qu'aucune revue n'a lu avec son code. Redatée, la ligne a une
       autre identité, que cette revue ne solde pas. L'état est relu APRÈS les appels à git, et réécrit dans la même
       étape synchrone : un solde posé entre-temps n'est pas écrasé. */
    const sansDate = (l) => `${l.fichier}\u0000${l.ligne}\u0000${l.texte}`;
    for (const g of GENRES) date[g] = r[g].map((l) => ({ ...l, at }));
    const courant = (db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(mr.id) || {}).intent_edits_json;
    const attente = etat.normaliser(courant);
    if (attente) {
      for (const g of GENRES) {
        const neuves = new Set(date[g].map(sansDate));
        attente[g] = attente[g].filter((l) => !neuves.has(sansDate(l)));
      }
    }
    db.prepare('UPDATE mr SET intent_edits_json = ? WHERE id = ?').run(JSON.stringify(etat.fusionnerEtats(attente, date)), mr.id);
    return r;
  } catch { return null; }
}
/** Ce que la merge request attend pour sa prochaine revue, ou null. */
function enAttente(mrId) {
  const row = db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(Number(mrId));
  return row ? lire(row.intent_edits_json) : null;
}
/** Ce que la revue qui démarre doit recevoir : le relevé de l'appelant ET ce que la MR attend, sans doublon ; `brut` est
    la valeur lue, pour que `solder` n'efface que ce que la revue a vraiment reçu. */
function pourRevue(mrId, duCaller = null) {
  const row = db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(Number(mrId)) || {};
  const r = fusionner(lire(row.intent_edits_json), duCaller);
  return { releve: r.n ? r : null, lu: etat.clesLues(row.intent_edits_json) };
}
/** Une revue a eu lieu : ce qu'elle a reçu reste sur SA version (le rapport le dit). La merge request solde les lignes
    que la revue a LUES (`lu` : leurs clés, `data/retouches-etat.js`) : ce qu'un push a relevé pendant la revue reste
    pour la suivante, et le solde voyage avec la MR au lieu d'un effacement qu'un fichier partagé aurait défait. */
function solder(mrId, version, releve, lu = []) {
  const row = db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(Number(mrId));
  if (row && lu.length) {
    const e = etat.solderEtat(row.intent_edits_json, lu);
    db.prepare('UPDATE mr SET intent_edits_json = ? WHERE id = ?').run(e ? JSON.stringify(e) : null, Number(mrId));
  }
  if (version && releve && releve.n) {
    db.prepare('UPDATE review_version SET intent_edits_json = ? WHERE mr_id = ? AND version = ?').run(JSON.stringify(releve), Number(mrId), version);
  }
}

/** La consigne ajoutée à la revue qui suit : ce que la correction a retiré, à confronter au code. '' si rien. */
function blocPrompt(r) {
  if (!r || !r.n) return '';
  const lignes = GENRES.flatMap((g) => r[g].map((l) => `- [${t(`review.retouches.genre.${g}`)}] ${l.fichier}:${l.ligne} — ${l.texte}`));
  const suite = r.tronque ? `\n\n${t('review.retouches.tronque', { n: r.n })}` : '';
  return `${t('review.retouches.consigne')}${suite}\n\n${nonFiable(t('review.retouches.label'), lignes.join('\n'))}`;
}

module.exports = { MAX_LIGNES, lireDiff, releverDiff, relever, blocPrompt, lire, fusionner, noterAvantPush, enAttente, pourRevue, solder };
