'use strict';
/* La liste des sessions de codage et d’exploration, une fiche, et les sessions d’agent — ce que l’onglet AI Dev affiche avant qu’on ouvre quoi que ce soit.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { HORS_ASSISTANT } = require('../../data/origine-session');
const { app } = require('../app');
const db = require('../../db');
const i18n = require('../../core/i18n');
const { t } = i18n;
const { wrap, lienTicket } = require('../http');
const { getConfig } = require('../../data/config');
const agentpass = require('../../agent/pass');
const { auteurs, avecRangement, programmations, rangement } = require('../lib/partage');
const { piecesExposees } = require('../lib/pieces');
const { chapeauReponse, coutParSession, dureeParSession, taskById, taskContextRepos, taskTargets } = require('../lib/sessions');
const reprise = require('../../session/reprise');
const chaineVerif = require('../../jobs/chaine-verif');
const workflow = require('../../jobs/workflow');
const criteresFaits = require('../../session/criteres-faits');
const { jobEnCoursPour, approbationsEnFile } = require('../../jobs');
const identite = require('../../core/identite');
const chantiers = require('../../notes/chantiers');
const fil = require('../../session/fil');

/* LA REPRISE D'UNE SESSION DE COLLÈGUE, sur la liste : d'où vient une reprise (`resumed_from`), qui a
   repris celle-ci (`resumed_by`, calculé — la session d'origine n'est jamais modifiée), et par cible
   le bouton ou son motif d'absence (`reprise`), sans réseau : la forge est vérifiée à l'ouverture. */
function filiation(rows, parQui) {
  const reprises = reprise.reprisesDe(rows.map((r) => r.uid).filter(Boolean));
  const moi = identite.nom() || null;
  const parUid = new Map(rows.map((r) => [r.uid, r]));
  return (tache, cibles) => {
    const auteur = parQui.get(tache.id) || null;
    // Un plan déjà approuvé qui attend son tour n'est plus « à approuver » : la carte retire le bouton.
    const approuves = approbationsEnFile('task', tache.id);
    const parMoi = reprises.get(tache.uid) || [];
    const origine = reprise.origineDe(tache);
    if (origine && origine.id == null && parUid.has(tache.resumed_from_uid)) origine.id = parUid.get(tache.resumed_from_uid).id;
    return {
      resumed_from: origine ? { ...origine, author: origine.id != null ? (parQui.get(origine.id) || null) : null } : null,
      // Une reprise faite ICI n'a pas encore d'auteur dans le dépôt : c'est moi.
      resumed_by: parMoi.map((r) => ({ ...r, author: parQui.get(r.id) || moi })),
      targets: (cibles || []).map((tg) => ({
        ...tg,
        approbation_en_file: tg.status === 'planned' && approuves.has(tg.id),
        reprise: reprise.eligibilite(tache, tg, { auteur, moi }),
        resumed_by: parMoi.filter((r) => r.target_uid && r.target_uid === tg.uid).map((r) => ({ id: r.id, author: parQui.get(r.id) || moi, created_at: r.created_at })),
      })),
    };
  };
}

/* LES SESSIONS D'AGENT REPRENABLES. Le champ « reprendre une session » attendait un UUID
   qu'on allait extraire à la main de la commande de reprise : on ouvrait un terminal pour
   copier un identifiant depuis un écran qui l'avait déjà. On rend ici ce que l'outil connaît,
   nommé par ce qui l'a produit — un identifiant nu ne dit rien trois jours plus tard. */
app.get('/api/agent-sessions', wrap((req, res) => {
  const out = [];
  /* LES HANDLES VIENNENT DE `local_session` — ils n'appartiennent qu'à cette machine. La
     jointure se fait sur l'`uid` de l'unité, jamais sur son id entier : celui-ci change d'un
     poste à l'autre, et une session partagée par un collègue proposerait le handle d'une autre. */
  for (const r of db.prepare(`SELECT ls.session_key AS cle, ls.updated_at AS at, repo.project AS quoi,
      task.label AS libelle, task.prompt AS prompt
    FROM local_session ls JOIN task_target tt ON tt.uid = ls.ref
    JOIN task ON task.id = tt.task_id JOIN repo ON repo.id = tt.repo_id
    WHERE ls.scope = 'task_target' AND ls.session_key IS NOT NULL AND ls.session_key <> ''
    ORDER BY ls.updated_at DESC LIMIT 40`).all()) {
    out.push({ key: r.cle, when: r.at, label: r.libelle || String(r.prompt || '').slice(0, 70), where: r.quoi });
  }
  for (const r of db.prepare(`SELECT ls.session_key AS cle, ls.updated_at AS at, d.dir_label AS quoi,
      lt.label AS libelle, lt.prompt AS prompt
    FROM local_session ls JOIN local_task_dir d ON d.uid = ls.ref
    JOIN local_task lt ON lt.id = d.task_id
    WHERE ls.scope = 'local_task_dir' AND ls.session_key IS NOT NULL AND ls.session_key <> '' AND ${HORS_ASSISTANT('lt')}
    ORDER BY ls.updated_at DESC LIMIT 20`).all()) {
    out.push({ key: r.cle, when: r.at, label: r.libelle || String(r.prompt || '').slice(0, 70), where: r.quoi });
  }
  // Une même session d'agent peut servir plusieurs projets : on ne la propose qu'une fois.
  const vues = new Set();
  res.json(out.filter((x) => (vues.has(x.key) ? false : vues.add(x.key)))
    .sort((a, b) => String(b.when || '').localeCompare(String(a.when || ''))).slice(0, 40));
}));
/* DÉJÀ QUELQU'UN SUR CE TICKET ? Les sessions de codage qui portent cette clé — celle de leur création, ou celle
   que leur branche désigne —, les miennes comme celles reçues d'un collègue par le dépôt de données, avec leur
   auteur et leur état. La fenêtre « Nouvelle session » le demande dès qu'un ticket est choisi : on apprend qu'une
   collègue attend déjà une réponse sur le sujet AVANT de lancer une seconde session, pas en ouvrant la MR.
   Lecture seule, aucun appel sortant. `sauf` écarte la session qu'on est en train de modifier. */
app.get('/api/tasks/sur-ticket', wrap((req, res) => {
  const cle = String(req.query.key || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(cle)) return res.json({ key: cle, sessions: [] });
  const sauf = Number(req.query.sauf) || 0;
  // La clé suivie d'un chiffre est un AUTRE ticket : PROJ-14 n'est pas dans la branche de PROJ-142.
  const porte = (texte) => new RegExp(`(^|[^A-Z0-9])${cle}(?![0-9])`).test(String(texte || '').toUpperCase());
  const rows = db.prepare(`SELECT s.* FROM task s WHERE s.kind = 'code' AND s.local_task_id IS NULL AND s.id <> ?
      AND (UPPER(COALESCE(s.jira_key, '')) = ?
        OR EXISTS (SELECT 1 FROM task_target tt WHERE tt.task_id = s.id AND UPPER(COALESCE(tt.branch, '')) LIKE ?))
    ORDER BY s.updated_at DESC LIMIT 40`).all(sauf, cle, `%${cle}%`)
    .filter((s) => String(s.jira_key || '').toUpperCase() === cle
      || db.prepare('SELECT branch FROM task_target WHERE task_id = ?').all(s.id).some((c) => porte(c.branch)));
  const parQui = auteurs('task', rows);
  const moi = identite.nom() || null;
  res.json({
    key: cle,
    sessions: rows.slice(0, 5).map((s) => {
      const auteur = parQui.get(s.id) || null;
      const cible = db.prepare(`SELECT r.project, tt.branch, tt.mr_iid FROM task_target tt JOIN repo r ON r.id = tt.repo_id
        WHERE tt.task_id = ? ORDER BY tt.id LIMIT 1`).get(s.id) || {};
      return {
        id: s.id, label: s.label || String(s.prompt || '').split('\n')[0].slice(0, 90), status: s.status, updated_at: s.updated_at,
        // Sans auteur dans le dépôt, la session n'est jamais partie : elle est à nous.
        author: auteur, mine: !auteur || auteur === moi,
        project: cible.project || null, branch: cible.branch || null, mr_iid: cible.mr_iid || null,
      };
    }),
  });
}));
app.get('/api/tasks', wrap((req, res) => {
  /* En tête, ce qui vient de se passer : les sessions qui TOURNENT, puis les plus récemment
     exécutées. `finished_at` plutôt qu'`updated_at`, qui bouge aussi quand on corrige un
     prompt ou qu'on pousse une branche — une session simplement relue remonterait alors en
     tête. Jamais exécutée : sa date de création fait foi, sinon une session qu'on vient de
     créer tomberait tout en bas. */
  /* `agent_id` : les runs d'UN agent. Le filtre vit au serveur et non au client parce que la
     carte d'un agent le demande directement, sans charger toute la liste des sessions. */
  const idAgent = Number(req.query.agent_id) || 0;
  const rows = idAgent
    ? db.prepare(`SELECT * FROM task WHERE agent_id = ?
        ORDER BY (status = 'running') DESC, COALESCE(finished_at, created_at) DESC, id DESC`).all(idAgent)
    : db.prepare(`SELECT * FROM task
        ORDER BY (status = 'running') DESC, COALESCE(finished_at, created_at) DESC, id DESC`).all();
  const couts = coutParSession('task');
  const durees = dureeParSession('task');
  const range = rangement('task');
  const prog = programmations('task');
  const parQui = auteurs('task', rows);
  const passes = agentpass.countsFor('task');
  /* LA SESSION D'UNE SPEC DE TICKET porte sa clé : la carte l'affiche, et la liste peut masquer
     ces sessions-là d'un geste — leur vrai écran est Jira. */
  const specParTache = new Map(db.prepare('SELECT task_id, ticket_key FROM ticket_spec WHERE task_id IS NOT NULL').all().map((r) => [r.task_id, r.ticket_key]));
  const lignee = filiation(rows, parQui);
  const ch = chantiers.indexActifsListes();
  const cfg = getConfig();
  const fils = fil.deListe(rows, parQui);   // la discussion d'équipe de chaque session, en une requête
  res.json(rows.map((tache) => ({ tache, cibles: taskTargets(tache.id) })).map(({ tache, cibles }) => ({
    fil: fils.get(tache.id) || null,
    /* LE TICKET DE LA SESSION, en lien sur la carte : celui de la création (`jira_key`), sinon celui de la spec,
       sinon celui que la branche ou la MR d'un projet désigne. Pas de lien sans URL Jira configurée. */
    ...(() => {
      const cle = tache.jira_key || specParTache.get(tache.id) || (cibles.find((c) => c.ticket_key) || {}).ticket_key || null;
      return { ticket_key: cle, ticket_url: lienTicket(cfg, cle) };
    })(),
    author: parQui.get(tache.id) || null,
    chantiers: ch.de('task', tache.id),
    spec_key: specParTache.get(tache.id) || null,
    ...avecRangement('task', tache, range, prog),
    image_count: db.prepare('SELECT COUNT(*) c FROM piece_jointe WHERE scope = ? AND owner_id = ?').get('task', tache.id).c,
    // Le chapeau ne sert qu'aux explorations : une session de codage se lit à ses projets.
    answer_head: tache.kind === 'explore' ? chapeauReponse(tache.md_path) : '',
    tokens_est: (couts[tache.id] || {}).tokens || null,
    cost_usd: (couts[tache.id] || {}).cost_usd ?? null,
    // Le nombre d'itérations déjà faites, affiché à côté de « Préparer un suivi ».
    passes_count: passes[tache.id] || 0,
    // « Critères d'abord » : la ligne de la carte (à valider, validés, bilan du verdict) ; `null` sans l'option.
    criteres: tache.criteria_first ? criteresFaits.resumeCarte(tache) : null,
    duration_ms: durees[tache.id] != null ? durees[tache.id] : null,
    ...lignee(tache, cibles),
    // La chaîne de validation, vérificateur par vérificateur : base, branche, essai.
    ...(() => {
      const chaine = tache.verify_chain ? chaineVerif.resume(tache.id) : null;
      // Une session de codage : les étapes de son déroulé et celle où elle en est (comme au cockpit).
      return { chaine, workflow: tache.kind === 'code' ? workflow.frise(tache, { chaine, job: jobEnCoursPour(tache.id) }) : null };
    })(),
  })));
}));
app.get('/api/tasks/:id', wrap((req, res) => {
  const tache = taskById(Number(req.params.id));
  if (!tache) throw new Error(t('err.session-introuvable'));
  res.json({
    // `tests_demarres` : l'étape tests de la chaîne a démarré — la fenêtre montre son scénario attendu figé.
    task: { ...tache, targets: taskTargets(tache.id), context_repos: taskContextRepos(tache.id),
      tests_demarres: !!(((chaineVerif.resume(tache.id) || {}).scenario || {}).demarre) },
    images: piecesExposees('task', tache.id),
  });
}));
