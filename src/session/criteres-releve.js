'use strict';
/* LE RELEVÉ DES CRITÈRES : une passe d'agent EN LECTURE SEULE. Elle lit la demande et les dépôts du porteur (une
 * session, ou une merge request — lot 3) et rend une liste de critères dans un bloc à nonce. Une demande trop mince :
 * l'agent pose ses questions au lieu d'inventer. Rien n'est validé ici : la liste part en brouillon. Le PREMIER relevé
 * d'une session la met en attente d'un humain (`task.status = 'criteria'`) ; un relevé suivant ne la bloque plus.
 *
 * LE RELEVÉ LIT LA BASE, JAMAIS LA BRANCHE (lot 3, option A) : la branche de départ d'une session, l'état actuel de la
 * branche cible d'une MR — chacune dans un worktree détaché, le clone partagé restant à qui l'utilise. L'agent comprend
 * l'existant sans voir le travail qu'il devra juger : des critères tirés du code à juger seraient circulaires.
 *
 * CE QUI PART À L'AGENT SE MONTRE AVANT (`apercu`) : la demande — la consigne de la session, ou pour une MR le ticket,
 * sa description et le complément du relecteur — est modifiable ; ce qui est envoyé se garde (`criteria_set.demand_text`).
 *
 * La demande est une donnée non fiable (un ticket vient de n'importe qui) : elle entre dans le prompt enveloppée. La
 * lecture seule est prouvée comme pour le contrôle des constats : empreinte des worktrees avant et après, sous la
 * politique ou en mode sécurisé. */

const fs = require('node:fs');
const path = require('node:path');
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

/* Un chemin de worktree propre au relevé de CE porteur et de CE projet : jamais celui d'une review (`<projet>__<iid>`). */
const pseudoMr = (p, tgId, quoi) => ({ iid: `${quoi}-${p.kind === 'mr' ? 'mr' : ''}${p.id}-${tgId}` });

/**
 * Pose un worktree détaché par projet du porteur. `refs(tg, base)` : les refs à essayer, dans l'ordre.
 * @returns {Promise<{ tg:any, repo:any, clone:string, dir:string|null, sha:string|null }[]>}
 */
async function poserWorktrees(x, refs, quoi, onLog, { surBase = false } = {}) {
  const p = criteres.P(x);
  const cfg = getConfig();
  const out = [];
  // Un échec sur un dépôt suivant (clone, worktree, règles d'agent) retire ceux déjà posés : rien ne reste sur le disque.
  try {
  for (const tg of criteres.cibles(p)) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
    if (!repo) continue;
    const clone = await git.ensureRepo(cfg, repo, onLog);
    const base = tg.base_branch || await git.defaultBranch(clone);
    const wt = await worktreeRevue.poser(clone, repo, pseudoMr(p, tg.id, quoi), refs(tg, base), onLog);
    out.push({ tg, repo, clone, base, dir: wt ? wt.dir : null, sha: wt ? wt.sha : null });
    /* LA BRANCHE LUE PEUT RÉÉCRIRE LES RÈGLES DE L'AGENT (`data/configagent.js`) : un `CLAUDE.md`, un `.claude/`, un
       `.mcp.json` qui diffèrent de la référence deviennent un contexte actif pour l'agent qui la lit — en lecture seule
       aussi, comme l'exploration. Refusé tant qu'un humain n'a pas accepté cette empreinte.
       LA RÉFÉRENCE EST TOUJOURS LA BRANCHE PAR DÉFAUT du dépôt, jamais la base : celle-ci est la branche de départ choisie
       pour la session, ou la branche cible choisie par l'auteur de la MR, et une tête bâtie sur une base qui porte un
       `CLAUDE.md` en hérite sans que le diff tête/base le montre (comparaison trois points : ce que la branche lue a de
       plus depuis la branche par défaut, base comprise). L'accord porte sur la branche lue : la base pour le relevé
       (`surBase`), la tête pour la lecture. AUCUNE EXEMPTION PAR NOM : une tête dont la branche s'appelle comme la
       branche par défaut (une MR de fork depuis son `main`) s'examine comme les autres ; un commit déjà sur la branche
       par défaut, lui, ne montre aucune différence et passe de lui-même. */
    if (wt && wt.sha && !copilot.isDryRun()) {
      const lue = surBase ? base : tg.branch;
      const examen = await examinerLu(clone, base, wt.sha);
      if (examen && examen.fichiers.length && !configagent.accepte(repo, lue, examen.empreinte)) {
        throw configagent.erreur(t('err.agent-config.touched', { branch: lue, files: examen.fichiers.join(', ') }), examen);
      }
    }
  }
  } catch (e) {
    await retirerWorktrees(out);
    throw e;
  }
  return out;
}
/* Ce que le commit lu a de plus que la branche par défaut, en fichiers de règles d'agent ; `null` sans référence. */
async function examinerLu(clone, base, sha) {
  const reference = await git.defaultBranch(clone).catch(() => null) || base;
  return reference ? configagent.examiner(clone, `origin/${reference}`, sha) : null;
}

/* Les refs que lira le relevé (la base) ou la lecture (la tête courante, puis le commit de la cible, puis la branche) —
   le même ordre que les worktrees qu'ils posent. */
function refsLues(p, tg, base, surBase) {
  if (surBase) return [`origin/${base}`, `refs/heads/${base}`];
  const courante = (criteres.tetesCourantes(p).find((h) => Number(h.target_id) === Number(tg.id)) || {}).sha;
  return [courante, tg.commit_sha, `origin/${tg.branch}`, `refs/heads/${tg.branch}`].filter(Boolean);
}

/**
 * LA GARDE AVANT LE LANCEMENT, sans réseau : examine le MÊME commit que le job lira (`refsLues`), contre la branche par
 * défaut, pour que l'écran puisse proposer l'accord (409 `CONFIG_AGENT` avec l'empreinte). Un nom de branche ne vaut
 * jamais exemption : une MR de fork depuis son `main` se juge sur sa tête. Le job refait l'examen sur ce qu'il a posé.
 * `accord` : l'empreinte acceptée par l'humain — enregistrée si c'est bien celle-ci.
 */
async function garde(x, { surBase = false, accord = null } = {}) {
  const p = criteres.P(x);
  const cfg = getConfig();
  for (const tg of criteres.cibles(p)) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(tg.repo_id);
    if (!repo) continue;
    const clone = git.cloneDirFor(cfg, repo);
    if (!fs.existsSync(path.join(clone, '.git'))) continue;
    const base = tg.base_branch || await git.defaultBranch(clone).catch(() => null);
    if (!base) continue;
    let tete = null;
    for (const r of refsLues(p, tg, base, surBase)) if (await git.refExists(clone, r)) { tete = r; break; }
    if (!tete) continue;
    const examen = await examinerLu(clone, base, tete);
    const lue = surBase ? base : tg.branch;
    if (!examen || !examen.fichiers.length || configagent.accepte(repo, lue, examen.empreinte)) continue;
    if (accord && accord === examen.empreinte) { configagent.accepter(repo, lue, examen.empreinte); continue; }
    const e = configagent.erreur(t('err.agent-config.touched', { branch: lue, files: examen.fichiers.join(', ') }), examen);
    e.status = 409;
    throw e;
  }
}
async function retirerWorktrees(poses) {
  for (const p of poses) if (p.dir) await worktreeRevue.retirer(p.clone, p.dir);
}

/**
 * La demande proposée par défaut, celle que l'écran montre avant l'envoi : la consigne d'une session ; pour une MR, son
 * titre, le ticket Jira, sa description et le complément du relecteur. Vide si rien n'existe : on l'écrit soi-même.
 */
function demandeParDefaut(x) {
  const p = criteres.P(x);
  if (p.kind === 'task') return String(p.task.prompt || '');
  const m = p.mr;
  const parties = [];
  if (m.title) parties.push(t('task.crit.demande.titre', { title: m.title }));
  if (m.ticket_jira_text && m.ticket_jira_text.trim()) parties.push(`${t('task.crit.demande.ticket', { key: m.ticket_jira_key || '' })}\n${m.ticket_jira_text.trim()}`);
  if (m.description && m.description.trim()) parties.push(`${t('task.crit.demande.description')}\n${m.description.trim()}`);
  if (m.ticket_text && m.ticket_text.trim()) parties.push(`${t('task.crit.demande.complement')}\n${m.ticket_text.trim()}`);
  return parties.join('\n\n');
}

/** Le prompt du relevé. Exporté pour les tests : il ne contient que la demande, les dépôts (posés sur leur base) et, en
 *  révision, la version précédente et les retours de l'humain. */
function promptReleve(x, { nonce, qnonce, depots, demande = null, precedente = null, retours = '', reponses = null }) {
  const p = x && x.porteur ? x : null;
  const texte = demande != null ? String(demande) : String((p ? demandeParDefaut(p) : (x && x.prompt)) || '');
  const lignesDepots = depots.map((d, i) => `- ${d.project}${i === 0 ? ` ${t('task.crit.prompt.depot-courant')}` : ` ${t('task.crit.prompt.depot-lie', { dir: d.dir || '?' })}`}`).join('\n');
  const parties = [
    t('task.crit.prompt.releve', { max: pur.MAX_CRITERES, debut: pur.DEBUT_RELEVE(nonce), fin: pur.FIN_RELEVE(nonce) }),
    `${t('task.crit.prompt.depots')}\n${lignesDepots}\n${t('task.crit.prompt.base-seule')}`,
    `${t('task.crit.prompt.demande')}\n${nonFiable('demande', texte)}`,
  ];
  if (precedente && precedente.length) {
    parties.push(`${t('task.crit.prompt.precedente')}\n${nonFiable('criteres-precedents', criteres.lignesCriteres(precedente, depots))}`);
  }
  if (retours) parties.push(`${t('task.crit.prompt.retours')}\n${retours}`);
  if (reponses && reponses.length) parties.push(questions.buildAnswerInstruction(reponses));
  return parties.join('\n\n') + questions.questionsInstruction(qnonce, { sansRepondre: true });
}

/* La version d'où repart un relevé : celle demandée, sinon (un nouveau relevé « à la demande ») la validée ou le
   brouillon en cours — un nouveau relevé embarque les critères déjà définis. */
function depuisPour(p, opts) {
  if (opts.depuis) { const s = criteres.lireVersion(opts.depuis); return criteres.aLui(p, s) ? s : null; }
  return opts.nouveau ? (criteres.validee(p) || criteres.brouillon(p)) : null;
}

/* Les dépôts tels que le prompt les nomme, sans worktree (l'aperçu) : le premier « courant », les autres liés. */
const depotsSansDossier = (p) => criteres.tetesCourantes(p).map((h) => ({ id: h.repo_id, repo_id: h.repo_id, project: h.project, dir: `<${h.project}>` }));

/**
 * CE QUI VA PARTIR, avant l'envoi : la demande (modifiable), et le prompt entier tel qu'il sera assemblé — les nonces et
 * les dossiers des dépôts ne sont connus qu'au lancement, ils sont montrés par des marques.
 * @param {any} x  le porteur
 * @param {{ demande?: string|null, retours?: string, depuis?: number, nouveau?: boolean }} [opts]
 */
function apercu(x, opts = {}) {
  const p = criteres.P(x);
  const depuis = depuisPour(p, opts);
  const defaut = (depuis && depuis.demand_text) || demandeParDefaut(p);
  const demande = opts.demande != null ? String(opts.demande) : defaut;
  const prompt = promptReleve(p, {
    nonce: '…', qnonce: '…', depots: depotsSansDossier(p), demande,
    precedente: depuis ? criteres.criteresDe(depuis.id) : null, retours: String(opts.retours || '').trim(),
  });
  return { demande, demande_defaut: defaut, precedente: depuis ? { id: depuis.id, version: depuis.version, n: criteres.criteresDe(depuis.id).length } : null, prompt };
}

/**
 * Lance le relevé et écrit une version en brouillon : des critères, des questions, ou rien (bloc absent ou illisible —
 * rien n'est validé à sa place).
 * @param {any} x  le porteur (ou une session)
 * @param {(l:string)=>void} onLog
 * @param {{ retours?: string, depuis?: number, reponses?: boolean, nouveau?: boolean, demande?: string|null }} [opts]
 */
async function relever(x, onLog = () => {}, opts = {}) {
  const p = criteres.P(x);
  const depuis = depuisPour(p, opts);
  const precedente = depuis ? criteres.criteresDe(depuis.id) : null;
  const reponses = opts.reponses && depuis ? criteres.parse(depuis.questions_json, []) : null;
  // La demande envoyée : celle que l'humain a vue et ajustée, sinon celle de la version reprise, sinon celle par défaut.
  const demande = opts.demande != null ? String(opts.demande) : ((depuis && depuis.demand_text) || demandeParDefaut(p));
  onLog(t('log.task.crit-releve'));
  // La base seule (lot 3) : la branche de départ d'une session, l'état actuel de la branche cible d'une MR.
  const poses = await poserWorktrees(p, (tg, base) => [`origin/${base}`, `refs/heads/${base}`], 'crit', onLog, { surBase: true });
  try {
    const lisibles = poses.filter((p) => p.dir);
    if (!lisibles.length) throw criteres.erreur('aucun-depot', 500);
    const depots = lisibles.map((p) => ({ id: p.repo.id, repo_id: p.repo.id, project: p.repo.project, dir: p.dir }));
    const nonce = nonceRun();
    const qnonce = nonceRun();
    const prompt = promptReleve(p, { nonce, qnonce, depots, demande, precedente, retours: String(opts.retours || '').trim(), reponses });
    const cwd = lisibles[0].dir;
    const avant = agentpolicy.integriteExigee() ? await Promise.all(lisibles.map((p) => integrite.empreindre(p.dir))) : null;
    const texte = String(await copilot.runPrompt(prompt, cwd, {
      kind: 'criteria', owner: criteres.proprietaire(p), addDirs: lisibles.slice(1).map((l) => l.dir),
    }, onLog) || '');
    if (avant) {
      for (let i = 0; i < lisibles.length; i += 1) {
        const d = integrite.comparer(avant[i], await integrite.empreindre(lisibles[i].dir));
        if (d) { onLog(t('log.task.crit-derive', { detail: d.join(', ') })); throw criteres.erreur('agent-derive', 500); }
      }
    }
    // La passe d'une session se range avec ses passes (unité 0) ; celle d'une MR n'a pas de transcription de session.
    const passe = p.kind === 'task' ? agentpass.record('task', p.id, 0, { kind: 'criteria', prompt, text: texte }) : { n: null };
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
    // Le PREMIER relevé d'une session la bloque ; un relevé suivant (liste déjà validée) la laisse où elle est.
    const premier = p.kind === 'task' && !criteres.validee(p);
    const setId = criteres.nouvelleVersion(p, {
      criteres: r.criteres,
      passN: passe.n,
      questions: qs,
      passError: r.criteres.length || qs ? null : r.erreur,
      feedback: opts.retours ? String(opts.retours).slice(0, 4000) : null,
      demande,
    });
    if (r.trop) onLog(t('log.task.crit-trop', { max: pur.MAX_CRITERES }));
    onLog(r.criteres.length ? t('log.task.crit-releves', { n: r.criteres.length, count: r.criteres.length })
      : qs ? t('log.task.crit-questions', { n: qs.length, count: qs.length }) : t('log.task.crit-rien'));
    if (premier) db.prepare("UPDATE task SET status = 'criteria', last_error = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), p.id);
    return { setId, n: r.criteres.length, questions: qs ? qs.length : 0, erreur: r.criteres.length || qs ? null : r.erreur };
  } finally {
    await retirerWorktrees(poses);
  }
}

module.exports = { relever, promptReleve, poserWorktrees, retirerWorktrees, apercu, demandeParDefaut, garde };
