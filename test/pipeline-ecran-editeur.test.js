'use strict';
/* L'ÉDITEUR D'UN PIPELINE, À L'ÉCRAN (pipeline.md, catalogue E-EDT-01 à 28).
 *
 * Par le vrai écran — Dev IA → Pipelines → « Nouveau pipeline » / « Modifier » — et le composant de dessin que la
 * fenêtre y monte : poser, relier, régler, déplacer, annuler, enregistrer. Chaque geste est vérifié par son EFFET :
 * dans le DOM (`data-cle`, `data-de`, `data-max`…), dans le document de l'éditeur, puis par l'API une fois
 * enregistré — jamais sur une position en pixels, jamais après un délai. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { R, N, F, doc, DEPART, ecran } = require('./helpers/pipeline-editeur');

const { dispo } = navigateurDispo();

describe('Pipelines — l’éditeur à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let e; let catalogue;
  const erreurs = [];
  const chaine = () => doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'fais' } }), N('b', 'agent', 2, 0, { nom: 'B' }), N('c', 'sortie', 3, 0, { nom: 'C' })],
    [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b'), F('f3', 'b', 'fait', 'c')]);

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    const r1 = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/paiement' })).body.id;
    await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/facturation' });
    for (const name of ['lint', 'unitaires', 'e2e']) {
      await app.api('POST', '/api/verifiers', { name, kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0, repos: [{ repo_id: r1, mode: 'worktree' }] });
    }
    // Après `startApp()` : ce module charge `src/`. `test.etape` existe pour le serveur, mais l'API ne le publie pas.
    // eslint-disable-next-line global-require
    require('./helpers/pipeline-noeuds').installer();
    catalogue = (await app.api('GET', '/api/pipeline-node-types')).body;
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    page.on('pageerror', (x) => erreurs.push(x.message));
    e = ecran(app, page);
    await e.ouvrirOnglet();
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  test('E-EDT-01 — glisser un nœud de la palette sur le canevas pose une boîte, dans une case', async () => {
    await e.nouveau();
    const cible = await e.centre(e.zone);
    await e.glisser(await e.centre(e.palette('codage').locator('.pl-palette-nom')), { x: cible.x + 150, y: cible.y });
    await page.locator(`${R} .pl-noeud[data-type="codage"]`).waitFor();
    const cle = await page.locator(`${R} .pl-noeud[data-type="codage"]`).getAttribute('data-cle');
    const n = await e.noeud(cle);
    assert.equal(n.type, 'codage');
    assert.ok(Number.isInteger(n.col) && Number.isInteger(n.lig), 'une case (col, lig), pas des pixels');
    const cases = (await e.definition()).noeuds.map((x) => `${x.col}:${x.lig}`);
    assert.equal(new Set(cases).size, cases.length, 'deux nœuds ne partagent pas une case');
  });

  test('E-EDT-02 — tirer une flèche d’une issue vers un nœud : dessinée, puis relue par l’API après enregistrement', async () => {
    await e.nouveau();
    await e.palette('codage').locator('[data-ajouter]').click();
    await e.boite('codage').waitFor();
    await e.relier('depart', 'fait', 'codage');
    await page.locator(`${R} .pl-fleche[data-de="depart"][data-issue="fait"][data-vers="codage"]`).waitFor();
    const p = await e.enregistrer(`Relier ${Date.now()}`);
    assert.deepEqual(p.definition.fleches.map((f) => [f.de, f.issue, f.vers]), [['depart', 'fait', 'codage']]);
  });

  test('E-EDT-03 — cliquer un nœud ouvre son panneau, généré du catalogue : les champs du type', async () => {
    await e.ouvrir(chaine());
    for (const [cle, type] of [['a', 'codage'], ['b', 'agent'], ['c', 'sortie']]) {
      await e.selectionner(cle);
      const d = catalogue.types.find((t) => t.type === type);
      const params = (await e.noeud(cle)).params;
      const visibles = d.champs.filter((c) => {
        // Le champ « CLI » ne s'offre que s'il existe un autre binaire sur le poste (`pipeline-cli`) : ici, aucun.
        if (c.type === 'cli') return false;
        if (!c.visibleSi) return true;
        const v = params[c.visibleSi.cle] !== undefined ? params[c.visibleSi.cle] : d.champs.find((x) => x.cle === c.visibleSi.cle).defaut;
        return c.visibleSi.parmi ? c.visibleSi.parmi.includes(v) : v === c.visibleSi.vaut;
      }).map((c) => c.cle);
      assert.deepEqual(await e.panneau.locator('[data-champ]').evaluateAll((els) => els.map((x) => x.dataset.champ)), visibles, `champs de ${type}`);
      assert.deepEqual(await e.panneau.locator('[data-entree]').evaluateAll((els) => els.map((x) => x.dataset.entree)), d.entrees.map((x) => x.cle), `entrées de ${type}`);
      assert.deepEqual(await e.panneau.locator('[data-ensuite]').evaluateAll((els) => els.map((x) => x.dataset.ensuite)), d.issues.map((x) => x.cle), `issues de ${type}`);
    }
  });

  test('E-EDT-04 — modifier un champ, enregistrer, recharger : la valeur est là (API, puis écran)', async () => {
    const uid = await e.ouvrir(chaine());
    await e.selectionner('a');
    await e.panneau.locator('[data-champ="message_commit"] input').fill('feat: remise');
    const p = await e.enregistrer();
    assert.equal(p.definition.noeuds.find((n) => n.cle === 'a').params.message_commit, 'feat: remise');
    await e.modifier(uid);
    await e.selectionner('a');
    assert.equal(await e.panneau.locator('[data-champ="message_commit"] input').inputValue(), 'feat: remise');
  });

  test('E-EDT-05 — chaque type de champ : prompt (plein écran, variable), depots, branche, verificateurs, case, choix, nombre', async () => {
    const uid = await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A' }), N('v', 'verification', 2, 0, { nom: 'V' }), N('g', 'git', 3, 0, { nom: 'G' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'v'), F('f3', 'v', 'vert', 'g')], [{ cle: 'ticket', type: 'ticket', libelle: 'Ticket', obligatoire: false }]));
    // prompt : plein écran, insertion d'une variable (affichée par nom, écrite par clé)
    await e.selectionner('a');
    await e.panneau.locator('[data-champ="prompt"] [data-plein]').click();
    await page.locator('.pl-plein textarea').fill('Traite : ');
    await page.locator('.pl-plein [data-plein-var]').click();
    await page.locator('.pl-menu .pl-menu-cherche').fill('context');
    await page.locator('.pl-menu [data-rang]:visible').first().click();
    await page.locator('.pl-plein [data-plein-fermer]').click();
    await page.locator('.pl-plein').waitFor({ state: 'detached' });
    assert.equal((await e.noeud('a')).params.prompt, 'Traite : {{depart.ticket.context}}');
    assert.deepEqual(await e.panneau.locator('[data-champ="prompt"] .pl-var').allTextContents(), ['Départ.ticket.context']);
    // depots : un dépôt par combo à recherche, une branche en saisie libre
    await e.panneau.locator('[data-champ="depots"] [data-ajouter-depot]').click();
    await e.panneau.locator('[data-champ="depots"] [data-combo="pl-depot-id"]').fill('fact');
    await e.panneau.locator('[data-champ="depots"] .combo-opt[data-v="gitlab:grp/facturation"]').dispatchEvent('mousedown');
    await page.waitForFunction(() => ((PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'a').params.depots || [])[0] || {}).depot === 'gitlab:grp/facturation');
    await e.panneau.locator('[data-champ="depots"] [data-combo="pl-depot-head"]').click();
    await e.panneau.locator('[data-champ="depots"] [data-combo="pl-depot-head"]').fill('ai/remise');
    await e.panneau.locator('[data-champ="depots"] .combo-opt[data-v="ai/remise"]').dispatchEvent('mousedown');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'a').params.depots[0].head === 'ai/remise');
    // case, choix
    await e.panneau.locator('[data-champ="plan_d_abord"] input').click();
    await e.panneau.locator('[data-champ="mr"] select').selectOption('brouillon');
    // verificateurs : cochés et ordonnés ; nombre
    await e.selectionner('v');
    await e.panneau.locator('[data-verif="lint"]').click();
    await e.panneau.locator('[data-verif="e2e"]').click();
    await e.panneau.locator('[data-monter="e2e"]').click();
    await e.panneau.locator('[data-champ="essais"] [data-pas="1"]').click();
    // branche (nœud Git) : saisie libre, variables admises
    await e.selectionner('g');
    await e.panneau.locator('[data-champ="nom"] [data-combo="pl-branche"]').click();
    await e.panneau.locator('[data-champ="nom"] [data-combo="pl-branche"]').fill('release/{date}');
    await e.panneau.locator('[data-champ="nom"] .combo-opt[data-v="release/{date}"]').dispatchEvent('mousedown');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'g').params.nom === 'release/{date}');

    const p = await e.enregistrer();
    const par = Object.fromEntries(p.definition.noeuds.map((n) => [n.cle, n.params]));
    assert.deepEqual(par.a.depots, [{ depot: 'gitlab:grp/facturation', head: 'ai/remise' }]);
    assert.equal(par.a.plan_d_abord, true);
    assert.equal(par.a.mr, 'brouillon');
    assert.deepEqual(par.v.verificateurs, ['e2e', 'lint'], 'cochés, dans l’ordre choisi');
    assert.equal(par.v.essais, 3);
    assert.equal(par.g.nom, 'release/{date}');
    // relecture à l'écran
    await e.modifier(uid);
    await e.selectionner('v');
    await e.panneau.locator('[data-verif="e2e"]').waitFor();
    assert.deepEqual(await e.panneau.locator('.pl-verif[data-coche]').evaluateAll((els) => els.map((x) => x.dataset.nom)), ['e2e', 'lint']);
    assert.equal(await e.panneau.locator('[data-champ="essais"] input').inputValue(), '3');
    await e.selectionner('a');
    assert.equal(await e.panneau.locator('[data-champ="prompt"] textarea').inputValue(), 'Traite : {{depart.ticket.context}}');
    assert.equal(await e.panneau.locator('[data-champ="depots"] input.pl-depot-head').inputValue(), 'ai/remise');
    assert.equal(await e.panneau.locator('[data-champ="plan_d_abord"] input').isChecked(), true);
    assert.equal(await e.panneau.locator('[data-champ="mr"] select').inputValue(), 'brouillon');
  });

  test('E-EDT-06 — un champ de recherche sur chaque sélecteur de dépôts, de branches, de vérificateurs ; le filtre masque sans décocher', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { depots: [{ depot: 'gitlab:grp/paiement' }] } }), N('v', 'verification', 2, 0, { nom: 'V', params: { verificateurs: ['lint', 'e2e'] } }), N('g', 'git', 3, 0, { nom: 'G' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'v'), F('f3', 'v', 'vert', 'g')]));
    await e.selectionner('a');
    for (const combo of ['pl-depot-id', 'pl-depot-base', 'pl-depot-head']) assert.equal(await e.panneau.locator(`[data-champ="depots"] [data-combo="${combo}"]`).count(), 1, `recherche ${combo}`);
    await e.panneau.locator('[data-champ="depots"] [data-combo="pl-depot-id"]').fill('fact');
    await e.panneau.locator('[data-champ="depots"] .combo-opt[data-v]').first().waitFor();
    assert.deepEqual(await e.panneau.locator('[data-champ="depots"] .combo-opt[data-v]').evaluateAll((els) => els.map((x) => x.dataset.v)), ['gitlab:grp/facturation'], 'la recherche de dépôt filtre');
    await page.keyboard.press('Escape');
    await e.selectionner('g');
    for (const champ of ['nom', 'depuis']) assert.equal(await e.panneau.locator(`[data-champ="${champ}"] [data-combo="pl-branche"]`).count(), 1, `recherche de branche (${champ})`);
    await e.selectionner('v');
    await e.panneau.locator('[data-verif="lint"]').waitFor();
    await e.panneau.locator('.pl-verifs-filtre').fill('unit');
    assert.deepEqual(await e.panneau.locator('.pl-verif:visible').evaluateAll((els) => els.map((x) => x.dataset.nom)), ['unitaires']);
    assert.deepEqual((await e.noeud('v')).params.verificateurs, ['lint', 'e2e'], 'masqués, toujours cochés');
    await e.panneau.locator('[data-verif="unitaires"]').click();
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'v').params.verificateurs.length === 3);
    assert.deepEqual((await e.noeud('v')).params.verificateurs, ['lint', 'e2e', 'unitaires'], 'cocher sous filtre ajoute, sans rien retirer');
  });

  test('E-EDT-07 — entrée d’un nœud, « sortie de… » : seulement des nœuds en amont, du bon type', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('r', 'review', 2, 0, { nom: 'R' }), N('apres', 'git', 3, 0, { nom: 'Après' }), N('ailleurs', 'agent', 1, 1, { nom: 'Ailleurs' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'r'), F('f3', 'r', 'fait', 'apres')]));
    await e.selectionner('r');
    const options = await e.panneau.locator('[data-entree="perimetre"] option').evaluateAll((els) => els.map((x) => x.value).filter(Boolean));
    assert.deepEqual(options.sort(), ['a|perimetre', 'depart|perimetre'], 'amont seulement (ni « Après », ni « Ailleurs »), type périmètre seulement');
    await e.panneau.locator('[data-entree="perimetre"]').selectOption('depart|perimetre');
    assert.deepEqual((await e.noeud('r')).entrees, { perimetre: { de: 'depart', sortie: 'perimetre' } });
  });

  test('E-EDT-08 — renommer un nœud : la boîte et les variables affichées suivent, la clé ne bouge pas', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('b', 'agent', 2, 0, { nom: 'B', params: { demande: 'Résume {{a.resume}}' } })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b')]));
    await e.selectionner('a');
    await e.panneau.locator('[data-commun="nom"]').fill('Écrire le code');
    assert.equal(await e.nomDe('a').textContent(), 'Écrire le code');
    await e.selectionner('b');
    assert.deepEqual(await e.panneau.locator('[data-champ="demande"] .pl-var').allTextContents(), ['Écrire le code.resume']);
    assert.equal((await e.noeud('b')).params.demande, 'Résume {{a.resume}}', 'enregistrée par clé : renommer ne casse rien');
    assert.equal((await e.noeud('a')).cle, 'a');
  });

  test('E-EDT-09 — supprimer un nœud au milieu d’une chaîne raccorde les deux flèches', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('b');
    await page.keyboard.press('Delete');
    await e.boite('b').waitFor({ state: 'detached' });
    await page.locator(`${R} .pl-fleche[data-de="a"][data-issue="fait"][data-vers="c"]`).waitFor();
    assert.deepEqual((await e.definition()).fleches.map((f) => [f.de, f.vers]), [['depart', 'a'], ['a', 'c']]);
  });

  test('E-EDT-10 — supprimer un nœud cité par une variable : pastille d’erreur, enregistrable en brouillon, « Lancer » désactivé', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'agent', 1, 0, { nom: 'A', params: { profil: 'x', demande: 'x' } }), N('b', 'sortie', 2, 0, { nom: 'B', params: { variante: 'notifier', texte: 'Vu : {{a.rapport}}' } })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b')]));
    await e.selectionner('a');
    await page.keyboard.press('Delete');
    await e.boite('a').waitFor({ state: 'detached' });
    await e.valide();
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-erreur="erreur"] .pl-pastille`).waitFor();
    assert.ok((await e.validation()).erreurs.some((m) => m.cle === 'b' && /^variable-/.test(m.code)), 'l’erreur porte sur le nœud qui citait');
    const p = await e.enregistrer();
    assert.equal(p.draft, true, 'enregistré en brouillon');
    await e.fermer();
    await page.evaluate(() => plCharger({ force: true }));
    await page.locator(`#plListe .pl-pl[data-uid="${p.uid}"][data-etat="brouillon"]`).waitFor();
    assert.equal(await page.locator(`#plListe [data-action="pl-lancer"][data-uid="${p.uid}"]`).isDisabled(), true);
  });

  test('E-EDT-11 — dupliquer un nœud (Ctrl+D) ; copier-coller une sélection avec ses flèches internes, jusque dans un autre pipeline', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('b');
    await page.keyboard.press('Control+d');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.filter((n) => n.type === 'agent').length === 2);
    const copie = (await e.definition()).noeuds.filter((n) => n.type === 'agent').find((n) => n.cle !== 'b');
    assert.notEqual(copie.nom, 'B', 'un nom neuf');
    // deux nœuds et leur flèche interne, vers un autre pipeline
    await e.selectionner('a');
    await e.nomDe('b').click({ modifiers: ['Shift'] });
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-sel]`).waitFor();
    await page.keyboard.press('Control+c');
    await e.ouvrir(doc([DEPART()]));
    await e.touche('Control+v');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.length === 3);
    const d = await e.definition();
    assert.deepEqual(d.noeuds.map((n) => n.type).sort(), ['agent', 'codage', 'declencheur.manuel']);
    assert.equal(d.fleches.length, 1, 'la flèche interne est copiée, pas celles qui sortaient de la sélection');
    const parCle = Object.fromEntries(d.noeuds.map((n) => [n.cle, n.type]));
    assert.deepEqual([parCle[d.fleches[0].de], d.fleches[0].issue, parCle[d.fleches[0].vers]], ['codage', 'fait', 'agent']);
  });

  test('E-EDT-12 — changer de type : les flèches dont l’issue existe encore sont gardées, les autres retirées après confirmation', async () => {
    await e.ouvrir(doc([DEPART(), N('v', 'verification', 1, 0, { nom: 'V' }), N('x', 'sortie', 2, 0, { nom: 'X' }), N('y', 'sortie', 2, 1, { nom: 'Y' })],
      [F('f1', 'depart', 'fait', 'v'), F('f2', 'v', 'echec', 'x'), F('f3', 'v', 'branche_cassee', 'y')]));
    await e.selectionner('v');
    await e.panneau.locator('[data-pan="type"]').click();
    await e.choisirType('agent');
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert.equal((await e.noeud('v')).type, 'verification', 'rien ne change avant la confirmation');
    await page.locator('#confirmOk').click();
    await page.locator(`${R} .pl-noeud[data-cle="v"][data-type="agent"]`).waitFor();
    const d = await e.definition();
    assert.deepEqual(d.fleches.map((f) => f.id), ['f1', 'f2'], 'échec existe chez Agent, branche cassée non');
    assert.equal(d.noeuds.find((n) => n.cle === 'v').nom, 'V', 'le nom est gardé');
  });

  test('E-EDT-13 — annuler / rétablir (Ctrl+Z) sur poser, relier, supprimer, déplacer : l’état exact est retrouvé', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A' }), N('b', 'agent', 1, 1, { nom: 'B' })], [F('f1', 'depart', 'fait', 'a')]));
    const etats = [JSON.stringify(await e.definition())];
    const noter = async () => { etats.push(JSON.stringify(await e.definition())); assert.notEqual(etats[etats.length - 1], etats[etats.length - 2], 'le geste a changé le document'); };
    await e.palette('sortie').locator('[data-ajouter]').click();                    // poser
    await page.locator(`${R} .pl-noeud[data-type="sortie"]`).waitFor();
    await noter();
    await e.relier('a', 'fait', 'b');                                               // relier
    await page.locator(`${R} .pl-fleche[data-de="a"][data-vers="b"]`).waitFor();
    await noter();
    const cleSortie = (await e.definition()).noeuds.find((n) => n.type === 'sortie').cle;
    await e.selectionner(cleSortie);
    await page.keyboard.press('Delete');                                            // supprimer
    await e.boite(cleSortie).waitFor({ state: 'detached' });
    await noter();
    await e.boite('b').focus();
    await e.selectionner('b');
    await page.keyboard.press('ArrowRight');                                        // déplacer
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'b').col === 2);
    await noter();
    for (let k = etats.length - 2; k >= 0; k -= 1) {
      await e.touche('Control+z');
      await page.waitForFunction((voulu) => JSON.stringify(PL_FEN.editeur.definition()) === voulu, etats[k]);
    }
    for (let k = 1; k < etats.length; k += 1) {
      await e.touche('Control+Shift+z');
      await page.waitForFunction((voulu) => JSON.stringify(PL_FEN.editeur.definition()) === voulu, etats[k]);
    }
  });

  test('E-EDT-14 — glisser un nœud vers une autre case : il s’y aimante, col / lig enregistrés', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A', params: { prompt: 'x' } }), N('b', 'agent', 2, 0, { nom: 'B' }), N('c', 'sortie', 2, 1, { nom: 'C' })], [F('f1', 'depart', 'fait', 'a')]));
    // « A » va sous lui-même, dans la case libre (1, 1) : la colonne de A, la ligne de C.
    const a = await e.boite('a').boundingBox(), c = await e.boite('c').boundingBox();
    await e.glisser({ x: a.x + 30, y: a.y + 10 }, { x: a.x + a.width / 2, y: c.y + c.height / 2 });
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'a').lig === 1);
    assert.deepEqual([(await e.noeud('a')).col, (await e.noeud('a')).lig], [1, 1]);
    const p = await e.enregistrer();
    const lu = p.definition.noeuds.find((n) => n.cle === 'a');
    assert.deepEqual([lu.col, lu.lig], [1, 1]);
  });

  test('E-EDT-15 — lâcher un nœud sur une case occupée, puis sur un couloir : une ligne, une colonne s’insère ; rien ne se recouvre', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'A' }), N('b', 'agent', 2, 0, { nom: 'B' }), N('x', 'sortie', 2, 1, { nom: 'X' })], [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b')]));
    const sansRecouvrement = async () => {
      const d = await e.definition();
      assert.equal(new Set(d.noeuds.map((n) => `${n.col}:${n.lig}`)).size, d.noeuds.length, 'une case par nœud');
      const bs = await page.locator(`${R} .pl-noeud`).evaluateAll((els) => els.map((b) => ({ x: parseFloat(b.style.left), y: parseFloat(b.style.top), w: parseFloat(b.style.width), h: parseFloat(b.style.height) })));
      for (let i = 0; i < bs.length; i += 1) for (let j = i + 1; j < bs.length; j += 1) assert.ok(bs[i].x + bs[i].w <= bs[j].x || bs[j].x + bs[j].w <= bs[i].x || bs[i].y + bs[i].h <= bs[j].y || bs[j].y + bs[j].h <= bs[i].y, 'deux boîtes ne se recouvrent pas');
    };
    // sur la case de B : une ligne s'insère, B descend
    let x = await e.boite('x').boundingBox(); const b = await e.boite('b').boundingBox();
    await e.glisser({ x: x.x + 30, y: x.y + 10 }, { x: b.x + b.width / 2, y: b.y + 12 });
    await page.waitForFunction(() => { const n = (c) => PL_FEN.editeur.definition().noeuds.find((k) => k.cle === c); return n('x').lig === 0 && n('b').lig === 1; });
    assert.equal((await e.noeud('x')).col, (await e.noeud('b')).col, 'même colonne, une ligne de plus');
    await sansRecouvrement();
    // sur le couloir entre Départ et A : une colonne s'insère
    x = await e.boite('x').boundingBox();
    const dep = await e.boite('depart').boundingBox(), a = await e.boite('a').boundingBox();
    await e.glisser({ x: x.x + 30, y: x.y + 10 }, { x: (dep.x + dep.width + a.x) / 2, y: a.y + 12 });
    await page.waitForFunction(() => { const n = (c) => PL_FEN.editeur.definition().noeuds.find((k) => k.cle === c); return n('x').col === 1 && n('a').col === 2 && n('b').col === 3; });
    await sansRecouvrement();
  });

  test('E-EDT-16 — « Ranger » : tout va de gauche à droite ; annulable', async () => {
    await e.ouvrir(doc([N('c', 'sortie', 0, 0, { nom: 'C' }), N('b', 'agent', 1, 1, { nom: 'B' }), N('a', 'codage', 2, 0, { nom: 'A' }), { ...DEPART(), col: 3, lig: 1 }],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b'), F('f3', 'b', 'fait', 'c'), F('f4', 'b', 'echec', 'a', { max: 2, epuisee: null })]));
    const avant = JSON.stringify(await e.definition());
    await page.locator(`${R} [data-outil="ranger"]`).click();
    await page.waitForFunction((v) => JSON.stringify(PL_FEN.editeur.definition()) !== v, avant);
    const d = await e.definition();
    const col = Object.fromEntries(d.noeuds.map((n) => [n.cle, n.col]));
    for (const f of d.fleches.filter((x) => x.max == null)) assert.ok(col[f.de] < col[f.vers], `${f.de} → ${f.vers} va vers la droite`);
    assert.equal(col.depart, 0, 'le déclencheur en première colonne');
    await e.touche('Control+z');
    await page.waitForFunction((v) => JSON.stringify(PL_FEN.editeur.definition()) === v, avant);
  });

  test('E-EDT-17 — zoom, déplacement, « tout voir » : le dessin tient ; le zoom est gardé pour le poste, pas dans le pipeline', async () => {
    const uid = await e.ouvrir(chaine());
    const zoom = () => e.editeur.getAttribute('data-zoom');
    const z0 = Number(await zoom());
    await page.locator(`${R} [data-outil="plus"]`).click();
    await page.waitForFunction(({ sel, z }) => Number(document.querySelector(sel).dataset.zoom) > z, { sel: R, z: z0 });
    // déplacer la vue en glissant le fond : la boîte suit à l'écran, sa case ne change pas
    const fond = await e.zone.boundingBox(), avant = await e.boite('depart').boundingBox();
    await e.glisser({ x: fond.x + 60, y: fond.y + fond.height - 140 }, { x: fond.x + 160, y: fond.y + fond.height - 200 });
    await page.waitForFunction(({ sel, x }) => document.querySelector(`${sel} .pl-noeud[data-cle="depart"]`).getBoundingClientRect().x > x + 50, { sel: R, x: avant.x });
    assert.deepEqual([(await e.noeud('depart')).col, (await e.noeud('depart')).lig], [0, 0]);
    // tout voir : chaque boîte est dans la zone du canevas
    await page.locator(`${R} [data-outil="tout"]`).click();
    await page.waitForFunction((sel) => {
      const z = document.querySelector(`${sel} .pl-zone`).getBoundingClientRect();
      return [...document.querySelectorAll(`${sel} .pl-noeud`)].every((b) => { const r = b.getBoundingClientRect(); return r.left >= z.left && r.right <= z.right && r.top >= z.top && r.bottom <= z.bottom; });
    }, R);
    // le zoom choisi est retrouvé à la réouverture…
    await page.locator(`${R} [data-outil="moins"]`).click();
    await page.locator(`${R} [data-outil="moins"]`).click();
    const choisi = await zoom();
    await page.waitForFunction((z) => { try { return Object.values(JSON.parse(localStorage.getItem('mergerie_pl_vue'))).some((v) => Math.round(v.z * 100) === Number(z)); } catch { return false; } }, choisi);
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0', 'zoomer n’est pas une modification du pipeline');
    await e.fermer();
    await page.evaluate(() => plCharger({ force: true }));
    await page.locator(`#plListe [data-action="pl-modifier"][data-uid="${uid}"]`).click();
    await page.locator(`${R}.pl-editeur .pl-zone`).waitFor();
    // Le zoom se pose après la zone : on attend l'attribut, sur un runner chargé il arrive un temps après.
    await page.waitForFunction(({ sel, z }) => document.querySelector(sel).dataset.zoom === z, { sel: R, z: choisi });
    assert.equal(await zoom(), choisi);
    // …et n'est jamais dans le pipeline
    const p = (await app.api('GET', `/api/pipelines/${uid}`)).body;
    assert.deepEqual(Object.keys(p.definition).sort(), ['fleches', 'format', 'formulaire', 'noeuds']);
    assert.ok(!/zoom|"z"|vue/.test(JSON.stringify(p.definition)));
    /* UNE VUE GARDÉE QUI NE MONTRE AUCUN NŒUD N'EST PAS REPRISE : le fond glissé loin hors champ rouvrait l'éditeur —
       de CE pipeline et de tous les autres, la vue est commune au poste — sur une grille vide. */
    const visibles = () => page.evaluate((sel) => {
      const z = document.querySelector(`${sel} .pl-zone`).getBoundingClientRect();
      return [...document.querySelectorAll(`${sel} .pl-noeud`)].filter((b) => { const r = b.getBoundingClientRect(); return r.right > z.left && r.left < z.right && r.bottom > z.top && r.top < z.bottom; }).length;
    }, R);
    const f2 = await e.zone.boundingBox();
    await e.glisser({ x: f2.x + 60, y: f2.y + f2.height - 140 }, { x: f2.x + 60 + 3000, y: f2.y + f2.height - 140 + 1500 });
    await page.waitForFunction(() => { try { return Object.values(JSON.parse(localStorage.getItem('mergerie_pl_vue'))).some((v) => v.x > 2000); } catch { return false; } });
    assert.equal(await visibles(), 0, 'le dessin est bien sorti du champ');
    await e.fermer();
    await page.locator(`#plListe [data-action="pl-modifier"][data-uid="${uid}"]`).click();
    await page.locator(`${R}.pl-editeur .pl-zone`).waitFor();
    await page.waitForFunction((sel) => {
      const z = document.querySelector(`${sel} .pl-zone`).getBoundingClientRect();
      const b = [...document.querySelectorAll(`${sel} .pl-noeud`)];
      return b.length > 0 && b.every((x) => { const r = x.getBoundingClientRect(); return r.left >= z.left && r.right <= z.right && r.top >= z.top && r.bottom <= z.bottom; });
    }, R);
  });

  test('E-EDT-18 — tout refaire sans souris : poser, relier (« Ensuite → »), régler, supprimer — mêmes effets en base', async () => {
    await e.nouveau();
    await page.locator('#plEditeurNom').fill(`Au clavier ${Date.now()}`);
    for (const type of ['agent', 'sortie', 'git']) {                               // poser : le « + » de la palette, au clavier
      await e.palette(type).locator('[data-ajouter]').focus();
      await page.keyboard.press('Enter');
      await page.locator(`${R} .pl-noeud[data-type="${type}"]`).waitFor();
    }
    const relierAuClavier = async (de, issue, vers) => {                           // relier : le point de sortie, Entrée, la liste « Ensuite → »
      await e.sortie(de, issue).focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(({ sel, i }) => document.activeElement === document.querySelector(`${sel} [data-ensuite="${i}"] select`), { sel: R, i: issue });
      await e.panneau.locator(`[data-ensuite="${issue}"] select`).selectOption(vers);
      await page.locator(`${R} .pl-fleche[data-de="${de}"][data-issue="${issue}"][data-vers="${vers}"]`).waitFor();
    };
    await relierAuClavier('depart', 'fait', 'agent');
    await relierAuClavier('agent', 'fait', 'sortie');
    await relierAuClavier('sortie', 'fait', 'git');
    await e.boite('sortie').focus();                                                // régler : Entrée sur la boîte, puis le champ
    await page.keyboard.press('Enter');
    await e.panneau.locator('[data-champ="texte"] textarea').focus();
    await page.keyboard.type('Fini.');
    await e.boite('git').focus();                                                   // supprimer : le bouton du panneau, au clavier
    await page.keyboard.press('Enter');
    await e.panneau.locator('[data-pan="supprimer"]').focus();
    await page.keyboard.press('Enter');
    await e.boite('git').waitFor({ state: 'detached' });
    await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').focus();
    const voulu = await e.definition();
    await page.keyboard.press('Enter');
    const nom = await page.locator('#plEditeurNom').inputValue();
    let lu = null;
    await attendreServeur(async () => {
      const p = ((await app.api('GET', '/api/pipelines')).body.pipelines || []).find((x) => x.name === nom);
      if (p) lu = (await app.api('GET', `/api/pipelines/${p.uid}`)).body;
      return !!lu;
    }, 'le pipeline fait au clavier, enregistré');
    assert.deepEqual(lu.definition.noeuds.map((n) => n.type), ['declencheur.manuel', 'agent', 'sortie']);
    assert.deepEqual(lu.definition.fleches.map((f) => [f.de, f.issue, f.vers]), [['depart', 'fait', 'agent'], ['agent', 'fait', 'sortie']]);
    assert.equal(lu.definition.noeuds.find((n) => n.type === 'sortie').params.texte, 'Fini.');
    assert.deepEqual(lu.definition, voulu);
  });

  test('E-EDT-19 — quitter avec des changements non enregistrés demande confirmation ; réduire la fenêtre garde les changements', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('a');
    await e.panneau.locator('[data-commun="nom"]').fill('Retouché');
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '1', R);
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true, 'refuser de quitter laisse la fenêtre ouverte');
    assert.equal((await e.noeud('a')).nom, 'Retouché');
    await page.locator('#plEditeurModal .modal-reduire').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
    await page.locator('#modalDock .dock-open').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'visible' });
    assert.equal((await e.noeud('a')).nom, 'Retouché', 'le dessin en cours est resté');
    assert.equal(await e.nomDe('a').textContent(), 'Retouché');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '1');
  });

  test('E-EDT-20 — deux onglets sur le même pipeline : le second enregistrement annonce « modifié ailleurs »', async () => {
    const uid = await e.ouvrir(chaine());
    const autre = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    try {
      const e2 = ecran(app, autre);
      await e2.ouvrirOnglet();
      await e2.modifier(uid);
      await e2.selectionner('a');
      await e2.panneau.locator('[data-commun="nom"]').fill('Depuis l’autre onglet');
      await e2.enregistrer();
      // le premier onglet a lu la version d'avant
      await e.selectionner('b');
      await e.panneau.locator('[data-commun="nom"]').fill('Depuis le premier');
      await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').click();
      await page.locator('#plEditeurAlerte [data-action="pl-ed-recharger"]').waitFor();
      assert.equal(await page.locator('#plEditeurAlerte [data-action="pl-ed-copie"]').count(), 1, '« Enregistrer comme copie » est proposé');
      const p = (await app.api('GET', `/api/pipelines/${uid}`)).body;
      assert.equal(p.definition.noeuds.find((n) => n.cle === 'a').nom, 'Depuis l’autre onglet');
      assert.equal(p.definition.noeuds.find((n) => n.cle === 'b').nom, 'B', 'l’enregistrement périmé n’a rien écrasé');
    } finally { await autre.close(); }
  });

  test('E-EDT-21 — un pipeline livré par défaut ne se modifie pas : « Dupliquer » est proposé', async () => {
    await e.fermer();
    await page.locator('#plListe [data-action="pl-modele-voir"]').first().click();
    await page.locator(`${R}.pl-editeur[data-modifiable="0"] .pl-zone`).waitFor();
    assert.ok(await page.locator(`${R} .pl-noeud`).count() > 3, 'le dessin se consulte');
    assert.equal(await page.locator(`${R} [data-outil="ranger"]`).count(), 0);
    assert.equal(await page.locator(`${R} .pl-palette [data-ajouter]`).count(), 0);
    const avant = JSON.stringify(await e.definition());
    const cle = await page.locator(`${R} .pl-noeud[data-type="codage"]`).first().getAttribute('data-cle');
    await e.selectionner(cle);
    assert.equal(await e.panneau.locator('[data-commun="nom"]').isDisabled(), true);
    assert.equal(await e.panneau.locator('[data-champ="prompt"] textarea').isDisabled(), true);
    await page.keyboard.press('Delete');
    await e.touche('Control+d');
    assert.equal(JSON.stringify(await e.definition()), avant, 'ni Suppr ni Ctrl+D n’y changent rien');
    assert.equal(await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').isHidden(), true);
    assert.equal(await page.locator('#plEditeurModal [data-action="pl-ed-dupliquer"]').isVisible(), true);
  });

  test('E-EDT-22 — un nœud désactivé est dessiné en pointillé', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('b');
    await e.panneau.locator('[data-commun="inactif"]').click();
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-inactif]`).waitFor();
    assert.equal((await e.noeud('b')).inactif, true);
    assert.equal(await e.boite('b').evaluate((b) => getComputedStyle(b).borderTopStyle), 'dashed');
    assert.equal(await e.boite('a').evaluate((b) => getComputedStyle(b).borderTopStyle), 'solid');
    assert.equal(await e.boite('b').locator('.pl-noeud-inactif').count(), 1, 'et le dit en toutes lettres, pas par le seul trait');
  });

  test('E-EDT-23 / E-EDT-24 — une flèche qui ferme un cycle demande le nombre : refusé, pas de flèche ; donné, une boucle pointillée avec data-max', async () => {
    await e.ouvrir(chaine());
    await e.relier('c', 'fait', 'a');
    await page.locator(`${R} [data-pl-question]`).waitFor();
    assert.equal(await page.locator(`${R} [data-pl-passages]`).inputValue(), '3', '3 proposé');
    await e.passages(null);
    assert.equal(await page.locator(`${R} .pl-fleche[data-de="c"]`).count(), 0, 'E-EDT-24 : refuser, c’est ne pas créer la flèche');
    assert.equal((await e.definition()).fleches.length, 3);
    await e.relier('c', 'fait', 'a');
    await page.locator(`${R} [data-pl-passages]`).fill('21');
    await page.locator(`${R} [data-pl-ok]`).click();
    await page.locator(`${R} .pl-question-erreur`).waitFor({ state: 'visible' });
    assert.equal((await e.definition()).fleches.length, 3, 'hors de 1 à 20 : refusé');
    await e.passages(4);
    await page.locator(`${R} .pl-fleche[data-de="c"][data-vers="a"][data-max="4"][data-genre="boucle"]`).waitFor();
    assert.equal((await e.definition()).fleches.find((f) => f.de === 'c').max, 4);
    assert.notEqual(await page.locator(`${R} .pl-fleche[data-de="c"] .pl-fl-trait`).evaluate((p) => getComputedStyle(p).strokeDasharray), 'none', 'pointillée');
    assert.ok((await page.locator(`${R} .pl-etiq`).allTextContents()).some((t) => t.includes('↺ ×4')));
    assert.equal(await page.locator(`${R} .pl-fleche[data-id="f1"]`).getAttribute('data-max'), '', 'une flèche ordinaire n’a pas de nombre');
  });

  test('E-EDT-25 — double-clic sur une flèche : un nœud s’insère au milieu', async () => {
    await e.ouvrir(chaine());
    const pt = await e.surFleche('f2', 0.5);
    await page.mouse.dblclick(pt.x, pt.y);
    await e.choisirType('approbation');
    await page.locator(`${R} .pl-noeud[data-type="approbation"]`).waitFor();
    const d = await e.definition();
    const neuf = d.noeuds.find((n) => n.type === 'approbation');
    assert.equal(d.fleches.find((f) => f.id === 'f2').vers, neuf.cle, 'la flèche s’arrête au nouveau nœud');
    assert.ok(d.fleches.some((f) => f.de === neuf.cle && f.issue === 'continuer' && f.vers === 'b'), 'sa première issue repart vers l’ancienne arrivée');
    assert.equal(new Set(d.noeuds.map((n) => `${n.col}:${n.lig}`)).size, d.noeuds.length);
  });

  test('E-EDT-26 — Condition : la règle composée est affichée en clair sur la boîte', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'codage', 1, 0, { nom: 'Codage', params: { prompt: 'x', mr: 'brouillon' } }), N('r', 'review', 2, 0, { nom: 'Review' }), N('q', 'condition', 3, 0, { nom: 'Assez ?' })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'r'), F('f3', 'r', 'fait', 'q')]));
    await e.selectionner('q');
    await e.panneau.locator('[data-champ="regle"] [data-gauche]').selectOption('r.note');
    await e.panneau.locator('[data-champ="regle"] [data-op]').selectOption('>=');
    await e.panneau.locator('[data-champ="regle"] [data-droite]').fill('8');
    await page.waitForFunction(() => { const v = PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'q').params.regle; return v && v.tous && v.tous[0].droite === 8; });
    assert.deepEqual((await e.noeud('q')).params.regle, { tous: [{ gauche: 'r.note', op: '>=', droite: 8 }] });
    assert.equal(await e.boite('q').locator('.pl-noeud-sous').textContent(), 'Review.note ≥ 8');
    await e.valide();
    assert.deepEqual((await e.validation()).erreurs.filter((m) => m.cle === 'q'), [], 'la règle est valide pour le serveur');
  });

  test('E-EDT-27 — « Historique » : voir une version, la restaurer — le canevas la montre', async () => {
    const uid = await e.ouvrir(chaine());
    await e.selectionner('b');
    await page.keyboard.press('Delete');
    await e.boite('b').waitFor({ state: 'detached' });
    await e.enregistrer();
    await page.locator('#plEditeurModal [data-action="pl-ed-historique"]').click();
    const voir = page.locator('#plEditeurTiroir [data-action="pl-ed-version-voir"]');
    await voir.first().waitFor();
    const versions = (await app.api('GET', `/api/pipelines/${uid}/versions`)).body.versions;
    let avec = null;
    for (const v of versions) { const d = (await app.api('GET', `/api/pipelines/${uid}/versions/${v.n}`)).body.definition; if (d.noeuds.some((n) => n.cle === 'b')) avec = v.n; }
    assert.ok(avec != null, 'une version d’avant la suppression est gardée');
    await page.locator(`#plEditeurTiroir [data-action="pl-ed-version-voir"][data-n="${avec}"]`).click();
    await e.boite('b').waitFor();
    assert.equal((await app.api('GET', `/api/pipelines/${uid}`)).body.definition.noeuds.length, 3, 'voir n’écrit rien');
    await page.locator(`#plEditeurAlerte [data-action="pl-ed-version-restaurer"][data-n="${avec}"]`).click();
    await attendreServeur(async () => (await app.api('GET', `/api/pipelines/${uid}`)).body.definition.noeuds.length === 4, 'la version restaurée, en base');
    await e.boite('b').waitFor();
    await page.locator(`${R} .pl-fleche[data-de="a"][data-vers="b"]`).waitFor();
  });

  test('E-EDT-28 — 25 nœuds : un avertissement, pas un refus ; la page ne déborde pas à l’horizontale', async () => {
    const noeuds = [DEPART()], fleches = [];
    for (let i = 1; i <= 24; i += 1) { noeuds.push(N(`n${i}`, 'sortie', i, 0, { nom: `Étape ${i}`, params: { variante: 'notifier', texte: 'x' } })); fleches.push(F(`f${i}`, i === 1 ? 'depart' : `n${i - 1}`, 'fait', `n${i}`)); }
    const uid = await e.ouvrir(doc(noeuds, fleches));
    await page.locator(`${R} .pl-avis`).waitFor({ state: 'visible' });
    assert.equal(await page.locator(`${R} .pl-noeud`).count(), 25);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'pas de débordement horizontal');
    await e.valide();
    const v = await e.validation();
    assert.deepEqual(v.erreurs, [], 'aucune erreur : lançable');
    assert.ok(v.avertissements.length >= 1, 'le serveur avertit aussi');
    await e.selectionner('n24');
    await e.panneau.locator('[data-commun="nom"]').fill('Dernière');
    const p = await e.enregistrer();
    assert.equal(p.uid, uid);
    assert.equal(p.draft, false);
  });

  test('un type inconnu du catalogue publié ne casse pas le dessin : la boîte et ses flèches sont là, le type en libellé', async () => {
    assert.equal(catalogue.types.some((t) => t.type === 'test.etape'), false, 'le type de test n’est pas publié');
    await e.ouvrir(doc([DEPART(), N('etape', 'test.etape', 1, 0, { nom: 'Étape' }), N('fin', 'sortie', 2, 0, { nom: 'Fin', params: { variante: 'notifier', texte: 'x' } }), N('autre', 'sortie', 2, 1, { nom: 'Autre', params: { variante: 'notifier', texte: 'x' } })],
      [F('f1', 'depart', 'fait', 'etape'), F('f2', 'etape', 'fait', 'fin'), F('f3', 'etape', 'autre', 'autre')]));
    await page.locator(`${R} .pl-noeud[data-cle="etape"][data-type="test.etape"][data-inconnu]`).waitFor();
    assert.equal(await e.boite('etape').locator('.pl-noeud-sous').textContent(), 'test.etape', 'le type, tel quel, en libellé');
    assert.equal(await page.locator(`${R} .pl-fleche`).count(), 3, 'ses flèches, entrante et sortantes, sont dessinées');
    assert.deepEqual(await e.boite('etape').locator('.pl-sortie').evaluateAll((els) => els.map((x) => x.dataset.issue)), ['fait', 'autre'], 'un point de sortie par issue empruntée');
    await e.selectionner('etape');
    assert.equal(await e.panneau.locator('[data-commun="nom"]').inputValue(), 'Étape', 'son panneau s’ouvre quand même');
    await e.cliquerFleche('f3');
    assert.equal(await e.panneau.locator('[data-fl="issue"]').inputValue(), 'autre');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0', 'le consulter ne le modifie pas');
  });

  /* ---------- la fenêtre autour du dessin : enregistrer, conflit, quitter, dupliquer, exporter, tiroirs ---------- */

  const BTN = (action) => page.locator(`#plEditeurModal [data-action="pl-ed-${action}"]`);
  const T = '#plEditeurTiroir';
  const tiroir = { locator: (sel) => page.locator(`${T} ${sel}`), waitFor: (o) => page.locator(T).waitFor(o) };
  const nomsAffiches = () => page.locator(`${R} .pl-noeud`).evaluateAll((els) => Object.fromEntries(els.map((b) => [b.dataset.cle, b.querySelector('.pl-noeud-nom').textContent])));
  const lirePipeline = async (uid) => (await app.api('GET', `/api/pipelines/${uid}`)).body;
  const parNom = async (nom) => ((await app.api('GET', '/api/pipelines')).body.pipelines || []).find((x) => x.name === nom);
  const renommer = async (cle, nom) => {
    await e.selectionner(cle);
    await e.panneau.locator('[data-commun="nom"]').fill(nom);
    await page.waitForFunction(({ c, n }) => PL_FEN.editeur.definition().noeuds.find((x) => x.cle === c).nom === n, { c: cle, n: nom });
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '1', R);
  };
  /* Un enregistrement d'un autre onglet, par l'API : la version que la fenêtre a lue est périmée. */
  async function enregistrerAilleurs(uid) {
    const p = await lirePipeline(uid);
    const definition = JSON.parse(JSON.stringify(p.definition));
    definition.noeuds.find((n) => n.cle === 'a').nom = 'Depuis ailleurs';
    const r = await app.api('PUT', `/api/pipelines/${uid}`, { name: p.name, definition, version: p.version });
    assert.ok(r.status < 400, `enregistrement concurrent refusé : ${JSON.stringify(r.body)}`);
  }

  test('F4 — enregistrer sans nom : le champ est signalé, rien n’est envoyé au serveur', async () => {
    await e.nouveau();
    await e.palette('agent').locator('[data-ajouter]').click();
    await e.boite('agent').waitFor();
    assert.equal(await page.locator('#plEditeurNom').inputValue(), '');
    const avant = ((await app.api('GET', '/api/pipelines')).body.pipelines || []).map((p) => p.uid).sort();
    const envois = [];
    const ecoute = (r) => { if (r.method() !== 'GET' && /\/api\/pipelines\/?$/.test(new URL(r.url()).pathname)) envois.push(r.method()); };
    page.on('request', ecoute);
    try {
      await BTN('enregistrer').click();
      await page.locator('#plEditeurNom[aria-invalid="true"]').waitFor();
      assert.equal(await page.locator('#plEditeurNom').evaluate((x) => x.classList.contains('is-invalid')), true);
      assert.ok(await page.locator(`#${await page.locator('#plEditeurNom').getAttribute('aria-describedby')}`).textContent(), 'un message sous le champ');
    } finally { page.off('request', ecoute); }
    assert.deepEqual(envois, [], 'aucun POST');
    assert.deepEqual(((await app.api('GET', '/api/pipelines')).body.pipelines || []).map((p) => p.uid).sort(), avant, 'la liste des pipelines n’a pas bougé');
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true, 'la fenêtre reste ouverte, le dessin avec');
  });

  test('F7 — « modifié ailleurs » → « Recharger » : l’écran montre la version du serveur, plus rien de modifié', async () => {
    const uid = await e.ouvrir(chaine());
    await enregistrerAilleurs(uid);
    await renommer('b', 'Depuis ici');
    await BTN('enregistrer').click();
    await page.locator('#plEditeurAlerte [data-action="pl-ed-recharger"]').click();
    await page.waitForFunction((sel) => { const b = document.querySelector(`${sel} .pl-noeud[data-cle="a"] .pl-noeud-nom`); return b && b.textContent === 'Depuis ailleurs'; }, R);
    const p = await lirePipeline(uid);
    assert.deepEqual(await nomsAffiches(), Object.fromEntries(p.definition.noeuds.map((n) => [n.cle, n.nom])), 'les noms à l’écran sont ceux de l’API');
    assert.deepEqual(await e.definition(), p.definition);
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0');
    assert.equal(await page.locator('#plEditeurAlerte').isHidden(), true, 'l’alerte est partie');
    // la version relue est la bonne : enregistrer maintenant passe
    await renommer('c', 'Après rechargement');
    const apres = await e.enregistrer();
    assert.equal(apres.definition.noeuds.find((n) => n.cle === 'a').nom, 'Depuis ailleurs');
  });

  test('F8 — « modifié ailleurs » → « Enregistrer comme copie » : une copie porte la retouche locale, l’original est intact', async () => {
    const uid = await e.ouvrir(chaine());
    const nom = await page.locator('#plEditeurNom').inputValue();
    await enregistrerAilleurs(uid);
    await renommer('b', 'Retouche locale');
    await BTN('enregistrer').click();
    await page.locator('#plEditeurAlerte [data-action="pl-ed-copie"]').click();
    let copie = null;
    await attendreServeur(async () => !!(copie = await parNom(`${nom} (copie)`)), 'la copie, en base');
    const lue = await lirePipeline(copie.uid);
    assert.notEqual(lue.uid, uid);
    assert.equal(lue.definition.noeuds.find((n) => n.cle === 'b').nom, 'Retouche locale', 'la retouche non enregistrée est dans la copie');
    const original = await lirePipeline(uid);
    assert.equal(original.definition.noeuds.find((n) => n.cle === 'b').nom, 'B', 'l’original n’a pas reçu la retouche');
    assert.equal(original.definition.noeuds.find((n) => n.cle === 'a').nom, 'Depuis ailleurs', 'ni perdu ce qui venait d’ailleurs');
    await page.waitForFunction((n) => document.querySelector('#plEditeurNom').value === n, `${nom} (copie)`);
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '0', R);
  });

  test('F11 — Échap sur un dessin modifié demande confirmation au lieu de fermer', async () => {
    await e.ouvrir(chaine());
    await renommer('a', 'Pas encore enregistré');
    await e.touche('Escape');                                    // le premier Échap vide la sélection…
    await page.locator(`${R} .pl-noeud[data-sel]`).first().waitFor({ state: 'detached' });
    await page.keyboard.press('Escape');                         // …le second veut fermer la fenêtre
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true, 'pas fermée sans le dire');
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true);
    assert.equal((await e.noeud('a')).nom, 'Pas encore enregistré', 'le dessin est intact');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '1');
  });

  test('F15 — « Dupliquer » un dessin modifié : la copie contient la retouche non enregistrée', async () => {
    const uid = await e.ouvrir(chaine());
    const nom = await page.locator('#plEditeurNom').inputValue();
    await renommer('b', 'Retouche à copier');
    await BTN('dupliquer').click();
    let copie = null;
    await attendreServeur(async () => !!(copie = await parNom(`${nom} (copie)`)), 'la copie, en base');
    assert.equal((await lirePipeline(copie.uid)).definition.noeuds.find((n) => n.cle === 'b').nom, 'Retouche à copier');
    assert.equal((await lirePipeline(uid)).definition.noeuds.find((n) => n.cle === 'b').nom, 'B', 'l’original n’est pas touché');
    // la fenêtre montre maintenant la copie, enregistrée
    await page.waitForFunction((n) => document.querySelector('#plEditeurNom').value === n, `${nom} (copie)`);
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '0', R);
    assert.equal((await e.noeud('b')).nom, 'Retouche à copier');
  });

  test('F16 — « Exporter » un dessin modifié : confirmation d’abord, puis le fichier se télécharge', async () => {
    const uid = await e.ouvrir(chaine());
    await renommer('a', 'Non exporté');
    await BTN('exporter').click();
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    const [fichier] = await Promise.all([page.waitForEvent('download'), page.locator('#confirmOk').click()]);
    const lu = JSON.parse(fs.readFileSync(await fichier.path(), 'utf8'));
    assert.equal(lu.name, (await lirePipeline(uid)).name);
    assert.equal(lu.definition.noeuds.find((n) => n.cle === 'a').nom, 'A', 'c’est la version enregistrée qui part, comme la confirmation l’annonce');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '1', 'exporter ne jette pas la retouche');
  });

  test('F18 — tiroir des versions : ouvrir / refermer, voir puis « Revenir », fermer par ×, restaurer depuis la liste', async () => {
    const uid = await e.ouvrir(chaine());
    await e.selectionner('b');
    await page.keyboard.press('Delete');
    await e.boite('b').waitFor({ state: 'detached' });
    await e.enregistrer();
    const courante = (await lirePipeline(uid)).definition;
    let avec = null;
    for (const v of (await app.api('GET', `/api/pipelines/${uid}/versions`)).body.versions) {
      if ((await app.api('GET', `/api/pipelines/${uid}/versions/${v.n}`)).body.definition.noeuds.some((n) => n.cle === 'b')) avec = v.n;
    }
    assert.ok(avec != null);
    const voir = tiroir.locator(`[data-action="pl-ed-version-voir"][data-n="${avec}"]`);
    // le bouton ouvre, le même bouton referme
    await BTN('historique').click();
    await voir.waitFor();
    await BTN('historique').click();
    await tiroir.waitFor({ state: 'hidden' });
    // voir une ancienne version, puis « Revenir » : la version courante, rien d'écrit
    await BTN('historique').click();
    await voir.click();
    await e.boite('b').waitFor();
    await page.locator('#plEditeurAlerte [data-action="pl-ed-recharger"]').click();
    await e.boite('b').waitFor({ state: 'detached' });
    assert.deepEqual(await e.definition(), courante, 'le canevas montre la version courante');
    assert.deepEqual((await lirePipeline(uid)).definition, courante, 'l’API n’a pas bougé');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0');
    // la croix ferme le tiroir
    await BTN('historique').click();
    await voir.waitFor();
    await tiroir.locator('[data-action="pl-ed-tiroir-fermer"]').click();
    await tiroir.waitFor({ state: 'hidden' });
    // restaurer directement depuis la liste
    await BTN('historique').click();
    await tiroir.locator(`[data-action="pl-ed-version-restaurer"][data-n="${avec}"]`).click();
    await attendreServeur(async () => (await lirePipeline(uid)).definition.noeuds.some((n) => n.cle === 'b'), 'la version restaurée, en base');
    await e.boite('b').waitFor();
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '0', R);
  });

  test('F19 — « Journal du déclencheur » d’un pipeline automatique : ses lignes, ou « rien encore »', async () => {
    const uid = await e.ouvrir(doc([N('depart', 'declencheur.evenement', 0, 0, { nom: 'À chaque MR', params: { evenement: 'mr.created' } }), N('fin', 'sortie', 1, 0, { nom: 'Fin', params: { variante: 'notifier', texte: 'x' } })],
      [F('f1', 'depart', 'fait', 'fin')]));
    await BTN('journal-decl').waitFor({ state: 'visible' });
    await BTN('journal-decl').click();
    await page.locator(`${T} .pl-journal-decl, ${T} .pl-vide`).first().waitFor();
    const lignes = (await app.api('GET', `/api/pipelines/${uid}/trigger-log`)).body.lignes;
    assert.equal(await tiroir.locator('.pl-journal-decl .pl-log-l').count(), lignes.length, 'une ligne par entrée du journal');
    assert.equal(await tiroir.locator('.pl-vide').count(), lignes.length ? 0 : 1);
    await BTN('journal-decl').click();
    await tiroir.waitFor({ state: 'hidden' });
    // un pipeline manuel n'a pas ce bouton
    await e.ouvrir(chaine());
    assert.equal(await BTN('journal-decl').isHidden(), true);
  });

  test('F20 — « Simuler » : les étapes du tiroir sont celles de l’API, pour le dessin À L’ÉCRAN', async () => {
    const uid = await e.ouvrir(chaine());
    await e.selectionner('b');
    await e.panneau.locator('[data-commun="inactif"]').click();     // une retouche non enregistrée : B sera sauté
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-inactif]`).waitFor();
    await BTN('simuler').click();
    await tiroir.locator('.pl-etape[data-cle]').first().waitFor();
    const sim = (await app.api('POST', `/api/pipelines/${uid}/simulate`, { definition: await e.definition(), entrees: {} })).body;
    assert.deepEqual(await tiroir.locator('.pl-etape[data-cle]').evaluateAll((els) => els.map((x) => x.dataset.cle)), sim.etapes.map((x) => x.cle));
    assert.deepEqual(await tiroir.locator('.pl-etape-sautee').evaluateAll((els) => els.map((x) => x.dataset.cle)), ['b'], 'la retouche non enregistrée est simulée');
    await BTN('simuler').click();
    await tiroir.waitFor({ state: 'hidden' });
  });

  test('F21 — pastilles erreurs / avertissements : le tiroir des messages, un clic vise le nœud', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'agent', 1, 0, { nom: 'A', params: { profil: 'x', demande: 'x' } }), N('b', 'sortie', 2, 0, { nom: 'B', params: { variante: 'notifier', texte: 'Vu : {{fantome.rapport}}' } }),
      N('z', 'sortie', 1, 1, { nom: 'Seul', params: { variante: 'notifier', texte: 'x' } })],
    [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b')]));
    const v = (await app.api('POST', '/api/pipelines/validate', { definition: await e.definition() })).body;
    assert.ok(v.erreurs.some((m) => m.cle === 'b'), 'une erreur sur B');
    assert.ok(v.avertissements.some((m) => m.cle === 'z'), 'un avertissement sur le nœud inatteignable');
    const puceErr = page.locator('#plEditeurEtat [data-action="pl-ed-erreurs"][data-etat="brouillon"]');
    const puceAv = page.locator('#plEditeurEtat [data-action="pl-ed-erreurs"]:not([data-etat])');
    await puceErr.waitFor();
    await puceAv.click();
    await tiroir.locator('.pl-msg').first().waitFor();
    assert.equal(await tiroir.locator('.pl-msg-err').count(), v.erreurs.length);
    assert.equal(await tiroir.locator('.pl-msg-av').count(), v.avertissements.length);
    await tiroir.locator('.pl-msg-av [data-cle="z"]').first().click();
    await page.locator(`${R} .pl-noeud[data-cle="z"][data-sel]`).waitFor();
    await tiroir.locator('.pl-msg-err [data-cle="b"]').first().click();
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-sel]`).waitFor();
    assert.equal(await page.locator(`${R} .pl-noeud[data-cle="z"][data-sel]`).count(), 0, 'la sélection a suivi');
    await puceErr.click();
    await tiroir.waitFor({ state: 'hidden' });
  });

  /* ---------- le canevas : multi-sélection, zoom, annuler à la souris, tout sélectionner ---------- */

  test('C8 — Maj+clic : deux nœuds sélectionnés, le panneau « plusieurs » ; Suppr retire la sélection', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('a');
    await e.nomDe('b').click({ modifiers: ['Shift'] });
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-sel]`).waitFor();
    assert.equal(await page.locator(`${R} .pl-noeud[data-cle="a"][data-sel]`).count(), 1, 'A reste sélectionné');
    await e.panneau.locator('[data-pan="copier"]').waitFor();
    assert.equal(await e.panneau.locator('[data-commun="nom"]').count(), 0, 'pas le panneau d’un seul nœud');
    assert.match(await e.panneau.locator('.pl-pan-tete h3').textContent(), /2/);
    await e.touche('Delete');
    await e.boite('a').waitFor({ state: 'detached' });
    await e.boite('b').waitFor({ state: 'detached' });
    assert.deepEqual((await e.definition()).noeuds.map((n) => n.cle), ['depart', 'c']);
  });

  test('C12 — Ctrl+molette zoome : `data-zoom` change, le pipeline n’est pas modifié', async () => {
    await e.ouvrir(chaine());
    const zoom = async () => Number(await e.editeur.getAttribute('data-zoom'));
    const z0 = await zoom();
    const fond = await e.zone.boundingBox();
    await page.mouse.move(fond.x + 60, fond.y + fond.height - 140);
    await page.keyboard.down('Control');
    try { await page.mouse.wheel(0, 120); } finally { await page.keyboard.up('Control'); }
    await page.waitForFunction(({ sel, z }) => Number(document.querySelector(sel).dataset.zoom) < z, { sel: R, z: z0 });
    const z1 = await zoom();
    await page.keyboard.down('Control');
    try { await page.mouse.wheel(0, -120); } finally { await page.keyboard.up('Control'); }
    await page.waitForFunction(({ sel, z }) => Number(document.querySelector(sel).dataset.zoom) > z, { sel: R, z: z1 });
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0', 'zoomer n’est pas modifier');
  });

  test('C15 — les boutons ↶ ↷ de la barre annulent et rétablissent', async () => {
    await e.ouvrir(chaine());
    const annuler = page.locator(`${R} [data-outil="annuler"]`), refaire = page.locator(`${R} [data-outil="refaire"]`);
    assert.equal(await annuler.isDisabled(), true, 'rien à annuler à l’ouverture');
    const avant = JSON.stringify(await e.definition());
    await e.selectionner('b');
    await e.panneau.locator('[data-pan="supprimer"]').click();
    await e.boite('b').waitFor({ state: 'detached' });
    const apres = JSON.stringify(await e.definition());
    await annuler.click();
    await page.waitForFunction((v) => JSON.stringify(PL_FEN.editeur.definition()) === v, avant);
    await e.boite('b').waitFor();
    await page.waitForFunction((sel) => !document.querySelector(`${sel} [data-outil="refaire"]`).disabled, R);
    await refaire.click();
    await page.waitForFunction((v) => JSON.stringify(PL_FEN.editeur.definition()) === v, apres);
    await e.boite('b').waitFor({ state: 'detached' });
  });

  test('C19 — Ctrl+A sélectionne tous les nœuds', async () => {
    await e.ouvrir(chaine());
    await e.touche('Control+a');
    await page.waitForFunction((sel) => document.querySelectorAll(`${sel} .pl-noeud[data-sel]`).length === 4, R);
    assert.deepEqual(await page.locator(`${R} .pl-noeud[data-sel]`).evaluateAll((els) => els.map((x) => x.dataset.cle).sort()), ['a', 'b', 'c', 'depart']);
    await e.panneau.locator('[data-pan="copier"]').waitFor();
    assert.match(await e.panneau.locator('.pl-pan-tete h3').textContent(), /4/);
  });

  /* ---------- le panneau : champs communs, « Ensuite → », liens, changer de type, pied ---------- */

  test('P4 — la « Note » d’un nœud : dans le document, puis en base après enregistrement', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('a');
    await e.panneau.locator('[data-commun="note"]').fill('À relire avant fusion');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'a').note === 'À relire avant fusion');
    const p = await e.enregistrer();
    assert.equal(p.definition.noeuds.find((n) => n.cle === 'a').note, 'À relire avant fusion');
    await e.selectionner('a');
    await e.panneau.locator('[data-commun="note"]').fill('');
    await page.waitForFunction(() => !('note' in PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'a')));
  });

  test('P5 — « Délai (min) » : 0 devient 1, vide retire la clé (document, puis API)', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('b');
    const delai = e.panneau.locator('[data-commun="delai_min"]');
    await delai.fill('0');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'b').delai_min === 1);
    let p = await e.enregistrer();
    assert.equal(p.definition.noeuds.find((n) => n.cle === 'b').delai_min, 1);
    await e.selectionner('b');
    await e.panneau.locator('[data-commun="delai_min"]').fill('');
    await page.waitForFunction(() => !('delai_min' in PL_FEN.editeur.definition().noeuds.find((n) => n.cle === 'b')));
    p = await e.enregistrer();
    assert.equal('delai_min' in p.definition.noeuds.find((n) => n.cle === 'b'), false);
  });

  test('P7 — « Ensuite → » « nouveau nœud… » : on choisit un type, il est posé et relié', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('c');
    await e.panneau.locator('[data-ensuite="fait"] select').selectOption('__nouveau');
    await e.choisirType('git');
    await page.locator(`${R} .pl-noeud[data-type="git"]`).waitFor();
    const d = await e.definition();
    const neuf = d.noeuds.find((n) => n.type === 'git');
    assert.ok(d.fleches.some((f) => f.de === 'c' && f.issue === 'fait' && f.vers === neuf.cle), 'relié depuis l’issue choisie');
    await page.locator(`${R} .pl-fleche[data-de="c"][data-issue="fait"][data-vers="${neuf.cle}"]`).waitFor();
    assert.equal(new Set(d.noeuds.map((n) => `${n.col}:${n.lig}`)).size, d.noeuds.length, 'dans une case libre');
  });

  test('P8 — le × d’une ligne « Ensuite » délie : la flèche disparaît du dessin et du document', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('a');
    await e.panneau.locator('[data-ensuite="fait"] [data-delier="f2"]').click();
    await e.fl('f2').waitFor({ state: 'detached' });
    assert.deepEqual((await e.definition()).fleches.map((f) => f.id), ['f1', 'f3']);
    await e.panneau.locator('[data-ensuite="fait"] [data-delier]').first().waitFor({ state: 'detached' });
    assert.equal(await e.boite('b').count(), 1, 'le nœud d’arrivée reste');
  });

  test('P9 — les liens du panneau : un message mène au nœud, une ligne « Ensuite » à sa flèche', async () => {
    await e.ouvrir(doc([DEPART(), N('a', 'agent', 1, 0, { nom: 'A', params: { profil: 'x', demande: 'x' } }), N('b', 'sortie', 2, 0, { nom: 'B', params: { variante: 'notifier', texte: 'Vu : {{fantome.rapport}}' } })],
      [F('f1', 'depart', 'fait', 'a'), F('f2', 'a', 'fait', 'b')]));
    await e.valide();
    await e.panneau.locator('[data-messages] [data-aller-noeud="b"]').first().click();
    await page.locator(`${R} .pl-noeud[data-cle="b"][data-sel]`).waitFor();
    assert.equal(await e.panneau.getAttribute('data-sel'), 'noeud');
    await e.selectionner('a');
    await e.panneau.locator('[data-ensuite="fait"] [data-aller-fleche="f2"]').click();
    await page.locator(`${R} .pl-fleche[data-id="f2"][data-sel]`).waitFor();
    assert.equal(await e.panneau.getAttribute('data-sel'), 'fleche');
  });

  test('P10 — changer de type, confirmation REFUSÉE : type et flèches inchangés', async () => {
    await e.ouvrir(doc([DEPART(), N('v', 'verification', 1, 0, { nom: 'V' }), N('x', 'sortie', 2, 0, { nom: 'X' }), N('y', 'sortie', 2, 1, { nom: 'Y' })],
      [F('f1', 'depart', 'fait', 'v'), F('f2', 'v', 'echec', 'x'), F('f3', 'v', 'branche_cassee', 'y')]));
    const avant = JSON.stringify(await e.definition());
    await e.selectionner('v');
    await e.panneau.locator('[data-pan="type"]').click();
    await e.choisirType('agent');
    await page.locator('#confirmModal').waitFor({ state: 'visible' });
    await page.locator('#confirmCancel').click();
    await page.locator('#confirmModal').waitFor({ state: 'hidden' });
    await e.selectionner('x');                                     // un geste de plus : le refus est passé avant lui
    assert.equal(JSON.stringify(await e.definition()), avant, 'rien n’a changé');
    assert.equal(await e.boite('v').getAttribute('data-type'), 'verification');
    assert.equal(await e.fl('f3').count(), 1, 'la flèche « branche cassée » est toujours dessinée');
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0');
  });

  test('P11 — pied du panneau : « Dupliquer » ajoute un nœud du même type ; « Copier » puis Ctrl+V colle la sélection', async () => {
    await e.ouvrir(chaine());
    await e.selectionner('b');
    await e.panneau.locator('[data-pan="dupliquer"]').click();
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.length === 5);
    assert.equal((await e.definition()).noeuds.filter((n) => n.type === 'agent').length, 2);
    await e.selectionner('a');
    await e.nomDe('c').click({ modifiers: ['Shift'] });
    await page.locator(`${R} .pl-noeud[data-cle="c"][data-sel]`).waitFor();
    await e.panneau.locator('[data-pan="copier"]').click();
    await e.touche('Control+v');
    await page.waitForFunction(() => PL_FEN.editeur.definition().noeuds.length === 7);
    const types = (await e.definition()).noeuds.map((n) => n.type);
    assert.equal(types.filter((t) => t === 'codage').length, 2);
    assert.equal(types.filter((t) => t === 'sortie').length, 2);
  });

  test('aucune erreur JavaScript pendant ces parcours', () => { assert.deepEqual(erreurs, []); });
});
