'use strict';
/* TRANSVERSE — LE MODE DÉMO (`npx mergerie demo`), DANS UN VRAI NAVIGATEUR.
 *
 * `unit-bin` prouve que la commande sème ~/.mergerie/demo et que la page SERVIE contient la
 * bannière ; `e2e-git-merge` que le dépôt local de la démo porte son conflit ; les `unit-demo-*`
 * que chaque décor (diff, review) répond. Personne n'avait ouvert la démo comme le fait
 * un visiteur : ce fichier la lance et la parcourt.
 *
 * PAS DE `startApp()` : la démo est un PROCESSUS À PART, lancé comme npx le lance — `bin/
 * mergerie.js demo`, un HOME jetable, et SURTOUT sans `MERGERIE_DATA_DIR` ni `MERGERIE_DEMO`
 * hérités : le semis efface le dossier que désigne `MERGERIE_DATA_DIR` avant de semer. Rien de
 * `src/` n'est chargé dans ce processus-ci.
 *
 * Ce qu'on regarde :
 *   - la bannière de démo et le badge dry-run sont visibles ;
 *   - chaque menu montre son décor : merge requests à traiter et rapports (un rapport s'ouvre),
 *     sessions, tickets Jira, (les décors Docker, Jenkins et Liens sont ceux des plugins, éprouvés chez eux) ;
 *   - « Chercher les nouvelles MR » ne part pas sur le réseau et ne lève aucune erreur ;
 *   - une nouvelle session propose d'office le SEUL dépôt réellement clonable ;
 *   - Git → Dépôt local se manipule sur une vraie copie de travail ;
 *   - aucune erreur JavaScript. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const {
  navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, attendreServeur, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();
const BIN = path.join(__dirname, '..', 'bin', 'mergerie.js');
const portLibre = () => new Promise((ok) => {
  const s = net.createServer();
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)); });
});

describe('Transverse — le mode démo, parcouru au navigateur', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let home; let enfant; let base; let navigateur; let page;
  let sortie = '';
  const erreurs = [];

  before(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-demo-e2e-'));
    const port = await portLibre();
    const env = { ...process.env, HOME: home, USERPROFILE: home, PORT: String(port) };
    // Ni l'un ni l'autre ne doit être hérité : voir l'en-tête.
    delete env.MERGERIE_DATA_DIR; delete env.MERGERIE_DEMO; delete env.LIN_DATA_DIR; delete env.LIN_DEMO;
    delete env.HOST;
    enfant = spawn(process.execPath, [BIN, 'demo'], { env, cwd: home, stdio: ['ignore', 'pipe', 'pipe'] });
    enfant.stdout.on('data', (d) => { sortie += d; });
    enfant.stderr.on('data', (d) => { sortie += d; });
    base = `http://127.0.0.1:${port}`;
    const jetonFichier = path.join(home, '.mergerie', 'demo', 'local-token');
    /* 2 cœurs partagés avec les autres fichiers de test : semer la démo puis charger le serveur y a déjà dépassé deux
       minutes (le jeton là, le serveur pas encore à l'écoute). On attend l'effet, avec de la marge. */
    await attendreServeur(async () => fs.existsSync(jetonFichier), `le jeton local existe :${port}\n${sortie}`, 300000);
    const jeton = fs.readFileSync(jetonFichier, 'utf8').trim();
    const avecJeton = { headers: { Authorization: `Bearer ${jeton}` } };
    await attendreServeur(async () => {
      try { return (await fetch(`${base}/api/status`, avecJeton)).ok; } catch { return false; }
    }, `la démo répond sur :${port}\n${sortie}`, 300000);
    assert.equal((await (await fetch(`${base}/api/status`, avecJeton)).json()).demo, true, 'le serveur tourne en mode démo');
    assert.ok(fs.existsSync(path.join(home, '.mergerie', 'demo')), 'la démo est semée dans le HOME jetable');

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(base);
    await page.waitForSelector('nav button[data-tab="review"]');
  });

  after(async () => {
    if (navigateur) await navigateur.close();
    if (enfant && enfant.exitCode === null) {
      enfant.kill('SIGTERM');
      await new Promise((r) => enfant.once('exit', r));
    }
    if (home) fs.rmSync(home, { recursive: true, force: true });
  });

  async function aller(onglet) {
    await page.evaluate(() => document.querySelectorAll('.modal:not([hidden])').forEach((m) => { m.hidden = true; }));
    await page.locator(`nav button[data-tab="${onglet}"]`).click();
    await page.waitForSelector(`#tab-${onglet}.active`);
  }

  test('la bannière de démo et le badge dry-run sont affichés', async () => {
    await page.waitForSelector('#demoBanner:not([hidden])');
    assert.match(await page.locator('#demoBanner').textContent(), /Mode démo/);
    await page.waitForSelector('#dryBadge:not([hidden])');
  });

  test('Reviews : une file à traiter, des rapports, et un rapport qui s’ouvre', async () => {
    await aller('review');
    await page.locator('.segmented [data-seg="to_review"]').click();
    await page.waitForSelector('#toReviewList .card[data-id]');
    await page.locator('.segmented [data-seg="reviewed"]').click();
    await page.waitForSelector('#reportList .card[data-id]');
    await page.locator('#reportList .card[data-id] .title').first().click();
    await page.waitForFunction(() => /^#\/reviews\/\d+$/.test(window.location.hash));
    await page.waitForFunction(() => (document.querySelector('#mdView') || {}).textContent?.trim().length > 50);
  });

  test('« Chercher les nouvelles MR » ne part pas sur le réseau et ne lève aucune erreur', async () => {
    await aller('review');
    await page.locator('.segmented [data-seg="to_review"]').click();
    await page.waitForSelector('#toReviewList .card[data-id]');
    const avant = await page.locator('#toReviewList .card[data-id]').count();
    const reponse = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/discover' && r.request().method() === 'POST');
    await page.locator('#btnDiscover').click();
    const r = await reponse;
    const corps = await r.json();
    assert.deepEqual(corps.errors || [], [], 'aucune erreur de jeton en démo');
    await page.waitForFunction(() => !document.querySelector('#btnDiscover').disabled);
    assert.equal(await page.locator('#toasts .toast.err').count(), 0, 'aucun message d’erreur');
    await page.waitForFunction((n) => document.querySelectorAll('#toReviewList .card[data-id]').length === n, avant);
  });

  test('Dev IA : des sessions, et une nouvelle session vise d’office le dépôt clonable', async () => {
    await aller('task');
    await page.waitForSelector('#taskList .task-row[data-task]');
    await page.locator('#btnNewTask').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(() => [...document.querySelectorAll('#taskModal input')].some((i) => i.value === 'groupe/tarification'));
  });

  test('Jira montre son décor', async () => {
    await aller('jira');
    await page.waitForSelector('#jiraList .jira-item');
  });

  /* Git → Dépôt local : en démo, « boutique-api » a une vraie copie de travail semée (cinq
     fichiers en cours, deux stashs, deux commits pas encore poussés, un sous-module). */
  test('Git → Dépôt local montre la copie de travail de boutique-api', async () => {
    await aller('git');
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#gsub-local.active #atlGrille .atl-fichier');
    assert.equal(await page.locator('#atlGrille .atl-fichier').count(), 5);
    assert.match(await page.locator('#atlCorps [data-atab="stash"]').textContent(), /2/);
    assert.match(await page.locator('#atlCorps .atl-tete').textContent(), /↑ 2/);
    // Le SDK de paiement en sous-module, enregistré sur v2.0.0, avec un tag plus récent.
    await page.locator('#atlCorps .atl-onglets [data-atab="sousmodules"]').click();
    await page.waitForSelector('#atlGrille .atl-sm[data-sm="vendor/paiement-sdk"] [data-ref="refs/tags/v2.1.0"]');
    await page.locator('#atlCorps .atl-onglets [data-atab="modifs"]').click();
  });

  /* …et « boutique-web » est arrêté en plein merge sur deux conflits : le bandeau le dit, l'outil à trois
     volets s'ouvre, et l'onglet Fichiers montre l'arbre avec ses deux fichiers en conflit. Rien n'est écrit. */
  test('Git → Dépôt local : boutique-web en plein merge, l’outil de résolution et l’arbre', async () => {
    // Un second dépôt s'ouvre dans son onglet, à côté de boutique-api.
    await page.locator('#atlDepotPlus').click();
    await page.locator('#atlAjout [data-combo="atl-projet"]').fill('boutique-web');
    await page.locator('#atlAjout .combo-opt[data-v="boutique-web"]').click();
    await page.waitForFunction(() => /2 fichiers en conflit/.test((document.querySelector('#atlCorps .atl-operation') || {}).textContent || ''));
    await page.locator('#atlGrille .atl-fichier[data-path="src/theme.js"] [data-atl-fusion]').click();
    await page.waitForSelector('#atlFusTexte');
    await page.waitForFunction(() => /conflit/.test(document.querySelector('#atlFusCompte').textContent));
    await page.locator('#atlFusAnnuler').click();
    await page.waitForSelector('#atlFusionModal', { state: 'hidden' });
    await page.locator('#atlCorps [data-atab="fichiers"]').click();
    await page.waitForSelector('#atlArbre [data-arb-path="src/theme.js"] .atl-nat');
    assert.equal(await page.locator('#atlArbre .atl-arb-fichier .atl-nat', { hasText: 'U' }).count(), 2);
    await page.locator('#atlArbre [data-arb-path="src/theme.js"]').click();
    await page.waitForSelector('#atlArbVue .atl-fich-code');
    await page.locator('#atlCorps [data-atab="modifs"]').click();
  });

  test('aucune erreur JavaScript pendant tout le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
