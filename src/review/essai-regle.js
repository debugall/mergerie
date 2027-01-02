'use strict';
/* L'ESSAI À BLANC D'UNE RÈGLE : que dirait-elle sur cette merge request ?
 *
 * Un appel IA, avec cette SEULE règle, sur le diff qu'une review lirait — celui d'une merge request mergée compris, relue
 * par ses SHA. Rien n'en sort : ni rapport, ni note, ni constat suivi, ni publication ; la règle n'a même pas besoin
 * d'être enregistrée. Les constats rendus passent le contrôle mécanique (le fichier et la ligne existent-ils ?), pas le
 * contrôleur : c'est à la personne qui écrit la règle d'en juger.
 *
 * Une review porte aussi sur tout le reste : elle peut retenir moins que l'essai. L'écran le dit. */
const db = require('../db');
const copilot = require('../agent/copilot');
const forge = require('../forge');
const groupes = require('../data/groupes');
const { getConfig } = require('../data/config');
const { t } = require('../core/i18n');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const { refermer } = require('../core/bloc');
const resolution = require('../git/resolution');
const controle = require('./controle-constats');
const demoReview = require('../demo/review');
const { prepareContext } = require('./reviewer');

const START = (nonce) => `<<<ESSAI ${nonce}`;
const END = (nonce) => `ESSAI ${nonce}>>>`;
const MAX_CONTENU = 8000;

/* Une merge request fermée sans merge n'est pas proposée : sa branche est souvent partie, et rien ne la rejouera. */
const EN_JEU = '(mr.merged_at IS NOT NULL OR COALESCE(mr.closed_seen, 0) = 0)';
/** Les merge requests sur lesquelles essayer : ouvertes et mergées, les plus récentes d'abord. */
function choix() {
  return db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.merged_at, repo.project FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE ${EN_JEU} ORDER BY COALESCE(mr.merged_at, mr.updated_at, '') DESC, mr.id DESC LIMIT 2000`).all()
    .map((m) => ({ id: m.id, iid: m.iid, title: m.title || '', project: m.project, merged: !!m.merged_at }));
}

/** La règle telle qu'elle est à l'écran — enregistrée ou non. */
function lireRegle(b) {
  const content = String((b && b.content) || '').trim();
  if (!content) throw new Error(t('err.rule-trial.empty'));
  if (content.length > MAX_CONTENU) throw new Error(t('err.rule-trial.too-long', { max: MAX_CONTENU }));
  return {
    content, label: String(b.label || '').trim().slice(0, 120), branch_match: String(b.branch_match || '').trim(), path_match: String(b.path_match || '').trim(),
    repo_id: Number(b.repo_id) || null, group_id: Number(b.group_id) || null,
  };
}

function creer(ruleUid, mrId, regle) {
  if (!db.prepare(`SELECT 1 FROM mr WHERE id = ? AND ${EN_JEU}`).get(Number(mrId))) throw new Error(t('err.mr-introuvable'));
  return Number(db.prepare('INSERT INTO rule_trial (rule_uid, mr_id, rule_json, created_at) VALUES (?, ?, ?, ?)')
    .run(ruleUid || '', Number(mrId), JSON.stringify(regle), new Date().toISOString()).lastInsertRowid);
}

function prompt({ regle, mr, ctx, nonce }) {
  return t('review.trial.prompt', {
    rule: regle.content, source: mr.source_branch, target: mr.target_branch, title: nonFiable(t('review.trial.nf-title'), mr.title),
    diff: ctx.diffRel, lines: ctx.linesRel, start: START(nonce), end: END(nonce),
  });
}

/** Les constats du bloc, ou `null` sans bloc complet : ne rien avoir répondu n'est pas « la règle est respectée ». */
function lire(texte, nonce) {
  const s = refermer(texte, 'ESSAI', nonce);
  const debut = s.lastIndexOf(START(nonce));
  const fin = debut === -1 ? -1 : s.indexOf(END(nonce), debut);
  return fin === -1 ? null : resolution.parseFindings(s.slice(debut + START(nonce).length, fin));
}

/* LES SHA D'UNE MERGE REQUEST MERGÉE : la découverte ne les a pas toujours gardés, et sans sa base le diff serait vide. */
async function avecSha(cfg, mr, onLog) {
  if (!mr.merged_at || (mr.base_sha && mr.head_sha) || demoReview.isDemo()) return mr;
  try {
    const d = await forge.clientFor({ forge: mr.forge }).getMergeRequest(cfg, mr.project, mr.iid);
    return { ...mr, base_sha: mr.base_sha || d.base_sha || null, head_sha: mr.head_sha || d.head_sha || d.sha || null,
      merge_commit_sha: mr.merge_commit_sha || d.merge_commit_sha || null, squash_commit_sha: mr.squash_commit_sha || d.squash_commit_sha || null };
  } catch (e) { onLog(t('log.rule-trial.no-sha', { message: String(e.message).split('\n')[0] })); return mr; }
}

async function essayer(id, onLog = () => {}) {
  const essai = db.prepare('SELECT * FROM rule_trial WHERE id = ?').get(Number(id));
  const ligne = essai && db.prepare(`SELECT mr.*, repo.project, repo.url, repo.branch_pattern, repo.forge FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(essai.mr_id);
  if (!ligne) throw new Error(t('err.mr-introuvable'));
  const regle = JSON.parse(essai.rule_json);
  const cfg = getConfig();
  const mr = await avecSha(cfg, ligne, onLog);
  const repo = { id: mr.repo_id, project: mr.project, url: mr.url, branch_pattern: mr.branch_pattern, forge: mr.forge };
  const ctx = await prepareContext(cfg, repo, mr, onLog, { essai: true });
  try {
    if (!String(ctx.diff || '').trim()) throw new Error(t('err.rule-trial.no-diff'));
    const chemins = controle.fichiersDuDiff(ctx.diff) || String(mr.changed_paths || '').split('\n').filter(Boolean);
    const par = groupes.declencheurs(regle, { repoId: mr.repo_id, branche: mr.source_branch, chemins });
    const nonce = nonceRun();
    let texte;
    if (demoReview.isDemo()) texte = demoReview.essaiRegle(mr, ctx.diff, { START: START(nonce), END: END(nonce) });
    else {
      const avant = await ctx.releve();
      onLog(t('log.rule-trial.run', { iid: mr.iid }));
      texte = await copilot.runPrompt(prompt({ regle, mr, ctx, nonce }), ctx.cwd, { kind: 'rule-trial', extraInput: ctx.diff, owner: { kind: 'rule-trial', id: essai.id } }, onLog);
      const derive = await ctx.derive(avant);
      if (derive) throw new Error(t('err.review-compromised', { detail: derive }));
    }
    const constats = lire(texte, nonce);
    if (!constats) throw new Error(t('err.rule-trial.no-block'));
    const faux = ctx.lireTete ? await controle.controleMecanique(constats, ctx.lireTete) : new Map();
    const resultat = {
      fires: par ? { branch: par.branche, path: par.chemin } : null,
      findings: constats.map((f) => ({ file: f.file || null, line: f.line || null, severity: f.severity, title: f.title, ...(faux.has(f.fingerprint) ? { wrong: faux.get(f.fingerprint).raison } : {}) })),
    };
    db.prepare('UPDATE rule_trial SET done_at = ?, result_json = ? WHERE id = ?').run(new Date().toISOString(), JSON.stringify(resultat), essai.id);
    db.prepare('DELETE FROM rule_trial WHERE rule_uid = ? AND id < ?').run(essai.rule_uid, essai.id);
    return resultat;
  } finally { await ctx.cleanupLinked(); }
}

/** Le dernier essai de cette règle : sur quelle merge request, avec quel texte, et ce qu'il a donné. */
function dernier(ruleUid) {
  const r = db.prepare(`SELECT x.*, mr.iid, mr.title, mr.merged_at, repo.project FROM rule_trial x
    JOIN mr ON mr.id = x.mr_id JOIN repo ON repo.id = mr.repo_id WHERE x.rule_uid = ? ORDER BY x.id DESC LIMIT 1`).get(ruleUid || '');
  if (!r) return null;
  let result = null;
  try { result = r.result_json ? JSON.parse(r.result_json) : null; } catch { result = null; }
  return { id: r.id, mr: { id: r.mr_id, iid: r.iid, title: r.title || '', project: r.project, merged: !!r.merged_at }, content: JSON.parse(r.rule_json).content, done_at: r.done_at, result };
}

module.exports = { START, END, choix, lireRegle, creer, prompt, lire, essayer, dernier };
