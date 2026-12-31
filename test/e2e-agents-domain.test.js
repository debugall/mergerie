'use strict';
/* LES AGENTS DE DOMAINE, de la cartographie à la mise à jour validée.
 *
 * C'est le lot qui donne son sens à la fonctionnalité : « où est-ce qu'on gère les
 * notifications, chez nous ? » cesse d'être une question qu'on repose. Le parcours complet
 * tient en six gestes, et chacun peut casser seul :
 *   cartographier → l'agent existe avec ses dépôts et sa carte → lui demander → il signale un
 *   écart → mettre à jour → relire et valider.
 *
 * En dry-run, le décor de démo rend de VRAIS blocs de protocole : c'est le même parseur qui
 * les lit qu'en production, donc le mécanisme est réellement exercé. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MERGERIE_CLAUDE_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'dom-home-'));

// eslint-disable-next-line import/order
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, makeRemoteRepo, waitForJobs, attendreServeur, git } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Agents de domaine', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let idApi; let idFront; let agentknowledge;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    /* APRÈS `startApp()` : `src/paths.js` lit MERGERIE_DATA_DIR au chargement, une fois.
       Requis en tête de fichier, ce module pointerait sur la base de l'instance réelle. */
    // eslint-disable-next-line global-require
    agentknowledge = require('../src/agent/knowledge');
    await app.configure();
    const d1 = makeRemoteRepo(path.join(app.dataDir, 'r1'));
    const d2 = makeRemoteRepo(path.join(app.dataDir, 'r2'));
    fs.mkdirSync(path.join(app.dataDir, 'r1'), { recursive: true });
    idApi = (await app.api('POST', '/api/repos', { url: d1.url, project: 'groupe/api-core' })).body.id;
    idFront = (await app.api('POST', '/api/repos', { url: d2.url, project: 'groupe/webapp-front' })).body.id;

    navigateur = await lancerNavigateur();
    // Un contexte nommé : « deux onglets » en ouvre un second dedans.
    page = await (await navigateur.newContext({ viewport: { width: 1500, height: 1000 } })).newPage();
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const allerAgents = async () => {
    await page.locator('nav button[data-tab="agents"]').click();
    await page.waitForSelector('#tab-agents.active');
    await page.locator('#tab-agents .subnav [data-sub="list"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#agentList:not(.en-relecture) .agent-card').length > 0);
  };
  const carteDomaine = () => page.locator('#agentList .agent-card', { hasText: 'Notification' }).first();

  test('« Nouvel agent de domaine » lance une cartographie', async () => {
    await allerAgents();
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    await page.locator('#domainSubject').fill('les notifications : émission, routage, types, config, tests');
    await page.locator('#domainStart').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
    /* Le clic POSTE puis le job part : attendre la file tout de suite la trouve vide et rend
       la main avant que rien n'ait commencé. On attend l'EFFET — la session existe — puis sa fin. */
    await attendreServeur(async () => (await app.api('GET', '/api/tasks')).body.some((x) => /notification/i.test(x.prompt)),
      'la cartographie est partie');
    await waitForJobs(app.api, { timeout: 120000 });
    const t = (await app.api('GET', '/api/tasks')).body.find((x) => /notification/i.test(x.prompt));
    assert.ok(t, 'la session de cartographie doit exister');
    assert.equal(t.status, 'done', t.last_error || '');
  });

  test('l’agent de domaine existe, avec ses dépôts et sa connaissance en service', async () => {
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.ok(a, 'aucun agent de domaine créé');
    assert.equal(a.scope_kind, 'repos');
    assert.deepEqual(a.repos.map((r) => r.project).sort(), ['groupe/api-core', 'groupe/webapp-front']);
    assert.equal(a.knowledge.version, 1);
    assert.equal(a.knowledge.status, 'active');
    assert.ok(a.knowledge_prompt.includes('notifications'), a.knowledge_prompt);
  });

  /* LA CARTE DES WORKFLOWS, demandée par la case cochée d'office de la modale : le décor de démo
     la rend dans un vrai bloc `<<<WORKFLOWS>>>`, au nonce du cartographe. Ses preuves citent un
     fichier présent dans les dépôts de test (`src/app.js`) et d'autres absents : le contrôle doit
     retrouver les unes et pas les autres. */
  test('la cartographie range une carte des workflows, preuves rouvertes dans le code', async () => {
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    const t = (await app.api('GET', '/api/tasks')).body.find((x) => /notification/i.test(x.prompt));
    assert.match(t.prompt, /<<<WORKFLOWS /, 'la case cochée a demandé la carte au cartographe');
    const v = (await app.api('GET', `/api/agents/${a.id}/knowledge/1`)).body;
    assert.ok(v.carte, 'aucune carte rangée');
    assert.deepEqual(v.carte.workflows.map((w) => w.id), ['emettre-notification', 'afficher-toast']);
    const s = v.carte.stats;
    assert.ok(s.preuves_ok > 0 && s.preuves_ok < s.preuves, `retrouvées ${s.preuves_ok} sur ${s.preuves}`);
    assert.ok(!/"etapes"/.test(v.content), 'le JSON de la carte ne pollue pas le document');
  });

  test('« Workflows » dessine le diagramme d’état ; un clic sur un état ouvre sa bulle', async () => {
    await allerAgents();
    await carteDomaine().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForFunction(() => document.querySelector('#knowledgeWfN') && !document.querySelector('#knowledgeWfN').hidden);
    assert.ok(await page.locator('#knowledgeDrawWf').isHidden(), 'une version qui a sa carte ne propose pas de la dessiner');
    await page.locator('#knowledgeVue button[data-vue="wf"]').click();
    await page.waitForSelector('#knowledgeWf:not([hidden]) .agents-wf-etat');
    assert.ok(await page.locator('#knowledgeBody').isHidden());
    // Une étape par état, et une fin atteinte d'un seul endroit n'est pas dupliquée.
    assert.equal(await page.locator('#knowledgeWf .agents-wf-etat').count(), 7);
    assert.equal(await page.locator('#knowledgeWf .agents-wf-async').count() >= 1, true, 'le passage par la file est tracé');
    await page.locator('#knowledgeWf .agents-wf-etat[data-e="e2"]').click();
    await page.waitForSelector('#knowledgeWf .agents-wf-bulle');
    const bulle = await page.locator('#knowledgeWf .agents-wf-bulle').innerText();
    assert.match(bulle, /Posée sur le bus/);
    assert.match(bulle, /src\/notify\.js:12/);
    assert.equal(await page.locator('#knowledgeWf .agents-wf-bulle .agents-wf-code .agents-wf-ko').count(), 1, 'la preuve absente est barrée');
    // L'autre workflow, et sa boucle « rien de neuf » tracée en retour.
    await page.locator('#knowledgeWf .agents-wf-choix button[data-w="afficher-toast"]').click();
    await page.waitForSelector('#knowledgeWf .agents-wf-retour');
    assert.equal(await page.locator('#knowledgeWf .agents-wf-bulle').count(), 0, 'changer de workflow ferme la bulle');
    await page.locator('#knowledgeVue button[data-vue="doc"]').click();
    await page.waitForSelector('#knowledgeBody:not([hidden])');
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
  });

  /* LE PLEIN ÉCRAN de la connaissance : la boîte prend la fenêtre, Échap en sort sans fermer, et une nouvelle
     ouverture repart à la taille normale. */
  test('« Plein écran » agrandit la connaissance ; Échap en sort sans fermer la fenêtre', async () => {
    await allerAgents();
    await carteDomaine().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    const boite = page.locator('#knowledgeModal > .modal-box');
    const largeurAvant = (await boite.boundingBox()).width;
    await page.locator('#knowledgeFullscreen').click();
    await page.waitForSelector('#knowledgeFullscreen[aria-pressed="true"]');
    await page.waitForFunction(() => {
      const r = document.querySelector('#knowledgeModal > .modal-box').getBoundingClientRect();
      // `scrollbar-gutter: stable` (une fenêtre ouverte) réserve la gouttière : la boîte s'arrête juste avant.
      return r.width >= window.innerWidth - 20 && r.top <= 0.5 && r.left <= 0.5;
    });
    assert.ok((await boite.boundingBox()).width > largeurAvant, 'plus large qu’avant');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#knowledgeFullscreen[aria-pressed="false"]');
    assert.equal(await page.locator('#knowledgeModal').isVisible(), true, 'Échap sort du plein écran, la fenêtre reste');
    await page.locator('#knowledgeFullscreen').click();
    await page.waitForSelector('#knowledgeFullscreen[aria-pressed="true"]');
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
    await carteDomaine().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForSelector('#knowledgeFullscreen[aria-pressed="false"]');
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
  });

  /* L'EXPORT : une page à donner à quelqu'un qui n'a pas Mergerie. Elle est ouverte ici depuis le
     disque, dans un contexte HORS LIGNE : si elle demandait quoi que ce soit au serveur, elle
     ne marcherait pas chez son destinataire. */
  test('« Exporter en HTML » donne une page autonome où l’on navigue sans Mergerie', async () => {
    await allerAgents();
    await carteDomaine().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('#knowledgeWfN').hidden);
    assert.ok(await page.locator('#knowledgeExportWf').isHidden(), 'l’export appartient à l’onglet Workflows');
    await page.locator('#knowledgeVue button[data-vue="wf"]').click();
    await page.waitForSelector('#knowledgeExportWf:not([hidden])');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('#knowledgeExportWf').click()]);
    assert.match(dl.suggestedFilename(), /^workflows-notifications.*-v\d+\.html$/);
    const fichier = path.join(app.dataDir, dl.suggestedFilename());
    await dl.saveAs(fichier);
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });

    const html = fs.readFileSync(fichier, 'utf8');
    assert.ok(!/<script[^>]+src=|<link[^>]+href=/i.test(html), 'aucune ressource externe');
    assert.ok(!/mergerie/i.test(html), 'le fichier exporté ne nomme pas l’application');
    assert.ok(!/\d{1,2}\/\d{1,2}\/\d{4}|\d{4}-\d{2}-\d{2}/.test(html.replace(/<script>[\s\S]*?<\/script>/g, '')), 'pas de date d’export dans la page');
    const ctx = await navigateur.newContext({ offline: true });
    const p2 = await ctx.newPage();
    const errs = []; const reseau = [];
    p2.on('pageerror', (e) => errs.push(e.message));
    p2.on('request', (r) => { if (!r.url().startsWith('file:') && !r.url().startsWith('data:')) reseau.push(r.url()); });
    try {
      await p2.goto(`file://${fichier}`);
      await p2.waitForSelector('#knowledgeWf .agents-wf-etat');
      assert.equal(await p2.locator('.agents-wf-choix button').count(), 2);
      assert.match(await p2.locator('h1').innerText(), /Notification/);
      await p2.locator('.agents-wf-etat[data-e="e2"]').click();
      await p2.waitForSelector('.agents-wf-bulle');
      assert.match(await p2.locator('.agents-wf-bulle').innerText(), /src\/notify\.js:12/);
      await p2.keyboard.press('Escape');
      await p2.waitForSelector('.agents-wf-bulle', { state: 'detached' });
      await p2.locator('.agents-wf-choix button[data-w="afficher-toast"]').click();
      await p2.waitForSelector('.agents-wf-retour');
      // Le thème est venu avec : une couleur de fond résolue, pas une variable vide.
      const fond = await p2.evaluate(() => getComputedStyle(document.body).backgroundColor);
      assert.notEqual(fond, 'rgba(0, 0, 0, 0)');
      assert.deepEqual(errs, []);
      assert.deepEqual(reseau, [], 'la page exportée ne demande rien au réseau');
    } finally { await ctx.close(); }
  });

  test('un chemin qui n’existe pas est compté et marqué « non vérifié »', async () => {
    // Un chemin plausible fait perdre plus de temps qu'une carte absente : on le dit.
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.ok(a.knowledge.unverified >= 1, `attendu au moins un chemin non vérifié, vu ${a.knowledge.unverified}`);
    const v = (await app.api('GET', `/api/agents/${a.id}/knowledge/1`)).body;
    assert.match(v.content, /non vérifié/);
    await allerAgents();
    assert.match(await carteDomaine().innerText(), /non vérifié/);
  });

  test('« Coder » ouvre la session avec les dépôts de l’agent PRÉ-COCHÉS', async () => {
    await allerAgents();
    await carteDomaine().locator('.btn-agent-code').click();
    await page.waitForSelector('#taskModal:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#targetRows .target-row').length >= 2);
    const choisis = await page.$$eval('#targetRows .t-repo', (els) => els.map((e) => Number(e.value)));
    assert.deepEqual(choisis.sort(), [idApi, idFront].sort());
    assert.ok((await page.locator('#taskPrompt').inputValue()).length > 0, 'le gabarit remplit la demande');
    await page.locator('#taskCancel').click();
    await page.waitForSelector('#taskModal', { state: 'hidden' });
  });

  test('« Demander » puis un <<<STALE>>> font monter le compteur d’écarts', async () => {
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    const avant = a.knowledge.gaps;
    const r = await app.api('POST', `/api/agents/${a.id}/run`, { mode: 'ask', question: 'Comment ajouter un type ?' });
    assert.equal(r.status, 200, r.text);
    await waitForJobs(app.api, { timeout: 120000 });
    const apres = (await app.api('GET', `/api/agents/${a.id}`)).body;
    assert.equal(apres.knowledge.gaps, avant + 1, 'l’écart constaté est enregistré');
    // …et l'agent ne corrige PAS sa propre carte : la version en service n'a pas changé.
    assert.equal(apres.knowledge.version, a.knowledge.version);
  });

  test('« Mettre à jour » produit une version EN ATTENTE, sans changer celle en service', async () => {
    await allerAgents();
    const a0 = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    const avant = (await app.api('GET', `/api/tasks?agent_id=${a0.id}`)).body.length;
    await carteDomaine().locator('.btn-agent-refresh').click();
    /* Le clic POSTE puis le job part : attendre la file tout de suite la trouve vide, et
       `waitForJobs` rend la main avant que quoi que ce soit ait commencé. On attend donc
       l'EFFET — un run de plus sur cet agent — avant d'attendre sa fin. */
    await attendreServeur(async () => (await app.api('GET', `/api/tasks?agent_id=${a0.id}`)).body.length > avant,
      'la mise à jour est partie');
    await waitForJobs(app.api, { timeout: 120000 });
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.ok(a.knowledge.pending_version, 'aucune version en attente');
    assert.equal(a.knowledge.version, 1, 'l’agent continue de travailler sur l’ancienne');
    // La mise à jour est une session portée par l'agent de DOMAINE, pas par le cartographe.
    const runs = (await app.api('GET', `/api/tasks?agent_id=${a.id}`)).body;
    assert.ok(runs.length >= 2, 'la mise à jour apparaît sur la carte de l’agent');
    // Une carte demandée une fois ne disparaît pas à la mise à jour suivante.
    const v = (await app.api('GET', `/api/agents/${a.id}/knowledge/${a.knowledge.pending_version}`)).body;
    assert.equal((v.carte || { workflows: [] }).workflows.length, 2, 'la version en attente a perdu sa carte');
  });

  test('« Relire et valider » : le diff s’affiche, et le bouton bascule la version', async () => {
    await allerAgents();
    await carteDomaine().locator('.btn-agent-review').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    await page.waitForSelector('#knowledgeDiff:not([hidden])');
    const diff = await page.locator('#knowledgeDiff').innerText();
    assert.ok(diff.length > 0, 'le diff doit être lisible avant de valider');
    await page.locator('#knowledgeValidate').click();
    await page.waitForFunction(() => document.querySelector('#knowledgeValidate').hidden);
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.equal(a.knowledge.version, 2);
    assert.equal(a.knowledge.pending_version, null);
  });

  test('« Modifier » la connaissance crée une nouvelle version, active tout de suite', async () => {
    await page.locator('#knowledgeEditBtn').click();
    await page.waitForSelector('#knowledgeEdit:not([hidden])');
    await page.locator('#knowledgeEdit').fill('# À la main\n## Périmètre\nCe que j’ai écrit moi-même.\n\n```mermaid\nsequenceDiagram\n  Front->>Api: demande\n  Api-->>Front: réponse\n```\n');
    await page.locator('#knowledgeSave').click();
    await page.waitForFunction(() => /À la main/.test(document.querySelector('#knowledgeBody').textContent));
    // Un diagramme de la connaissance se DESSINE : on ne lit pas sa source.
    await page.waitForSelector('#knowledgeBody .mermaid-svg svg');
    assert.ok(await page.locator('#knowledgeBody [data-mermaid] pre').isHidden(), 'la source est cachée sous le diagramme');
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.equal(a.knowledge.version, 3);
    const v = (await app.api('GET', `/api/agents/${a.id}/knowledge/3`)).body;
    assert.equal(v.task_id, null, 'une édition à la main ne vient d’aucun run');
    assert.match(v.content, /Ce que j’ai écrit moi-même\./);
  });

  test('« Publier dans les notes » crée la page, et la met à jour sans la dupliquer', async () => {
    await page.locator('#knowledgePublish').click();
    await page.waitForFunction(() => !document.querySelector('#knowledgePublish').disabled);
    const pages1 = (await app.api('GET', '/api/notes')).body.pages;
    const p = pages1.filter((x) => /connaissance/i.test(x.title));
    assert.equal(p.length, 1, 'une seule page');
    await page.locator('#knowledgePublish').click();
    await page.waitForFunction(() => !document.querySelector('#knowledgePublish').disabled);
    const pages2 = (await app.api('GET', '/api/notes')).body.pages;
    assert.equal(pages2.filter((x) => /connaissance/i.test(x.title)).length, 1,
      'republier met à jour, jamais ne duplique');
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
  });

  test('l’âge de la carte est affiché, et il est calculé sans IA', async () => {
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    const age = (await app.api('GET', `/api/agents/${a.id}/age`)).body;
    assert.ok(Array.isArray(age));
    assert.ok(age.every((x) => x.project), JSON.stringify(age));
    await allerAgents();
    await page.waitForFunction(() => {
      const el = document.querySelector('#agentList [data-agent-age]');
      return el && !/…$/.test(el.textContent);
    });
  });

  /* LA RESTRICTION TIENT DANS LE TEMPS. Cocher un seul dépôt à la création tenait pour la
     cartographie et se perdait ensuite : une mise à jour de connaissance est exécutée par le
     CARTOGRAPHE, qui, lui, voit tous les dépôts. Un dépôt ajouté à Mergerie après coup se
     retrouvait donc cloné et relu à chaque mise à jour d'un agent qu'il ne concerne pas —
     du temps et de l'argent, sur un sujet dont l'utilisateur avait justement dit le périmètre. */
  test('une mise à jour ne lit QUE les dépôts de l’agent, pas ceux ajoutés depuis', async () => {
    const d3 = makeRemoteRepo(path.join(app.dataDir, 'r3'));
    const hs = (await app.api('POST', '/api/repos', { url: d3.url, project: 'groupe/hors-sujet' })).body.id;
    const a = (await app.api('GET', '/api/agents')).body.find((x) => x.is_domain);
    assert.ok(!a.repos.some((r) => r.repo_id === hs), 'le nouveau dépôt n’est pas au périmètre de l’agent');

    // La route rend la session qu'elle vient de créer : ses cibles sont déjà écrites.
    const r = await app.api('POST', `/api/agents/${a.id}/knowledge/refresh`);
    assert.equal(r.status, 200, r.text);
    const vue = (await app.api('GET', `/api/tasks/${r.body.task.id}`)).body.task;
    assert.deepEqual(vue.targets.map((x) => x.project).sort(),
      ['groupe/api-core', 'groupe/webapp-front'],
      'la mise à jour part sur les dépôts de l’agent, et sur eux seuls');
    await waitForJobs(app.api, { timeout: 120000 });
  });

  /* LA LISTE NE BOUGE PAS QUAND ON COCHE. Cocher remontait le dépôt en tête : la ligne sautait sous le curseur et
     l'on perdait sa place. Le résumé au-dessus dit ce qui est choisi ; « Cochés seulement » masque le reste sans
     rien décocher, et se cumule avec le filtre ; la croix d'une pastille décoche. */
  test('« Où chercher » : cocher ne déplace aucune ligne, le résumé montre la sélection', async () => {
    await allerAgents();
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#domainRepos .dom-repo').length >= 3);
    const ordre = () => page.$$eval('#domainRepos .agent-repo-row', (ls) => ls.map((l) => l.dataset.repo));
    const avant = await ordre();
    const resume = page.locator('#domainReposBox').locator('xpath=preceding-sibling::div[contains(@class,"sel-resume")]');
    assert.match(await resume.innerText(), /Aucun dépôt choisi/);
    // Le dernier de la liste : c'est lui qui remontait.
    await page.locator(`#domainRepos .dom-repo[value="${idFront}"]`).click();
    await page.waitForFunction(() => /1 dépôt choisi/.test(document.querySelector('#domainModal .sel-resume').textContent));
    assert.deepEqual(await ordre(), avant, 'cocher ne déplace aucune ligne');
    assert.match(await resume.locator('.sel-pastille').innerText(), /groupe\/webapp-front/);

    await page.locator(`#domainRepos .dom-repo[value="${idApi}"]`).click();
    await page.waitForFunction(() => /2 dépôts choisis/.test(document.querySelector('#domainModal .sel-resume').textContent));
    assert.deepEqual(await ordre(), avant);

    // « Cochés seulement » : les autres lignes disparaissent, aucune case ne change.
    await resume.locator('[data-sel-seuls]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#domainRepos .agent-repo-row')]
      .filter((l) => l.offsetParent !== null).length === 2);
    assert.equal(await page.locator('#domainRepos .dom-repo:checked').count(), 2, 'rien n’est décoché');
    // Cumulé avec le filtre texte : « front » ne laisse que webapp-front.
    await page.locator('#domainRepoFilter').fill('front');
    await page.waitForFunction(() => [...document.querySelectorAll('#domainRepos .agent-repo-row')]
      .filter((l) => l.offsetParent !== null).map((l) => l.textContent).join('|').includes('webapp-front')
      && [...document.querySelectorAll('#domainRepos .agent-repo-row')].filter((l) => l.offsetParent !== null).length === 1);
    await page.locator('#domainRepoFilter').fill('');
    await page.evaluate(() => document.querySelector('#domainRepoFilter').dispatchEvent(new Event('input', { bubbles: true })));

    // La croix décoche, depuis le résumé.
    await resume.locator('.sel-pastille', { hasText: 'webapp-front' }).locator('.sel-retirer').click();
    await page.waitForFunction(() => /1 dépôt choisi/.test(document.querySelector('#domainModal .sel-resume').textContent));
    assert.equal(await page.locator(`#domainRepos .dom-repo[value="${idFront}"]`).isChecked(), false);
    // Encore en « Cochés seulement » : la ligne décochée sort de la vue.
    await page.waitForFunction(() => [...document.querySelectorAll('#domainRepos .agent-repo-row')]
      .filter((l) => l.offsetParent !== null).length === 1);
    await resume.locator('[data-sel-seuls]').click();
    await page.waitForFunction(() => [...document.querySelectorAll('#domainRepos .agent-repo-row')]
      .filter((l) => l.offsetParent !== null).length >= 3);
    assert.deepEqual(await ordre(), avant);
    await page.locator('#domainCancel').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
  });

  /* UN GROUPE DE DÉPÔTS SE CHOISIT D'UN CLIC : sa pastille coche ses membres, et eux seuls. Les cases restent libres
     ensuite — l'agent retient les dépôts cochés, pas le groupe. */
  test('« Où chercher » : la pastille d’un groupe coche ses dépôts ; rien à cocher, elle le dit', async () => {
    const g = await app.api('POST', '/api/repo-groups', { name: 'duo-domaine', repos: [idApi, idFront] });
    assert.equal(g.status, 200, JSON.stringify(g.body));
    await allerAgents();
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    const pastille = page.locator('#domainGroupChips [data-groupe-chip]', { hasText: 'duo-domaine' });
    await pastille.waitFor();
    // Un membre déjà coché à la main : le groupe complète, sans rien décocher.
    await page.locator(`#domainRepos .dom-repo[value="${idApi}"]`).click();
    await pastille.click();
    await page.waitForFunction(() => /2 dépôts choisis/.test(document.querySelector('#domainModal .sel-resume').textContent));
    const coches = await page.$$eval('#domainRepos .dom-repo:checked', (cs) => cs.map((c) => Number(c.value)).sort((x, y) => x - y));
    assert.deepEqual(coches, [idApi, idFront].sort((x, y) => x - y), 'les membres du groupe, et eux seuls');
    // Tout y est déjà : un second clic ne change rien et le dit.
    await pastille.click();
    await page.locator('#toasts .toast').last().waitFor();
    assert.equal(await page.locator('#domainRepos .dom-repo:checked').count(), 2);
    // Les cases restent libres : on retire un membre après coup.
    await page.locator(`#domainRepos .dom-repo[value="${idFront}"]`).click();
    await page.waitForFunction(() => /1 dépôt choisi/.test(document.querySelector('#domainModal .sel-resume').textContent));
    await page.locator('#domainCancel').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
    assert.equal((await app.api('DELETE', `/api/repo-groups/${g.body.id}`)).status, 200);
  });

  /* …ET LE GESTE LUI-MÊME, depuis le formulaire. Cocher un dépôt dans « Où chercher » n'est
     prouvé par aucun appel d'API : la case, son `value` et le corps posté forment une chaîne
     qui peut casser à elle seule, sans que la route bouge d'une ligne. */
  test('« Où chercher » : un seul dépôt coché, un seul dépôt lu', async () => {
    await allerAgents();
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#domainRepos .dom-repo').length >= 3);
    await page.locator('#domainSubject').fill('la facturation : calcul, remises, export comptable');
    await page.locator(`#domainRepos .dom-repo[value="${idApi}"]`).click();
    // Et la branche à lire, choisie dans le combo à recherche de la ligne (les refs viennent de la forge).
    await page.route('**/api/git/refs?*', (r) => r.fulfill({ json: { refs: [{ name: 'main', default: true }, { name: 'dev' }] } }));
    await page.locator(`#domainRepos .agent-repo-row[data-repo="${idApi}"] .cb-search`).click();
    await page.locator('.combo-options:not([hidden]) .combo-opt[data-l="main"]').click();
    await page.waitForFunction((id) => document.querySelector(`#domainRepos .agent-repo-row[data-repo="${id}"] .dom-branch`).value === 'main', idApi);
    await page.locator('#domainStart').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
    await attendreServeur(async () => (await app.api('GET', '/api/tasks')).body.some((x) => /facturation/i.test(x.prompt)),
      'la cartographie restreinte est partie');
    const t = (await app.api('GET', '/api/tasks')).body.find((x) => /facturation/i.test(x.prompt));
    const vue = (await app.api('GET', `/api/tasks/${t.id}`)).body.task;
    assert.deepEqual(vue.targets.map((x) => x.project), ['groupe/api-core'],
      'les deux autres dépôts ne sont ni clonés ni lus');
    assert.equal(vue.targets[0].branch, 'main', 'la branche choisie est celle qui est lue');
    await waitForJobs(app.api, { timeout: 120000 });
  });

  /* « 12 COMMITS DEPUIS LA CARTE » NE DIT PAS LESQUELS. On relisait la carte sans savoir si
     douze corrections de typo ou une refonte l'avaient périmée — et donc sans savoir si la
     mise à jour, qui coûte un appel d'IA, valait la peine. Le badge est une porte. */
  test('« N commits depuis la carte » ouvre les commits : sha, date, auteur, message', async () => {
    // On fait bouger le dépôt DERRIÈRE la carte, comme la vie le fait.
    const w = path.join(app.dataDir, 'r1', 'work');
    fs.writeFileSync(path.join(w, 'src/app.js'), 'const a = 1;\nconst c = 3;\nmodule.exports = { a, c };\n');
    git(w, ['add', '-A']);
    git(w, ['commit', '-m', 'Réécrire le routage des notifications']);
    git(w, ['push', 'origin', 'main']);
    const sha = git(w, ['rev-parse', 'HEAD']).trim();
    // L'âge est mémorisé une heure : sans cela on relirait la mesure d'avant ce commit.
    agentknowledge.viderCacheAge();

    await allerAgents();
    await page.waitForSelector('#agentList .agent-age-stale:not([disabled])');
    await page.locator('#agentList .agent-age-stale').first().click();
    await page.waitForSelector('#ageModal:not([hidden])');
    const txt = await page.locator('#ageBody').innerText();
    assert.match(txt, /Réécrire le routage des notifications/, 'le message du commit');
    assert.ok(txt.includes(sha.slice(0, 8)), `le sha court ${sha.slice(0, 8)} manque dans : ${txt}`);
    assert.match(txt, /groupe\/api-core/i, 'le dépôt concerné est nommé');
    assert.match(txt, /\d{2}/, 'la date du commit');
    /* UN DÉPÔT À JOUR N'A PAS DE SECTION. Il en avait une, avec un commit fantôme : sur une
       sortie `git log` VIDE, un repli tombait sur l'objet de `git.run` et « [object Object] »
       devenait une ligne, donc un commit. Un dépôt à jour annonçait « 1 commit depuis la
       carte », et c'est ce chiffre-là qu'on venait cliquer. */
    assert.ok(!/webapp-front/i.test(txt), `un dépôt sans commit a une section : ${txt}`);
    assert.ok(!/\[object/.test(txt), `un commit fantôme est affiché : ${txt}`);
    await page.locator('#ageClose').click();
    await page.waitForSelector('#ageModal[hidden]', { state: 'attached' });
  });

  /* CE QUE LA CARTE COÛTE À LIRE, VERSION PAR VERSION. Elle part dans le prompt de chaque run :
     voir une v4 passer de huit à trente mille tokens est la seule façon de s'apercevoir
     qu'elle a enflé, avant que chaque run le paie. */
  test('chaque version de la connaissance dit sa taille en tokens', async () => {
    /* L'agent des NOTIFICATIONS, nommément : une seconde cartographie tourne plus haut dans
       ce fichier, et « le premier agent de domaine venu » n'aurait qu'une version. */
    const a = (await app.api('GET', '/api/agents')).body
      .filter((x) => x.is_domain).find((x) => /notification/i.test(x.knowledge_prompt || x.name));
    assert.ok(a, 'agent de domaine des notifications introuvable');
    const vs = (await app.api('GET', `/api/agents/${a.id}/knowledge`)).body;
    assert.ok(vs.length >= 2, 'il faut plusieurs versions pour que la comparaison ait un sens');
    for (const v of vs) assert.ok(v.tokens > 0, `v${v.version} ne dit pas sa taille : ${v.tokens}`);
    // Et la carte de l'agent porte celle de la version EN SERVICE.
    assert.ok(a.knowledge.tokens > 0, 'la carte ne dit pas ce que sa connaissance coûte');

    await allerAgents();
    await carteDomaine().locator('.btn-agent-knowledge').click();
    await page.waitForSelector('#knowledgeModal:not([hidden])');
    const versions = await page.locator('#knowledgeVersions').innerText();
    assert.match(versions, /token/i, versions);
    await page.locator('#knowledgeClose').click();
    await page.waitForSelector('#knowledgeModal', { state: 'hidden' });
  });

  /* LA CARTE D'UN AGENT DE DOMAINE N'EST PAS UNE RANGÉE DE BADGES : version et taille sont une
     ligne de repères en texte discret ; aucune pastille pleine dans le bloc connaissance. */
  test('version et tokens tiennent en une ligne discrète, sans badge', async () => {
    await allerAgents();
    const bloc = carteDomaine().locator('.agent-knowledge');
    await bloc.waitFor();
    assert.equal(await bloc.locator('.badge').count(), 0, 'plus de badge dans la ligne connaissance');
    const metas = await bloc.locator('.agent-k-meta').allInnerTexts();
    assert.match(metas[0], /^v\d+$/, 'la version d’abord');
    assert.ok(metas.some((m) => /token/i.test(m)), `la taille en tokens : ${metas.join(' | ')}`);
  });

  /* LA CRÉATION : un libellé qui nomme l'agent ; cocher ne déplace plus les lignes (le résumé dit ce qui est choisi). */
  test('à la création, le libellé nomme l’agent et cocher laisse chaque dépôt à sa place', async () => {
    await allerAgents();
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    const ordre = () => page.locator('#domainRepos .agent-repo-row').evaluateAll((ls) => ls.map((l) => l.querySelector('span').textContent));
    // Un troisième dépôt est ajouté plus haut dans ce fichier : on compare à l'ordre d'origine.
    const origine = await ordre();
    assert.equal(origine[0], 'groupe/api-core');
    const dernier = origine[origine.length - 1];
    assert.notEqual(dernier, 'groupe/api-core');
    await page.locator('#domainRepos .agent-repo-row', { hasText: dernier }).locator('.dom-repo').click();
    assert.deepEqual(await ordre(), origine, 'le dépôt coché reste à sa place');
    await page.locator('#domainRepos .agent-repo-row', { hasText: dernier }).locator('.dom-repo').click();
    assert.deepEqual(await ordre(), origine, 'décoché aussi');

    await page.locator('#domainName').fill('Facturation maison');
    await page.locator('#domainSubject').fill('la facturation : calcul, remises, export comptable');
    await page.locator('#domainStart').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
    await attendreServeur(async () => (await app.api('GET', '/api/tasks')).body.some((x) => /facturation/i.test(x.prompt)),
      'la cartographie est partie');
    await waitForJobs(app.api, { timeout: 120000 });
    const parNom = async () => (await app.api('GET', '/api/agents')).body.find((x) => x.name === 'Facturation maison');
    await attendreServeur(async () => !!(await parNom()), 'l’agent porte le libellé saisi');
    const a = await parNom();
    assert.ok(a.is_domain);
    assert.match(a.knowledge_prompt, /facturation/, 'le sujet reste le sujet');
  });

  test('l’éditeur montre le sujet d’un agent de domaine, le modifie et refuse de le vider', async () => {
    const lire = async () => (await app.api('GET', '/api/agents')).body.find((x) => x.name === 'Facturation maison');
    const avant = await lire();
    await allerAgents();
    await page.locator(`#agentList .agent-card[data-id="${avant.id}"] .btn-agent-edit`).click();
    await page.waitForSelector('#agentModal:not([hidden])');
    assert.equal(await page.locator('#agentSubject').inputValue(), avant.knowledge_prompt);
    await page.locator('#agentSubject').fill('la facturation et les avoirs');
    await page.locator('#agentSave').click();
    await page.waitForSelector('#agentModal', { state: 'hidden' });
    assert.equal((await lire()).knowledge_prompt, 'la facturation et les avoirs');

    const vide = await app.api('PUT', `/api/agents/${avant.id}`, { knowledge_prompt: '  ' });
    assert.equal(vide.status, 400);
    assert.ok(vide.body.errors.includes('agents.err.subject-required'));
    assert.equal((await lire()).is_domain, true);

    // Un agent ordinaire n'a pas de sujet : le champ reste caché et rien n'est envoyé.
    const autre = (await app.api('GET', '/api/agents')).body.find((x) => x.builtin_key === 'investigator');
    await page.locator(`#agentList .agent-card[data-id="${autre.id}"] .btn-agent-edit`).click();
    await page.waitForSelector('#agentModal:not([hidden])');
    assert.equal(await page.locator('#agentSubjectRow').isVisible(), false);
    await page.locator('#agentSave').click();
    await page.waitForSelector('#agentModal', { state: 'hidden' });
    assert.equal((await app.api('GET', `/api/agents/${autre.id}`)).body.is_domain, false);
  });

  /* CRÉER MAINTENANT, CARTOGRAPHIER PLUS TARD : l'agent est là tout de suite, sans session ; sa première carte entre
     en service sans validation, et la liste se met à jour toute seule à la fin du run. */
  test('créer sans cartographier, puis lancer la carte depuis la liste', async () => {
    await allerAgents();
    const avant = (await app.api('GET', '/api/tasks')).body.length;
    await page.locator('#btnNewDomainAgent').click();
    await page.waitForSelector('#domainModal:not([hidden])');
    await page.locator('#domainName').fill('Plus tard');
    await page.locator('#domainSubject').fill('les notifications, à cartographier plus tard');
    await page.locator('#domainLater').click();
    await page.waitForSelector('#domainModal', { state: 'hidden' });
    const carte = page.locator('#agentList .agent-card', { hasText: 'Plus tard' }).first();
    await carte.waitFor();
    const lire = async () => (await app.api('GET', '/api/agents')).body.find((x) => x.name === 'Plus tard');
    const a = await lire();
    assert.equal(a.is_domain, true);
    assert.equal(a.knowledge, null);
    assert.equal((await app.api('GET', '/api/tasks')).body.length, avant, 'aucune session lancée');
    assert.match(await carte.locator('.agent-knowledge').innerText(), /pas encore cartographié/);
    assert.equal(await carte.locator('.btn-agent-knowledge').count(), 0);
    assert.match(await carte.locator('.btn-agent-refresh').innerText(), /Cartographier/);

    await carte.locator('.btn-agent-refresh').click();
    // Sans changer d'onglet : c'est la fin du job qui recharge la liste.
    await page.waitForFunction((id) => {
      const c = document.querySelector(`#agentList:not(.en-relecture) .agent-card[data-id="${id}"]`);
      return c && c.querySelector('.btn-agent-knowledge');
    }, a.id, { timeout: 120000 });
    const fin = await lire();
    assert.equal(fin.knowledge.version, 1);
    assert.equal(fin.knowledge.status, 'active', 'la première carte n’attend pas de validation');
    assert.equal(fin.scope_kind, 'repos');
    const v = (await app.api('GET', `/api/agents/${a.id}/knowledge/1`)).body;
    assert.ok(v.carte, 'la case « workflows » cochée à la création a été gardée');
  });

  test('un agent en attente de carte est rempli, jamais doublé, quel que soit le lancement', async () => {
    const domaines = async () => (await app.api('GET', '/api/agents')).body.filter((x) => x.is_domain);
    const finie = (id) => attendreServeur(async () => (await app.api('GET', `/api/agents/${id}`)).body.knowledge, `l’agent ${id} est cartographié`);
    const creer = async (name, subject) => (await app.api('POST', '/api/agents/domain', { later: true, name, subject, repos: [{ repo_id: idApi }] })).body;
    // Depuis sa carte : la session porte son nom.
    const a = await creer('Attente carte', 'sujet en attente A');
    const n = (await domaines()).length;
    const { task } = (await app.api('POST', `/api/agents/${a.id}/knowledge/refresh`)).body;
    assert.equal(task.agent_id, a.id);
    assert.match(task.label, /— Attente carte$/);
    await finie(a.id);
    // Depuis « Nouvel agent de domaine », sur le même sujet.
    const b = await creer('Attente fenêtre', 'sujet en attente B');
    await app.api('POST', '/api/agents/domain', { subject: ' sujet en attente B ', repos: [{ repo_id: idApi }] });
    await finie(b.id);
    assert.equal((await domaines()).length, n + 1, 'aucun agent en double');
    // Déjà cartographié : le même sujet relancé crée bien un autre agent, sans toucher au premier.
    await app.api('POST', '/api/agents/domain', { name: 'Autre lecture', subject: 'sujet en attente B', repos: [{ repo_id: idApi }] });
    await attendreServeur(async () => (await domaines()).some((x) => x.name === 'Autre lecture'), 'un nouvel agent');
    assert.equal((await app.api('GET', `/api/agents/${b.id}`)).body.knowledge.version, 1);
    for (const x of (await domaines()).filter((y) => [a.id, b.id].includes(y.id) || y.name === 'Autre lecture')) await app.api('DELETE', `/api/agents/${x.id}`);
  });

  /* CE QUE LA CARTOGRAPHIE A ÉCARTÉ se lit sur la carte de l'agent, et se remet d'un clic. */
  test('la carte montre les dépôts gardés et écartés, et en remet un dans le périmètre', async () => {
    const lire = async () => (await app.api('GET', '/api/agents')).body.find((x) => x.name === 'Plus tard');
    const a = await lire();
    const premiere = app.db.prepare('SELECT task_id FROM agent_knowledge WHERE agent_id = ? AND version = 1').get(a.id).task_id;
    const url = app.db.prepare('SELECT url FROM repo WHERE id = ?').get(idApi).url;
    // Deux dépôts de plus que la cartographie aurait fouillés sans les retenir.
    const ajouts = ['groupe/ecarte-un', 'groupe/ecarte-deux'].map((project) => {
      const id = Number(app.db.prepare('INSERT INTO repo (project, url, enabled) VALUES (?, ?, 0)').run(project, url).lastInsertRowid);
      app.db.prepare("INSERT INTO task_target (task_id, repo_id, branch, status, updated_at) VALUES (?, ?, 'dev', 'done', '2026-01-01')").run(premiere, id);
      return id;
    });
    const avant = await lire();
    const n = avant.repos.length; const total = n + avant.repos_ecartes.length;
    assert.ok(ajouts.every((id) => avant.repos_ecartes.some((r) => r.repo_id === id)));
    await allerAgents();
    const bloc = page.locator(`#agentList .agent-depots[data-id="${a.id}"]`);
    await bloc.waitFor();
    assert.match(await bloc.locator('summary').innerText(), new RegExp(`${n} dépôts? gardés? sur ${total}`));
    await bloc.locator('summary').click();
    await bloc.locator('.agent-depots-filtre').fill('ecarte-un');
    await page.waitForFunction((id) => [...document.querySelectorAll(`#agentList .agent-depots[data-id="${id}"] .agent-depots-ligne`)].filter((l) => !l.hidden).length === 1, a.id);
    await bloc.locator(`.btn-agent-remettre[data-repo="${ajouts[0]}"]`).click();
    await page.waitForFunction(([id, repo]) => !document.querySelector(`#agentList .agent-depots[data-id="${id}"] [data-repo="${repo}"]`), [a.id, ajouts[0]]);
    const apres = await lire();
    assert.equal(apres.repos.length, n + 1);
    assert.equal(apres.repos.find((r) => r.repo_id === ajouts[0]).branch, 'dev', 'la branche fouillée est gardée');
    assert.equal(await page.locator(`#agentList .agent-depots[data-id="${a.id}"]`).evaluate((d) => d.open), true, 'le détail reste ouvert');
    assert.equal((await app.api('POST', `/api/agents/${a.id}/repos/${ajouts[0]}/remettre`)).status, 404, 'déjà remis');
    // Sans la session de cartographie, on ne sait pas ce qui a été écarté : rien n'est affirmé.
    app.db.prepare('UPDATE agent_knowledge SET task_id = NULL WHERE agent_id = ?').run(a.id);
    assert.deepEqual((await lire()).repos_ecartes, []);
  });

  test('un agent en préparation a sa carte, qui mène à sa session', async () => {
    const jobs = require('../src/jobs'); // eslint-disable-line global-require
    const carto = (await app.api('GET', '/api/agents')).body.find((x) => x.builtin_key === 'cartographer');
    const id = Number(app.db.prepare(`INSERT INTO task (repo_id, branch, kind, prompt, status, agent_id, agent_question, agent_domain_name, created_at, updated_at)
      VALUES (?, '', 'explore', 'p', 'new', ?, 'les paiements', 'Paiements', '2026-01-01', '2026-01-01')`).run(idApi, carto.id).lastInsertRowid);
    assert.deepEqual((await app.api('GET', '/api/agents/domain/en-cours')).body, [], 'sans job, rien ne se prépare');
    const vrai = jobs.jobEnCoursPour;
    jobs.jobEnCoursPour = (x) => (Number(x) === id ? { enFile: true } : vrai(x));
    try {
      await allerAgents();
      const carte = page.locator(`#agentList [data-carto="${id}"]`);
      await carte.waitFor();
      assert.match(await carte.innerText(), /Paiements[\s\S]*en file[\s\S]*les paiements/);
      assert.equal(await carte.locator('[data-go-session]').getAttribute('data-go-session'), String(id));
    } finally {
      jobs.jobEnCoursPour = vrai;
      app.db.prepare('DELETE FROM task WHERE id = ?').run(id);
    }
  });

  /* DEUX ONGLETS : six connexions par adresse, tous onglets confondus. Les lectures lentes n'en prennent que trois. */
  test('deux onglets : trois appels lents au plus à la fois, et « Coder » ne lit les vérificateurs qu’une fois', async () => {
    const ctx = page.context();
    const autre = await ctx.newPage();
    await autre.goto(app.base);
    await autre.waitForFunction(() => typeof api === 'function' && document.readyState === 'complete');
    let enVol = 0; let max = 0; let total = 0; const attente = [];
    await ctx.route('**/api/me', async (route) => {
      total += 1; enVol += 1; max = Math.max(max, enVol);
      await new Promise((r) => { attente.push(r); });
      enVol -= 1;
      await route.fulfill({ json: {} });
    });
    const lancer = (p) => p.evaluate(() => { window.lents = Promise.all([1, 2, 3, 4].map(() => api('/me'))); });
    try {
      await lancer(page); await lancer(autre);
      await attendreServeur(async () => attente.length === 3, 'trois appels lents partis');
      let lectures = 0;
      const compter = (r) => { if (/\/api\/verifiers$/.test(r.url())) lectures += 1; };
      await allerAgents();
      page.on('request', compter);
      await page.locator('#agentList .agent-card', { hasText: 'Plus tard' }).first().locator('.btn-agent-code').click();
      await page.waitForSelector('#taskModal:not([hidden])');
      page.off('request', compter);
      assert.equal(lectures, 1);
      await page.evaluate(() => closeTaskModal());
      await attendreServeur(async () => { while (attente.length) attente.shift()(); return total >= 8 && enVol === 0; }, 'tous sont passés');
      await Promise.all([page, autre].map((p) => p.evaluate(() => window.lents)));
      assert.equal(max, 3);
    } finally {
      while (attente.length) attente.shift()();
      await ctx.unroute('**/api/me');
      await autre.close();
    }
  });

  /* UNE BRANCHE, TAPÉE UNE FOIS : posée là où elle existe, le reste inchangé et nommé — la vraie route, une forge simulée. */
  test('la même branche se pose sur les dépôts cochés qui l’ont, dans les deux fenêtres', async () => {
    const forge = require('../src/forge'); // eslint-disable-line global-require
    const vrai = forge.clientFor;
    const demandes = [];
    forge.clientFor = (repo) => ({ ...vrai(repo), getRef: async (cfg, projet, genre, nom) => {
      demandes.push(projet);
      if (projet === 'groupe/ecarte-un') throw new Error('réseau');
      return projet === 'groupe/api-core' && nom === 'release/9' ? { name: nom } : null;
    } });
    try {
      await allerAgents();
      await page.locator('#btnNewDomainAgent').click();
      await page.waitForSelector('#domainModal:not([hidden])');
      const bloc = page.locator('[data-branche-commune="domainRepos"]');
      const idUn = app.db.prepare("SELECT id FROM repo WHERE project = 'groupe/ecarte-un'").get().id;
      for (const id of [idApi, idFront, idUn]) await page.locator(`#domainRepos .dom-repo[value="${id}"]`).click();
      await bloc.locator('.bc-nom').fill('release/9');
      await bloc.locator('.bc-nom').press('Enter');
      await bloc.locator('.bc-bilan').waitFor();
      assert.equal(await page.locator('#domainModal').isVisible(), true, 'Entrée n’envoie pas le formulaire');
      const branche = (liste, cls, id) => page.locator(`#${liste} .agent-repo-row[data-repo="${id}"] .${cls}`).inputValue();
      assert.equal(await branche('domainRepos', 'dom-branch', idApi), 'release/9');
      assert.equal(await branche('domainRepos', 'cb-search', idApi), 'release/9');
      assert.equal(await branche('domainRepos', 'dom-branch', idFront), '');
      assert.match(await bloc.locator('.bc-bilan').innerText(), /1 dépôt sur 3.*N'existe pas dans : groupe\/webapp-front.*injoignable : groupe\/ecarte-un/s);
      assert.deepEqual(demandes.sort(), ['groupe/api-core', 'groupe/ecarte-un', 'groupe/webapp-front'], 'seuls les cochés sont lus');
      await page.locator('#domainCancel').click();

      // L'éditeur : posée puis enregistrée.
      const a = (await app.api('GET', '/api/agents')).body.find((x) => x.name === 'Plus tard');
      await page.locator(`#agentList .agent-card[data-id="${a.id}"] .btn-agent-edit`).click();
      await page.waitForSelector('#agentModal:not([hidden])');
      const ed = page.locator('[data-branche-commune="agentRepos"]');
      await ed.locator('.bc-nom').fill('release/9');
      await ed.locator('.bc-poser').click();
      await ed.locator('.bc-bilan').waitFor();
      await page.locator('#agentSave').click();
      await page.waitForSelector('#agentModal', { state: 'hidden' });
      const apres = (await app.api('GET', `/api/agents/${a.id}`)).body;
      assert.equal(apres.repos.find((r) => r.repo_id === idApi).branch, 'release/9');
      assert.equal(apres.repos.find((r) => r.repo_id === idUn).branch, 'dev', 'non vérifié : inchangé');
      assert.equal((await app.api('POST', '/api/git/branche-presente', { repo_ids: [idApi] })).status, 400);
    } finally { forge.clientFor = vrai; }
  });

  /* EN SKILL : on voit ce qui part, on règle le nom et la description, et l'archive est exactement l'aperçu. */
  test('« Exporter en skill » : aperçu, notes d’équipe dehors par défaut, secret signalé, archive fidèle', async () => {
    const a = (await app.api('POST', '/api/agents/domain', { later: true, name: 'Skill : paiement', subject: 'le paiement : "où" et comment', repos: [{ repo_id: idApi }] })).body;
    const jeton = `glpat-${'a1B2'.repeat(6)}`;
    await app.api('PUT', `/api/agents/${a.id}/knowledge`, { content: `# Paiement\n\n> Exploration du 12/09/2026 22:49:30 · amady/mergerie (main)\n\n---\n\n## Périmètre\nTout le paiement, vu par Mergerie.\n\n## Configuration\nJeton : ${jeton}\n\n## Notes de l'équipe\nDemander à Zoé.\n` });
    const sha = 'a'.repeat(40);
    app.db.prepare('UPDATE agent_knowledge SET repos_json = ?, workflows_json = ? WHERE agent_id = ?').run(
      JSON.stringify([{ repo_id: idApi, project: 'groupe/api-core', role: 'API | cœur !`id`', sha, paths: ["src/l'app.js"], unverified: [] }]),
      JSON.stringify({ workflows: [{ id: 'w', nom: 'Payer', but: 'Mergerie suit le paiement', etapes: [{ id: 'e1', titre: 'Clic "Payer"', type: 'action', preuves: [] }, { id: 'e2', titre: 'Payé ?', type: 'decision', preuves: [] }], transitions: [{ de: 'e1', vers: 'e2', async: true }] }] }), a.id);
    await allerAgents();
    await page.locator(`#agentList .agent-card[data-id="${a.id}"] .btn-agent-knowledge`).click();
    await page.locator('#knowledgeExportSkill').click();
    await page.waitForSelector('#skillModal:not([hidden])');
    assert.equal(await page.locator('#skillName').inputValue(), 'skill-paiement');
    assert.match(await page.locator('#skillDescription').inputValue(), /le paiement.*groupe\/api-core/);
    // Chaque case dit au survol à quoi elle sert.
    assert.match(await page.locator('#skillNotesRow').getAttribute('title'), /écrit à la main.*ne part pas/);
    assert.match(await page.locator('#skillWorkflowsRow').getAttribute('title'), /workflows\.md/);
    const apercu = () => page.locator('#skillPreview').textContent();
    const md = await apercu();
    assert.match(md, /^---\nname: skill-paiement\ndescription: ".*\\"où\\".*"\n---\n/);
    assert.ok(md.includes(`git log --oneline ${sha}..HEAD -- 'src/l'\\''app.js'`));
    assert.ok(md.includes('| groupe/api-core | API \\| cœur `id` |'));
    assert.ok(!md.includes('!`'), 'aucune commande lancée au chargement du skill');
    assert.match(await page.locator('#skillAlerts').innerText(), /knowledge\.md:\d+.*gitlab/);
    assert.ok(!(await page.locator('#skillAlerts').innerText()).includes(jeton), 'le secret n’est pas répété en clair');

    await page.locator('#skillFiles button', { hasText: 'knowledge.md' }).click();
    assert.doesNotMatch(await apercu(), /Zoé/);
    await page.locator('#skillNotes').click();
    await page.waitForFunction(() => /Zoé/.test(document.querySelector('#skillPreview').textContent));
    await page.locator('#skillNotes').click();
    await page.waitForFunction(() => !/Zoé/.test(document.querySelector('#skillPreview').textContent));
    await page.locator('#skillFiles button', { hasText: 'workflows.md' }).click();
    assert.match(await apercu(), /n1\["Clic 'Payer'"\][\s\S]*n2\{"Payé \?"\}[\s\S]*n1 -\.-> n2/);

    const parti = (await app.api('POST', `/api/agents/${a.id}/knowledge/1/skill/preview`, {})).body;
    assert.doesNotMatch(JSON.stringify(parti), /mergerie/i, 'le skill ne nomme jamais l’application');
    assert.doesNotMatch(JSON.stringify(parti), /\d{2}\/\d{2}\/\d{4}|\d{4}-\d{2}-\d{2}/, 'aucune date');
    assert.ok(await page.locator('#skillMentions').isHidden());

    assert.ok(await page.locator('#skillCoupe').isHidden());
    const fichier = app.db.prepare('SELECT md_path FROM agent_knowledge WHERE agent_id = ?').get(a.id).md_path;
    fs.appendFileSync(fichier, '\n```\n# x\n```\n## Suite\nperdue\n');
    await page.locator('#skillWorkflows').click();
    await page.waitForSelector('#skillCoupe:not([hidden])');
    await page.locator('#skillWorkflows').click();

    // Un nom vide se dit, et rien ne part.
    await page.locator('#skillName').fill('!!');
    await page.waitForSelector('#skillErr:not([hidden])');
    assert.equal(await page.locator('#skillDownload').isDisabled(), true);
    await page.locator('#skillName').fill('Paiement maison');
    await page.waitForFunction(() => !document.querySelector('#skillDownload').disabled);

    // Un secret : il faut confirmer.
    await page.locator('#skillDownload').click();
    const [dl] = await Promise.all([page.waitForEvent('download'), page.locator('.modal:not([hidden]) button', { hasText: 'Télécharger quand même' }).click()]);
    assert.equal(dl.suggestedFilename(), 'paiement-maison.zip');
    const zip = path.join(app.dataDir, 'skill.zip');
    await dl.saveAs(zip);
    const buf = fs.readFileSync(zip);
    const noms = []; for (let o = 0; buf.readUInt32LE(o) === 0x04034b50;) { const n = buf.readUInt16LE(o + 26); noms.push(buf.slice(o + 30, o + 30 + n).toString()); o += 30 + n + buf.readUInt16LE(o + 28) + buf.readUInt32LE(o + 18); }
    assert.deepEqual(noms, ['paiement-maison/SKILL.md', 'paiement-maison/references/knowledge.md', 'paiement-maison/references/workflows.md']);
    await page.waitForSelector('#skillModal', { state: 'hidden' });

    // Une version à valider ne s'exporte pas.
    app.db.prepare("UPDATE agent_knowledge SET status = 'pending' WHERE agent_id = ?").run(a.id);
    assert.equal((await app.api('POST', `/api/agents/${a.id}/knowledge/1/skill`, {})).status, 400);
    await page.locator('#knowledgeClose').click();
    await app.api('DELETE', `/api/agents/${a.id}`);
  });

  /* UN SUJET MODIFIÉ SE RECARTOGRAPHIE POUR DE BON : l'ancienne carte partait « à vérifier plutôt qu'à refaire », dans les
     seuls dépôts gardés pour l'ancien sujet. Et la carte de l'agent quitte « en cours » même si un autre job tourne. */
  test('sujet modifié : la mise à jour porte le nouveau, refouille les écartés, et la carte se rafraîchit seule', async () => {
    const lire = async (id) => (await app.api('GET', `/api/agents/${id}`)).body;
    const { id } = (await app.api('POST', '/api/agents/domain', { later: true, name: 'Sujet mouvant', subject: 'ancien sujet précis', repos: [{ repo_id: idApi }, { repo_id: idFront }] })).body;
    await app.api('POST', `/api/agents/${id}/knowledge/refresh`);
    await attendreServeur(async () => (await lire(id)).knowledge, 'première carte');
    await waitForJobs(app.api, { timeout: 120000 });
    // La première carte n'aurait gardé qu'un dépôt sur les deux.
    app.db.prepare('DELETE FROM agent_repo WHERE agent_id = ? AND repo_id = ?').run(id, idFront);
    assert.deepEqual((await lire(id)).repos_ecartes.map((r) => r.repo_id), [idFront]);

    // Même sujet : une mise à jour ordinaire, dans le seul dépôt gardé.
    const meme = (await app.api('POST', `/api/agents/${id}/knowledge/refresh`)).body;
    assert.equal(meme.nouveau_sujet, false);
    assert.deepEqual((await app.api('GET', `/api/tasks/${meme.task.id}`)).body.task.targets.map((x) => x.repo_id), [idApi]);
    await attendreServeur(async () => ((await lire(id)).knowledge || {}).pending_version === 2, 'version 2 en attente');
    await waitForJobs(app.api, { timeout: 120000 });

    // Le sujet change dans l'éditeur, puis « Mettre à jour » — pendant qu'un autre job occupe la file.
    await allerAgents();
    const carte = page.locator(`#agentList .agent-card[data-id="${id}"]`);
    await carte.locator('.btn-agent-edit').click();
    await page.waitForSelector('#agentModal:not([hidden])');
    await page.locator('#agentSubject').fill('nouveau sujet tout autre');
    await page.locator('#agentSave').click();
    await page.waitForSelector('#agentModal', { state: 'hidden' });
    assert.equal(agentknowledge.sujetPrecedent(await lire(id)), 'ancien sujet précis');
    await page.route('**/api/status', async (route) => {
      const r = await route.fetch(); const s = await r.json();
      if (!s.running) Object.assign(s, { job: { id: 999999, kind: 'review', status: 'running', total: 1, done_count: 0 }, targets: { mrs: [], tasks: [], locals: [], questions: [], verifying: [], probing: [] } });
      await route.fulfill({ response: r, json: { ...s, running: true } });
    });
    const [rep] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith(`/agents/${id}/knowledge/refresh`)), carte.locator('.btn-agent-refresh').click()]);
    const maj = await rep.json();
    assert.equal(maj.nouveau_sujet, true);
    const vue = app.db.prepare('SELECT prompt, agent_question FROM task WHERE id = ?').get(maj.task.id);
    assert.equal(vue.agent_question, 'nouveau sujet tout autre');
    assert.match(vue.prompt, /nouveau sujet tout autre/);
    assert.doesNotMatch(vue.prompt, /ancien sujet/);
    assert.deepEqual((await app.api('GET', `/api/tasks/${maj.task.id}`)).body.task.targets.map((x) => x.repo_id).sort(), [idApi, idFront].sort());
    await attendreServeur(async () => (await lire(id)).knowledge.pending_version === 3, 'version 3 en attente');
    // Sans recharger la page, et sans que la file soit vide.
    await page.waitForFunction(([a, t]) => {
      const b = document.querySelector(`#agentList:not(.en-relecture) .agent-card[data-id="${a}"] .badge-statut`);
      return b && b.dataset.goSession === String(t) && b.classList.contains('st-done');
    }, [id, maj.task.id], { timeout: 60000 });
    await page.unroute('**/api/status');
    await waitForJobs(app.api, { timeout: 120000 });

    // Validée : l'agent prend les dépôts de la nouvelle carte, et son sujet n'est plus « changé ».
    assert.equal((await app.api('POST', `/api/agents/${id}/knowledge/3/activate`)).status, 200);
    const fin = await lire(id);
    assert.deepEqual(fin.repos.map((r) => r.repo_id).sort(), [idApi, idFront].sort());
    assert.equal(agentknowledge.sujetPrecedent(fin), null);
    await app.api('DELETE', `/api/agents/${id}`);
  });

  test('sujet modifié : ce que reçoit le cartographe annonce l’ancienne carte comme celle d’un autre sujet', async () => {
    // eslint-disable-next-line global-require
    const { ecrireEntrees, blocEntrees } = require('../src/agent/profile/apres');
    // eslint-disable-next-line global-require
    const { systemPromptFor } = require('../src/agent/profile/prompt');
    const { id } = (await app.api('POST', '/api/agents/domain', { later: true, name: 'Consigne', subject: 'sujet initial', repos: [{ repo_id: idApi }] })).body;
    const { task: t1 } = (await app.api('POST', `/api/agents/${id}/knowledge/refresh`)).body;
    await waitForJobs(app.api, { timeout: 120000 });
    await app.api('PUT', `/api/agents/${id}`, { knowledge_prompt: 'sujet suivant' });
    const agent = (await app.api('GET', `/api/agents/${id}`)).body;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'entrees-'));
    const task = app.db.prepare('SELECT * FROM task WHERE id = ?').get(t1.id);
    // Comme après un redémarrage (rien en mémoire), puis avec le contexte préparé.
    for (const preparer of [false, true]) {
      if (preparer) await agentknowledge.preparerRefresh(agent);
      const entrees = await ecrireEntrees(task, root, [{ repo_id: idApi, project: 'groupe/api-core' }]);
      const bloc = blocEntrees(task, entrees);
      assert.match(bloc, /AUTRE sujet \(« sujet initial »\)/);
      assert.doesNotMatch(bloc, /plutôt qu'à refaire|gaps\.md|commits\.md|EN PREMIER/);
    }
    const contenu = agentknowledge.indexFor(agent);
    assert.ok(contenu);
    assert.ok(!systemPromptFor(task, agent).includes(contenu), 'l’index de l’ancienne carte ne guide pas le cartographe');
    // Une question posée à l'agent garde, elle, sa connaissance.
    const question = { ...task, prompt: 'où est-ce géré ?' };
    assert.ok(systemPromptFor(question, agent).includes(contenu));
    assert.match(blocEntrees(question, await ecrireEntrees(question, root, [{ repo_id: idApi, project: 'groupe/api-core' }])), /EN PREMIER/);
    fs.rmSync(root, { recursive: true, force: true });
    await app.api('DELETE', `/api/agents/${id}`);
  });

  /* L'ÂGE SUIT LA BRANCHE CHOISIE : une carte faite sur `dev` vieillit avec `dev`, pas avec la branche par défaut. */
  test('l’âge et les commits d’une mise à jour se comptent sur la branche choisie du dépôt', async () => {
    const r = makeRemoteRepo(path.join(app.dataDir, 'r-age'));
    const travail = fs.mkdtempSync(path.join(os.tmpdir(), 'age-'));
    git(app.dataDir, ['clone', '-q', r.url, travail]);
    const g = (...a) => git(travail, ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a]);
    const defaut = String(g('rev-parse', '--abbrev-ref', 'HEAD')).trim();
    const pousser = (branche, n) => {
      for (let i = 0; i < n; i += 1) g('commit', '-q', '--allow-empty', '-m', `${branche} ${i}`);
      g('push', '-q', 'origin', `HEAD:${branche}`);
    };
    g('checkout', '-q', '-b', 'dev'); pousser('dev', 1);
    const sha = String(g('rev-parse', 'HEAD')).trim();
    const repoId = (await app.api('POST', '/api/repos', { url: r.url, project: 'groupe/age' })).body.id;
    const { id } = (await app.api('POST', '/api/agents/domain', { later: true, name: 'Âge', subject: 'âge', repos: [{ repo_id: repoId, branch: 'dev' }] })).body;
    app.db.prepare("INSERT INTO agent_knowledge (agent_id, version, md_path, repos_json, status, created_at) VALUES (?, 1, '', ?, 'active', '2026-01-01')")
      .run(id, JSON.stringify([{ repo_id: repoId, project: 'groupe/age', sha, paths: [] }]));
    pousser('dev', 2);
    g('checkout', '-q', defaut); pousser(defaut, 5);
    const age = async () => (await app.api('GET', `/api/agents/${id}/age`)).body[0];
    const a = await age();
    assert.equal(a.commits, 2, JSON.stringify(a));
    assert.ok(a.list.every((c) => c.subject.startsWith('dev')));
    await agentknowledge.preparerRefresh((await app.api('GET', `/api/agents/${id}`)).body);
    assert.equal(agentknowledge.prendreContexteRefresh(id).commits[0].lines.length, 2);
    // Changer la branche dans l'agent recompte aussitôt, sans attendre l'heure de cache.
    await app.api('PUT', `/api/agents/${id}`, { repos: [{ repo_id: repoId, branch: '', role: 'readonly' }] });
    assert.equal((await age()).commits, 5);
    // Une branche supprimée de la forge : la branche par défaut.
    await app.api('PUT', `/api/agents/${id}`, { repos: [{ repo_id: repoId, branch: 'dev', role: 'readonly' }] });
    g('push', '-q', 'origin', ':dev');
    agentknowledge.viderCacheAge(id);
    assert.equal((await age()).commits, 5);
    // Un « sha » venu d'ailleurs n'est jamais une option de git.
    const piege = path.join(app.dataDir, 'piege');
    app.db.prepare('UPDATE agent_knowledge SET repos_json = ? WHERE agent_id = ?')
      .run(JSON.stringify([{ repo_id: repoId, project: 'groupe/age', sha: `--output=${piege}`, paths: [] }]), id);
    agentknowledge.viderCacheAge(id);
    assert.equal((await age()).commits, null);
    await agentknowledge.preparerRefresh((await app.api('GET', `/api/agents/${id}`)).body);
    assert.deepEqual(agentknowledge.prendreContexteRefresh(id).commits, []);
    assert.deepEqual(fs.readdirSync(app.dataDir).filter((f) => f.startsWith('piege')), []);
    await app.api('DELETE', `/api/agents/${id}`); await app.api('DELETE', `/api/repos/${repoId}`);
    fs.rmSync(travail, { recursive: true, force: true });
  });

  test('aucune erreur JavaScript pendant tout ce parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
