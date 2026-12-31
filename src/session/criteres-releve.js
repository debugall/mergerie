'use strict';
/* LE RELEVÉ DES CRITÈRES : une passe d'agent EN LECTURE SEULE, avant le plan et le code. Elle lit la demande et les
 * dépôts de la session — chacun dans un worktree détaché, posé sur la branche de la session si elle existe déjà, sinon
 * sur sa base : le clone partagé reste à qui l'utilise — et rend une liste de critères dans un bloc à nonce. Une
 * demande trop mince : l'agent pose ses questions au lieu d'inventer. Rien n'est validé ici : la liste part en
 * brouillon, la session attend un humain (`task.status = 'criteria'`).
 *
 * La demande est une donnée non fiable (un ticket vient de n'importe qui) : elle entre dans le prompt enveloppée. La
 * lecture seule est prouvée comme pour le contrôle des constats : empreinte des worktrees avant et après, sous la
 * politique ou en mode sécurisé. */

const db = require('../db');
const git = require('../git/git');
const integrite = require('../git/integrite');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const agentpass = require('../agent/pass');
const questions = require('../agent/questions');
const worktreeRevue = require('../review/worktree-revue');
const configagent = require('../data/configagent');
const { getConfig } = require('../data/config');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const { t } = require('../core/i18n');
const criteres = require('./criteres');
const pur = require('./criteres-pur');

/* Un chemin de worktree propre au relevé de CETTE session et de CE projet : jamais celui d'une review (`<projet>__<iid>`). */
const pseudoMr = (taskId, tgId, quoi) => ({ iid: `${quoi}-${taskId}-${tgId}` });

/**
 * Pose un worktree détaché par projet de la session. `refs(tg, base)` : les refs à essayer, dans l'ordre.
 * @returns {Promise<{ tg:any, repo:any, clone:string, dir:string|null, sha:string|null }[]>}
 */
async function poserWorktrees(task, refs, quoi, onLog) {
  const cfg = getConfig();
  const out = [];
  for (const tg of db.prepare('SELECT * FROM task_target WHERE task_id = ? ORDER BY id').all(task.id)) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
    if (!repo) continue;
    const clone = await git.ensureRepo(cfg, repo, onLog);
    const base = tg.base_branch || await git.defaultBranch(clone);
    const wt = await worktreeRevue.poser(clone, repo, pseudoMr(task.id, tg.id, quoi), refs(tg, base), onLog);
    out.push({ tg, repo, clone, base, dir: wt ? wt.dir : null, sha: wt ? wt.sha : null });
    /* LA BRANCHE LUE PEUT RÉÉCRIRE LES RÈGLES DE L'AGENT (`data/configagent.js`) : un `CLAUDE.md`, un `.claude/`, un
       `.mcp.json` qui diffèrent de la base deviennent un contexte actif pour l'agent qui la lit — en lecture seule
       aussi, comme l'exploration. Refusé tant qu'un humain n'a pas accepté cette empreinte. */
    if (wt && wt.sha && !copilot.isDryRun()) {
      const examen = await configagent.examiner(clone, `origin/${base}`, wt.sha);
      if (examen.fichiers.length && !configagent.accepte(repo, tg.branch, examen.empreinte)) {
        await retirerWorktrees(out);
        throw configagent.erreur(t('err.agent-config.touched', { branch: tg.branch, files: examen.fichiers.join(', ') }), examen);
      }
    }
  }
  return out;
}
async function retirerWorktrees(poses) {
  for (const p of poses) if (p.dir) await worktreeRevue.retirer(p.clone, p.dir);
}

/** Le prompt du relevé. Exporté pour les tests : il ne contient que la demande, les dépôts et, en révision, la version
 *  précédente et les retours de l'humain. */
function promptReleve(task, { nonce, qnonce, depots, precedente = null, retours = '', reponses = null }) {
  const lignesDepots = depots.map((d, i) => `- ${d.project}${i === 0 ? ` ${t('task.crit.prompt.depot-courant')}` : ` ${t('task.crit.prompt.depot-lie', { dir: d.dir || '?' })}`}`).join('\n');
  const parties = [
    t('task.crit.prompt.releve', { max: pur.MAX_CRITERES, debut: pur.DEBUT_RELEVE(nonce), fin: pur.FIN_RELEVE(nonce) }),
    `${t('task.crit.prompt.depots')}\n${lignesDepots}`,
    `${t('task.crit.prompt.demande')}\n${nonFiable('demande', String(task.prompt || ''))}`,
  ];
  if (precedente && precedente.length) {
    parties.push(`${t('task.crit.prompt.precedente')}\n${nonFiable('criteres-precedents', criteres.lignesCriteres(precedente, depots))}`);
  }
  if (retours) parties.push(`${t('task.crit.prompt.retours')}\n${retours}`);
  if (reponses && reponses.length) parties.push(questions.buildAnswerInstruction(reponses));
  return parties.join('\n\n') + questions.questionsInstruction(qnonce, { sansRepondre: true });
}

/**
 * Lance le relevé, range sa passe, et écrit une version en brouillon : des critères, des questions, ou rien (bloc
 * absent ou illisible — la session attend, rien n'est validé à sa place).
 * @param {any} task
 * @param {(l:string)=>void} onLog
 * @param {{ retours?: string, depuis?: number, reponses?: boolean }} [opts]
 */
async function relever(task, onLog = () => {}, opts = {}) {
  const depuis = opts.depuis ? criteres.lireVersion(opts.depuis) : null;
  const precedente = depuis ? criteres.criteresDe(depuis.id) : null;
  const reponses = opts.reponses && depuis ? criteres.parse(depuis.questions_json, []) : null;
  onLog(t('log.task.crit-releve'));
  const poses = await poserWorktrees(task, (tg, base) => [`origin/${tg.branch}`, `refs/heads/${tg.branch}`, `origin/${base}`], 'crit', onLog);
  try {
    const lisibles = poses.filter((p) => p.dir);
    if (!lisibles.length) throw criteres.erreur('aucun-depot', 500);
    const depots = lisibles.map((p) => ({ id: p.repo.id, repo_id: p.repo.id, project: p.repo.project, dir: p.dir }));
    const nonce = nonceRun();
    const qnonce = nonceRun();
    const prompt = promptReleve(task, { nonce, qnonce, depots, precedente, retours: String(opts.retours || '').trim(), reponses });
    const cwd = lisibles[0].dir;
    const avant = agentpolicy.integriteExigee() ? await Promise.all(lisibles.map((p) => integrite.empreindre(p.dir))) : null;
    const texte = String(await copilot.runPrompt(prompt, cwd, {
      kind: 'criteria', owner: { kind: 'task', id: task.id }, addDirs: lisibles.slice(1).map((p) => p.dir),
    }, onLog) || '');
    if (avant) {
      for (let i = 0; i < lisibles.length; i += 1) {
        const d = integrite.comparer(avant[i], await integrite.empreindre(lisibles[i].dir));
        if (d) { onLog(t('log.task.crit-derive', { detail: d.join(', ') })); throw criteres.erreur('agent-derive', 500); }
      }
    }
    const passe = agentpass.record('task', task.id, 0, { kind: 'criteria', prompt, text: texte });
    const r = pur.lireReleve(texte, nonce, { depots });
    const qs = r.criteres.length ? null : questions.parseQuestions(texte, qnonce);
    // Une révision garde les choix de vérificateur des critères qu'elle reprend : l'humain ne les refait pas.
    if (precedente) {
      const avantParId = new Map(precedente.map((c) => [c.cid, c]));
      for (const c of r.criteres) {
        const a = avantParId.get(c.cid);
        if (a && c.proof_mode === 'verificateur' && a.proof_mode === 'verificateur') c.verifier_id = a.verifier_id;
      }
    }
    const setId = criteres.nouvelleVersion(task, {
      criteres: r.criteres,
      passN: passe.n,
      questions: qs,
      passError: r.criteres.length || qs ? null : r.erreur,
      feedback: opts.retours ? String(opts.retours).slice(0, 4000) : null,
    });
    if (r.trop) onLog(t('log.task.crit-trop', { max: pur.MAX_CRITERES }));
    onLog(r.criteres.length ? t('log.task.crit-releves', { n: r.criteres.length, count: r.criteres.length })
      : qs ? t('log.task.crit-questions', { n: qs.length, count: qs.length }) : t('log.task.crit-rien'));
    db.prepare("UPDATE task SET status = 'criteria', last_error = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), task.id);
    return { setId, n: r.criteres.length, questions: qs ? qs.length : 0, erreur: r.criteres.length || qs ? null : r.erreur };
  } finally {
    await retirerWorktrees(poses);
  }
}

module.exports = { relever, promptReleve, poserWorktrees, retirerWorktrees };
