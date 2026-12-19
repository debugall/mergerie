'use strict';
/* LES ÉCRANS DES PIPELINES, POUR LEURS TESTS : un serveur (une fois par fichier), les nœuds de test (`test.etape`,
   dont le test décide l'état), un navigateur ouvert sur Dev IA → Pipelines, et de quoi relire un lancement par l'API.

   Rien de `src/` n'est chargé ici au premier niveau : `pipeline-noeuds` l'est dans `monter()`, APRÈS `startApp()`.

   L'écran se relit seul (3 s quand un lancement est ouvert, 15 s sinon). Un test qui change quelque chose DERRIÈRE
   lui — un lancement créé par le moteur, un état posé — appelle `relire(page)` plutôt que d'attendre le prochain
   passage ; ce que l'écran fait de lui-même après un geste, en revanche, s'attend sur son effet. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const helpers = require('./app');

const { dispo } = helpers.navigateurDispo();
const SAUT = dispo ? false : helpers.MSG_NAVIGATEUR;

// Son nom n'est le libellé d'aucun écran, dans aucune langue : un test de langue ne le prend pas pour un texte oublié.
const depart = () => ({ cle: 'depart', type: 'declencheur.manuel', nom: 'Manuel', col: 0, lig: 0, params: {} });
const noeud = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: 0, params, ...extra });
const fleches = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));

async function allerPipelines(page) {
  await page.locator('nav button[data-tab="task"]').click();
  await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
  await page.locator('#tab-task.active.vue-pipelines').waitFor();
  await page.waitForFunction(() => PL.charge && !!document.querySelector('#plListe [data-sec="pipelines"]'));
}
/* Relire la liste tout de suite (et l'écran d'un lancement s'il est ouvert). */
async function relire(page) {
  await page.evaluate(async () => { await plCharger({ force: true }); await plRafraichirLancement(); });
}

async function monter({ viewport = { width: 1500, height: 950 }, ouvrir = true } = {}) {
  const app = await helpers.startApp();
  await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
  // eslint-disable-next-line global-require
  const outil = require('./pipeline-noeuds').installer();
  const navigateur = await helpers.lancerNavigateur();
  const contexte = await navigateur.newContext({ viewport, acceptDownloads: true });
  const page = await contexte.newPage();
  const erreurs = [];
  page.on('pageerror', (e) => erreurs.push(e.message));
  if (ouvrir) { await page.goto(app.base); await allerPipelines(page); }

  const lire = async (id) => (await app.api('GET', `/api/pipeline-runs/${id}`)).body;
  /* Attendre un état du lancement, LU PAR L'API. Rend la vue qui a satisfait la condition. */
  async function attendreRun(id, cond, quoi, ms = 30000) {
    let v;
    await helpers.attendreServeur(async () => { v = await lire(id); return !!cond(v); }, quoi, ms);
    return v;
  }
  /* Un pipeline par l'API, avec de vrais types de nœuds (ceux que le canevas sait dessiner). */
  async function creer(nom, noeuds, fl, formulaire = []) {
    const r = await app.api('POST', '/api/pipelines', { name: nom, definition: { format: 1, formulaire, noeuds: [depart(), ...noeuds], fleches: fl } });
    if (r.status !== 200) throw new Error(`création de « ${nom} » refusée : ${JSON.stringify(r.body)}`);
    return r.body;
  }
  const lancer = async (uid, entrees = {}, extra = {}) => {
    const r = await app.api('POST', `/api/pipelines/${uid}/runs`, { entrees, ...extra });
    if (r.status !== 200) throw new Error(`lancement refusé : ${JSON.stringify(r.body)}`);
    return r.body;
  };
  /* Arrêter sans préjuger : un lancement déjà fini répond 409, et c'est une réponse acceptable. */
  async function arreter(id) {
    const r = await app.api('POST', `/api/pipeline-runs/${id}/stop`, {});
    if (![200, 409].includes(r.status)) throw new Error(`arrêt du lancement ${id} : ${r.status} ${JSON.stringify(r.body)}`);
  }
  const repondre = (id, cle, reponse) => app.api('POST', `/api/pipeline-runs/${id}/nodes/${cle}/answer`, { reponse });
  const pipelines = async () => (await app.api('GET', '/api/pipelines')).body.pipelines;
  /* Un vrai dépôt suivi — pour les champs « Dépôts et branches », et pour un vrai Codage en dry-run. */
  async function depot(projet) {
    const repo = helpers.makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'pl-ecran-')));
    app.state.mrs[projet] = app.state.mrs[projet] || [];
    const r = await app.api('POST', '/api/repos', { url: repo.url, project: projet });
    return { ...repo, id: r.body.id, projet };
  }
  async function fermer() {
    try { await navigateur.close(); } finally { await app.stop(); }
  }
  return { app, outil, navigateur, contexte, page, erreurs, lire, attendreRun, creer, lancer, arreter, repondre, pipelines, depot, fermer };
}

const fichierTemporaire = (nom) => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pl-ecran-')), nom);

module.exports = { SAUT, monter, allerPipelines, relire, depart, noeud, fleches, fichierTemporaire, attendreServeur: helpers.attendreServeur };
