'use strict';
/* Les sessions hors dépôt : un dossier local à la place d’une branche, avec leurs passes, leurs diffs et leurs suivis.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');
const cliLib = require('../../agent/cli');
const db = require('../../db');
const { REVIEWS_DIR, TICKETS_DIR, TASKS_DIR, NOTES_DIR, TMP_DIR, ensureDir } = require('../../core/paths');
const { etat: etatLocal, pref: prefLocale } = require('../../data/localstate');
const localdirs = require('../../data/localdirs');
const localsession = require('../../data/localsession');
const identite = require('../../core/identite');
const i18n = require('../../core/i18n');
const { t } = i18n;
const notes = require('../../notes/notes');
const chantiers = require('../../notes/chantiers');
const decisionsChantier = require('../../notes/chantiers-decisions');
const jobs = require('../../jobs');
const chaineVerif = require('../../jobs/chaine-verif');
const chaineDiag = require('../../jobs/chaine-diagnostic');
const chaineScen = require('../../jobs/chaine-scenario');
const chaineLocale = require('../../jobs/chaine-locale');
const workflow = require('../../jobs/workflow');
const agentsession = require('../../agent/session');
const agentpass = require('../../agent/pass');
const localsnapshot = require('../../session/localsnapshot');
const git = require('../../git/git');
const localcoder = require('../../session/localcoder');
const { enTeteSkillsLocale } = require('../../session/champs');
const localgit = require('../../session/localgit');
const pieces = require('../../agent/pieces');
const path = require('path');
const fs = require('fs');
const { parseConvergeOpts, readFileSafe, wrap } = require('../http');
const { auteurs, basculerPartage, exigerProprietaire, passesPayload, programmations, rangement } = require('../lib/partage');
const connaissanceJointe = require('../../agent/connaissance-jointe');
const { piecesExposees, savePiecesEtImages } = require('../lib/pieces');
const { applySessionId, chapeauReponse, coutParSession, diffDePasse, dureeParSession, envoyerSuivi, envoyerSuiviCible, lireCliSession, lireLibelle, localDirsFor, localTaskById, normalizeDirIds, normalizeSessionId, poserSuivi, poserSuiviUnite } = require('../lib/sessions');
const { viewerFile, viewerFileDiff, viewerPayload } = require('../lib/visionneuse');


/* Les choix GIT d'une session hors dépôt, lus du corps. Un nom de branche vide = pas de git du tout :
   les autres cases n'ont alors rien à dire, on les ramène à zéro plutôt que de les garder armées. */
function lireGit(body, actuel = null) {
  const b = body || {};
  const branch = b.branch !== undefined ? String(b.branch || '').trim() : (actuel ? actuel.branch || '' : '');
  if (branch && !localgit.brancheValide(branch)) throw new Error(t('err.local.branch-invalid', { branch }));
  const pris = (k) => (b[k] !== undefined ? !!b[k] : !!(actuel && actuel[k]));
  const converge = !!branch && pris('converge_after');
  const mr = !!branch && (pris('create_mr') || converge);   // converger passe par la MR
  return {
    branch: branch || null,
    commit_message: b.commit_message !== undefined ? (String(b.commit_message || '').trim() || null)
      : (actuel ? actuel.commit_message || null : null),
    auto_push: branch && (pris('auto_push') || mr) ? 1 : 0,   // la MR lit la forge : il faut pousser
    create_mr: mr ? 1 : 0,
    converge_after: converge ? 1 : 0,
  };
}

/* LA CHAÎNE DE VALIDATION d'une session hors dépôt : les vérificateurs dans l'ordre, le skill de diagnostic,
   l'étape tests — comme sur dépôt. Elle vérifie une branche POUSSÉE : sans branche, pas de chaîne ; avec,
   l'auto-push est forcé (`g` est corrigé en place). Absente du corps, la valeur en base est gardée. */
function lireChaine(body, g, actuel = null) {
  const b = body || {};
  const pris = (k, norm) => (b[k] !== undefined ? norm(b[k]) : (actuel ? actuel[k] || null : null));
  const chaine = g.branch ? pris('verify_chain', chaineVerif.normaliserChaine) : null;
  if (!chaine) return { verify_chain: null, verify_chain_skill: null, verify_chain_scenario: null };
  g.auto_push = 1;
  return {
    verify_chain: chaine,
    verify_chain_skill: pris('verify_chain_skill', chaineDiag.normaliserSkill),
    verify_chain_scenario: pris('verify_chain_scenario', chaineScen.normaliserScenario),
  };
}

app.get('/api/local-tasks', wrap((req, res) => {
  // Même tri que les sessions de codage : d'abord ce qui tourne, puis ce qui vient de finir.
  const list = db.prepare(`SELECT * FROM local_task
    ORDER BY (status = 'running') DESC, COALESCE(finished_at, created_at) DESC, id DESC`).all();
  const couts = coutParSession('local');
  const durees = dureeParSession('local');
  const range = rangement('local_task');
  const prog = programmations('local_task');
  const passes = agentpass.countsFor('local');
  /* « PAR QUI » — lu de git, sans colonne. C'est ce qui décide si la carte propose « supprimer »
     ou seulement « ranger » : la session d'un collègue ne se retire pas du dépôt. */
  const parQui = auteurs('local_task', list);
  const ch = chantiers.indexActifsListes();
  for (const lt of list) {
    lt.author = parQui.get(lt.id) || null;
    lt.chantiers = ch.de('local_task', lt.id);
    lt.hidden = range.get(lt.uid) === '1' ? 1 : 0;
    lt.scheduled_at = prog.run.get(lt.uid) || null;
    lt.followup_at = prog.followup.get(lt.uid) || null;
    lt.dirs = localDirsFor(lt.id);
    // Un plan déjà approuvé qui attend son tour n'est plus « à approuver » : la carte retire le bouton.
    const approuves = jobs.approbationsEnFile('local', lt.id);
    for (const d of lt.dirs || []) d.approbation_en_file = d.status === 'planned' && approuves.has(d.id);
    /* Hors dépôt, la réponse vit PAR DOSSIER : on prend celle du premier qui en a une — la
       carte porte un chapeau, pas un rapport, et l'ouvrir donne toujours le détail complet. */
    const avecReponse = (lt.dirs || []).find((d) => d.output_path);
    lt.answer_head = avecReponse ? chapeauReponse(avecReponse.output_path) : '';
    lt.tokens_est = (couts[lt.id] || {}).tokens || null;
    lt.cost_usd = (couts[lt.id] || {}).cost_usd ?? null;
    lt.duration_ms = durees[lt.id] != null ? durees[lt.id] : null;
    lt.passes_count = passes[lt.id] || 0;
    lt.todo_waiting = !!db.prepare(`SELECT 1 FROM todo
      WHERE auto_kind = 'local_question' AND auto_ref = ? AND status = 'open' AND archived_at IS NULL`)
      .get(String(lt.id));
    // Les étapes de son déroulé, dossier par dossier, et celle où elle en est.
    lt.workflow = workflow.friseLocale(lt, { job: jobs.jobLocalEnCoursPour(lt.id) });
    // Sa session de validation (chaîne choisie, dossiers poussés) : l'id et l'état de la chaîne, pour la carte.
    lt.validation = chaineLocale.resume(lt.id);
  }
  res.json(list);
}));
app.post('/api/local-tasks', wrap((req, res) => {
  const { prompt, dirs, images, session_id, label, ask_questions, plan_first, commune } = req.body || {};
  if (!(prompt || '').trim()) throw new Error(t('err.prompt-requis'));
  const cliChoisi = lireCliSession(req.body);   // le binaire choisi pour cette session ; vide = le défaut
  const sessionId = normalizeSessionId(session_id, cliChoisi.cliId);
  const list = (Array.isArray(dirs) ? dirs : []).map((d) => String(d || '').trim()).filter(Boolean);
  if (!list.length) throw new Error(t('err.local-dirs-required'));
  const connaissance = connaissanceJointe.lireChoix((req.body || {}).knowledge_agent_uid);   // avant toute écriture
  const now = new Date().toISOString();
  const g = lireGit(req.body);
  const ch = lireChaine(req.body, g);
  /* UN REJEU : `replays` = { chemin: SHA } — le commit d'où chaque dossier repartira, sur une branche neuve. Sans
     branche, le dossier coderait là où il est : le rejeu n'aurait rien de commun avec l'original. */
  const replays = new Map();
  for (const [p, sha] of Object.entries((req.body && req.body.replays) || {})) {
    const v = String(sha || '').trim();
    if (!v) continue;
    git.assertSha(v);
    replays.set(String(p).trim(), v.toLowerCase());
  }
  if (replays.size && !g.branch) throw new Error(t('err.local.replay-needs-branch'));
  // Les skills cochés ouvrent la demande, comme sur dépôt — à la création seulement, comme sur dépôt.
  const enTete = enTeteSkillsLocale(req.body.skills, cliChoisi.cliId);
  const id = db.prepare(`INSERT INTO local_task (prompt, label, ask_questions, plan_first, commune, shared, cli_id, cli_name, status,
      branch, commit_message, auto_push, create_mr, converge_after, verify_chain, verify_chain_skill, verify_chain_scenario, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run((enTete ? `${enTete}\n\n` : '') + prompt.trim(), lireLibelle(label), ask_questions ? 1 : 0, plan_first ? 1 : 0, commune ? 1 : 0,
      req.body && req.body.shared ? 1 : 0, cliChoisi.cliId || null, cliChoisi.cliName || null,
      g.branch, g.commit_message, g.auto_push, g.create_mr, g.converge_after,
      ch.verify_chain, ch.verify_chain_skill, ch.verify_chain_scenario, now, now).lastInsertRowid;
  // Même principe que pour les sessions sur dépôt : la session fournie est rangée comme
  // si la première passe l'avait créée, `localcoder` la reprend alors sans rien savoir.
  /* `path` reste à la chaîne vide : la colonne est `NOT NULL` depuis l'origine, et elle est
     GELÉE — le chemin vit désormais dans `local_dir_map`, sur le poste qui le connaît. */
  const ins = db.prepare(`INSERT INTO local_task_dir (task_id, path, dir_hash, dir_label, owner, status, updated_at, replay_sha)
    VALUES (?, '', ?, ?, ?, 'new', ?, ?)`);
  const moi = identite.nom() || null;
  for (const p of [...new Set(list)]) {
    const { dir_hash: h, dir_label: lbl } = localdirs.declarer(p);
    const rowid = ins.run(id, h, lbl, moi, now, replays.get(p) || null).lastInsertRowid;
    /* Le handle fourni à la création est rangé comme si la première passe l'avait produit :
       `localcoder` le reprend alors sans rien savoir. Il vit dans `local_session` — il ne vaut
       que sur cette machine. */
    if (sessionId) {
      const uid = db.prepare('SELECT uid FROM local_task_dir WHERE id = ?').get(rowid).uid;
      // Le backend du binaire CHOISI pour cette session, pas celui du défaut du moment.
      const backend = cliLib.avec(cliLib.deSession({ cli_id: cliChoisi.cliId }), () => agentsession.backendName());
      localsession.ecrire('local_task_dir', uid, { session_key: sessionId, session_backend: backend });
    }
  }
  savePiecesEtImages('local', id, req.body || {}); // captures et documents (facultatif)
  if (connaissance) db.prepare('UPDATE local_task SET knowledge_agent_uid = ? WHERE id = ?').run(connaissance, id);
  // L'onglet Assistant IA (Git → Dépôt local) : Sessions la masque par défaut. Une seule valeur reconnue.
  if ((req.body || {}).origine === 'assistant') db.prepare("UPDATE local_task SET origine = 'assistant' WHERE id = ?").run(id);
  chantiers.rattacherDepuisFormulaire((req.body || {}).workspace_uid, 'local_task', id);   // le champ « Chantier »
  res.json(localTaskById(id));
}));
// Détail d'une session hors dépôt (édition) — pendant de GET /api/tasks/:id.
app.get('/api/local-tasks/:id', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  res.json({ task: lt, images: piecesExposees('local', lt.id) });
}));
/* Édition d'une session hors dépôt — même contrat que PUT /api/tasks/:id.
   Les dossiers ne sont RECRÉÉS que si leur composition change : sinon on perdrait avec eux
   le statut de chaque dossier, le retour de l'agent et surtout le handle de session — une
   correction de faute de frappe dans le prompt repartirait de zéro. */
app.put('/api/local-tasks/:id', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const { prompt, dirs, images, session_id, label, ask_questions, plan_first, commune } = req.body || {};
  const connaissanceEdit = (req.body || {}).knowledge_agent_uid === undefined ? undefined
    : connaissanceJointe.lireChoix(req.body.knowledge_agent_uid, lt.knowledge_agent_uid);
  // Le binaire : absent du corps, on garde ; vide, le défaut ; un id, on le photographie — comme sur dépôt.
  const cliEdit = (req.body && req.body.cli_id) !== undefined ? lireCliSession(req.body) : { cliId: lt.cli_id, cliName: lt.cli_name };
  const sessionId = normalizeSessionId(session_id, cliEdit.cliId);
  if (Array.isArray(dirs) && dirs.length) {
    const list = [...new Set(dirs.map((d) => String(d || '').trim()).filter(Boolean))];
    if (!list.length) throw new Error(t('err.local-dirs-required'));
    if (list.join('|') !== lt.dirs.map((d) => d.path).join('|')) {
      /* SEULS LES DOSSIERS AJOUTÉS OU RETIRÉS CHANGENT. Tout était recréé : ajouter un dossier à une session à
         moitié faite remettait les autres « à exécuter », sans leur statut, leur MR ni leur session d'agent.
         Et jamais pendant un job : il écrirait sur des lignes qui viennent de disparaître. */
      if (jobs.jobLocalEnCoursPour(lt.id) || lt.dirs.some((d) => d.status === 'running')) {
        const e = new Error(t('err.composition-job-en-cours')); e.code = 'BUSY'; throw e;
      }
      const now = new Date().toISOString();
      const voulus = list.map((p) => localdirs.declarer(p));
      const gardes = new Set(db.prepare('SELECT dir_hash FROM local_task_dir WHERE task_id = ?').all(lt.id).map((d) => d.dir_hash));
      const hashes = new Set(voulus.map((v) => v.dir_hash));
      for (const d of db.prepare('SELECT id, dir_hash FROM local_task_dir WHERE task_id = ?').all(lt.id)) {
        if (!hashes.has(d.dir_hash)) db.prepare('DELETE FROM local_task_dir WHERE id = ?').run(d.id);
      }
      const ins = db.prepare(`INSERT INTO local_task_dir (task_id, path, dir_hash, dir_label, owner, status, updated_at)
        VALUES (?, '', ?, ?, ?, 'new', ?)`);
      const moi = identite.nom() || null;
      for (const v of voulus) if (!gardes.has(v.dir_hash)) { ins.run(lt.id, v.dir_hash, v.dir_label, moi, now); gardes.add(v.dir_hash); }
    }
  }
  if (prompt != null && !String(prompt).trim()) throw new Error(t('err.prompt-requis'));
  const g = lireGit(req.body, lt);
  const ch = lireChaine(req.body, g, lt);
  db.prepare(`UPDATE local_task SET prompt = ?, label = ?, ask_questions = ?, plan_first = ?, commune = ?, cli_id = ?, cli_name = ?,
      branch = ?, commit_message = ?, auto_push = ?, create_mr = ?, converge_after = ?,
      verify_chain = ?, verify_chain_skill = ?, verify_chain_scenario = ?, updated_at = ? WHERE id = ?`)
    .run(prompt != null ? String(prompt).trim() : lt.prompt,
      label === undefined ? lt.label : lireLibelle(label),
      // Absent du body → on garde la valeur actuelle, comme pour les sessions sur dépôt.
      ask_questions == null ? lt.ask_questions : (ask_questions ? 1 : 0),
      plan_first == null ? lt.plan_first : (plan_first ? 1 : 0),
      commune == null ? (lt.commune || 0) : (commune ? 1 : 0),
      cliEdit.cliId || null, cliEdit.cliName || null,
      g.branch, g.commit_message, g.auto_push, g.create_mr, g.converge_after,
      ch.verify_chain, ch.verify_chain_skill, ch.verify_chain_scenario,
      new Date().toISOString(), lt.id);
  /* La chaîne changée : sa session de validation la suit tout de suite — pas à la prochaine passe —, et ce qu'un
     vérificateur retiré avait lancé s'arrête. */
  if ((ch.verify_chain || null) !== (lt.verify_chain || null)) chaineLocale.apresEdition(lt.id);
  savePiecesEtImages('local', lt.id, req.body || {});
  if (connaissanceEdit !== undefined) db.prepare('UPDATE local_task SET knowledge_agent_uid = ? WHERE id = ?').run(connaissanceEdit, lt.id);
  applySessionId('local_task_dir', 'task_id', lt.id, sessionId, localDirsFor(lt.id));
  chantiers.rattacherDepuisFormulaire((req.body || {}).workspace_uid, 'local_task', lt.id);
  res.json(localTaskById(lt.id));
}));
app.post('/api/local-tasks/:id/run', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const dirIds = normalizeDirIds(lt.id, req.body && req.body.dirs);
  // Lancer à la main annule le lancement programmé : la session ne doit pas partir deux fois.
  jobs.programmation.programmer('local_task', lt.uid, 'run', null);
  res.json(jobs.startLocalJob(lt.id, dirIds ? { dirIds } : {}));
}));
/* LE PLAN D'UN DOSSIER, comme sur dépôt (`tasks-actions.js`) : « Approuver et coder » reprend la session
   de chaque dossier planifié pour réaliser son plan, avec la remarque s'il y en a une ; « Régénérer le
   plan » renvoie les retours (requis) et le dossier rend un plan réécrit, toujours à approuver. */
function dossiersPlanifies(lt, body) {
  const voulus = normalizeDirIds(lt.id, body && body.dirs);
  const planifies = (lt.dirs || []).filter((d) => d.status === 'planned' && (!voulus || voulus.includes(d.id))).map((d) => d.id);
  if (!planifies.length) { const e = new Error(t('err.plan-rien-a-approuver')); e.code = 'BUSY'; throw e; }
  // Déjà approuvé, en attente de son tour : un second clic ne le remet pas en file.
  const enFile = jobs.approbationsEnFile('local', lt.id);
  const ids = planifies.filter((id) => !enFile.has(id));
  if (!ids.length) { const e = new Error(t('err.plan-deja-en-file')); e.code = 'BUSY'; throw e; }
  return ids;
}
app.post('/api/local-tasks/:id/approve-plan', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const dirIds = dossiersPlanifies(lt, req.body);
  const attendent = (lt.dirs || []).filter((d) => (d.status === 'planned' || d.status === 'needs_input') && !dirIds.includes(d.id)).length;
  if (!attendent) notes.fermerTodoAuto('local_question', lt.id);
  res.json(jobs.startLocalJob(lt.id, { dirIds, approuver: { remarque: String((req.body && req.body.instruction) || '').trim() } }));
}));
app.post('/api/local-tasks/:id/revise-plan', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const retours = String((req.body && req.body.instruction) || '').trim();
  if (!retours) throw new Error(t('err.plan-retours-requis'));
  res.json(jobs.startLocalJob(lt.id, { dirIds: dossiersPlanifies(lt, req.body), reviser: retours }));
}));
/* « Converger » une session hors dépôt, depuis sa carte : ce qui reste est codé, tout est poussé sur
   la branche de la session, puis MR et boucle de convergence par dossier — comme sur dépôt. Sans
   branche, rien à pousser : on le dit plutôt que de lancer un job qui ne ferait rien. */
app.post('/api/local-tasks/:id/converge', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  if (!lt.branch) throw new Error(t('err.local.converge-needs-branch'));
  jobs.programmation.programmer('local_task', lt.uid, 'run', null);
  res.json(jobs.startLocalJob(lt.id, { converger: parseConvergeOpts(req.body) }));
}));
// Demande de correction : nouvelle passe de l'IA sur les mêmes dossiers, en REPRENANT
// la session de chacun (l'IA garde le contexte du travail qu'elle vient de produire).
/* Réponses aux questions de l'agent, hors dépôt. Même contrat que la route des sessions sur
   dépôt — mais les questions vivent sur le DOSSIER, qui a sa propre session d'agent : on ne
   reprend que celui-là, les autres dossiers n'ont rien demandé. */
app.post('/api/local-tasks/:id/dirs/:did/answer', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const d = (lt.dirs || []).find((x) => x.id === Number(req.params.did));
  if (!d) throw new Error(t('err.local-dir-not-found'));
  if (d.status !== 'needs_input') throw new Error(t('err.session-pas-en-attente'));

  /* RÉPONDU AILLEURS — voir la route jumelle des sessions de dépôt. Ici, rien à inspecter :
     l'agent travaille EN PLACE, il n'y a ni branche ni commit à interroger. Le dossier est donc
     rendu à l'état « fait », et ce qu'il contient est ce que le terminal en a fait. */
  if (req.body && req.body.elsewhere) {
    db.prepare("UPDATE local_task_dir SET questions_json = NULL, status = 'done', last_error = NULL, updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), d.id);
    const attendent = db.prepare("SELECT COUNT(*) c FROM local_task_dir WHERE task_id = ? AND status IN ('needs_input', 'planned')")
      .get(lt.id).c;
    if (!attendent) notes.fermerTodoAuto('local_question', lt.id);
    localcoder.syncStatus(lt.id);   // le statut de la session suit celui de ses dossiers
    return res.json({ ok: true, task: localTaskById(lt.id) });
  }

  let qs = [];
  try { qs = d.questions_json ? JSON.parse(d.questions_json) : []; } catch { qs = []; }
  const answers = (req.body && req.body.answers) || {};
  let filled = 0;
  qs = qs.map((q) => {
    const a = answers[q.id];
    if (a != null && String(a).trim()) { filled += 1; return { ...q, answer: String(a).trim(), answeredAt: new Date().toISOString() }; }
    return q;
  });
  if (!filled) throw new Error(t('err.reponses-manquantes'));
  decisionsChantier.depuisReponses('local_task', lt.id, qs, req.body && req.body.keep, lt.uid || String(lt.id));
  // On quitte `needs_input` DÈS l'envoi : sinon un rechargement ré-affiche un formulaire déjà rempli.
  db.prepare("UPDATE local_task_dir SET questions_json = ?, status = 'running', last_error = NULL, updated_at = ? WHERE id = ?")
    .run(JSON.stringify(qs), new Date().toISOString(), d.id);
  /* La todo ne se referme que si plus AUCUN dossier n'attend : sur une session à cinq
     dossiers, répondre au premier ne solde pas le travail. */
  const encore = db.prepare("SELECT COUNT(*) c FROM local_task_dir WHERE task_id = ? AND status IN ('needs_input', 'planned')")
    .get(lt.id).c;
  if (!encore) notes.fermerTodoAuto('local_question', lt.id);
  res.json(jobs.startLocalJob(lt.id, { answersDirId: d.id }));
}));
app.post('/api/local-tasks/:id/followup', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const instruction = (req.body && req.body.instruction || '').trim() || lt.followup_draft || '';
  if (!instruction) throw new Error(t('err.demande-de-suivi-requise'));
  /* `dirs` : le suivi d'UN dossier, comme `targets` côté dépôt — la remarque vaut presque toujours
     pour un seul, et les autres n'ont pas à repasser sur du travail qu'on ne veut plus voir toucher. */
  const dirIds = normalizeDirIds(lt.id, req.body && req.body.dirs);
  // Même geste que sur une session de dépôt : une capture peut accompagner la demande.
  const imageIds = savePiecesEtImages('local', lt.id, req.body || {}, { followup: 1 });
  const lancer = () => jobs.startLocalJob(lt.id, { instruction, ...(dirIds ? { dirIds } : {}), ...(imageIds.length ? { imageIds } : {}) });
  res.json(dirIds && (req.body.instruction || '').trim() ? envoyerSuiviCible('local_task_dir', dirIds, lancer) : envoyerSuivi('local_task', lt, lancer));
}));
/* LE SUIVI ENREGISTRÉ D'UN DOSSIER — écrit pendant qu'un autre tourne. Même contrat que `followup-draft` de la
   session, sans date : vide, il s'efface. */
app.put('/api/local-tasks/:id/dirs/:did/followup-draft', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const d = (lt.dirs || []).find((x) => x.id === Number(req.params.did));
  if (!d) throw new Error(t('err.local-dir-not-found'));
  poserSuiviUnite('local_task_dir', d.id, req.body && req.body.instruction, req.body && req.body.auto);
  res.json(localTaskById(lt.id));
}));
// Les suivis enregistrés des dossiers (`dirs` : ceux-là seulement), un job chacun, en file derrière ce qui tourne.
app.post('/api/local-tasks/:id/followup-drafts/send', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const dirIds = normalizeDirIds(lt.id, req.body && req.body.dirs);
  const lances = jobs.envoyerSuivisUnites('local', lt.id, { ids: dirIds });
  if (!lances.length) throw new Error(t('err.suivis-unites-rien'));
  res.json({ jobs: lances });
}));
/* REJOUER LE SUIVI QUI A ÉCHOUÉ dans un dossier, tel qu'il était parti, dans ce dossier seul. Pas par
   `/followup` : il viderait le brouillon de la session, qui n'a rien à voir avec ce suivi-là. */
app.post('/api/local-tasks/:id/dirs/:did/followup/replay', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const d = (lt.dirs || []).find((x) => x.id === Number(req.params.did));
  if (!d) throw new Error(t('err.local-dir-not-found'));
  if (d.status !== 'error' || !d.followup_failed) throw new Error(t('err.local-followup-nothing-to-replay'));
  res.json(jobs.startLocalJob(lt.id, { instruction: d.followup_failed, dirIds: [d.id] }));
}));
// Les suivis en échec de plusieurs dossiers (`dirs`, tous sans), comme `/api/tasks/:id/followup/replay`.
app.post('/api/local-tasks/:id/followup/replay', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const lances = jobs.rejouerSuivisEchoues('local', lt.id, { ids: normalizeDirIds(lt.id, req.body && req.body.dirs) });
  if (!lances.length) throw new Error(t('err.followup-nothing-to-replay'));
  res.json({ jobs: lances });
}));
// Suivi en attente d'une session hors dépôt — même contrat que POST /tasks/:id/followup-draft.
app.put('/api/local-tasks/:id/followup-draft', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  poserSuivi('local_task', lt.id, req.body && req.body.instruction, req.body && req.body.auto, req.body && req.body.at);
  const apres = localTaskById(lt.id);
  res.json({ ok: true, followup_draft: apres.followup_draft, followup_auto: apres.followup_auto, followup_at: apres.followup_at });
}));
// Historique des itérations d'un dossier hors dépôt (même forme que côté session).
app.get('/api/local-tasks/:id/dirs/:did/passes', wrap((req, res) => {
  const d = localdirs.resoudre(db.prepare('SELECT * FROM local_task_dir WHERE id = ? AND task_id = ?')
    .get(Number(req.params.did), Number(req.params.id)));
  if (!d) throw new Error(t('err.local-dir-introuvable'));
  // `planned` : comme côté dépôt, la vue du plan porte alors les retours et l'approbation.
  res.json({ ...passesPayload('local', d.id, Number(req.params.id), req.query.n, d.path, d.output_path), planned: d.status === 'planned' });
}));
/* LE DIFF D'UNE ITÉRATION HORS DÉPÔT. Mêmes trois routes, même viewer, même forme que côté
   dépôt : seule la provenance du patch change. Ici il n'y a ni branche ni commit dans le
   dossier de l'utilisateur — les deux bornes sont des commits du dépôt de SUIVI, qui vit dans
   le dossier de travail de Mergerie (`localsnapshot`), et c'est lui qu'on interroge. */
function dossierLocalOu404(taskId, dirId) {
  const d = localdirs.resoudre(db.prepare('SELECT * FROM local_task_dir WHERE id = ? AND task_id = ?').get(Number(dirId), Number(taskId)));
  if (!d) throw new Error(t('err.local-dir-introuvable'));
  return d;
}
function ctxPasseLocale(taskId, d, p) {
  const gitdir = localsnapshot.dossierSuivi(Number(taskId), d.id);
  if (!fs.existsSync(gitdir)) throw new Error(t('err.task.pass-no-diff'));
  return { cwd: gitdir, ref: p.head_sha, target: p.base_sha, shaRange: true };
}
function passeLocaleDe(taskId, d, n) {
  const p = agentpass.get('local', Number(taskId), d.id, Number(n));
  if (!p) throw new Error(t('err.task.pass-not-found'));
  return p;
}
app.get('/api/local-tasks/:id/dirs/:did/passes/:n/diffview', wrap(async (req, res) => {
  const d = dossierLocalOu404(req.params.id, req.params.did);
  const p = passeLocaleDe(req.params.id, d, req.params.n);
  /* Hors dépôt : le dossier EST le dépôt quand il en est un. `ctxPasseLocale` sait où il vit. */
  const diff = await diffDePasse(p, ctxPasseLocale(req.params.id, d, p).cwd);
  res.json({
    ...(await viewerPayload(ctxPasseLocale(req.params.id, d, p), { diff, source: d.path })),
    project: d.path, branch: '',
    pass: { n: p.n, kind: p.kind, titre: p.titre || '', prompt: p.prompt || '' },
  });
}));
app.get('/api/local-tasks/:id/dirs/:did/passes/:n/file', wrap(async (req, res) => {
  const d = dossierLocalOu404(req.params.id, req.params.did);
  const p = passeLocaleDe(req.params.id, d, req.params.n);
  res.json(await viewerFile(ctxPasseLocale(req.params.id, d, p), String(req.query.path || '')));
}));
app.get('/api/local-tasks/:id/dirs/:did/passes/:n/filediff', wrap(async (req, res) => {
  const d = dossierLocalOu404(req.params.id, req.params.did);
  const p = passeLocaleDe(req.params.id, d, req.params.n);
  res.json(await viewerFileDiff(ctxPasseLocale(req.params.id, d, p), String(req.query.path || '')));
}));
/* « VOIR LE DIFF » D'UN DOSSIER : toute la session, de la première passe à la dernière — le même
   viewer, les mêmes trois routes que le diff d'un projet de codage (`/tasks/:id/targets/:tid`). */
async function ctxSessionLocale(taskId, dirId) {
  const d = dossierLocalOu404(taskId, dirId);
  const b = await localsnapshot.bornesSession(Number(taskId), d.id);
  if (!b) throw new Error(t('err.local.dir-no-diff'));
  return { d, b, ctx: { cwd: b.gitdir, ref: b.head, target: b.base, shaRange: true } };
}
app.get('/api/local-tasks/:id/dirs/:did/diffview', wrap(async (req, res) => {
  const { d, b, ctx } = await ctxSessionLocale(req.params.id, req.params.did);
  const diff = b.base === b.head ? '' : await git.diffRange(b.gitdir, b.base, b.head);
  if (!diff.trim()) throw new Error(t('err.local.dir-no-change'));
  res.json({ ...(await viewerPayload(ctx, { diff, source: d.path })), project: d.path || d.dir_label || '', branch: d.branch || '' });
}));
app.get('/api/local-tasks/:id/dirs/:did/file', wrap(async (req, res) => {
  res.json(await viewerFile((await ctxSessionLocale(req.params.id, req.params.did)).ctx, String(req.query.path || '')));
}));
app.get('/api/local-tasks/:id/dirs/:did/filediff', wrap(async (req, res) => {
  res.json(await viewerFileDiff((await ctxSessionLocale(req.params.id, req.params.did)).ctx, String(req.query.path || '')));
}));
// Retour de l'agent pour UN dossier (ce qu'il dit avoir fait).
app.get('/api/local-tasks/:id/dirs/:did/output', wrap((req, res) => {
  const d = localdirs.resoudre(db.prepare('SELECT * FROM local_task_dir WHERE id = ? AND task_id = ?')
    .get(Number(req.params.did), Number(req.params.id)));
  if (!d) throw new Error(t('err.local-dir-introuvable'));
  res.json({ output: d.output_path ? readFileSafe(d.output_path) : null, path: d.path });
}));
/* Récupérer dans les dossiers les corrections que la chaîne a poussées — en avance rapide, sous les mêmes gardes que
   le rapatriement automatique. Rend, dossier par dossier, ce qui a avancé et pourquoi le reste n'a pas pu. */
app.post('/api/local-tasks/:id/chaine/recuperer', wrap(async (req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  res.json({ dossiers: await chaineLocale.rapatrier(lt.id) });
}));
app.delete('/api/local-tasks/:id', wrap((req, res) => {
  const id = Number(req.params.id);
  const aSupprimer = localTaskById(id);
  if (aSupprimer) exigerProprietaire('local_task', aSupprimer);
  agentpass.removeTask('local', id);                     // pas de FK : nettoyage explicite
  pieces.removeOwner('local', id);
  chaineLocale.supprimer(id);                            // sa session de validation n'a pas de sens seule
  db.prepare('DELETE FROM local_task WHERE id = ?').run(id); // cascade sur dirs + images
  // Supprimée, elle n'attend plus rien de toi : sa todo se coche (elle reste dans « Faites »).
  try { notes.fermerTodoAuto('local_question', id); } catch { /* best-effort */ }
  try { fs.rmSync(path.join(TASKS_DIR, 'local', String(id)), { recursive: true, force: true }); } catch { /* rien */ }
  res.json({ ok: true });
}));
// Ranger / ressortir une session hors dépôt — pendant de POST /tasks/:id/hidden.
app.post('/api/local-tasks/:id/share', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const shared = basculerPartage('local_task', 'local', lt, req.body && req.body.shared);
  res.json({ ok: true, shared, task: localTaskById(lt.id) });
}));
app.post('/api/local-tasks/:id/hidden', wrap((req, res) => {
  const lt = localTaskById(Number(req.params.id));
  if (!lt) throw new Error(t('err.session-introuvable'));
  const hidden = (req.body && req.body.hidden) ? 1 : 0;
  prefLocale.ecrire('local_task', lt.uid, 'hidden', hidden ? '1' : null);
  db.prepare('UPDATE local_task SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), lt.id);
  res.json({ ok: true, hidden });
}));
app.post('/api/local-tasks/:id/clear-error', wrap((req, res) => {
  db.prepare('UPDATE local_task SET last_error = NULL WHERE id = ?').run(Number(req.params.id));
  res.json({ ok: true });
}));
