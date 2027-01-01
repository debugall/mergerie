'use strict';
/* « Converger » — la boucle de qualité autonome.
   Machine à états qui ORCHESTRE des briques existantes :
     review → (si note < seuil) correction IA sur la branche (commit + push) →
     re-review INCRÉMENTALE du delta → …jusqu'au seuil, à la régression, ou au plafond.

   Garde-fous v1 : seuil atteint / note qui baisse ou stagne / plafond de passes.
   JAMAIS d'auto-merge : la boucle PRÉPARE, l'humain valide et merge. Toute la trace
   (notes par passe, commits, findings) reste visible via review_version + git. */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const localsession = require('../data/localsession');
const git = require('../git/git');
const configagent = require('../data/configagent');
const { extractNoteStricte } = require('./note');
const copilot = require('../agent/copilot');
const notify = require('../core/notify');
const proc = require('../core/proc');
const forge = require('../forge');
const taskrunner = require('../session/taskrunner');
const discover = require('../notes/discover');
const agentsession = require('../agent/session');
const questions = require('../agent/questions');
const { getConfig } = require('../data/config');
const { reviewMr, fillTemplate } = require('./reviewer');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const prompts = require('../core/prompts');
const { t } = require('../core/i18n');
const verifyrun = require('../verify/verifyrun');
const approbation = require('../data/approbation');
const groupes = require('../data/groupes');
const decisionsChantier = require('../notes/chantiers-decisions');
const rejets = require('./rejets');
const consigneCorrection = require('./consigne-correction');
const retouches = require('./retouches-intention');

/* LA CONSIGNE DE CORRECTION d'une passe de convergence : le gabarit `prompt_fix` (celui de « Faire corriger par
   l'IA »), puis les DÉCISIONS DU CHANTIER de la MR. Sans elles, un correcteur qui ne reprend pas la session de dev —
   reprise impossible, MR qui ne vient d'aucune session — défaisait ce que l'équipe avait tranché, et la review
   suivante signalait l'écart. Un seul constructeur pour les deux chemins (session commune ou non). */
function promptCorrection(cfg, mr, reviewMd, onLog = () => {}) {
  const consigne = fillTemplate(prompts.gabarit('prompt_fix', groupes.configPourDepot(cfg, mr.repo_id).config), {
    source: mr.source_branch, target: mr.target_branch || '', report: nonFiable('rapport de revue', reviewMd),
  });
  let bloc = '';
  try {
    const b = decisionsChantier.blocPour('mr', mr.id, { repoIds: [mr.repo_id] });
    if (b.n) {
      bloc = b.texte;
      onLog(t('log.chantier.transmises', { n: b.n, count: b.n, chantiers: b.chantiers.map((w) => w.name).join(', ') }));
    }
  } catch { /* jamais au prix de la correction */ }
  // Le rapport passé est COMPLET : sans cette consigne, un constat rejeté à la main serait corrigé quand même.
  const blocRejets = rejets.blocPrompt(mr.id);
  // …et un constat hors diff n'y est qu'à titre d'information : la correction ne sort pas de la MR.
  let blocDehors = '';
  try { blocDehors = require('./controle-constats').blocHorsDiff((latestVersion(mr.id) || {}).findings_check_detail); } catch { /* jamais au prix de la correction */ }
  const blocConstats = consigneCorrection.blocConstatsOuverts(mr.id);
  return prompts.avecChantier([consigne, blocConstats, blocRejets, blocDehors].filter(Boolean).join('\n\n'), bloc);
}

function latestVersion(mrId) {
  return db.prepare('SELECT * FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(mrId);
}
/* LA NOTE QUI ARRÊTE LA BOUCLE est relue dans son marqueur strict (`note.extractNoteStricte`),
   pas dans `note_value` — que la lecture tolérante remplit à partir de n'importe quelle
   fraction du rapport. Pas de marqueur, pas de note : la boucle ne se croit jamais arrivée. */
function note10Of(v) {
  if (!v || !v.md_path || !fs.existsSync(v.md_path)) return null;
  const n = extractNoteStricte(fs.readFileSync(v.md_path, 'utf8'));
  return n ? Math.round(n.value * 1000) / 100 : null;
}

// Réglages par défaut (surchargeables au lancement), bornés comme dans config.js.
function convergeDefaults(cfg = getConfig()) {
  const th = parseFloat(String(cfg.converge_threshold).replace(',', '.'));
  const mp = parseInt(cfg.converge_max_passes, 10);
  return {
    threshold: Number.isFinite(th) ? Math.min(10, Math.max(1, th)) : 8,
    maxPasses: Number.isFinite(mp) ? Math.min(10, Math.max(1, mp)) : 3,
  };
}

// Applique les corrections du rapport au code de la branche, commite et POUSSE.
// Renvoie `{ sha }` (null si rien changé) ou `{ needsInput, questions }` si l'IA a posé des
// questions (converge depuis une session avec l'option activée). `ctx` = { task, targetId } :
// quand fourni, la correction REPREND la même session que le dev (continuité) et peut poser
// des questions ; sans lui (convergence depuis une MR), comportement historique one-shot.
async function applyFixAndPush(repo, mr, reviewMd, message, onLog, ctx = {}) {
  const cfg = getConfig();
  const cwd = await git.ensureRepo(cfg, repo, onLog);
  await git.ensureCleanWorktree(cwd, onLog);
  onLog(`alignement sur origin/${mr.source_branch}`);
  await git.createBranchFrom(cwd, mr.source_branch, `origin/${mr.source_branch}`, onLog);
  const avantCorrection = await git.headSha(cwd).catch(() => null);
  /* La branche d'autrui peut réécrire les règles de l'agent qu'on va y lancer (configagent.js).
     Une convergence de SESSION (`ctx.targetId`) tourne sur la branche que la session a créée. */
  if (!copilot.isDryRun() && !ctx.targetId) {
    const examen = await configagent.examiner(cwd, `origin/${mr.target_branch || await git.defaultBranch(cwd)}`, 'HEAD');
    if (examen.fichiers.length && !configagent.accepte(repo, mr.source_branch, examen.empreinte)) {
      throw configagent.erreur(t('err.agent-config.touched', { branch: mr.source_branch, files: examen.fichiers.join(', ') }), examen);
    }
  }

  /* SESSION COMMUNE : la correction passe par la session commune — un agent, tous les dépôts, centrée sur celui de
     la MR. Le gabarit de correction est le même ; chaque dépôt modifié est commité et poussé sur sa branche. */
  if (ctx.task && ctx.targetId && require('../session/commune').estCommune(ctx.task)) {
    const tg = reloadTarget(ctx.targetId);
    const avant = tg.commit_sha || await git.headSha(cwd).catch(() => null);
    const consigne = promptCorrection(cfg, mr, reviewMd, onLog);
    const r = await taskrunner.execOnTarget(ctx.task, tg, {
      promptText: consigne, message, allowCreate: false, onLog, forcePush: true, resume: true, passKind: 'converge-fix',
      focus: [tg.id], rienOk: true,
    });
    if (r && r.needsInput) return { needsInput: true, questions: r.questions };
    const apres = reloadTarget(ctx.targetId);
    const sha = apres.commit_sha && apres.commit_sha !== avant ? apres.commit_sha : null;
    if (!sha) return { sha: null };
    try { await git.run('git', ['fetch', 'origin', mr.source_branch], { cwd }); } catch { /* le relevé dira null */ }
    return { sha, retouches: await retouches.relever(cwd, avant, sha, cfg, repo.id) };
  }
  const ask = !!(ctx.task && ctx.task.ask_questions);
  const nonceQuestions = ask ? nonceRun() : null;
  /* LE MÊME GABARIT QUE « FAIRE CORRIGER PAR L'IA ». Ce texte était recopié ici en français,
     hors des réglages : ni traduit, ni éditable, et deux copies qui auraient divergé dès la
     première retouche de l'une d'elles. */
  let prompt = promptCorrection(cfg, mr, reviewMd, onLog);
  if (ask) prompt += questions.questionsInstruction(nonceQuestions);

  onLog(`correction IA (${copilot.isDryRun() ? 'dry-run' : 'copilot'})`);
  let agentText = '';
  if (copilot.isDryRun()) {
    // dry-run : on produit un vrai changement pour que le commit ait de la matière — et on montre, comme
    // `copilot.runPrompt`, ce qui serait parti à l'agent.
    onLog(`$ ${copilot.binActuel()} -p ${JSON.stringify(prompt)}  (DRY-RUN — copilot indisponible)`);
    fs.appendFileSync(path.join(cwd, 'PROJ_CONVERGE_DRYRUN.md'), `\n## ${message}\n`, 'utf8');
  } else if (ctx.targetId && agentsession.backendName() !== 'unknown') {
    // Continuité : reprend la MÊME session que le dev (clé task-…-target-…).
    const uidCible = (db.prepare('SELECT uid FROM task_target WHERE id = ?').get(ctx.targetId) || {}).uid;
    const tg = localsession.lire('task_target', uidCible);
    const key = `task-${ctx.task.id}-target-${ctx.targetId}`;
    let doResume = !!tg.session_key;
    if (doResume && tg.session_cwd && path.resolve(tg.session_cwd) !== path.resolve(cwd)) doResume = false;
    let r; let created = !doResume;
    try { r = await agentsession.runInSession({ key, handle: doResume ? tg.session_key : null, prompt, cwd, resume: doResume, onLog, saveur: 'converge' }); }
    catch (e) { if (!doResume) throw e; onLog('⚠ reprise de session impossible → session neuve'); r = await agentsession.runInSession({ key, prompt, cwd, resume: false, onLog, saveur: 'converge' }); created = true; }
    agentText = r.text || '';
    /* LA DÉPENSE SE RATTACHE À LA MERGE REQUEST. Sans `owner`, la passe de convergence
       n'entrait dans aucun compte : le coût affiché sur un rapport ne lit que
       `owner_kind = 'mr'`, si bien qu'une convergence de trois passes s'y affichait à zéro.
       C'est pourtant le geste le plus cher de l'outil. */
    copilot.recordUsage('task', prompt, agentText, null, { kind: 'mr', id: mr.id }, r.costUsd);
    taskrunner.saveAgentOutput(ctx.task.id, ctx.targetId, agentText, { kind: 'converge-fix', prompt }); // passe consultable
    // Le handle est réenregistré à CHAQUE passe : une reprise peut en rendre un nouveau.
    localsession.ecrire('task_target', uidCible, { session_key: r.handle, session_backend: r.backend, session_cwd: cwd });
    db.prepare('UPDATE task_target SET updated_at = ? WHERE id = ?').run(new Date().toISOString(), ctx.targetId);
  } else {
    await copilot.runPrompt(prompt, cwd, { kind: 'task', owner: { kind: 'mr', id: mr.id } }, onLog);
  }

  if (ask) {
    const qs = questions.parseQuestions(agentText, nonceQuestions);
    if (qs && qs.length) return { needsInput: true, questions: qs };
  }

  const committed = await git.commitAll(cwd, message, onLog);
  if (!committed) return { sha: null };
  const sha = await git.headSha(cwd);
  onLog(`push origin ${mr.source_branch}`);
  await git.pushBranch(cwd, mr.source_branch, onLog, git.secretsOf(cfg));
  return { sha, retouches: await retouches.relever(cwd, avantCorrection, sha, cfg, repo.id) };
}

// Message-résumé (français, informatif — l'UI localise à partir du `status`).
function summaryFor(status, { best, passes, threshold }) {
  const n = best.note == null ? '—' : `${best.note}/10`;
  switch (status) {
    case 'converged': return t('converge.resume.converged', { n, passes, threshold });
    case 'capped': return t('converge.resume.capped', { n, passes });
    case 'regressed': return t('converge.resume.regressed', { n });
    case 'no_change': return t('converge.resume.no_change');
    case 'stopped': return t('converge.resume.stopped', { n });
    default: return status;
  }
}

// Boucle de convergence complète pour une MR. Renvoie l'état final.
async function convergeRun(mrId, opts, onLog = () => {}, ctx = {}) {
  let mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
  if (!mr) throw new Error('MR introuvable');
  const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(mr.repo_id);
  if (!repo) throw new Error(t('err.converge.repo-missing'));

  const { threshold, maxPasses } = { ...convergeDefaults(), ...opts };
  const debut = new Date().toISOString();
  const runId = db.prepare(`INSERT INTO convergence_run (mr_id, status, threshold, max_passes, passes_done, started_at, phase_at)
    VALUES (?, 'running', ?, ?, 0, ?, ?)`).run(mrId, threshold, maxPasses, debut, debut).lastInsertRowid;

  const setRun = (patch) => {
    // Chaque changement d'étape date le début de la nouvelle : la frise dit « depuis 12 min ».
    if ('phase' in patch) patch = { ...patch, phase_at: new Date().toISOString() };
    const cols = Object.keys(patch);
    db.prepare(`UPDATE convergence_run SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE id = @id`)
      .run({ ...patch, id: runId });
  };

  try {
    // Point de départ : une note À JOUR. Si aucune review, ou MR périmée (branche
    // bougée depuis la dernière review), on (re)review d'abord.
    let v = latestVersion(mrId);
    const stale = mr.reviewed_sha && mr.current_sha && mr.reviewed_sha !== mr.current_sha;
    if (!v || stale) {
      setRun({ phase: 'review' });
      onLog(t(v ? 'log.converge.stale' : 'log.converge.no-review'));
      await reviewMr(repo, mr, onLog, { incremental: !!v });
      mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
      v = latestVersion(mrId);
    }

    let note = note10Of(v);
    let best = { note, version: v ? v.version : null };
    const notes = [note];
    setRun({ start_note: note, best_note: note, best_version: best.version, notes_json: JSON.stringify(notes) });
    onLog(t('log.converge.start', { note: note == null ? '—' : `${note}/10`, threshold, max: maxPasses }));

    let passes = 0;
    let status = 'running';
    let dernierVerdict = null;
    const intention = [];   // les lignes d'intention retirées par les corrections, toutes passes
    for (;;) {
      if (note != null && note >= threshold) { status = 'converged'; break; }
      if (passes >= maxPasses) { status = 'capped'; break; }
      if (proc.isCancelled()) { status = 'stopped'; break; }

      // 1) Correction IA à partir du rapport courant → commit + push.
      const cur = latestVersion(mrId);
      const reviewMd = cur && cur.md_path && fs.existsSync(cur.md_path) ? fs.readFileSync(cur.md_path, 'utf8') : '';
      setRun({ phase: 'fix' });
      onLog(`──── passe ${passes + 1}/${maxPasses} : correction ────`);
      /* Même règle qu'ailleurs : le message de commit choisi pour la session vaut pour TOUS
         ses commits, passes de convergence comprises. Sans session (convergence lancée depuis
         une MR seule), le défaut dit la passe et la revue dont elle vient. */
      const message = taskrunner.commitMessageFor(ctx.task,
        `${mr.source_branch}: convergence passe ${passes + 1} (review !${mr.iid})`);
      const fix = await applyFixAndPush(repo, mr, reviewMd, message, onLog, ctx);
      // L'IA a posé des questions pendant la correction → on met la BOUCLE en attente :
      // la cible passe `needs_input` (questions stockées), l'utilisateur répond (formulaire de
      // session) puis relance Converger, qui reprend la même session.
      if (fix.needsInput) {
        if (ctx.targetId) taskrunner.setTarget(ctx.targetId, { questions_json: JSON.stringify(fix.questions), status: 'needs_input', last_error: null });
        setRun({ status: 'needs_input', passes_done: passes, message: t('log.converge.waiting'), finished_at: new Date().toISOString() });
        onLog(t('log.converge.questions-fix'));
        return { runId, status: 'needs_input', note: best.note, passes };
      }
      const newSha = fix.sha;
      if (!newSha) { status = 'no_change'; break; }
      passes += 1;
      db.prepare('UPDATE mr SET current_sha = ?, updated_at = ? WHERE id = ?')
        .run(newSha, new Date().toISOString(), mrId);
      setRun({ passes_done: passes, phase: 'review' });

      /* LE GARDE-FOU : une correction qui a retiré des lignes de commentaire, de test ou de documentation a peut-être
         « corrigé » en réécrivant l'intention. La revue du seul delta n'y verrait qu'un texte cohérent avec le code :
         la revue qui suit porte alors sur TOUTE la branche, avec les lignes retirées à confronter au code. */
      const retouche = fix.retouches && fix.retouches.n ? fix.retouches : null;
      if (retouche) {
        intention.push(...['tests', 'commentaires', 'docs'].flatMap((g) => retouche[g].map((l) => ({ genre: g, passe: passes, ...l }))));
        setRun({ intent_edits: intention.length, intent_edits_json: JSON.stringify(intention.slice(0, retouches.MAX_LIGNES)) });
        onLog(t('log.converge.retouches', { n: retouche.n, count: retouche.n }));
      }

      // 2) Re-review du delta (reviewed_sha..newSha) — de toute la branche si l'intention a été retouchée.
      mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
      onLog(t(retouche ? 'log.converge.pass-review-full' : 'log.converge.pass-review', { n: passes }));
      await reviewMr(repo, mr, onLog, { incremental: !retouche, retouches: retouche });
      mr = db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);

      const nv = latestVersion(mrId);
      const newNote = note10Of(nv);
      notes.push(newNote);
      setRun({ notes_json: JSON.stringify(notes) });
      onLog(t('log.converge.pass-note', { n: passes, note: newNote == null ? '—' : `${newNote}/10` }));
      // Le verdict objectif de cette passe, à côté de la note — il informe, il ne décide pas.
      if (!proc.isCancelled()) dernierVerdict = (await verdictDePasse(ctx, repo, mr, newSha, onLog, dernierVerdict)) || dernierVerdict;
      if (newNote == null) { status = 'error'; setRun({ message: t('log.converge.bad-note') }); break; }
      if (best.note == null || newNote > best.note) best = { note: newNote, version: nv.version };
      setRun({ best_note: best.note, best_version: best.version });

      if (newNote >= threshold) { note = newNote; status = 'converged'; break; }
      if (note != null && newNote <= note) { note = newNote; status = 'regressed'; break; } // baisse/stagnation
      note = newNote;
    }

    const message = summaryFor(status, { best, passes, threshold });
    setRun({ status, passes_done: passes, message, phase: null, finished_at: new Date().toISOString() });
    onLog(`✅ convergence : ${status} — ${message}`);
    notify.push('converge_done', { mr_id: mrId, iid: mr.iid, status, note10: best.note, passes });
    require('../core/events').emit('converge.finished', { mr_id: mrId, iid: mr.iid, status, note10: best.note == null ? null : best.note, passes }).catch(() => {});
    return { runId, status, note: best.note, passes };
  } catch (e) {
    setRun({ status: 'error', message: String(e.message).slice(0, 300), finished_at: new Date().toISOString() });
    throw e;
  }
}

/* LE VERDICT DU VÉRIFICATEUR, À CÔTÉ DE LA BOUCLE — JAMAIS UNE CONDITION DE SORTIE. Des tests
   verts ne disent pas que tout est bon, et le seuil de note garde la main. Ce qu'on fait ici : après
   chaque passe, si un vérificateur porte cette MR — celui de la session, ou un vérificateur
   « relancer quand le verdict se périme » qui couvre le dépôt —, il tourne DANS le job (le clone est
   à nous : aucun job de vérification ne pourrait s'y glisser), avec un HOME jetable comme tout run
   parti seul, et le journal dit le verdict. Un verdict qui passe au rouge se dit, et la boucle
   continue. Best-effort : un vérificateur qui échoue ne fait pas échouer une convergence. */
function verificateurDePasse(ctx, repoId) {
  const lire = (id) => db.prepare('SELECT * FROM verifier WHERE id = ?').get(Number(id));
  if (ctx.task && ctx.task.verifier_id) {
    const v = lire(ctx.task.verifier_id);
    if (v && v.kind === 'commands' && groupes.couvertureVerifier(v.id).has(Number(repoId))) return v;
  }
  // « Relancer quand le verdict se périme » est un déclenchement automatique : coupé sous la politique (P4).
  if (require('../core/politique').verifsAutoInterdites()) return null;
  return db.prepare("SELECT * FROM verifier WHERE kind = 'commands' AND auto_on_stale = 1 ORDER BY name").all()
    .find((v) => groupes.couvertureVerifier(v.id).has(Number(repoId))) || null;
}
async function verdictDePasse(ctx, repo, mr, sha, onLog, precedent) {
  const verifier = verificateurDePasse(ctx, repo.id);
  if (!verifier) return null;
  if (!approbation.verificateurApprouve(verifier.id)) { onLog(t('log.converge.verdict-skipped', { name: verifier.name })); return null; }
  const couverture = groupes.couvertureVerifier(verifier.id).get(Number(repo.id)) || {};
  const cibles = [{
    repo_id: repo.id, mr_id: mr.id, head_sha: sha, base_sha: mr.base_sha || `origin/${mr.target_branch || 'main'}`,
    branch: mr.source_branch, mode: couverture.mode || 'worktree', workdir: couverture.workdir || null,
  }];
  const id = db.prepare(`INSERT INTO verification
    (verifier_id, verifier_name, lot_id, lot_name, status, targets_json, created_at, automatic, isolated_home)
    VALUES (?, ?, NULL, NULL, 'queued', ?, ?, 1, 1)`).run(verifier.id, verifier.name, JSON.stringify(cibles), new Date().toISOString()).lastInsertRowid;
  try {
    const verdict = await verifyrun.executerVerification(id, getConfig(), onLog);
    onLog(t('log.converge.verdict', { name: verifier.name, verdict: t(`verify.verdict.${verdict}`) }));
    if (precedent && precedent !== 'verified_fail' && verdict === 'verified_fail') onLog(t('log.converge.verdict-red'));
    return verdict;
  } catch (e) {
    db.prepare("UPDATE verification SET status = 'error', verdict = 'verify_error', finished_at = ? WHERE id = ? AND status <> 'done'").run(new Date().toISOString(), id);
    onLog(t('log.converge.verdict-error', { message: String(e.message).split('\n')[0] }));
    return null;
  }
}

// Dernière run de convergence d'une MR (pour le panneau).
function latestRun(mrId) {
  return db.prepare('SELECT * FROM convergence_run WHERE mr_id = ? ORDER BY id DESC LIMIT 1').get(mrId);
}

/* ---------- Converger depuis une session de dev IA (du prompt à la MR convergée) ----------
   Amorce : dev IA → commit → push → crée la MR → upsert ciblé en base → délègue à
   convergeRun. Idempotent : une étape déjà faite (code committé, MR ouverte) est sautée. */
function reloadTarget(id) {
  return localsession.resoudre('task_target',
    db.prepare('SELECT tt.*, repo.project, repo.forge FROM task_target tt JOIN repo ON repo.id = tt.repo_id WHERE tt.id = ?').get(id));
}

async function bootstrapMrForTarget(task, tg, onLog) {
  const cfg = getConfig();
  tg = reloadTarget(tg.id);

  // 1) DEV si pas encore codé (session neuve). Une session déjà exécutée n'est PAS recodée.
  if (tg.status === 'new' || !tg.commit_sha) {
    // Prompt et message VIENNENT de taskrunner : session « normale » et session
    // « convergée » doivent coder à l'identique, aujourd'hui comme après refonte.
    const message = taskrunner.commitMessageFor(task);
    const promptText = taskrunner.buildCodePrompt(task);
    onLog(`── dev IA sur ${tg.project} ──`);
    const res = await taskrunner.execOnTarget(task, tg, { promptText, message, allowCreate: true, onLog, forcePush: true, passKind: 'converge' });
    // L'IA a posé des questions (option activée) : on met la convergence EN ATTENTE ici même,
    // avant de créer la MR. L'utilisateur répond (formulaire de session) puis relance Converger.
    if (res && res.needsInput) { onLog(t('log.converge.questions')); return { needsInput: true }; }
    tg = reloadTarget(tg.id);
  }
  // 2) s'assurer que la branche est poussée (session codée mais pas encore poussée)
  if (tg.status !== 'pushed') { await taskrunner.pushTarget(task.id, tg.id, onLog); tg = reloadTarget(tg.id); }

  // 3) créer la MR si elle n'existe pas encore (cible = branche de départ de la session).
  // Même repli que l'endpoint /targets/:tid/mr (server.effectiveMr) : une MR ouverte à
  // la main sur GitLab puis ramassée par discoverAll existe en table `mr` SANS que
  // task_target.mr_iid soit posé. Sans ce repli, on retenterait une création → 409.
  let iid = tg.mr_iid;
  if (iid) {
    onLog(t('log.converge.mr-open', { iid }));
  } else {
    const known = db.prepare(`SELECT iid, web_url, target_branch FROM mr
      WHERE repo_id = ? AND source_branch = ? AND (closed_seen IS NULL OR closed_seen = 0)
      LIMIT 1`).get(tg.repo_id, tg.branch);
    if (known) {
      iid = known.iid;
      db.prepare('UPDATE task_target SET mr_iid = ?, mr_url = ?, mr_target = ?, updated_at = ? WHERE id = ?')
        .run(iid, known.web_url || null, known.target_branch || tg.mr_target || null, new Date().toISOString(), tg.id);
      onLog(t('log.converge.mr-attached', { iid }));
    }
  }
  if (!iid) {
    let target = tg.base_branch;
    if (!target) { const b = await forge.clientFor(tg).listBranches(cfg, tg.project); target = (b && b.default) || 'main'; }
    const title = (task.commit_message && task.commit_message.trim()) || tg.branch;
    onLog(t('log.converge.mr-create', { branch: tg.branch, target }));
    const created = await forge.clientFor(tg).createMergeRequest(cfg, tg.project, { source_branch: tg.branch, target_branch: target, title });
    iid = created.iid;
    db.prepare('UPDATE task_target SET mr_iid = ?, mr_url = ?, mr_target = ?, mr_merged = 0, updated_at = ? WHERE id = ?')
      .run(iid, created.web_url, target, new Date().toISOString(), tg.id);
    onLog(t('log.converge.mr-created', { iid }));
  }

  // 4) upsert CIBLÉ de la MR dans la table `mr` (objet API complet → SHA à jour)
  const apiMr = await forge.clientFor(tg).getMergeRequest(cfg, tg.project, iid);
  return discover.upsertMrFromApi(tg.repo_id, apiMr);
}

/* Après convergence, la branche porte N commits de plus que le dev initial : on remet
   à jour le SHA et le patch du projet, sinon l'action « Diff » de la session montre le
   travail d'AVANT corrections. Best-effort ABSOLU : un échec ici ne doit pas transformer
   une convergence réussie en projet « en erreur ». */
async function refreshTargetDiff(tg, mrId, onLog) {
  const mr = db.prepare('SELECT current_sha FROM mr WHERE id = ?').get(mrId);
  const patch = { status: 'pushed', last_error: null }; // branche poussée, MR ouverte
  if (mr && mr.current_sha) patch.commit_sha = mr.current_sha;
  try {
    const cur = reloadTarget(tg.id);
    if (cur && cur.diff_path) {
      const cfg = getConfig();
      const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(cur.repo_id);
      const cwd = git.cloneDirFor(cfg, repo);
      const base = cur.base_branch || await git.defaultBranch(cwd);
      await git.ensureCleanWorktree(cwd, () => {});
      await git.createBranchFrom(cwd, cur.branch, `origin/${cur.branch}`, () => {});
      fs.writeFileSync(cur.diff_path, await git.branchDiff(cwd, base), 'utf8');
      patch.commit_sha = await git.headSha(cwd);
    }
  } catch (e) {
    onLog(t('log.converge.diff-stale', { message: e.message }));
  }
  taskrunner.setTarget(tg.id, patch);
}

// Converge une session de dev : chaque projet (MULTI) est traité EN SÉRIE. Un projet en
// échec n'interrompt pas les suivants — son erreur est consignée sur SA ligne.
async function convergeSession(taskId, opts, onLog = () => {}) {
  const task = db.prepare('SELECT * FROM task WHERE id = ?').get(taskId);
  if (!task) throw new Error('Session introuvable');
  if (task.kind !== 'code') throw new Error('La convergence ne s’applique qu’aux sessions de codage');
  // targetsOf : jointure `repo` (sans elle, tg.project serait undefined dans les logs
  // et les résultats) et ordre stable par tt.id — le « en série » doit être déterministe.
  const targets = taskrunner.targetsOf(taskId);
  if (!targets.length) throw new Error('Aucun projet dans cette session');
  db.prepare("UPDATE task SET status = 'running', last_error = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), taskId);

  const results = [];
  /* SESSION COMMUNE : le code se fait en UNE passe pour tous les dépôts, avant la boucle ; chaque MR converge ensuite
     séparément. Un dépôt « inchangé » n'a pas de MR et ne converge pas ; un dépôt resté sans commit garde son erreur. */
  const enCommun = require('../session/commune').estCommune(task);
  /* « PLANIFIER D'ABORD » : la convergence ne code JAMAIS un projet sans plan approuvé. Un projet sans commit d'une
     telle session (plan à approuver, à rendre, en échec) est laissé de côté — il converge après son approbation. */
  const sansPlanApprouve = (tg) => !!task.plan_first && !tg.commit_sha && tg.status !== 'unchanged';
  if (enCommun && task.plan_first && targets.some(sansPlanApprouve)) {
    onLog(t('log.converge.plan-attendu'));
    taskrunner.syncTaskStatus(taskId);
    return targets.map((tg) => ({ project: tg.project, status: 'planned' }));
  }
  if (enCommun && targets.some((tg) => tg.status === 'new' || !tg.commit_sha)) {
    onLog(t('log.converge.commune-dev'));
    try {
      const res = await taskrunner.execOnTarget(task, targets[0], {
        promptText: taskrunner.buildCodePrompt(task), message: taskrunner.commitMessageFor(task), allowCreate: true, onLog, forcePush: true, passKind: 'converge',
      });
      if (res && res.needsInput) { onLog(t('log.converge.questions')); taskrunner.syncTaskStatus(taskId); return [{ status: 'needs_input' }]; }
    } catch (e) {
      taskrunner.syncTaskStatus(taskId);
      throw e;
    }
  }
  for (const tg0 of targets) {
    if (proc.isCancelled()) break;
    const tg = enCommun ? reloadTarget(tg0.id) : tg0;
    if (enCommun && tg.status === 'unchanged') { results.push({ project: tg.project, status: 'unchanged' }); continue; }
    if (enCommun && !tg.commit_sha) { results.push({ project: tg.project, status: 'error', error: tg.last_error || '' }); continue; }
    if (sansPlanApprouve(reloadTarget(tg.id))) { onLog(t('log.converge.plan-attendu-projet', { project: tg.project })); results.push({ project: tg.project, status: 'planned' }); continue; }
    onLog(`════════ ${tg.project} · ${tg.branch} ════════`);
    taskrunner.setTarget(tg.id, { status: 'running', last_error: null });
    try {
      const boot = await bootstrapMrForTarget(task, tg, onLog);
      // needs_input : l'IA a posé des questions pendant le dev → la cible est déjà passée en
      // `needs_input` (par execOnTarget). On ne converge pas : on attend les réponses.
      if (boot && boot.needsInput) { results.push({ project: tg.project, status: 'needs_input' }); continue; }
      const mrId = boot;
      const r = await convergeRun(mrId, opts, onLog, { task, targetId: tg.id });
      if (r && r.status === 'needs_input') { results.push({ project: tg.project, mrId, status: 'needs_input' }); continue; }
      await refreshTargetDiff(tg, mrId, onLog);
      results.push({ project: tg.project, mrId, status: r.status, note: r.note, passes: r.passes });
    } catch (e) {
      taskrunner.setTarget(tg.id, { status: 'error', last_error: String(e.message) });
      onLog(`⚠ ${tg.project} : ${e.message}`);
      results.push({ project: tg.project, status: 'error', error: e.message });
    }
  }
  taskrunner.syncTaskStatus(taskId);
  // `converged` = réellement au seuil. `capped` / `regressed` / `no_change` sont des
  // arrêts légitimes mais PAS des succès : les compter comme tels afficherait
  // « 2/2 projet(s) » alors qu'aucune MR n'a atteint le seuil.
  const converged = results.filter((r) => r.status === 'converged').length;
  const failed = results.filter((r) => r.status === 'error').length;
  const comptes = results.filter((r) => r.status !== 'unchanged');
  onLog(t('log.converge.session-done', { ok: converged, total: comptes.length, failed }));
  // Un échec total, ou un arrêt utilisateur, ne doit PAS ressortir en job « ✅ terminé » :
  // on relance pour que jobs.js pose 'error' / 'stopped' (cf. runCodeTask).
  if (proc.isCancelled()) throw new Error(t('err.converge.stopped'));
  if (failed && failed === comptes.length) {
    throw new Error(results[0].error || 'Aucun projet n’a pu converger');
  }
  return results;
}

module.exports = { convergeRun, convergeSession, latestRun, convergeDefaults, promptCorrection };
