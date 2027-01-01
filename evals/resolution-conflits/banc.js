'use strict';
/* LE BANC DE LA RÉSOLUTION DE CONFLITS : pour chaque cas et chaque répétition, un dépôt neuf — `main` porte la base puis
 * la cible, une branche la source — et un merge ouvert par l'API, exactement Git → Merge : Mergerie pose le worktree et
 * ses conflits. Puis « Demander à l'IA » (le vrai job, le vrai prompt, un seul appel pour tous les fichiers), et chaque
 * conflit résolu par le choix « ia » (la route de l'écran, qui recolle la proposition enregistrée). Les oracles des deux
 * côtés sont joués dans le worktree fusionné ; le merge est abandonné ensuite, rien n'est commité ni poussé. */
const fs = require('node:fs');
const path = require('node:path');
const commun = require('../commun/banc');
const lesCas = require('./cas');

const { git } = commun;

const ouvrir = ({ agent = null, faux = null } = {}) => commun.ouvrir({ agent, faux });

/* Les témoins : `cible` (garde la destination), `source` (garde la branche fusionnée), `les-deux` (l'une puis l'autre),
   `ideal` (la résolution du cas), `muet` (aucune proposition). Le vrai CLI : rien à régler. */
async function scenariser(ctx, cas, mergeId, fichiers) {
  if (!ctx.mesureFaux) return;
  const s = ctx.scenario;
  const rep = {};
  for (const [i, f] of fichiers.entries()) {
    const vue = (await ctx.app.api('GET', `/api/git/merges/${mergeId}/file?path=${encodeURIComponent(f)}`)).body || {};
    const conflits = (vue.morceaux || []).filter((m) => m.type === 'conflit');
    conflits.forEach((c, j) => {
      const ours = (c.ours || []).join('\n'); const theirs = (c.theirs || []).join('\n');
      const t = s === 'cible' ? ours : s === 'source' ? theirs : s === 'les-deux' ? `${ours}\n${theirs}` : s === 'ideal' ? cas.ideal[f][j] : null;
      if (t != null) rep[`F${i + 1}H${j + 1}`] = t;
    });
  }
  ctx.faux.repondreMerge(rep);
  ctx.faux.jouer('merge=bien,*=bien');
}

function depot(ctx, cas, nom) {
  const d = path.join(ctx.racine, nom);
  fs.mkdirSync(d, { recursive: true });
  git(d, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(d);
  commun.poserArbre(cas.base, d); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'base');
  git(d, 'checkout', '-q', '-b', 'feature/evolution');
  commun.poserArbre(cas.source, d); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'source : évolution');
  git(d, 'checkout', '-q', 'main');
  commun.poserArbre(cas.cible, d); git(d, 'add', '-A'); git(d, 'commit', '-qm', 'cible : évolution');
  return d;
}

/** Une résolution du cas : les oracles sur la fusion acceptée, ou `{ panne }`. */
async function resoudreUneFois(ctx, cas, repetition) {
  const { app } = ctx;
  ctx.n += 1;
  const nom = `${cas.nom}-${repetition}-${ctx.n}`;
  let mergeId;
  try {
    const dir = depot(ctx, cas, nom);
    const r = await app.api('POST', '/api/repos', { project: `eval/${nom}`, url: dir });
    if (r.status !== 200) throw new Error(`dépôt refusé : ${r.text}`);
    const m = await app.api('POST', '/api/git/merges', { repo_id: r.body.id, source: 'feature/evolution', target: 'main' });
    if (m.status !== 200 || !m.body || !m.body.id) throw new Error(`merge refusé : ${m.text}`);
    mergeId = m.body.id;
  } catch (e) { return { panne: `banc : ${String(e.message).split('\n')[0]}`.slice(0, 300) }; }
  try {
    const etat = (await app.api('GET', `/api/git/merges/${mergeId}`)).body || {};
    const fichiers = etat.conflits || [];
    if (!fichiers.length) return { panne: 'banc : le merge ne fait aucun conflit' };
    await scenariser(ctx, cas, mergeId, fichiers);
    const depuis = new Date().toISOString();
    const job = await app.api('POST', `/api/git/merges/${mergeId}/ai-propose`, {});
    if (job.status !== 200) return { panne: `demande à l’IA refusée : ${job.text}`.slice(0, 300) };
    try { await commun.calme(app, ctx.copilot.timeoutActuel() * 2 + 120000); } catch { return { panne: 'la demande à l’IA ne se termine pas' }; }
    const j = app.db.prepare("SELECT status, message, started_at, finished_at FROM job WHERE kind = 'merge-ai' ORDER BY id DESC LIMIT 1").get() || {};
    if (j.status !== 'done') return { panne: `demande à l’IA ${j.status || 'introuvable'} : ${j.message || ''}`.slice(0, 300) };
    let conflits = 0; let proposes = 0; const propositions = {};
    for (const f of fichiers) {
      const vue = (await app.api('GET', `/api/git/merges/${mergeId}/file?path=${encodeURIComponent(f)}`)).body || {};
      const n = (vue.morceaux || []).filter((x) => x.type === 'conflit').length;
      const props = vue.propositions || [];
      conflits += n;
      proposes += props.filter(Boolean).length;
      propositions[f] = props.map((p) => (p ? p.texte : null));
      const res = await app.api('POST', `/api/git/merges/${mergeId}/resolve`, { path: f, choices: new Array(n).fill('ia') });
      if (res.status !== 200) return { panne: `résolution refusée : ${res.text}`.slice(0, 300) };
    }
    const apres = (await app.api('GET', `/api/git/merges/${mergeId}`)).body || {};
    if (!apres.dir || !fs.existsSync(apres.dir)) return { panne: 'banc : worktree du merge introuvable' };
    const oracles = lesCas.jouerOracles(cas, apres.dir);
    const u = app.db.prepare("SELECT COALESCE(SUM(tokens_est), 0) n FROM usage WHERE kind = 'merge-ai' AND created_at >= ?").get(depuis);
    const duree = j.started_at && j.finished_at ? Math.max(0, Date.parse(j.finished_at) - Date.parse(j.started_at)) : 0;
    return { oracles, conflits, proposes, propositions, tokens: u ? u.n : 0, duree_ms: duree };
  } finally {
    await app.api('DELETE', `/api/git/merges/${mergeId}`);
  }
}

module.exports = { ouvrir, scenariser, resoudreUneFois };
