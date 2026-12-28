'use strict';
/* DEV IA → PIPELINES : LA LISTE, À L'ÉCRAN (catalogue E-LST de `pipeline/pipeline.md`).
 *
 * L'état vide et ses modèles, les sections « à toi / en cours », les finis dépliés sous leur pipeline, la recherche
 * qui masque, le badge du menu et du sous-onglet, la réponse sur place, la ligne compacte d'un lancement, dupliquer,
 * supprimer, l'historique, importer et exporter — et les gestes qui se voient au clic, avant la réponse du serveur. Lancements sans agent ni forge : `test.etape` (son état est posé par le test) et le vrai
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

  test('E-LST-01 Dev IA → Pipelines : le sous-onglet, puis « à toi », « en cours » et les pipelines — sans section « finis »', async () => {
    const p = outil.creer([['l1a']], [['depart', 'fait', 'l1a']], { nom: 'Liste un' });
    await relire(page);
    await ligne(p.uid).waitFor();
    assert.equal(await page.locator('#tab-task .subnav [data-vue="pipelines"]').isVisible(), true);
    assert.equal(await page.locator('#tab-task .subnav [data-vue="pipelines"].active').count(), 1);
    for (const sec of ['a_toi', 'en_cours', 'pipelines']) {
      assert.equal(await page.locator(`#plListe [data-sec="${sec}"]`).isVisible(), true, `section ${sec}`);
    }
    assert.equal(await page.locator('#plListe [data-sec="finis"]').count(), 0, 'les finis vivent sous leur pipeline');
    assert.equal(await ligne(p.uid).locator('[data-action="pl-finis"]').count(), 0, 'jamais lancé : rien à déplier');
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

  test('E-LST-08 les finis sous leur pipeline : dix au plus, repliables ; la suite ouvre l’historique de CE pipeline, avec filtre par état', async () => {
    const p = outil.creer([['l8a']], [['depart', 'fait', 'l8a']], { nom: 'Vingt-deux fois' });
    outil.programmer('l8a', { issue: 'fait' });
    for (let i = 0; i < 22; i += 1) await outil.lancer(p.uid);
    const total = (await e.app.api('GET', `/api/pipeline-runs?uid=${p.uid}&etat=termine`)).body.total;
    assert.equal(total, 22);
    await relire(page);
    const bascule = ligne(p.uid).locator('[data-action="pl-finis"]');
    assert.match(await bascule.innerText(), /\b22\b/);
    assert.equal(await bascule.getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#plListe .pl-fini').count(), 0, 'repliés tant qu’on ne demande rien');
    await bascule.click();
    await page.waitForFunction((uid) => document.querySelectorAll(`#plListe .pl-pl[data-uid="${uid}"] .pl-finis .pl-fini`).length === 10, p.uid);
    assert.equal(await ligne(p.uid).locator('[data-action="pl-finis"]').getAttribute('aria-expanded'), 'true');
    // Déplié, il le reste à la relecture de l'écran.
    await relire(page);
    assert.equal(await ligne(p.uid).locator('.pl-finis .pl-fini').count(), 10);
    // Replier, redéplier.
    await ligne(p.uid).locator('[data-action="pl-finis"]').click();
    await ligne(p.uid).locator('.pl-finis').waitFor({ state: 'detached' });
    await ligne(p.uid).locator('[data-action="pl-finis"]').click();
    await ligne(p.uid).locator('.pl-finis .pl-fini').first().waitFor();
    // Les douze autres : l'historique, déjà filtré sur ce pipeline.
    assert.match(await ligne(p.uid).locator('.pl-finis-pied [data-action="pl-tout-voir"]').innerText(), /\b12\b/);
    await ligne(p.uid).locator('.pl-finis-pied [data-action="pl-tout-voir"]').click();
    await page.locator('#plHistoModal:not([hidden])').waitFor();
    assert.equal(await page.locator('#plHistoRecherche').inputValue(), 'Vingt-deux fois');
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

  /* ---------- Ce qui suit : les gestes de la liste qui n'avaient pas encore leur test d'écran ---------- */

  const R = '#plEditeurCorps';
  const lancement = (id) => page.locator(`#plLancement[data-run="${id}"]:not([hidden])`);
  const finie = (run) => page.locator(`#plListe .pl-finis .pl-fini[data-run="${run}"]`);
  const HISTORIQUE = '#plListe [data-sec="pipelines"] .pl-tete-sec [data-action="pl-tout-voir"]';
  async function deplier(uid) {
    await ligne(uid).locator('[data-action="pl-finis"][aria-expanded="false"]').click();
    await ligne(uid).locator('.pl-finis .pl-fini').first().waitFor();
  }
  async function retourListe() {
    await page.locator('#plLancement [data-action="pl-retour-liste"]').click();
    await page.locator('#plListe:not([hidden])').waitFor();
    await page.locator('#plLancement').waitFor({ state: 'hidden' });
  }
  /* Fermer l'éditeur, changements compris (la confirmation, si elle vient, est acceptée). */
  async function fermerEditeur() {
    if (await page.locator('#plEditeurModal').isHidden()) return;
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.waitForFunction(() => document.querySelector('#plEditeurModal').hidden || !document.querySelector('#confirmModal').hidden);
    if (await page.locator('#confirmModal').isVisible()) await page.locator('#confirmOk').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  }
  async function fermerLancer() {
    await page.locator('#plLancerModal .pl-fen-pied [data-action="pl-lan-fermer"]').click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
  }
  /* Ouvrir un pipeline par son « Modifier », et retoucher le DESSIN (pas un champ) : un nœud sélectionné puis
     supprimé au clavier. Aucun `input` n'est émis : la fenêtre n'est pas « saisie », seul le dessin est modifié. */
  async function ouvrirEtRetoucher(uid, cle) {
    await ligne(uid).locator('[data-action="pl-modifier"]').click();
    await page.locator(`${R}.pl-editeur .pl-zone`).waitFor();
    await page.waitForFunction((u) => PL_FEN.uid === u, uid);
    await page.locator(`${R} [data-outil="tout"]`).click();
    await page.locator(`${R} .pl-noeud[data-cle="${cle}"] .pl-noeud-nom`).click();
    await page.locator(`${R} .pl-noeud[data-cle="${cle}"][data-sel]`).waitFor();
    await page.locator(`${R} .pl-zone`).focus();
    await page.keyboard.press('Delete');
    await page.locator(`${R} .pl-noeud[data-cle="${cle}"]`).waitFor({ state: 'detached' });
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '1', R);
  }
  /* Un pipeline à déclencheur automatique (un événement que personne n'émet) : la bascule « armé » paraît. */
  async function automatique(nom, type = 'test.etape') {
    const definition = {
      format: 1, formulaire: [],
      noeuds: [{ cle: 'depart', type: 'declencheur.evenement', nom: 'Événement', col: 0, lig: 0, params: { evenement: 'test.liste' } }, { cle: 'a', type, nom: 'a', col: 1, lig: 0, params: {} }],
      fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'a' }],
    };
    const r = await e.app.api('POST', '/api/pipelines', { name: nom, definition });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
    return r.body.uid;
  }
  const arme = async (uid) => (await e.pipelines()).find((x) => x.uid === uid).enabled;

  test('E-LST-02 L4 recherche sans résultat : « aucun pipeline » paraît, et s’efface avec la recherche', async () => {
    const p = outil.creer([['l4r']], [['depart', 'fait', 'l4r']], { nom: 'Gamma recherche' });
    await relire(page);
    await ligne(p.uid).waitFor();
    await page.locator('#plRecherche').fill('zzz-introuvable');
    await page.locator('#plListe [data-no-match]').waitFor({ state: 'visible' });
    assert.equal(await ligne(p.uid).isHidden(), true);
    await page.locator('#plRecherche').fill('');
    await page.locator('#plListe [data-no-match]').waitFor({ state: 'hidden' });
    await ligne(p.uid).waitFor({ state: 'visible' });
  });

  test('E-LST-10 L12 L13 « Importer » ouvre le choix du fichier ; un dépôt inconnu ici est listé, et « Ouvrir » mène à l’éditeur', async () => {
    const doc = {
      mergerie_pipeline: 1, name: 'Venu d’un autre poste',
      definition: {
        format: 1, formulaire: [],
        noeuds: [{ cle: 'depart', type: 'declencheur.evenement', nom: 'Événement', col: 0, lig: 0, params: { evenement: 'test.liste', depots: [{ depot: 'gitlab:autre/poste' }] } },
          { cle: 'i1', type: 'test.etape', nom: 'i1', col: 1, lig: 0, params: {} }],
        fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'i1' }],
      },
    };
    const fichier = fichierTemporaire('ailleurs.json');
    fs.writeFileSync(fichier, JSON.stringify(doc));
    const [choix] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#plListe [data-action="pl-importer"]').click()]);
    assert.equal(choix.isMultiple(), false);
    await choix.setFiles(fichier);
    await page.locator('#confirmModal:not([hidden]) #confirmBody .pl-rechoisir li').first().waitFor();
    const lignes = await page.$$eval('#confirmBody .pl-rechoisir li', (ls) => ls.map((l) => l.textContent));
    assert.equal(lignes.length, 1);
    assert.match(lignes[0], /gitlab:autre\/poste/);
    let importe;
    await attendreServeur(async () => { importe = (await e.pipelines()).find((x) => x.name === 'Venu d’un autre poste'); return !!importe; }, 'le pipeline importé existe');
    assert.equal(importe.draft, true, 'un dépôt à re-choisir : brouillon');
    await page.locator('#confirmOk').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.waitForFunction((u) => PL_FEN.uid === u && document.querySelector('#plEditeurNom').value === 'Venu d’un autre poste', importe.uid);
    await fermerEditeur();
  });

  test('E-LST-10 L14 importer un fichier illisible : un toast d’erreur, aucun pipeline créé', async () => {
    const avant = (await e.pipelines()).length;
    const fichier = fichierTemporaire('illisible.json');
    fs.writeFileSync(fichier, 'pas du json {');
    await page.locator('#plImportFichier').setInputFiles(fichier);
    await page.locator('.toast.err', { hasText: 'pas un export de pipeline lisible' }).waitFor();
    // Refusé avant tout appel : le compte est déjà définitif quand le toast paraît.
    assert.equal((await e.pipelines()).length, avant);
  });

  test('E-LST-07 L16 suppression refusée (un lancement tourne) : « Ouvrir le lancement » ouvre CE lancement', async () => {
    const p = outil.creer([['l16a']], [['depart', 'fait', 'l16a']], { nom: 'Refus puis ouvrir' });
    outil.poser('l16a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    await ligne(p.uid).locator('[data-action="pl-supprimer"]').click();
    await page.locator('#confirmModal:not([hidden])').waitFor();
    await page.locator('#confirmOk').click();
    await page.waitForFunction(() => !document.querySelector('#confirmModal').hidden && /refus/i.test(document.querySelector('#confirmTitle').textContent));
    await page.locator('#confirmOk').click();
    await lancement(run).waitFor();
    assert.equal(await page.locator('#plListe').isHidden(), true);
    assert.ok((await e.pipelines()).some((x) => x.uid === p.uid), 'toujours là');
    await e.arreter(run);
    await retourListe();
  });

  test('E-LST L17 armer puis désarmer le déclencheur automatique : l’API suit, et `aria-pressed` aussi', async () => {
    const uid = await automatique('Armable');
    await relire(page);
    const bascule = (on) => ligne(uid).locator(`[data-action="pl-armer"][aria-pressed="${on}"]`);
    await bascule('false').waitFor();
    await bascule('false').click();
    await attendreServeur(async () => (await arme(uid)) === true, 'le déclencheur est armé');
    await bascule('true').waitFor();
    await bascule('true').click();
    await attendreServeur(async () => (await arme(uid)) === false, 'le déclencheur est désarmé');
    await bascule('false').waitFor();
  });

  test('E-LST L18 armer un dessin qui écrit dehors : le refus l’explique, « Modifier » ouvre l’éditeur, rien n’est armé', async () => {
    const uid = await automatique('Écrit dehors', 'test.ecrit');
    await relire(page);
    await ligne(uid).locator('[data-action="pl-armer"][aria-pressed="false"]').click();
    await page.waitForFunction(() => !document.querySelector('#confirmModal').hidden && /armé|armed/i.test(document.querySelector('#confirmTitle').textContent));
    await page.locator('#confirmOk').click();
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.waitForFunction((u) => PL_FEN.uid === u, uid);
    assert.equal(await arme(uid), false);
    await fermerEditeur();
    await ligne(uid).locator('[data-action="pl-armer"][aria-pressed="false"]').waitFor();
  });

  test('E-LST-09 L23 « Dupliquer » un modèle livré : un pipeline neuf, l’éditeur ouvert sur la copie', async () => {
    const avant = new Set((await e.pipelines()).map((x) => x.uid));
    const modele = page.locator('#plListe .pl-modele').first();
    const cle = await modele.getAttribute('data-modele');
    await modele.locator('[data-action="pl-modele-dupliquer"]').click();
    let copie;
    await attendreServeur(async () => { copie = (await e.pipelines()).find((x) => !avant.has(x.uid)); return !!copie; }, 'la copie du modèle existe');
    assert.equal(copie.builtin, false, `copie de ${cle} : modifiable`);
    await page.locator('#plEditeurModal:not([hidden])').waitFor();
    await page.waitForFunction((u) => PL_FEN.uid === u && PL_FEN.mode === 'pipeline', copie.uid);
    await ligne(copie.uid).waitFor();
    await fermerEditeur();
  });

  test('E-LST L25 L26 « Arrêter » depuis « en cours » : arrêté, son pipeline se déplie sur lui ; « Reprendre » le fait repartir', async () => {
    const p = outil.creer([['l25a']], [['depart', 'fait', 'l25a']], { nom: 'Arrêter et reprendre' });
    outil.poser('l25a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    const enCours = page.locator(`#plListe [data-sec="en_cours"] .pl-run[data-run="${run}"]`);
    await enCours.locator('[data-action="pl-arreter"]').click();
    await e.attendreRun(run, (v) => v.etat === 'arrete', 'le lancement est arrêté');
    await enCours.waitFor({ state: 'detached' });
    await finie(run).locator('[data-action="pl-reprendre"]').click();
    const v = await e.attendreRun(run, (x) => x.etat !== 'arrete', 'le lancement est repris');
    assert.equal(v.etat, 'en_cours');
    await page.locator(`#plListe [data-sec="en_cours"] .pl-run[data-run="${run}"]`).waitFor();
    await e.arreter(run);
  });

  test('E-LST L27 « Relancer » une ligne finie : la fenêtre « Lancer » préremplie des entrées de CE lancement', async () => {
    const p = outil.creer([['l27a']], [['depart', 'fait', 'l27a']], { nom: 'Relancer depuis la liste', formulaire: [{ cle: 'note', type: 'texte', libelle: 'Note' }] });
    outil.programmer('l27a', { issue: 'fait' });
    const run = await outil.lancer(p.uid, { note: 'Bonjour la liste' });
    assert.equal((await e.lire(run)).etat, 'termine');
    await relire(page);
    await deplier(p.uid);
    await finie(run).locator('[data-action="pl-relancer"]').click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await page.waitForFunction(() => { const t = document.querySelector('#plLancerForm [data-champ="note"] .pl-f-texte'); return t && t.value === 'Bonjour la liste'; });
    assert.match(await page.locator('#plLancerTitre').innerText(), new RegExp(`#${run}\\b`));
    await fermerLancer();
  });

  test('E-LST L28 L29 le titre d’une ligne finie, puis le « #id » du dernier lancement d’un pipeline, ouvrent ce lancement', async () => {
    const p = outil.creer([['l28a']], [['depart', 'fait', 'l28a']], { nom: 'Ouvrir par le titre' });
    outil.programmer('l28a', { issue: 'fait' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    await deplier(p.uid);
    await finie(run).locator('.pl-lien-titre').click();
    await lancement(run).waitFor();
    await retourListe();
    const dernier = ligne(p.uid).locator('.pl-dernier [data-action="pl-ouvrir-lancement"]');
    assert.equal((await dernier.innerText()).trim(), `#${run}`);
    await dernier.click();
    await lancement(run).waitFor();
    await retourListe();
  });

  test('E-LST-08 L39 l’historique par pages de cinquante : « Afficher la suite » charge le reste, puis disparaît', async () => {
    const p = outil.creer([['l39a']], [['depart', 'fait', 'l39a']], { nom: 'Cinquante et un' });
    outil.programmer('l39a', { issue: 'fait' });
    // 51 lancements par le moteur en processus (instantanés) : le moyen le moins cher qui soit un vrai lancement.
    for (let i = 0; i < 51; i += 1) await outil.lancer(p.uid);
    assert.equal((await e.app.api('GET', `/api/pipeline-runs?uid=${p.uid}`)).body.total, 51);
    await relire(page);
    await page.locator(HISTORIQUE).click();
    await page.locator('#plHistoModal:not([hidden])').waitFor();
    assert.equal(await page.locator('#plHistoRecherche').inputValue(), '', 'depuis l’en-tête : tout l’historique');
    await page.locator('#plHistoRecherche').fill('Cinquante et un');
    // Le total dit 51 : c'est la réponse de LA recherche (sans elle, il en compte bien plus).
    await page.waitForFunction((uid) => {
      const rs = [...document.querySelectorAll('#plHistoListe .pl-rang')];
      return /\b51\b/.test(document.querySelector('#plHistoTotal').textContent) && rs.length === 50 && rs.every((r) => r.dataset.uid === uid);
    }, p.uid);
    await page.locator('#plHistoPlus').waitFor({ state: 'visible' });
    await page.locator('#plHistoPlus').click();
    await page.waitForFunction(() => document.querySelectorAll('#plHistoListe .pl-rang').length === 51);
    await page.locator('#plHistoPlus').waitFor({ state: 'hidden' });
    const ids = await page.$$eval('#plHistoListe .pl-rang', (rs) => rs.map((r) => Number(r.dataset.run)));
    assert.equal(new Set(ids).size, 51, 'aucun lancement en double');
    await page.locator('#plHistoModal [data-action="pl-histo-fermer"]').click();
    await page.locator('#plHistoModal').waitFor({ state: 'hidden' });
  });

  test('E-LST-08 L40 l’historique : « Ouvrir » et « Relancer » ferment la fenêtre et mènent au bon lancement', async () => {
    const p = outil.creer([['l40a']], [['depart', 'fait', 'l40a']], { nom: 'Historique ouvrir' });
    outil.programmer('l40a', { issue: 'fait' });
    const premier = await outil.lancer(p.uid);
    const second = await outil.lancer(p.uid);
    const ouvrirHisto = async () => {
      await page.locator(HISTORIQUE).click();
      await page.locator('#plHistoModal:not([hidden])').waitFor();
      await page.locator('#plHistoRecherche').fill('Historique ouvrir');
      await page.waitForFunction((uid) => {
        const rs = [...document.querySelectorAll('#plHistoListe .pl-rang')];
        return rs.length === 2 && rs.every((r) => r.dataset.uid === uid);
      }, p.uid);
    };
    await relire(page);
    await ouvrirHisto();
    // Le plus ancien, pas le premier de la liste : c'est bien CELUI-LÀ qui s'ouvre.
    await page.locator(`#plHistoListe .pl-rang[data-run="${premier}"] .pl-actions [data-action="pl-ouvrir-lancement"]`).click();
    await lancement(premier).waitFor();
    await page.locator('#plHistoModal').waitFor({ state: 'hidden' });
    await retourListe();

    await ouvrirHisto();
    await page.locator(`#plHistoListe .pl-rang[data-run="${second}"] [data-action="pl-relancer"]`).click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await page.locator('#plHistoModal').waitFor({ state: 'hidden' });
    await page.waitForFunction((id) => PL_LAN.source === id, second);
    assert.match(await page.locator('#plLancerTitre').innerText(), new RegExp(`#${second}\\b`));
    await fermerLancer();
  });

  /* ---------- Un geste se voit au clic : l'écran n'attend pas la réponse du serveur ---------- */

  /* Retenir les requêtes d'un chemin : `lacher()` les laisse passer, `refuser(statut, corps)` y répond à la place du serveur. */
  async function retenir(motif) {
    const tenues = [];
    await page.route(motif, async (route) => { if (route.request().method() !== 'POST') return route.continue(); return new Promise((ok) => { tenues.push({ route, ok }); }); });
    const attendre = async () => { while (!tenues.length) await new Promise((r) => setImmediate(r)); return tenues.shift(); };
    return {
      async lacher() { const t = await attendre(); await t.route.continue(); t.ok(); await page.unroute(motif); },
      async refuser(statut, corps) { const t = await attendre(); await t.route.fulfill({ status: statut, contentType: 'application/json', body: JSON.stringify(corps) }); t.ok(); await page.unroute(motif); },
    };
  }
  function approbation(prefixe, nom) {
    const p = outil.creer([[`${prefixe}a`], [`${prefixe}ok`, 'approbation', { texte: 'Continuer ?' }], [`${prefixe}b`]],
      [['depart', 'fait', `${prefixe}a`], [`${prefixe}a`, 'fait', `${prefixe}ok`], [`${prefixe}ok`, 'continuer', `${prefixe}b`]], { nom });
    outil.programmer(`${prefixe}a`, { issue: 'fait' });
    outil.poser(`${prefixe}b`, { etat: 'en_cours' });
    return p;
  }

  test('E-LST I1 « Continuer » : la carte part et le badge retombe AU CLIC, avant la réponse ; le lancement se lit « en cours »', async () => {
    const p = approbation('i1', 'Immédiat continuer');
    const run = await outil.lancer(p.uid);
    await relire(page);
    const carte = page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"]`);
    await carte.waitFor();
    await page.waitForFunction(() => document.querySelector('#plCompteAToi').textContent === '1');
    const porte = await retenir('**/api/pipeline-runs/*/nodes/*/answer');
    await carte.locator('[data-action="pl-continuer"]').click();
    // Le serveur n'a encore rien reçu : c'est l'écran qui a pris les devants.
    await page.waitForFunction((id) => !document.querySelector(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${id}"]`), run);
    await page.waitForFunction(() => document.querySelector('#plCompteAToi').hidden);
    await page.locator(`#plListe [data-sec="en_cours"] .pl-run[data-run="${run}"]`).waitFor();
    assert.equal((await e.lire(run)).etat, 'a_toi', 'la réponse n’est pas encore arrivée au serveur');
    // Une relecture pendant l'attente ne ramène pas la carte.
    await page.evaluate(() => plCharger());
    assert.equal(await page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"]`).count(), 0);
    await porte.lacher();
    await e.attendreRun(run, (x) => x.etat === 'en_cours', 'le lancement est reparti');
    await page.waitForFunction(() => PL.partis.size === 0);
    await e.arreter(run);
  });

  test('E-LST I2 réponse refusée par le serveur : la carte revient, le badge aussi, et le refus est dit', async () => {
    const p = approbation('i2', 'Immédiat refusé');
    const run = await outil.lancer(p.uid);
    await relire(page);
    const carte = page.locator(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${run}"]`);
    await carte.waitFor();
    const porte = await retenir('**/api/pipeline-runs/*/nodes/*/answer');
    await carte.locator('[data-action="pl-continuer"]').click();
    await page.waitForFunction((id) => !document.querySelector(`#plListe [data-sec="a_toi"] .pl-atoi[data-run="${id}"]`), run);
    await porte.refuser(500, { error: 'Le serveur dit non.' });
    await carte.waitFor();
    await page.waitForFunction(() => document.querySelector('#plCompteAToi').textContent === '1' && !document.querySelector('#plCompteAToi').hidden);
    await page.locator('.toast', { hasText: 'Le serveur dit non.' }).first().waitFor();
    assert.equal((await e.lire(run)).etat, 'a_toi');
    assert.equal(await page.evaluate(() => PL.partis.size), 0);
    await e.arreter(run);
  });

  test('E-LST I3 « Arrêter » : la ligne quitte « en cours » au clic ; refusé, elle y revient', async () => {
    const p = outil.creer([['i3a']], [['depart', 'fait', 'i3a']], { nom: 'Immédiat arrêter' });
    outil.poser('i3a', { etat: 'en_cours' });
    const run = await outil.lancer(p.uid);
    await relire(page);
    const enCours = page.locator(`#plListe [data-sec="en_cours"] .pl-run[data-run="${run}"]`);
    await enCours.waitFor();
    let porte = await retenir('**/api/pipeline-runs/*/stop');
    await enCours.locator('[data-action="pl-arreter"]').click();
    await enCours.waitFor({ state: 'detached' });
    assert.equal((await e.lire(run)).etat, 'en_cours', 'l’arrêt n’est pas encore arrivé au serveur');
    await porte.refuser(500, { error: 'Arrêt impossible.' });
    await enCours.waitFor();
    assert.equal(await page.evaluate(() => PL.arretes.size), 0);
    // Cette fois le serveur répond : arrêté pour de bon, et son pipeline déplié sur lui.
    porte = await retenir('**/api/pipeline-runs/*/stop');
    await enCours.locator('[data-action="pl-arreter"]').click();
    await enCours.waitFor({ state: 'detached' });
    await porte.lacher();
    await e.attendreRun(run, (v) => v.etat === 'arrete', 'le lancement est arrêté');
    await finie(run).locator('[data-action="pl-reprendre"]').waitFor();
  });

  test('E-LST I4 « Lancer » : la fenêtre s’efface au clic, « démarrage… » tient la place ; refusé, la fenêtre revient avec sa saisie', async () => {
    const p = outil.creer([['i4a']], [['depart', 'fait', 'i4a']], { nom: 'Immédiat lancer', formulaire: [{ cle: 'note', type: 'texte', libelle: 'Note' }] });
    outil.poser('i4a', { etat: 'en_cours' });
    await relire(page);
    await ligne(p.uid).locator('[data-action="pl-lancer"]').click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await page.locator('#plLancerForm [data-champ="note"] .pl-f-texte').fill('Gardée');
    const go = page.locator('#plLancerModal [data-action="pl-lan-go"][data-enregistrer="non"]');
    let porte = await retenir(`**/api/pipelines/${p.uid}/runs`);
    await go.click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    const partant = page.locator('#plListe [data-sec="en_cours"] .pl-partant', { hasText: 'Immédiat lancer' });
    await partant.waitFor();
    assert.equal((await e.app.api('GET', `/api/pipeline-runs?uid=${p.uid}`)).body.total, 0, 'rien n’est encore lancé');
    await porte.refuser(400, { error: 'Lancement refusé.' });
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    await partant.waitFor({ state: 'detached' });
    assert.match(await page.locator('#plLancerRefus').innerText(), /Lancement refusé\./);
    assert.equal(await page.locator('#plLancerForm [data-champ="note"] .pl-f-texte').inputValue(), 'Gardée');
    // Second essai, accepté : l'écran du lancement s'ouvre.
    porte = await retenir(`**/api/pipelines/${p.uid}/runs`);
    await go.click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
    await partant.waitFor();
    await porte.lacher();
    await page.locator('#plLancement:not([hidden])').waitFor();
    const run = Number(await page.locator('#plLancement').getAttribute('data-run'));
    assert.equal((await e.lire(run)).entrees.note, 'Gardée');
    assert.equal(await page.evaluate(() => PL.partants.length), 0);
    await retourListe();
    await e.arreter(run);
  });

  test('E-LST F12 un clic au fond de l’éditeur, dessin modifié : la confirmation ; « Annuler » garde la fenêtre et le dessin', async () => {
    const p = outil.creer([['f12a'], ['f12b']], [['depart', 'fait', 'f12a'], ['f12a', 'fait', 'f12b']], { nom: 'Clic au fond' });
    await relire(page);
    await ouvrirEtRetoucher(p.uid, 'f12b');
    await page.locator('#plEditeurModal').click({ position: { x: 4, y: 4 } });
    await page.locator('#confirmModal:not([hidden])').waitFor();
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true, 'la fenêtre reste ouverte');
    assert.equal(await page.locator(R).getAttribute('data-modifie'), '1', 'le dessin modifié est toujours là');
    assert.equal(await page.locator(`${R} .pl-noeud[data-cle="f12b"]`).count(), 0);
    await fermerEditeur();
  });

  test('E-LST F14 ouvrir un autre pipeline, dessin modifié : « remplacer ? » — « Annuler » le garde, « OK » charge l’autre', async () => {
    const a = outil.creer([['f14a'], ['f14b']], [['depart', 'fait', 'f14a'], ['f14a', 'fait', 'f14b']], { nom: 'Remplacer A' });
    const b = outil.creer([['f14c']], [['depart', 'fait', 'f14c']], { nom: 'Remplacer B' });
    await relire(page);
    await ouvrirEtRetoucher(a.uid, 'f14b');
    // La fenêtre couvre la liste : on la réduit au dock (le dessin reste), puis on ouvre l'autre depuis la liste.
    const reduireEtOuvrirB = async () => {
      await page.locator('#plEditeurModal .modal-reduire').click();
      await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
      await ligne(b.uid).locator('[data-action="pl-modifier"]').click();
      await page.waitForFunction(() => !document.querySelector('#confirmModal').hidden && !document.querySelector('#plEditeurModal').hidden);
      assert.match(await page.locator('#confirmText').innerText(), /non enregistrés|unsaved/);
    };
    await reduireEtOuvrirB();
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    assert.equal(await page.evaluate(() => PL_FEN.uid), a.uid, 'Annuler : toujours A');
    assert.equal(await page.locator(R).getAttribute('data-modifie'), '1');
    assert.equal(await page.locator('#plEditeurNom').inputValue(), 'Remplacer A');

    await reduireEtOuvrirB();
    await page.locator('#confirmOk').click();
    await page.waitForFunction((u) => PL_FEN.uid === u && document.querySelector('#plEditeurNom').value === 'Remplacer B', b.uid);
    await page.locator(`${R} .pl-noeud[data-cle="f14c"]`).waitFor();
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '0', R);
    await fermerEditeur();
  });

  test('aucune erreur de page pendant le parcours', () => { assert.deepEqual(e.erreurs, []); });
});
