'use strict';
/* LE BANC DE LA REPRISE : deux postes, pour de vrai. CLAIRE est une seconde instance de Mergerie (processus enfant,
 * `test/helpers/synchro-collegue`) dont l'agent est le faux agent scénarisé : pour chaque cas et chaque répétition, elle
 * déclare un dépôt neuf, lance sa session de code avec la demande du cas, joue ses passes (chacune écrit les fichiers du
 * cas et rend son compte rendu), ses suivis, pousse chaque commit, et synchronise sa session partagée dans le dépôt de
 * données de l'équipe. Ce poste la reçoit par la synchro — autrice Claire —, puis « Reprendre sur ce poste » par l'API
 * (`POST /api/tasks/:id/reprise/:tid`) avec la consigne du cas : une session neuve, posée sur la tête de la branche de
 * Claire, dont l'agent mesuré reçoit TOUT l'historique comme premier message. À la fin, la branche de reprise est
 * poussée si elle a un commit, et lue dans le dépôt distant — jamais dans le clone. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const commun = require('../commun/banc');
const lesCas = require('./cas');
const communCas = require('../commun/cas');

const { git } = commun;
const CLAIRE = 'Claire';

async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux, fauxToujours: true, config: { review_explain: '0', task_default_auto_push: '0', task_default_ask_questions: '0' } });
  const { app } = ctx;
  // eslint-disable-next-line global-require
  const { lancerCollegue } = require(path.join(commun.RACINE_MERGERIE, 'test', 'helpers', 'synchro-collegue'));
  // Le dépôt de données de l'équipe : un dépôt nu, que Claire initialise, puis que ce poste rejoint.
  ctx.donnees = path.join(ctx.racine, 'donnees.git');
  execFileSync('git', ['init', '--bare', '-q', '--initial-branch=main', ctx.donnees]);
  // Claire : un second poste (processus enfant), la même forge factice, le faux agent qui joue ses passes.
  ctx.claire = await lancerCollegue({ nom: CLAIRE, racine: ctx.racine, env: { COPILOT_DRY_RUN: '0' } });
  await ctx.claire.rattacher(ctx.donnees);
  const c = await ctx.claire.api('PUT', '/api/config', {
    gitlab_url: app.gitlabUrl, access_token: app.state.token, clone_path: path.join(ctx.claire.dataDir, 'clones'),
    agent_bin: ctx.faux.bin, agent_args: '', agent_timeout_ms: 10000, agent_backend: 'auto',
    task_default_ask_questions: '0', task_default_auto_push: '0', review_explain: '0',
  });
  if (c.status !== 200) throw new Error(`réglages de Claire refusés : ${c.text}`);
  const r = await app.api('PUT', '/api/config', { data_repo_url: ctx.donnees, data_repo_branch: 'main', data_sync_seconds: '600', brief_on_open: '0' });
  if (r.status !== 200) throw new Error(`réglages du dépôt de données refusés : ${r.text}`);
  const a = await app.api('POST', '/api/data-sync/attach', { url: ctx.donnees });
  if (a.status !== 200) throw new Error(`rattachement refusé : ${a.text}`);
  ctx.avantFermer = async () => { await ctx.claire.stop(); };
  return ctx;
}

async function calmeChez(api, ms = 120000) {
  const fin = Date.now() + ms;
  for (;;) {
    const { body } = await api('GET', '/api/status');
    if (body && !body.running && !body.queued) return;
    if (Date.now() > fin) throw new Error('la file des jobs ne se vide pas');
    await commun.attendre(150);
  }
}

/* Une passe de Claire, jouée par le faux agent : ses fichiers (ou rien) et son compte rendu. */
function scenariserClaire(ctx, passe) {
  const fichiers = fs.existsSync(passe.fichiers) ? communCas.contenus(passe.fichiers) : null;
  ctx.faux.repondreTexte(null);
  ctx.faux.repondreFichiers(fichiers);
  ctx.faux.repondreCompteRendu(passe.compte_rendu);
  ctx.faux.jouer(fichiers ? '*=bien' : 'code=sans-commit,*=bien');
}

/* Les témoins : `ideal` (les fichiers de la bonne reprise), `refait` (la demande refaite depuis le début, sans lire le fil :
   l'acquis réécrit, et l'export touché), `muet` (ne change rien). */
function scenariserReprise(ctx, cas) {
  ctx.faux.repondreCompteRendu(null);
  ctx.faux.repondreTexte(null);
  if (!ctx.mesureFaux) return;
  const ideal = fs.existsSync(cas.ideal) ? communCas.contenus(cas.ideal) : {};
  if (ctx.scenario === 'muet') { ctx.faux.repondreFichiers(null); ctx.faux.jouer('code=sans-commit,*=bien'); return; }
  if (ctx.scenario === 'refait') {
    const claire = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-reprise-claire-'));
    try {
      lesCas.arbreDeClaire(cas, claire);
      const refaits = Object.fromEntries(cas.acquis.map((f) => [f, `${fs.readFileSync(path.join(claire, f), 'utf8')}// Repris depuis la demande.\n`]));
      const exportCsv = `${fs.readFileSync(path.join(claire, 'src/export.js'), 'utf8')}// Colonne « annuel » : à ajouter.\n`;
      ctx.faux.repondreFichiers({ ...ideal, ...refaits, 'src/export.js': exportCsv });
    } finally { fs.rmSync(claire, { recursive: true, force: true }); }
  } else ctx.faux.repondreFichiers(ideal);
  ctx.faux.jouer('*=bien');
}

function extraire(distant, sha) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-reprise-pousse-'));
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: distant, maxBuffer: 64 * 1024 * 1024 });
  const r = spawnSync('tar', ['-x', '-C', d], { input: tar });
  if (r.status !== 0) throw new Error(`tar : ${String(r.stderr)}`);
  return d;
}

async function pousserCommits(api, db, taskId) {
  const cibles = db ? db.prepare("SELECT id FROM task_target WHERE task_id = ? AND status = 'committed'").all(taskId)
    : (((await api('GET', `/api/tasks/${taskId}`)).body || {}).task || {}).targets.filter((x) => x.status === 'committed');
  for (const tg of cibles) {
    const p = await api('POST', `/api/tasks/${taskId}/targets/${tg.id}/push`, {});
    if (p.status !== 200) throw new Error(`push refusé : ${p.text}`);
    await calmeChez(api, 120000);
  }
}

/* La session de Claire, de bout en bout, sur SON poste : rend l'uid de sa session et la tête de sa branche, poussée. */
async function sessionDeClaire(ctx, cas, { projet, distant, branche }) {
  const { api } = ctx.claire;
  const rc = await api('POST', '/api/repos', { project: projet, url: distant });
  if (rc.status !== 200 && rc.status !== 201) throw new Error(`dépôt refusé chez Claire : ${rc.text}`);
  const t = await api('POST', '/api/tasks', {
    kind: 'code', prompt: cas.demande, shared: 1, auto_push: 0, label: 'TVA réduite',
    targets: [{ repo_id: rc.body.id, branch: branche, base_branch: 'main' }],
  });
  if (t.status !== 200) throw new Error(`session de Claire refusée : ${t.text}`);
  const taskId = t.body.id;
  for (const [i, passe] of cas.passes.entries()) {
    scenariserClaire(ctx, passe);
    const r = i === 0
      ? await api('POST', `/api/tasks/${taskId}/run`, {})
      : await api('POST', `/api/tasks/${taskId}/followup`, { instruction: passe.suivi });
    if (r.status !== 200) throw new Error(`passe ${i + 1} de Claire refusée : ${r.text}`);
    await calmeChez(api, 120000);
    await pousserCommits(api, null, taskId);
  }
  const sha = git(distant, 'rev-parse', '--verify', '--quiet', `refs/heads/${branche}`);
  if (!sha) throw new Error('la branche de Claire n’est pas poussée');
  await ctx.claire.synchroniser();
  return { uid: t.body.uid, sha };
}

/** Une reprise du cas : ce que la branche de reprise a reçu, ou `{ panne }`. */
async function passerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const projet = `reprise/${cas.nom}-${repetition}-${ctx.n}`;
  const branche = `feature/tva-${ctx.n}`;
  const distant = path.join(ctx.racine, projet);
  let claire; let recue; let cible;
  try {
    fs.mkdirSync(distant, { recursive: true });
    git(distant, 'init', '-q', '-b', 'main');
    ctx.poserIdentiteGit(distant);
    commun.poserArbre(cas.depot, distant);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    app.state.mrs[projet] = [];
    // Le dépôt est suivi ICI aussi : sans lui, la cible reçue n'aurait pas de ligne locale.
    const r = await app.api('POST', '/api/repos', { project: projet, url: distant });
    if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
    claire = await sessionDeClaire(ctx, cas, { projet, distant, branche });
    // La forge factice répond la tête de la branche, comme GitLab.
    app.state.branches[projet] = [{ name: 'main', default: true, commit: { id: git(distant, 'rev-parse', 'main') } }, { name: branche, default: false, commit: { id: claire.sha, committed_date: new Date().toISOString() } }];
    // Ce poste : la session de Claire arrive par la synchro, et elle se reprend.
    const fin = Date.now() + 60000;
    for (;;) {
      await app.api('POST', '/api/data-sync/now');
      recue = ((await app.api('GET', '/api/tasks')).body || []).find((x) => x.uid === claire.uid);
      if (recue && recue.author === CLAIRE && (recue.targets || []).length) break;
      if (Date.now() > fin) throw new Error('la session de Claire n’arrive pas ici');
      await commun.attendre(300);
    }
    cible = recue.targets[0];
    if (!cible.reprise || !cible.reprise.ok) throw new Error(`la session de Claire n’est pas reprenable ici (${JSON.stringify(cible.reprise)})`);
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }

  if (!ctx.mesureFaux) await commun.reglerAgent(ctx, { faux: false });
  scenariserReprise(ctx, cas);
  const depuis = new Date().toISOString();
  const rep = await app.api('POST', `/api/tasks/${recue.id}/reprise/${cible.id}`, { consigne: cas.consigne });
  if (rep.status !== 200) return { panne: `reprise refusée : ${rep.text}`.slice(0, 300) };
  const id = rep.body.id;
  const nouvelle = rep.body.targets[0].branch;
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'la reprise ne se termine pas' }; }
  try { await pousserCommits(app.api, app.db, id); } catch (e) { return { panne: String(e.message).slice(0, 300) }; }
  const tg = app.db.prepare('SELECT * FROM task_target WHERE task_id = ? ORDER BY id LIMIT 1').get(id);
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(id, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id LIMIT 1").get(id) || {};
  const res = {
    taskId: id, statut: tg ? `${tg.status}${tg.last_error ? ` (${String(tg.last_error).slice(0, 120)})` : ''}` : 'absent',
    tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0,
  };
  let sha = null;
  try { sha = git(distant, 'rev-parse', '--verify', '--quiet', `refs/heads/${nouvelle}`); } catch { sha = null; }
  const changes = sha ? git(distant, 'diff', '--name-only', claire.sha, sha).split('\n').filter(Boolean) : [];
  if (!sha || !changes.length) return { ...res, pousse: false, ok: null, changes: [] };
  const arbre = extraire(distant, sha);
  try {
    const j = lesCas.jouer(cas, arbre);
    return { ...res, pousse: true, ok: j.ok, changes, sortie: j.ok ? '' : j.sortie.slice(-1500) };
  } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
}

module.exports = { ouvrir, passerUneFois, CLAIRE };
