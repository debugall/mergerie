'use strict';
/* Git → « Dépôt local » : un projet d'un répertoire local, son travail en cours, son stash, son
   historique. Le métier est dans `src/git/atelier*.js` ; ici, seulement le HTTP. Chaque appel
   désigne le projet par son répertoire (`root_id`) et son nom (`name`), comme Navigation. */
const { app } = require('../app');
const { wrap } = require('../http');
const atelier = require('../../git/atelier');
const stash = require('../../git/atelier-stash');
const historique = require('../../git/atelier-historique');
const fusion = require('../../git/atelier-fusion');
const chrono = require('../../git/atelier-chrono');
const recherche = require('../../git/atelier-recherche');
const comparer = require('../../git/atelier-comparer');
const squash = require('../../git/atelier-squash');
const sousModules = require('../../git/atelier-sousmodules-maj');
const { mrsDuDossier } = require('../lib/mrs-dossier');

const projet = (src) => [Number(src.root_id), String(src.name || '')];
const corps = (req) => req.body || {};

app.get('/api/git/atelier/etat', wrap(async (req, res) => {
  res.json(await atelier.etat(...projet(req.query)));
}));
// Les pastilles des dépôts ouverts, en un appel : POST parce que la liste peut être longue.
app.post('/api/git/atelier/resumes', wrap(async (req, res) => {
  res.json(await atelier.resumes(corps(req).depots));
}));
app.get('/api/git/atelier/diff', wrap(async (req, res) => {
  res.json(await atelier.diffFichier(...projet(req.query), req.query.path));
}));
app.post('/api/git/atelier/annuler', wrap(async (req, res) => {
  res.json(await atelier.annuler(...projet(corps(req)), corps(req).paths));
}));
app.post('/api/git/atelier/retablir', wrap(async (req, res) => {
  res.json(await atelier.retablir(...projet(corps(req)), corps(req).id));
}));
app.post('/api/git/atelier/indexer', wrap(async (req, res) => {
  res.json(await atelier.indexer(...projet(corps(req)), corps(req).paths, { retirer: !!corps(req).retirer }));
}));
app.post('/api/git/atelier/commit', wrap(async (req, res) => {
  res.json(await atelier.commiter(...projet(corps(req)), corps(req).message, corps(req).paths));
}));
app.post('/api/git/atelier/pousser', wrap(async (req, res) => {
  res.json(await atelier.pousser(...projet(corps(req)), { forcer: corps(req).forcer === true, cible: corps(req).cible || null, lease: corps(req).lease || null }));
}));
app.post('/api/git/atelier/tirer', wrap(async (req, res) => {
  res.json(await atelier.tirer(...projet(corps(req)), { mode: corps(req).mode || 'ff' }));
}));

app.get('/api/git/atelier/stashs', wrap(async (req, res) => {
  res.json(await stash.liste(...projet(req.query)));
}));
app.get('/api/git/atelier/stash', wrap(async (req, res) => {
  res.json(await stash.detail(...projet(req.query), String(req.query.sha || '')));
}));
app.post('/api/git/atelier/stash', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await stash.creer(...projet(b), { message: b.message, paths: b.paths, nonSuivis: !!b.non_suivis }));
}));
app.post('/api/git/atelier/stash/appliquer', wrap(async (req, res) => {
  res.json(await stash.appliquer(...projet(corps(req)), String(corps(req).sha || ''), { retirer: !!corps(req).retirer }));
}));
app.post('/api/git/atelier/stash/supprimer', wrap(async (req, res) => {
  res.json(await stash.supprimer(...projet(corps(req)), String(corps(req).sha || '')));
}));

app.get('/api/git/atelier/log', wrap(async (req, res) => {
  res.json(await historique.log(...projet(req.query), { skip: req.query.skip, q: req.query.q, dans: req.query.dans }));
}));
app.get('/api/git/atelier/commit', wrap(async (req, res) => {
  res.json(await historique.commit(...projet(req.query), String(req.query.sha || '')));
}));
app.post('/api/git/atelier/seplacer', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await historique.seplacer(...projet(b), { sha: b.sha ? String(b.sha) : null, branche: b.branche ? String(b.branche) : null, distante: b.distante ? String(b.distante) : null }));
}));
app.post('/api/git/atelier/branche', wrap(async (req, res) => {
  res.json(await historique.brancheIci(...projet(corps(req)), String(corps(req).sha || ''), corps(req).nom));
}));
app.post('/api/git/atelier/revert', wrap(async (req, res) => {
  res.json(await historique.revert(...projet(corps(req)), String(corps(req).sha || '')));
}));
app.post('/api/git/atelier/commit/supprimer', wrap(async (req, res) => {
  res.json(await historique.supprimerCommit(...projet(corps(req)), String(corps(req).sha || '')));
}));
// Squasher plusieurs commits non poussés de la branche courante : l'aperçu (messages, rejeu), puis le geste.
app.post('/api/git/atelier/squash/apercu', wrap(async (req, res) => {
  res.json(await squash.apercu(...projet(corps(req)), corps(req).shas));
}));
app.post('/api/git/atelier/squash', wrap(async (req, res) => {
  res.json(await squash.squasher(...projet(corps(req)), { shas: corps(req).shas, message: corps(req).message, pousses: corps(req).pousses === true, forcer: corps(req).forcer === true }));
}));
app.post('/api/git/atelier/reset', wrap(async (req, res) => {
  res.json(await historique.reset(...projet(corps(req)), String(corps(req).sha || ''), corps(req).mode));
}));

app.get('/api/git/atelier/fichiers', wrap(async (req, res) => {
  res.json(await historique.fichiers(...projet(req.query)));
}));
app.get('/api/git/atelier/log-fichier', wrap(async (req, res) => {
  res.json(await historique.logFichier(...projet(req.query), { path: req.query.path, skip: req.query.skip, q: req.query.q ? String(req.query.q) : '' }));
}));
app.get('/api/git/atelier/contenant', wrap(async (req, res) => {
  res.json(await historique.contenant(...projet(req.query), req.query.shas));
}));
app.get('/api/git/atelier/diff-au', wrap(async (req, res) => {
  const q = req.query;
  res.json(await historique.diffFichierAu(...projet(q), { sha: String(q.sha || ''), path: q.path, ancien: q.ancien || null, actuel: q.actuel === '1' }));
}));
app.get('/api/git/atelier/version-au', wrap(async (req, res) => {
  res.json(await historique.versionAu(...projet(req.query), { sha: String(req.query.sha || ''), path: req.query.path }));
}));
// Comparer la copie de travail (ou HEAD) à une branche ou un tag : lecture seule.
app.get('/api/git/atelier/comparer/refs', wrap(async (req, res) => {
  res.json(await comparer.refs(...projet(req.query)));
}));
app.get('/api/git/atelier/comparer', wrap(async (req, res) => {
  res.json(await comparer.comparer(...projet(req.query), { ref: req.query.ref, cote: req.query.cote }));
}));
app.get('/api/git/atelier/comparer/diff', wrap(async (req, res) => {
  res.json(await comparer.diff(...projet(req.query), { ref: req.query.ref, cote: req.query.cote, path: req.query.path }));
}));
app.get('/api/git/atelier/arbre', wrap(async (req, res) => {
  res.json(await historique.arbre(...projet(req.query)));
}));
app.get('/api/git/atelier/contenu', wrap(async (req, res) => {
  res.json(await historique.contenu(...projet(req.query), { path: req.query.path, ref: req.query.ref ? String(req.query.ref) : '' }));
}));
app.post('/api/git/atelier/recuperer', wrap(async (req, res) => {
  res.json(await historique.recuperer(...projet(corps(req)), { sha: String(corps(req).sha || ''), path: corps(req).path }));
}));

app.get('/api/git/atelier/conflit', wrap(async (req, res) => {
  res.json(await fusion.conflit(...projet(req.query), String(req.query.path || '')));
}));
app.post('/api/git/atelier/resoudre', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await fusion.resoudre(...projet(b), { path: String(b.path || ''), texte: typeof b.texte === 'string' ? b.texte : undefined, garder: b.garder, eol: b.eol }));
}));
app.post('/api/git/atelier/continuer', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await fusion.continuer(...projet(b), { message: typeof b.message === 'string' ? b.message : undefined }));
}));
app.post('/api/git/atelier/abandonner', wrap(async (req, res) => {
  res.json(await fusion.abandonner(...projet(corps(req))));
}));
app.post('/api/git/atelier/merger', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await fusion.merger(...projet(b), { branche: b.branche ? String(b.branche) : null, distante: b.distante ? String(b.distante) : null }));
}));

app.get('/api/git/atelier/recherche', wrap(async (req, res) => {
  const q = req.query;
  const oui = (v) => v === '1' || v === 'true';
  res.json(await recherche.chercher(...projet(q), { q: q.q, casse: oui(q.casse), mot: oui(q.mot), regex: oui(q.regex), chemin: q.chemin }));
}));
app.get('/api/git/atelier/chrono', wrap(async (req, res) => {
  const [rootId, name] = projet(req.query);
  res.json(await chrono.lire(rootId, name, { mrs: mrsDuDossier(rootId, name) }));
}));
app.post('/api/git/atelier/tag', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await chrono.creerTag(...projet(b), { nom: b.nom, cible: b.cible, message: b.message, pousser: b.pousser !== false }));
}));
app.post('/api/git/atelier/tag/supprimer', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await chrono.supprimerTag(...projet(b), { nom: b.nom, pousser: b.pousser !== false }));
}));
app.post('/api/git/atelier/branche/recup/verifier', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await chrono.verifierRecup(...projet(b), { source: b.source, cible: b.cible }));
}));
app.post('/api/git/atelier/branche/recup', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await chrono.recupererBranche(...projet(b), { source: b.source, cible: b.cible, pousser: b.pousser === true }));
}));
app.get('/api/git/atelier/branche/apercu', wrap(async (req, res) => {
  res.json(await chrono.apercuSuppression(...projet(req.query), req.query.nom));
}));
app.post('/api/git/atelier/branche/supprimer', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await chrono.supprimerBranche(...projet(b), { nom: b.nom, pousser: b.pousser !== false }));
}));
app.get('/api/git/atelier/actualiser', wrap(async (req, res) => {
  res.json(await chrono.apercuActualiser(...projet(req.query)));
}));
app.post('/api/git/atelier/actualiser', wrap(async (req, res) => {
  res.json(await chrono.actualiser(...projet(corps(req))));
}));

app.get('/api/git/atelier/sousmodules', wrap(async (req, res) => {
  res.json(await sousModules.lister(...projet(req.query)));
}));
app.get('/api/git/atelier/sousmodules/refs', wrap(async (req, res) => {
  res.json(await sousModules.refs(...projet(req.query), req.query.path));
}));
app.post('/api/git/atelier/sousmodules/initialiser', wrap(async (req, res) => {
  res.json(await sousModules.initialiser(...projet(corps(req)), corps(req).path));
}));
app.post('/api/git/atelier/sousmodules/actualiser', wrap(async (req, res) => {
  res.json(await sousModules.actualiser(...projet(corps(req)), corps(req).path));
}));
app.post('/api/git/atelier/sousmodules/pointer', wrap(async (req, res) => {
  const b = corps(req);
  res.json(await sousModules.pointer(...projet(b), b.path, b.ref, { force: b.force === true }));
}));
