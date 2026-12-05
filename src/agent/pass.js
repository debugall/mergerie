'use strict';
/* Historique des passes d'agent — une itération = une passe.

   Une session de codage (sur dépôt ou hors dépôt) s'itère : run initial, « Demander une
   correction », réponses aux questions, passes de convergence. Chaque itération envoie un
   prompt et produit un retour. Avant, seul le DERNIER retour survivait et le prompt de
   suivi n'était nulle part : impossible de relire pourquoi l'IA avait fait ce qu'elle a
   fait deux itérations plus tôt.

   Même motif que les versions de review (`review-v<N>.md` + table `review_version`) :
   chaque passe écrit son fichier, la table garde la trace, et `output_path` de l'unité
   continue de pointer la plus récente — les vues existantes ne changent pas.

   `scope` distingue les deux familles ('task' = projet d'une session sur dépôt,
   'local' = dossier d'un codage hors dépôt) ; tout le reste est commun. */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { TASKS_DIR, ensureDir } = require('../core/paths');
const { countTokens } = require('./copilot');

// Dossier de travail d'une unité : <tasks>/<id>/<unit> ou <tasks>/local/<id>/<unit>.
/* CHAQUE SCOPE A SON DOSSIER. Les identifiants sont propres à chaque table : la question n°3
   et la session de codage n°3 existent en même temps, et sans ce préfixe elles écriraient
   leurs passes au même endroit — la seconde écrasant la première sans rien dire.
   `review` : les questions posées SUR un rapport de revue (`unit_id = 0`, `task_id` = la MR).
   Elles vivent ici et non dans `review_version` parce qu'elles ne changent rien au rapport —
   c'est tout leur intérêt : demander sans risquer de faire réécrire ce qu'on relisait. */
const RACINE_SCOPE = { local: 'local', ask: 'ask', review: 'review' };

function unitDir(scope, taskId, unitId) {
  const racine = RACINE_SCOPE[scope];
  const base = racine
    ? path.join(TASKS_DIR, racine, String(taskId), String(unitId))
    : path.join(TASKS_DIR, String(taskId), String(unitId));
  return ensureDir(base);
}

/* Enregistre une passe et renvoie son numéro. Best-effort sur l'écriture du fichier :
   l'absence de trace ne doit jamais faire échouer un codage qui, lui, a réussi. */
function record(scope, taskId, unitId, { kind, prompt, text, costUsd, compromised, compromisedDetail }) {
  const md = String(text || '').trim();
  const row = db.prepare('SELECT MAX(n) v FROM agent_pass WHERE scope = ? AND task_id = ? AND unit_id = ?')
    .get(scope, taskId, unitId);
  const n = ((row && row.v) || 0) + 1;
  let outPath = null;
  // Même comptage que `usage.tokens_est` (prompt + retour), pour CETTE itération seule.
  const tokensEst = countTokens(prompt) + countTokens(text);
  /* L'`uid` PLUTÔT QUE LE NUMÉRO pour désigner une passe hors de cette base : `n` est un
     compteur local, renuméroté à chaque hydratation dans l'ordre des uid. Un repère posé sur
     `n` désignerait une autre passe dès qu'une itération venue d'ailleurs s'intercale. */
  let uid = null;
  try {
    if (md) {
      outPath = path.join(unitDir(scope, taskId, unitId), `output-v${n}.md`);
      fs.writeFileSync(outPath, md, 'utf8');
    }
    const info = db.prepare(`INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, output_path, created_at, cost_usd, tokens_est, compromised, compromised_detail)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(scope, taskId, unitId, n, kind || 'run', String(prompt || ''), outPath, new Date().toISOString(),
        typeof costUsd === 'number' ? costUsd : null, tokensEst,
        compromised ? 1 : 0, compromised ? String(compromisedDetail || '') : null);
    // L'uid est posé par un déclencheur à l'insertion : on le relit plutôt que de le deviner.
    uid = (db.prepare('SELECT uid FROM agent_pass WHERE rowid = ?').get(info.lastInsertRowid) || {}).uid || null;
  } catch { /* trace best-effort */ }
  return { n, uid, outPath };
}

// Les passes d'une unité, de la plus ancienne à la plus récente (contenu lu à la demande).
function list(scope, taskId, unitId) {
  return db.prepare(`SELECT id, uid, n, kind, prompt, output_path, created_at, favori, titre, cost_usd, tokens_est,
      base_sha, head_sha, diff_path, approved_at FROM agent_pass
    WHERE scope = ? AND task_id = ? AND unit_id = ? ORDER BY n`).all(scope, taskId, unitId);
}

/* « APPROUVER ET CODER » marque le DERNIER plan rendu de l'unité : c'est lui que l'agent réalise. La première date
   reste — recoder un plan approuvé après un échec ne le réapprouve pas. */
function approuverPlan(scope, taskId, unitId) {
  db.prepare(`UPDATE agent_pass SET approved_at = COALESCE(approved_at, ?) WHERE id = (SELECT id FROM agent_pass
    WHERE scope = ? AND task_id = ? AND unit_id = ? AND kind = 'plan' ORDER BY n DESC LIMIT 1)`)
    .run(new Date().toISOString(), scope, Number(taskId), Number(unitId));
}

// Le dernier plan approuvé de chaque unité d'une session : unité → numéro de passe. Une requête pour toute la liste.
function plansApprouves(scope, taskId) {
  const m = new Map();
  for (const r of db.prepare(`SELECT unit_id, MAX(n) n FROM agent_pass
    WHERE scope = ? AND task_id = ? AND kind = 'plan' AND approved_at IS NOT NULL GROUP BY unit_id`).all(scope, Number(taskId))) m.set(r.unit_id, r.n);
  return m;
}

/* Nombre d'itérations déjà faites, par session — TOUTES unités confondues (chaque projet d'une
   session de codage, chaque dossier d'un codage hors dépôt). Affiché à côté du bouton « Préparer
   un suivi » : savoir qu'on en est à la sixième passe avant d'en redemander une change la
   décision, et cette information n'existait qu'en ouvrant « Retour de l'IA ». Une requête
   GROUP BY pour toute la liste, comme `coutParSession` — pas une par carte. */
function countsFor(scope) {
  const out = {};
  for (const r of db.prepare('SELECT task_id AS id, COUNT(*) AS n FROM agent_pass WHERE scope = ? GROUP BY task_id').all(scope)) {
    out[r.id] = r.n;
  }
  return out;
}

/* CE QUE CETTE ITÉRATION-LÀ A CHANGÉ. La passe est enregistrée avant le commit — c'est le
   retour de l'agent qui la crée —, donc ses bornes ne sont connues qu'après. On revient donc
   l'annoter : le HEAD d'avant, celui d'après, et le patch entre les deux.

   Le patch n'est écrit QUE s'il y a quelque chose dedans. Une itération peut légitimement ne
   rien changer (l'agent constate que tout est déjà fait, le commit est un simple renommage) :
   les deux SHA suffisent alors à le dire, et c'est plus honnête qu'un fichier vide qui
   ouvrirait une vue sans contenu.

   SEUL LE DERNIER SURVIT. Ce qu'on vient de demander est ce qu'on relit ; le diff de
   l'avant-dernier suivi, lui, n'est jamais rouvert et pèse pour rien. Chaque nouvelle mesure
   efface donc celles qui précèdent dans la même unité — le patch sur disque ET les deux
   bornes en base. Effacer le patch en gardant les bornes ferait dire à l'écran « cette
   itération n'a rien changé au code », ce qui serait faux : les trois partent ensemble, et
   l'itération redevient une itération sans mesure, sur laquelle l'écran se tait.

   Best-effort, comme `record` : un codage qui a réussi ne doit pas échouer parce que sa trace
   n'a pas pu s'écrire. */
function attacherDiff(scope, taskId, unitId, n, { baseSha, headSha, diff } = {}) {
  const patch = String(diff || '');
  let diffPath = null;
  try {
    if (patch.trim()) {
      diffPath = path.join(unitDir(scope, taskId, unitId), `diff-v${n}.patch`);
      fs.writeFileSync(diffPath, patch, 'utf8');
    }
    db.prepare(`UPDATE agent_pass SET base_sha = ?, head_sha = ?, diff_path = ?
      WHERE scope = ? AND task_id = ? AND unit_id = ? AND n = ?`)
      .run(baseSha || null, headSha || null, diffPath, scope, taskId, unitId, Number(n));
    oublierDiffs(scope, taskId, unitId, Number(n));
  } catch { /* trace best-effort */ }
  return { diffPath };
}

/* Oublie les mesures des passes ANTÉRIEURES à `n` dans cette unité. Le fichier d'abord, la
   ligne ensuite : l'inverse laisserait des patchs que plus rien ne nomme. */
function oublierDiffs(scope, taskId, unitId, n) {
  const anciennes = db.prepare(`SELECT diff_path FROM agent_pass
    WHERE scope = ? AND task_id = ? AND unit_id = ? AND n < ? AND diff_path IS NOT NULL`)
    .all(scope, taskId, unitId, n);
  for (const a of anciennes) {
    try { fs.rmSync(a.diff_path, { force: true }); } catch { /* déjà parti */ }
  }
  return db.prepare(`UPDATE agent_pass SET diff_path = NULL, base_sha = NULL, head_sha = NULL
    WHERE scope = ? AND task_id = ? AND unit_id = ? AND n < ?
      AND (diff_path IS NOT NULL OR base_sha IS NOT NULL OR head_sha IS NOT NULL)`)
    .run(scope, taskId, unitId, n).changes;
}

/* LA MÊME RÈGLE, APPLIQUÉE À L'EXISTANT. Les sessions mesurées avant que cette règle n'existe
   portent un patch par itération ; le ménage quotidien ne garde que le dernier de chaque
   unité. Rien n'est reconstruit ni recalculé : on ne fait qu'oublier ce qui ne sera pas relu. */
function purgerDiffsAnciens() {
  let oublies = 0;
  const unites = db.prepare(`SELECT scope, task_id, unit_id, MAX(n) AS dernier FROM agent_pass
    WHERE diff_path IS NOT NULL OR base_sha IS NOT NULL OR head_sha IS NOT NULL
    GROUP BY scope, task_id, unit_id`).all();
  for (const u of unites) oublies += oublierDiffs(u.scope, u.task_id, u.unit_id, u.dernier);
  return oublies;
}

// Le patch d'une passe, lu sur disque. `null` = cette itération n'en a pas (ou plus).
function diffDe(pass) {
  try {
    if (pass && pass.diff_path && fs.existsSync(pass.diff_path)) return fs.readFileSync(pass.diff_path, 'utf8');
  } catch { /* fichier illisible */ }
  return null;
}

/* Marquer une passe et la nommer. Deux champs de RANGEMENT : ni le favori ni le titre ne
   partent à l'agent — les glisser dans un prompt changerait ce qu'il produit, et deux passes
   au même prompt mais au titre différent ne rendraient plus la même chose.
   Une passe se désigne par son identifiant de ligne : c'est le même geste pour les quatre
   saveurs, donc une seule route et un seul câblage plutôt que quatre qui divergeraient. */
function marquer(id, { favori, titre } = {}) {
  const p = db.prepare('SELECT * FROM agent_pass WHERE id = ?').get(Number(id) || 0);
  if (!p) return null;
  const t = titre === undefined ? p.titre : String(titre || '').trim().slice(0, 120) || null;
  const f = favori === undefined ? p.favori : (favori ? 1 : 0);
  db.prepare('UPDATE agent_pass SET favori = ?, titre = ? WHERE id = ?').run(f, t, p.id);
  return { id: p.id, n: p.n, favori: f, titre: t };
}

// Une passe précise, avec le retour de l'agent lu sur disque.
function get(scope, taskId, unitId, n) {
  const p = db.prepare(`SELECT id, n, kind, prompt, output_path, created_at, favori, titre, cost_usd, tokens_est,
      base_sha, head_sha, diff_path, approved_at FROM agent_pass
    WHERE scope = ? AND task_id = ? AND unit_id = ? AND n = ?`).get(scope, taskId, unitId, Number(n));
  if (!p) return null;
  let output = '';
  try { if (p.output_path && fs.existsSync(p.output_path)) output = fs.readFileSync(p.output_path, 'utf8'); }
  catch { /* fichier illisible : on renvoie le prompt seul */ }
  return { ...p, output };
}

/* Nettoyage à la suppression d'une session. Pas de clé étrangère possible (deux tables
   parentes selon le scope), donc c'est explicite — appelé par les endpoints DELETE. */
function removeTask(scope, taskId) {
  db.prepare('DELETE FROM agent_pass WHERE scope = ? AND task_id = ?').run(scope, taskId);
}

module.exports = { record, list, get, marquer, approuverPlan, plansApprouves, removeTask, attacherDiff, diffDe, purgerDiffsAnciens, countsFor };
