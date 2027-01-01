'use strict';
/* LA PASSE COMMUNE D'UNE SESSION DE CODAGE (« Un seul agent pour tous les dépôts »).
 *
 * Au lieu d'une passe isolée par dépôt, UNE session d'agent travaille dans tous les dépôts de la session à la fois,
 * depuis un espace où chacun a son lien (`session/espace.js`). Elle peut corriger une librairie, revenir au projet,
 * réessayer — la boucle qu'une migration traverse. À la fin, chaque dépôt est fini SÉPARÉMENT : son commit, son push,
 * sa MR s'il a changé ; « inchangé » sinon, sans erreur.
 *
 * Les briques d'une cible (placer la branche, monter le contexte, finir) viennent du runner (`taskrunner`), passées
 * en `h` : ce module ne l'importe pas — le runner l'appelle, et l'inverse ferait un cycle.
 *
 * La session d'agent est rangée sur la PREMIÈRE cible (son handle, son retour, ses questions, son plan) : c'est une
 * commodité de stockage, pas un « dépôt principal » — la consigne ne hiérarchise rien.
 */
const fs = require('fs');
const path = require('path');
const db = require('../db');
const git = require('../git/git');
const integrite = require('../git/integrite');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const agentsession = require('../agent/session');
const questions = require('../agent/questions');
const agentpass = require('../agent/pass');
const { optionsFor } = require('../agent/profile/prompt');
const espace = require('./espace');
const { t } = require('../core/i18n');

/** La session est-elle en mode commun ? Seulement avec au moins deux dépôts : sur un seul, la passe par cible fait
 *  exactement la même chose. */
function estCommune(task) {
  if (!task || !task.commune || task.kind !== 'code') return false;
  return (db.prepare('SELECT COUNT(*) n FROM task_target WHERE task_id = ?').get(task.id) || {}).n > 1;
}

/** Les noms dans l'espace des cibles de la session, figés à la première passe (`task_target.espace_nom`). */
function nomsDesCibles(cibles, setTarget) {
  const noms = espace.nommer(cibles.map((c) => ({ id: c.id, chemin: c.project, nom: c.espace_nom || null })));
  for (const c of cibles) {
    if (!c.espace_nom && noms.get(c.id)) { setTarget(c.id, { espace_nom: noms.get(c.id) }); c.espace_nom = noms.get(c.id); }
  }
  return noms;
}

/* DRY-RUN : l'agent simulé écrit dans chaque dépôt de l'espace, ou dans ceux que la consigne nomme par
   `DRYRUN_DEPOTS=a,b` (`aucun` : nulle part) ; sans cette marque, une passe centrée sur un dépôt (`focus`, une
   correction de convergence) n'écrit que dans celui-là. C'est ainsi qu'un test fait « un dépôt modifié, un inchangé ». */
function dryrunCommun(prompt, unites, message, focus = null) {
  const voulu = (prompt.match(/DRYRUN_DEPOTS=([\w,.-]+)/) || [])[1];
  const parDefaut = focus && focus.length ? unites.filter((u) => focus.includes(u.tg.id)) : unites;
  const cibles = voulu == null ? parDefaut : (voulu === 'aucun' ? [] : unites.filter((u) => voulu.split(',').includes(u.nom)));
  for (const u of cibles) fs.appendFileSync(path.join(u.cwd, 'PROJ_TASK_DRYRUN.md'), `\n## ${message}\n${prompt.slice(0, 120)}\n`, 'utf8');
  return `${t('task.dryrun.commun-retour')}\n\n${unites.map((u) => `- \`${u.nom}/\` : ${t(cibles.includes(u) ? 'task.dryrun.commun-modifie' : 'task.dryrun.commun-rien')}`).join('\n')}`
    + `\n\n${t('task.dryrun.commun-simulation')}`;
}

/**
 * LA PASSE. `opts` reprend ceux d'`execOnTarget` (prompt, message, plan, questions…), plus `focus` : les ids des
 * cibles qu'un suivi vise d'abord. Rend `{ planned }`, `{ needsInput, questions }` ou `{ resultats }` (une entrée
 * par cible : `commite`, `pousse`, `garde`, `inchange` ou `erreur`). Lève si la passe d'agent échoue ou si aucun
 * dépôt n'a changé — chaque cible est alors déjà marquée.
 */
async function passeCommune(task, opts, h) {
  const { message, allowCreate, onLog = () => {}, forcePush, resume, passKind, imageIds, planOnly, focus = null, rienOk = false } = opts;
  let { promptText, promptRepli } = opts;
  const cibles = h.targetsOf(task.id);
  const porteuse = cibles[0];
  // L'état de chaque cible AVANT la passe (le runner les a déjà passées « en cours ») : un dépôt non touché le retrouve.
  const avant = opts.avant || new Map(cibles.map((c) => [c.id, { status: c.status }]));
  let doResume = !!(resume || porteuse.session_key);

  /* LA REPRISE DE LA SESSION D'UN COLLÈGUE : comme par cible, au niveau de la session — un premier message unique. */
  if (task.resumed_from_uid && !agentpass.list('task', task.id, porteuse.id).length) {
    if (porteuse.session_key) { doResume = false; h.setTarget(porteuse.id, { session_key: null, session_backend: null, session_cwd: null }); }
    const premier = h.premierMessageReprise(task.id);
    if (premier) {
      task = { ...task, prompt: premier };
      promptText = h.buildCodePrompt(task);
      if (promptRepli != null) promptRepli = promptText;
    }
  }

  // 1) Chaque dépôt sur sa branche. Un seul qui ne se prépare pas bloque la passe : l'agent doit tous les voir.
  const noms = nomsDesCibles(cibles, h.setTarget);
  const unites = [];
  for (const tg of cibles) {
    onLog(`──────── ${tg.project} · ${tg.branch} → ${noms.get(tg.id)}/ ────────`);
    try {
      const p = await h.preparerCible(task, tg, { allowCreate, doResume, onLog });
      unites.push({ tg, nom: noms.get(tg.id), ...p });
    } catch (e) {
      for (const c of cibles) h.setTarget(c.id, c.id === tg.id ? { status: 'error', last_error: e.message } : { status: (avant.get(c.id) || {}).status === 'running' ? 'new' : (avant.get(c.id) || {}).status || 'new' });
      /* Le dépôt est nommé, et l'erreur d'origine garde ses propriétés : un refus de configuration de l'agent
         (`configagent.erreur`) porte de quoi l'accepter depuis l'écran — une nouvelle Error les perdrait. */
      e.message = t('err.commune.prepare', { project: tg.project, message: String(e.message).split('\n')[0] });
      throw e;
    }
  }

  // 2) L'espace : un lien par dépôt, les dépôts de contexte et les pièces jointes à côté.
  const dossier = espace.poser(h.dossierEspace(task.id), unites.map((u) => ({ nom: u.nom, cwd: u.cwd })));
  const { cfg } = unites[0];
  const { ctxBlock, cleanupContext } = await h.monterContexte(task, dossier, { cfg, onLog });
  const blocEspace = espace.blocEspaceCommun({ unites: unites.map((u) => ({ nom: u.nom, libelle: u.tg.project, branche: u.tg.branch })) });
  const enTete = focus && focus.length ? espace.enTeteFocus(unites.filter((u) => focus.includes(u.tg.id)).map((u) => u.nom)) : '';
  promptText = `${enTete}${promptText}\n\n${blocEspace}${ctxBlock}`;
  if (promptRepli != null) promptRepli = `${enTete}${promptRepli}\n\n${blocEspace}${ctxBlock}`;
  /* LE TRAVAIL DÉJÀ PRÉSENT sur les branches reprises, dépôt par dépôt : à toute session neuve, et au repli. */
  const exBloc = unites.map((u) => h.blocTravailExistant(u.existant, { planOnly, nom: u.nom })).filter(Boolean).join('\n\n');
  const avecExistant = (s) => (exBloc && !String(s).includes(exBloc) ? `${s}\n\n${exBloc}` : s);
  if (exBloc && (!doResume || !agentsession.reprenable())) promptText = avecExistant(promptText);

  try {
    const imgBlock = h.attachImages(task, dossier, onLog, { imageIds });
    // Le relevé d'intégrité AVANT (mode sécurisé) : configuration et hooks Git de chaque clone, hors suivi Git.
    const surveiller = agentpolicy.integriteExigee() && !copilot.isDryRun();
    const empreintes = new Map();
    if (surveiller) for (const u of unites) empreintes.set(u.cwd, await integrite.empreindre(u.cwd));

    onLog(t('log.commune.run', { n: unites.length, mode: copilot.isDryRun() ? 'dry-run' : t('log.mode.ai') }));
    let agentText = '';
    let coutUsd = null;
    if (copilot.isDryRun()) {
      if (planOnly) {
        agentText = `${t('task.dryrun.commun-plan', { revise: doResume ? t('task.dryrun.plan-revise') : '' })}\n\n${unites.map((u, i) => `${i + 1}. \`${u.nom}/\`${t('task.dryrun.commun-lire')}`).join('\n')}\n\n${t('task.dryrun.commun-approuve')}`;
      } else if (task.ask_questions && !doResume) {
        agentText = questions.dryrunQuestions(h.nonceQuestionsTache(task));
      } else {
        agentText = dryrunCommun(promptText, unites, message, focus);
      }
    } else if (agentsession.reprenable()) {
      const key = `task-${task.id}-commune`;
      const options = optionsFor(task);
      if (doResume && porteuse.session_cwd && path.resolve(porteuse.session_cwd) !== path.resolve(dossier)) { onLog(t('log.task.cwd-mismatch')); doResume = false; }
      const reinjecte = () => avecExistant(promptRepli != null ? promptRepli
        : [h.buildCodePrompt(task), h.transcriptionDesPasses(task.id, porteuse.id), promptText].filter(Boolean).join('\n\n'));
      const envoye = doResume ? [h.rattrapageDesPasses(task.id, porteuse), promptText].filter(Boolean).join('\n\n') : reinjecte();
      const onHandle = (hd) => { if (!doResume && hd) h.setTarget(porteuse.id, { session_key: hd, session_backend: 'claude', session_cwd: dossier }); };
      const saveur = planOnly ? 'plan' : 'code';
      // claude suit les liens grâce à `--add-dir` sur les vrais chemins ; les autres CLI travaillent dans l'espace.
      const addDirs = unites.map((u) => u.cwd);
      let r;
      try {
        r = await agentsession.runInSession({ key, handle: doResume ? porteuse.session_key : null, prompt: envoye + imgBlock, cwd: dossier, resume: doResume, onLog, options, saveur, addDirs, onHandle });
      } catch (e) {
        if (!doResume) throw e;
        onLog(t('log.task.resume-failed', { raison: String(e.message).split('\n')[0] }));
        r = await agentsession.runInSession({ key, prompt: reinjecte() + imgBlock, cwd: dossier, resume: false, onLog, options, saveur, addDirs, onHandle });
      }
      agentText = r.text || '';
      coutUsd = r.costUsd;
      copilot.recordUsage('task', envoye + imgBlock, agentText, null, { kind: 'task', id: task.id }, r.costUsd);
      h.setTarget(porteuse.id, { session_key: r.handle, session_backend: r.backend, session_cwd: dossier, contexte: r.contexte || null });
    } else {
      agentText = (await copilot.runPrompt(promptText + imgBlock, dossier, { kind: 'task', addDirs: unites.map((u) => u.cwd), owner: { kind: 'task', id: task.id } }, onLog)) || '';
    }

    // Le relevé d'APRÈS : un `.git/config` ou un hook planté dans un clone arrête tout, rien n'est commité.
    if (surveiller) {
      const touches = [];
      for (const u of unites) {
        const c = integrite.comparer(empreintes.get(u.cwd), await integrite.empreindre(u.cwd));
        const graves = (c || []).filter((x) => x === 'config' || x === 'hooks');
        if (graves.length) touches.push(`${u.tg.project} (${graves.join(', ')})`);
      }
      if (touches.length) {
        for (const u of unites) { try { await git.resetWorktree(u.cwd, onLog); } catch { /* best-effort */ } }
        throw new Error(t('err.commune.compromised', { detail: touches.join(' ; ') }));
      }
    }

    const passeN = h.saveAgentOutput(task.id, porteuse.id, agentText, {
      kind: passKind || 'run', prompt: promptText + imgBlock, costUsd: coutUsd, unitUid: porteuse.uid,
    });

    if (planOnly) {
      for (const u of unites) { try { await git.resetWorktree(u.cwd, onLog); } catch { /* best-effort */ } }
      for (const u of unites) h.setTarget(u.tg.id, { status: 'planned', last_error: null, questions_json: null });
      onLog(t('log.task.planned'));
      return { planned: true };
    }

    if (task.ask_questions) {
      const qs = questions.parseQuestions(agentText, h.nonceQuestionsTache(task));
      if (qs && qs.length) {
        // Les questions de la session : sur la première ligne, les autres attendent avec elle.
        for (const u of unites) h.setTarget(u.tg.id, u.tg.id === porteuse.id ? { questions_json: JSON.stringify(qs), status: 'needs_input', last_error: null } : { status: 'needs_input', last_error: null, questions_json: null });
        onLog(t('log.task.questions', { n: qs.length, count: qs.length }));
        return { needsInput: true, questions: qs };
      }
    }

    // 3) Chaque dépôt fini séparément ; un échec de commit ou de push reste sur sa ligne.
    const resultats = [];
    for (const u of unites) {
      onLog(`──────── ${u.tg.project} · ${u.tg.branch} ────────`);
      try {
        const r = await h.finirCible(task, u.tg, {
          cfg: u.cfg, cwd: u.cwd, base: u.base, message, passKind, passeN: u.tg.id === porteuse.id ? passeN : null,
          shaDepart: u.shaDepart, forcePush, agentText, commune: true, avant: avant.get(u.tg.id), onLog,
        });
        resultats.push({ id: u.tg.id, project: u.tg.project, etat: r });
      } catch (e) {
        h.setTarget(u.tg.id, { status: 'error', last_error: e.message });
        onLog(t('log.task.project-error', { project: u.tg.project, message: e.message }));
        resultats.push({ id: u.tg.id, project: u.tg.project, etat: 'erreur', error: e.message });
      }
    }
    // `rienOk` : une correction de convergence qui ne change rien est un arrêt légitime, pas une erreur.
    if (!rienOk && resultats.every((r) => r.etat === 'inchange')) {
      const said = String(agentText || '').trim();
      const msg = said ? t('err.commune.nothing-agent-said', { said: said.slice(0, 500) }) : t('err.commune.nothing');
      for (const u of unites) h.setTarget(u.tg.id, { status: 'error', last_error: msg });
      throw new Error(msg);
    }
    return { resultats };
  } finally { await cleanupContext(); }
}

module.exports = { estCommune, passeCommune, nomsDesCibles };
