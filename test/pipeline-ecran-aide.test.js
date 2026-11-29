'use strict';
/* L'AIDE DE LA PALETTE, À L'ÉCRAN (pipeline.md, catalogue E-AID-01 à 12, et U-CAT-04 / U-CAT-05).
 *
 * La fiche d'un type de nœud est GÉNÉRÉE : ses entrées, ses sorties et ses issues sont celles du catalogue
 * (`GET /api/pipeline-node-types`), ses phrases celles du dictionnaire. Les tests la comparent donc à ces deux
 * sources, jamais à un texte recopié. Par le vrai écran (Dev IA → Pipelines → la fenêtre de l'éditeur). */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const { R, N, F, doc, DEPART, ecran } = require('./helpers/pipeline-editeur');
const DICO = require('../public/i18n/pipelines.js');

const { dispo } = navigateurDispo();
const sansAccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

describe('Pipelines — l’aide de la palette à l’écran', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let e; let catalogue;
  const erreurs = [];
  const fiche = () => page.locator(`${R} .pl-fiche`);
  const bouton = (type) => e.palette(type).locator('[data-aide]');
  const ouvrirFiche = async (type) => { await bouton(type).click(); await page.locator(`${R} .pl-fiche[data-type="${type}"]`).waitFor(); };
  const visibles = () => page.locator(`${R} .pl-palette-el:visible`).evaluateAll((els) => els.map((x) => x.dataset.type));
  /* Départ → Codage (qui ouvre une MR) → Review → Vérification : de quoi poser n'importe quel montage derrière. */
  const socle = () => doc([DEPART(), N('codage', 'codage', 1, 0, { nom: 'Codage', params: { mode: 'nouvelle', prompt: 'x', mr: 'brouillon' } }), N('review', 'review', 2, 0, { nom: 'Review' }), N('verif', 'verification', 3, 0, { nom: 'Vérification', params: { verificateurs: ['lint'] } })],
    [F('f1', 'depart', 'fait', 'codage'), F('f2', 'codage', 'fait', 'review'), F('f3', 'review', 'fait', 'verif')]);

  before(async () => {
    app = await startApp();
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    const depot = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/paiement' })).body.id;
    await app.api('POST', '/api/verifiers', { name: 'lint', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0, repos: [{ repo_id: depot, mode: 'worktree' }] });
    catalogue = (await app.api('GET', '/api/pipeline-node-types')).body;
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 950 } });
    page.on('pageerror', (x) => erreurs.push(x.message));
    e = ecran(app, page);
    await e.ouvrirOnglet();
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  test('E-AID-01 — chaque élément de la palette a son bouton ?, focusable, libellé « À quoi sert … ? »', async () => {
    await e.ouvrir(socle());
    const elements = await page.locator(`${R} .pl-palette-el`).evaluateAll((els) => els.map((x) => {
      const b = x.querySelector('[data-aide]');
      return { type: x.dataset.type, nom: x.querySelector('.pl-palette-nom').textContent, balise: b && b.tagName, libelle: b && b.getAttribute('aria-label'), ouvert: b && b.getAttribute('aria-expanded'), tab: b && b.tabIndex };
    }));
    assert.deepEqual(elements.map((x) => x.type).sort(), catalogue.types.map((t) => t.type).sort(), 'un élément par type du catalogue');
    for (const x of elements) {
      assert.equal(x.balise, 'BUTTON', `${x.type} : un vrai bouton`);
      assert.equal(x.libelle, `À quoi sert ${x.nom} ?`);
      assert.equal(x.ouvert, 'false');
      assert.equal(x.tab, 0, `${x.type} : atteignable au clavier`);
      assert.equal(x.nom, DICO.fr[`pl.noeud.${x.type}.nom`]);
    }
    await bouton('review').focus();
    assert.equal(await page.evaluate(() => document.activeElement.dataset.aide), 'review');
  });

  test('E-AID-02 — ouvrir une fiche : les rubriques dans l’ordre ; entrées, sorties, issues = celles du catalogue', async () => {
    await e.ouvrir(socle());
    for (const type of ['verification', 'diagnostic', 'condition']) {
      const d = catalogue.types.find((t) => t.type === type);
      await ouvrirFiche(type);
      const titres = await fiche().locator('h6').allTextContents();
      const ordre = ['En une phrase', 'Quand l’utiliser', 'Quand ne pas l’utiliser', 'Il lui faut', 'Il rend', 'Ses issues', 'Ce qu’il écrit ailleurs', 'Montage type'];
      assert.deepEqual(titres, ordre.filter((t) => titres.includes(t)), `${type} : l’ordre de la spec`);
      for (const requis of ordre.filter((t) => t !== 'Ce qu’il écrit ailleurs')) assert.ok(titres.includes(requis), `${type} : rubrique « ${requis} »`);
      assert.equal(await fiche().locator('[data-rubrique="phrase"] p').textContent(), DICO.fr[`pl.aide.${type}.phrase`]);
      assert.deepEqual(await fiche().locator('[data-liste="issues"] li').evaluateAll((els) => els.map((x) => x.dataset.issue)), d.issues.map((i) => i.cle), `${type} : ses issues`);
      assert.equal(await fiche().locator('[data-liste="entrees"] li').count(), d.entrees.length, `${type} : ses entrées`);
      const sorties = await fiche().locator('[data-liste="sorties"] code').allTextContents();
      assert.deepEqual(sorties.map((s) => s.replace(/^\{\{[^.]+\.|\}\}$/g, '')), d.sorties.map((s) => s.cle), `${type} : ses sorties, avec le nom à écrire dans {{…}}`);
      for (const i of d.issues) assert.ok((await fiche().locator(`[data-liste="issues"] li[data-issue="${i.cle}"]`).textContent()).includes(DICO.fr[`pl.aide.${type}.issue.${i.cle}`]), `${type}.${i.cle} : son explication`);
    }
  });

  test('E-AID-03 / E-AID-04 — Échap, la croix, un clic ailleurs ferment ; ouvrir une autre fiche la remplace ; le focus va à la fiche et revient au bouton', async () => {
    await e.ouvrir(socle());
    // Échap — et le focus (E-AID-04)
    await ouvrirFiche('review');
    assert.equal(await page.evaluate(() => document.activeElement.classList.contains('pl-fiche')), true, 'la fiche prend le focus');
    assert.equal(await bouton('review').getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await fiche().waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.aide), 'review', 'le focus revient au bouton');
    assert.equal(await bouton('review').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('#plEditeurModal').isVisible(), true, 'Échap ferme la fiche, pas la fenêtre');
    // la croix
    await ouvrirFiche('review');
    await fiche().locator('[data-aide-fermer]').click();
    await fiche().waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.aide), 'review');
    // un clic ailleurs
    await ouvrirFiche('review');
    const fond = await e.zone.boundingBox();
    await page.mouse.click(fond.x + fond.width - 30, fond.y + fond.height - 30);
    await fiche().waitFor({ state: 'detached' });
    // une autre fiche la remplace
    await ouvrirFiche('review');
    await bouton('tests').click();
    await page.locator(`${R} .pl-fiche[data-type="tests"]`).waitFor();
    assert.equal(await fiche().count(), 1);
    assert.equal(await bouton('review').getAttribute('aria-expanded'), 'false');
    assert.equal(await bouton('tests').getAttribute('aria-expanded'), 'true');
    // le même bouton la referme
    await bouton('tests').click();
    await fiche().waitFor({ state: 'detached' });
  });

  test('E-AID-05 — ouvrir une fiche ne change ni la sélection ni le canevas', async () => {
    await e.ouvrir(socle());
    await e.selectionner('review');
    const avant = JSON.stringify(await e.definition());
    await ouvrirFiche('git');
    assert.equal(await page.locator(`${R} .pl-noeud[data-cle="review"][data-sel]`).count(), 1, 'la sélection reste');
    assert.equal(await e.panneau.getAttribute('data-sel'), 'noeud');
    assert.equal(JSON.stringify(await e.definition()), avant);
    assert.equal(await e.editeur.getAttribute('data-modifie'), '0');
    await page.keyboard.press('Escape');
    await fiche().waitFor({ state: 'detached' });
    assert.equal(await page.locator(`${R} .pl-noeud[data-cle="review"][data-sel]`).count(), 1);
  });

  test('E-AID-06 — « + Ajouter au canevas » pose le nœud à droite de la sélection', async () => {
    await e.ouvrir(socle());
    await e.selectionner('verif');
    await ouvrirFiche('approbation');
    await fiche().locator('[data-aide-ajouter]').click();
    await page.locator(`${R} .pl-noeud[data-type="approbation"]`).waitFor();
    const d = await e.definition();
    const repere = d.noeuds.find((n) => n.cle === 'verif'), neuf = d.noeuds.find((n) => n.type === 'approbation');
    assert.deepEqual([neuf.col, neuf.lig], [repere.col + 1, repere.lig], 'la première case libre à droite');
    assert.equal(await fiche().count(), 0);
    assert.equal(await page.locator(`${R} .pl-noeud[data-type="approbation"][data-sel]`).count(), 1, 'le nouveau nœud est sélectionné, prêt à être réglé');
  });

  test('E-AID-07 — « Insérer le montage type » pose les nœuds ET les flèches (relus par l’API)', async () => {
    await e.ouvrir(socle());
    await e.selectionner('verif');
    await ouvrirFiche('diagnostic');
    await fiche().locator('[data-aide-montage]').click();
    await page.locator(`${R} .pl-noeud[data-type="diagnostic"]`).waitFor();
    const p = await e.enregistrer();
    const diag = p.definition.noeuds.find((n) => n.type === 'diagnostic');
    assert.equal(p.definition.noeuds.filter((n) => n.type === 'verification').length, 1, 'la Vérification sélectionnée est reprise, pas dupliquée');
    const tirees = p.definition.fleches.filter((f) => f.de === diag.cle || f.vers === diag.cle).map((f) => [f.de, f.issue, f.vers, f.max == null ? null : f.max]);
    assert.deepEqual(tirees, [['verif', 'branche_cassee', diag.cle, null], [diag.cle, 'corrige', 'verif', 2]], 'la flèche « branche cassée » et la boucle « corrigé ↺ ×2 »');
    await page.locator(`${R} .pl-fleche[data-de="${diag.cle}"][data-vers="verif"][data-max="2"][data-genre="boucle"]`).waitFor();
  });

  test('E-AID-08 — montage type sans le nœud requis en amont : la fiche le dit, rien n’est inséré', async () => {
    await e.ouvrir(doc([DEPART()]));
    const avant = JSON.stringify(await e.definition());
    await ouvrirFiche('diagnostic');
    await fiche().locator('[data-aide-montage]').click();
    await fiche().locator('.pl-aide-message').waitFor({ state: 'visible' });
    assert.ok((await fiche().locator('.pl-aide-message').textContent()).includes(DICO.fr['pl.noeud.verification.nom']), 'elle nomme le nœud qui manque');
    assert.equal(JSON.stringify(await e.definition()), avant, 'rien n’est inséré');
    assert.equal(await page.locator(`${R} .pl-noeud`).count(), 1);
    assert.equal(await fiche().count(), 1, 'la fiche reste ouverte pour le dire');
  });

  test('E-AID-09 — le ? de l’en-tête du panneau d’un nœud posé ouvre la même fiche', async () => {
    await e.ouvrir(socle());
    await ouvrirFiche('verification');
    const palette = await fiche().locator('.pl-aide-corps').innerHTML();
    await page.keyboard.press('Escape');
    await fiche().waitFor({ state: 'detached' });
    await e.selectionner('verif');
    const aide = e.panneau.locator('[data-aide="verification"]');
    assert.equal(await aide.getAttribute('aria-label'), 'À quoi sert Vérification ?');
    await aide.click();
    await page.locator(`${R} .pl-fiche[data-type="verification"]`).waitFor();
    assert.equal(await fiche().locator('.pl-aide-corps').innerHTML(), palette, 'le même contenu');
    assert.equal(await aide.getAttribute('aria-expanded'), 'true');
    await page.keyboard.press('Escape');
    await fiche().waitFor({ state: 'detached' });
    assert.equal(await page.evaluate(() => document.activeElement.dataset.aide), 'verification');
    assert.equal(await page.evaluate((sel) => document.querySelector(`${sel} .pl-panneau`).contains(document.activeElement), R), true, 'le focus revient au ? du panneau');
  });

  test('E-AID-10 — la recherche « tests cassés » dans la palette fait remonter Diagnostic', async () => {
    await e.ouvrir(socle());
    await page.locator(`${R} .pl-palette-cherche`).fill('tests cassés');
    const restent = await visibles();
    assert.ok(restent.includes('diagnostic'), `Diagnostic remonte (reste : ${restent.join(', ')})`);
    assert.ok(restent.length < catalogue.types.length, 'et la palette est bien filtrée');
    assert.ok(!sansAccent(DICO.fr['pl.noeud.diagnostic.nom']).includes('tests casses'), 'sans que son nom le dise');
  });

  test('E-AID-11 — la fiche d’un nœud qui écrit ailleurs porte la rubrique « Ce qu’il écrit ailleurs »', async () => {
    await e.ouvrir(socle());
    const ecrit = (t) => t.ecritDehors === true || (Array.isArray(t.ecritDehors) && t.ecritDehors.length > 0);
    const dehors = catalogue.types.filter(ecrit).map((t) => t.type);
    assert.ok(dehors.includes('merge_request') && dehors.includes('jira') && dehors.includes('git'), `le catalogue dit qui écrit ailleurs (${dehors.join(', ')})`);
    for (const type of dehors) {
      await ouvrirFiche(type);
      assert.equal(await fiche().locator('[data-rubrique="ecrit"]').count(), 1, `${type} : la rubrique est là`);
      assert.ok((await fiche().locator('[data-rubrique="ecrit"] p').first().textContent()).trim().length > 20, `${type} : dit en toutes lettres`);
    }
    // un nœud qui n'écrit nulle part et n'a pas de texte « écrit » n'a pas la rubrique
    const sans = catalogue.types.find((t) => !ecrit(t) && !DICO.fr[`pl.aide.${t.type}.ecrit`]);
    await ouvrirFiche(sans.type);
    assert.equal(await fiche().locator('[data-rubrique="ecrit"]').count(), 0, `${sans.type} : pas de rubrique`);
  });

  test('E-AID-12 — survol long d’un point de sortie : l’explication de cette issue seulement', async () => {
    await e.ouvrir(socle());
    const pt = await e.centre(e.sortie('verif', 'branche_cassee'));
    await page.mouse.move(pt.x - 40, pt.y - 60);
    await page.mouse.move(pt.x, pt.y, { steps: 4 });
    const bulle = page.locator(`${R} .pl-bulle[data-issue="branche_cassee"]`);
    await bulle.waitFor();
    assert.ok((await bulle.textContent()).includes(DICO.fr['pl.aide.verification.issue.branche_cassee']));
    assert.equal(await page.locator(`${R} .pl-bulle`).count(), 1);
    assert.equal(await fiche().count(), 0, 'la bulle, pas la fiche entière');
    const fond = await e.zone.boundingBox();
    await page.mouse.move(fond.x + fond.width - 30, fond.y + fond.height - 30);
    await bulle.waitFor({ state: 'detached' });
  });

  test('U-CAT-04 — recherche dans la palette : par le nom ; par un mot de « Quand l’utiliser » — le nœud remonte dans les deux cas', async () => {
    await e.ouvrir(socle());
    const champ = page.locator(`${R} .pl-palette-cherche`);
    for (const t of catalogue.types) {
      const nom = DICO.fr[`pl.noeud.${t.type}.nom`];
      await champ.fill(nom);
      assert.ok((await visibles()).includes(t.type), `« ${nom} » fait remonter ${t.type}`);
      // le mot le plus long de son « Quand l'utiliser » qui n'est pas dans son nom
      const mot = sansAccent(DICO.fr[`pl.aide.${t.type}.quand`]).split(/[^a-z0-9]+/).filter((m) => m.length >= 5 && !sansAccent(nom).includes(m)).sort((a, b) => b.length - a.length)[0];
      assert.ok(mot, `${t.type} : un mot à chercher dans son « Quand l’utiliser »`);
      await champ.fill(mot);
      assert.ok((await visibles()).includes(t.type), `« ${mot} » (Quand l’utiliser) fait remonter ${t.type}`);
    }
    await champ.fill('zzz-aucun-noeud');
    assert.deepEqual(await visibles(), []);
    assert.equal(await page.locator(`${R} .pl-palette [data-no-match]`).isVisible(), true);
    assert.equal(await page.locator(`${R} .pl-palette-famille:visible`).count(), 0, 'les titres de famille vides disparaissent');
    await champ.fill('');
    assert.equal((await visibles()).length, catalogue.types.length);
  });

  test('U-CAT-05 — le montage type d’un nœud, inséré après le nœud requis, est un fragment de pipeline valide', async (ctx) => {
    // Structurellement valide : aucune flèche bancale, aucun cycle sans borne, aucune case partagée. Les seules
    // erreurs admises sont les réglages qu'il reste à faire sur les nœuds neufs (un champ ou une entrée à remplir).
    const A_REGLER = ['champ-obligatoire', 'entree-obligatoire'];
    // Défaut du CATALOGUE (serveur), pas de l'éditeur : le montage type du Codage est « Manuel → Codage → Review », mais
    // un Codage naît avec `mr: 'non'` (son défaut) — la Review qui le suit est alors refusée (`sans-mr`). Le montage
    // livré n'est donc pas valide tel quel : il faut que le défaut de `mr`, ou le montage, change côté serveur.
    const A_REVOIR = {};
    const types = catalogue.types.filter((t) => t.famille !== 'declencheur' && ((t.aide.montage || []).length || (t.aide.fleches || []).length));
    assert.ok(types.length >= 10, 'presque tous les types ont un montage');
    for (const t of types) await ctx.test(`U-CAT-05 — ${t.type}`, { todo: A_REVOIR[t.type] || false }, async () => {
      await e.ouvrir(socle());
      const avant = await e.definition();
      assert.deepEqual((await app.api('POST', '/api/pipelines/validate', { definition: avant })).body.erreurs, [], 'le socle est valide avant l’insertion');
      // Après le nœud requis quand le type en demande un ; sinon après le dernier nœud du socle.
      const requis = (t.aide.avant || []).map((type) => avant.noeuds.find((n) => n.type === type)).find(Boolean);
      await e.selectionner(requis ? requis.cle : 'verif');
      await ouvrirFiche(t.type);
      await fiche().locator('[data-aide-montage]').click();
      await fiche().waitFor({ state: 'detached' });
      const d = await e.definition();
      const neufs = d.noeuds.filter((n) => !avant.noeuds.some((a) => a.cle === n.cle));
      assert.ok(neufs.some((n) => n.type === t.type), `${t.type} : le nœud est posé`);
      assert.ok(d.fleches.length > avant.fleches.length, `${t.type} : avec ses flèches`);
      assert.equal(d.noeuds.filter((n) => n.type.startsWith('declencheur.')).length, 1, `${t.type} : jamais un second déclencheur`);
      assert.equal(new Set(d.noeuds.map((n) => `${n.col}:${n.lig}`)).size, d.noeuds.length, `${t.type} : une case par nœud`);
      for (const f of (t.aide.fleches || [])) {
        assert.ok(d.fleches.some((x) => d.noeuds.find((n) => n.cle === x.de).type === f.de && x.issue === f.issue && d.noeuds.find((n) => n.cle === x.vers).type === f.vers && (f.max == null || x.max === f.max)), `${t.type} : la flèche ${f.de}.${f.issue} → ${f.vers} du montage`);
      }
      const v = (await app.api('POST', '/api/pipelines/validate', { definition: d })).body;
      const bancales = v.erreurs.filter((m) => !A_REGLER.includes(m.code) || !neufs.some((n) => n.cle === m.cle));
      assert.deepEqual(bancales, [], `${t.type} : le montage inséré est valide`);
    });
  });

  test('aucune erreur JavaScript pendant ces parcours', () => { assert.deepEqual(erreurs, []); });
});
