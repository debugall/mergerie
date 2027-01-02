'use strict';
/* LA BASE, PRÊTE À SERVIR. `require('../db')` rend la connexion SQLite, schéma créé et migrations
   jouées — comme l'ancien db.js d'une seule pièce, dont ceci est la table des matières.

   L'ORDRE EST LE SENS : chaque tranche de `schema/` est un morceau contigu de l'ancien fichier,
   jouée à la même place. Une migration lit ce que les tranches précédentes ont créé ; la
   réparation passe avant tout, la file d'export en dernier, et `npm run check` vérifie qu'un
   `ALTER` suit toujours le `CREATE` de sa table dans cet ordre. Une nouvelle table se crée dans la
   tranche de son domaine ; une colonne ajoutée à une table existante va dans la tranche qui a
   créé la table, ou dans une tranche ULTÉRIEURE — jamais avant. */
const db = require('./connexion');

require('./reparation');

const TRANCHES = [
  '01-noyau',
  '02-migrations-noyau',
  '03-jira-usage-make',
  '04-sessions',
  '05-passes-pieces',
  '06-depots-reviews-git',
  '07-verification',
  '08-liens',
  '09-notes',
  '10-config-git',
  '12-agents',
  '13-local-config',
  '14-identite',
  '15-local-state',
  '16-slug',
  '16a-retouches',
  '17-store',
  '18-plugins',
  '19-periode',
  '20-croisements',
  '21-tests-touches',
  '22-dependances',
  '23-empilees',
  '24-registre',
  '25-reprise',
  '26-equipe',
  '27-plans-verif',
  '28-coffre',
  '29-recurrences',
  '30-jira-plan',
  '31-pipelines',
  '32-sem',
  '33-branche-session',
  '34-chantiers',
  '35-rejets-constats',
  '36-depart-sessions',
  '37-attentes',
  '38-duree-review',
  '39-pipelines-experimental',
  '40-tags-vus',
  '41-demande-session',
  '42-fil-session',
  '43-nouvelles-mr',
  '44-equipe',
  '45-mesures',
  '46-pipelines-disponibles',
  '47-chantier-fichiers', '48-plan-depots-locaux', '49-plan-points', '50-notes-agents', '51-epreuve', '52-criteres',
  '53-mesures-appel',
  '54-relecture-constats',
  '55-habitudes',
  '56-regles-mesure',
  '57-gravites-equipe',
];
for (const nom of TRANCHES) require(`./schema/${nom}`);
require('./schema/17-store').poserDeclencheursTardifs();
require('./memoire-requetes').memoriserRequetes(db);
const { DEFAULT_PROMPT_REVIEW, DEFAULT_PROMPT_EXPLAIN } = require('./schema/10-config-git');


// Au démarrage : tout job resté "running" a été coupé -> interrupted.
// Ce que ces jobs PORTAIENT (sessions, vérifications) est remis debout par
// `reconcilierTravauxCoupes`, appelée par le serveur une fois la langue posée.
const DEMARRAGE = new Date().toISOString();   // l'horodatage de CE démarrage : ce qu'il a coupé le porte
db.prepare(`UPDATE job SET status = 'interrupted', finished_at = ?
            WHERE status IN ('running', 'queued')`).run(DEMARRAGE);

/* REMETTRE DEBOUT CE QUE L'ARRÊT A COUPÉ EN PLEIN VOL.
 *
 * Un job resté « running » n'existe plus : le processus est mort avec le serveur, et on vient
 * de le marquer `interrupted`. Mais le job n'était que le porteur — la SESSION, la tâche hors
 * dépôt ou la vérification qu'il faisait tourner, elles, restaient « running » pour toujours.
 * Or l'écran n'offre « Relancer » que sur `new`, `error`, `committed` ou `pushed` : une session
 * figée à « en cours » n'avait plus aucun bouton, ni pour repartir, ni pour s'arrêter — le job
 * à arrêter n'existait plus. L'outil se bloquait tout seul en s'arrêtant au mauvais moment.
 *
 * On les repose en `error`, avec la RAISON écrite noir sur blanc : « error » est un état d'où
 * l'on peut repartir, et le message évite de croire que l'IA a échoué alors que c'est le
 * serveur qui s'est arrêté. Ce qui avait déjà abouti n'est pas touché — les statuts par projet
 * (`committed`, `pushed`) portent le travail réellement fait.
 *
 * Appelée par le serveur APRÈS `i18n.setLang`, sinon le message sortirait toujours en français.
 * Renvoie ce qui a été repris, pour que le démarrage puisse le dire. */
/* UN SUIVI COUPÉ REVIENT DANS SON BROUILLON. Envoyer un suivi vide le brouillon (le texte part avec le job) : coupé
   par l'arrêt, son texte n'était plus nulle part sur la carte, et « Relancer » y reposait la question de DÉPART. On le
   remet en brouillon — question libre, session (codage ou exploration), hors dépôt —, prêt à renvoyer, sans écraser
   un brouillon écrit depuis. Seuls les jobs coupés par CE démarrage : un vieux suivi coupé ne ressuscite pas. */
const TABLE_DU_SUIVI = { ask: 'question', task: 'task', local: 'local_task' };
/* Où vit le brouillon d'un suivi, d'après l'intention mémorisée de son job (`job.retry`) : la session, ou ses projets
   / dossiers quand il les visait (`targetIds`, `dirIds` — comme `envoyerSuiviCible`). Rien pour ce qui n'est pas un
   suivi. Sert aussi à `solderSuiviRejoue`, qu'appelle `retryJob`. */
function brouillonsDuSuivi(sp) {
  const table = sp && TABLE_DU_SUIVI[sp.fn];
  const texte = table && sp.opts && String(sp.opts.instruction || '').trim();
  if (!texte || sp.opts.apresMerge) return { texte: '', cibles: [] };
  const sous = sp.fn === 'task' ? ['task_target', sp.opts.targetIds] : sp.fn === 'local' ? ['local_task_dir', sp.opts.dirIds] : [null, null];
  const cibles = Array.isArray(sous[1]) && sous[1].length ? sous[1].map((id) => ({ table: sous[0], id })) : [{ table, id: sp.taskId }];
  return { texte, cibles };
}
// Un suivi rejoué depuis le journal : le brouillon que l'arrêt lui avait rendu part avec lui (s'il n'a pas changé depuis).
function solderSuiviRejoue(sp) {
  const { texte, cibles } = brouillonsDuSuivi(sp);
  for (const c of cibles) {
    try { db.prepare(`UPDATE ${c.table} SET followup_draft = NULL, followup_auto = 0 WHERE id = ? AND followup_draft = ?`).run(c.id, texte); }
    catch { /* colonne absente : rien à solder */ }
  }
}
function rendreSuivisCoupes() {
  let n = 0;
  let coupes = [];
  try { coupes = db.prepare("SELECT retry FROM job WHERE status = 'interrupted' AND finished_at = ? AND retry IS NOT NULL").all(DEMARRAGE); }
  catch { return 0; }
  for (const { retry } of coupes) {
    let sp; try { sp = JSON.parse(retry); } catch { continue; }
    const { texte, cibles } = brouillonsDuSuivi(sp);
    for (const c of cibles) {
      try {
        n += db.prepare(`UPDATE ${c.table} SET followup_draft = ? WHERE id = ? AND COALESCE(followup_draft, '') = ''`).run(texte, c.id).changes;
      } catch { /* table d'une très vieille base : rien à rendre */ }
    }
  }
  return n;
}
function reconcilierTravauxCoupes(raison, raisonQuestion = raison) {
  const maintenant = new Date().toISOString();
  const compte = { sessions: 0, projets: 0, horsDepot: 0, questions: 0, verifications: 0 };
  const maj = (sql, ...args) => { try { return db.prepare(sql).run(...args).changes; } catch { return 0; } };
  compte.sessions = maj(`UPDATE task SET status = 'error', last_error = ?, updated_at = ?
                         WHERE status = 'running'`, raison, maintenant);
  compte.projets = maj(`UPDATE task_target SET status = 'error', last_error = ?, updated_at = ?
                        WHERE status = 'running'`, raison, maintenant);
  compte.horsDepot = maj(`UPDATE local_task SET status = 'error', last_error = ?, updated_at = ?
                          WHERE status = 'running'`, raison, maintenant);
  // Ses dossiers, comme les projets d'une session : celui qui tournait n'a pas fini.
  maj(`UPDATE local_task_dir SET status = 'error', last_error = ?, updated_at = ? WHERE status = 'running'`, raison, maintenant);
  // La question libre, oubliée jusqu'ici : coupée, elle restait « en cours… » pour toujours.
  compte.questions = maj(`UPDATE question SET status = 'error', last_error = ?, updated_at = ?
                          WHERE status = 'running'`, raisonQuestion, maintenant);
  /* Une vérification coupée — ou restée en file : la file ne survit pas à l'arrêt — n'a pas de verdict : `verify_error` est ce que pose déjà `jobs.js`
     quand son exécution échoue, et c'est lui qui rend la relance possible. */
  compte.verifications = maj(`UPDATE verification SET status = 'error', verdict = 'verify_error',
                              finished_at = ? WHERE status IN ('queued', 'running')`, maintenant);
  /* Une boucle de convergence coupée resterait « en cours » pour toujours (le cockpit montrerait une review
     qui ne tourne plus) : arrêtée, sa phase gardée — on voit à quelle étape elle s'est arrêtée. */
  maj(`UPDATE convergence_run SET status = 'stopped', message = ?, finished_at = ? WHERE status = 'running'`, raison, maintenant);
  /* Une épreuve du vérificateur coupée — ou restée en file — n'a pas de chiffre : en erreur, ses cassures non jouées
     en `skipped`. Le worktree resté sur le disque part avec `gcWorktrees` ; une note de remise « in place » est reprise
     par `epreuve.reprendreRemises` au démarrage. */
  compte.epreuves = maj(`UPDATE verifier_probe SET status = 'error', error = 'interrupted', finished_at = ?
                         WHERE status IN ('queued', 'running')`, maintenant);
  maj(`UPDATE verifier_probe_item SET outcome = 'skipped' WHERE outcome = 'pending'`);
  compte.suivis = rendreSuivisCoupes();
  return compte;
}

/* UN NUMÉRO DE MERGE REQUEST EST UN ENTIER — et la base le garantit désormais à chaque
   démarrage. Les colonnes sont `INTEGER` mais pas `STRICT` : SQLite y acceptait un TEXTE, et un
   `iid` reçu par le dépôt partagé (`7<img onerror=…>`) finissait rendu tel quel à l'écran. L'import
   refuse maintenant ces documents ; ceci nettoie ce qu'une version d'avant aurait déjà accepté.
   `OR IGNORE` : deux lignes ramenées au même numéro violeraient l'unicité (dépôt, numéro) — la
   seconde garde alors sa valeur, et le rendu échappé la neutralise. */
for (const [table, col] of [['mr', 'iid'], ['task_target', 'mr_iid'], ['task_target', 'existing_mr_iid'], ['task', 'mr_iid']]) {
  try {
    db.exec(`UPDATE OR IGNORE ${table} SET ${col} = CAST(${col} AS INTEGER)
             WHERE ${col} IS NOT NULL AND typeof(${col}) <> 'integer'`);
  } catch { /* colonne absente d'une très vieille base : rien à normaliser */ }
}

module.exports = db;
module.exports.reconcilierTravauxCoupes = reconcilierTravauxCoupes;
module.exports.DEMARRAGE = DEMARRAGE;
module.exports.solderSuiviRejoue = solderSuiviRejoue;
module.exports.DEFAULTS = {
  DEFAULT_PROMPT_REVIEW, DEFAULT_PROMPT_EXPLAIN,
};
