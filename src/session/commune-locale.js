'use strict';
/* LA PASSE COMMUNE D'UNE SESSION HORS DÉPÔT (« Un seul agent pour tous les dossiers »).
 *
 * Le pendant de `session/commune.js` pour les dossiers locaux : UN agent travaille dans tous les dossiers de la
 * session à la fois, depuis un espace où chacun a son lien. Pas de clone ici — l'agent travaille EN PLACE, les liens
 * pointent sur les dossiers de l'utilisateur. Chaque dossier est mesuré (instantané avant/après, `localsnapshot`),
 * puis commité sur sa branche si la session en demande une (`localgit`) ; un dossier que l'agent n'a pas touché passe
 * « inchangé ». Un dossier qui n'est pas sur ce poste bloque la passe : l'agent doit voir tous les dossiers.
 *
 * Les briques propres à `localcoder` (prompts, dépôt des retours, statut) arrivent en `h` : ce module ne l'importe
 * pas, `localcoder` l'appelle.
 */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const copilot = require('../agent/copilot');
const agentsession = require('../agent/session');
const agentpass = require('../agent/pass');
const questions = require('../agent/questions');
const localsnapshot = require('./localsnapshot');
const localgit = require('./localgit');
const localrepos = require('../git/localrepos');
const espace = require('./espace');
const { TASKS_DIR } = require('../core/paths');
const { t } = require('../core/i18n');

const estCommuneLocale = (task, dirs) => !!(task && task.commune) && dirs.length > 1;
const dossierEspace = (taskId) => path.join(TASKS_DIR, 'local', String(taskId), 'espace');

/* « dans ce dossier » → « dans les dossiers de l'espace » : les gabarits de `localcoder` parlent d'un dossier. */
const auPluriel = (texte) => String(texte)
  .split(t('local.prompt.ici')).join(t('local.prompt.ici-espace'));

/**
 * `tous` : les dossiers de la session, chemin résolu sur ce poste. `mode` : `{ planifier, approuver, passKind,
 * promptText, promptRepli, focus, nonceQuestions, followup, reponses }` — le prompt est celui que `localcoder` aurait
 * envoyé à un dossier seul, sans périmètre. Rend le nombre de dossiers traités ; lève si la passe échoue.
 */
async function passeLocaleCommune(task, tous, mode, h) {
  const { onLog = () => {} } = mode;
  const taskId = task.id;
  const porteuse = tous[0];
  for (const d of tous) h.setDir(d.id, { status: 'running', last_error: null, followup_failed: null });
  const echouerTout = (msg, { suivi = null } = {}) => {
    for (const d of tous) h.setDir(d.id, { status: 'error', last_error: msg, followup_failed: d.id === porteuse.id ? suivi : null });
  };

  try {
    // 1) Tous les dossiers sur ce poste, tous des dossiers.
    for (const d of tous) {
      if (!d.path) throw new Error(t('err.local-dir-other-machine', { label: d.dir_label || '?', owner: d.owner || '?' }));
      let st;
      try { st = fs.statSync(d.path); } catch { throw new Error(`Dossier introuvable : ${d.path}`); }
      if (!st.isDirectory()) throw new Error(`Le chemin n’est pas un dossier : ${d.path}`);
    }

    // 2) Les noms dans l'espace, figés à la première passe ; puis les liens.
    const noms = espace.nommer(tous.map((d) => ({ id: d.id, chemin: d.path, nom: d.espace_nom || null })));
    for (const d of tous) if (!d.espace_nom) { db.prepare('UPDATE local_task_dir SET espace_nom = ? WHERE id = ?').run(noms.get(d.id), d.id); d.espace_nom = noms.get(d.id); }
    const dossier = espace.poser(dossierEspace(taskId), tous.map((d) => ({ nom: noms.get(d.id), cwd: d.path })));
    const bloc = espace.blocEspaceCommun({
      unite: 'dossier', avecGit: !!task.branch,
      unites: tous.map((d) => ({ nom: noms.get(d.id), libelle: d.path, branche: task.branch || '' })),
    });
    const enTete = mode.focus && mode.focus.length ? espace.enTeteFocus(tous.filter((d) => mode.focus.includes(d.id)).map((d) => noms.get(d.id)), 'dossier') : '';
    const promptText = `${enTete}${auPluriel(mode.promptText)}\n\n${bloc}`;
    const promptRepli = `${enTete}${auPluriel(mode.promptRepli || mode.promptText)}\n\n${bloc}`;

    // 3) Branche (si demandée) et instantané AVANT, dossier par dossier — sauf pour un plan, qui ne touche à rien.
    const etat = new Map();
    if (!mode.planifier) {
      for (const d of tous) {
        let sales = null;
        if (task.branch) {
          const g = await localgit.preparer(d.path, task.branch, onLog, { depart: d.replay_sha });
          h.setDir(d.id, { branch: task.branch, base_branch: g.base || d.base_branch || null });
          sales = g.sales;
        }
        if (!d.start_sha) h.setDir(d.id, { start_sha: await localgit.headSiGit(d.path) });   // le point de départ, une fois
        h.setDir(d.id, { branche_session: localrepos.brancheDuDossier(d.path) });   // figée pour cette passe
        etat.set(d.id, { sales, avant: await localsnapshot.avant(taskId, d.id, d.path, onLog) });
      }
    }

    // 4) La passe.
    onLog(t('log.commune.run-local', { n: tous.length, mode: copilot.isDryRun() ? 'dry-run' : 'IA' }));
    let texte;
    if (copilot.isDryRun()) {
      if (mode.planifier) {
        texte = `# Plan (dry-run, espace commun)\n\n${tous.map((d, i) => `${i + 1}. \`${noms.get(d.id)}/\` : lire et adapter.`).join('\n')}\n\n> Simulation dry-run : approuve pour que la session code.`;
      } else if (task.ask_questions && !mode.followup && !mode.reponses && !mode.approuver) {
        texte = questions.dryrunQuestions(mode.nonceQuestions);
      } else {
        const voulu = (promptText.match(/DRYRUN_DEPOTS=([\w,.-]+)/) || [])[1];
        const parDefaut = mode.focus && mode.focus.length ? tous.filter((d) => mode.focus.includes(d.id)) : tous;
        const cibles = voulu == null ? parDefaut : (voulu === 'aucun' ? [] : tous.filter((d) => voulu.split(',').includes(noms.get(d.id))));
        for (const d of cibles) fs.appendFileSync(path.join(d.path, 'PROJ_LOCAL_DRYRUN.md'), `\n## ${String(task.prompt).slice(0, 120)}\n`, 'utf8');
        texte = `${t('task.dryrun.commun')}\n\n${tous.map((d) => `- \`${noms.get(d.id)}/\` : ${t(cibles.includes(d) ? 'task.dryrun.commun-modifie' : 'task.dryrun.commun-rien')}`).join('\n')}`;
      }
    } else if (agentsession.backendName() !== 'unknown') {
      const key = `local-${taskId}-commune`;
      let doResume = !!porteuse.session_key && !(mode.planifier && !mode.reviser);
      if (doResume && porteuse.session_cwd && path.resolve(porteuse.session_cwd) !== path.resolve(dossier)) doResume = false;
      const addDirs = tous.map((d) => d.path);
      const saveur = mode.planifier ? 'plan' : 'local';
      let r;
      try {
        r = await agentsession.runInSession({ key, handle: doResume ? porteuse.session_key : null, prompt: doResume ? promptText : promptRepli, cwd: dossier, resume: doResume, onLog, saveur, addDirs });
      } catch (e) {
        if (!doResume) throw e;
        onLog(`⚠ reprise impossible (${String(e.message).split('\n')[0]}) → session neuve`);
        r = await agentsession.runInSession({ key, prompt: promptRepli, cwd: dossier, resume: false, onLog, saveur, addDirs });
      }
      copilot.recordUsage('task', promptText, r.text || '', null, { kind: 'local', id: taskId });
      h.setDir(porteuse.id, { session_key: r.handle, session_backend: r.backend, session_cwd: dossier, contexte: r.contexte || null });
      texte = r.text || '';
    } else {
      texte = await copilot.runPrompt(promptRepli, dossier, { kind: 'task', addDirs: tous.map((d) => d.path), owner: { kind: 'local', id: taskId } }, onLog);
    }
    const passeN = h.saveAgentOutput(taskId, porteuse.id, texte, { kind: mode.passKind, prompt: promptText });

    if (mode.planifier) {
      for (const d of tous) h.setDir(d.id, { status: 'planned', last_error: null, questions_json: null });
      onLog(t('log.task.planned'));
      return 0;
    }

    // 5) Chaque dossier mesuré, puis commité s'il a une branche. Les questions gèlent tout, sur la première ligne.
    const qs = task.ask_questions ? questions.parseQuestions(texte, mode.nonceQuestions) : null;
    let ok = 0; const resultats = [];
    for (const d of tous) {
      const { avant, sales } = etat.get(d.id) || {};
      let change = true;
      if (avant) {
        const r = await localsnapshot.apres(taskId, d.id, avant, onLog);
        if (r) {
          change = !!r.diff;
          if (d.id === porteuse.id && passeN) agentpass.attacherDiff('local', taskId, d.id, passeN, { baseSha: avant, headSha: r.sha, diff: r.diff });
        }
      }
      if (qs && qs.length) continue;
      try {
        if (task.branch && change) {
          const push = !!(mode.pousser || task.auto_push || task.create_mr || task.converge_after);
          const r = await localgit.enregistrer(d.path, { branch: task.branch, message: h.commitMessageFor(task), push, sales }, onLog);
          h.setDir(d.id, { commit_sha: r.sha, git_status: r.pushed ? 'pushed' : (r.committed ? 'committed' : 'unchanged'), git_note: null });
        }
        if (change) { h.setDir(d.id, { status: 'done', last_error: null }); ok += 1; resultats.push('fait'); }
        else {
          // Pas touché : il garde « fait » s'il l'était déjà, sinon il passe « inchangé ».
          const avantPasse = (mode.statutsAvant && mode.statutsAvant.get(d.id)) || 'new';
          h.setDir(d.id, { status: avantPasse === 'done' ? 'done' : 'unchanged', last_error: null });
          /* Rien de neuf à commiter, comme une passe séparée sans effet (`localgit.enregistrer`) : sans ça, un dossier
             déjà poussé resterait « pushed » et `publier` reconvergerait sa MR pour une simple question. */
          if (task.branch && d.git_status) h.setDir(d.id, { git_status: 'unchanged', git_note: null });
          onLog(t('log.commune.unchanged', { project: d.path }));
          resultats.push('inchange');
        }
      } catch (e) {
        h.setDir(d.id, { status: 'error', last_error: String(e.message) });
        onLog(`⚠ ${d.path} : ${e.message}`);
        resultats.push('erreur');
      }
    }
    if (qs && qs.length) {
      for (const d of tous) h.setDir(d.id, d.id === porteuse.id ? { questions_json: JSON.stringify(qs), status: 'needs_input', last_error: null } : { status: 'needs_input', last_error: null, questions_json: null });
      onLog(t('log.task.questions', { n: qs.length, count: qs.length }));
      return 0;
    }
    /* AUCUN DOSSIER MODIFIÉ : un échec pour la PREMIÈRE passe (la demande n'a pas été faite), pas pour un suivi — un
       suivi peut n'être qu'une question, et la réponse de l'agent est alors tout son travail. */
    if (resultats.every((r) => r === 'inchange') && !mode.followup) {
      const said = String(texte || '').trim();
      const rien = new Error(said ? t('err.commune.local-nothing-agent-said', { said: said.slice(0, 500) }) : t('err.commune.local-nothing'));
      rien.rien = true;
      throw rien;
    }
    return ok;
  } catch (e) {
    const restants = db.prepare("SELECT id FROM local_task_dir WHERE task_id = ? AND status = 'running'").all(taskId);
    if (restants.length === tous.length) echouerTout(String(e.message), { suivi: mode.followup || null });
    else {
      for (const r of restants) h.setDir(r.id, { status: 'error', last_error: String(e.message) });
      if (mode.followup) {
        const err = db.prepare("SELECT id FROM local_task_dir WHERE task_id = ? AND status = 'error' ORDER BY id LIMIT 1").get(taskId);
        if (err) h.setDir(err.id, { followup_failed: mode.followup });
      }
    }
    // « Aucun dossier modifié » : chacun porte le message.
    if (e.rien) echouerTout(String(e.message));
    throw e;
  }
}

module.exports = { estCommuneLocale, passeLocaleCommune, dossierEspace };
