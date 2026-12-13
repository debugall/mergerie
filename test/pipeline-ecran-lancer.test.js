'use strict';
/* LA FENÊTRE « LANCER… » D'UN PIPELINE (catalogue E-LAN de `pipeline/pipeline.md`).
 *
 * Le formulaire du déclencheur (ticket, dépôts et branches à recherche, texte), le canevas ajustable pour ce
 * lancement seulement, la liste des ajustements et « Rétablir », « Ce lancement va… », les trois façons de lancer,
 * Maj+clic, et « Relancer avec modifications » depuis un lancement passé.
 *
 * Les pipelines sont faits de vrais nœuds Approbation : le canevas sait les dessiner et les régler, et ils
 * s'arrêtent sur « à toi » sans agent ni forge. Tout effet est relu par l'API. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { SAUT, monter, relire, noeud, fleches, attendreServeur } = require('./helpers/pipeline-ecran');

describe('Pipelines — la fenêtre « Lancer… »', { skip: SAUT }, () => {
  let e; let page; let depotA; let depotB; let formulaire; let passe;
  const approb = (cle, col, extra) => noeud(cle, 'approbation', col, { texte: `Continuer après ${cle} ?` }, extra);
  const deux = (prefixe) => [[approb(`${prefixe}a`, 1), approb(`${prefixe}b`, 2)], fleches(['depart', 'fait', `${prefixe}a`], [`${prefixe}a`, 'continuer', `${prefixe}b`])];

  before(async () => {
    e = await monter({ ouvrir: false });
    ({ page } = e);
    depotA = await e.depot('grp/pl-lancer');
    depotB = await e.depot('grp/autre-depot');
    e.app.state.branches['grp/pl-lancer'] = ['main', 'develop', 'feature/existante'].map((name) => ({ name, default: name === 'main', protected: false, merged: false, commit: { id: depotA.mainSha } }));
    // Un faux Jira (le même faux serveur que la forge) : « Récupérer » d'un champ Ticket va le lire.
    await e.app.configure({ jira_url: e.app.gitlabUrl, jira_email: 'moi@example.com', jira_token: 'jt', jira_watch_minutes: '0' });
    e.app.state.jiraIssues['PROJ-91'] = {
      key: 'PROJ-91',
      fields: { summary: 'Relances clients automatiques', status: { name: 'À faire', statusCategory: { key: 'new' } }, issuetype: { name: 'Story' }, comment: { comments: [] } },
    };
    formulaire = await e.creer('Avec formulaire', ...deux('f'), [
      { cle: 'ticket', type: 'ticket', libelle: 'Ticket', obligatoire: true },
      { cle: 'depots', type: 'perimetre', libelle: 'Dépôts et branches', obligatoire: false },
      { cle: 'consigne', type: 'texte', libelle: 'Consigne complémentaire', obligatoire: false },
    ]);
    await page.goto(e.app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
    await page.locator(`#plListe .pl-pl[data-uid="${formulaire.uid}"]`).waitFor();
  });
  after(async () => { if (e) await e.fermer(); });

  const fen = (sel = '') => page.locator(`#plLancerModal ${sel}`);
  const boite = (cle) => fen(`#plLancerCanevas .pl-noeud[data-cle="${cle}"]`);
  const go = (mode = 'non') => fen(`[data-action="pl-lan-go"][data-enregistrer="${mode}"]`);
  const lancements = async (uid) => (await e.app.api('GET', `/api/pipeline-runs?uid=${uid}`)).body;
  const definition = async (uid) => (await e.app.api('GET', `/api/pipelines/${uid}`)).body.definition;
  const versLaListe = () => page.locator('#plLancement [data-action="pl-retour-liste"]').click();
  async function ouvrir(uid) {
    // Un test précédent en échec peut avoir laissé la fenêtre ouverte : on repart d'un écran net.
    await page.evaluate(() => { if (!document.querySelector('#plLancerModal').hidden) plFermerLancer(); });
    // …et de la liste : un test précédent peut être resté sur l'écran d'un lancement.
    if (await page.locator('#plLancement').isVisible()) {
      await versLaListe();
      await page.locator('#plLancement').waitFor({ state: 'hidden' });
    }
    await relire(page);
    await page.locator(`#plListe .pl-pl[data-uid="${uid}"] [data-action="pl-lancer"]`).click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await fen('#plLancerCanevas .pl-noeud').first().waitFor();
  }
  const fermer = async () => { await fen('.pl-fen-pied [data-action="pl-lan-fermer"]').click(); await page.locator('#plLancerModal').waitFor({ state: 'hidden' }); };
  /* Désactiver un nœud dans la fenêtre : l'ajustement le plus simple. */
  async function desactiver(cle) {
    await boite(cle).click();
    await page.waitForFunction((c) => { const b = document.querySelector(`#plLancerCanevas .pl-noeud[data-cle="${c}"]`); return b && b.dataset.sel === '1' && !!document.querySelector('#plLancerCanevas [data-commun="inactif"]'); }, cle);
    // `click()` et non `check()` : la case est redessinée avec le panneau, l'ancienne ne se relit plus.
    await fen('#plLancerCanevas [data-commun="inactif"]').click();
    await fen(`#plLancerAjustements .pl-ajustement[data-cle="${cle}"]`).waitFor();
  }
  /* Choisir dans un combo à recherche : taper, puis prendre l'option. */
  async function choisir(combo, texte, valeur) {
    const champ = fen(`#plLancerForm [data-combo="${combo}"]`).first();
    await champ.click();
    await champ.pressSequentially(texte);
    const option = fen(`#plLancerForm .combo-options:not([hidden]) .combo-opt[data-v${valeur ? `="${valeur}"` : ''}]`);
    await option.first().waitFor();
    return option;
  }

  test('E-LAN-01 « Lancer… » : le formulaire du déclencheur et le canevas', async () => {
    await ouvrir(formulaire.uid);
    assert.deepEqual(await page.$$eval('#plLancerForm [data-champ]', (cs) => cs.map((c) => `${c.dataset.champ}:${c.dataset.type}`)), ['ticket:ticket', 'depots:perimetre', 'consigne:texte']);
    assert.equal(await fen('#plLancerCanevas').getAttribute('data-mode'), 'ajustement');
    assert.deepEqual((await page.$$eval('#plLancerCanevas .pl-noeud', (bs) => bs.map((b) => b.dataset.cle))).sort(), ['depart', 'fa', 'fb']);
    assert.equal(await go('non').isVisible(), true);
    assert.equal(await go('pipeline').isVisible(), true);
    assert.equal(await go('nouveau').isVisible(), true);
  });

  test('E-LAN-02 champ obligatoire du formulaire vide : « Lancer » refusé, le champ désigné', async () => {
    await go('non').click();
    await fen('#plLancerForm .pl-lchamp-refuse[data-champ="ticket"]').waitFor();
    await page.waitForFunction(() => document.querySelector('#plLancerRefus').textContent.includes('Ticket'));
    assert.equal(await fen('#plLancerForm .pl-lchamp-refuse').count(), 1, 'seul le champ obligatoire est désigné');
    assert.equal(await page.locator('#plLancerModal').isVisible(), true, 'la fenêtre reste ouverte');
    assert.equal((await lancements(formulaire.uid)).total, 0, 'rien n’est parti');
  });

  test('E-LAN-03 recherche de dépôts et de branches dans le formulaire', async () => {
    for (const combo of ['pl-f-depot', 'pl-f-base', 'pl-f-head']) assert.equal(await fen(`#plLancerForm [data-combo="${combo}"]`).count(), 1, `champ de recherche ${combo}`);
    // Les dépôts : la frappe filtre.
    let options = await choisir('pl-f-depot', 'autre');
    await page.waitForFunction(() => document.querySelectorAll('#plLancerForm .combo-options:not([hidden]) .combo-opt[data-v]').length === 1);
    assert.match(await options.first().innerText(), /grp\/autre-depot/);
    await fen('#plLancerForm [data-combo="pl-f-depot"]').fill('');
    options = await choisir('pl-f-depot', 'pl-lancer', String(depotA.id));
    await options.first().dispatchEvent('mousedown');
    // La branche de départ : celles du dépôt choisi, filtrées elles aussi.
    options = await choisir('pl-f-base', 'dev');
    await page.waitForFunction(() => { const o = [...document.querySelectorAll('#plLancerForm .combo-options:not([hidden]) .combo-opt[data-v]')]; return o.length === 1 && o[0].dataset.v === 'develop'; });
    await options.first().dispatchEvent('mousedown');
    // La branche de travail : une branche qui n'existe pas encore se tape, et se choisit.
    options = await choisir('pl-f-head', 'feature/nouvelle', 'feature/nouvelle');
    await options.first().dispatchEvent('mousedown');
    await page.waitForFunction(() => document.querySelector('#plLancerForm .pl-f-head').value === 'feature/nouvelle');
    assert.deepEqual(await page.evaluate(() => plLanEntrees().depots), [{ repo_id: depotA.id, base: 'develop', head: 'feature/nouvelle' }]);
  });

  test('E-LAN-04 E-LAN-05 modifier un nœud dans la fenêtre : marqué, listé dans les ajustements ; « Rétablir » : le nœud revient, la ligne disparaît', async () => {
    await desactiver('fb');
    await fen('#plLancerCanevas .pl-noeud[data-cle="fb"][data-ajuste]').waitFor();
    assert.equal(await fen('#plLancerCanevas .pl-noeud[data-cle="fa"][data-ajuste]').count(), 0, 'seul le nœud modifié est marqué');
    assert.equal(await fen('#plLancerAjustements .pl-ajustement').count(), 1);
    assert.equal(await fen('#plLancerCompte').isVisible(), true);
    // E-LAN-05
    await fen('#plLancerAjustements .pl-ajustement[data-cle="fb"] [data-action="pl-lan-retablir"]').click();
    await fen('#plLancerAjustements .pl-ajustement').first().waitFor({ state: 'detached' });
    await fen('#plLancerCanevas .pl-noeud[data-cle="fb"]:not([data-ajuste]):not([data-inactif])').waitFor();
    assert.equal(await fen('#plLancerCompte').isHidden(), true);
  });

  test('E-LAN-06 « Lancer » après ajustements : le lancement suit l’ajustement ; le pipeline, lui, est inchangé', async () => {
    await desactiver('fb');
    await fen('#plLancerForm .pl-f-ticket').fill('PROJ-7');
    await go('non').click();
    await page.locator('#plLancement[data-uid]').waitFor();
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    const v = await e.attendreRun(run, (x) => x.etat === 'a_toi', 'le premier accord attend');
    assert.equal(v.adjusted, true);
    assert.equal(v.definition.noeuds.find((n) => n.cle === 'fb').inactif, true);
    assert.equal(v.entrees.ticket.key, 'PROJ-7');
    assert.deepEqual(v.entrees.depots.map((d) => [d.repo_id, d.base, d.head]), [[depotA.id, 'develop', 'feature/nouvelle']]);
    await e.repondre(run, 'fa', 'continuer');
    const fin = await e.attendreRun(run, (x) => x.etat === 'termine', 'le lancement se termine');
    assert.equal(fin.noeuds.fb.etat, 'saute', 'le nœud désactivé pour ce lancement est sauté');
    passe = run;
    // Le pipeline enregistré n'a pas bougé : par l'API, puis en rouvrant l'éditeur.
    assert.equal((await definition(formulaire.uid)).noeuds.find((n) => n.cle === 'fb').inactif, undefined);
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();
    await page.locator(`#plListe .pl-pl[data-uid="${formulaire.uid}"] [data-action="pl-modifier"]`).click();
    await page.locator('#plEditeurCorps .pl-noeud[data-cle="fb"]:not([data-inactif])').waitFor();
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  });

  test('E-LAN-12 « Relancer avec modifications » depuis un lancement passé : la fenêtre préremplie de CE lancement', async () => {
    assert.ok(passe, 'le lancement de E-LAN-06 sert de lancement passé');
    await page.evaluate((id) => plOuvrirLancement(id), passe);
    await page.locator(`#plLancement[data-run="${passe}"]`).waitFor();
    await page.locator('#plLancement .pl-run-tete [data-action="pl-relancer"]').click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await page.waitForFunction(() => { const c = document.querySelector('#plLancerForm .pl-f-ticket'); return c && c.value === 'PROJ-7'; });
    // Les entrées de ce lancement-là…
    assert.equal(await fen('#plLancerForm .pl-f-base').inputValue(), 'develop');
    assert.equal(await fen('#plLancerForm .pl-f-head').inputValue(), 'feature/nouvelle');
    assert.equal(await fen('#plLancerForm .pl-f-depot').inputValue(), String(depotA.id));
    // …et sa définition, ajustement compris.
    await fen('#plLancerCanevas .pl-noeud[data-cle="fb"][data-inactif]').waitFor();
    await fen('#plLancerAjustements .pl-ajustement[data-cle="fb"]').waitFor();
    const avant = (await lancements(formulaire.uid)).total;
    await go('non').click();
    await page.waitForFunction((id) => { const r = document.querySelector('#plLancement'); return !r.hidden && r.dataset.run && r.dataset.run !== String(id); }, passe);
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    const v = await e.lire(run);
    assert.equal(v.source_run_id, passe);
    assert.equal(v.entrees.ticket.key, 'PROJ-7');
    assert.equal(v.definition.noeuds.find((n) => n.cle === 'fb').inactif, true);
    assert.equal((await lancements(formulaire.uid)).total, avant + 1);
    await e.arreter(run);
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();
  });

  test('E-LAN-07 « Lancer et enregistrer dans le pipeline » ; « …comme nouveau pipeline » : l’effet de chacun, lu par l’API', async () => {
    const dans = await e.creer('Enregistrer dedans', ...deux('d'));
    await ouvrir(dans.uid);
    assert.equal(await go('pipeline').isDisabled(), true, 'rien à enregistrer tant que rien n’est ajusté');
    await desactiver('db');
    await go('pipeline').click();
    await page.locator(`#plLancement[data-uid="${dans.uid}"]`).waitFor();
    const run1 = Number(await page.locator('#plLancement').getAttribute('data-run'));
    await attendreServeur(async () => (await definition(dans.uid)).noeuds.find((n) => n.cle === 'db').inactif === true, 'l’ajustement est enregistré dans le pipeline');
    assert.equal((await e.lire(run1)).definition.noeuds.find((n) => n.cle === 'db').inactif, true);
    await e.arreter(run1);
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();

    const source = await e.creer('Enregistrer à côté', ...deux('n'));
    const noms = new Set((await e.pipelines()).map((x) => x.name));
    await ouvrir(source.uid);
    await desactiver('nb');
    await go('nouveau').click();
    await page.locator(`#plLancement[data-uid="${source.uid}"]`).waitFor();
    const run2 = Number(await page.locator('#plLancement').getAttribute('data-run'));
    let nouveau;
    await attendreServeur(async () => { nouveau = (await e.pipelines()).find((x) => !noms.has(x.name)); return !!nouveau; }, 'un nouveau pipeline existe');
    assert.equal((await definition(nouveau.uid)).noeuds.find((n) => n.cle === 'nb').inactif, true, 'le nouveau pipeline porte l’ajustement');
    assert.equal((await definition(source.uid)).noeuds.find((n) => n.cle === 'nb').inactif, undefined, 'le pipeline d’origine ne bouge pas');
    assert.equal((await e.lire(run2)).adjusted, true);
    await e.arreter(run2);
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();
  });

  test('E-LAN-08 « Ce lancement va… » dit les sessions, les merge requests, les vérificateurs et les écritures sur la forge', async () => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pl-lancer-bin-')), 'v.sh');
    fs.writeFileSync(script, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const verif = await e.app.api('POST', '/api/verifiers', { name: 'unitaires', kind: 'commands', commands: [script], timeout_s: 60, run_base: 0, repos: [{ repo_id: depotA.id, mode: 'worktree' }] });
    assert.equal(verif.status, 200, JSON.stringify(verif.body));
    const p = await e.creer('Tout le chemin', [
      noeud('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un endpoint /health', push: true, mr: 'brouillon' }),
      noeud('verif', 'verification', 2, { verificateurs: ['unitaires'], cotes: 'base_puis_branche', essais: 1 }),
      noeud('prete', 'merge_request', 3, { variante: 'prete' }),
    ], fleches(['depart', 'fait', 'codage'], ['codage', 'fait', 'verif'], ['verif', 'vert', 'prete']), [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: true }]);
    assert.equal(p.draft, false, JSON.stringify(p.validation));
    const sim = (await e.app.api('POST', `/api/pipelines/${p.uid}/simulate`, { entrees: {} })).body;
    await ouvrir(p.uid);
    await fen('#plLancerVa .pl-va-phrase').waitFor();
    const dit = await fen('#plLancerVa').innerText();
    // Ce que le serveur annonce pour chaque étape (session et merge request du Codage, vérificateurs) est à l'écran…
    for (const etape of sim.etapes.filter((x) => !x.type.startsWith('declencheur.'))) assert.ok(dit.includes(etape.fait), `« ${etape.fait} » est annoncé`);
    assert.match(dit, /unitaires/);
    // …et les écritures sur la forge sont dites à part, avec le nœud qui écrit.
    assert.deepEqual(sim.ecritures, ['codage', 'prete'], 'pousser la branche et passer la MR à « prête » écrivent sur la forge');
    assert.equal(await fen('#plLancerVa .pl-va-ecrit').getAttribute('data-ecritures'), '2');
    assert.match(await fen('#plLancerVa .pl-va-ecrit').innerText(), /prete/);
    // Le dépôt choisi rejoint le résumé, avec ses branches.
    const option = await choisir('pl-f-depot', 'pl-lancer', String(depotA.id));
    await option.first().dispatchEvent('mousedown');
    await page.waitForFunction(() => /grp\/pl-lancer/.test((document.querySelector('#plLancerVa .pl-sim-depots') || {}).textContent || ''));
    await fermer();
  });

  test('E-LAN-09 Maj+clic sur « Lancer… » d’un pipeline sans champ obligatoire : part sans fenêtre', async () => {
    const p = await e.creer('Sans formulaire', ...deux('s'));
    await relire(page);
    assert.equal((await e.pipelines()).find((x) => x.uid === p.uid).formulaire_obligatoire, false);
    await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"] [data-action="pl-lancer"]`).click({ modifiers: ['Shift'] });
    let total;
    await attendreServeur(async () => { total = await lancements(p.uid); return total.total === 1; }, 'un lancement est parti');
    assert.equal(await page.locator('#plLancerModal').isHidden(), true, 'aucune fenêtre');
    await page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${total.runs[0].id}"]`).waitFor();
    await e.arreter(total.runs[0].id);
    // Avec un champ obligatoire, Maj+clic ouvre la fenêtre : il faut bien saisir.
    await page.locator(`#plListe .pl-pl[data-uid="${formulaire.uid}"] [data-action="pl-lancer"]`).click({ modifiers: ['Shift'] });
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await fermer();
  });

  test('E-LAN-10 ajouter et supprimer un nœud dans la fenêtre : pris en compte pour ce lancement seulement', async () => {
    const p = await e.creer('Ajouter, supprimer', ...deux('j'));
    const avant = JSON.stringify(await definition(p.uid));
    await ouvrir(p.uid);
    // Supprimer le second accord…
    await boite('jb').click();
    await fen('#plLancerCanevas [data-pan="supprimer"]').click();
    await boite('jb').waitFor({ state: 'detached' });
    // …et poser un nouveau nœud depuis la palette, réglé dans son panneau.
    await fen('#plLancerCanevas [data-ajouter="approbation"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#plLancerCanevas .pl-noeud').length === 3);
    const neuf = await page.evaluate(() => [...document.querySelectorAll('#plLancerCanevas .pl-noeud')].map((b) => b.dataset.cle).find((c) => !['depart', 'ja'].includes(c)));
    await boite(neuf).click();
    await fen('#plLancerCanevas [data-champ="texte"] [data-v]').fill('Un accord ajouté pour ce lancement ?');
    await fen('#plLancerCanevas [data-champ="texte"] [data-v]').blur();
    await page.waitForFunction(() => new Set([...document.querySelectorAll('#plLancerAjustements .pl-ajustement')].map((a) => a.dataset.genre)).size >= 2);
    assert.deepEqual([...new Set(await page.$$eval('#plLancerAjustements .pl-ajustement', (as) => as.map((a) => a.dataset.genre)))].sort(), ['ajout', 'retrait']);
    await go('non').click();
    await page.locator(`#plLancement[data-uid="${p.uid}"]`).waitFor();
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    const v = await e.lire(run);
    assert.deepEqual(v.definition.noeuds.map((n) => n.cle).sort(), ['depart', 'ja', neuf].sort());
    assert.equal(v.adjusted, true);
    assert.equal(JSON.stringify(await definition(p.uid)), avant, 'le pipeline enregistré est intact');
    await e.arreter(run);
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();
  });

  test('E-LAN-11 changer le « ×n » d’une boucle pour ce lancement : l’étiquette est marquée, le compteur du lancement suit le nouveau nombre', async () => {
    const p = await e.creer('Boucle ajustée', [approb('ba', 1), approb('bb', 2)],
      fleches(['depart', 'fait', 'ba'], ['ba', 'continuer', 'bb'], ['bb', 'refuser', 'ba', { max: 2 }]));
    await ouvrir(p.uid);
    await fen('#plLancerCanevas .pl-etiq[data-etiq="f3"]').click();
    await fen('#plLancerCanevas [data-fl="max"]').waitFor();
    assert.equal(await fen('#plLancerCanevas [data-fl="max"]').inputValue(), '2');
    await fen('#plLancerCanevas [data-fl-pas="1"]').click();
    await page.waitForFunction(() => { const t = document.querySelector('#plLancerCanevas .pl-etiq[data-etiq="f3"]'); return t && t.hasAttribute('data-ajuste') && /×\s*3/.test(t.textContent); });
    await fen('#plLancerAjustements .pl-ajustement[data-genre="fleche"]').waitFor();
    await go('non').click();
    await page.locator(`#plLancement[data-uid="${p.uid}"]`).waitFor();
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    const v = await e.lire(run);
    assert.equal(v.definition.fleches.find((f) => f.id === 'f3').max, 3);
    assert.equal(v.fleches.f3.max, 3, 'le compteur du lancement est sur le nouveau nombre');
    assert.equal((await definition(p.uid)).fleches.find((f) => f.id === 'f3').max, 2, 'le pipeline garde le sien');
    await e.arreter(run);
  });

  /* Les lignes « Dépôts et branches » du formulaire, et le choix dans un combo d'UNE ligne. */
  const lignes = () => fen('#plLancerForm [data-champ="depots"] [data-row]');
  async function choisirDans(i, combo, texte, valeur) {
    const champ = lignes().nth(i).locator(`[data-combo="${combo}"]`);
    await champ.fill('');
    await champ.click();
    await champ.pressSequentially(texte);
    const option = fen(`#plLancerForm .combo-options:not([hidden]) .combo-opt[data-v="${valeur}"]`).first();
    await option.waitFor();
    await option.dispatchEvent('mousedown');
    await page.waitForFunction(([n, c, v]) => { const r = document.querySelectorAll('#plLancerForm [data-champ="depots"] [data-row]')[n]; return r && r.querySelector(`.${c}`).value === v; }, [i, combo, String(valeur)]);
  }
  /* « Lancer », puis l'id du lancement NOUVEAU que l'écran ouvre (pas celui qu'il montrait avant). */
  async function lancerPuisLire(uid) {
    const avant = await page.evaluate(() => document.querySelector('#plLancement').dataset.run || '');
    await go('non').click();
    await page.waitForFunction(([u, a]) => { const r = document.querySelector('#plLancement'); return !r.hidden && r.dataset.uid === u && r.dataset.run && r.dataset.run !== a; }, [uid, avant]);
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    return { run, vue: await e.lire(run) };
  }

  test('W20 un pipeline sans formulaire : la fenêtre le dit au lieu d’un formulaire vide', async () => {
    const p = await e.creer('Sans champ du tout', ...deux('w'));
    await ouvrir(p.uid);
    await fen('#plLancerForm p.muted').waitFor();
    assert.equal(await fen('#plLancerForm [data-champ]').count(), 0);
    assert.match(await fen('#plLancerForm p.muted').innerText(), /\S/);
    await fermer();
  });

  test('W18 Échap, puis un clic sur le fond : chacun ferme « Lancer… »', async () => {
    await ouvrir(formulaire.uid);
    await page.keyboard.press('Escape');
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => document.querySelector('#plLancerForm').children.length), 0, 'le formulaire est défait');
    await ouvrir(formulaire.uid);
    // Le fond de la fenêtre, hors de sa boîte : le coin haut gauche de l'écran.
    await page.mouse.click(4, 4);
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => PL_LAN.uid), null);
  });

  test('W4 changer de dépôt remet à zéro ses deux branches ; le lancement part sur le nouveau dépôt seul', async () => {
    await ouvrir(formulaire.uid);
    await choisirDans(0, 'pl-f-depot', 'pl-lancer', depotA.id);
    await choisirDans(0, 'pl-f-base', 'dev', 'develop');
    await choisirDans(0, 'pl-f-head', 'feature/w4', 'feature/w4');
    await choisirDans(0, 'pl-f-depot', 'autre', depotB.id);
    await page.waitForFunction(() => { const r = document.querySelector('#plLancerForm [data-champ="depots"] [data-row]'); return r.querySelector('.pl-f-base').value === '' && r.querySelector('.pl-f-head').value === ''; });
    assert.equal(await lignes().first().locator('[data-combo="pl-f-base"]').inputValue(), '', 'le champ visible de la base est vidé');
    assert.equal(await lignes().first().locator('[data-combo="pl-f-head"]').inputValue(), '', 'celui de la branche de travail aussi');
    await fen('#plLancerForm .pl-f-ticket').fill('PROJ-404W');
    const { run, vue } = await lancerPuisLire(formulaire.uid);
    assert.deepEqual(vue.entrees.depots.map((d) => [d.repo_id, d.base, d.head]), [[depotB.id, null, null]], 'ni develop ni feature/w4 ne suivent le changement de dépôt');
    await e.arreter(run);
    await versLaListe();
  });

  test('W5 « + Ajouter un dépôt » et × : deux lignes, une retirée ; tout retirer laisse une ligne vide', async () => {
    await ouvrir(formulaire.uid);
    assert.equal(await lignes().count(), 1);
    await fen('#plLancerForm [data-action="pl-lan-depot-ajouter"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#plLancerForm [data-champ="depots"] [data-row]').length === 2);
    await choisirDans(0, 'pl-f-depot', 'pl-lancer', depotA.id);
    await choisirDans(1, 'pl-f-depot', 'autre', depotB.id);
    await choisirDans(1, 'pl-f-head', 'feature/w5', 'feature/w5');
    // Retirer la première : la seconde reste, avec ses valeurs.
    await lignes().first().locator('[data-action="pl-lan-depot-retirer"]').click();
    await page.waitForFunction((b) => { const r = document.querySelectorAll('#plLancerForm [data-champ="depots"] [data-row]'); return r.length === 1 && r[0].querySelector('.pl-f-depot').value === String(b); }, depotB.id);
    await fen('#plLancerForm .pl-f-ticket').fill('PROJ-405W');
    const { run, vue } = await lancerPuisLire(formulaire.uid);
    assert.deepEqual(vue.entrees.depots.map((d) => [d.repo_id, d.head]), [[depotB.id, 'feature/w5']]);
    await e.arreter(run);
    await versLaListe();
    // Tout retirer : il reste une ligne, vide, prête à saisir.
    await ouvrir(formulaire.uid);
    await choisirDans(0, 'pl-f-depot', 'pl-lancer', depotA.id);
    await lignes().first().locator('[data-action="pl-lan-depot-retirer"]').click();
    await page.waitForFunction(() => { const r = document.querySelectorAll('#plLancerForm [data-champ="depots"] [data-row]'); return r.length === 1 && r[0].querySelector('.pl-f-depot').value === ''; });
    assert.equal(await lignes().first().locator('[data-combo="pl-f-depot"]').inputValue(), '');
    assert.equal(await page.evaluate(() => plLanEntrees().depots), undefined, 'aucun dépôt ne partirait');
    await fermer();
  });

  test('W6 Ticket « Récupérer » : un ticket inconnu désigne le champ ; un ticket connu affiche son résumé, qui part avec le lancement', async () => {
    await ouvrir(formulaire.uid);
    const saisie = fen('#plLancerForm .pl-f-ticket');
    await saisie.fill('PROJ-999');
    await fen('#plLancerForm [data-action="pl-lan-ticket"]').click();
    await fen('#plLancerForm .pl-f-ticket.is-invalid[aria-invalid="true"]').waitFor();
    assert.equal(await fen('#plLancerForm [data-resume]').innerText(), '', 'pas de résumé pour un ticket inconnu');
    await saisie.fill('proj-91');
    await fen('#plLancerForm [data-action="pl-lan-ticket"]').click();
    await page.waitForFunction(() => document.querySelector('#plLancerForm [data-resume]').textContent === 'Relances clients automatiques');
    assert.equal(await saisie.inputValue(), 'PROJ-91', 'la clé est celle du ticket');
    assert.equal(await fen('#plLancerForm .pl-f-ticket.is-invalid').count(), 0, 'le signalement est levé');
    const { run, vue } = await lancerPuisLire(formulaire.uid);
    assert.equal(vue.entrees.ticket.key, 'PROJ-91');
    assert.equal(vue.entrees.ticket.summary, 'Relances clients automatiques');
    await e.arreter(run);
    await versLaListe();
  });

  test('W7 champ « tickets » : virgules, points-virgules et espaces séparent les clés', async () => {
    const p = await e.creer('Plusieurs tickets', ...deux('t'), [{ cle: 'tickets', type: 'tickets', libelle: 'Tickets', obligatoire: true }]);
    await ouvrir(p.uid);
    await fen('#plLancerForm .pl-f-tickets').fill('A-1, A-2;A-3');
    const { run, vue } = await lancerPuisLire(p.uid);
    assert.deepEqual(vue.entrees.tickets.map((t) => t.key), ['A-1', 'A-2', 'A-3']);
    await e.arreter(run);
    await versLaListe();
  });

  test('W8 champ « merge request » : choisie dans son combo, elle part comme périmètre de CETTE merge request', async () => {
    const mrId = Number(e.app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, status, updated_at)
      VALUES (?, 4242, 'Export CSV des relances', 'feature/existante', 'main', 'https://forge.test/mr/4242', 'to_review', ?)`).run(depotA.id, new Date().toISOString()).lastInsertRowid);
    const p = await e.creer('Sur une merge request', ...deux('m'), [{ cle: 'mr', type: 'mr', libelle: 'Merge request', obligatoire: true }]);
    await ouvrir(p.uid);
    const option = await choisir('pl-f-mr', 'Export CSV', String(mrId));
    await option.first().dispatchEvent('mousedown');
    await page.waitForFunction((id) => document.querySelector('#plLancerForm .pl-f-mr').value === String(id), mrId);
    const { run, vue } = await lancerPuisLire(p.uid);
    assert.deepEqual(vue.entrees.mr.map((x) => [x.mr_id, x.repo_id, x.base, x.head]), [[mrId, depotA.id, 'main', 'feature/existante']]);
    await e.arreter(run);
    await versLaListe();
    // Une merge request apparue depuis : la fenêtre rouverte la propose, sans recharger la page.
    const neuve = Number(e.app.db.prepare(`INSERT INTO mr (repo_id, iid, title, source_branch, target_branch, web_url, status, updated_at)
      VALUES (?, 4243, 'Relances par SMS', 'feature/sms', 'main', 'https://forge.test/mr/4243', 'to_review', ?)`).run(depotA.id, new Date().toISOString()).lastInsertRowid);
    await ouvrir(p.uid);
    assert.equal(await (await choisir('pl-f-mr', 'Relances par SMS', String(neuve))).count(), 1);
    // Échap ferme d'abord la liste du combo, puis la fenêtre.
    await page.keyboard.press('Escape');
    await fen('#plLancerForm .combo-options:not([hidden])').waitFor({ state: 'detached' }).catch(() => {});
    if (await page.evaluate(() => Boolean(PL_LAN.uid))) await page.keyboard.press('Escape');
    await page.waitForFunction(() => !PL_LAN.uid);
  });

  test('W16 refus du serveur : le champ qu’il désigne est marqué, son message est dans la fenêtre, rien ne part', async () => {
    const p = await e.creer('Refus du serveur', ...deux('r'), [
      { cle: 'ticket', type: 'ticket', libelle: 'Ticket', obligatoire: false },
      { cle: 'consigne', type: 'texte', libelle: 'Consigne', obligatoire: false },
    ]);
    await ouvrir(p.uid);
    // Pendant que la fenêtre est ouverte, le pipeline rend son ticket obligatoire : l'écran ne le sait pas, le serveur si.
    const def = await definition(p.uid);
    def.formulaire[0].obligatoire = true;
    const maj = await e.app.api('PUT', `/api/pipelines/${p.uid}`, { definition: def });
    assert.equal(maj.status, 200, JSON.stringify(maj.body));
    await fen('#plLancerForm [data-champ="consigne"] .pl-f-texte').fill('Sans ticket');
    await go('non').click();
    await fen('#plLancerForm .pl-lchamp-refuse[data-champ="ticket"]').waitFor();
    await page.waitForFunction(() => /ticket/i.test(document.querySelector('#plLancerRefus').textContent));
    assert.equal(await fen('#plLancerForm .pl-lchamp-refuse[data-champ="consigne"]').count(), 0, 'seul le champ désigné par le serveur');
    assert.equal(await page.locator('#plLancerModal').isVisible(), true, 'la fenêtre reste ouverte');
    assert.equal((await lancements(p.uid)).total, 0, 'rien n’est parti');
    await fermer();
  });

  test('W17 même pipeline, mêmes entrées, déjà en cours : la confirmation ouvre le lancement existant, aucun second ne part', async () => {
    const p = await e.creer('Déjà en cours', ...deux('k'));
    const existant = await e.lancer(p.uid, {});
    await ouvrir(p.uid);
    await go('non').click();
    await page.locator('#confirmModal:not([hidden])').waitFor();
    await page.locator('#confirmOk').click();
    await page.locator(`#plLancement[data-run="${existant.id}"]`).waitFor();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    assert.equal((await lancements(p.uid)).total, 1, 'pas de second lancement');
    await e.arreter(existant.id);
    await versLaListe();
  });

  test('P21 ajustements : « Tout rétablir » efface deux nœuds ajustés ; « Rétablir » d’un seul nœud, puis d’une seule flèche', async () => {
    const p = await e.creer('Rétablir', ...deux('p'));
    await ouvrir(p.uid);
    await desactiver('pa');
    await desactiver('pb');
    assert.equal(await fen('#plLancerAjustements .pl-ajustement').count(), 2);
    // Un clic sur le fond du canevas vide la sélection : le panneau montre les ajustements et « Tout rétablir ».
    const zone = await fen('#plLancerCanevas .pl-zone').boundingBox();
    await page.mouse.click(zone.x + zone.width - 12, zone.y + zone.height - 12);
    await fen('#plLancerCanevas [data-retablir-tout]').click();
    await page.locator('#plLancerAjustements').waitFor({ state: 'hidden' });
    assert.equal(await fen('#plLancerCanevas .pl-noeud[data-ajuste], #plLancerCanevas .pl-noeud[data-inactif]').count(), 0);
    assert.equal(await fen('#plLancerCompte').isHidden(), true);
    // Un seul nœud : cocher « désactivé » fait paraître son « Rétablir » sur-le-champ, sans resélectionner le nœud,
    // et la case garde le focus.
    await desactiver('pa');
    await fen('#plLancerCanevas [data-retablir-noeud="pa"]').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement && document.activeElement.dataset.commun), 'inactif');
    await fen('#plLancerCanevas [data-retablir-noeud="pa"]').click();
    await page.locator('#plLancerAjustements').waitFor({ state: 'hidden' });
    await fen('#plLancerCanevas .pl-noeud[data-cle="pa"]:not([data-ajuste]):not([data-inactif])').waitFor();
    // Une seule flèche : « pa → pb » mise en pause pour ce lancement, puis rétablie depuis son panneau.
    await fen('#plLancerCanevas [data-aller-fleche="f2"]').click();
    await fen('#plLancerCanevas [data-fl="pause"]').selectOption('confirmer');
    await fen('#plLancerAjustements .pl-ajustement[data-genre="fleche"]').waitFor();
    await fen('#plLancerCanevas [data-retablir-fleche="f2"]').click();
    await page.locator('#plLancerAjustements').waitFor({ state: 'hidden' });
    assert.deepEqual(await page.evaluate(() => PL_LAN.editeur.ajustements()), []);
    await fermer();
  });

  test('aucune erreur de page pendant le parcours', () => { assert.deepEqual(e.erreurs, []); });
});
