'use strict';
/* LA VUE D'ENSEMBLE de la carte des workflows, dans l'onglet Workflows de la connaissance.
 *
 * Tout passe par l'écran : les couloirs par couche, chaque composant une fois, le chemin du
 * workflow choisi numéroté dans l'ordre réel de ses étapes, la bulle d'une étape ouverte depuis
 * un numéro (la même que celle du diagramme d'état), la bulle d'un composant qui liste les
 * workflows qui le traversent — et une carte d'avant les composants, qui montre quand même une
 * vue d'ensemble, déduite du chemin des fichiers cités.
 *
 * La connaissance est posée par la VRAIE ingestion du cartographe (`agentknowledge.ingest`) :
 * même parseur, même contrôle des preuves sous le clone qu'en production. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MERGERIE_CLAUDE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'wfv-home-'));

// eslint-disable-next-line import/order
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, makeRemoteRepo } = require('./helpers/app');

const { dispo } = navigateurDispo();

const P = 'groupe/carte';
const pr = (fichier, ligne, symbole) => ({ projet: P, fichier, ligne, symbole });
const NOUVELLE = {
  workflows: [{
    id: 'publier', nom: 'Publier un article', but: 'Mettre un article en ligne.', declencheur: 'Clic sur Publier.', resultat: 'Article en ligne.',
    etapes: [
      { id: 'e1', titre: 'Clic sur Publier', type: 'action', composant: 'bouton', explication: 'L’auteur clique.', preuves: [pr('src/app.js', 1, 'const a')] },
      { id: 'e2', titre: 'Requête reçue', type: 'action', composant: 'route', explication: 'La route valide la demande.', regles: ['Titre obligatoire.'], preuves: [pr('src/app.js', 2, 'module.exports')] },
      { id: 'e3', titre: 'Job de publication', type: 'attente', composant: 'job', explication: 'Un job reprend la publication plus tard.', preuves: [pr('src/app.js', 1, 'const a')] },
      { id: 'e4', titre: 'Écriture en base', type: 'donnees', composant: 'table', explication: 'L’article passe à « publié ».', preuves: [pr('src/app.js', 2, 'module.exports')] },
      { id: 'e5', titre: 'Article en ligne', type: 'fin', explication: 'Visible de tous.', preuves: [] },
    ],
    transitions: [{ de: 'e1', vers: 'e2' }, { de: 'e2', vers: 'e3', async: true }, { de: 'e3', vers: 'e4' }, { de: 'e4', vers: 'e5' }],
    issues: [{ etape: 'e5', nature: 'succes' }],
  }, {
    id: 'consulter', nom: 'Consulter la forge', but: 'Lire l’état distant.', declencheur: 'Ouverture de l’écran.', resultat: 'État affiché.',
    etapes: [
      { id: 'e1', titre: 'Ouvrir l’écran', type: 'action', composant: 'bouton', preuves: [pr('src/app.js', 1, 'const a')] },
      { id: 'e2', titre: 'Demander au serveur', type: 'action', composant: 'route', preuves: [pr('src/app.js', 2, 'module.exports')] },
      { id: 'e3', titre: 'Appeler la forge', type: 'forge', composant: 'forge', preuves: [pr('src/app.js', 2, 'module.exports')] },
      { id: 'e4', titre: 'État affiché', type: 'fin', preuves: [] },
    ],
    transitions: [{ de: 'e1', vers: 'e2' }, { de: 'e2', vers: 'e3' }, { de: 'e3', vers: 'e4' }],
    issues: [{ etape: 'e4', nature: 'succes' }],
  }],
  composants: [
    { id: 'bouton', nom: 'Écran de l’article', couche: 'ecran', role: 'Le formulaire de l’auteur.', preuve: pr('src/app.js', 1, 'const a') },
    { id: 'route', nom: 'Route des articles', couche: 'api', role: 'Reçoit et valide.', preuve: pr('src/app.js', 2, 'module.exports') },
    { id: 'job', nom: 'Job de publication', couche: 'async', role: 'Publie hors de la requête.', preuve: pr('src/app.js', 1, 'const a') },
    { id: 'table', nom: 'Table des articles', couche: 'donnees', role: 'Garde les articles.', preuve: pr('src/app.js', 2, 'module.exports') },
    { id: 'forge', nom: 'Forge distante', couche: 'externe', role: 'Le service tiers.', preuve: pr('src/nulle-part.js', 3, 'rien') },
  ],
};
// Une carte d'AVANT les composants : rien que des workflows, des étapes qui citent des fichiers.
const ANCIENNE = {
  workflows: [{
    id: 'publier', nom: 'Publier un article',
    etapes: [
      { id: 'e1', titre: 'Clic', preuves: [pr('public/js/article.js', 1, '')] },
      { id: 'e2', titre: 'Route', preuves: [pr('src/routes/articles.js', 1, '')] },
      { id: 'e3', titre: 'Job', preuves: [pr('src/jobs/publier.js', 1, '')] },
      { id: 'e4', titre: 'Base', preuves: [pr('src/db/articles.js', 1, '')] },
    ],
    transitions: [{ de: 'e1', vers: 'e2' }, { de: 'e2', vers: 'e3', async: true }, { de: 'e3', vers: 'e4' }],
  }],
};

describe('Vue d’ensemble des workflows', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    const d = makeRemoteRepo(path.join(app.dataDir, 'carte'));
    const repoId = (await app.api('POST', '/api/repos', { url: d.url, project: P })).body.id;
    /* APRÈS `startApp()` : `src/core/paths.js` lit MERGERIE_DATA_DIR au chargement. */
    /* eslint-disable global-require */
    const db = require('../src/db');
    const agentprofile = require('../src/agent/profile');
    const agentknowledge = require('../src/agent/knowledge');
    const protocol = require('../src/agent/protocol');
    /* eslint-enable global-require */
    const carto = agentprofile.parCle('cartographer');
    const nonce = protocol.nonceAgentRun(carto.id);
    const tache = (agentId) => {
      const now = new Date().toISOString();
      const id = db.prepare(`INSERT INTO task (repo_id, kind, prompt, agent_question, branch, base_branch, status, agent_id, agent_name, created_at, updated_at)
        VALUES (?, 'explore', 'Sujet : les articles', 'les articles', '', NULL, 'done', ?, ?, ?, ?)`).run(repoId, agentId, carto.name, now, now).lastInsertRowid;
      return db.prepare('SELECT * FROM task WHERE id = ?').get(id);
    };
    const sortie = (carte) => [`<<<AGENT ${nonce}`, 'name: Articles', `repo: ${P} | publie`, `path: ${P} | src/app.js`, `AGENT ${nonce}>>>`,
      '', '# Les articles', '## Périmètre', 'La publication.', '## Notes de l’équipe', '',
      `<<<WORKFLOWS ${nonce}`, JSON.stringify(carte), `WORKFLOWS ${nonce}>>>`].join('\n');
    // v1 en service : la carte avec ses composants ; v2 en attente : une carte d'avant les composants.
    const v1 = await agentknowledge.ingest(tache(carto.id), carto, sortie(NOUVELLE), () => {});
    assert.equal(v1.status, 'active');
    const v2 = await agentknowledge.ingest(tache(v1.agent_id), carto, sortie(ANCIENNE), () => {});
    assert.equal(v2.status, 'pending');

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1600, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const ouvrirWorkflows = async () => {
    await page.locator('nav button[data-tab="agents"]').click();
    await page.waitForSelector('#tab-agents.active');
    await page.locator('#tab-agents .subnav [data-sub="list"]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#agentList .agent-card')].some((c) => /Articles/.test(c.textContent)));
    await page.locator('#agentList .agent-card', { hasText: 'Articles' }).first().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('#knowledgeWfN').hidden);
    await page.locator('#knowledgeVue button[data-vue="wf"]').click();
    await page.waitForSelector('#knowledgeWf:not([hidden]) .agents-wfv-comp');
    /* Rendue pendant que l'onglet était masqué, la vue se redessine à sa vraie largeur : on
       attend ce second rendu avant de lire quoi que ce soit. */
    await page.waitForFunction(() => { const b = document.querySelector('#knowledgeWf .agents-wfv'); return b && Math.abs(b.clientWidth - wfvLargeur) <= 8; });
  };
  // Les numéros du chemin, dans l'ordre de leur numéro, avec le composant sur lequel chacun est posé.
  const chemin = () => page.evaluate(() => {
    const boites = [...document.querySelectorAll('#knowledgeWf .agents-wfv-comp')].map((g) => ({ id: g.dataset.c, r: g.getBoundingClientRect() }));
    return [...document.querySelectorAll('#knowledgeWf .agents-wfv-pas')].map((b) => {
      const r = b.getBoundingClientRect(); const cx = r.x + r.width / 2; const cy = r.y + r.height / 2;
      const sur = boites.find((x) => cx >= x.r.left && cx <= x.r.right && cy >= x.r.top - 2 && cy <= x.r.bottom + 2);
      return { n: Number(b.dataset.n), e: b.dataset.e, sur: sur ? sur.id : null };
    }).sort((a, b) => a.n - b.n);
  });

  test('couloirs par couche, chaque composant une fois, le chemin du workflow choisi numéroté dans l’ordre', async () => {
    await ouvrirWorkflows();
    const tetes = await page.locator('#knowledgeWf .agents-wfv-tete').allTextContents();
    assert.equal(tetes.length, 5, tetes.join(' | '));
    assert.match(tetes[0], /Écrans|Screens/);
    assert.match(tetes[4], /Externe|External/);
    const comps = await page.locator('#knowledgeWf .agents-wfv-comp').evaluateAll((l) => l.map((g) => g.dataset.c));
    assert.deepEqual([...comps].sort(), ['bouton', 'forge', 'job', 'route', 'table'], 'les composants nommés, sans déduit');
    // La preuve de la forge ne tient pas : le composant se voit.
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-comp.agents-wfv-sans').evaluateAll((l) => l.map((g) => g.dataset.c)).then((x) => x.join()), 'forge');
    assert.deepEqual(await chemin(), [
      { n: 1, e: 'e1', sur: 'bouton' }, { n: 2, e: 'e2', sur: 'route' }, { n: 3, e: 'e3', sur: 'job' },
      { n: 4, e: 'e4', sur: 'table' }, { n: 5, e: 'e5', sur: 'table' },
    ], 'une fin sans fichier se passe où se passait l’étape d’avant');
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-fig .agents-wfv-chemin').count(), 3);
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-fig .agents-wfv-chemin.agents-wfv-async').count(), 1, 'le passage par le job est en tirets');
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-comp.agents-wfv-pale').evaluateAll((l) => l.map((g) => g.dataset.c).join()), 'forge');
    // Les diagrammes d'état restent dessous, inchangés.
    assert.equal(await page.locator('#knowledgeWf .agents-wf-fig .agents-wf-etat').count(), 5);
  });

  test('choisir un autre workflow trace son chemin à lui', async () => {
    await page.locator('#knowledgeWf .agents-wf-choix button[data-w="consulter"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#knowledgeWf .agents-wfv-pas').length === 4);
    assert.deepEqual(await chemin(), [
      { n: 1, e: 'e1', sur: 'bouton' }, { n: 2, e: 'e2', sur: 'route' }, { n: 3, e: 'e3', sur: 'forge' }, { n: 4, e: 'e4', sur: 'forge' },
    ]);
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-fig .agents-wfv-chemin.agents-wfv-async').count(), 0);
    assert.deepEqual(await page.locator('#knowledgeWf .agents-wfv-comp.agents-wfv-pale').evaluateAll((l) => l.map((g) => g.dataset.c).sort()), ['job', 'table']);
  });

  test('un numéro ouvre la bulle de son étape, la même que dans le diagramme', async () => {
    await page.locator('#knowledgeWf .agents-wf-choix button[data-w="publier"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#knowledgeWf .agents-wfv-pas').length === 5);
    await page.locator('#knowledgeWf .agents-wfv-pas[data-n="2"]').click();
    await page.waitForSelector('#knowledgeWf .agents-wfv .agents-wf-bulle');
    const bulle = await page.locator('#knowledgeWf .agents-wf-bulle').innerText();
    assert.match(bulle, /Requête reçue/);
    assert.match(bulle, /La route valide la demande/);
    assert.match(bulle, /Titre obligatoire/);
    assert.match(bulle, /src\/app\.js:2/);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#knowledgeWf .agents-wf-bulle', { state: 'detached' });
  });

  test('un composant dit son rôle, sa preuve et les workflows qui le traversent', async () => {
    await page.locator('#knowledgeWf .agents-wfv-comp[data-c="route"]').click();
    await page.waitForSelector('#knowledgeWf .agents-wfv .agents-wf-bulle');
    const bulle = page.locator('#knowledgeWf .agents-wf-bulle');
    const texte = await bulle.innerText();
    assert.match(texte, /Route des articles/);
    assert.match(texte, /Reçoit et valide/);
    assert.match(texte, /src\/app\.js:2/);
    assert.deepEqual(await bulle.locator('button[data-w]').evaluateAll((l) => l.map((b) => b.dataset.w)), ['publier', 'consulter']);
    // Un workflow de la liste se choisit d'un clic : son chemin remplace l'autre.
    await bulle.locator('button[data-w="consulter"]').click();
    await page.waitForFunction(() => document.querySelector('#knowledgeWf .agents-wf-choix button[data-w="consulter"]').getAttribute('aria-pressed') === 'true'
      && document.querySelectorAll('#knowledgeWf .agents-wfv-pas').length === 4);
    assert.equal(await page.locator('#knowledgeWf .agents-wf-bulle').count(), 0);
  });

  test('une carte d’avant les composants montre une vue d’ensemble déduite des fichiers', async () => {
    await page.locator('#knowledgeVersions .knowledge-version[data-id="2"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#knowledgeWf .agents-wfv-comp.agents-wfv-derive').length === 4);
    const tetes = await page.locator('#knowledgeWf .agents-wfv-tete').allTextContents();
    assert.equal(tetes.length, 4, tetes.join(' | '));
    assert.equal(await page.locator('#knowledgeWf .agents-wfv-comp:not(.agents-wfv-derive)').count(), 0);
    assert.match(await page.locator('#knowledgeWf .agents-wfv-aide').innerText(), /déduits|derived/);
    const c = await chemin();
    assert.deepEqual(c.map((x) => x.n), [1, 2, 3, 4]);
    assert.ok(c.every((x) => x.sur), JSON.stringify(c));
    assert.equal(new Set(c.map((x) => x.sur)).size, 4, 'quatre couloirs, quatre composants');
    await page.locator('#knowledgeWf .agents-wfv-comp.agents-wfv-derive').first().click();
    await page.waitForSelector('#knowledgeWf .agents-wf-bulle');
    assert.match(await page.locator('#knowledgeWf .agents-wf-bulle').innerText(), /déduit|derived/i);
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
    assert.deepEqual(erreurs, []);
  });
});
