'use strict';
/* DEV IA → PIPELINES : LA LISTE, À L'ÉCRAN (catalogue E-LST de `pipeline/pipeline.md`).
 *
 * L'état vide et ses modèles, les sections « à toi / en cours / finis », la recherche qui masque, le badge du menu
 * et du sous-onglet, la réponse sur place, la ligne compacte d'un lancement, dupliquer, supprimer, l'historique,
 * importer et exporter. Lancements sans agent ni forge : `test.etape` (son état est posé par le test) et le vrai
 * nœud Approbation. Tout état est relu par l'API ; l'écran s'attend sur son effet. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { SAUT, monter, relire, fichierTemporaire, attendreServeur } = require('./helpers/pipeline-ecran');

describe('Pipelines — la liste, à l’écran', { skip: SAUT }, () => {
  let e; let page; let outil;
  before(async () => { e = await monter(); ({ page, outil } = e); });
  after(async () => { if (e) await e.fermer(); });

  const ligne = (uid) => page.locator(`#plListe .pl-pl[data-uid="${uid}"]`);

  test('E-LST-09 liste vide : l’état vide, « Nouveau pipeline », et les modèles livrés à dupliquer', async () => {
    assert.deepEqual(await e.pipelines(), [], 'aucun pipeline au départ');
    await page.locator('#plListe [data-sec="pipelines"] .empty').waitFor();
    assert.equal(await page.locator('#plListe [data-action="pl-nouveau"]').isVisible(), true);
    const modeles = (await e.app.api('GET', '/api/pipeline-models')).body.modeles;
    assert.ok(modeles.length >= 1);
    await page.locator('#plListe .pl-modele').first().waitFor();
    assert.deepEqual(await page.$$eval('#plListe .pl-modele', (ls) => ls.map((l) => l.dataset.modele)), modeles.map((m) => m.cle));
    assert.equal(await page.locator('#plListe .pl-modele [data-action="pl-modele-dupliquer"]').count(), modeles.length);
    // Rien du tout : pas de sections qui disent trois fois « rien ».
    assert.equal(await page.locator('#plListe [data-sec="a_toi"]').isHidden(), true);
  });

  test('E-LST-01 Dev IA → Pipelines : le sous-onglet, puis « à toi », « en cours », « finis » et les pipelines', async () => {
    const p = outil.creer([['l1a']], [['depart', 'fait', 'l1a']], { nom: 'Liste un' });
    await relire(page);
    await ligne(p.uid).waitFor();
    assert.equal(await page.locator('#tab-task .subnav [data-vue="pipelines"]').isVisible(), true);
    assert.equal(await page.locator('#tab-task .subnav [data-vue="pipelines"].active').count(), 1);
    for (const sec of ['a_toi', 'en_cours', 'finis', 'pipelines']) {
      assert.equal(await page.locator(`#plListe [data-sec="${sec}"]`).isVisible(), true, `section ${sec}`);
    }
    assert.equal(await page.locator('#taskList').isHidden(), true, 'la liste des sessions cède la place');
  });

  test('E-LST-02 recherche d’un pipeline : un filtre qui masque, sans retirer les lignes', async () => {
    const a = outil.creer([['l2a']], [['depart', 'fait', 'l2a']], { nom: 'Alpha recherche' });
    const b = outil.creer([['l2b']], [['depart', 'fait', 'l2b']], { nom: 'Beta recherche' });
    await relire(page);
    await ligne(b.uid).waitFor();
    await page.locator('#plRecherche').fill('alpha');
    await ligne(b.uid).waitFor({ state: 'hidden' });
    assert.equal(await ligne(a.uid).isVisible(), true);
    assert.equal(await ligne(b.uid).count(), 1, 'masquée, pas retirée');
    await page.locator('#plRecherche').fill('');
    await ligne(b.uid).waitFor({ state: 'visible' });
  });

  test('E-LST-03 E-LST-04 le badge du menu et du sous-onglet compte les « à toi » ; répondre depuis la liste fait partir la carte et repartir le lancement', async () => {
    const p = outil.creer([['l4a'], ['l4accord', 'approbation', { texte: 'Base rouge : continuer ?' }], ['l4b']],
      [['depart', 'fait', 'l4a'], ['l4a', 'fait', 'l4accord'], ['l4accord', 'continuer', 'l4b']], { nom: 'Approbation liste' });
    outil.programmer('l4a', { issue: 'fait' });
    outil.poser('l4b', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    assert.equal((await e.lire(run)).etat, 'a_toi');
    await relire(page);
    const carte = () => page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"]`);
    await carte().waitFor();
    assert.equal(await carte().getAttribute('data-etat'), 'a_toi');
    assert.equal(await carte().getAttribute('data-uid'), p.uid);
    // E-LST-03 : les deux badges valent le nombre de « à toi ».
    await page.waitForFunction(() => { const b = document.querySelector('#plCompteAToi'); return !b.hidden && b.textContent === '1'; });
    await page.waitForFunction(() => { const b = document.querySelector('#navATOiTask'); return !b.hidden && b.textContent === '1'; });
    // E-LST-04 : la réponse sur place.
    await carte().locator('[data-action="pl-continuer"]').click();
    await carte().waitFor({ state: 'detached' });
    const v = await e.attendreRun(run, (x) => x.etat === 'en_cours' && x.passages.some((q) => q.cle === 'l4b'), 'le lancement repart sur le nœud suivant');
    assert.equal(v.passages.find((q) => q.cle === 'l4accord').issue, 'continuer');
    // …et les badges retombent sans autre geste.
    await page.waitForFunction(() => document.querySelector('#plCompteAToi').hidden);
    await page.waitForFunction(() => document.querySelector('#navATOiTask').hidden);
    await e.arreter(run);
  });

  test('E-LST-05 la ligne compacte d’un lancement : les nœuds parcourus, dans l’ordre, et le compteur de boucle', async () => {
    const p = outil.creer([['l5x'], ['l5y']], [['depart', 'fait', 'l5x'], ['l5x', 'fait', 'l5y'], ['l5y', 'echec', 'l5x', { max: 2 }]], { nom: 'Boucle liste' });
    outil.programmer('l5x', { issue: 'fait' });
    // Premier passage : échec (la boucle est empruntée) ; au second, le nœud tourne.
    outil.programmer('l5y', (ctx) => (ctx.tour === 1 ? { issue: 'echec' } : {}));
    outil.poser('l5y', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    const v = await e.lire(run);
    assert.equal(v.etat, 'en_cours');
    await relire(page);
    const rang = `#plListe [data-sec="en_cours"] .pl-run[data-run="${run}"]`;
    await page.locator(rang).waitFor();
    assert.deepEqual(await page.$$eval(`${rang} .pl-n[data-cle]`, (ns) => ns.map((n) => n.dataset.cle)), v.parcours.map((x) => x.cle));
    assert.deepEqual(v.parcours.map((x) => x.cle), ['depart', 'l5x', 'l5y', 'l5x', 'l5y']);
    assert.equal(await page.locator(`${rang} .pl-n[data-cle]`).last().getAttribute('data-etat'), 'en_cours');
    assert.equal((await page.locator(`${rang} [data-boucle]`).innerText()).trim(), '↺ 1/2');
    assert.equal(await page.locator(rang).getAttribute('data-uid'), p.uid);
    await e.arreter(run);
  });

  test('E-LST-06 « Dupliquer » : l’éditeur s’ouvre sur la copie', async () => {
    const p = outil.creer([['l6a']], [['depart', 'fait', 'l6a']], { nom: 'À dupliquer' });
    await relire(page);
    await ligne(p.uid).locator('[data-action="pl-dupliquer"]').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.waitForFunction(() => document.querySelector('#plEditeurNom').value === 'À dupliquer (copie)');
    const copie = (await e.pipelines()).find((x) => x.name === 'À dupliquer (copie)');
    assert.ok(copie, 'la copie existe');
    assert.notEqual(copie.uid, p.uid);
    assert.equal(await page.evaluate(() => PL_FEN.uid), copie.uid, 'la fenêtre porte la copie, pas l’original');
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  });

  test('E-LST-07 « Supprimer » : la confirmation dit le nombre de lancements ; refus tant que l’un tourne', async () => {
    const p = outil.creer([['l7a']], [['depart', 'fait', 'l7a']], { nom: 'À supprimer' });
    outil.poser('l7a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    await ligne(p.uid).locator('[data-action="pl-supprimer"]').click();
    await page.locator('#confirmModal:not([hidden])').waitFor();
    assert.match(await page.locator('#confirmText').innerText(), /\b1 lancement\b/);
    await page.locator('#confirmOk').click();
    // Le refus : une seconde fenêtre le dit, et le pipeline est toujours là.
    await page.waitForFunction(() => !document.querySelector('#confirmModal').hidden && /refus/i.test(document.querySelector('#confirmTitle').textContent));
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    assert.ok((await e.pipelines()).some((x) => x.uid === p.uid), 'refusé : toujours là');

    await e.arreter(run);
    await e.attendreRun(run, (x) => x.etat === 'arrete' || x.etat === 'termine', 'le lancement ne tourne plus');
    await ligne(p.uid).locator('[data-action="pl-supprimer"]').click();
    await page.locator('#confirmModal:not([hidden])').waitFor();
    assert.match(await page.locator('#confirmText').innerText(), /\b1 lancement\b/);
    await page.locator('#confirmOk').click();
    await ligne(p.uid).waitFor({ state: 'detached' });
    await attendreServeur(async () => !(await e.pipelines()).some((x) => x.uid === p.uid), 'le pipeline est supprimé');
  });

  test('E-LST-08 « Finis » : vingt affichés au plus ; « Tout voir » ouvre l’historique, avec recherche et filtre par état', async () => {
    const p = outil.creer([['l8a']], [['depart', 'fait', 'l8a']], { nom: 'Vingt-deux fois' });
    outil.programmer('l8a', { issue: 'fait' });
    for (let i = 0; i < 22; i += 1) await outil.lancer(p.uid);
    const total = (await e.app.api('GET', `/api/pipeline-runs?uid=${p.uid}&etat=termine`)).body.total;
    assert.equal(total, 22);
    await relire(page);
    await page.waitForFunction(() => document.querySelectorAll('#plListe [data-sec="finis"] .pl-fini').length === 20);
    await page.locator('#plListe [data-action="pl-tout-voir"]').click();
    await page.locator('#plHistoModal:not([hidden])').waitFor();
    await page.locator('#plHistoRecherche').fill('Vingt-deux');
    await page.waitForFunction((uid) => {
      const rs = [...document.querySelectorAll('#plHistoListe .pl-rang')];
      return rs.length === 22 && rs.every((r) => r.dataset.uid === uid && r.dataset.etat === 'termine');
    }, p.uid);
    // Le filtre par état : aucun de ces vingt-deux n'est arrêté.
    await page.locator('#plHistoModal [data-action="pl-histo-etat"][data-etat="arrete"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#plHistoListe .pl-rang').length === 0 && !!document.querySelector('#plHistoListe .pl-vide'));
    await page.locator('#plHistoModal [data-action="pl-histo-etat"][data-etat="termine"]').click();
    await page.waitForFunction(() => document.querySelectorAll('#plHistoListe .pl-rang').length === 22);
    await page.locator('#plHistoModal [data-action="pl-histo-fermer"]').click();
    await page.locator('#plHistoModal').waitFor({ state: 'hidden' });
  });

  test('E-LST-10 « Exporter » télécharge le fichier ; « Importer » crée le pipeline', async () => {
    const p = outil.creer([['l10a']], [['depart', 'fait', 'l10a']], { nom: 'À exporter' });
    await relire(page);
    const [dl] = await Promise.all([page.waitForEvent('download'), ligne(p.uid).locator('[data-action="pl-exporter"]').click()]);
    const fichier = fichierTemporaire('export.json');
    await dl.saveAs(fichier);
    assert.match(dl.suggestedFilename(), /^pipeline-.*\.json$/);
    const doc = JSON.parse(fs.readFileSync(fichier, 'utf8'));
    assert.equal(doc.mergerie_pipeline, 1);
    assert.equal(doc.name, 'À exporter');
    assert.deepEqual(doc.definition.noeuds.map((n) => n.cle), ['depart', 'l10a']);

    doc.name = 'Reçu d’un collègue';
    fs.writeFileSync(fichier, JSON.stringify(doc));
    await page.locator('#plImportFichier').setInputFiles(fichier);
    let importe;
    await attendreServeur(async () => { importe = (await e.pipelines()).find((x) => x.name === 'Reçu d’un collègue'); return !!importe; }, 'le pipeline importé existe');
    await ligne(importe.uid).waitFor();
    const plein = (await e.app.api('GET', `/api/pipelines/${importe.uid}`)).body;
    assert.deepEqual(plein.definition.noeuds.map((n) => n.cle), ['depart', 'l10a']);
  });

  test('aucune erreur de page pendant le parcours', () => { assert.deepEqual(e.erreurs, []); });
});
