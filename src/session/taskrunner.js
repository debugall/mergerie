'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('node:child_process');
const db = require('../db');
const localsession = require('../data/localsession');
const { getConfig } = require('../data/config');
const { TASKS_DIR, ensureDir, slugify } = require('../core/paths');
const git = require('../git/git');
const forge = require('../forge');
const integrite = require('../git/integrite');
const localrepos = require('../git/localrepos');
const configagent = require('../data/configagent');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const protocolesecret = require('../core/protocolesecret');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const agentsession = require('../agent/session');
const questions = require('../agent/questions');
const specTicket = require('./spec');
const planJira = require('./plan');
const jiraplan = require('../integrations/jiraplan');
const jiraspec = require('../integrations/jiraspec');
const { avecConsignes, avecChantier, blocPerimetre } = require('../core/prompts');
const { dossierSousRacine, retirerSousRacine, lienSousRacine, ecrireSousRacine } = require('../core/ecriture-sure');
const connaissanceJointe = require('../agent/connaissance-jointe');
const decisionsChantier = require('../notes/chantiers-decisions');
const agentpass = require('../agent/pass');
const protocol = require('../agent/protocol');
const { etat } = require('../data/localstate');
const { optionsFor } = require('../agent/profile/prompt');
const reprise = require('./reprise');
const apresMergeSession = require('./apres-merge');
const apres = require('../agent/profile/apres');
const demoAgents = require('../demo/agents');
const pieces = require('../agent/pieces');
const mrsSession = require('./mrs');
const verifyrun = require('../verify/verifyrun');
const commune = require('./commune');
const demande = require('./demande');
const espace = require('./espace');
const criteres = require('./criteres');
const retouchesIntention = require('../review/retouches-intention');
const { t, deNom } = require('../core/i18n');

const WORK_REL = 'ai-dev-tools-internal';

function safeParseQuestions(json) { try { return JSON.parse(json) || []; } catch { return []; } }

function taskDir(taskId) {
  return ensureDir(path.join(TASKS_DIR, String(taskId)));
}

// Écrit le dernier message de l'agent d'un projet dans un fichier et le référence sur la
// cible. Best-effort : ne doit jamais faire échouer la session pour un souci d'écriture.
/* Retour de l'agent pour UNE passe. On enregistre l'itération complète (prompt envoyé +
   retour) dans l'historique, et `output_path` continue de pointer la plus récente. */
function saveAgentOutput(taskId, targetId, text, meta = {}) {
  const { n, uid, outPath } = agentpass.record('task', taskId, targetId, {
    kind: meta.kind || 'run', prompt: meta.prompt, text, costUsd: meta.costUsd,
  });
  if (outPath) setTarget(targetId, { output_path: outPath });
  /* JUSQU'OÙ LA CONVERSATION LOCALE EST ALLÉE. Ce repère ne vaut que pour l'agent de CETTE
     machine, donc il reste ici : il sert à reconnaître, au tour suivant, les itérations que
     quelqu'un d'autre a faites entre-temps. */
  if (uid && meta.unitUid) etat.ecrire('session', meta.unitUid, 'derniere_passe', uid);
  // Le numéro sert à revenir annoter la passe une fois le commit fait (ses deux bornes).
  return n;
}

// Les projets d'une session. Une session « codage » les traite l'un après l'autre ;
// une session « exploration » les regarde tous ensemble.
function targetsOf(taskId) {
  /* Le handle de session est recollé depuis `local_session` : il ne vaut que dans le
     `~/.claude` de cette machine, donc il a quitté la table partagée. Tout ce qui suit
     continue de lire `tg.session_key` sans rien savoir du déménagement. */
  const poignees = localsession.carte('task_target');
  return db.prepare(`SELECT tt.*, repo.project AS project, repo.url AS url, repo.forge AS forge
    FROM task_target tt JOIN repo ON repo.id = tt.repo_id
    WHERE tt.task_id = ? ORDER BY tt.id`).all(taskId)
    .map((tg) => localsession.resoudre('task_target', tg, poignees));
}

/* LES TROIS CHAMPS DE SESSION SONT DÉTOURNÉS VERS `local_session`. On les accepte ici plutôt que
   d'obliger chaque appelant à savoir où ils vivent : `setTarget` est appelé à huit endroits, et
   la règle « le handle ne voyage pas » doit tenir même si l'un d'eux est ajouté demain. */
const CHAMPS_SESSION = ['session_key', 'session_backend', 'session_cwd', 'contexte'];

function setTarget(id, fields) {
  const session = {};
  const reste = {};
  for (const [k, v] of Object.entries(fields)) {
    if (CHAMPS_SESSION.includes(k)) session[k] = v; else reste[k] = v;
  }
  if (Object.keys(session).length) {
    const ligne = db.prepare('SELECT uid FROM task_target WHERE id = ?').get(id);
    if (ligne) {
      const avant = localsession.lire('task_target', ligne.uid);
      localsession.ecrire('task_target', ligne.uid, { ...avant, ...session });
    }
  }
  const keys = Object.keys(reste);
  if (!keys.length) return;
  const sql = `UPDATE task_target SET ${keys.map((k) => `${k} = @${k}`).join(', ')}, updated_at = @updated_at WHERE id = @id`;
  db.prepare(sql).run({ ...reste, id, updated_at: new Date().toISOString() });
}

// Statut global d'une session = agrégat de ses projets (le plus « en retard » gagne,
// une erreur quelque part rend la session en erreur).
function syncTaskStatus(taskId) {
  /* « Inchangé » (session commune : un dépôt que l'agent n'a pas eu à toucher) ne pèse pas : ni attente, ni échec,
     ni travail à pousser. */
  const st = db.prepare('SELECT status FROM task_target WHERE task_id = ?').all(taskId).map((r) => r.status).filter((s) => s !== 'unchanged');
  let status = 'new';
  if (st.length) {
    if (st.includes('error')) status = 'error';
    // needs_input = ATTENTE (ni succès ni échec) : prioritaire dès qu'aucune erreur, pour
    // que la session s'affiche « en attente de tes réponses » et n'entre dans aucun compteur d'échec.
    else if (st.includes('needs_input')) status = 'needs_input';
    // Un plan attend son approbation : même nature d'attente, et rien ne repart seul.
    else if (st.includes('planned')) status = 'planned';
    else if (st.every((s) => s === 'pushed')) status = 'pushed';
    else if (st.every((s) => s === 'pushed' || s === 'committed')) status = 'committed';
    else if (st.some((s) => s === 'pushed' || s === 'committed')) status = 'committed';
  }
  db.prepare('UPDATE task SET status = ?, updated_at = ? WHERE id = ?')
    .run(status, new Date().toISOString(), taskId);
  // « Demandé à un collègue » ne survit pas à l'attente : la session repart, la demande n'a plus d'objet.
  demande.solder(taskId, status);
}

/* Les pièces jointes de la session, copiées dans le dossier de travail de l'agent : il ne voit
   que son clone. La règle « consigne initiale + suivi en cours » vit dans `pieces.js`, partagée
   avec les trois autres saveurs. */
/* Les pièces jointes, puis la connaissance d'un agent de domaine jointe à la session (une pièce de plus, écrite par
   Mergerie) : codage, exploration et session commune passent tous par ici, premières passes comme suivis. */
function attachImages(task, cwd, onLog, { imageIds } = {}) {
  dossierSousRacine(cwd, WORK_REL);   // un dossier interne qui serait un lien : refusé avant toute copie
  return pieces.blocPrompt('task', task.id, { ids: imageIds, dest: cwd, sousDossier: WORK_REL, onLog })
    + connaissanceJointe.bloc(task, { dest: cwd, sousDossier: WORK_REL, onLog });
}

/* ---------- Réconcilier l'état affiché avec l'état réel des branches ----------
   Un projet peut échouer APRÈS son commit (push refusé, réseau coupé) : le travail existe dans
   le clone, mais la cible reste « erreur », donc sans diff, sans bouton Pousser ni Créer la MR.
   Relancer la session le réparerait — au prix d'un appel IA par dépôt, pour du travail déjà fait.
   Ici on ne fait que REGARDER : la branche a-t-elle des commits d'avance sur sa base ? Si oui, on
   rétablit l'état qui aurait dû être écrit. Aucun appel IA, et rien n'est maquillé : une branche
   réellement vide reste en erreur. */
/* `statuts` : quels projets inspecter (par défaut ceux en erreur — le cas d'origine). `siRien` :
   statut à poser quand la branche ne porte RIEN. Sert au « j'ai répondu au terminal » : un projet
   qui attendait une réponse ne doit pas rester en attente quand on vient de dire le contraire, et
   la branche est le seul témoin de ce qui s'est passé dehors. */
async function reconcileTargets(task, onLog = () => {}, { statuts = ['error'], targetIds = null, siRien = null } = {}) {
  const cfg = getConfig();
  const voulus = Array.isArray(targetIds) && targetIds.length ? targetIds.map(Number) : null;
  const cibles = targetsOf(task.id)
    .filter((tg) => statuts.includes(tg.status) && (!voulus || voulus.includes(tg.id)));
  if (!cibles.length) { onLog(t('log.task.reconcile-none')); return { repaired: 0, checked: 0 }; }
  let repaired = 0;
  for (const tg of cibles) {
    onLog(`──────── ${tg.project} · ${tg.branch} ────────`);
    try {
      const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
      if (!repo) { onLog(t('log.task.repo-missing')); continue; }
      const cwd = await git.ensureRepo(cfg, repo, onLog);
      await git.ensureCleanWorktree(cwd, onLog);
      const base = tg.base_branch || await git.defaultBranch(cwd);

      /* On ne réaligne JAMAIS sur origin ici : le cas le plus fréquent est justement un commit
         local que le push n'a pas emporté. Se caler sur la branche distante le détruirait. */
      if (await git.refExists(cwd, `refs/heads/${tg.branch}`)) await git.checkoutBranch(cwd, tg.branch, onLog);
      else if (await git.refExists(cwd, `origin/${tg.branch}`)) await git.createBranchFrom(cwd, tg.branch, `origin/${tg.branch}`, onLog);
      else { onLog(t('log.task.branch-nowhere')); continue; }

      const avance = await git.aheadOf(cwd, base);
      if (!avance) {
        onLog(t('log.task.no-ahead', { base }));
        // Rien sur la branche : on ne laisse pas le projet dans un état qu'il n'a plus.
        if (siRien) setTarget(tg.id, { status: siRien, last_error: null });
        continue;
      }

      const sha = await git.headSha(cwd);
      const diff = await git.branchDiff(cwd, base);
      const dpath = path.join(ensureDir(path.join(taskDir(task.id), String(tg.id))), 'diff.patch');
      fs.writeFileSync(dpath, diff, 'utf8');
      const pousse = await git.isPushed(cwd, tg.branch);
      setTarget(tg.id, {
        base_branch: base, commit_sha: sha, diff_path: dpath,
        push_command: `git push -u origin ${tg.branch}`,
        last_error: null, status: pousse ? 'pushed' : 'committed',
      });
      repaired += 1;
      onLog(t(pousse ? 'log.task.reconcile-pushed' : 'log.task.reconcile-ready', { n: avance, count: avance, base }));
    } catch (e) {
      onLog(t('log.task.project-error', { project: tg.project, message: e.message })); // un projet illisible n'empêche pas les autres
    }
  }
  syncTaskStatus(task.id);
  onLog(t('log.task.reconciled', { done: repaired, total: cibles.length }));
  return { repaired, checked: cibles.length };
}

/* LE MESSAGE RENSEIGNÉ APRÈS COUP DOIT QUAND MÊME S'APPLIQUER. Le geste courant : on lance une
   session, on voit passer un commit mal nommé, on remplit le champ « message de commit » et on
   relance. L'IA constate alors que tout est déjà fait et ne commite RIEN — le commit gardait
   donc son ancien message, et le champ qu'on venait de remplir ne servait à rien. On renomme
   donc le dernier commit, sans toucher à ce qu'il contient.

   SAUF S'IL EST DÉJÀ PARTI : renommer un commit poussé, c'est réécrire une histoire que la
   forge — et peut-être une merge request, et peut-être un collègue — a déjà. On le dit alors,
   plutôt que de le faire en silence ou de se taire ; le geste appartient à qui le lit. */
async function reappliquerMessage(cwd, branch, message, onLog = () => {}) {
  if (await git.refExists(cwd, `origin/${branch}`)) {
    onLog(t('log.task.msg-published', { branch }));
    return 'publie';
  }
  if (!await git.renommerDernierCommit(cwd, message, onLog)) return 'inchange';
  onLog(t('log.task.msg-updated', { message }));
  return 'renomme';
}

/* ================= CODAGE ================= */

/* LE NONCE DES BLOCS <<<QUESTIONS>>> D'UNE TÂCHE (plan_secure.md, lot D, point 1). À la
   différence de celui d'un rapport de review (un par RUN, tiré au hasard dans `nonceRun()`),
   celui-ci doit rester LE MÊME d'une passe à l'autre : sur une session reprise (suivi, réponse
   aux questions), la consigne n'est envoyée qu'à la CRÉATION de la session — l'agent la garde
   en mémoire, mais aucune passe suivante ne la réémet, donc le parseur d'une passe suivante doit
   reconnaître le nonce que l'agent a gardé, pas en attendre un nouveau qu'il n'a jamais vu.
   Dérivé de l'id de la tâche PAR HMAC (`core/protocolesecret.js`, revue de add-secure-layer-2) :
   un simple hachage de l'id, sans secret, se précalcule pour tous les ids plausibles depuis un
   fichier que l'agent lirait ; l'HMAC ferme ce calcul derrière le secret de ce poste. */
const nonceQuestionsTache = (task) => protocolesecret.hmac(`questions-${task && task.id}`, 12);
const nonceDecisionsTache = (task) => protocolesecret.hmac(`decisions-${task && task.id}`, 12);
/* LES DÉCISIONS DES CHANTIERS de la session (`workspace.md` § 8), sous un budget COMMUN à tous ses
   chantiers ; '' hors chantier. Le nombre transmis est retenu sur la session — sa carte le dit. Une passe
   qui code peut en PROPOSER (`proposer`) : elles reviennent « proposées », jamais actives d'office. Une
   erreur ici ne coûte jamais la passe : le prompt part sans le bloc. */
function chantierTache(task, { proposer = false } = {}) {
  if (!task || !task.id) return '';
  try {
    const repoIds = db.prepare('SELECT repo_id FROM task_target WHERE task_id = ?').all(task.id).map((r) => r.repo_id);
    const b = decisionsChantier.blocPour('task', task.id, { repoIds });
    decisionsChantier.noterTransmises('task', task.id, b.chantiers.length ? b.n : null);
    if (!b.texte) return '';   // hors chantier, ou aucune décision à transmettre : rien dans le prompt
    return proposer ? `${b.texte}\n\n${decisionsChantier.instruction(nonceDecisionsTache(task))}` : b.texte;
  } catch { return ''; }
}

/* Prompt de dev et message de commit d'une session : UNE seule définition, partagée
   par la session « normale » (runTask) et la session « convergée » (converge.js).
   Le jour où on affine ce prompt — c'est le cœur produit — les deux chemins suivent. */
function buildCodePrompt(task) {
  const base = avecChantier(avecConsignes(`${t('task.prompt.code', { ici: ICI(task) })}\n\n${task.prompt}${criteres.blocPrompt(task, { pour: 'code' })}`, consignesSession(task)), chantierTache(task, { proposer: true }));
  // Option « l'IA peut poser des questions » : on ajoute la consigne du bloc <<<QUESTIONS>>>.
  return task && task.ask_questions ? base + questions.questionsInstruction(nonceQuestionsTache(task)) : base;
}

/* « PLANIFIER D'ABORD » : la première passe LIT et rend un plan, elle ne code pas. Le plan est relu
   par un humain sur la carte, puis « Approuver et coder » reprend la même session d'agent — qui a
   déjà lu le dépôt et sait ce qu'elle a proposé. Pas de bloc de questions ici : le plan est
   l'endroit où l'agent pose ses questions ouvertes, et la remarque d'approbation y répond. */
function buildPlanPrompt(task) {
  return avecChantier(avecConsignes(`${t('task.prompt.plan', { ici: ICI(task) })}\n\n${t('task.prompt.tache')}${task.prompt}${criteres.blocPrompt(task, { pour: 'plan' })}`, consignesSession(task)), chantierTache(task));
}
/* RÉVISER LE PLAN : les retours du relecteur, sans approbation. La même session relit son plan, les
   intègre et rend le PLAN COMPLET réécrit — toujours sans toucher aux fichiers. On approuve ensuite,
   ou on renvoie d'autres retours : autant de tours que nécessaire. */
const promptRevisionPlan = (retours) => `${t('task.prompt.plan-revision')}\n\n${t('task.prompt.retours')}${retours}`;
const promptApprobationPlan = (task, remarque) => avecChantier(avecConsignes(t('task.prompt.plan-approuve', { ici: ICI(task) })
  + (remarque ? `\n\n${t('task.prompt.remarque')}${remarque}` : ''), consignesSession(task)), chantierTache(task, { proposer: true }));

/* REPRENDRE UNE CONVERSATION QUI S'EST TENUE AILLEURS.
 *
 * Le handle de session de l'agent ne vaut que dans le `~/.claude` de la machine qui l'a
 * ouvert : il ne voyage pas, et il n'aurait aucun sens ailleurs. Le collègue qui reçoit une
 * session de codage et y envoie un suivi repart donc d'un agent NEUF — qui ne recevait que
 * « applique cette correction », sans la tâche d'origine ni rien de ce qui s'est dit avant.
 * L'agent devinait ce qu'il pouvait.
 *
 * Ce qui VOYAGE, en revanche, ce sont les itérations : la demande et le retour de l'agent de
 * chacune sont partagés, fichier par fichier. On reconstitue donc la conversation à partir
 * d'elles et on la réinjecte en tête du prompt. Ce n'est pas la mémoire de l'agent — c'est sa
 * transcription, et c'est tout ce qui peut traverser une machine.
 *
 * BORNÉE, et par la FIN : un retour d'agent fait volontiers vingt mille caractères, et six
 * itérations dépasseraient la fenêtre de n'importe quel modèle. On garde les plus RÉCENTES —
 * c'est la suite de la conversation qu'on reprend — et on DIT ce qu'on a coupé, plutôt que de
 * laisser croire à un historique complet.
 */
const REINJECTION_MAX = 24000;        // caractères de transcription réinjectés, au total
const REINJECTION_PASSE_MAX = 4000;   // …dont au plus autant pour un seul retour d'agent

function transcriptionDesPasses(taskId, unitId) {
  let passes = [];
  try { passes = agentpass.list('task', taskId, unitId); } catch { return ''; }
  return redigerTranscription(taskId, unitId, passes,
    t('task.prompt.transcription.titre'), t('task.prompt.transcription.avert'));
}

/* ET L'INVERSE : UNE CONVERSATION LOCALE QUI A PRIS DU RETARD.
 *
 * Le collègue itère à son tour, sa passe arrive par la synchro, et l'agent d'ici — dont la
 * session, elle, est bien reprenable — ne l'a jamais vue : il repart de l'état où IL avait
 * laissé les choses, alors que la branche porte désormais le travail de quelqu'un d'autre.
 * C'est le cas symétrique du précédent, et le plus traître : tout a l'air normal.
 *
 * On repère ces itérations avec le REPÈRE posé à chaque passe locale — l'uid de la dernière —
 * et on ne réinjecte que celles qui lui sont postérieures. Pas de repère (session d'avant cette
 * mécanique) : on ne réinjecte rien plutôt que de tout rejouer à un agent qui s'en souvient.
 */
function passesVenuesDAilleurs(taskId, tg) {
  let passes = [];
  try { passes = agentpass.list('task', taskId, tg.id); } catch { return []; }
  const repere = etat.lire('session', tg.uid, 'derniere_passe');
  if (repere) return passes.filter((p) => p.uid && p.uid > repere);
  /* PAS DE REPÈRE — une session commencée AVANT cette mécanique, c'est-à-dire toutes celles
     qui existent déjà. Sans rien de plus, elles n'auraient jamais de rattrapage : le repère ne
     se pose qu'à la première itération locale, et une passe arrivée AVANT elle lui serait
     antérieure, donc invisible pour toujours.
     On reconnaît alors une passe venue d'ailleurs à SON FICHIER : l'hydratation écrit
     `tasks/passes/<session>/pass-<uid>.md`, là où une passe produite ici s'écrit
     `output-v<n>.md` dans le dossier de son unité. Ce n'est pas un repère, c'est une trace —
     mais elle dit la même chose, et elle vaut rétroactivement. Dès la première itération
     locale, le repère prend le relais et cette lecture-là ne sert plus. */
  return passes.filter((p) => p.output_path && path.basename(p.output_path).startsWith('pass-'));
}

function rattrapageDesPasses(taskId, tg) {
  const manquantes = passesVenuesDAilleurs(taskId, tg);
  if (!manquantes.length) return '';
  return redigerTranscription(taskId, tg.id, manquantes,
    t('task.prompt.rattrapage.titre'), t('task.prompt.rattrapage.avert'));
}

function redigerTranscription(taskId, unitId, passes, titre, avertissement) {
  if (!passes.length) return '';
  const blocs = [];
  let total = 0;
  let omisesJusqua = 0;
  for (const p of [...passes].reverse()) {
    const complet = agentpass.get('task', taskId, unitId, p.n) || {};
    /* Les blocs de protocole (`<<<QUESTIONS>>>`, `<<<AGENT>>>`…) sont un canal de service :
       les réinjecter ferait rejouer leurs consignes à contretemps. */
    const retour = protocol.nettoyer(complet.output || '').trim();
    const abrege = retour.length > REINJECTION_PASSE_MAX
      ? `${retour.slice(0, REINJECTION_PASSE_MAX).trim()}\n${t('task.prompt.transcription.tronque')}`
      : retour;
    const bloc = `### ${t('task.prompt.transcription.iteration', { n: p.n })}\n\n${t('task.prompt.transcription.demande')}\n${String(p.prompt || '').trim() || t('task.prompt.transcription.non-conserve')}`
      + `\n\n${t('task.prompt.transcription.reponse')}\n${abrege || t('task.prompt.transcription.sans-retour')}`;
    if (blocs.length && total + bloc.length > REINJECTION_MAX) { omisesJusqua = p.n; break; }
    blocs.unshift(bloc);
    total += bloc.length;
  }
  return `## ${titre}${omisesJusqua
    ? t('task.prompt.transcription.omises', { n: omisesJusqua }) : ''}\n\n`
    + `${avertissement}\n\n`
    + nonFiable(t('task.prompt.nf.echanges'), blocs.join('\n\n'));
}

/* Relues à CHAQUE prompt et non mises en cache : on les change en réglages parce qu'on vient de
   voir ce qui manquait, et la session suivante doit en tenir compte sans redémarrer l'outil. */
/* …et celles du GROUPE du dépôt visé quand il en porte (`data/groupes.js`) : une session sur un
   micro-service reçoit les consignes de son groupe, pas celles d'un autre. */
const consignesPermanentes = (repoId) => require('../data/groupes').consignesPour(getConfig(), repoId);
/* LES CONSIGNES D'UNE PASSE DE SESSION : celles du dépôt principal — sauf en session commune, où l'agent travaille
   dans tous les dépôts : les consignes de chacun, regroupées (une seule fois quand elles sont les mêmes). */
function consignesSession(task) {
  if (!commune.estCommune(task)) return consignesPermanentes(depotPrincipal(task));
  const cibles = db.prepare('SELECT tt.id, tt.repo_id, tt.espace_nom, r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id').all(task.id);
  const noms = espace.nommer(cibles.map((c) => ({ id: c.id, chemin: c.project, nom: c.espace_nom || null })));
  return espace.consignesRegroupees(cibles.map((c) => ({ nom: noms.get(c.id), consignes: consignesPermanentes(c.repo_id) })));
}
// « dans ce dépôt » — ou, en session commune, dans tous ceux de l'espace.
const ICI = (task) => (commune.estCommune(task) ? t('task.prompt.ici.commune') : t('task.prompt.ici.depot'));
/* Le dépôt PRINCIPAL d'une session multi-dépôts : sa première cible. Un prompt composé pour
   toute la session ne peut porter qu'un jeu de consignes ; celles de la première cible valent. */
const depotPrincipal = (task) => {
  if (!task || !task.id) return null;
  const tg = db.prepare('SELECT repo_id FROM task_target WHERE task_id = ? ORDER BY id LIMIT 1').get(task.id);
  return tg ? tg.repo_id : null;
};
/* LE CHAMP « MESSAGE DE COMMIT » VAUT POUR TOUTE LA SESSION. Renseigné, il est la règle : le
   premier run, un suivi, la reprise après questions et les passes de convergence commitent tous
   sous ce message. C'est la demande de qui préfixe ses commits — une clé de ticket, une
   convention d'équipe : un suivi qui repartirait sur sa propre première ligne casserait la règle
   au moment précis où l'on ne relit pas, et le commit fautif est déjà poussé.

   Laissé vide, chaque geste garde son défaut, qui dit ce qu'il vient de faire (`defaut`) ou, à
   défaut de défaut, la première ligne du prompt. */
function commitMessageFor(task, defaut) {
  const choisi = task && task.commit_message && task.commit_message.trim();
  if (choisi) return choisi;
  if (defaut) return defaut;
  return (((task && task.prompt) || '').split('\n')[0] || '').slice(0, 72);
}

// Exécute le prompt sur UN projet : place la branche, laisse l'IA modifier, commite.
// La branche de base n'est pas saisie : c'est la branche par défaut du dépôt.
/* `promptRepli` : ce qu'on envoie quand la session à reprendre s'avère introuvable et qu'il
   faut repartir de zéro. Ce n'est PAS toujours `promptText` : une demande de suivi (« applique
   cette correction ») ne se comprend pas sans la tâche d'origine, que la session perdue
   portait. Le défaut réinjecte donc ce contexte — mais un premier run le contient déjà, et le
   lui ajouter enverrait deux fois la même consigne, prompt de la tâche compris. */
/* DRY-RUN DE L'ÉTAPE TESTS : l'agent simulé écrit dans la zone que la consigne demande — un mot-clé du
   scénario attendu, comme `DRYRUN_COUVERT` : `DRYRUN_TESTS=session|tests|deux|json-invalide|modifie-existant|code`.
   `DRYRUN_ROUGE=1` nomme le test écrit `ROUGE-…` (la fixture le juge rouge), la correction le retire ;
   `DRYRUN_ROUGE=toujours`, jamais. `DRYRUN_COUVERT` cite un test qui existe ; `DRYRUN_COUVERT_ABSENT`, un
   test absent ; `DRYRUN_COUVERT_CHEMIN=<chemin>`, ce chemin. Chaque passe ne touche que son dossier (`cwd`) :
   `zone` dit laquelle c'est — la session (`avecTests` : une passe de dépôt de tests suit, c'est elle qui
   écrit `tests`, `modifie-existant` et répond « déjà couvert ») ou un dépôt de tests. */
function dryrunTests(prompt, cwd, taskId, { zone = 'session', avecTests = false } = {}) {
  const nonce = (prompt.match(/<<<COUVERT (\S+)/) || [])[1] || '';
  const correction = /(^|: )fix: /m.test(prompt);   // la consigne de correction ouvre sur « fix: » (dans « Demande de suivi : … »)
  const ligne = [...prompt.matchAll(/^- (\S+) : (\/.+) \((session|tests)\)$/gm)].find((m) => path.resolve(m[2]) === path.resolve(cwd));
  const ici = { project: ligne ? ligne[1] : '', chemin: cwd };
  const quoi = (prompt.match(/DRYRUN_TESTS=([\w-]+)/) || [])[1] || 'session';
  const rouge = (prompt.match(/DRYRUN_ROUGE=(\w+)/) || [])[1] || '';
  const nom = rouge ? `ROUGE-${taskId}.test.sh` : `scenario-${taskId}.test.sh`;
  const ecrire = (fichier, contenu) => { fs.mkdirSync(path.join(cwd, 'tests'), { recursive: true }); fs.writeFileSync(path.join(cwd, 'tests', fichier), contenu, 'utf8'); };
  const existant = () => {
    try { return String(execFileSync('git', ['ls-files', 'tests'], { cwd, encoding: 'utf8' })).split('\n').filter(Boolean)[0] || null; } catch { return null; }
  };
  const bloc = (par) => `# Tests (dry-run)\n\n<<<COUVERT ${nonce}\npar: ${par}\nraison: ${t('task.dryrun.deja-couvert')}\nCOUVERT ${nonce}>>>`;
  const repond = zone === 'tests' || !avecTests;   // « déjà couvert » : la passe du dépôt de tests s'il y en a une
  if (repond && !correction && /DRYRUN_COUVERT_CHEMIN=(\S+)/.test(prompt)) return bloc(`${ici.project}:${prompt.match(/DRYRUN_COUVERT_CHEMIN=(\S+)/)[1]}`);
  if (repond && /DRYRUN_COUVERT_ABSENT/.test(prompt) && !correction) return bloc(`${ici.project}:tests/absent-${taskId}.test.sh`);
  if (/DRYRUN_COUVERT(?!_)/.test(prompt)) return repond ? bloc(`${ici.project}:${existant() || 'README.md'}`) : t('task.dryrun.rien-a-ecrire');
  if (!repond && !correction && /DRYRUN_COUVERT/.test(prompt)) return t('task.dryrun.rien-a-ecrire');
  if (correction) {
    // La correction : les tests rouges retirés (sauf `toujours`), le JSON réparé ; `DRYRUN_FIX=code` touche aussi le code.
    const dir = path.join(cwd, 'tests');
    for (const f of (fs.existsSync(dir) ? fs.readdirSync(dir) : [])) {
      if (/^ROUGE-/.test(f)) {
        if (rouge === 'toujours') fs.appendFileSync(path.join(dir, f), `# encore rouge (${new Date().toISOString()})\n`);
        else fs.renameSync(path.join(dir, f), path.join(dir, f.replace(/^ROUGE-/, 'scenario-')));
      }
      if (/^data-.*\.json$/.test(f)) fs.writeFileSync(path.join(dir, f), '{ "ok": true }\n', 'utf8');
    }
    if (zone === 'session' && /DRYRUN_FIX=code/.test(prompt)) fs.appendFileSync(path.join(cwd, 'PROJ_TASK_DRYRUN.md'), '\n## correction du code (dry-run)\n', 'utf8');
    return t('task.dryrun.tests-corriges');
  }
  const pourTests = ['tests', 'deux', 'modifie-existant'].includes(quoi);
  const ecritIci = zone === 'tests' ? pourTests : (quoi !== 'tests' && quoi !== 'modifie-existant') || !avecTests;
  if (ecritIci) {
    if (quoi === 'json-invalide') ecrire(`data-${taskId}.json`, '{ invalide');
    else if (quoi === 'modifie-existant' && existant()) fs.appendFileSync(path.join(cwd, existant()), `\n# ${t('task.dryrun.modifie-par', { id: taskId })}\n`, 'utf8');
    else ecrire(nom, `#!/bin/sh\n# test dry-run de la session ${taskId}\nexit 0\n`);
  }
  if (zone === 'session' && quoi === 'code') fs.appendFileSync(path.join(cwd, 'PROJ_TASK_DRYRUN.md'), `\n## ${t('task.dryrun.code-touche')}\n`, 'utf8');
  // Les dépôts de la fonctionnalité que la consigne cite : le commit où la passe les trouve (les tests le contrôlent).
  const vus = zone === 'tests' ? [...prompt.matchAll(/(?:positionné dans|checked out in) (\/.+)$/gm)].map((m) => {
    try { return `\nvu : ${m[1]} @ ${String(execFileSync('git', ['rev-parse', 'HEAD'], { cwd: m[1], encoding: 'utf8' })).trim()}`; } catch { return `\nvu : ${m[1]} @ ?`; }
  }).join('') : '';
  return (ecritIci ? `${t('task.dryrun.tests-ecrits')}\n\n- ${ici.project}` : t('task.dryrun.rien-a-ecrire')) + vus;
}

/* Les autres dépôts de la session, nommés par leur projet (et leur branche quand un projet revient deux
   fois). Pas de « lis-les » : leur clone n'est pas celui de la passe, ni forcément à jour. */
function perimetreCible(task, tg) {
  const tous = targetsOf(task.id);
  const nom = (x) => (tous.filter((y) => y.project === x.project).length > 1 ? `${x.project} · ${x.branch}` : x.project);
  return blocPerimetre({ ici: nom(tg), autres: tous.filter((x) => x.id !== tg.id).map(nom), unite: 'depot', lisibles: false });
}

/* PLACER LA BRANCHE D'UNE CIBLE dans son clone, avant que l'agent n'y touche : clone à jour, worktree propre,
   branche reprise, créée ou recréée — et le commit de départ de la passe. Commun à la passe par cible
   (`execOnTarget`) et à la passe commune (`session/commune`), qui prépare ainsi chacun de ses dépôts. */
/* Le commit d'un rejeu doit être dans le clone. Il y est presque toujours (il était sur `origin/<base>` ou sur
   la branche reprise) ; sinon on le demande au remote, et un commit introuvable le dit plutôt que de coder ailleurs. */
async function assurerCommit(cwd, sha, onLog) {
  git.assertSha(sha);
  const present = async () => git.run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd }).then(() => true, () => false);
  if (await present()) return;
  try { await git.run('git', ['fetch', 'origin', sha], { cwd, onLog }); } catch { /* vérifié juste après */ }
  if (!(await present())) throw new Error(t('err.task.replay-sha-missing', { sha: String(sha).slice(0, 10) }));
}

async function preparerCible(task, tg, { allowCreate, doResume, onLog }) {
  const cfg = getConfig();
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
  if (!repo) throw new Error(t('err.depot-introuvable'));

  const cwd = await git.ensureRepo(cfg, repo, onLog);
  // Un vestige de session interrompue rendrait le checkout ci-dessous impossible.
  await git.ensureCleanWorktree(cwd, onLog);
  const base = tg.base_branch || await git.defaultBranch(cwd);

  const hasRemote = await git.refExists(cwd, `origin/${tg.branch}`);
  const hasLocal = await git.refExists(cwd, `refs/heads/${tg.branch}`);
  /* ON NE SE RÉALIGNE PAS SUR ORIGIN QUAND LE LOCAL PORTE DU TRAVAIL. Sans auto-push — le
     défaut —, un suivi commite sans pousser : la branche locale est alors le SEUL endroit où
     ce commit existe. Repartir de `origin/<branche>` le supprimait, et le journal disait
     « alignement ». Le suivi suivant recodait sur une branche amputée, et la branche poussée
     ensuite ne portait plus la première correction.

     Divergence des deux côtés (quelqu'un a poussé pendant ce temps) : on garde quand même le
     local. Le push refusera en fast-forward — un échec qui se voit et se répare —, là où
     l'écrasement, lui, ne se voit jamais. `reconcileTargets` applique déjà cette règle. */
  const nonPousses = hasLocal && hasRemote ? await git.nonPousses(cwd, tg.branch) : 0;
  let refDepart = `origin/${base}`;   // ce qui désigne le point de départ, gardé avec son SHA à la première passe
  if (tg.recreate_branch) {
    /* LA BRANCHE DE DÉPART A CHANGÉ : la branche de travail repart de la nouvelle. Déjà poussée, elle le sera en
       force (`--force-with-lease`) ; le drapeau tombe ici, le local porte désormais la bonne base. */
    onLog(t('log.task.branch-recreate', { branch: tg.branch, base }));
    await git.createBranchFrom(cwd, tg.branch, `origin/${base}`, onLog);
    setTarget(tg.id, { recreate_branch: 0, ...(hasRemote ? { force_push: 1 } : {}) });
  } else if (hasLocal && (!hasRemote || nonPousses)) {
    onLog(nonPousses
      ? t('log.task.branch-keep', { branch: tg.branch, n: nonPousses, count: nonPousses })
      : t('log.task.branch-local', { branch: tg.branch }));
    await git.checkoutBranch(cwd, tg.branch, onLog);
    refDepart = tg.branch;
  } else if (hasRemote) {
    refDepart = `origin/${tg.branch}`;
    onLog(t('log.task.branch-remote', { branch: tg.branch }));
    await git.createBranchFrom(cwd, tg.branch, `origin/${tg.branch}`, onLog);
    /* Une branche déjà poussée — celle d'une MR à corriger, souvent celle d'un collègue — peut
       réécrire les règles de l'agent qu'on va y lancer (configagent.js). À la PREMIÈRE passe
       seulement : ensuite la session tourne déjà sur cette branche, et ce qui y change vient
       d'elle. */
    if (!copilot.isDryRun() && !doResume) {
      const examen = await configagent.examiner(cwd, `origin/${base}`, 'HEAD');
      if (examen.fichiers.length && !configagent.accepte(repo, tg.branch, examen.empreinte)) {
        throw configagent.erreur(t('err.agent-config.touched', { branch: tg.branch, files: examen.fichiers.join(', ') }), examen);
      }
    }
  } else if (allowCreate && tg.replay_sha) {
    /* UN REJEU : la branche part du commit d'où l'originale était partie, pas de `origin/<base>` d'aujourd'hui —
       sinon on comparerait deux modèles sur deux codes différents. */
    await assurerCommit(cwd, git.assertSha(tg.replay_sha), onLog);
    onLog(t('log.task.branch-replay', { branch: tg.branch, sha: String(tg.replay_sha).slice(0, 10) }));
    await git.createBranchFrom(cwd, tg.branch, tg.replay_sha, onLog);
    refDepart = tg.replay_sha;
  } else if (allowCreate) {
    onLog(t('log.task.branch-create', { branch: tg.branch, base }));
    await git.createBranchFrom(cwd, tg.branch, `origin/${base}`, onLog);
  } else {
    throw new Error(t('err.branch-missing-run-first', { branch: tg.branch }));
  }

  /* LE POINT DE DÉPART DE CETTE ITÉRATION, pris une fois la branche en place et avant que
     l'agent n'y touche. C'est l'autre borne du diff de la passe : sans elle, relire un suivi
     obligeait à relire tout le diff de la branche pour y retrouver les trois lignes qu'on
     venait de demander. Best-effort — une branche qu'on vient de créer répond toujours, mais
     rien ici ne vaut de faire échouer un codage. */
  let shaDepart = null;
  try { shaDepart = await git.headSha(cwd); } catch { shaDepart = null; }
  /* …et LE POINT DE DÉPART DE LA SESSION, à la première passe seulement : ce qu'un rejeu reprendra. Jamais
     réécrit ensuite (les bornes des passes, elles, ne gardent que la dernière). */
  if (shaDepart && !tg.start_sha) {
    setTarget(tg.id, { start_sha: shaDepart, start_ref: refDepart });
    tg.start_sha = shaDepart;
    tg.start_ref = refDepart;
  }
  const existant = await travailExistant(cwd, tg, base);
  if (existant && !doResume) onLog(t('log.task.existing-work', { branch: tg.branch, base, n: existant.n, count: existant.n }));
  return { cfg, repo, cwd, base, shaDepart, existant };
}

/* LE TRAVAIL QUE LA BRANCHE PORTAIT QUAND LA SESSION L'A TROUVÉE. Une session lancée sur une branche qui existe déjà
   (la sienne d'hier, celle d'un collègue, celle d'une MR) la reprend sans la recréer — mais l'agent n'en savait rien :
   « réalise la tâche », et il refaisait ce qui était fait, ou planifiait comme sur une branche vide. Le point de
   départ de la session (`start_sha`, `start_ref` = la branche elle-même) borne ce travail : `origin/<base>..start_sha`,
   stable d'une passe à l'autre. Une branche recréée depuis (`recreate_branch`) ne le porte plus : rien à dire. */
const EXISTANT_COMMITS_MAX = 30;
const EXISTANT_STAT_MAX = 40;
async function travailExistant(cwd, tg, base) {
  const ref = tg.start_ref || '';
  if (!tg.start_sha || (ref !== tg.branch && ref !== `origin/${tg.branch}`)) return null;
  try {
    const sha = git.assertSha(tg.start_sha);
    await git.run('git', ['merge-base', '--is-ancestor', sha, 'HEAD'], { cwd });
    const n = Number((await git.run('git', ['rev-list', '--count', `origin/${base}..${sha}`], { cwd })).stdout.trim()) || 0;
    if (!n) return null;
    // Sujets de commits : du texte d'auteur, peut-être d'un autre — sans caractère de contrôle ni clôture de bloc.
    const propre = (l) => l.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/```/g, "'''").slice(0, 160);
    const commits = (await git.run('git', ['log', '-n', String(EXISTANT_COMMITS_MAX), '--format=%h %s', `origin/${base}..${sha}`], { cwd }))
      .stdout.split('\n').filter(Boolean).map(propre);
    const lignes = (await git.run('git', ['diff', '--stat=120', `origin/${base}...${sha}`], { cwd })).stdout.split('\n').filter(Boolean);
    const stat = (lignes.length > EXISTANT_STAT_MAX ? [...lignes.slice(0, EXISTANT_STAT_MAX - 1), '…', lignes[lignes.length - 1]] : lignes).map(propre);
    return { branch: tg.branch, base, n, commits, stat };
  } catch { return null; }   // base inconnue, commit disparu : la passe part sans le bloc
}

/* Le bloc de consigne qui présente ce travail. `nom` : le dossier du dépôt dans un espace commun. En plan, le plan
   s'ouvre sur l'état de la branche ; en codage, l'agent continue sans refaire. Jamais d'historique réécrit. */
function blocTravailExistant(ex, { planOnly = false, nom = null } = {}) {
  if (!ex) return '';
  const qui = nom ? t('task.prompt.existant.qui-nom', { nom }) : t('task.prompt.existant.qui');
  const r = `origin/${ex.base}`;
  return `${t('task.prompt.existant.intro', { qui, branch: ex.branch, n: ex.n, r })} `
    + `${planOnly ? t('task.prompt.existant.plan') : t('task.prompt.existant.code')} `
    + `${t('task.prompt.existant.commits-intacts')}\n`
    + `${t('task.prompt.existant.commits', { partiel: ex.commits.length < ex.n ? t('task.prompt.existant.partiel', { n: ex.commits.length, total: ex.n }) : '' })}\n`
    + `\`\`\`\n${ex.commits.join('\n')}\n\`\`\`\n${t('task.prompt.existant.fichiers')}\n\`\`\`\n${ex.stat.join('\n')}\n\`\`\``;
}

/* MONTER LES DÉPÔTS DE CONTEXTE de la session sous `<dossier>/${WORK_REL}/context/`, en lecture seule. Rend le
   bloc de consigne qui les présente (vide s'il n'y en a pas) et la fonction qui les remet à zéro après la passe. */
async function monterContexte(task, cwd, { cfg, onLog }) {
  /* Projets liés en LECTURE SEULE : l'IA a parfois besoin du contexte d'un autre projet (l'API
     qu'il expose, le schéma qu'il respecte) sans avoir le droit d'y toucher. Même dispositif
     que les « projets liés » d'une review (src/review/reviewer.js) : montés en symlink sous
     ai-dev-tools-internal/context/<projet> (déjà git-exclu), remis à zéro après. */
  const ctxDirs = []; // { cwd, sha } des clones liés, à remettre à zéro après (sha = avant toute écriture de l'agent)
  let ctxBlock = '';
  const ctxLinks = db.prepare('SELECT * FROM task_context_repo WHERE task_id = ?').all(task.id);
  if (ctxLinks.length) {
    // Sans suivre un lien posé dans le clone : un `ai-dev-tools-internal` lien vers ailleurs refuse le montage.
    retirerSousRacine(cwd, `${WORK_REL}/context`);
    dossierSousRacine(cwd, `${WORK_REL}/context`);
    const mounted = [];
    for (const link of ctxLinks) {
      const lrepo = db.prepare('SELECT * FROM repo WHERE id = ?').get(link.repo_id);
      if (!lrepo) continue;
      try {
        const lcwd = await git.ensureRepo(cfg, lrepo, onLog);
        await git.ensureCleanWorktree(lcwd, onLog);
        const branch = (link.branch || '').trim() || await git.defaultBranch(lcwd);
        if (await git.refExists(lcwd, `origin/${branch}`)) await git.createBranchFrom(lcwd, branch, `origin/${branch}`, onLog);
        else if (await git.refExists(lcwd, `refs/heads/${branch}`)) await git.checkoutBranch(lcwd, branch, onLog);
        else { onLog(t('log.task.context-missing', { project: lrepo.project, branch })); continue; }
        const slug = slugify(lrepo.project);
        lienSousRacine(cwd, `${WORK_REL}/context/${slug}`, lcwd);
        // Capturé juste après le checkout, AVANT que l'agent n'y touche : c'est l'état auquel
        // le cleanup ramène le clone, plutôt qu'un simple `checkout -- .` qui laisse passer les
        // fichiers ignorés et un éventuel commit fait par l'agent malgré la consigne.
        ctxDirs.push({ cwd: lcwd, sha: await git.headSha(lcwd) });
        mounted.push({ rel: `${WORK_REL}/context/${slug}`, project: lrepo.project, branch });
        onLog(t('log.task.context-ok', { project: lrepo.project, branch }));
      } catch (e) { onLog(t('log.task.context-error', { project: lrepo.project, message: e.message.split('\n')[0] })); }
    }
    if (mounted.length) {
      ctxBlock = `\n\n${t('task.prompt.contexte.intro')}`;
      for (const m of mounted) ctxBlock += `\n- ${t('review.prompt.lies-ligne', { rel: m.rel, project: m.project, branch: m.branch })}`;
      ctxBlock += `\n\n${t('task.prompt.contexte.consigne')}`;
    }
  }
  // Remet à zéro les worktrees des projets liés (garantie lecture seule) et retire les liens.
  // `reset --hard` + `clean -fdx` plutôt que le `resetWorktree` habituel : celui-ci laisse
  // passer les fichiers ignorés (pas de `-x`) et un commit que l'agent aurait fait malgré la
  // consigne — deux façons de laisser une trace dans un clone qui doit rester lecture seule.
  async function cleanupContext() {
    for (const d of ctxDirs) {
      try {
        await git.run('git', ['reset', '--hard', d.sha], { cwd: d.cwd });
        await git.run('git', ['clean', '-fdx'], { cwd: d.cwd });
      } catch { /* best-effort */ }
    }
    try { retirerSousRacine(cwd, `${WORK_REL}/context`); } catch { /* déjà parti, ou refusé : rien suivi */ }
    if (ctxDirs.length) onLog(t('log.task.context-reset'));
  }
  return { ctxBlock, cleanupContext };
}

/* APRÈS LA PASSE, DANS UNE CIBLE : commit, diff de la branche et de la passe, push si la session le demande.
   `commune` : la passe a porté sur tous les dépôts — un dépôt que l'agent n'a pas touché n'est pas une erreur. Il
   garde l'état qu'il avait (`avant`) s'il portait déjà du travail, sinon il passe « inchangé ». Rend `commite`,
   `pousse`, `garde` ou `inchange`. */
async function finirCible(task, tg, { cfg, cwd, base, message, passKind, passeN, shaDepart, forcePush, agentText, commune = false, avant = null, onLog }) {
  if (commune) {
    let head = null;
    try { head = await git.headSha(cwd); } catch { head = null; }
    const propre = await git.estPropre(cwd);
    if (propre && head && head === shaDepart) {
      if (avant && ['committed', 'pushed'].includes(avant.status)) {
        setTarget(tg.id, { status: avant.status, last_error: null, questions_json: null });
        onLog(t('log.commune.kept', { project: tg.project }));
        return 'garde';
      }
      if (!await git.aheadOf(cwd, base)) {
        setTarget(tg.id, { status: 'unchanged', last_error: null, questions_json: null });
        onLog(t('log.commune.unchanged', { project: tg.project }));
        return 'inchange';
      }
    }
  }
  onLog(`commit : ${message}`);
  const committed = await git.commitAll(cwd, message, onLog);
  if (!committed) {
    /* « Rien à committer » recouvre deux situations opposées, et les confondre coûtait cher :
       la branche peut DÉJÀ porter le travail. C'est le cas d'une relance après un échec
       survenu APRÈS le commit (un push refusé, par exemple) : l'IA repasse, constate que tout
       est fait, ne touche à rien — et la session repartait en erreur, sans diff ni bouton
       « Créer la MR », alors que le code est là et prêt. On regarde donc l'état réel de la
       branche avant de conclure. */
    const dejaFait = await git.aheadOf(cwd, base);
    if (!dejaFait) {
      // Branche vide : là, l'IA a bien répondu au lieu de coder (prompt incomplet). On REMONTE
      // sa réponse pour que l'erreur soit parlante.
      const said = String(agentText || '').trim();
      throw new Error(said
        ? t('err.no-change-agent-said', { said: said.slice(0, 500) })
        : t('err.aucun-changement-produit-rien-a'));
    }
    onLog(t('log.task.already-done', { n: dejaFait, count: dejaFait, base }));
    // L'étape tests sans rien dans ce projet : le commit d'avant garde son message, il n'est pas celui des tests.
    /* …sauf en passe commune : un dépôt que l'agent n'a pas touché garde le message de son commit. */
    /* …ni sur un commit d'avant la session : une branche reprise dont l'agent n'a rien changé garde le message de
       son dernier commit, qui n'est pas le nôtre. */
    if (passKind !== 'scenario' && !commune) {
      if (tg.start_sha && await git.headSha(cwd) === tg.start_sha) onLog(t('log.task.msg-foreign', { branch: tg.branch }));
      else await reappliquerMessage(cwd, tg.branch, message, onLog);
    }
  }
  const sha = await git.headSha(cwd);

  const diff = await git.branchDiff(cwd, base);
  const dpath = path.join(ensureDir(path.join(taskDir(task.id), String(tg.id))), 'diff.patch');
  fs.writeFileSync(dpath, diff, 'utf8');

  /* …ET LE DIFF DE CETTE SEULE ITÉRATION, à côté de celui de la branche entière. Les deux
     répondent à deux questions différentes : « qu'est-ce que cette branche apporte » et
     « qu'est-ce que ce suivi a changé ». Un diff vide n'est pas écrit : `attacherDiff` garde
     alors les deux SHA, qui disent que l'itération n'a rien changé au code. */
  if (passeN && shaDepart) {
    let dePasse = '';
    try { dePasse = shaDepart === sha ? '' : await git.diffRange(cwd, shaDepart, sha); }
    catch { dePasse = ''; }
    agentpass.attacherDiff('task', task.id, tg.id, passeN, { baseSha: shaDepart, headSha: sha, diff: dePasse });
  }

  /* Une cible marquée « push forcé » (créée pour réécrire l'historique, ou rattrapée depuis)
     montre la commande qui passera vraiment : un `git push -u` affiché puis refusé enverrait
     chercher comment forcer, alors que le bouton le fera de lui-même. */
  const forcerPush = !!(db.prepare('SELECT force_push FROM task_target WHERE id = ?').get(tg.id) || {}).force_push;
  const pushCommand = forcerPush ? `git push --force-with-lease origin ${tg.branch}` : `git push -u origin ${tg.branch}`;
  setTarget(tg.id, {
    base_branch: base, commit_sha: sha, diff_path: dpath, push_command: pushCommand,
    last_error: null, status: 'committed', questions_json: null, // questions soldées
  });

  if (task.auto_push || forcePush) {
    /* Une branche rattrapée reste réécrite tant qu'elle n'a pas été repoussée : un suivi qui
       commite par-dessus et pousse automatiquement se ferait refuser comme le bouton. On relit
       le drapeau en base plutôt que la copie chargée au début — le rattrapage a pu passer entre
       les deux. */
    const doitForcer = !!(db.prepare('SELECT force_push FROM task_target WHERE id = ?').get(tg.id) || {}).force_push;
    onLog(`push : ${doitForcer ? `git push --force-with-lease origin ${tg.branch}` : pushCommand}`);
    await noterRetouches(cwd, tg, cfg, onLog);
    await git.pushBranch(cwd, tg.branch, onLog, git.secretsOf(cfg), { force: doitForcer });
    setTarget(tg.id, { status: 'pushed', force_push: 0 });
    onLog(t('log.task.pushed'));
    await mrsSession.recibleMr(tg.id, onLog);
    return 'pousse';
  }
  onLog(t('log.task.commit-ready'));
  return 'commite';
}

async function execOnTarget(task, tg, { promptText, promptRepli, message, allowCreate, onLog, forcePush, resume, passKind, imageIds, planOnly, scenAvecTests = false, lectureSeule = false, focus = null, rienOk = false }) {
  /* SESSION COMMUNE : une passe sur UNE cible (réponses, convergence, correction) est une passe de la session — un
     seul agent, tous les dépôts. L'étape tests de la chaîne et les passes en lecture seule restent par dépôt. */
  if (commune.estCommune(task) && passKind !== 'scenario' && !lectureSeule) {
    return lancerCommune(task, { promptText, promptRepli, message, allowCreate, onLog, forcePush, resume, passKind, imageIds, planOnly, focus, rienOk });
  }
  // On REPREND la session dès qu'un handle existe pour cette cible : la continuité vaut pour
  // le run initial, « Demander une correction » (followup), une relance, la reprise après
  // questions et les passes de convergence. Le 1er passage la crée.
  let doResume = !!(resume || tg.session_key);
  /* LA REPRISE DE LA SESSION D'UN COLLÈGUE : la première passe envoie le premier message assemblé
     (tout l'historique de la session d'origine, puis ma consigne) à la place du prompt — et jamais
     un handle venu d'ailleurs : un `session_key` qui serait arrivé par le fichier partagé n'est pas
     repris, il est ignoré et le journal le dit. */
  if (task.resumed_from_uid && !agentpass.list('task', task.id, tg.id).length) {
    if (tg.session_key) { onLog(t('log.task.reprise-handle-ignored', { handle: String(tg.session_key).slice(0, 12) })); doResume = false; setTarget(tg.id, { session_key: null, session_backend: null, session_cwd: null }); }
    const premier = reprise.premierMessage(task.id);
    if (premier) {
      task = { ...task, prompt: premier };
      promptText = buildCodePrompt(task);
      if (promptRepli != null) promptRepli = promptText;
      const b = reprise.bilan(task.id) || {};
      onLog(t('log.task.reprise', {
        id: task.id, origine: b.origine_id || '?', de_auteur: deNom(b.auteur || '?'), branch: b.branch || tg.base_branch || '', sha: String(b.sha || '').slice(0, 7),
        passes: t('log.task.reprise.passes', { n: b.passes || 0, count: b.passes || 0 }), tokens: reprise.tokensCourt(b.tokens || 0),
      }));
    }
  }
  /* LE PÉRIMÈTRE DE LA PASSE : chaque dépôt a sa passe, toutes reçoivent la même demande. Posé ICI, il
     suit toutes les passes d'une cible — code, plan, approbation, révision, suivi, réponses, convergence,
     chaîne de validation — et leur repli, qui réinjecte `promptText`. */
  const perim = perimetreCible(task, tg);
  if (perim) {
    promptText = `${promptText}\n\n${perim}`;
    if (promptRepli != null) promptRepli = `${promptRepli}\n\n${perim}`;
  }
  const { cfg, repo, cwd, base, shaDepart, existant } = await preparerCible(task, tg, { allowCreate, doResume, onLog });
  void repo;
  /* LE TRAVAIL DÉJÀ PRÉSENT : dit à toute session NEUVE (première passe, repli, backend sans reprise) ; une session
     reprise l'a déjà reçu. `avecExistant` le remet dans ce que le repli réinjecte. */
  const exBloc = blocTravailExistant(existant, { planOnly });
  const avecExistant = (s) => (exBloc && !String(s).includes(exBloc) ? `${s}\n\n${exBloc}` : s);
  if (exBloc && (!doResume || !agentsession.reprenable())) promptText = avecExistant(promptText);
  const { ctxBlock, cleanupContext } = await monterContexte(task, cwd, { cfg, onLog });
  /* Ajouté aussi à `promptRepli` : à la toute première passe (pas de handle de session), c'est
     LUI que `reinjecte()` envoie, pas `promptText` — sans ça l'IA n'apprenait jamais l'existence
     des projets montés, alors qu'ils venaient d'être clonés pour rien. */
  if (ctxBlock) {
    promptText += ctxBlock;
    if (promptRepli != null) promptRepli += ctxBlock;
  }

  try {
  const imgBlock = attachImages(task, cwd, onLog, { imageIds });
  // Lecture seule : le commit où la passe trouve la branche, pour y revenir si l'agent en fait un malgré tout.
  let shaLecture = null;
  if (lectureSeule) { try { shaLecture = await git.headSha(cwd); } catch { /* dépôt sans commit : rien à comparer */ } }

  onLog(t('log.task.run', { mode: copilot.isDryRun() ? 'dry-run' : t('log.mode.ai') }));
  let agentText = '';
  let coutUsd = null;
  if (copilot.isDryRun()) {
    if (planOnly) {
      onLog(t('log.dryrun.plan'));
      // En reprise (retours sur le plan), le plan simulé se dit révisé : la carte doit montrer un nouveau plan.
      agentText = t('task.dryrun.plan', { revise: doResume ? t('task.dryrun.plan-revise') : '', sujet: String(task.prompt || '').split('\n')[0].slice(0, 80) });
    } else if (task.ask_questions && !doResume) {
      onLog(t('log.dryrun.questions'));
      agentText = questions.dryrunQuestions(nonceQuestionsTache(task)); // simule le bloc <<<QUESTIONS>>> au 1er passage
    } else if (passKind === 'scenario') {
      onLog(t('log.dryrun.tests-chaine'));
      agentText = dryrunTests(promptText, cwd, task.id, { zone: 'session', avecTests: scenAvecTests });
    } else if (/<<<DIAGNOSTIC \S+/.test(promptText)) {
      /* DRY-RUN + DIAGNOSTIC DE LA CHAÎNE DE VALIDATION : le bloc au nonce demandé. La cause est
         `branche` (l'agent corrige : un fichier change), sauf si l'échec rapporté dit `DRYRUN_CAUSE=…`
         — c'est ainsi qu'un test fait répondre « environnement » sans IA. */
      const nonce = (promptText.match(/<<<DIAGNOSTIC (\S+)/) || [])[1];
      const cause = (promptText.match(/DRYRUN_CAUSE=(\w+)/) || [])[1] || 'branche';
      onLog(t('log.dryrun.diagnostic'));
      if (cause === 'branche') fs.appendFileSync(path.join(cwd, 'PROJ_TASK_DRYRUN.md'), `\n## ${message}\n`, 'utf8');
      agentText = `# Diagnostic (dry-run)\n\n<<<DIAGNOSTIC ${nonce}\ncause: ${cause}\npreuve: ${t('task.dryrun.preuve')}\nDIAGNOSTIC ${nonce}>>>`;
    } else {
      onLog(t('log.dryrun.aucune-modif'));
      fs.appendFileSync(path.join(cwd, 'PROJ_TASK_DRYRUN.md'), `\n## ${message}\n${promptText.slice(0, 200)}\n`, 'utf8');
      // Retour d'agent simulé, pour que « Retour de l'IA » soit consultable en dry-run/démo.
      agentText = t('task.dryrun.retour', { message });
    }
  } else if (agentsession.reprenable()) {
    // Session reprenable : 1re passe = création, reprise = --resume / --continue. Le cwd fait
    // partie de l'identité de session : on refuse une reprise depuis un autre cwd (§4.4).
    const key = `task-${task.id}-target-${tg.id}`;
    /* Les options du PROFIL, relues à chaque passe : un agent modifié entre deux passes
       s'applique à la suivante. Vide pour une session ordinaire — l'argv reste celui d'avant. */
    const options = optionsFor(task);
    if (doResume && tg.session_cwd && path.resolve(tg.session_cwd) !== path.resolve(cwd)) {
      onLog(t('log.task.cwd-mismatch'));
      doResume = false;
    }
    let r; let created = !doResume; // création = 1re passe OU repli après échec de reprise
    let note = null;
    /* LE CONTEXTE RÉINJECTÉ SERT DEUX FOIS : quand la reprise ÉCHOUE (plus bas), et quand il
       n'y a RIEN À REPRENDRE — un suivi envoyé depuis le poste qui a reçu la session. Le
       second cas n'était pas traité : le prompt partait seul. */
    const reinjecte = () => avecExistant(promptRepli != null
      ? promptRepli
      : [buildCodePrompt(task), transcriptionDesPasses(task.id, tg.id), promptText].filter(Boolean).join('\n\n'));
    /* EN REPRISE, ON NE RÉINJECTE QUE CE QUI MANQUE : l'agent se souvient du reste, et lui
       rejouer sa propre conversation le ferait douter de ce qu'il a déjà fait. */
    const envoye = doResume
      ? [rattrapageDesPasses(task.id, tg), promptText].filter(Boolean).join('\n\n')
      : reinjecte();
    /* LE HANDLE DÈS LE LANCEMENT (Claude le connaît avant de parler) : une session arrêtée en
       route — « stopper et reprendre avec cette consigne » — se reprend alors là où elle en était,
       au lieu de repartir d'un agent neuf. */
    const onHandle = (h) => { if (!doResume && h) setTarget(tg.id, { session_key: h, session_backend: 'claude', session_cwd: cwd }); };
    /* Lecture seule : la saveur de LECTURE (`agentpolicy`) — en mode sécurisé, l'agent n'a ni outil qui écrit
       ni outil qui exécute ; il raisonne sur le code et sur les journaux que la consigne lui donne. */
    const saveur = planOnly ? 'plan' : (lectureSeule ? 'explore' : 'code');
    try {
      r = await agentsession.runInSession({ key, handle: doResume ? tg.session_key : null, prompt: envoye + imgBlock, cwd, resume: doResume, onLog, options, saveur, onHandle });
    } catch (e) {
      if (!doResume) throw e;
      // Fallback (§4.5) : reprise impossible → session neuve avec contexte réinjecté.
      const raison = String(e.message).split('\n')[0];
      onLog(t('log.task.resume-failed', { raison }));
      /* On CONSIGNE le repli. Cas le plus courant : une session d'agent appartient au
         répertoire où elle a été créée, or Mergerie travaille dans son propre clone — un
         identifiant venu d'ailleurs (ton dépôt à toi, une session Claude Code) n'y existe
         pas. Sans cette note, l'écran affiche après coup un identifiant que l'utilisateur
         n'a jamais saisi, sans rien dire de la substitution. */
      note = `${tg.session_key} : ${raison}`;
      r = await agentsession.runInSession({ key, prompt: reinjecte() + imgBlock, cwd, resume: false, onLog, options, saveur, onHandle });
      created = true;
    }
    agentText = r.text || '';
    coutUsd = r.costUsd;
    // `owner` : la dépense se rattache à SA session — c'est ce qui permet de dire laquelle coûte.
    copilot.recordUsage('task', envoye + imgBlock, agentText, null, { kind: 'task', id: task.id }, r.costUsd);
    /* On enregistre le handle À CHAQUE passe, pas seulement à la création : l'agent peut rendre
       un identifiant DIFFÉRENT après une reprise (claude en ouvre un nouveau, qui porte tout
       l'échange). Garder l'ancien faisait repartir la passe suivante de l'état d'avant — deux
       suivis d'affilée sur le même projet s'ignoraient. La note, elle, n'accompagne que le
       repli, et s'efface dès qu'une reprise réussit. */
    setTarget(tg.id, {
      session_key: r.handle, session_backend: r.backend, session_cwd: cwd, contexte: r.contexte || null,
      ...(created ? { session_note: note } : (tg.session_note ? { session_note: null } : {})),
    });
  } else {
    // Backend non reconnu (ni claude ni copilot) : pas de reprise possible, appel one-shot.
    agentText = (await copilot.runPrompt(promptText + imgBlock, cwd, { kind: 'task', owner: { kind: 'task', id: task.id } }, onLog)) || '';
  }

  // Retour de l'agent (ce qu'il dit avoir fait), consultable en fin de session — comme la
  // réponse d'une exploration. Vide en dry-run (pas de vrai retour).
  const passeN = saveAgentOutput(task.id, tg.id, agentText, {
    kind: passKind === 'scenario' ? 'followup' : (passKind || 'run'), prompt: promptText + imgBlock, costUsd: coutUsd, unitUid: tg.uid,
  });

  /* LE PLAN EST RENDU : la cible attend son approbation, rien n'est commité. Un agent qui aurait
     quand même touché au clone malgré la consigne (backend sans mode plan) est remis à plat — la
     passe suivante repart de la branche telle qu'elle était. */
  if (planOnly) {
    try { await git.resetWorktree(cwd, onLog); } catch { /* best-effort : ensureCleanWorktree repassera */ }
    setTarget(tg.id, { status: 'planned', last_error: null, questions_json: null });
    onLog(t('log.task.planned'));
    return { planned: true };
  }

  /* UNE PASSE EN LECTURE SEULE (le Diagnostic d'un pipeline sur la branche d'un autre) : la réponse est gardée,
     rien n'est commité ni poussé. Ce que l'agent aurait écrit malgré la consigne est remis à plat, et la cible
     retrouve l'état qu'elle avait. */
  if (lectureSeule) {
    try { await git.resetWorktree(cwd, onLog); } catch { /* best-effort : ensureCleanWorktree repassera */ }
    /* `resetWorktree` efface les fichiers, jamais un COMMIT : celui que l'agent aurait fait resterait sur la
       branche locale et partirait au prochain push d'une autre passe. La branche revient où elle était. */
    try {
      if (shaLecture && (await git.headSha(cwd)) !== shaLecture) {
        await git.run('git', ['reset', '--hard', shaLecture], { cwd, onLog });
        onLog(t('log.task.read-only-commit'));
      }
    } catch (e) { onLog(t('log.task.read-only-commit-error', { message: String(e.message).split('\n')[0] })); }
    setTarget(tg.id, { status: ['new', 'running', 'error'].includes(tg.status) ? 'pushed' : tg.status, last_error: null });
    onLog(t('log.task.read-only'));
    return { lectureSeule: true };
  }

  // Les décisions que la passe PROPOSE au chantier : posées « proposées », relues par un humain avant tout prompt.
  try { decisionsChantier.enregistrerProposees('task', task.id, agentText, nonceDecisionsTache(task), task.uid || String(task.id)); } catch { /* jamais au prix de la passe */ }

  // L'agent a-t-il posé des questions ? Si oui → session en ATTENTE, sans commit (il s'est
  // arrêté avant d'implémenter). Un bloc malformé/absent est ignoré (parseQuestions → null).
  if (task.ask_questions) {
    const qs = questions.parseQuestions(agentText, nonceQuestionsTache(task));
    if (qs && qs.length) {
      setTarget(tg.id, { questions_json: JSON.stringify(qs), status: 'needs_input', last_error: null });
      onLog(t('log.task.questions', { n: qs.length, count: qs.length }));
      return { needsInput: true };
    }
  }

  await finirCible(task, tg, { cfg, cwd, base, message, passKind, passeN, shaDepart, forcePush, agentText, onLog });
  } finally { await cleanupContext(); }
}

// Session de codage : chaque projet est traité l'un après l'autre. Un projet en échec
// n'interrompt pas les suivants — son erreur est consignée sur SA ligne.
async function runCodeTask(task, { promptText, promptRepli, message, allowCreate, onLog, passKind, targetIds, imageIds, planOnly, scenAvecTests, lectureSeule, suivi = null }) {
  /* `targetIds` restreint la passe à certains projets. Une session multi-dépôts se relançait
     forcément EN ENTIER : sur dix dépôts dont six ont réussi, cela coûtait six appels IA pour
     refaire un travail bon, et faisait repasser l'agent sur du code qu'on ne voulait plus voir
     toucher. Vide ou absent = tous les projets, comportement d'origine. */
  const tous = targetsOf(task.id);
  const voulus = Array.isArray(targetIds) && targetIds.length ? targetIds.map(Number) : null;
  const targets = voulus ? tous.filter((tg) => voulus.includes(tg.id)) : tous;
  if (!tous.length) throw new Error(t('err.aucun-projet-selectionne-pour-cette'));
  if (!targets.length) throw new Error(t('err.projet-introuvable-pour-cette-session-2'));
  /* SESSION COMMUNE : une seule passe, sur tous les dépôts — `targetIds` ne restreint plus rien ; pour un suivi
     envoyé depuis une ligne, il dit sur quoi il porte d'abord. */
  if (commune.estCommune(task) && passKind !== 'scenario' && !lectureSeule) {
    await lancerCommune(task, { promptText, promptRepli, message, allowCreate, onLog, passKind, imageIds, planOnly,
      focus: passKind === 'followup' && voulus ? voulus : null }, { suivi });
    return;
  }
  let ok = 0; let waiting = 0; let planned = 0; const fails = [];
  for (const tg of targets) {
    onLog(`──────── ${tg.project} · ${tg.branch} ────────`);
    setTarget(tg.id, { status: 'running', last_error: null, followup_failed: null });
    try {
      const r = await execOnTarget(task, tg, { promptText, promptRepli, message, allowCreate, onLog, passKind, imageIds, planOnly, scenAvecTests, lectureSeule });
      if (r && r.needsInput) waiting += 1; else if (r && r.planned) planned += 1; else ok += 1;
    } catch (e) {
      // Un suivi qui échoue garde sa consigne : « Continuer » le rejoue, pas la demande initiale.
      setTarget(tg.id, { status: 'error', last_error: e.message, followup_failed: suivi });
      fails.push({ project: tg.project, error: e.message });
      onLog(t('log.task.project-error', { project: tg.project, message: e.message }));
    }
  }
  syncTaskStatus(task.id);
  const portee = voulus ? t('log.task.scope', { n: tous.length }) : '';
  onLog(t('log.task.done', {
    ok, total: targets.length, portee,
    attente: (waiting ? t('log.task.waiting', { n: waiting }) : '') + (planned ? t('log.task.planned-count', { n: planned }) : ''),
  }));
  if (!ok && !waiting && !planned) {
    // Tout a échoué : on remonte la VRAIE raison plutôt qu'un « voir le détail ». Un seul
    // projet → son erreur directement ; plusieurs → la liste, projet par projet.
    if (fails.length === 1) throw new Error(fails[0].error);
    if (fails.length) throw new Error(`${t('err.aucun-projet-n-a-pu')}\n\n${fails.map((f) => `— ${f.project} :\n${f.error}`).join('\n\n')}`);
    throw new Error(t('err.aucun-projet-n-a-pu'));
  }
}

/* LA PASSE COMMUNE, vue du runner : toutes les cibles « en cours », la passe (`session/commune`), puis le statut de la
   session. Une passe qui échoue met en erreur ce qui tournait encore ; un SUIVI qui échoue garde sa consigne sur la
   première cible en erreur — « Rejouer le suivi » et « Continuer » la relancent. */
const dossierEspace = (taskId) => path.join(taskDir(taskId), 'espace');
function helpersCommune() {
  return {
    targetsOf, setTarget, preparerCible, blocTravailExistant, monterContexte, finirCible, saveAgentOutput, attachImages, buildCodePrompt,
    transcriptionDesPasses, rattrapageDesPasses, nonceQuestionsTache, dossierEspace,
    premierMessageReprise: (id) => reprise.premierMessage(id),
  };
}
async function lancerCommune(task, opts, { suivi = null } = {}) {
  const tous = targetsOf(task.id);
  const avant = new Map(tous.map((c) => [c.id, { status: c.status }]));
  for (const tg of tous) setTarget(tg.id, { status: 'running', last_error: null, followup_failed: null });
  try {
    const r = await commune.passeCommune(task, { ...opts, avant }, helpersCommune());
    syncTaskStatus(task.id);
    if (r && r.resultats) {
      const n = (e) => r.resultats.filter((x) => x.etat === e).length;
      (opts.onLog || (() => {}))(t('log.commune.done', { ok: n('commite') + n('pousse'), inchanges: n('inchange'), total: tous.length }));
    }
    return r;
  } catch (e) {
    const apres = targetsOf(task.id);
    for (const tg of apres) if (tg.status === 'running') setTarget(tg.id, { status: 'error', last_error: e.message });
    if (suivi) {
      const enErreur = targetsOf(task.id).find((tg) => tg.status === 'error');
      if (enErreur) setTarget(enErreur.id, { followup_failed: suivi });
    }
    syncTaskStatus(task.id);
    throw e;
  }
}

/* ================= EXPLORATION (lecture seule) ================= */

// Prépare chaque dépôt sur la branche demandée, puis pose UNE question à l'agent avec
// pour cwd la RACINE des clones : il voit ainsi tous les projets et produit une seule
// synthèse. Les worktrees sont remis à zéro ensuite : aucune modification ne subsiste.
/* `apresReponses` : cette passe fait suite aux réponses de l'utilisateur. C'est le seul moyen
   FIABLE de savoir qu'on n'est plus au premier tour — l'absence de synthèse précédente n'en est
   pas un, puisqu'une exploration arrêtée sur une question n'en a jamais écrit. */
async function runExploration(task, { question, previous, onLog, apresReponses = false, imageIds }) {
  const cfg = getConfig();
  const targets = targetsOf(task.id);
  if (!targets.length) throw new Error(t('err.aucun-projet-selectionne-pour-cette-2'));

  const root = path.resolve(cfg.clone_path);
  const dirs = [];
  const empreintesAvant = new Map();   // cwd -> relevé (lecture seule prouvée après coup, lot A5)
  for (const tg of targets) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
    if (!repo) { setTarget(tg.id, { status: 'error', last_error: t('err.task.depot-introuvable') }); continue; }
    onLog(`──────── ${tg.project} · ${tg.branch || t('log.task.default-branch')} ────────`);
    setTarget(tg.id, { status: 'running', last_error: null });
    try {
      const cwd = await git.ensureRepo(cfg, repo, onLog);
      await git.ensureCleanWorktree(cwd, onLog);
      const branch = tg.branch || await git.defaultBranch(cwd);
      if (await git.refExists(cwd, `origin/${branch}`)) {
        await git.createBranchFrom(cwd, branch, `origin/${branch}`, onLog);
      } else if (await git.refExists(cwd, `refs/heads/${branch}`)) {
        await git.checkoutBranch(cwd, branch, onLog);
      } else {
        throw new Error(t('err.branch-missing-on-project', { branch, project: tg.project }));
      }
      /* LA BRANCHE EXPLORÉE PEUT RÉÉCRIRE LES RÈGLES DE L'AGENT (plan_secure.md, lot A, point 6) :
         un `CLAUDE.md`/`.claude/`/`.mcp.json` qui diffère de la branche par défaut devient un
         contexte actif pour l'agent qui l'explore, au même titre qu'un codage sur cette branche —
         `configagent.examiner` n'était appelé que pour l'écriture. Pas de distinction « première
         passe seulement » ici : une exploration ne commite jamais, donc rien de ce qu'elle
         produirait elle-même ne peut expliquer un changement vu à la passe suivante. */
      if (!copilot.isDryRun()) {
        const defaut = await git.defaultBranch(cwd);
        if (branch !== defaut) {
          const examen = await configagent.examiner(cwd, `origin/${defaut}`, branch);
          if (examen.fichiers.length && !configagent.accepte(repo, branch, examen.empreinte)) {
            throw configagent.erreur(t('err.agent-config.touched', { branch, files: examen.fichiers.join(', ') }), examen);
          }
        }
      }
      dirs.push({ dir: path.relative(root, cwd) || path.basename(cwd), project: tg.project, branch, cwd, repo_id: tg.repo_id });
      setTarget(tg.id, { base_branch: branch, status: 'done', last_error: null });
      /* LECTURE SEULE, PROUVÉE APRÈS COUP (plan_secure.md, lot A, point 5) : relevé AVANT le run,
         pour chaque dépôt visible de l'agent — une exploration en voit plusieurs à la fois. Voir
         plus bas pourquoi le relevé D'APRÈS doit avoir lieu AVANT `git.resetWorktree` (le
         `finally`), pas après : `resetWorktree` efface les traces de fichier, mais jamais un
         `.git/config` ou un `.git/hooks` planté, qui vivent hors du suivi Git. */
      empreintesAvant.set(cwd, await integrite.empreindre(cwd));
    } catch (e) {
      setTarget(tg.id, { status: 'error', last_error: e.message });
      onLog(t('log.task.project-error', { project: tg.project, message: e.message }));
    }
  }
  if (!dirs.length) throw new Error(t('err.aucun-depot-n-a-pu'));

  const outRel = `${WORK_REL}/exploration.md`;
  const outAbs = path.join(root, outRel);
  dossierSousRacine(root, WORK_REL);
  retirerSousRacine(root, outRel);

  const imgBlock = attachImages(task, root, onLog, { imageIds });
  /* CE QUE MERGERIE ÉCRIT POUR L'AGENT. Une session lancée dans un clone a déjà le code ; ce
     qu'elle n'a pas — les autres dépôts, ce qui vient d'être mergé, la connaissance d'un agent
     de domaine — vit à la RACINE des clones, qui n'appartient à aucun dépôt. Rien n'est écrit
     pour une session sans agent. */
  const entrees = await apres.ecrireEntrees(task, root, dirs.map((d) => ({ repo_id: d.repo_id, project: d.project })));
  const blocEntrees = apres.blocEntrees(task, entrees);
  /* LES DÉPÔTS LOCAUX que la session peut lire EN PLUS (un plan de tickets en nomme) : des dossiers de travail de
     l'utilisateur, hors de la racine des clones, ouverts par `--add-dir`. Résolus MAINTENANT — un dossier disparu
     depuis est dit et sauté. Jamais remis à zéro ni relevés : ce sont SES dossiers, qu'il modifie peut-être pendant
     le run ; la lecture seule y tient par le lanceur, pas par une preuve après coup. */
  const locaux = [];
  let choisis = [];
  try { choisis = JSON.parse(task.local_dirs_json || '[]') || []; } catch { choisis = []; }
  for (const d of Array.isArray(choisis) ? choisis : []) {
    try { locaux.push({ name: d.name, path: localrepos.projectDir(d.root_id, d.name) }); }
    catch (e) { onLog(t('log.explore.local-absent', { name: String((d && d.name) || '?'), message: e.message })); }
  }
  const addDirs = locaux.map((d) => d.path);
  for (const d of locaux) empreintesAvant.set(d.path, integrite.empreindreDossierVivant(d.path));
  /* Le relevé d'APRÈS des dépôts locaux : fait sur le chemin normal ET quand la passe échoue (erreur, délai,
     arrêt) — un agent qui plante un hook puis fait échouer la passe ne doit pas passer inaperçu. */
  let locauxReleves = false;
  const locauxTouches = () => {
    locauxReleves = true;
    if (!agentpolicy.integriteExigee()) return [];
    return locaux.map((d) => [d, integrite.comparerDossierVivant(empreintesAvant.get(d.path), integrite.empreindreDossierVivant(d.path))])
      .filter(([, c]) => c).map(([d, c]) => `${d.name} (${c.join(', ')})`);
  };
  const listing = [
    ...dirs.map((d) => `- \`${d.dir}/\` → projet **${d.project}**, branche \`${d.branch}\``),
    ...locaux.map((d) => `- \`${d.path}\` → ${t('explore.prompt.depot-local', { name: d.name })}`),
  ].join('\n');

  /* Une exploration tourne dans une SESSION reprenable, comme un codage : la question de
     suivi reprend la session au lieu de recoller la réponse précédente dans le prompt.
     L'agent garde ainsi ce qu'il a lu et compris, pas seulement ce qu'il a écrit — sa
     synthèse est un résumé, pas son raisonnement.
     Le handle est celui déjà enregistré sur les cibles (créé au premier run, ou fourni à la
     création), toutes les cibles d'une exploration partageant la MÊME session : le cwd est
     la racine des clones, pas un dépôt en particulier. */
  const sessionable = !copilot.isDryRun() && agentsession.reprenable();
  const known = targets.find((tg) => tg.session_key) || {};
  let doResume = sessionable && !!known.session_key;
  if (doResume && known.session_cwd && path.resolve(known.session_cwd) !== path.resolve(root)) {
    onLog(t('log.explore.cwd-mismatch'));
    doResume = false;
  }
  /* La réponse précédente n'est réinjectée que HORS session : elle n'a plus lieu d'être
     quand l'agent s'en souvient, et en dry-run ou sur un backend non reprenable elle reste
     le seul fil de continuité. */
  const prev = (previous && !doResume)
    ? `\n\n${t('ask.prompt.precedente')}\n${nonFiable(t('ask.prompt.nf.precedente'), previous)}\n${t('ask.prompt.precedente-suite')}`
    : '';
  /* Nonce FRAIS À CHAQUE APPEL (contrairement à celui d'un codage) : le prompt d'exploration est
     intégralement RENVOYÉ à chaque passe — suivi compris —, la consigne des questions avec lui ;
     rien ne dépend donc de ce que l'agent aurait gardé en mémoire d'un tour précédent. */
  const nonceExplore = task.ask_questions ? nonceRun() : null;
  const blocChantier = chantierTache(task);

  const prompt =
    `${t('explore.prompt.intro', { n: dirs.length })}\n${listing}\n\n`
    + `${t('explore.prompt.question')}${question}${blocEntrees}\n\n`
    + `${t('explore.prompt.libre')}\n`
    + (agentpolicy.modeSecurise()
      ? t('explore.prompt.lecture-seule')
      // Yolo : rien n'est bloqué, y compris l'écriture hors du répertoire de travail — la consigne ne doit pas le re-bloquer.
      : t('explore.prompt.ecriture-libre'))
    + `${prev}${imgBlock}\n\n`
    + (blocChantier ? `${blocChantier}\n\n` : '')
    + `${t('explore.prompt.synthese')} `
    + (agentpolicy.sortieSurStdout('explore', copilot.COPILOT_BIN)
      // Lecture seule tenue par le lanceur : aucun fichier ne peut être écrit, la réponse finale en tient lieu.
      ? t('explore.prompt.sortie-stdout')
      : t('explore.prompt.sortie-fichier', { outRel }))
    /* Option « l'IA peut poser des questions » : une exploration hésite comme un codage —
       « de quel des trois services parles-tu ? » vaut mieux qu'une synthèse à côté du sujet. */
    /* …et on lève la CONTRADICTION avec la consigne ci-dessus : « n'écris rien sur la sortie
       standard » d'un côté, « émets ce bloc à la fin de ta sortie » de l'autre. Un agent doit
       pouvoir poser sa question sans se demander où la mettre. Les deux endroits sont lus. */
    + (task.ask_questions ? `${questions.questionsInstruction(nonceExplore)}\n\n${t('explore.prompt.exception-questions', { outRel })}` : '');

  onLog(t('log.explore.run', { mode: copilot.isDryRun() ? 'dry-run' : t('log.mode.ai'), n: dirs.length, count: dirs.length }));
  let stdout = '';
  let coutUsd = null;
  let compromis = null;   // lecture seule prouvée après coup (lot A5) : null, ou la liste des dépôts + champs changés
  try {
    if (sessionable) {
      const key = `explore-${task.id}`;
      const options = optionsFor(task);
      let created = !doResume;
      let r;
      try {
        r = await agentsession.runInSession({ key, handle: doResume ? known.session_key : null, prompt, cwd: root, resume: doResume, onLog, options, saveur: 'explore', addDirs });
      } catch (e) {
        if (!doResume) throw e;
        // Même repli que pour un codage : la session est perdue, pas l'exploration. On
        // réinjecte la réponse précédente, seul contexte dont dispose une session neuve.
        onLog(t('log.task.resume-failed', { raison: String(e.message).split('\n')[0] }));
        const withPrev = previous
          ? `${prompt}\n\n${t('explore.prompt.avais-produit')}\n${nonFiable(t('ask.prompt.nf.precedente'), previous)}`
          : prompt;
        r = await agentsession.runInSession({ key, prompt: withPrev, cwd: root, resume: false, onLog, options, saveur: 'explore', addDirs });
        created = true;
      }
      stdout = r.text || '';
      coutUsd = r.costUsd;
      copilot.recordUsage('explore', prompt, stdout, null, { kind: 'task', id: task.id }, r.costUsd);
      /* Les cibles d'une exploration partagent la session : toutes portent le même handle — et
         on le réenregistre à chaque passe, l'agent pouvant en rendre un nouveau après reprise. */
      for (const tg of targets) setTarget(tg.id, { session_key: r.handle, session_backend: r.backend, session_cwd: root });
    } else if (copilot.isDryRun() && task.agent_id) {
      /* DRY-RUN + AGENT : la sortie vient du décor de démo, avec ses VRAIS blocs de protocole.
         C'est le seul moyen de montrer — et de tester — ce que produit un agent sans binaire
         d'IA : le cartographe qui crée un agent, l'enquêteur qui nomme un dépôt, l'agent de
         domaine qui signale un écart. Le mock générique, lui, ne rendrait qu'un rapport de
         revue sans rapport avec la demande. */
      const agent = db.prepare('SELECT * FROM agent WHERE id = ?').get(task.agent_id) || {};
      onLog(t('log.dryrun.sortie-agent'));
      stdout = demoAgents.rapport(agent, 'ask', task.agent_question || question, prompt);
      ecrireSousRacine(root, outRel, { contenu: stdout });
      /* ON COMPTE QUAND MÊME. `runPrompt` enregistre la consommation même en dry-run ; cette
         branche-ci court-circuite `runPrompt`, et les runs d'agent étaient donc les SEULS à
         n'apparaître nulle part — carte à « — tokens », footer de télémétrie muet, démo qui
         montre un écran vide de la seule mesure qu'il porte. L'estimation ne demande aucune
         IA : le prompt est vrai, la sortie est celle du décor. */
      copilot.recordUsage('explore', prompt, stdout, null, { kind: 'task', id: task.id });
    } else if (copilot.isDryRun() && specTicket.specDeTache(task.id) && (apresReponses || previous || !task.ask_questions)) {
      /* DRY-RUN + SPEC DE TICKET : la sortie est un bloc <<<SPEC>>> complet au nonce que le
         prompt demande — c'est ce qu'exerce la chaîne entière (job → extraction → version →
         commentaire) sans binaire d'IA. Le mock générique rendrait un rapport de revue. Avant
         la branche des questions : un SUIVI de spec ne repose pas ses questions, il réécrit. */
      const sp = specTicket.specDeTache(task.id);
      onLog(t('log.dryrun.spec'));
      stdout = jiraspec.sortieDryRun(sp.nonce, sp.ticket_key);
      ecrireSousRacine(root, outRel, { contenu: stdout });
      copilot.recordUsage('explore', prompt, stdout, null, { kind: 'task', id: task.id });
    } else if (copilot.isDryRun() && planJira.planDeTache(task.id) && (apresReponses || previous || !task.ask_questions)) {
      /* DRY-RUN + PLAN DE TICKETS : des blocs ORDRE · COMPLEMENT · NOUVEAU · SYNTHESE complets au
         nonce du plan — la chaîne entière (job → extraction → version → publication) sans IA. */
      const pl = planJira.planDeTache(task.id);
      onLog(t('log.dryrun.plan-tickets'));
      stdout = jiraplan.sortieDryRun(pl.nonce, planJira.clesAOrdonner(pl));
      ecrireSousRacine(root, outRel, { contenu: stdout });
      copilot.recordUsage('explore', prompt, stdout, null, { kind: 'task', id: task.id });
    } else if (copilot.isDryRun() && task.ask_questions && !apresReponses) {
      /* Dry-run, première passe : l'agent simule ses questions au lieu de répondre — et il les
         écrit DANS LE FICHIER de réponse, pas sur la sortie standard. C'est ce que fait un
         agent qui suit ce prompt-ci, qui lui demande justement de tout écrire dans ce fichier :
         la simulation doit reproduire le vrai comportement, sinon elle valide un chemin que
         personne n'emprunte. (Le codage et le hors dépôt, eux, répondent sur la sortie
         standard : les deux chemins restent couverts.) */
      onLog(t('log.dryrun.questions'));
      ecrireSousRacine(root, outRel, { contenu: questions.dryrunQuestions(nonceExplore) });
      stdout = t('ask.dryrun.precisions');
    } else {
      stdout = await copilot.runPrompt(prompt, root, { kind: 'explore', addDirs, owner: { kind: 'task', id: task.id } }, onLog);
    }
    /* LE RELEVÉ D'APRÈS, ICI — AVANT le `finally` (plan_secure.md, lot A, point 5) :
       `resetWorktree` efface les traces de FICHIER quoi qu'il arrive, mais un dépôt qui
       « redevient propre » après coup n'a jamais existé pour la garde d'ici — et un
       `.git/config`/`.git/hooks` planté, lui, survit à `resetWorktree` (hors suivi Git). */
    const parDepot = [];
    for (const d of dirs) {
      if (!agentpolicy.integriteExigee()) break;   // yolo sans politique : l'agent a le droit d'écrire, rien à reprocher
      const c = integrite.comparer(empreintesAvant.get(d.cwd), await integrite.empreindre(d.cwd));
      if (c) parDepot.push(`${d.project} (${c.join(', ')})`);
    }
    /* LES DÉPÔTS LOCAUX : jamais remis à zéro, mais leur configuration git et leurs hooks sont relevés comme ceux
       d'un clone — un hook planté s'exécuterait au prochain commit de l'utilisateur. */
    parDepot.push(...locauxTouches());
    if (parDepot.length) compromis = parDepot;
  } finally {
    // garantie lecture seule : quoi qu'il arrive, on annule toute modification
    for (const d of dirs) {
      await git.resetWorktree(d.cwd, () => {});
    }
    onLog(t('log.explore.reset'));
    // La passe a échoué avant le relevé : on le fait quand même, et une compromission prime sur l'erreur de l'agent.
    if (!locauxReleves) {
      const touches = locauxTouches();
      if (touches.length) {
        const detail = touches.join(' ; ');
        onLog(t('log.explore.compromised', { detail }));
        throw new Error(t('err.explore-compromised', { detail }));   // eslint-disable-line no-unsafe-finally
      }
    }
  }

  if (compromis) {
    // Le job appelant (`runTaskJob`) sait déjà consigner une erreur de tâche (statut, last_error,
    // notification `job_failed`) — le même chemin qu'un échec de clone ou de branche manquante.
    const detail = compromis.join(' ; ');
    onLog(t('log.explore.compromised', { detail }));
    try { agentpass.record('task', task.id, 0, { kind: 'explore', prompt, text: stdout, compromised: 1, compromisedDetail: detail }); } catch { /* trace best-effort */ }
    throw new Error(t('err.explore-compromised', { detail }));
  }

  /* L'AGENT A POSÉ DES QUESTIONS : il s'est arrêté avant de répondre, il n'y a donc pas de
     synthèse à enregistrer. On met l'exploration EN ATTENTE — mêmes cibles, même formulaire de
     réponse, même todo que pour un codage — plutôt que d'archiver un fichier vide qui passerait
     pour une réponse. Toutes les cibles portent la question : elles partagent la session. */
  /* Volontairement SANS `apresReponses` : un agent a le droit de reposer une question après
     avoir lu les réponses — c'est même le signe qu'il les a prises au sérieux. Seule la
     simulation du dry-run est bornée, sinon elle bouclerait sur elle-même. */
  let content = '';
  if (fs.existsSync(outAbs)) content = fs.readFileSync(outAbs, 'utf8').trim();

  if (task.ask_questions) {
    /* Le bloc peut arriver par DEUX chemins, et ce n'est pas un détail d'implémentation : le
       prompt d'exploration demande d'écrire la réponse dans un FICHIER et de ne rien dupliquer
       sur la sortie standard, quand la consigne des questions, elle, parle de « la fin de ta
       sortie ». Un agent qui hésite pose donc sa question là où on lui a dit d'écrire — dans le
       fichier. Ne lire que la sortie standard laissait l'exploration se terminer « normalement »,
       avec le bloc brut en guise de réponse et aucun formulaire à l'écran. */
    const qs = questions.parseQuestions(stdout, nonceExplore) || questions.parseQuestions(content, nonceExplore);
    if (qs && qs.length) {
      for (const tg of targets) {
        setTarget(tg.id, { questions_json: JSON.stringify(qs), status: 'needs_input', last_error: null });
      }
      onLog(t('log.task.questions', { n: qs.length, count: qs.length }));
      // Le statut de la SESSION suit celui de ses cibles : sans ça, la carte reste « en cours »
      // pour toujours et la notification « une réponse est attendue » ne part jamais.
      syncTaskStatus(task.id);
      return { needsInput: true };
    }
  }

  if (content) {
    onLog(t('log.explore.answer-read', { path: outRel, n: content.length }));
    copilot.addOutputToLastUsage(content);
  } else {
    onLog(`(fichier ${outRel} vide/absent → repli sur la sortie standard)`);
    content = (stdout || '').trim() || t('explore.aucune-reponse');
  }

  const mdPath = path.join(taskDir(task.id), 'exploration.md');
  /* LE TITRE DU RAPPORT N'EST PAS LE PROMPT. Pour une exploration ordinaire les deux se
     confondent — la question tient sur une ligne. Pour un run d'AGENT, la demande est
     composée : gabarit, fichiers d'entrée, consignes permanentes et blocs de protocole. La
     recopier en titre donnait quatre pages de H1, et faisait apparaître dans le rapport des
     `<<<REPO>>>` d'exemple que le lecteur — et le parseur — prenaient pour de vrais. */
  const titre = task.agent_id ? (task.agent_question || task.agent_name || question) : question;
  const header = `# ${titre}\n\n> Exploration du ${new Date().toLocaleString('fr-FR')} · ${dirs.map((d) => `${d.project} (\`${d.branch}\`)`).join(' · ')}\n\n---\n\n`;
  fs.writeFileSync(mdPath, header + content, 'utf8');
  /* Chaque question de suivi ÉCRASE `exploration.md`. On archive donc la passe : la
     question posée et la réponse obtenue restent consultables ensuite. `unit_id = 0`
     marque une passe de NIVEAU SESSION — une exploration produit une seule réponse
     transversale aux dépôts, pas une par projet. */
  agentpass.record('task', task.id, 0, { kind: previous ? 'followup' : 'run', prompt: question, text: content, costUsd: coutUsd });
  db.prepare('UPDATE task SET md_path = ?, status = ?, last_error = NULL, updated_at = ? WHERE id = ?')
    .run(mdPath, 'done', new Date().toISOString(), task.id);
  onLog(t('log.explore.answer-saved'));
  return { mdPath };
}

/* ================= Points d'entrée ================= */

async function runTask(task, onLog = () => {}, opts = {}) {
  if (task.kind === 'explore') {
    return runExploration(task, { question: task.prompt, previous: null, onLog });
  }
  /* « CRITÈRES D'ABORD » : tant qu'aucune liste n'est validée, la session relève ses critères et s'arrête. Un brouillon
     qui attend déjà un humain (pour la même demande) n'est pas relevé de nouveau : relancer reprend l'attente. Une liste
     validée survit à la relance ; si la demande a changé depuis, l'écran le signale et propose un nouveau relevé — il
     ne le lance pas seul. */
  if (criteres.aRelever(task)) {
    const b = criteres.brouillon(task.id);
    if (b && b.demand_hash === require('./criteres-pur').empreinteDemande(task)) {
      onLog(t('log.task.crit-attend'));
      db.prepare("UPDATE task SET status = 'criteria', updated_at = ? WHERE id = ?").run(new Date().toISOString(), task.id);
      return undefined;
    }
    return require('./criteres-releve').relever(task, onLog);
  }
  /* « Planifier d'abord » : cette passe rend un plan et s'arrête ; « Approuver et coder » fait
     la suite (`runTaskApprovePlan`). Relancer la session replanifie — c'est ce que la case dit —, SAUF un
     projet dont le plan approuvé a échoué au codage (en erreur, un plan rendu : la frise le dit « Plan ✓ ») :
     il est recodé avec ce plan, comme à l'approbation, au lieu de tout replanifier. */
  if (task.plan_first && commune.estCommune(task)) {
    return runCodeTask(task, {
      promptText: buildPlanPrompt(task), promptRepli: buildPlanPrompt(task),
      message: commitMessageFor(task), allowCreate: true, onLog, passKind: 'plan', planOnly: true,
    });
  }
  if (task.plan_first) {
    const voulus = Array.isArray(opts.targetIds) && opts.targetIds.length ? opts.targetIds.map(Number) : null;
    const vises = targetsOf(task.id).filter((tg) => !voulus || voulus.includes(tg.id));
    const aRecoder = vises.filter((tg) => tg.status === 'error' && agentpass.list('task', task.id, tg.id).some((p) => p.kind === 'plan'));
    const aPlanifier = vises.filter((tg) => !aRecoder.includes(tg));
    let echec = null;
    if (aRecoder.length) {
      const ids = aRecoder.map((tg) => tg.id);
      db.prepare(`UPDATE task_target SET status = 'planned' WHERE id IN (${ids.map(() => '?').join(',')})`).run(...ids);
      try { await runTaskApprovePlan(task, ids, '', onLog); } catch (e) { echec = e; }
      if (!aPlanifier.length) { if (echec) throw echec; return undefined; }
    }
    return runCodeTask(task, {
      promptText: buildPlanPrompt(task), promptRepli: buildPlanPrompt(task),
      message: commitMessageFor(task), allowCreate: true, onLog, passKind: 'plan', planOnly: true,
      targetIds: aRecoder.length ? aPlanifier.map((tg) => tg.id) : opts.targetIds,
    });
  }
  return runCodeTask(task, {
    // Premier run : le prompt porte déjà toute la tâche, il n'y a rien à réinjecter par-dessus.
    promptText: buildCodePrompt(task), promptRepli: buildCodePrompt(task),
    message: commitMessageFor(task), allowCreate: true, onLog,
    targetIds: opts.targetIds,
  });
}

// `targetIds` : correction limitée à certains projets d'une session multi-dépôts. Une
// remarque porte presque toujours sur UN dépôt ; la passer à tous refait du travail bon.
/* `passKind: 'scenario'` : l'étape tests de la chaîne de validation — `message`, celui de ses commits ;
   `testsPasses`, une passe par dépôt de tests séparé, lancée après celle de la session (`passeDepotTests`). */
/* Deux options pour une session PORTEUSE de pipeline (la branche d'un autre, sans Codage en amont) :
   `sansSession` — l'étape tests ne lance que les passes des dépôts de tests séparés, les branches de la session
   ne sont pas touchées ; `lectureSeule` — la passe répond sans rien commiter (`execOnTarget`). */
async function runTaskFollowup(task, instruction, onLog = () => {}, { targetIds, imageIds, passKind = 'followup', message: msg = null, testsPasses = [], sansSession = false, lectureSeule = false, apresMerge = null } = {}) {
  const instr = String(instruction || '').trim();
  if (!instr) throw new Error(t('err.demande-de-suivi-vide'));

  if (task.kind === 'explore') {
    const previous = task.md_path && fs.existsSync(task.md_path) ? fs.readFileSync(task.md_path, 'utf8') : '';
    return runExploration(task, { question: instr, previous, onLog, imageIds });
  }
  /* REPRISE APRÈS MERGE : les projets mergés passent sur leur nouvelle branche AVANT la passe — `preparerCible` la
     crée depuis la branche où l'on a mergé (`recreate_branch`), et l'agent reprend sa session, ici restreinte à eux. */
  if (apresMerge) targetIds = await apresMergeSession.basculer(task.id, targetIds, apresMerge.branch, onLog);
  const message = commitMessageFor(task, msg || instr.split('\n')[0].slice(0, 72));
  const promptText = avecChantier(avecConsignes(apresMerge
    ? `${t('task.prompt.suivi.apres-merge')}\n\n${t('task.prompt.suivi.demande')}${instr}`
    : `${commune.estCommune(task) ? t('task.prompt.suivi.commune') : t('task.prompt.suivi.branche')}\n\n`
      + `${t('task.prompt.suivi.demande')}${instr}`, consignesSession(task)), chantierTache(task, { proposer: true }));
  let r = null;
  if (passKind === 'scenario' && sansSession && testsPasses.length) {
    onLog(t('log.task.tests-only'));
    syncTaskStatus(task.id);
  } else {
    r = await runCodeTask(task, { promptText, message, allowCreate: false, onLog, passKind, targetIds, imageIds, scenAvecTests: testsPasses.length > 0, lectureSeule, suivi: passKind === 'followup' ? instr : null });
  }
  if (passKind === 'scenario' && testsPasses.length) {
    for (const p of testsPasses) await passeDepotTests(task, p, { onLog, message });
  }
  return r;
}

/* LA PASSE D'UN DÉPÔT DE TESTS, EN PLACE : l'agent tourne dans le CLONE de l'utilisateur, mis sur la branche de la
   session — les vérificateurs « in place » rejouent ce dossier même. Avant lui, les clones locaux des dépôts de la
   session sont mis sur leur branche de fonctionnalité (au commit que la passe de la session vient de pousser) : la
   consigne ne cite que ces branches et ces chemins, l'agent lit le code lui-même (`--add-dir` quand le CLI le
   prend). Puis commit, push de la branche et merge request en BROUILLON, ouverte une fois. Chaque clone revient
   ensuite où on l'a trouvé ; l'état à remettre est noté sur disque le temps de la passe, pour qu'un redémarrage le
   remette aussi (`chaine-verif.reprendreApresRedemarrage`). Le résultat va dans `p.sortie`, que la chaîne relit :
   aucune erreur n'est levée ici. */
async function passeDepotTests(task, p, { onLog, message }) {
  const cfg = getConfig();
  const out = { texte: '', prompt: '', depart: null, sha: null, pousse: false, mr_iid: p.mr_iid || null, mr_url: p.mr_url || null, erreur: null, cause: null };
  const cwd = p.chemin;
  const aRestaurer = [];
  const journal = journalRestauration(p.sortie);
  let phase = 'clone';   // la cause d'un échec : préparer les clones, puis écrire et pousser
  const garder = () => { fs.mkdirSync(path.dirname(journal), { recursive: true }); fs.writeFileSync(journal, JSON.stringify(aRestaurer), 'utf8'); };
  onLog(`──────── ${p.project} · ${p.branche} (${t('log.task.tests-pass')}) ────────`);
  try {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(p.repo_id);
    if (!repo) throw new Error(t('err.depot-introuvable'));
    const etat = await verifyrun.preparerBrancheEnPlace(repo, { workdir: cwd, checkout_allowed: p.checkout_allowed },
      { branche: p.branche, base: p.base, reprendre: p.reprendre }, onLog);
    aRestaurer.push(etat); garder();
    out.depart = etat.depart;
    for (const pos of p.positions || []) {
      const r = db.prepare('SELECT * FROM repo WHERE id = ?').get(pos.repo_id);
      const cible = db.prepare('SELECT commit_sha FROM task_target WHERE task_id = ? AND repo_id = ? AND commit_sha IS NOT NULL').get(task.id, pos.repo_id);
      if (!r || !cible) continue;
      aRestaurer.push(await verifyrun.preparerInPlace(r, { workdir: pos.workdir, checkout_allowed: pos.checkout_allowed }, cible.commit_sha, onLog));
      garder();
    }
    phase = 'push';
    const prompt = p.prompt;
    out.prompt = prompt;
    const addDirs = (p.positions || []).map((x) => x.workdir);
    if (copilot.isDryRun()) {
      onLog(t('log.dryrun.tests-depot'));
      out.texte = dryrunTests(prompt, cwd, task.id, { zone: 'tests' });
    } else if (agentsession.reprenable()) {
      const r = await agentsession.runInSession({ key: `task-${task.id}-tests-${repo.id}`, prompt, cwd, resume: false, onLog, options: optionsFor(task), saveur: 'code', addDirs });
      out.texte = r.text || '';
      copilot.recordUsage('task', prompt, out.texte, null, { kind: 'task', id: task.id }, r.costUsd);
    } else {
      out.texte = (await copilot.runPrompt(prompt, cwd, { kind: 'task', addDirs, owner: { kind: 'task', id: task.id } }, onLog)) || '';
    }
    onLog(`commit : ${message}`);
    await git.commitAll(cwd, message, onLog);
    out.sha = await git.headSha(cwd);
    if (await git.aheadOf(cwd, p.base)) {
      onLog(`push : git push -u origin ${p.branche}`);
      await git.pushBranch(cwd, p.branche, onLog, git.secretsOf(cfg));
      out.pousse = true;
      if (!out.mr_iid) {
        const mr = await forge.clientFor(repo).createMergeRequest(cfg, repo.project, { source_branch: p.branche, target_branch: p.base, title: p.mr_titre, draft: true });
        out.mr_iid = mr && mr.iid ? mr.iid : null;
        out.mr_url = (mr && mr.web_url) || null;
        onLog(t('log.task.tests-mr', { project: repo.project, iid: out.mr_iid || '?' }));
      }
    }
  } catch (e) {
    out.erreur = String(e.message || e).split('\n')[0];
    out.cause = e.cause === 'branche' ? 'branche' : phase;
    onLog(t('log.task.project-error', { project: p.project, message: out.erreur }));
  }
  // Les clones reviennent où on les a trouvés, dans l'ordre inverse ; un échec n'est jamais masqué.
  for (const etat of aRestaurer.reverse()) {
    const err = await verifyrun.restaurerInPlace(etat, onLog);
    if (!err) continue;
    onLog(`⚠ ${err}`);
    if (!out.erreur) Object.assign(out, { erreur: err, cause: 'restauration' });
  }
  try { fs.rmSync(journal, { force: true }); } catch { /* rien à effacer */ }
  try { fs.mkdirSync(path.dirname(p.sortie), { recursive: true }); fs.writeFileSync(p.sortie, JSON.stringify(out), 'utf8'); }
  catch (e) { onLog(t('log.task.project-error', { project: p.project, message: e.message })); }
}
// L'état des clones à remettre, à côté de la sortie de la passe, le temps qu'elle tourne.
function journalRestauration(sortie) { return `${sortie}.restaurer`; }
/* Après un redémarrage en pleine passe : les clones qu'elle avait déplacés reviennent où on les a trouvés. Rend
   les échecs (texte), vide si tout est revenu. */
async function restaurerClonesLaisses(sortie, onLog = () => {}) {
  const journal = journalRestauration(sortie);
  let etats = [];
  try { etats = JSON.parse(fs.readFileSync(journal, 'utf8')); } catch { return []; }
  const erreurs = [];
  for (const etat of (Array.isArray(etats) ? etats : []).reverse()) {
    const err = await verifyrun.restaurerInPlace(etat, onLog);
    if (err) erreurs.push(err);
  }
  try { fs.rmSync(journal, { force: true }); } catch { /* rien à effacer */ }
  return erreurs;
}

/* « APPROUVER ET CODER » : les cibles planifiées reprennent LEUR session d'agent avec l'ordre de
   réaliser le plan — et la remarque de l'approbateur, s'il en a laissé une. Une cible dont la
   reprise échoue repart d'une session neuve qui reçoit la tâche, le plan (transcription) et l'ordre. */
async function runTaskApprovePlan(task, targetIds, remarque, onLog = () => {}) {
  const voulus = Array.isArray(targetIds) && targetIds.length ? targetIds.map(Number) : null;
  const cibles = targetsOf(task.id).filter((tg) => tg.status === 'planned' && (!voulus || voulus.includes(tg.id)));
  if (!cibles.length) throw new Error(t('err.plan-rien-a-approuver'));
  const promptText = promptApprobationPlan(task, String(remarque || '').trim());
  if (commune.estCommune(task)) {
    agentpass.approuverPlan('task', task.id, targetsOf(task.id)[0].id);
    await lancerCommune(task, { promptText, message: commitMessageFor(task), allowCreate: false, onLog, resume: true, passKind: 'run' });
    return;
  }
  let ok = 0; const fails = [];
  for (const tg of cibles) {
    onLog(`──────── ${tg.project} · ${tg.branch} (${t('log.task.plan-approved')}) ────────`);
    agentpass.approuverPlan('task', task.id, tg.id);
    setTarget(tg.id, { status: 'running', last_error: null });
    try {
      const r = await execOnTarget(task, tg, {
        promptText, message: commitMessageFor(task), allowCreate: false, onLog, resume: true, passKind: 'run',
      });
      if (!(r && r.needsInput)) ok += 1;
    } catch (e) {
      setTarget(tg.id, { status: 'error', last_error: e.message });
      fails.push({ project: tg.project, error: e.message });
      onLog(t('log.task.project-error', { project: tg.project, message: e.message }));
    }
  }
  syncTaskStatus(task.id);
  if (!ok && fails.length) throw new Error(fails.length === 1 ? fails[0].error : `${t('err.aucun-projet-n-a-pu')}\n\n${fails.map((f) => `— ${f.project} :\n${f.error}`).join('\n\n')}`);
}

/* « RÉGÉNÉRER LE PLAN AVEC MES RETOURS » : les cibles planifiées reprennent LEUR session d'agent avec les
   retours, et rendent un plan réécrit — la ligne reste « plan à approuver ». Une reprise impossible
   repart d'une session neuve qui reçoit la tâche, la transcription (le plan précédent) et les retours. */
async function runTaskRevisePlan(task, targetIds, retours, onLog = () => {}) {
  const texte = String(retours || '').trim();
  if (!texte) throw new Error(t('err.plan-retours-requis'));
  const voulus = Array.isArray(targetIds) && targetIds.length ? targetIds.map(Number) : null;
  const cibles = targetsOf(task.id).filter((tg) => tg.status === 'planned' && (!voulus || voulus.includes(tg.id)));
  if (!cibles.length) throw new Error(t('err.plan-rien-a-approuver'));
  if (commune.estCommune(task)) {
    const porteuse = targetsOf(task.id)[0];
    await lancerCommune(task, {
      promptText: promptRevisionPlan(texte),
      promptRepli: [buildPlanPrompt(task), transcriptionDesPasses(task.id, porteuse.id), promptRevisionPlan(texte)].filter(Boolean).join('\n\n'),
      message: commitMessageFor(task), allowCreate: false, onLog, resume: true, passKind: 'plan', planOnly: true,
    });
    return;
  }
  let ok = 0; const fails = [];
  for (const tg of cibles) {
    onLog(`──────── ${tg.project} · ${tg.branch} (${t('log.task.plan-revise')}) ────────`);
    setTarget(tg.id, { status: 'running', last_error: null });
    try {
      await execOnTarget(task, tg, {
        promptText: promptRevisionPlan(texte),
        promptRepli: [buildPlanPrompt(task), transcriptionDesPasses(task.id, tg.id), promptRevisionPlan(texte)].filter(Boolean).join('\n\n'),
        message: commitMessageFor(task), allowCreate: false, onLog, resume: true, passKind: 'plan', planOnly: true,
      });
      ok += 1;
    } catch (e) {
      setTarget(tg.id, { status: 'error', last_error: e.message });
      fails.push({ project: tg.project, error: e.message });
      onLog(t('log.task.project-error', { project: tg.project, message: e.message }));
    }
  }
  syncTaskStatus(task.id);
  if (!ok && fails.length) throw new Error(fails.length === 1 ? fails[0].error : `${t('err.aucun-projet-n-a-pu')}\n\n${fails.map((f) => `— ${f.project} :\n${f.error}`).join('\n\n')}`);
}

// Reprise après réponses de l'utilisateur (ask → stop → resume). Cible UN projet précis :
// la cible qui avait posé des questions, avec ses réponses déjà enregistrées côté serveur.
async function runTaskAnswer(task, targetId, onLog = () => {}) {
  const tg = targetsOf(task.id).find((x) => x.id === Number(targetId));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session-2'));
  const qs = tg.questions_json ? safeParseQuestions(tg.questions_json) : [];
  if (!qs.some((q) => q && q.answer != null && String(q.answer).trim())) {
    throw new Error(t('err.reponses-manquantes'));
  }
  /* UNE EXPLORATION NE SE REPREND PAS COMME UN CODAGE. Il n'y a ni branche ni commit au bout :
     répondre, c'est relancer l'exploration avec les réponses pour question, dans la MÊME
     session — l'agent a gardé ce qu'il a lu, pas seulement ce qu'il a écrit. */
  if (task.kind === 'explore') {
    for (const autre of targetsOf(task.id)) {
      if (autre.status === 'needs_input') setTarget(autre.id, { status: 'running', last_error: null });
    }
    const previous = task.md_path && fs.existsSync(task.md_path) ? fs.readFileSync(task.md_path, 'utf8') : '';
    return runExploration(task, { question: questions.buildAnswerInstruction(qs), previous, onLog, apresReponses: true });
  }
  onLog(`──────── ${tg.project} · ${tg.branch} (${t('log.task.after-answers')}) ────────`);
  setTarget(tg.id, { status: 'running', last_error: null });
  const promptText = avecChantier(avecConsignes(questions.buildAnswerInstruction(qs), commune.estCommune(task) ? consignesSession(task) : consignesPermanentes(tg.repo_id)), chantierTache(task, { proposer: true }));
  try {
    const res = await execOnTarget(task, tg, {
      promptText, message: commitMessageFor(task, t('log.task.answers-commit')),
      allowCreate: false, onLog, resume: true, passKind: 'answer',
    });
    syncTaskStatus(task.id);
    return res; // { needsInput } si l'agent re-pose des questions
  } catch (e) {
    // La reprise a échoué : on marque le projet en erreur (au lieu de le laisser « running »
    // indéfiniment) et on remonte la vraie raison — le formulaire ne réapparaît pas.
    setTarget(tg.id, { status: 'error', last_error: e.message });
    syncTaskStatus(task.id);
    throw e;
  }
}

// Pousse UN projet d'une session (validation manuelle du push).
/* METTRE LA BRANCHE DE TRAVAIL À JOUR AVEC LA BRANCHE DE DÉPART.
 *
 * Le cas : la session a produit sa branche et sa merge request, puis la branche de départ a
 * avancé — et la MR affiche des conflits. On rejoue nos commits par-dessus `origin/<départ>`
 * à jour : l'historique de la branche de départ est CONSERVÉ tel quel, nos changements
 * repassent au-dessus. C'est un `rebase`, pas un `merge` : une fusion fabriquerait un commit
 * de plus et laisserait les deux histoires mêlées.
 *
 * Quand git s'arrête sur un conflit, c'est l'IA qui le tranche — c'est tout l'intérêt du
 * bouton, sinon `git rebase` suffirait. Elle voit les fichiers marqués, avec la consigne :
 * garder ce que la branche de départ a apporté, et y réappliquer notre intention.
 *
 * ON NE POUSSE PAS. Le rebase réécrit l'historique de la branche : l'envoyer demanderait un
 * push forcé, c'est-à-dire réécrire une branche que d'autres ont peut-être déjà tirée. La
 * branche locale est mise à jour, la carte repasse en « commité », et c'est le bouton
 * « Pousser » — un second geste, délibéré — qui l'envoie.
 */
const REBASE_MAX_PASSES = 5;

async function mettreAJourDepuisBase(taskId, targetId, onLog = () => {}) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(Number(taskId));
  if (!task) throw new Error(t('err.session-introuvable'));
  const tg = localsession.resoudre('task_target',
    db.prepare('SELECT * FROM task_target WHERE id = ? AND task_id = ?').get(Number(targetId), task.id));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session'));
  const cfg = getConfig();
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
  if (!repo) throw new Error(t('err.depot-introuvable'));

  const cwd = await git.ensureRepo(cfg, repo, onLog);
  // Un rebase laissé en plan par une exécution coupée empêcherait tout checkout.
  await git.rebaseAbandonner(cwd, onLog);
  await git.ensureCleanWorktree(cwd, onLog);
  const base = tg.base_branch || await git.defaultBranch(cwd);

  if (!await git.refExists(cwd, `refs/heads/${tg.branch}`)) {
    if (!await git.refExists(cwd, `origin/${tg.branch}`)) {
      throw new Error(t('err.branch-missing-run-first', { branch: tg.branch }));
    }
    await git.createBranchFrom(cwd, tg.branch, `origin/${tg.branch}`, onLog);
  } else {
    await git.checkoutBranch(cwd, tg.branch, onLog);
  }

  /* L'ÉCHEC S'INSCRIT SUR LA LIGNE DU PROJET. C'est une action par projet : le message doit
     s'afficher là où l'on a cliqué, pas seulement au niveau de la session — sur une session de
     dix dépôts, une erreur globale ne dit pas lequel a résisté. */
  const echouer = (e) => { setTarget(tg.id, { last_error: String(e.message).slice(0, 2000) }); throw e; };
  const retard = await git.behindOf(cwd, base);
  if (!retard) {
    /* Rien à rattraper. On le DIT plutôt que de rejouer un rebase à vide : « rien ne s'est
       passé » et « tout était déjà bon » se ressemblent trop dans un journal. */
    onLog(t('log.task.rebase.up-to-date', { base }));
    setTarget(tg.id, { last_error: null, mr_conflicts: 0 });
    return { aJour: true, passes: 0 };
  }
  onLog(t('log.task.rebase.start', { branch: tg.branch, base, n: retard, count: retard }));

  let r = await git.rebaseSur(cwd, base, onLog);
  let passes = 0;
  while (!r.ok) {
    if (passes >= REBASE_MAX_PASSES) {
      await git.rebaseAbandonner(cwd, onLog);
      echouer(new Error(t('err.rebase.too-many', { n: REBASE_MAX_PASSES, count: REBASE_MAX_PASSES })));
    }
    passes += 1;
    onLog(t('log.task.rebase.conflict', { n: r.conflits.length, count: r.conflits.length, fichiers: r.conflits.join(', ') }));
    const prompt = t('prompt.rebase-conflicts', {
      branch: tg.branch, base, fichiers: r.conflits.map((f) => `- ${f}`).join('\n'),
    });
    if (copilot.isDryRun()) {
      /* Sans agent, personne ne peut trancher : on remet la branche exactement où elle était.
         Un rebase laissé en plan bloquerait ce clone pour tout le reste. */
      await git.rebaseAbandonner(cwd, onLog);
      echouer(new Error(t('err.rebase.dry-run', { fichiers: r.conflits.join(', ') })));
    }
    // Imputé à la session, comme ses autres passes : sans propriétaire, le rebase ne comptait pas dans son coût.
    await copilot.runPrompt(prompt, cwd, { kind: 'rebase', owner: { kind: 'task', id: task.id } }, onLog);
    const restants = await git.fichiersEnConflit(cwd);
    if (restants.length && restants.some((f) => marqueursDeConflit(path.join(cwd, f)))) {
      await git.rebaseAbandonner(cwd, onLog);
      echouer(new Error(t('err.rebase.markers-left', { fichiers: restants.join(', ') })));
    }
    r = await git.rebaseContinuer(cwd, onLog);
  }

  const sha = await git.headSha(cwd);
  const diff = await git.branchDiff(cwd, base);
  const dpath = path.join(ensureDir(path.join(taskDir(task.id), String(tg.id))), 'diff.patch');
  fs.writeFileSync(dpath, diff, 'utf8');
  /* Retour en « commité » : la branche locale porte désormais autre chose que ce qui est
     poussé, et c'est le bouton « Pousser » qui doit reprendre la main. */
  setTarget(tg.id, {
    base_branch: base, commit_sha: sha, diff_path: dpath,
    push_command: `git push --force-with-lease origin ${tg.branch}`,
    /* Le rebase a réécrit l'historique : la branche ne descend plus de ce qui est publié, et
       un push normal sera refusé. On le RETIENT, au lieu de laisser l'utilisateur buter sur le
       refus puis chercher comment forcer — le bouton « Pousser » le fera de lui-même. */
    force_push: 1,
    /* LE CONFLIT VENAIT DE LA FORGE, LE RATTRAPAGE EST LOCAL. Sans ce reset, le tag « en
       conflit » et le bouton « Mettre à jour avec {base} » restaient affichés indéfiniment —
       jusqu'au push ET au prochain passage de la découverte — alors que les commits viennent
       justement d'être rejoués par-dessus une base à jour : il n'y a plus rien à rattraper tant
       qu'un nouveau push distant ne fait pas repartir la branche en retard. La découverte
       remettra le drapeau à 1 elle-même si la forge voit encore un problème après le push. */
    mr_conflicts: 0,
    status: 'committed', last_error: null,
  });
  syncTaskStatus(task.id);
  onLog(t('log.task.rebase.done', { base, n: retard, count: retard, passes }));
  return { aJour: false, passes };
}

/* Un fichier porte-t-il encore des marqueurs de conflit ? L'agent peut très bien dire qu'il a
   résolu et laisser un `<<<<<<<` : `rebase --continue` commiterait alors les marqueurs dans la
   branche, et personne ne le verrait avant la relecture de la merge request. */
function marqueursDeConflit(fichier) {
  try {
    return /^(<{7}|>{7}|={7})( |$)/m.test(fs.readFileSync(fichier, 'utf8'));
  } catch { return false; }
}

/* LE GARDE-FOU DE L'INTENTION, hors de Converger : une session qui pousse sur la branche d'une MR déjà revue (« Faire
   corriger par l'IA », « Appliquer la revue », tout suivi) a peut-être réécrit un commentaire ou un test au lieu du code.
   Ce que ses commits retirent est gardé sur la MR pour la revue suivante (`review/retouches-intention.js`). */
async function noterRetouches(cwd, tg, cfg, onLog) {
  const r = await retouchesIntention.noterAvantPush(cwd, tg.repo_id, tg.branch, cfg);
  if (r) onLog(t('log.task.retouches', { n: r.n, count: r.n }));
}

/* `force` : décidé par la case de la confirmation. `undefined` (« Pousser tout », auto-push,
   appel interne) → on retombe sur le drapeau posé par le rattrapage, qui sait qu'un push normal
   serait refusé. Un `false` EXPLICITE, lui, est respecté : refuser de forcer est une décision
   aussi, et la forge dira non — ce qui est la bonne réponse. */
async function pushTarget(taskId, targetId, onLog = () => {}, { force } = {}) {
  const cfg = getConfig();
  const tg = localsession.resoudre('task_target', db.prepare(`SELECT tt.*, repo.project, repo.forge FROM task_target tt
    JOIN repo ON repo.id = tt.repo_id WHERE tt.id = ? AND tt.task_id = ?`).get(targetId, taskId));
  if (!tg) throw new Error(t('err.projet-introuvable-pour-cette-session-2'));
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
  const cwd = git.cloneDirFor(cfg, repo);
  const forcer = force === undefined ? !!tg.force_push : !!force;
  onLog(`push ${tg.project} : git push ${forcer ? '--force-with-lease ' : ''}-u origin ${tg.branch}`);
  /* L'ÉCHEC S'INSCRIT SUR LA LIGNE DU PROJET, comme le fait déjà « Pousser tout ». Sans ça,
     un refus — le bail qui protège le commit d'un collègue, typiquement — n'apparaissait qu'au
     niveau de la session : on cliquait « Pousser » sur une ligne et le message s'affichait
     ailleurs. `pushTargets` rattrape déjà le sien ; il n'écrase pas celui-ci. */
  await noterRetouches(cwd, tg, cfg, onLog);
  try {
    await git.pushBranch(cwd, tg.branch, onLog, git.secretsOf(cfg), { force: forcer });
  } catch (e) {
    setTarget(tg.id, { last_error: String(e.message).slice(0, 2000) });
    throw e;
  }
  // Le drapeau décrit l'état de la branche, pas une préférence : une fois poussée, il tombe.
  setTarget(tg.id, { status: 'pushed', force_push: 0, last_error: null });
  syncTaskStatus(taskId);
  onLog(t('log.task.pushed'));
  await mrsSession.recibleMr(tg.id, onLog);
}

/* Pousse PLUSIEURS projets d'une session en un seul job. Un projet en échec n'interrompt pas
   les autres — c'est la règle de tout ce qui est multi-dépôts ici : sur dix branches, une
   permission refusée sur la troisième ne doit pas laisser les sept dernières non poussées. */
async function pushTargets(task, targetIds, onLog = () => {}) {
  const voulus = new Set((targetIds || []).map(Number));
  const cibles = targetsOf(task.id).filter((tg) => voulus.has(tg.id));
  if (!cibles.length) throw new Error(t('err.projet-introuvable-pour-cette-session-2'));
  let ok = 0; const echecs = [];
  for (const tg of cibles) {
    onLog(`──────── ${tg.project} · ${tg.branch} ────────`);
    try { await pushTarget(task.id, tg.id, onLog); ok += 1; }
    catch (e) {
      setTarget(tg.id, { last_error: e.message });
      echecs.push(tg.project);
      onLog(t('log.task.project-error', { project: tg.project, message: e.message }));
    }
  }
  syncTaskStatus(task.id);
  onLog(t('log.task.pushed-n', { ok, total: cibles.length, echecs: echecs.length ? t('log.task.push-failed', { liste: echecs.join(', ') }) : '' }));
  return { pushed: ok, failed: echecs.length };
}

module.exports = {
  reconcileTargets, pushTargets,
  runTask, runTaskFollowup, mettreAJourDepuisBase, runTaskAnswer, runTaskApprovePlan, runTaskRevisePlan, buildPlanPrompt, promptRevisionPlan, pushTarget, targetsOf, setTarget, syncTaskStatus,
  execOnTarget, buildCodePrompt, commitMessageFor, saveAgentOutput, reappliquerMessage, restaurerClonesLaisses,
};
