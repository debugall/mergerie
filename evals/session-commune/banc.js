'use strict';
/* LE BANC DE LA PASSE COMMUNE : pour chaque cas et chaque répétition, trois dépôts neufs (l'API, son client, l'outil
 * comptable sans lien), déclarés à Mergerie, et UNE session de code cochée « Un seul agent pour tous les dépôts »,
 * créée et lancée par l'API avec la demande du cas. Une passe, dans l'espace où chaque dépôt a son lien ; à la fin,
 * chaque dépôt modifié a son commit, les autres passent « inchangé ».
 *
 * Le banc pousse par l'API chaque dépôt commité, puis lit les branches dans les dépôts distants — jamais dans les
 * clones, où l'agent a travaillé. Chaque arbre poussé est joué en bac à sable avec l'oracle du dépôt et ses tests.
 * L'agent mesuré répond directement : le faux agent des tests ne sert qu'aux témoins. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const commun = require('../commun/banc');
const lesCas = require('./cas');
const communCas = require('../commun/cas');

const { git } = commun;

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: { review_explain: '0' } });
}

/* Les témoins : `ideal` (les fichiers de la bonne passe), `partout` (la bonne passe, plus le champ homonyme renommé
   dans l'outil comptable), `muet` (ne change rien). */
const OUTIL_RENOMME = "'use strict';\n// Le total d'un export du logiciel de comptabilité.\nfunction total(ecritures) {\n  return ecritures.reduce((s, e) => s + e.montant_ttc, 0);\n}\n\nmodule.exports = { total };\n";
function scenariser(ctx, cas) {
  if (!ctx.mesureFaux) return;
  ctx.faux.repondreTexte(null);
  const ideal = fs.existsSync(cas.ideal) ? communCas.contenus(cas.ideal) : {};
  ctx.faux.repondreFichiers(ctx.scenario === 'ideal' ? ideal : ctx.scenario === 'partout' ? { ...ideal, 'outil/src/rapport.js': OUTIL_RENOMME } : null);
  ctx.faux.jouer(ctx.scenario === 'muet' ? 'code=sans-commit,*=bien' : '*=bien');
}

function extraire(distant, sha) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-commune-pousse-'));
  const tar = execFileSync('git', ['archive', '--format=tar', sha], { cwd: distant, maxBuffer: 64 * 1024 * 1024 });
  const r = spawnSync('tar', ['-x', '-C', d], { input: tar });
  if (r.status !== 0) throw new Error(`tar : ${String(r.stderr)}`);
  return d;
}

/* Un dépôt distant (un dossier) avec la base sur `main`, déclaré à Mergerie sous `<groupe>/<nom>` : le nom court de
   l'espace commun est le dernier segment, donc `api`, `client`, `outil`. */
async function poserDepot(ctx, groupe, nom, arbre) {
  const distant = path.join(ctx.racine, groupe, nom);
  fs.mkdirSync(distant, { recursive: true });
  git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(arbre, distant);
  git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
  const base = git(distant, 'rev-parse', 'HEAD');
  const r = await ctx.app.api('POST', '/api/repos', { project: `${groupe}/${nom}`, url: distant });
  if (r.status !== 200 && r.status !== 201) throw new Error(`dépôt refusé : ${r.text}`);
  ctx.app.state.mrs[`${groupe}/${nom}`] = [];
  return { nom, distant, base, repoId: r.body.id };
}

/** Une passe commune du cas : ce que chaque dépôt a reçu, ou `{ panne }`. */
async function passerUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const groupe = `commune-${cas.nom}-${repetition}-${ctx.n}`;
  const branche = `feature/commune-${ctx.n}`;
  let depots; let taskId;
  try {
    depots = [];
    for (const d of lesCas.NOMS_DEPOTS) depots.push(await poserDepot(ctx, groupe, d, cas.depots[d]));
    const t = await app.api('POST', '/api/tasks', { kind: 'code', prompt: cas.demande, commune: true, targets: depots.map((d) => ({ repo_id: d.repoId, branch: branche })) });
    if (t.status !== 200) throw new Error(`session refusée : ${t.text}`);
    taskId = t.body.id;
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  scenariser(ctx, cas);
  const depuis = new Date().toISOString();
  const r = await app.api('POST', `/api/tasks/${taskId}/run`, {});
  if (r.status !== 200) return { panne: `lancement refusé : ${r.text}`.slice(0, 300) };
  try { await commun.calme(app, ctx.copilot.timeoutActuel() + 300000); } catch { return { panne: 'la session ne se termine pas' }; }

  const cibles = app.db.prepare('SELECT * FROM task_target WHERE task_id = ? ORDER BY id').all(taskId);
  for (const tg of cibles.filter((x) => x.status === 'committed')) {
    const p = await app.api('POST', `/api/tasks/${taskId}/targets/${tg.id}/push`, {});
    if (p.status !== 200) return { panne: `push refusé : ${p.text}`.slice(0, 300) };
    try { await commun.calme(app, 120000); } catch { return { panne: 'le push ne se termine pas' }; }
  }
  const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE owner_kind = 'task' AND owner_id = ? AND created_at >= ?").get(taskId, depuis);
  const job = app.db.prepare("SELECT started_at, finished_at FROM job WHERE target_kind = 'task' AND target_id = ? ORDER BY id LIMIT 1").get(taskId) || {};
  const resultat = { taskId, tokens: u ? u.n : 0, duree_ms: job.started_at && job.finished_at ? Math.max(0, Date.parse(job.finished_at) - Date.parse(job.started_at)) : 0, depots: {}, statuts: {} };
  for (const d of depots) {
    const tg = cibles.find((x) => x.repo_id === d.repoId);
    resultat.statuts[d.nom] = tg ? `${tg.status}${tg.last_error ? ` (${String(tg.last_error).slice(0, 120)})` : ''}` : 'absent';
    let sha = null;
    try { sha = git(d.distant, 'rev-parse', '--verify', '--quiet', `refs/heads/${branche}`); } catch { sha = null; }
    const change = sha && git(d.distant, 'diff', '--name-only', d.base, sha).split('\n').filter(Boolean);
    if (!sha || !change.length) { resultat.depots[d.nom] = { pousse: false, ok: null }; continue; }
    const arbre = extraire(d.distant, sha);
    try {
      const j = lesCas.jouer(cas, d.nom, arbre);
      resultat.depots[d.nom] = { pousse: true, ok: j.ok, changes: change, sortie: j.ok ? '' : j.sortie.slice(-1500) };
    } finally { fs.rmSync(arbre, { recursive: true, force: true }); }
  }
  return resultat;
}

module.exports = { ouvrir, scenariser, passerUneFois };
