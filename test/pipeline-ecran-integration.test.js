'use strict';
/* LES PIPELINES AVEC LE RESTE DE L'APPLICATION, ET LEURS THÈMES (catalogue E-INT et E-THM de `pipeline/pipeline.md`).
 *
 * E-INT : la ligne d'un lancement dans le Cockpit et ses « à toi » dans la colonne existante, le badge
 * `pipeline · <nom>` d'une session née d'un pipeline, une question d'agent répondue dans Dev IA, la palette, la
 * fenêtre « Lancer… » réduite dans le dock, le retour sur Pipelines à la réouverture, le bouton « Guide » d'une
 * fiche d'aide (E-INT-09), « Lancer un pipeline… » depuis un ticket Jira (E-INT-10).
 * E-THM : les deux thèmes, les deux langues, l'état dit autrement que par la couleur, le contraste, le clavier,
 * la fenêtre étroite.
 *
 * Un vrai Codage en dry-run (vrai dépôt, agent de test) donne la session et la question d'agent ; le reste passe
 * par le vrai nœud Approbation et par `test.etape`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { ongletSessions } = require('./helpers/devia');
const { SAUT, monter, relire, noeud, fleches, attendreServeur } = require('./helpers/pipeline-ecran');
const { sonde } = require('./helpers/contraste');
const { lirePublic } = require('./helpers/front');
const DICO = require('../public/i18n/pipelines-ecran.js');

describe('Pipelines — avec le reste de l’application, thèmes et langues', { skip: SAUT }, () => {
  let e; let page; let outil; let repo; let question; let classique; let decor;
  const approb = (cle, col, extra) => noeud(cle, 'approbation', col, { texte: `Continuer après ${cle} ?` }, extra);
  const texte = (t) => ({ type: 'text', text: t });

  before(async () => {
    e = await monter({ ouvrir: false });
    ({ page, outil } = e);
    repo = await e.depot('grp/pl-int');
    await e.app.configure({ jira_url: e.app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jt', jira_watch_minutes: '0' });
    e.app.state.jiraIssues['PROJ-90'] = {
      key: 'PROJ-90',
      fields: {
        summary: 'Export CSV des factures', status: { name: 'À faire', statusCategory: { key: 'new' } }, issuetype: { name: 'Story' },
        assignee: { accountId: 'me-test', displayName: 'Moi' },
        description: { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [texte('Exporter les factures en CSV.')] }] },
        comment: { comments: [] },
      },
    };
    // Un vrai Codage qui pose une question : la session née d'un pipeline (E-INT-03) et son « à toi » (E-INT-05).
    const p = await e.creer('Codage avec question', [noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un endpoint /health', push: true, mr: 'non', questions: true })],
      fleches(['depart', 'fait', 'codage']), [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }]);
    const run = await e.lancer(p.uid, { depots: [{ repo_id: repo.id, base: 'main', head: 'ai/pl-int-question' }] });
    await e.attendreRun(run.id, (x) => x.etat === 'a_toi' && x.a_toi.some((a) => a.code === 'question'), 'l’agent pose sa question', 120000);
    const task = e.app.db.prepare('SELECT id FROM task WHERE pipeline_run_id = ?').get(run.id);
    question = { run: run.id, task: task.id, nom: p.name };
    // Une session classique, créée à la main : elle ne doit rien porter des pipelines (E-INT-04).
    const c = await e.app.api('POST', '/api/tasks', { kind: 'code', prompt: 'Session classique', label: 'Classique', targets: [{ repo_id: repo.id, branch: 'ai/classique' }] });
    assert.equal(c.status, 200, JSON.stringify(c.body));
    classique = c.body.id;
    await page.goto(e.app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
    await page.waitForFunction(() => PL.charge);
  });
  after(async () => { if (e) await e.fermer(); });

  const sousOnglet = async (vue) => { await page.locator('nav button[data-tab="task"]').click(); await page.locator(`#tab-task .subnav [data-vue="${vue}"]`).click(); await page.locator(`#tab-task.vue-${vue}`).waitFor(); };
  /* Le Cockpit se relit seul toutes les 3 s ; les lancements ouverts, eux, lui viennent de l'écran Pipelines. */
  const relireCockpit = () => page.evaluate(async () => { await plChargerOuverts(); await loadCockpit(); });
  const ouvrirLancement = async (id) => { await page.evaluate((x) => plOuvrirLancement(x), id); await page.locator(`#plLancement[data-run="${id}"]`).waitFor(); };

  test('E-INT-05 répondre à une question d’agent dans Dev IA : l’écran du lancement repart sans action de plus', async () => {
    await ouvrirLancement(question.run);
    await page.locator('#plLancement[data-etat="a_toi"] .pl-bandeau[data-code="question"]').waitFor();
    // La réponse part par la route HABITUELLE de la session — celle du formulaire de sa carte dans Dev IA.
    const cible = (await e.app.api('GET', `/api/tasks/${question.task}`)).body.task.targets[0];
    const reponses = Object.fromEntries((cible.questions || []).map((q) => [q.id, 'Réponse donnée dans Dev IA']));
    assert.ok(Object.keys(reponses).length >= 1);
    const r = await e.app.api('POST', `/api/tasks/${question.task}/targets/${cible.id}/answer`, { answers: reponses });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    // Rien n'est demandé à l'écran : il se relit, le bandeau part, le lancement va au bout.
    await page.locator('#plLancement .pl-bandeau[data-code="question"]').waitFor({ state: 'detached', timeout: 120000 });
    await e.attendreRun(question.run, (x) => x.etat === 'termine', 'le lancement se termine', 120000);
    await page.locator(`#plLancement[data-run="${question.run}"][data-etat="termine"]`).waitFor({ timeout: 60000 });
  });

  test('E-INT-03 E-INT-04 la carte d’une session née d’un pipeline porte le badge `pipeline · <nom>` qui ramène au lancement ; une session classique n’en porte aucun', async () => {
    const origines = (await e.app.api('GET', '/api/pipeline-origins')).body.sessions;
    assert.equal(origines[question.task].run_id, question.run);
    assert.equal(origines[classique], undefined);
    await page.evaluate(() => plChargerOrigines());
    await page.locator('nav button[data-tab="task"]').click();
    await ongletSessions(page, 'code');
    const carte = (id) => page.locator(`#taskList .task-row[data-task="${id}"]`);
    await carte(question.task).locator('.pl-badge-session').waitFor();
    assert.equal((await carte(question.task).locator('.pl-badge-session').innerText()).trim(), `pipeline · ${question.nom}`);
    // E-INT-04
    await carte(classique).waitFor();
    assert.equal(await carte(classique).locator('.pl-badge-session').count(), 0);
    assert.equal(await page.locator('#taskList .pl-badge-session').count(), 1);
    // Le badge ramène au lancement.
    await carte(question.task).locator('.pl-badge-session').click();
    await page.locator(`#plLancement[data-run="${question.run}"]`).waitFor();
    assert.equal(await page.locator('#tab-task.active.vue-pipelines').count(), 1);
  });

  test('E-INT-01 le Cockpit pendant un lancement : une ligne pour le lancement ; les lignes de session inchangées', async () => {
    await sousOnglet('cockpit');
    await page.locator(`#cockpitBox .cockpit-item[data-cockpit-task="${classique}"]`).waitFor();
    await relireCockpit();
    // Sans aucun lancement ouvert : rien des pipelines dans le Cockpit.
    assert.equal(await page.locator('#cockpitBox [data-cockpit-sec="pipelines"]').count(), 0);
    assert.equal(await page.locator('#cockpitBox .pl-atoi').count(), 0);
    const lignes = () => page.$$eval('#cockpitBox .cockpit-item', (ls) => ls.map((l) => `${l.dataset.cockpitTask}|${l.className}|${l.querySelector('.cockpit-titre').textContent}`).sort());
    const avant = await lignes();
    assert.ok(avant.length >= 2);

    const p = outil.creer([['i1a']], [['depart', 'fait', 'i1a']], { nom: 'Vu du cockpit' });
    outil.poser('i1a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relireCockpit();
    const ligne = page.locator(`#cockpitBox [data-cockpit-sec="pipelines"] .pl-run[data-run="${run}"]`);
    await ligne.waitFor();
    assert.equal(await ligne.getAttribute('data-etat'), 'en_cours');
    assert.equal(await ligne.getAttribute('data-uid'), p.uid);
    assert.deepEqual(await ligne.locator('.pl-n[data-cle]').evaluateAll((ns) => ns.map((n) => n.dataset.cle)), ['depart', 'i1a']);
    assert.deepEqual(await lignes(), avant, 'les lignes de session sont celles d’avant');
    await e.arreter(run);
    await relireCockpit();
    await page.locator('#cockpitBox [data-cockpit-sec="pipelines"]').waitFor({ state: 'detached' });
  });

  test('E-INT-02 le Cockpit : un « à toi » de pipeline rejoint la colonne « à toi », avec sa réponse', async () => {
    const p = await e.creer('Accord au cockpit', [approb('i2a', 1), approb('i2b', 2)], fleches(['depart', 'fait', 'i2a'], ['i2a', 'continuer', 'i2b']));
    const run = (await e.lancer(p.uid)).id;
    await sousOnglet('cockpit');
    await relireCockpit();
    const carte = (cle) => page.locator(`#cockpitBox [data-cockpit-sec="a_toi"] .pl-atoi[data-run="${run}"][data-cle="${cle}"]`);
    await carte('i2a').waitFor();
    await carte('i2a').locator('[data-action="pl-continuer"]').click();
    await carte('i2a').waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => x.passages.some((q) => q.cle === 'i2b'), 'le lancement repart');
    assert.equal(v.passages.find((q) => q.cle === 'i2a').issue, 'continuer');
    // Le « à toi » suivant prend sa place, dans la même colonne.
    await carte('i2b').waitFor();
    await e.arreter(run);
  });

  test('E-INT-06 la palette de commandes : « Pipelines » et le nom d’un pipeline y mènent', async () => {
    const p = await e.creer('Depuis la palette', [approb('i6a', 1)], fleches(['depart', 'fait', 'i6a']));
    await page.evaluate(() => plCharger());
    await page.locator('nav button[data-tab="review"]').click();
    const choisir = async (frappe, libelle) => {
      await page.locator('#paletteTrigger').click();
      await page.locator('#paletteInput').fill(frappe);
      const entree = page.locator('#paletteList .palette-item', { hasText: libelle }).first();
      await entree.waitFor();
      await entree.click();
    };
    await choisir('Pipelines', 'Aller à : Pipelines');
    await page.locator('#tab-task.active.vue-pipelines').waitFor();
    await page.locator('nav button[data-tab="review"]').click();
    // Le nom d'un pipeline : Pipelines, et sa fenêtre « Lancer… ».
    await choisir('Depuis la palette', 'Pipeline : Depuis la palette');
    await page.locator('#tab-task.active.vue-pipelines').waitFor();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    assert.equal(await page.evaluate(() => PL_LAN.uid), p.uid);
    await page.locator('#plLancerModal .pl-fen-pied [data-action="pl-lan-fermer"]').click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
  });

  test('E-INT-07 réduire la fenêtre « Lancer… » dans le dock, y revenir : champs et ajustements retrouvés', async () => {
    const p = await e.creer('À réduire', [approb('i7a', 1), approb('i7b', 2)], fleches(['depart', 'fait', 'i7a'], ['i7a', 'continuer', 'i7b']),
      [{ cle: 'consigne', type: 'texte', libelle: 'Consigne', obligatoire: false }]);
    await sousOnglet('pipelines');
    await relire(page);
    await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"] [data-action="pl-lancer"]`).click();
    await page.locator('#plLancerCanevas .pl-noeud[data-cle="i7b"]').waitFor();
    await page.locator('#plLancerForm .pl-f-texte').fill('Séparateur point-virgule, UTF-8.');
    await page.locator('#plLancerCanevas .pl-noeud[data-cle="i7b"]').click();
    await page.waitForFunction(() => !!document.querySelector('#plLancerCanevas [data-commun="inactif"]:not(:disabled)'));
    await page.locator('#plLancerCanevas [data-commun="inactif"]').check();
    await page.locator('#plLancerAjustements .pl-ajustement[data-cle="i7b"]').waitFor();
    await page.locator('#plLancerModal .modal-reduire').click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    // Réduite, on va voir ailleurs — puis on la reprend depuis le dock.
    await page.locator('nav button[data-tab="review"]').click();
    await page.locator('#modalDock [data-dock-open="plLancerModal"]').click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    assert.equal(await page.locator('#plLancerForm .pl-f-texte').inputValue(), 'Séparateur point-virgule, UTF-8.');
    assert.equal(await page.locator('#plLancerAjustements .pl-ajustement[data-cle="i7b"]').count(), 1);
    assert.equal(await page.locator('#plLancerCanevas .pl-noeud[data-cle="i7b"][data-ajuste]').count(), 1);
    assert.equal(await page.locator('#tab-task.active').count(), 1, 'la fenêtre ramène à l’onglet d’où elle était partie');
    await page.locator('#plLancerModal .pl-fen-pied [data-action="pl-lan-fermer"]').click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
  });

  test('E-INT-08 rouvrir l’application : elle revient sur Pipelines si on l’y avait laissée', async () => {
    await sousOnglet('pipelines');
    await page.reload();
    await page.locator('#tab-task.active.vue-pipelines').waitFor();
    await page.locator('#plListe .pl-pl').first().waitFor();
    assert.equal(await page.locator('#tab-task .subnav [data-vue="pipelines"].active').count(), 1);
    assert.equal(await page.locator('#plListe').isVisible(), true);
  });

  test('E-INT-09 le bouton « Guide » d’une fiche d’aide ouvre la rubrique du guide, dans la langue courante', async () => {
    const p = (await e.pipelines())[0];
    await relire(page);
    await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"] [data-action="pl-modifier"]`).click();
    await page.locator('#plEditeurCorps .pl-aide-bouton').first().waitFor();
    // Le nouvel onglet n'est pas réellement ouvert : on relève ce que l'écran demande d'ouvrir.
    await page.evaluate(() => { window.ouverts = []; window.open = (...a) => { window.ouverts.push(a); return null; }; });
    const types = (await e.app.api('GET', '/api/pipeline-node-types')).body.types;
    const codage = types.find((t) => t.type === 'codage');
    await page.locator('#plEditeurCorps .pl-palette-el', { hasText: 'Codage' }).first().locator('.pl-aide-bouton').click();
    await page.locator('#plEditeurCorps [data-aide-guide]').click();
    const [url, cible, options] = (await page.evaluate(() => window.ouverts))[0];
    assert.equal(url, `https://github.com/debugall/mergerie/blob/main/docs/guide.fr.md#pipelines-${codage.aide.guide}`);
    assert.equal(cible, '_blank');
    assert.match(options, /noopener/);
    // L'ancre existe dans les deux guides.
    const fs = require('node:fs');
    const path = require('node:path');
    for (const langue of ['fr', 'en']) assert.ok(fs.readFileSync(path.join(__dirname, '..', 'docs', `guide.${langue}.md`), 'utf8').includes(`id="pipelines-${codage.aide.guide}"`), `ancre dans guide.${langue}.md`);
    await page.keyboard.press('Escape');
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  });

  test('E-INT-10 Jira : « Lancer un pipeline… » sur un ticket — proposé seulement s’il existe un pipeline à déclencheur Ticket ; un lancement part, on arrive sur Pipelines', async () => {
    const detail = async () => {
      await page.evaluate(() => ouvrirTicketJira('PROJ-90'));
      await page.locator('#tab-jira [data-jiracode="PROJ-90"]').waitFor();
    };
    await detail();
    assert.equal(await page.locator('#tab-jira [data-action="pl-ticket-lancer"]').count(), 0, 'aucun pipeline à déclencheur Ticket : rien');

    const r = await e.app.api('POST', '/api/pipelines', { name: 'Ticket → accord', definition: { format: 1, formulaire: [],
      noeuds: [{ cle: 'depart', type: 'declencheur.ticket', nom: 'Ticket', col: 0, lig: 0, params: {} }, approb('i10a', 1)],
      fleches: fleches(['depart', 'fait', 'i10a']) } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    await page.evaluate(() => plCharger());
    await page.locator('nav button[data-tab="review"]').click();
    await detail();
    const bouton = page.locator('#tab-jira [data-action="pl-ticket-lancer"][data-key="PROJ-90"]');
    await bouton.waitFor();
    await bouton.click();
    await page.locator('#confirmModal:not([hidden]) .pl-ticket-pipeline').waitFor({ state: 'attached' });
    assert.equal(await page.locator('#confirmBody .pl-ticket-pipeline').inputValue(), r.body.uid);
    assert.equal(await page.locator('#confirmBody [data-combo="pl-ticket-pipeline"]').count(), 1, 'le choix du pipeline a son champ de recherche');
    await page.locator('#confirmOk').click();
    let runs;
    await attendreServeur(async () => { runs = (await e.app.api('GET', `/api/pipeline-runs?uid=${r.body.uid}`)).body; return runs.total === 1; }, 'un lancement est parti pour le ticket');
    const v = await e.lire(runs.runs[0].id);
    assert.equal(v.triggered_by, 'ticket');
    assert.equal(v.passages.find((q) => q.cle === 'depart').sorties.ticket.key, 'PROJ-90');
    await page.locator('#tab-task.active.vue-pipelines').waitFor();
    await page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${v.id}"]`).waitFor();
    await e.arreter(v.id);
  });

  test('E-INT-11 Jira avec PLUSIEURS pipelines à déclencheur Ticket : on choisit dans le champ à recherche ; un ticket déjà en cours est refusé, et l’écran le dit', async () => {
    const second = await e.app.api('POST', '/api/pipelines', { name: 'Ticket → second accord', definition: { format: 1, formulaire: [],
      noeuds: [{ cle: 'depart', type: 'declencheur.ticket', nom: 'Ticket', col: 0, lig: 0, params: {} }, approb('i11a', 1)],
      fleches: fleches(['depart', 'fait', 'i11a']) } });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const uid = second.body.uid;
    const nbRuns = async (u) => (await e.app.api('GET', `/api/pipeline-runs?uid=${u}`)).body.total;
    const premier = (await e.pipelines()).find((p) => p.name === 'Ticket → accord');
    const avantPremier = await nbRuns(premier.uid);
    await page.evaluate(() => plCharger({ force: true }));
    const lancerSurLeSecond = async () => {
      await page.locator('nav button[data-tab="review"]').click();
      await page.evaluate(() => ouvrirTicketJira('PROJ-90'));
      await page.locator('#tab-jira [data-action="pl-ticket-lancer"][data-key="PROJ-90"]').click();
      const champ = page.locator('#confirmModal:not([hidden]) #confirmBody [data-combo="pl-ticket-pipeline"]');
      await champ.click();
      await champ.fill('second');
      await page.locator(`#confirmBody .combo-opt[data-v="${uid}"]`).click();
      await page.waitForFunction((u) => document.querySelector('#confirmBody .pl-ticket-pipeline').value === u, uid);
      await page.locator('#confirmOk').click();
    };
    await lancerSurLeSecond();
    await attendreServeur(async () => (await nbRuns(uid)) === 1, 'un lancement est parti sur le pipeline choisi');
    assert.equal(await nbRuns(premier.uid), avantPremier, 'rien sur l’autre pipeline');
    await page.locator('#tab-task.active.vue-pipelines').waitFor();

    // Le même ticket, sur le même pipeline, alors que son lancement attend : refusé, et dit.
    await lancerSurLeSecond();
    await page.locator('#toasts .toast.err .toast-msg', { hasText: /déjà en cours/ }).first().waitFor();
    assert.equal(await nbRuns(uid), 1, 'aucun second lancement');
    const run = (await e.app.api('GET', `/api/pipeline-runs?uid=${uid}`)).body.runs[0].id;
    await e.arreter(run);
  });

  test('E-INT-12 cliquer la notification d’un lancement l’ouvre, depuis un autre onglet', async () => {
    const p = await e.creer('Notifié', [approb('i12a', 1)], fleches(['depart', 'fait', 'i12a']));
    const run = (await e.lancer(p.uid)).id;
    await page.locator('nav button[data-tab="review"]').click();
    const vue = await page.evaluate((id) => {
      window.notifVue = null;
      const pris = plNotifier({ type: 'pipeline_a_toi', run_id: id, pipeline: 'Notifié', noeud: 'i12a', raison: 'accord demandé' }, { pipeline_a_toi: true },
        (titre, corps, clic) => { window.notifVue = { titre, corps }; window.notifClic = clic; });
      const autre = plNotifier({ type: 'job_done' }, {}, () => {});
      return { pris, autre, ...window.notifVue };
    }, run);
    assert.equal(vue.pris, true);
    assert.equal(vue.autre, false, 'une notification d’un autre genre n’est pas la sienne');
    assert.match(vue.titre, /Notifié/);
    assert.equal(vue.corps, 'i12a : accord demandé');
    await page.evaluate(() => window.notifClic());
    await page.locator(`#tab-task.active.vue-pipelines #plLancement[data-run="${run}"]:not([hidden])`).waitFor();
    await e.arreter(run);
  });

  test('E-INT-13 « Ouvrir » le ticket d’un nœud depuis sa carte « à toi » : son détail dans Jira', async () => {
    const p = outil.creer([['i13a']], [['depart', 'fait', 'i13a']], { nom: 'Vers le ticket' });
    outil.poser('i13a', { etat: 'a_toi', raison: 'Relire le ticket', actions: ['passer'], lien: { genre: 'ticket', id: 'PROJ-90' } });
    const run = await outil.lancer(p.uid);
    await sousOnglet('pipelines');
    await page.evaluate(() => plAfficherListe());
    await relire(page);
    await page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"][data-cle="i13a"] [data-action="pl-ouvrir-lien"][data-genre="ticket"]`).click();
    await page.locator('#tab-jira.active [data-jiracode="PROJ-90"]').waitFor();
    await e.arreter(run);
    // Les tests de thème rechargent la page : elle doit revenir sur Pipelines, où on l'avait trouvée.
    await sousOnglet('pipelines');
  });

  /* ---------- Thèmes, langues, accessibilité ---------- */

  /* Le décor des écrans mesurés : un « à toi », un lancement en cours avec une boucle empruntée, des finis. */
  async function planter() {
    if (decor) return decor;
    // Quatre flèches : deux empruntées, la boucle (empruntée une fois sur trois), et une que rien n'a encore prise.
    const p = await e.creer('Décor des thèmes', [approb('ta', 1), approb('tb', 2), approb('td', 3)],
      fleches(['depart', 'fait', 'ta'], ['ta', 'continuer', 'tb'], ['tb', 'refuser', 'ta', { max: 3 }], ['tb', 'continuer', 'td']));
    const run = (await e.lancer(p.uid)).id;
    await e.repondre(run, 'ta', 'continuer');
    await e.attendreRun(run, (x) => x.a_toi.some((a) => a.cle === 'tb'), 'le second accord attend');
    await e.repondre(run, 'tb', 'refuser');
    await e.attendreRun(run, (x) => x.passages.filter((q) => q.cle === 'ta').length === 2, 'la boucle est empruntée');
    const q = outil.creer([['tc']], [['depart', 'fait', 'tc']], { nom: 'Décor en cours' });
    outil.poser('tc', { etat: 'en_cours' });
    const enCours = await outil.lancer(q.uid);
    decor = { p, run, enCours };
    return decor;
  }
  async function habiller(theme, langue = 'fr') {
    await page.evaluate(([t, l]) => { localStorage.setItem('aidevtools_theme', t); localStorage.setItem('aidevtools_lang', l); }, [theme, langue]);
    await page.reload();
    await page.waitForFunction((t) => document.documentElement.dataset.theme === t && typeof PL !== 'undefined' && PL.charge, theme);
    await sousOnglet('pipelines');
    await page.locator('#plListe .pl-atoi').first().waitFor();
  }
  const ECRANS = {
    liste: async () => { await page.evaluate(() => plAfficherListe()); await page.locator(`#plListe .pl-run[data-run="${decor.enCours}"]`).waitFor(); return '#plListe'; },
    lancement: async () => { await ouvrirLancement(decor.run); await page.locator('#plRunCanevas .pl-noeud[data-cle="ta"]').waitFor(); return '#plLancement'; },
    lancer: async () => {
      await page.evaluate(() => plAfficherListe());
      await page.locator(`#plListe .pl-pl[data-uid="${decor.p.uid}"] [data-action="pl-lancer"]`).click();
      await page.locator('#plLancerCanevas .pl-noeud[data-cle="ta"]').waitFor();
      await page.locator('#plLancerVa .pl-va-phrase').waitFor();
      return '#plLancerModal';
    },
  };
  const quitter = () => page.evaluate(() => { if (!document.querySelector('#plLancerModal').hidden) plFermerLancer(); });

  test('E-THM-01 chaque écran en thème sombre et en thème clair : aucune couleur en dur, les états, les flèches et le fond suivent le thème', async () => {
    // À la source : la feuille des écrans ne porte que des jetons de `socle.css`.
    for (const feuille of ['css/ecrans/pipelines.css', 'css/ecrans/pipelines-canevas.css']) {
      const css = lirePublic(feuille).replace(/\/\*[\s\S]*?\*\//g, '');
      assert.deepEqual(css.match(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g) || [], [], `couleur en dur dans ${feuille}`);
    }
    await planter();
    const releve = () => page.evaluate(() => {
      const de = (sel, prop) => { const el = document.querySelector(sel); return el ? getComputedStyle(el)[prop] : `absent : ${sel}`; };
      return {
        fondCarte: de('#plLancement .pl-run-panneau', 'backgroundColor'),
        fondCanevas: de('#plRunCanevas .pl-zone', 'backgroundColor'),
        boite: de('#plRunCanevas .pl-noeud[data-cle="ta"]', 'backgroundColor'),
        etatFait: de('#plRunCanevas .pl-noeud[data-etat="fait"]', 'borderTopColor'),
        etatAToi: de('#plRunCanevas .pl-noeud[data-etat="a_toi"]', 'borderTopColor'),
        flechePrise: de('#plRunCanevas .pl-fl[data-empruntee] .pl-fl-trait', 'stroke'),
        flecheLibre: de('#plRunCanevas .pl-fl:not([data-empruntee]) .pl-fl-trait', 'stroke'),
        puce: de('#plLancement .pl-run-tete .pl-tag', 'color'),
        bandeau: de('#plLancement .pl-bandeau', 'backgroundColor'),
        texte: de('#plLancement .pl-run-titre', 'color'),
      };
    });
    const vus = {};
    for (const theme of ['dark', 'light']) {
      await habiller(theme);
      await ECRANS.lancement();
      vus[theme] = await releve();
    }
    for (const [quoi, sombre] of Object.entries(vus.dark)) {
      assert.doesNotMatch(sombre, /^absent/, `${quoi} est à l’écran`);
      assert.notEqual(sombre, vus.light[quoi], `${quoi} suit le thème (sombre ${sombre}, clair ${vus.light[quoi]})`);
    }
  });

  test('E-THM-02 chaque écran en français et en anglais : aucune clé brute, aucun texte de l’autre langue', async () => {
    await planter();
    // Les libellés de l'écran qui diffèrent d'une langue à l'autre : en voir un dans l'autre langue est une faute.
    const propres = (langue, autre) => new Set(Object.entries(DICO[langue]).filter(([k, v]) => typeof v === 'string' && v !== DICO[autre][k] && !/\{/.test(v)).map(([, v]) => v));
    const etrangers = { fr: propres('en', 'fr'), en: propres('fr', 'en') };
    for (const langue of ['en', 'fr']) {
      await habiller('dark', langue);
      for (const [nom, aller] of Object.entries(ECRANS)) {
        const racine = await aller();
        // Les NOMS de nœuds et le journal sont des données (saisies, ou écrites par le serveur), pas des libellés d'écran.
        const textes = await page.$$eval(`${racine} *`, (els) => els.filter((el) => el.offsetParent && !el.closest('.pl-n, .pl-noeud-nom, .pl-run-nom, .pl-journal') && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()))
          .map((el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join(' ').trim()).filter(Boolean));
        assert.ok(textes.length > 10, `${nom} (${langue}) : l’écran est peint`);
        assert.deepEqual(textes.filter((t) => /\b(plui|pled|pl)\.[a-z_-]+(\.[a-z_-]+)+/.test(t)), [], `${nom} (${langue}) : clé brute`);
        assert.deepEqual(textes.filter((t) => etrangers[langue].has(t)), [], `${nom} (${langue}) : texte de l’autre langue`);
        await quitter();
      }
      // Un témoin par langue, pour que « aucun texte de l'autre langue » ne passe pas sur un écran muet.
      await page.evaluate(() => plAfficherListe());
      assert.equal((await page.locator('#plListe [data-sec="a_toi"] .pl-titre-sec').innerText()).trim().replace(/\s*\d+$/, '').toLowerCase(), DICO[langue]['plui.sec.a_toi'].toLowerCase());
    }
  });

  test('E-THM-03 l’état d’un nœud et le style d’une flèche sont portés aussi par un libellé, un pointillé ou une épaisseur — jamais par la seule couleur', async () => {
    await planter();
    await habiller('dark');
    // La liste : chaque puce d'état dit son état en mots ; chaque nœud de la ligne compacte le dit au survol.
    await ECRANS.liste();
    for (const puce of await page.locator('#plListe .pl-pl .pl-dernier .pl-tag, #plListe .pl-atoi > .pl-tag').all()) assert.ok((await puce.innerText()).trim().length > 0);
    assert.deepEqual(await page.$$eval('#plListe .pl-rail .pl-n[data-etat]', (ns) => ns.filter((n) => !(n.title || '').trim()).length), 0);
    // Le lancement : l'état de chaque boîte en mots ; la boucle en pointillé ; la flèche empruntée plus épaisse.
    await ECRANS.lancement();
    const etats = await page.$$eval('#plRunCanevas .pl-noeud', (bs) => bs.map((b) => [b.dataset.etat, ((b.querySelector('.pl-noeud-etat') || {}).textContent || '').trim()]));
    for (const [etat, mots] of etats) assert.ok(mots.length > 0, `l’état « ${etat} » est écrit sur la boîte`);
    assert.ok(new Set(etats.map(([, mots]) => mots)).size >= 2, 'des états différents se disent différemment');
    const trait = (sel) => page.locator(sel).first().evaluate((el) => { const s = getComputedStyle(el); return { tirets: s.strokeDasharray, epaisseur: parseFloat(s.strokeWidth) }; });
    const libre = await trait('#plRunCanevas .pl-fl:not([data-empruntee]):not([data-genre="boucle"]) .pl-fl-trait');
    const prise = await trait('#plRunCanevas .pl-fl[data-empruntee] .pl-fl-trait');
    assert.ok(prise.epaisseur > libre.epaisseur, `empruntée : ${prise.epaisseur} > ${libre.epaisseur}`);
    // La boucle, vue dans l'éditeur (en lecture, empruntée, elle prend le trait plein du chemin suivi).
    await ECRANS.lancer();
    const boucle = await trait('#plLancerCanevas .pl-fl[data-genre="boucle"] .pl-fl-trait');
    const simple = await trait('#plLancerCanevas .pl-fl:not([data-genre="boucle"]) .pl-fl-trait');
    assert.notEqual(boucle.tirets, 'none', 'la flèche de boucle est en pointillé');
    assert.equal(simple.tirets, 'none');
    assert.match(await page.locator('#plLancerCanevas .pl-etiq[data-etiq="f3"]').textContent(), /×\s*3/, 'et porte son nombre');
    await quitter();
  });

  test('E-THM-04 contraste des puces d’état et des étiquettes dans les deux thèmes : ≥ 4,5:1', async () => {
    await planter();
    const fautes = [];
    let mesures = 0;
    for (const theme of ['light', 'dark']) {
      await habiller(theme);
      for (const [nom, aller] of Object.entries(ECRANS)) {
        const racine = await aller();
        const { vus, sous } = await page.evaluate(sonde(racine));
        mesures += vus;
        for (const x of sous) fautes.push(`${theme} · ${nom} · ${x.sel} « ${x.txt} » ${x.r}:1 < ${x.seuil}:1 (${x.px}px)`);
        await quitter();
      }
    }
    assert.ok(mesures > 150, `la sonde a mesuré les écrans (${mesures} textes)`);
    assert.deepEqual([...new Set(fautes)], []);
  });

  test('E-THM-05 parcours au clavier : liste → éditeur → panneau → enregistrer, sans souris, focus toujours visible', async () => {
    const p = await e.creer('Au clavier', [approb('ka', 1)], fleches(['depart', 'fait', 'ka']));
    await habiller('dark');
    await relire(page);
    const focusVisible = () => page.evaluate(() => {
      const el = document.activeElement;
      const s = getComputedStyle(el);
      return { quoi: `${el.tagName}.${el.className}`, clavier: el.matches(':focus-visible'), visible: s.outlineStyle !== 'none' || s.boxShadow !== 'none' };
    });
    const verifier = async (etape) => { const f = await focusVisible(); assert.ok(f.clavier && f.visible, `${etape} : focus visible sur ${f.quoi}`); };
    // La liste : le bouton « Modifier » de la ligne, puis Entrée.
    await page.keyboard.press('Tab');
    await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"] [data-action="pl-modifier"]`).focus();
    await verifier('liste');
    await page.keyboard.press('Enter');
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="ka"]').waitFor();
    // L'éditeur : la boîte du nœud, Entrée la sélectionne et ouvre son panneau.
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="ka"]').focus();
    await verifier('canevas');
    await page.keyboard.press('Enter');
    await page.locator('#plEditeurCorps [data-commun="nom"]').waitFor();
    // Le panneau : le nom du nœud, saisi au clavier.
    await page.locator('#plEditeurCorps [data-commun="nom"]').focus();
    await verifier('panneau');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Accord saisi au clavier');
    await page.keyboard.press('Tab');
    // Enregistrer : le bouton, puis Entrée.
    await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').focus();
    await verifier('enregistrer');
    await page.keyboard.press('Enter');
    await attendreServeur(async () => (await e.app.api('GET', `/api/pipelines/${p.uid}`)).body.definition.noeuds.find((n) => n.cle === 'ka').nom === 'Accord saisi au clavier', 'le nom saisi au clavier est enregistré');
    // L'écran a pris acte de l'enregistrement : plus de « changements non enregistrés ».
    await page.locator('#plEditeurEtat [data-etat="modifie"]').waitFor({ state: 'detached' });
    // Échap ferme la fenêtre, sans souris non plus.
    await page.keyboard.press('Escape');
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  });

  test('E-THM-06 fenêtre étroite (1 280 px) : la palette et le panneau restent utilisables, le canevas ne fait pas déborder la page', async () => {
    const modele = (await e.app.api('GET', '/api/pipeline-models')).body.modeles[0];
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.evaluate(() => plAfficherListe());
    await page.evaluate((cle) => plOuvrirEditeur({ modele: cle }), modele.cle);
    await page.locator('#plEditeurCorps .pl-noeud').first().waitFor();
    const mesure = await page.evaluate(() => {
      const cadre = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { gauche: r.left, droite: r.right, haut: r.top, bas: r.bottom, largeur: r.width, hauteur: r.height }; };
      const zone = document.querySelector('#plEditeurCorps .pl-zone');
      return {
        fenetre: window.innerWidth, page: document.documentElement.scrollWidth,
        palette: cadre('#plEditeurCorps .pl-palette'), panneau: cadre('#plEditeurCorps .pl-panneau'), zone: cadre('#plEditeurCorps .pl-zone'),
        dessin: Math.max(...[...document.querySelectorAll('#plEditeurCorps .pl-noeud')].map((b) => b.offsetLeft + b.offsetWidth)),
        debordement: getComputedStyle(zone).overflowX,
      };
    });
    assert.ok(mesure.page <= mesure.fenetre, `pas de défilement horizontal de la page (${mesure.page} > ${mesure.fenetre})`);
    for (const nom of ['palette', 'panneau', 'zone']) {
      const c = mesure[nom];
      assert.ok(c.gauche >= 0 && c.droite <= mesure.fenetre && c.haut >= 0 && c.bas <= 800, `${nom} tient dans la fenêtre : ${JSON.stringify(c)}`);
    }
    assert.ok(mesure.palette.largeur >= 150, `la palette reste lisible (${mesure.palette.largeur}px)`);
    assert.ok(mesure.panneau.largeur >= 240, `le panneau reste utilisable (${mesure.panneau.largeur}px)`);
    assert.ok(mesure.zone.largeur >= 300, `le canevas garde sa place (${mesure.zone.largeur}px)`);
    // Un dessin de quatorze nœuds, plus large que sa zone : il y reste (on s'y déplace), sans élargir la page.
    assert.ok(mesure.dessin > mesure.zone.largeur, 'le dessin est plus large que le canevas');
    assert.notEqual(mesure.debordement, 'visible');
    // La palette reste utilisable : son champ de recherche filtre.
    await page.locator('#plEditeurCorps .pl-palette .search, #plEditeurCorps .pl-palette-cherche').first().fill('Approbation');
    await page.waitForFunction(() => [...document.querySelectorAll('#plEditeurCorps .pl-palette-el')].filter((x) => x.offsetParent).length >= 1);
    await page.keyboard.press('Escape');
    await page.evaluate(() => plFermerEditeur());
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    await page.setViewportSize({ width: 1500, height: 950 });
  });

  test('aucune erreur de page pendant le parcours', () => { assert.deepEqual(e.erreurs, []); });
});
