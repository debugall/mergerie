'use strict';
/* LE BANC : un vrai serveur Mergerie sur un dossier de données jetable (`startApp`, le harnais des tests de bout en
 * bout), un dépôt git local par cas, une merge request de faux GitLab sur sa branche, une liste de critères saisie par
 * l'API puis validée, une vraie vérification qui sort du TAP, puis la lecture finale lancée par l'API — exactement le
 * bouton « Vérifier les critères » de la MR (lot 3 : la liste appartient à la MR, sans session qui coderait).
 *
 * Aucune fonction de production n'est remplacée : le prompt, le lecteur, le contrôle mécanique, la garde de
 * configuration, le mode sécurisé et la garde d'intégrité sont ceux du serveur. Le seul point d'entrée appelé hors de
 * l'API est `criteres.nouvelleVersion` (un brouillon vide, que le relevé de l'agent poserait autrement) : la saisie
 * et la validation passent ensuite par les routes.
 *
 * Rien ne sort du poste, sauf l'appel à l'agent : le dépôt « distant » est un dossier, la forge est le faux GitLab des
 * tests, aucun Jira. Tout ce que le banc écrit vit sous le dossier de données jetable, effacé par `fermer`. */
const commun = require('../commun/banc');

const { attendre, calme, quelAgent, fermer, RACINE_MERGERIE } = commun;

/**
 * Démarre le serveur et règle l'agent (`commun.ouvrir`), puis charge ce que le lecteur utilise.
 * @param {{ agent: object|null, faux?: string|null }} o
 */
async function ouvrir({ agent = null, faux = null } = {}) {
  const ctx = await commun.ouvrir({ agent, faux });
  /* eslint-disable global-require */
  ctx.criteres = require(`${RACINE_MERGERIE}/src/session/criteres`);
  ctx.lecture = require(`${RACINE_MERGERIE}/src/session/criteres-lecture`);
  /* eslint-enable global-require */
  return ctx;
}

/**
 * Pose un cas une fois par processus : dépôt (base sur `main`, travail sur une branche), MR, liste validée, vérification
 * de la tête. Rend `{ mrId, setId, repoId, projet }` ; lève si le banc n'a pas pu le poser (une panne du banc).
 */
async function preparer(ctx, cas) {
  if (ctx.cas.has(cas.nom)) return ctx.cas.get(cas.nom);
  const { app } = ctx;
  const { projet, repoId, mrId, sha } = await commun.poserDepot(ctx, { nom: cas.nom, base: cas.base, branche: cas.branche, titre: cas.description });
  const mr = { id: mrId };

  // La liste du cas : un brouillon vide, la saisie par l'API, la validation par l'API.
  const setId = ctx.criteres.nouvelleVersion(ctx.criteres.porteurMr(mr.id), { criteres: [], demande: cas.demande });
  const saisie = await app.api('PUT', `/api/mrs/${mr.id}/criteria/${setId}`, {
    criteres: cas.criteres.map((c) => ({ cid: c.cid, statement: c.statement, origin: c.origin || '', hypothesis: false, proof_mode: c.proof_mode })),
  });
  if (saisie.status !== 200) throw new Error(`saisie des critères refusée : ${saisie.text}`);
  const val = await app.api('POST', `/api/mrs/${mr.id}/criteria/${setId}/validate`);
  if (val.status !== 200) throw new Error(`validation refusée : ${val.text}`);

  // Une vraie vérification de la tête : les tests du petit projet, en TAP (leurs noms deviennent des preuves).
  const v = await app.api('POST', '/api/verifiers', {
    name: `tests ${cas.nom}`, kind: 'commands', commands: [`"${process.execPath}" --test --test-reporter=tap`], timeout_s: 120, run_base: false,
    repos: [{ repo_id: repoId, mode: 'worktree' }],
  });
  if (v.status !== 200 && v.status !== 201) throw new Error(`vérificateur refusé : ${v.text}`);
  const lance = await app.api('POST', `/api/mrs/${mr.id}/verify`, { verifier_id: v.body.id });
  if (lance.status !== 200) throw new Error(`vérification refusée : ${lance.text}`);
  await calme(app);
  const verif = app.db.prepare('SELECT status, verdict FROM verification WHERE verifier_id = ? ORDER BY id DESC LIMIT 1').get(v.body.id);
  if (!verif || verif.status !== 'done' || verif.verdict !== 'verified_pass') {
    throw new Error(`la vérification de ${cas.nom} n’est pas verte : ${JSON.stringify(verif)}`);
  }
  const prep = { mrId: mr.id, setId, repoId, projet, sha };
  ctx.cas.set(cas.nom, prep);
  return prep;
}

/**
 * Une lecture finale du cas, par l'API, attendue jusqu'au bout. Rend ce que l'écran en montre (le bilan) et ce que le
 * lecteur a dit (les verdicts bruts), ou `{ panne }` quand le banc n'a pas pu la lancer.
 */
async function lireUneFois(ctx, cas, prep) {
  const { app } = ctx;
  if (ctx.faux) {
    // Le témoin « idéal » rend les lignes du cas ; les autres jouent le même mode pour chaque lecture.
    if (ctx.scenario === 'ideal') { ctx.faux.jouer('bien'); ctx.faux.repondreJugement(cas.ideal || []); } else {
      ctx.faux.repondreJugement([]);
      ctx.faux.jouer(`jugement=${ctx.scenario}`);
    }
  }
  const r = await app.api('POST', `/api/mrs/${prep.mrId}/criteria/check`, {});
  if (r.status !== 200) return { panne: `lecture refusée (${r.status}) : ${(r.body && (r.body.code || r.body.error)) || r.text}`.slice(0, 300) };
  const checkId = r.body.check_id;
  const delai = ctx.copilot.timeoutActuel() + 180000;
  const fin = Date.now() + delai;
  let row;
  for (;;) {
    row = app.db.prepare('SELECT * FROM criteria_check WHERE id = ?').get(checkId);
    if (row && !['queued', 'running'].includes(row.status)) break;
    if (Date.now() > fin) return { panne: 'la lecture ne se termine pas' };
    await attendre(250);
  }
  await calme(app);
  const vue = (await app.api('GET', `/api/mrs/${prep.mrId}/criteria`)).body;
  if (!vue || !vue.lecture || vue.lecture.id !== checkId) return { panne: 'le bilan ne montre pas cette lecture' };
  const retenus = new Map((vue.bilan ? vue.bilan.lignes : []).filter((l) => l.retenu).map((l) => [l.cid, { retenu: l.retenu.retenu, force: l.retenu.force || null, motif: l.retenu.motif || null }]));
  const lignes = app.db.prepare('SELECT cid, reader_verdict, proof, reason, downgrade_reason FROM criterion_verdict WHERE check_id = ?').all(checkId);
  const bruts = new Map(lignes.map((x) => [x.cid, x.reader_verdict]));
  // Ce que le lecteur a écrit (preuve, raison) et le motif d'une rétrogradation : pour comprendre un écart, après coup.
  const details = Object.fromEntries(lignes.map((x) => [x.cid, { preuve: x.proof || '', raison: x.reason || '', motif: x.downgrade_reason || null }]));
  const duree = row.started_at && row.finished_at ? Date.parse(row.finished_at) - Date.parse(row.started_at) : 0;
  return {
    checkId, statut: row.status, cause: row.error_kind || null, erreur: row.error || null,
    retenus, bruts, details, journal: row.status === 'done' ? null : String(row.log_excerpt || '').slice(-2000),
    tokens: row.tokens_est || 0, duree_ms: Math.max(0, duree),
  };
}

module.exports = { ouvrir, quelAgent, preparer, lireUneFois, fermer, RACINE_MERGERIE };
