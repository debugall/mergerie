'use strict';
/* Une session de codage : la créer, la modifier, la partager, la ranger, la lancer, la faire converger, voir le diff de chaque cible.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const chantiers = require('../../notes/chantiers');
const planPoints = require('../../session/plan-points');
const { app } = require('../app');
const criteres = require('../../session/criteres');
const db = require('../../db');
const { REVIEWS_DIR, TICKETS_DIR, TASKS_DIR, NOTES_DIR, TMP_DIR, ensureDir } = require('../../core/paths');
const { etat: etatLocal, pref: prefLocale } = require('../../data/localstate');
const garde = require('../../core/garde');
const configModule = require('../../data/config');
const { getConfig, updateConfig } = configModule;
const i18n = require('../../core/i18n');
const { t } = i18n;
const jobs = require('../../jobs');
const workflow = require('../../jobs/workflow');
const chaineVerif = require('../../jobs/chaine-verif');
const chaineDiag = require('../../jobs/chaine-diagnostic');
const chaineScen = require('../../jobs/chaine-scenario');
const git = require('../../git/git');
const demoDiff = require('../../demo/diff');
const tasks = require('../../agent/tasks');
const connaissanceJointe = require('../../agent/connaissance-jointe');
const jira = require('../../integrations/jira');
const { gardeConfigAgent, parseConvergeOpts, readFileSafe, wrap } = require('../http');
const { basculerPartage, exigerProprietaire, passesPayload } = require('../lib/partage');
const demande = require('../../session/demande');
const fil = require('../../session/fil');
const { savePiecesEtImages } = require('../lib/pieces');
const { demandeReeditee } = require('../../session/skills-demande');
const { applySessionId, champsDeSession, demoMrDe, insertTargets, insertContextRepos, lireCliSession, lireLibelle, lireVerifierSession, normalizeSessionId, normalizeTargetIds, normalizeTargets, normalizeContextRepos, targetById, taskById, taskContextRepos, taskTargets } = require('../lib/sessions');
const { targetCloneCtx, viewerFile, viewerFileDiff, viewerPayload } = require('../lib/visionneuse');

app.post('/api/tasks', wrap((req, res) => {
  const champs = champsDeSession(req.body || {}, { saisie: true });
  // La connaissance d'un agent de domaine, jointe sans en faire un run d'agent ; un run d'agent a déjà la sienne.
  // Lue AVANT de créer : un agent inconnu refuse la requête sans laisser de session à moitié faite.
  const connaissance = champs.agentId ? null : connaissanceJointe.lireChoix((req.body || {}).knowledge_agent_uid);
  const taskId = tasks.creerTask(champs);
  // La chaîne de validation : codage, et code poussé — comme le vérificateur unique, qu'elle remplace.
  if (champs.kind === 'code' && champs.autoPush) {
    const chaine = chaineVerif.normaliserChaine((req.body || {}).verify_chain);
    // Le skill de diagnostic du dépôt de tests : n'a de sens qu'avec une chaîne.
    db.prepare('UPDATE task SET verify_chain = ?, verify_chain_skill = ?, verify_chain_scenario = ? WHERE id = ?')
      .run(chaine, chaine ? chaineDiag.normaliserSkill((req.body || {}).verify_chain_skill) : null,
        chaine ? chaineScen.normaliserScenario((req.body || {}).verify_chain_scenario) : null, taskId);
  }
  // « …puis converger » : codage seulement, retenu pour le premier lancement.
  if (champs.kind === 'code') db.prepare('UPDATE task SET converge_after = ? WHERE id = ?').run((req.body || {}).converge_after ? 1 : 0, taskId);
  /* « Critères d'abord » : codage seulement, décoché par défaut. Pas pour un agent programmé (personne pour valider),
     comme « Planifier d'abord ». */
  if (champs.kind === 'code' && !champs.agentId && (req.body || {}).criteria_first) db.prepare('UPDATE task SET criteria_first = 1 WHERE id = ?').run(taskId);
  /* LE TICKET D'OÙ VIENT LA SESSION : ses commentaires se reproposent dans chaque suivi (`suivi-jira.js`). Une clé
     mal formée est ignorée — elle ne désignerait aucun ticket. */
  const cleTicket = String((req.body || {}).jira_key || '').trim().toUpperCase();
  if (champs.kind === 'code' && jira.cleValide(cleTicket)) db.prepare('UPDATE task SET jira_key = ? WHERE id = ?').run(cleTicket, taskId);
  savePiecesEtImages('task', taskId, req.body || {});
  if (connaissance) db.prepare('UPDATE task SET knowledge_agent_uid = ? WHERE id = ?').run(connaissance, taskId);
  chantiers.rattacherDepuisFormulaire((req.body || {}).workspace_uid, 'task', taskId);   // le champ « Chantier »
  planPoints.lierSession((req.body || {}).plan_item, 'task', taskId);                   // « Lancer » sur un point d'un plan
  /* « EN DISCUTER AVEC L'ÉQUIPE » : la session naît partagée, son fil ouvert, et N'EST PAS LANCÉE — on s'accorde
     d'abord sur le prompt (`session/fil.js`). Sans collègue connu, la case est ignorée : il n'y a personne. */
  if ((req.body || {}).discussion && fil.collegues().length) {
    fil.ouvrir(taskId, { participants: (req.body || {}).participants });
    basculerPartage('task', 'task', taskById(taskId), 1);
  }
  res.json({ ...taskById(taskId), targets: taskTargets(taskId), context_repos: taskContextRepos(taskId) });
}));
/* LA CLÉ DU TICKET, SAISIE APRÈS COUP depuis un suivi (`suivi-jira.js`) : une session créée sans ticket connu le
   retient, et ses suivis suivants proposent ses commentaires d'office. */
app.put('/api/tasks/:id/jira-key', wrap((req, res) => {
  const tache = taskById(Number(req.params.id));
  if (!tache) throw new Error(t('err.session-introuvable'));
  const cle = String((req.body && req.body.key) || '').trim().toUpperCase();
  if (!jira.cleValide(cle)) throw new Error(t('err.task.jira-key-invalid', { key: cle }));
  db.prepare('UPDATE task SET jira_key = ? WHERE id = ?').run(cle, tache.id);
  res.json({ ok: true, jira_key: cle });
}));
app.put('/api/tasks/:id', wrap((req, res) => {
  const tache = taskById(Number(req.params.id));
  if (!tache) throw new Error(t('err.session-introuvable'));
  const { prompt, commit_message, auto_push, images, targets, context_repos, ask_questions, session_id, verifier_id, label } = req.body || {};
  // Absent du corps, on garde ; '' la retire ; lue avant toute écriture, comme à la création.
  const connaissanceEdit = (req.body || {}).knowledge_agent_uid === undefined || tache.agent_id ? undefined
    : connaissanceJointe.lireChoix(req.body.knowledge_agent_uid, tache.knowledge_agent_uid);
  // Le binaire : absent du corps, on garde ; `''`/null, on revient au défaut ; un id, on le photographie.
  const cliEdit = (req.body && req.body.cli_id) !== undefined ? lireCliSession(req.body) : { cliId: tache.cli_id, cliName: tache.cli_name };
  const sessionId = normalizeSessionId(session_id, cliEdit.cliId);
  const compositionAvant = fil.composition(tache.id);   // pour dire au fil que le prompt ou les dépôts ont changé
  /* LES DEUX RECRÉATIONS DANS UNE SEULE TRANSACTION. La revalidation des projets liés (plus
     bas) peut refuser la composition — un dépôt qu'on vient d'ajouter comme cible était déjà
     lié en lecture seule — et elle doit alors annuler la recréation des cibles qui la précède :
     sans transaction, une requête refusée laissait les cibles déjà réécrites en base, avec
     l'erreur pour seule trace du refus. */
  db.transaction(() => {
    if (Array.isArray(targets) && targets.length) {
      const list = normalizeTargets(targets, tache.kind);
      /* On ne recrée les cibles que si la COMPOSITION change : sinon on perdrait leur état
         d'exécution (commit, diff, MR, handle de session).

         La comparaison ne porte donc que sur ce que l'utilisateur a CHOISI. Pour une
         exploration, `base_branch` n'est pas un choix : c'est la branche que le run a
         RÉSOLUE et réécrite sur chaque cible. Elle la faisait donc différer du formulaire —
         qui n'en envoie aucune — et rouvrir une exploration terminée pour l'enregistrer sans
         rien changer remettait tous ses dépôts « à exécuter », sous une session « terminée ».
         `|| ''` sur la branche pour la même raison : `null` et `''` désignent ici la même
         absence de choix, mais ne s'écrivent pas pareil. */
      const avant = taskTargets(tache.id);
      /* Une ligne envoyée SANS branche de départ garde celle que le run a résolue : « pas de choix » n'est pas
         un changement. Chaque cible existante est appariée à au plus une ligne envoyée. */
      const libres = [...list];
      const paire = (x) => {
        const i = libres.findIndex((y) => y.repo_id === x.repo_id && (y.branch || '') === (x.branch || '')
          && (tache.kind === 'explore' || !y.base_branch || y.base_branch === (x.base_branch || '')));
        return i < 0 ? null : libres.splice(i, 1)[0];
      };
      const gardees = avant.filter((x) => paire(x));
      if (gardees.length !== avant.length || libres.length) {
        /* SEULS LES PROJETS AJOUTÉS OU RETIRÉS CHANGENT : tout recréer remettait « à exécuter » les dépôts déjà
           traités, sans commit, MR ni session d'agent. Et jamais pendant un job, qui écrirait sur des lignes
           disparues. */
        if (jobs.jobEnCoursPour(tache.id) || avant.some((x) => x.status === 'running')) {
          const e = new Error(t('err.composition-job-en-cours')); e.code = 'BUSY'; throw e;
        }
        const retirees = avant.filter((x) => !gardees.includes(x));
        for (const x of retirees) db.prepare('DELETE FROM task_target WHERE id = ?').run(x.id);
        insertTargets(tache.id, libres);
        /* MÊME DÉPÔT, MÊME BRANCHE, AUTRE BRANCHE DE DÉPART, sur un projet qui a déjà tourné : sa branche est bâtie
           sur l'ancienne base. Elle sera recréée depuis la nouvelle au prochain lancement — sinon le run reprenait
           l'ancienne branche et ne comparait qu'à la nouvelle base. */
        if (tache.kind === 'code') {
          const neuves = db.prepare("SELECT id, repo_id, branch, base_branch FROM task_target WHERE task_id = ? AND status = 'new'").all(tache.id);
          for (const x of retirees) {
            if (!x.branch || (x.status === 'new' && !x.commit_sha)) continue;
            const n = neuves.find((y) => y.repo_id === x.repo_id && y.branch === x.branch && (y.base_branch || '') !== (x.base_branch || ''));
            if (!n) continue;
            /* Sa merge request, ouverte vers l'ancienne base, reste la sienne (même branche) : elle suit la ligne
               neuve, et changera de cible au push qui suit la recréation. */
            db.prepare(`UPDATE task_target SET recreate_branch = 1, retarget_mr = 1, mr_iid = ?, mr_url = ?, mr_target = ?,
              mr_merged = ? WHERE id = ?`).run(x.mr_iid || null, x.mr_url || null, x.mr_target || null, x.mr_merged ? 1 : 0, n.id);
          }
        }
      }
    }
    /* Contrairement aux cibles, les projets liés n'ont pas d'état d'exécution : on remplace
       l'ensemble sans comparaison préalable. Codage seulement — comme à la création, une
       exploration n'en a pas l'usage. Absent des DEUX corps, on ne touche à rien — un appelant
       qui ignore ce champ ne doit pas l'effacer.
       On revalide aussi quand seules les CIBLES ont changé, contre les projets liés EXISTANTS :
       sans ça, ajouter comme cible un dépôt déjà lié en lecture seule laissait le même dossier
       avec deux statuts, exactement ce que `normalizeContextRepos` refuse à la création. */
    if (tache.kind === 'code' && (Array.isArray(context_repos) || (Array.isArray(targets) && targets.length))) {
      const brut = Array.isArray(context_repos) ? context_repos : taskContextRepos(tache.id);
      const list2 = normalizeContextRepos(brut, taskTargets(tache.id).map((x) => x.repo_id));
      db.prepare('DELETE FROM task_context_repo WHERE task_id = ?').run(tache.id);
      insertContextRepos(tache.id, list2);
    }
  })();
  db.prepare('UPDATE task SET prompt = ?, commit_message = ?, auto_push = ?, ask_questions = ?, verifier_id = ?, label = ?, notify_jira = ?, review_after = ?, plan_first = ?, commune = ?, cli_id = ?, cli_name = ?, updated_at = ? WHERE id = ?').run(
    prompt != null ? demandeReeditee(String(prompt).trim(), tache.prompt, cliEdit.cliId, taskTargets(tache.id), tache.commune) : tache.prompt,
    commit_message != null ? (String(commit_message).trim() || null) : tache.commit_message,
    auto_push == null ? tache.auto_push : (auto_push ? 1 : 0),
    // Absent du body → on garde la valeur actuelle (codage et exploration l'acceptent).
    ask_questions == null ? tache.ask_questions : (ask_questions ? 1 : 0),
    /* La règle s'applique à la valeur EXISTANTE autant qu'à celle qu'on envoie : décocher
       l'auto-push sans renvoyer le champ laissait sinon un vérificateur qui ne pourrait plus
       tourner, et on ne s'en apercevrait qu'à la fin de la session. */
    lireVerifierSession(tache.kind, auto_push == null ? tache.auto_push : auto_push,
      verifier_id === undefined ? tache.verifier_id : verifier_id),
    label === undefined ? tache.label : lireLibelle(label),
    // Absent du body → on garde la valeur actuelle, comme les autres cases de la modale.
    (req.body && req.body.notify_jira) === undefined ? tache.notify_jira : (req.body.notify_jira ? 1 : 0),
    (req.body && req.body.review_after) === undefined ? tache.review_after : (req.body.review_after ? 1 : 0),
    (req.body && req.body.plan_first) === undefined ? tache.plan_first : (req.body.plan_first && tache.kind === 'code' ? 1 : 0),
    (req.body && req.body.commune) === undefined ? (tache.commune || 0) : (req.body.commune && tache.kind === 'code' ? 1 : 0),
    cliEdit.cliId || null, cliEdit.cliName || null,
    new Date().toISOString(), tache.id,
  );
  /* La chaîne : absente du corps, on garde — mais elle tombe avec l'auto-push, comme le vérificateur. */
  const chaineEnvoyee = (req.body || {}).verify_chain;
  const pousse = auto_push == null ? tache.auto_push : (auto_push ? 1 : 0);
  const chaine = tache.kind === 'code' && pousse ? (chaineEnvoyee === undefined ? tache.verify_chain || null : chaineVerif.normaliserChaine(chaineEnvoyee)) : null;
  const skillEnvoye = (req.body || {}).verify_chain_skill;
  // Les tests et leur scénario attendu : modifiables tant que l'étape tests n'a pas démarré, figés ensuite.
  const etapeTests = ((chaineVerif.resume(tache.id) || {}).scenario) || null;
  const scenEnvoye = etapeTests && etapeTests.demarre ? undefined : (req.body || {}).verify_chain_scenario;
  db.prepare('UPDATE task SET verify_chain = ?, verify_chain_skill = ?, verify_chain_scenario = ? WHERE id = ?').run(chaine,
    chaine ? (skillEnvoye === undefined ? tache.verify_chain_skill || null : chaineDiag.normaliserSkill(skillEnvoye)) : null,
    chaine ? (scenEnvoye === undefined ? tache.verify_chain_scenario || null : chaineScen.normaliserScenario(scenEnvoye)) : null,
    tache.id);
  // Un vérificateur retiré de la chaîne (ou la chaîne entière) : ce qu'il avait lancé s'arrête.
  if (chaine !== (tache.verify_chain || null)) chaineVerif.apresEdition(tache.id);
  /* « …puis converger » : modifiable à tout moment. Sur une session déjà lancée, c'est le prochain lancement complet
     qui converge — tant qu'elle n'a pas déjà convergé (`workflow.aConverge`). */
  if (tache.kind === 'code' && (req.body || {}).converge_after !== undefined) {
    db.prepare('UPDATE task SET converge_after = ? WHERE id = ?').run(req.body.converge_after ? 1 : 0, tache.id);
  }
  // « Critères d'abord » : absent du body → gardé. Décocher ne supprime rien : les versions restent, la session ne les lit plus.
  if (tache.kind === 'code' && !tache.agent_id && (req.body || {}).criteria_first !== undefined) {
    db.prepare('UPDATE task SET criteria_first = ? WHERE id = ?').run(req.body.criteria_first ? 1 : 0, tache.id);
  }
  savePiecesEtImages('task', tache.id, req.body || {});
  if (connaissanceEdit !== undefined) db.prepare('UPDATE task SET knowledge_agent_uid = ? WHERE id = ?').run(connaissanceEdit, tache.id);
  // Après une éventuelle recréation des cibles : celles-ci repartent sans handle.
  applySessionId('task_target', 'task_id', tache.id, sessionId, taskTargets(tache.id));
  chantiers.rattacherDepuisFormulaire((req.body || {}).workspace_uid, 'task', tache.id);
  // Session en discussion : un prompt ou des dépôts modifiés périment les accords déjà donnés, et le fil le dit.
  fil.noterModification(tache, compositionAvant);
  res.json({ ...taskById(tache.id), targets: taskTargets(tache.id), context_repos: taskContextRepos(tache.id) });
}));
/* LA CHAÎNE DE VALIDATION : son état (la carte le lit aussi dans la liste), et « Relancer » — les côtés
   cassés oublient leurs échecs, la chaîne repart de ce qui n'est pas vert. */
app.get('/api/tasks/:id/chaine', wrap((req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  res.json(chaineVerif.resume(Number(req.params.id)));
}));
app.post('/api/tasks/:id/chaine/relancer', wrap(async (req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  res.json(await chaineVerif.relancer(Number(req.params.id)));
}));
// « Corriger avec l'agent » : la session reprend l'échec de l'étape `index` (branche rouge) et corrige.
// La consigne qui partirait, à relire et ajuster avant de lancer ; `consigne` dans le corps : la version ajustée.
app.get('/api/tasks/:id/chaine/corriger', wrap((req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  res.json(chaineVerif.apercuCorrection(Number(req.params.id), Number(req.query.index)));
}));
// « Couvert selon l'IA » : `decision` = confirmer | rejeter (avec `raison`, obligatoire).
app.post('/api/tasks/:id/chaine/couvert', wrap(async (req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  const b = req.body || {};
  res.json(await chaineVerif.deciderCouvert(Number(req.params.id), { decision: b.decision, raison: b.raison }));
}));
// « Mettre à jour avec la base et relancer » : sans IA si le merge est propre, par la session en conflit.
app.post('/api/tasks/:id/chaine/maj-base', wrap(async (req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  res.json(await chaineVerif.rattraper(Number(req.params.id)));
}));
app.post('/api/tasks/:id/chaine/corriger', wrap(async (req, res) => {
  if (!taskById(Number(req.params.id))) throw new Error(t('err.session-introuvable'));
  res.json(await chaineVerif.corriger(Number(req.params.id), Number(req.body && req.body.index), { consigne: req.body && req.body.consigne }));
}));
app.delete('/api/tasks/:id', wrap((req, res) => {
  /* LA SESSION D'UN COLLÈGUE NE SE SUPPRIME PAS : la supprimer ici retirerait son fichier du
     dépôt, et la ligne disparaîtrait chez son auteur au `pull` suivant. On la range. */
  const aSupprimer = taskById(Number(req.params.id));
  if (aSupprimer) exigerProprietaire('task', aSupprimer);
  tasks.supprimerTask(req.params.id);
  chaineScen.nettoyerSession(Number(req.params.id));   // ses worktrees de tests
  res.json({ ok: true });
}));
/* Ranger / ressortir une session. Volontairement séparé de PUT /tasks/:id : c'est un geste
   de rangement, qui doit rester possible sur une session en cours d'exécution — le PUT, lui,
   refuse d'éditer une session lancée. */
/* Partager CETTE session-là, ou cesser de la partager. Volontairement à côté de `/hidden` : ce
   sont les deux gestes qu'on fait sur une session sans y toucher — l'un est pour soi, l'autre
   pour l'équipe. */
app.post('/api/tasks/:id/share', wrap((req, res) => {
  const t2 = taskById(Number(req.params.id));
  if (!t2) throw new Error(t('err.session-introuvable'));
  const shared = basculerPartage('task', 'task', t2, req.body && req.body.shared);
  res.json({ ok: true, shared, task: taskById(t2.id) });
}));
/* « DEMANDER À UN COLLÈGUE » (`session/demande.js`) : l'auteur d'une session arrêtée sur une question ou un plan
   désigne qui doit y répondre. Demander, c'est partager : la session part dans le dépôt de données si elle n'y
   était pas — sans quoi le collègue ne la verrait jamais. `a` vide retire la demande. */
app.get('/api/equipe/collegues', wrap((req, res) => { res.json({ collegues: demande.collegues() }); }));
app.post('/api/tasks/:id/demander', wrap((req, res) => {
  const t2 = taskById(Number(req.params.id));
  if (!t2) throw new Error(t('err.session-introuvable'));
  exigerProprietaire('task', t2);
  const qui = String((req.body && req.body.a) || '').trim();
  if (!qui) { demande.retirer(t2.id); return res.json({ ok: true, task: taskById(t2.id) }); }
  demande.poser(t2.id, { a: qui, note: req.body && req.body.note });
  if (!t2.shared) basculerPartage('task', 'task', t2, 1);
  else db.prepare("INSERT INTO store_sale (tbl, rid) SELECT 'session_message', rowid FROM session_message WHERE session_uid = ?").run(t2.uid);
  res.json({ ok: true, task: taskById(t2.id) });
}));
app.post('/api/tasks/:id/hidden', wrap((req, res) => {
  const t2 = taskById(Number(req.params.id));
  if (!t2) throw new Error(t('err.session-introuvable'));
  const hidden = (req.body && req.body.hidden) ? 1 : 0;
  prefLocale.ecrire('task', t2.uid, 'hidden', hidden ? '1' : null);
  db.prepare('UPDATE task SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), t2.id);
  res.json({ ok: true, hidden });
}));
/* MÊME HISTOIRE QUE POUR UNE REVIEW, ET MÊME REMÈDE (cf. `diffDeLaMr`). `target.diff_path` est
 * un fichier de la machine qui a fait tourner l'agent : le poste qui REÇOIT la session ne l'a
 * pas, et il ouvrait « Voir le diff » sur du vide.
 *
 * Un repli existait pourtant — `branchDiff` — mais il comparait `origin/<base>...HEAD`, et HEAD
 * c'est la branche sur laquelle le clone se trouve, pas celle de la session. Sur le poste
 * d'origine il ne servait jamais (le fichier est là) ; ailleurs, il répondait le diff d'un
 * travail sans rapport, ou rien. On vise donc le COMMIT de la session — celui-là même que
 * l'arbre affiche à côté, pour que les deux parlent de la même version.
 */
async function diffDeLaCible(tg, cwdConnu = null) {
  const garde = tg.diff_path ? readFileSafe(tg.diff_path) : null;
  if (garde) return garde;
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
  if (!repo && !cwdConnu) return null;
  try {
    let cwd = cwdConnu || git.cloneDirFor(getConfig(), repo);
    const base = `origin/${tg.base_branch || 'main'}`;
    const vise = async () => (tg.commit_sha && await git.refExists(cwd, tg.commit_sha)
      ? tg.commit_sha
      : (tg.branch && await git.refExists(cwd, `origin/${tg.branch}`) ? `origin/${tg.branch}` : null));
    let ref = await vise();
    /* LE CLONE PEUT ÊTRE EN RETARD : la branche de la session a été poussée après le dernier
       fetch de ce poste. On ne va chercher qu'à ce moment-là. */
    if (repo && (!ref || !await git.refExists(cwd, base))) {
      cwd = await git.ensureRepo(getConfig(), repo, () => {});
      ref = await vise();
    }
    if (!ref || !await git.refExists(cwd, base)) return null;
    return await git.diffTroisPoints(cwd, base, ref);
  } catch { return null; }
}
// Diff d'UN projet de la session.
app.get('/api/tasks/:id/targets/:tid/diff', wrap(async (req, res) => {
  const tg = targetById(Number(req.params.id), Number(req.params.tid));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  res.json({ diff: await diffDeLaCible(tg), project: tg.project, branch: tg.branch });
}));
/* Viewer plein écran d'un projet de session : MÊMES trois routes que pour une MR
   (`viewerPayload` / `viewerFile` / `viewerFileDiff`), donc le front réutilise le
   même composant en changeant seulement la base d'URL. */
app.get('/api/tasks/:id/targets/:tid/diffview', wrap(async (req, res) => {
  const tg = targetById(Number(req.params.id), Number(req.params.tid));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  if (demoDiff.isDemo()) {
    res.json({ ...demoDiff.viewFor(demoMrDe(tg)), project: tg.project, branch: tg.branch });
    return;
  }
  const ctx = targetCloneCtx(tg);
  /* Le diff produit par la session est stocké ; s'il manque — session ancienne, ou session
     REÇUE de l'équipe —, on le recalcule entre la branche de départ et le commit de la
     session, qui est justement la référence que `ctx` affiche. */
  const diff = await diffDeLaCible(tg, ctx.cwd);
  res.json({
    ...(await viewerPayload(ctx, { diff: diff || '', source: tg.branch })),
    project: tg.project, branch: tg.branch,
  });
}));
app.get('/api/tasks/:id/targets/:tid/file', wrap(async (req, res) => {
  const tg = targetById(Number(req.params.id), Number(req.params.tid));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  if (demoDiff.isDemo()) { res.json(demoDiff.fileFor(demoMrDe(tg), String(req.query.path || ''))); return; }
  res.json(await viewerFile(targetCloneCtx(tg), String(req.query.path || '')));
}));
app.get('/api/tasks/:id/targets/:tid/filediff', wrap(async (req, res) => {
  const tg = targetById(Number(req.params.id), Number(req.params.tid));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  if (demoDiff.isDemo()) { res.json(demoDiff.fileDiffFor(demoMrDe(tg), String(req.query.path || ''))); return; }
  res.json(await viewerFileDiff(targetCloneCtx(tg), String(req.query.path || '')));
}));
/* Historique des ITÉRATIONS d'un projet de session : une entrée par passe, avec le
   prompt réellement envoyé et le retour de l'agent. `?n=` renvoie une passe précise. */
app.get('/api/tasks/:id/targets/:tid/passes', wrap((req, res) => {
  const tg = targetById(Number(req.params.id), Number(req.params.tid));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  /* `planned` : la vue « Lire le plan » remplace alors « Préparer un suivi » par le bloc de retours
     du plan — on relit un plan pour le corriger ou l'approuver, pas pour lui envoyer un suivi. */
  res.json({ ...passesPayload('task', tg.id, Number(req.params.id), req.query.n, `${tg.project} — ${tg.branch}`, tg.output_path), planned: tg.status === 'planned' });
}));
app.post('/api/tasks/:id/reconcile', wrap((req, res) => {
  const t2 = taskById(Number(req.params.id));
  if (!t2) throw new Error(t('err.session-introuvable'));
  if (t2.kind !== 'code') throw new Error(t('err.reconcile-code-only'));
  res.json(jobs.startReconcileJob(t2.id));
}));
/* `targets` (facultatif) restreint la passe à certains projets de la session. Sans lui, toute
   la session part — comportement d'origine. Sert au bouton « Lancer » de chaque projet et à
   « relancer les projets en échec ». */
app.post('/api/tasks/:id/run', wrap(async (req, res) => {
  const tache = taskById(Number(req.params.id));
  if (!tache) throw new Error(t('err.session-introuvable'));
  /* La session de validation d'une session hors dépôt n'a rien à coder : la relancer recoderait la demande dans le
     clone de Mergerie. On la relance depuis sa session hors dépôt ; sa chaîne, elle, se relance ici. */
  if (tache.local_task_id) { const e = new Error(t('err.chaine.local-run', { id: tache.local_task_id })); e.code = 'BUSY'; throw e; }
  const targetIds = normalizeTargetIds(tache.id, req.body && req.body.targets);
  if (tache.kind === 'code') {
    for (const tg of db.prepare('SELECT * FROM task_target WHERE task_id = ?').all(tache.id)) {
      if (targetIds && !targetIds.includes(tg.id)) continue;
      if (tg.recreate_branch) continue;   // recréée depuis sa base : ce que porte l'ancienne branche ne sera pas repris
      await gardeConfigAgent(db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id), tg.branch, tg.base_branch, req.body);
    }
  } else if (tache.kind === 'explore') {
    /* plan_secure.md, lot A, point 6 : la branche explorée peut réécrire les règles de l'agent
       tout autant qu'une branche codée — `gardeConfigAgent` n'était appelé que pour `kind ===
       'code'`. `base` volontairement omis (pas `tg.base_branch`, qui vaut ici la branche
       explorée elle-même, posée par `runExploration`) : le garde retombe sur la branche par
       défaut du dépôt, la seule comparaison qui ait un sens pour une exploration. */
    for (const tg of db.prepare('SELECT * FROM task_target WHERE task_id = ?').all(tache.id)) {
      if (targetIds && !targetIds.includes(tg.id)) continue;
      if (!tg.branch) continue;   // pas de branche choisie : l'exploration prendra le défaut, rien à comparer
      await gardeConfigAgent(db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id), tg.branch, null, req.body);
    }
  }
  // Lancer à la main annule le lancement programmé : la session ne doit pas partir deux fois.
  jobs.programmation.programmer('task', tache.uid, 'run', null);
  /* Le lancement complet d'une session « …puis converger » converge : coder, pousser, ouvrir la MR, boucler. La case
     peut avoir été cochée après un premier lancement (à l'édition). Une fois la session convergée, une relance reste
     une relance — la convergence se redemande depuis la carte. */
  /* « PLANIFIER D'ABORD » PASSE AVANT : tant que rien n'est codé, le lancement rend le plan ; la convergence suit
     l'approbation (« Approuver et coder », runners/task.js). Sans cela, la convergence codait directement. */
  const planAFaire = tache.kind === 'code' && tache.plan_first
    && !db.prepare("SELECT 1 FROM task_target WHERE task_id = ? AND commit_sha IS NOT NULL AND commit_sha <> '' LIMIT 1").get(tache.id);
  // « CRITÈRES D'ABORD » passe avant tout : tant qu'aucune liste n'est validée, le lancement relève les critères.
  const critAFaire = criteres.aRelever(tache);
  if (tache.kind === 'code' && tache.converge_after && !planAFaire && !critAFaire && !targetIds && (tache.status === 'new' || !workflow.aConverge(tache))) {
    return res.json(jobs.startConvergeSessionJob(tache.id, parseConvergeOpts({})));
  }
  res.json(jobs.startTaskJob(tache.id, 'run', targetIds ? { targetIds } : {}));
}));
// « Converger » une session de dev : du prompt à la/les MR convergée(s). L'IA code,
// pousse, crée la MR, puis lance la boucle de convergence (par projet, en série).
app.post('/api/tasks/:id/converge', wrap((req, res) => {
  const task = taskById(Number(req.params.id));
  if (!task) throw new Error(t('err.session-introuvable'));
  if (task.kind !== 'code') throw new Error(t('err.converge-session-code-only'));
  // Converger code : pas avant que les critères soient validés (la convergence ne les relève pas).
  if (criteres.aRelever(task)) throw criteres.erreur('converger-avant');
  res.json(jobs.startConvergeSessionJob(task.id, parseConvergeOpts(req.body)));
}));
