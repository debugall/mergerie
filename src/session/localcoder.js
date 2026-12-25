'use strict';
/* « Codage hors dépôt » : l'IA réalise le prompt DIRECTEMENT dans des dossiers locaux
   arbitraires, EN PLACE — par défaut aucun git (ni branche, ni commit, ni push) ; un nom de
   branche donné à la création active le parcours de `localgit.js`. Chaque
   dossier est traité l'un après l'autre ; un dossier en échec n'interrompt pas les autres.

   ⚠ Pas de filet : l'agent modifie les fichiers du dossier fourni par l'utilisateur.
   La confirmation et l'avertissement se font côté UI ; ici on exécute. */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const localdirs = require('../data/localdirs');
const localsession = require('../data/localsession');
const copilot = require('../agent/copilot');
const agentsession = require('../agent/session');
const agentpolicy = require('../agent/policy');
const proc = require('../core/proc');
const agentpass = require('../agent/pass');
const localsnapshot = require('./localsnapshot');
const localgit = require('./localgit');
const localrepos = require('../git/localrepos');
const communeLocale = require('./commune-locale');
const { commitMessageFor, promptRevisionPlan } = require('./taskrunner');
const { getConfig } = require('../data/config');
const { avecConsignes, avecChantier, blocPerimetre } = require('../core/prompts');
const decisionsChantier = require('../notes/chantiers-decisions');
const { nonceRun } = require('../core/nonfiable');
const questions = require('../agent/questions');
const pieces = require('../agent/pieces');
const connaissanceJointe = require('../agent/connaissance-jointe');
const { t } = require('../core/i18n');

const now = () => new Date().toISOString();

/* Retour de l'agent pour UN dossier : ce qu'il dit avoir fait. C'est la seule fenêtre
   sur le travail quand rien n'a changé dans le dossier — typiquement quand l'IA a
   RÉPONDU au lieu de coder (prompt incomplet). Chaque itération est conservée
   (prompt + retour) via `agentpass` ; `output_path` pointe la plus récente. */
function saveAgentOutput(taskId, dirId, text, meta = {}) {
  const { n, outPath } = agentpass.record('local', taskId, dirId, {
    kind: meta.kind || 'run', prompt: meta.prompt, text,
  });
  if (outPath) setDir(dirId, { output_path: outPath });
  // Le numéro sert à revenir annoter la passe avec ce qu'elle a changé dans le dossier.
  return n;
}

/* Comme `setTarget` côté dépôt : les trois champs de session sont DÉTOURNÉS vers
   `local_session`. Un handle d'agent ne vaut que dans le `~/.claude` de la machine qui l'a
   créé, alors que la session, elle, se partage. */
const CHAMPS_SESSION = ['session_key', 'session_backend', 'session_cwd', 'contexte'];

function setDir(id, patch) {
  const session = {};
  const reste = {};
  for (const [k, v] of Object.entries(patch)) {
    if (CHAMPS_SESSION.includes(k)) session[k] = v; else reste[k] = v;
  }
  if (Object.keys(session).length) {
    const ligne = db.prepare('SELECT uid FROM local_task_dir WHERE id = ?').get(id);
    if (ligne) {
      localsession.ecrire('local_task_dir', ligne.uid, { ...localsession.lire('local_task_dir', ligne.uid), ...session });
    }
  }
  const cols = Object.keys(reste).map((k) => `${k} = @${k}`).join(', ');
  if (!cols) return;
  db.prepare(`UPDATE local_task_dir SET ${cols}, updated_at = @u WHERE id = @id`).run({ ...reste, u: now(), id });
}

// Statut agrégé de la session à partir de ses dossiers.
const lireQuestions = (d) => {
  try { return d && d.questions_json ? JSON.parse(d.questions_json) : []; } catch { return []; }
};

function syncStatus(taskId) {
  // « Inchangé » (session commune : un dossier que l'agent n'a pas eu à toucher) ne pèse pas.
  const dirs = db.prepare('SELECT status FROM local_task_dir WHERE task_id = ?').all(taskId).filter((d) => d.status !== 'unchanged');
  let status = 'done';
  if (dirs.some((d) => d.status === 'running')) status = 'running';
  /* UN DOSSIER QUI ATTEND UNE RÉPONSE tient toute la session en attente : afficher « terminée »
     alors qu'une question est posée ferait passer à autre chose sans y répondre — et le travail
     de ce dossier-là ne repartirait jamais. */
  else if (dirs.some((d) => d.status === 'needs_input')) status = 'needs_input';
  // Un plan attend son approbation : la même attente qu'une question.
  else if (dirs.some((d) => d.status === 'planned')) status = 'planned';
  else if (dirs.length && dirs.every((d) => d.status === 'error')) status = 'error';
  db.prepare('UPDATE local_task SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), taskId);
}

/* Une passe de l'IA sur tous les dossiers de la session.
   `opts.instruction` = demande de suivi : le prompt change et la session d'agent de
   chaque dossier est REPRISE (l'IA garde le contexte de ce qu'elle vient de faire).
   `opts.answersDirId` = reprise après questions : SEUL ce dossier repart, avec les réponses
   pour prompt — les autres n'ont rien demandé et n'ont pas à retravailler.
   `opts.dirIds` = relance ciblée : on ne refait QUE ces dossiers. Sur une session à cinq
   dossiers dont un a échoué, tout relancer coûte quatre passes d'agent pour rien.
   `opts.pousser` = la convergence lancée depuis la carte : pousse même sans auto-push coché. */
/* Ce qui entoure toute demande hors dépôt : les consignes permanentes des réglages, puis la
   liberté d'écrire à côté du dossier. « Dans ce dossier » se lit comme une clôture : l'agent
   refuse alors d'écrire à côté, alors que le lanceur ne l'en empêche pas. En yolo rien n'est
   bloqué — la consigne le dit. Sur une session à plusieurs dossiers, la liberté s'arrête aux AUTRES
   dossiers de la session : leurs propres passes les traitent (`perimetre`, cf. `blocPerimetre`). */
function cadrer(texte, perimetre = '') {
  const libre = agentpolicy.modeSecurise() ? ''
    : perimetre
      ? '\n\nTu peux lire et écrire des fichiers en dehors de ce dossier si la tâche l’exige, sauf dans les autres '
        + 'dossiers de cette session (ci-dessous) : rien d’autre ne te l’interdit.'
      : '\n\nTu peux lire et écrire des fichiers en dehors de ce dossier si la tâche l’exige : rien ne te l’interdit.';
  return avecConsignes(texte, getConfig().ai_extra_instructions) + libre + avecPerimetre('', perimetre);
}
const avecPerimetre = (texte, perimetre) => (perimetre ? `${texte}\n\n${perimetre}` : texte);
const introPremierePasse = (demande) => 'Réalise la tâche de développement suivante dans ce dossier. '
  + `Modifie directement les fichiers nécessaires.\n\n${demande}`;
/* L'ONGLET ASSISTANT IA (Git → Dépôt local, `origine = 'assistant'`) : un PROMPT LIBRE, pas une tâche de
   développement. Le cadrage d'une session de codage (« réalise la tâche », « applique en modifiant les fichiers »)
   pousserait l'agent à écrire du code pour répondre à une simple question : ici, c'est le message qui décide. */
const REGLE_ASSISTANT = 'Si c’est une question, réponds-y sans modifier aucun fichier. Si c’est une demande de modification, '
  + 'fais-la directement dans les fichiers de ce dossier. Dans les deux cas, ne commite et ne pousse rien.';
const introAssistant = (message) => `L’utilisateur t’écrit librement à propos de ce dossier. ${REGLE_ASSISTANT}\n\nMessage : ${message}`;
const suiviAssistant = (message) => `Suite de la conversation, dans le même dossier. ${REGLE_ASSISTANT}\n\nMessage : ${message}`;
/* « PLANIFIER D'ABORD », hors dépôt : la première passe lit le dossier et rend un plan, sans rien écrire
   (l'agent tourne avec la saveur `plan`) ; « Approuver et coder » reprend la session du dossier avec l'ordre
   de le réaliser ; « Régénérer le plan » lui renvoie les retours. Pas de « libre d'écrire à côté » ici :
   une passe de plan n'écrit nulle part. Une reprise impossible repart d'une session neuve qui reçoit la
   tâche, le dernier plan et l'ordre (`repli`). */
const promptPlan = (demande, perimetre = '') => avecPerimetre(avecConsignes('Tu prépares une tâche de développement dans ce dossier. NE MODIFIE '
  + 'AUCUN FICHIER et ne lance aucune commande qui écrit : cette passe est une lecture. Étudie le code concerné et '
  + 'rédige un PLAN d\'implémentation en Markdown : les fichiers à toucher et pourquoi, les étapes dans l\'ordre, les '
  + 'risques ou effets de bord, les questions que tu te poses. Réponds par le plan seul — il sera relu et approuvé '
  + `par un humain avant que tu ne codes, dans cette même session.\n\nTâche : ${demande}`, getConfig().ai_extra_instructions), perimetre);
const promptApprobation = (remarque, perimetre) => cadrer('Le plan que tu as proposé est approuvé. Réalise-le maintenant dans '
  + 'ce dossier : modifie directement les fichiers nécessaires, dans l\'ordre que tu as prévu. Si un point du plan '
  + 's\'avère impossible, fais au plus proche et dis-le dans ta réponse.' + (remarque ? `\n\nRemarque avant de coder : ${remarque}` : ''), perimetre);
function dernierPlan(d) {
  try { return d.output_path && fs.existsSync(d.output_path) ? fs.readFileSync(d.output_path, 'utf8') : ''; } catch { return ''; }
}

/** Le prompt d'une première passe, tel que l'agent le reçoit — partagé avec l'export en script. */
const promptPremierePasse = (demande, perimetre = '') => cadrer(introPremierePasse(demande), perimetre);

/* Le périmètre de la passe d'UN dossier : la session entière, pas seulement les dossiers que cette
   passe relance — une relance ciblée ne rend pas les autres moins présents. */
function perimetreDossier(tous, d) {
  return blocPerimetre({ ici: d.path || d.dir_label || '?', autres: tous.filter((x) => x.id !== d.id).map((x) => x.path || x.dir_label || '?') });
}

async function runLocal(taskId, onLog = () => {}, opts = {}) {
  const task = db.prepare('SELECT * FROM local_task WHERE id = ?').get(taskId);
  if (!task) throw new Error(t('err.session-introuvable'));
  const reponses = opts.answersDirId ? Number(opts.answersDirId) : null;
  const followup = String(opts.instruction || '').trim();
  const approuver = opts.approuver || null;
  const reviser = String(opts.reviser || '').trim();
  // Une passe de plan : la première d'une session « Planifier d'abord » (ou sa relance), ou une révision.
  const planifier = !reponses && !followup && !approuver && !!(reviser || task.plan_first);
  const passKind = planifier ? 'plan' : reponses ? 'answer' : (followup ? 'followup' : 'run');
  const voulus = Array.isArray(opts.dirIds) && opts.dirIds.length
    ? new Set(opts.dirIds.map(Number)) : null;
  /* LE CHEMIN EST RÉSOLU ICI, sur ce poste. Une session hors dépôt peut venir d'un collègue :
     sa ligne porte l'empreinte du dossier et son libellé, pas un chemin qui n'existerait que
     chez lui. Sans correspondance locale, on refuse de lancer plutôt que de faire travailler
     l'agent dans le vide — ou pire, dans un dossier homonyme qui n'est pas le bon. */
  const carteDirs = localdirs.carte();
  const poignees = localsession.carte('local_task_dir');
  const tous = db.prepare('SELECT * FROM local_task_dir WHERE task_id = ? ORDER BY id').all(taskId)
    .map((d) => ({ ...localsession.resoudre('local_task_dir', d, poignees), path: carteDirs.get(d.dir_hash) || null }));
  const dirs = tous.filter((d) => (reponses ? d.id === reponses : (!voulus || voulus.has(d.id))));
  if (!dirs.length) throw new Error(t('err.local.no-dir'));
  db.prepare("UPDATE local_task SET status = 'running', last_error = NULL, updated_at = ? WHERE id = ?").run(now(), taskId);

  // Captures jointes : référencées par chemin ABSOLU (l'agent tourne en place dans le
  // dossier de l'utilisateur, sans clone — on ne copie donc rien dans ses dossiers).
  /* Pièces jointes : chemins ABSOLUS, jamais copiées. L'agent travaille EN PLACE dans le
     dossier de l'utilisateur — y déposer des fichiers de travail y laisserait des traces que
     personne n'a demandées. La règle « consigne initiale + suivi en cours » vit dans
     `pieces.js`, partagée avec les autres saveurs. */
  const imgBlock = pieces.blocPrompt('local', taskId, { ids: opts.imageIds, onLog })
    // La connaissance jointe : désignée là où elle est rangée, rien n'est déposé dans le dossier de l'utilisateur.
    + connaissanceJointe.bloc(task, { onLog });

  // Suivi : même esprit que `taskrunner.runTaskFollowup`, sans la mention de git
  // (ici l'IA travaille EN PLACE, il n'y a ni branche ni commit précédent).
  /* Les consignes permanentes des réglages valent ICI AUSSI : « hors dépôt » change l'endroit
     où l'IA travaille, pas la façon dont on veut qu'elle travaille. */
  /* Reprise après réponses : le prompt EST la réponse aux questions. L'agent garde le reste
     dans sa session — réexpliquer la tâche lui ferait recommencer au lieu de continuer. */
  const nonceQuestions = task.ask_questions ? nonceRun() : null;
  const repondu = reponses
    ? questions.buildAnswerInstruction(lireQuestions(dirs[0]))
    : null;
  /* Les décisions des chantiers de la session, sous un budget commun (`workspace.md` § 8) ; une passe qui
     code peut en proposer. '' hors chantier — et jamais au prix de la passe. */
  let chantierLu = '';
  try {
    const b = decisionsChantier.blocPour('local_task', task.id);
    decisionsChantier.noterTransmises('local_task', task.id, b.chantiers.length ? b.n : null);
    chantierLu = b.chantiers.length ? b.texte : '';
  } catch { chantierLu = ''; }
  const nonceDecisions = chantierLu ? nonceRun() : null;
  const chantierCodage = chantierLu ? `${chantierLu}\n\n${decisionsChantier.instruction(nonceDecisions)}` : '';
  // Le prompt d'UN dossier : la même demande partout, le périmètre propre à chacun.
  /* `m` : le mode de la passe d'UN dossier — celui du job, sauf pour un dossier dont le plan approuvé a
     échoué au codage, recodé avec ce plan (`apresPlan`, plus bas). */
  const promptDe = (perim, { planifier, approuver }) => (planifier ? (reviser ? avecPerimetre(promptRevisionPlan(reviser), perim) : avecChantier(promptPlan(`${task.prompt}${imgBlock}`, perim), chantierLu))
    : approuver ? avecChantier(promptApprobation(String(approuver.remarque || '').trim(), perim), chantierCodage)
    : cadrer(repondu || (task.origine === 'assistant'
    ? (followup ? suiviAssistant(`${followup}${imgBlock}`) : introAssistant(`${task.prompt}${imgBlock}`))
    : followup
    ? 'Tu as déjà travaillé dans ce dossier lors d’une passe précédente. Applique la demande '
      + `de suivi ci-dessous en modifiant directement les fichiers.\n\nDemande de suivi : ${followup}${imgBlock}`
    : introPremierePasse(`${task.prompt}${imgBlock}`)), perim)
    + (chantierCodage ? `\n\n${chantierCodage}` : '')
    /* Option « l'IA peut poser des questions » : hors dépôt aussi. C'est même là qu'elle
       compte le plus — l'agent travaille EN PLACE, sans branche ni commit à relire : mieux
       vaut une question qu'un fichier réécrit selon une hypothèse qu'on n'a pas validée. */
    + (task.ask_questions && !planifier ? questions.questionsInstruction(nonceQuestions) : ''));
  // Sans la session du dossier : la tâche, le dernier plan, puis l'ordre — sinon l'agent ne saurait de quoi on parle.
  const repli = (d, promptText, { planifier, approuver }) => ((planifier && reviser) || approuver
    ? [promptPlan(`${task.prompt}${imgBlock}`), dernierPlan(d) ? `Ton plan précédent :\n\n${dernierPlan(d)}` : '', promptText].filter(Boolean).join('\n\n')
    : promptText);

  /* L'AGENT S'EST ARRÊTÉ POUR DEMANDER. Le dossier passe EN ATTENTE — ni succès ni échec —
     et garde ses questions ; la file se libère. Rendre `true` fait sauter la fin du tour :
     marquer « fait » un dossier où rien n'a été décidé serait le pire des deux. */
  function attendQuestions(tache, id, dossier, texte, log) {
    // Les décisions que la passe PROPOSE au chantier, lues ici : c'est le seul endroit où la sortie passe.
    if (nonceDecisions) {
      try { decisionsChantier.enregistrerProposees('local_task', tache.id, texte, nonceDecisions, tache.uid || String(tache.id)); } catch { /* jamais au prix de la passe */ }
    }
    if (!tache.ask_questions) return false;
    const qs = questions.parseQuestions(texte, nonceQuestions);
    if (!qs || !qs.length) return false;
    setDir(dossier.id, { questions_json: JSON.stringify(qs), status: 'needs_input', last_error: null });
    log(t('log.task.questions', { n: qs.length, count: qs.length }));
    return true;
  }

  /* LA PASSE DE PLAN D'UN DOSSIER : ni branche posée, ni mesure du dossier, ni commit — l'agent lit et
     rend son plan, le dossier passe « plan à approuver ». */
  async function passePlan(d, promptText) {
    const m = { planifier: true, approuver: null };
    onLog(t('log.local.plan', { mode: copilot.isDryRun() ? 'dry-run' : 'IA' }));
    let texte;
    if (copilot.isDryRun()) {
      onLog('$ (DRY-RUN — l’agent rend un plan, sans toucher aux fichiers)');
      texte = `# Plan (dry-run${reviser ? ', révisé avec tes retours' : ''})\n\n1. Lire les fichiers concernés par « ${String(task.prompt || '').split('\n')[0].slice(0, 80)} ».\n2. Écrire la modification.\n3. Ajouter un test.\n\n> Simulation dry-run : approuve pour que la session code.`;
    } else if (agentsession.backendName() !== 'unknown') {
      const key = `local-${taskId}-dir-${d.id}`;
      const doResume = !!(reviser && d.session_key);
      let r;
      try {
        r = await agentsession.runInSession({ key, handle: doResume ? d.session_key : null, prompt: doResume ? promptText : repli(d, promptText, m), cwd: d.path, resume: doResume, onLog, saveur: 'plan' });
      } catch (e) {
        if (!doResume) throw e;
        onLog(`⚠ reprise impossible (${String(e.message).split('\n')[0]}) → session neuve`);
        r = await agentsession.runInSession({ key, prompt: repli(d, promptText, m), cwd: d.path, resume: false, onLog, saveur: 'plan' });
      }
      copilot.recordUsage('task', promptText, r.text || '', null, { kind: 'local', id: taskId });
      setDir(d.id, { session_key: r.handle, session_backend: r.backend, session_cwd: d.path, contexte: r.contexte || null });
      texte = r.text || '';
    } else {
      texte = await copilot.runPrompt(repli(d, promptText, m), d.path, { kind: 'task' }, onLog);
    }
    saveAgentOutput(taskId, d.id, texte, { kind: 'plan', prompt: promptText });
    setDir(d.id, { status: 'planned', last_error: null, questions_json: null });
    onLog(t('log.task.planned'));
  }

  /* SESSION COMMUNE (« Un seul agent pour tous les dossiers ») : une passe pour tous, dans un espace à liens
     (`session/commune-locale`). Un suivi ou des réponses visent d'abord un dossier, mais la passe est commune. */
  if (communeLocale.estCommuneLocale(task, tous)) {
    const porteuse = tous[0];
    const m = { planifier, approuver };
    if (approuver) agentpass.approuverPlan('local', taskId, porteuse.id);
    const promptText = promptDe('', m);
    try {
      const ok = await communeLocale.passeLocaleCommune(task, tous, {
        onLog, planifier, approuver, reviser, passKind, followup: followup || null, reponses, nonceQuestions, pousser: !!opts.pousser,
        promptText, promptRepli: repli(porteuse, promptText, m),
        focus: followup && voulus ? [...voulus] : null,
        statutsAvant: new Map(tous.map((d) => [d.id, d.status])),
      }, { setDir, saveAgentOutput, commitMessageFor });
      syncStatus(taskId);
      onLog(t('log.local.done', { ok, total: tous.length }));
    } catch (e) {
      syncStatus(taskId);
      throw e;
    }
    return;
  }

  let ok = 0;
  for (const d of dirs) {
    if (proc.isCancelled()) break;
    onLog(`──────── ${d.path || d.dir_label || '?'} ────────`);
    /* UN PLAN APPROUVÉ QUI A ÉCHOUÉ AU CODAGE (un `git checkout` refusé, un agent indisponible) : relancer ce
       dossier le recode avec son plan, comme « Approuver et coder », au lieu de tout replanifier — la frise le
       montre déjà « Plan ✓ ». Les autres dossiers suivent le mode du job. */
    const apresPlan = planifier && !reviser && d.status === 'error' && agentpass.list('local', taskId, d.id).some((p) => p.kind === 'plan');
    const m = apresPlan ? { planifier: false, approuver: { remarque: '' } } : { planifier, approuver };
    const kindIci = apresPlan ? 'run' : passKind;
    if (apresPlan) onLog(t('log.local.recode-approved'));
    const promptText = promptDe(perimetreDossier(tous, d), m);
    setDir(d.id, { status: 'running', last_error: null, followup_failed: null });
    if (m.approuver) agentpass.approuverPlan('local', taskId, d.id);
    try {
      /* LE DOSSIER D'UN AUTRE POSTE. Une session hors dépôt peut venir d'un collègue : sa ligne
         dit quel dossier, pas où il est. On le dit franchement plutôt que de laisser tomber
         sur « introuvable » — et surtout plutôt que de lancer l'agent dans un homonyme. */
      if (!d.path) {
        throw new Error(t('err.local-dir-other-machine', { label: d.dir_label || '?', owner: d.owner || '?' }));
      }
      // Chemin fourni par l'utilisateur : on vérifie juste qu'il désigne un dossier.
      let st;
      try { st = fs.statSync(d.path); } catch { throw new Error('Dossier introuvable'); }
      if (!st.isDirectory()) throw new Error('Le chemin n’est pas un dossier');
      if (m.planifier) {
        await passePlan(d, promptText);
        continue;
      }

      /* L'ÉTAT DU DOSSIER AVANT QUE L'AGENT N'Y TOUCHE. C'est l'autre borne du diff de cette
         itération : ici il n'y a ni branche ni commit, donc rien ne dirait, en relisant un
         suivi, ce que CE suivi a changé. Le dossier de l'utilisateur ne reçoit rien — le
         dépôt de suivi vit dans le dossier de travail de Mergerie (`localsnapshot`). `null`
         quand la mesure est impossible ou renoncée : on code quand même, l'écran se tait. */
      /* UNE BRANCHE DEMANDÉE : elle est posée AVANT l'agent, pour que le diff de la passe et le
         commit qui suit tombent dessus. Un dossier sale passe : ce qui y traîne est relevé, le commit le laissera. */
      let saleAvant = null;
      if (task.branch) {
        const g = await localgit.preparer(d.path, task.branch, onLog, { depart: d.replay_sha });
        setDir(d.id, { branch: task.branch, base_branch: g.base || d.base_branch || null });
        saleAvant = g.sales;
      }
      // Le point de départ, à la première passe : le commit du dossier (s'il est un dépôt git), ce qu'un rejeu reprendra.
      if (!d.start_sha) setDir(d.id, { start_sha: await localgit.headSiGit(d.path) });
      // La branche de CETTE passe, figée : un changement de branche fait plus tard dans le dossier ne la réécrit pas.
      setDir(d.id, { branche_session: localrepos.brancheDuDossier(d.path) });
      const avant = await localsnapshot.avant(taskId, d.id, d.path, onLog);
      let passeN = null;
      /* …et la borne d'arrivée, posée dès que l'agent a rendu la main — y compris quand il
         s'est arrêté pour poser ses questions. Hors dépôt, rien ne l'empêche d'avoir déjà
         modifié des fichiers avant de demander : ne pas mesurer là perdrait justement ce
         qu'on voudrait relire. */
      const mesurer = async () => {
        if (!avant || !passeN) return;
        const r = await localsnapshot.apres(taskId, d.id, avant, onLog);
        if (r) agentpass.attacherDiff('local', taskId, d.id, passeN, { baseSha: avant, headSha: r.sha, diff: r.diff });
      };

      onLog(`codage (${copilot.isDryRun() ? 'dry-run' : 'IA'})`);
      // (Pas pour une conversation de l'assistant : son premier message reçoit une réponse, pas une question simulée.)
      if (copilot.isDryRun() && task.ask_questions && task.origine !== 'assistant' && !followup && !reponses) {
        // Dry-run, première passe : l'agent simule ses questions plutôt que de coder.
        onLog('$ (DRY-RUN — l’agent pose des questions)');
        const dryText = questions.dryrunQuestions(nonceQuestions);
        passeN = saveAgentOutput(taskId, d.id, dryText, { kind: kindIci, prompt: promptText });
        attendQuestions(task, taskId, d, dryText, onLog);
        await mesurer();
        continue;
      } else if (copilot.isDryRun()) {
        // dry-run : trace visible, aucune vraie modification de code.
        fs.appendFileSync(path.join(d.path, 'PROJ_LOCAL_DRYRUN.md'), `\n## ${task.prompt.slice(0, 120)}\n`, 'utf8');
        passeN = saveAgentOutput(taskId, d.id, `(dry-run) ${followup ? 'Suivi appliqué' : 'Tâche réalisée'} dans \`${d.path}\`.`, { kind: kindIci, prompt: promptText });
      } else if (agentsession.backendName() !== 'unknown') {
        // Session reprenable par dossier (clé local-<task>-dir-<id>) → commande de reprise copiable.
        const key = `local-${taskId}-dir-${d.id}`;
        // Une demande de suivi n'a de sens qu'en reprise : sans le contexte de la passe
        // précédente, l'IA relirait tout et « corrige ceci » ne voudrait rien dire.
        const doResume = !!d.session_key;
        let r; let created = !doResume;
        try {
          r = await agentsession.runInSession({ key, handle: doResume ? d.session_key : null, prompt: doResume ? promptText : repli(d, promptText, m), cwd: d.path, resume: doResume, onLog, saveur: 'local' });
        } catch (e) {
          if (!doResume) throw e;
          onLog(`⚠ reprise impossible (${String(e.message).split('\n')[0]}) → session neuve`);
          r = await agentsession.runInSession({ key, prompt: repli(d, promptText, m), cwd: d.path, resume: false, onLog, saveur: 'local' });
          created = true;
        }
        copilot.recordUsage('task', promptText, r.text || '', null, { kind: 'local', id: taskId });
        passeN = saveAgentOutput(taskId, d.id, r.text, { kind: kindIci, prompt: promptText });
        // À chaque passe : une reprise peut rendre un identifiant nouveau (cf. agentsession).
        setDir(d.id, { session_key: r.handle, session_backend: r.backend, session_cwd: d.path, contexte: r.contexte || null });
        if (attendQuestions(task, taskId, d, r.text, onLog)) { await mesurer(); continue; }
      } else {
        // Backend non reprenable → appel one-shot (pas de commande de reprise possible).
        const out = await copilot.runPrompt(repli(d, promptText, m), d.path, { kind: 'task' }, onLog); // renvoie le texte
        passeN = saveAgentOutput(taskId, d.id, out, { kind: kindIci, prompt: promptText });
        if (attendQuestions(task, taskId, d, out, onLog)) { await mesurer(); continue; }
      }
      await mesurer();
      if (task.branch) {
        // Pousser est impliqué par la MR et par la convergence : elles lisent la forge, pas le dossier.
        const push = !!(opts.pousser || task.auto_push || task.create_mr || task.converge_after);
        const r = await localgit.enregistrer(d.path, { branch: task.branch, message: commitMessageFor(task), push, sales: saleAvant }, onLog);
        setDir(d.id, { commit_sha: r.sha, git_status: r.pushed ? 'pushed' : (r.committed ? 'committed' : 'unchanged'), git_note: null });
      }
      setDir(d.id, { status: 'done', last_error: null });
      onLog(`✅ ${d.path}`);
      ok += 1;
    } catch (e) {
      setDir(d.id, { status: 'error', last_error: String(e.message), followup_failed: followup || null });
      onLog(`⚠ ${d.path} : ${e.message}`);
    }
  }
  syncStatus(taskId);
  onLog(t('log.local.done', { ok, total: dirs.length }));
  // Échec total (hors annulation) → on lève pour que le job soit marqué en erreur.
  /* « Aucun dossier traité » n'est une ERREUR que si personne n'a rien demandé. Un dossier
     qui ATTEND une réponse n'a pas échoué : il s'est arrêté exprès, et faire échouer la
     session effacerait la question au lieu de la poser. */
  const attente = db.prepare("SELECT COUNT(*) c FROM local_task_dir WHERE task_id = ? AND status IN ('needs_input', 'planned')").get(taskId).c;
  if (!ok && !attente && !proc.isCancelled()) throw new Error(t('err.local.none-handled'));
}

/* Demande de correction : une nouvelle passe qui REPREND la session de chaque dossier.
   Les dossiers jamais traités (aucune session) sont sautés — il n'y a rien à corriger. */
async function runLocalFollowup(taskId, instruction, onLog = () => {}) {
  const instr = String(instruction || '').trim();
  if (!instr) throw new Error('Demande de suivi vide');
  return runLocal(taskId, onLog, { instruction: instr });
}

module.exports = { runLocal, runLocalFollowup, saveAgentOutput, syncStatus, promptPremierePasse };
