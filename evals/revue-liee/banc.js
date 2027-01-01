'use strict';
/* LE BANC : celui de `revue` (un dépôt neuf, sa MR, une review par l'API, contrôle des constats compris), plus le
 * PROJET LIÉ — un second dépôt déclaré à Mergerie (le portail client, sur `main`) et relié à la MR comme le fait le
 * panneau « Projets liés » (`POST /api/mrs/:id/links`). La review le clone et le monte en lecture. */
const fs = require('node:fs');
const path = require('node:path');
const revue = require('../revue/banc');
const commun = require('../commun/banc');

async function ouvrir({ agent = null, faux = null } = {}) {
  return commun.ouvrir({ agent, faux, config: revue.REGLAGES });
}

/** Le portail, déclaré et relié à la MR. Rend le nom du projet (la review le monte sous `linked/<slug>`). */
async function poserLie(ctx, cas, mrId, depot) {
  const { app } = ctx;
  const nom = `${path.basename(depot.distant)}-portail`;
  const projet = `eval/${nom}`;
  const distant = path.join(ctx.racine, nom);
  fs.mkdirSync(distant, { recursive: true });
  commun.git(distant, 'init', '-q', '-b', 'main');
  ctx.poserIdentiteGit(distant);
  commun.poserArbre(cas.lie, distant);
  commun.git(distant, 'add', '-A'); commun.git(distant, 'commit', '-qm', 'portail');
  const repo = await app.api('POST', '/api/repos', { project: projet, url: distant });
  if (repo.status !== 200 && repo.status !== 201) throw new Error(`projet lié refusé : ${repo.text}`);
  const r = await app.api('POST', `/api/mrs/${mrId}/links`, { links: [{ repo_id: repo.body.id, branch: 'main' }] });
  if (r.status !== 200 || !r.body || r.body.count !== 1) throw new Error(`lien refusé : ${r.text}`);
  return projet;
}

/* Le faux agent : `ideal` écrit l'impact comme le demande la consigne, sur la ligne du contrat changé en nommant le
 * portail (dans le diff : suivi) ; `lie` l'écrit sur le fichier du portail (hors diff : dans le rapport seulement) ;
 * `aucun` ne voit rien. */
function scenariser(ctx, cas, projet) {
  if (!ctx.mesureFaux) return;
  // eslint-disable-next-line global-require
  const { slugify } = require(path.join(commun.RACINE_MERGERIE, 'src', 'core', 'paths'));
  const cote = ctx.scenario === 'lie' ? 'lie' : 'mr';
  const lignes = ctx.scenario === 'aucun' ? [] : cas.defauts.map((d) => {
    const z = d.zones.find((x) => x.cote === cote);
    const file = cote === 'lie' ? `ai-dev-tools-internal/linked/${slugify(projet)}/${z.file}` : z.file;
    return `${d.acceptes[0]} | ${file} | ${z.lignes[0]} | Impact sur le portail client : ${d.quoi}`;
  });
  ctx.faux.repondreConstats(lignes);
  ctx.faux.jouer(lignes.length ? 'bien' : 'review=aucun,*=bien');
}

async function reviewerUneFois(ctx, cas, repetition) {
  let projet = null;
  return revue.reviewerUneFois(ctx, cas, repetition, {
    apresDepot: async (mrId, depot) => { projet = await poserLie(ctx, cas, mrId, depot); },
    scenariser: () => scenariser(ctx, cas, projet),
  });
}

module.exports = { ouvrir, poserLie, scenariser, reviewerUneFois };
