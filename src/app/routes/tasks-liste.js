'use strict';
/* La liste des sessions de codage et d’exploration, une fiche, et les sessions d’agent — ce que l’onglet AI Dev affiche avant qu’on ouvre quoi que ce soit.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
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
const { jobEnCoursPour, approbationsEnFile } = require('../../jobs');
const identite = require('../../core/identite');
const chantiers = require('../../notes/chantiers');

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
    WHERE ls.scope = 'local_task_dir' AND ls.session_key IS NOT NULL AND ls.session_key <> ''
    ORDER BY ls.updated_at DESC LIMIT 20`).all()) {
    out.push({ key: r.cle, when: r.at, label: r.libelle || String(r.prompt || '').slice(0, 70), where: r.quoi });
  }
  // Une même session d'agent peut servir plusieurs projets : on ne la propose qu'une fois.
  const vues = new Set();
  res.json(out.filter((x) => (vues.has(x.key) ? false : vues.add(x.key)))
    .sort((a, b) => String(b.when || '').localeCompare(String(a.when || ''))).slice(0, 40));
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
  res.json(rows.map((tache) => ({ tache, cibles: taskTargets(tache.id) })).map(({ tache, cibles }) => ({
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
    duration_ms: durees[tache.id] != null ? durees[tache.id] : null,
    /* UNE TODO T'ATTEND. L'outil en pose une quand l'agent s'arrête sur une question — elle
       vit dans Notes, et la carte de session, elle, ne disait rien. On la signale là où on
       regarde la session ; `auto_kind` était écrit et fermé depuis toujours, jamais rendu. */
    todo_waiting: !!db.prepare(`SELECT 1 FROM todo
      WHERE auto_kind = 'session_question' AND auto_ref = ? AND status = 'open' AND archived_at IS NULL`)
      .get(String(tache.id)),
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
