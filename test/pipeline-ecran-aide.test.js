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
const DICO_ED = require('../public/i18n/pipelines-editeur.js');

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
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });   // fonction expérimentale : activée pour ces tests
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'app-')));
    const depot = (await app.api('POST', '/api/repos', { url: repo.url, project: 'grp/paiement' })).body.id;
    await app.api('POST', '/api/verifiers', { name: 'lint', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0, repos: [{ repo_id: depot, mode: 'worktree' }] });
    // Pour les champs du panneau : un second dépôt et un second vérificateur (une liste à ordonner), un profil
    // d'agent, et un skill « de dépôt » posé là où le scan va chercher le clone de grp/paiement.
    await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/compta', project: 'grp/compta' });
    await app.api('POST', '/api/verifiers', { name: 'unit', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: 0, repos: [{ repo_id: depot, mode: 'worktree' }] });
    assert.ok((await app.api('POST', '/api/agents', { name: 'Relecteur', kind: 'explore' })).status < 400, 'le profil d’agent est créé');
    const clone = path.join((await app.api('GET', '/api/config')).body.clone_path, 'grp__paiement', '.claude/skills/revue-maison');
    fs.mkdirSync(clone, { recursive: true });
    fs.writeFileSync(path.join(clone, 'SKILL.md'), '---\nname: revue-maison\ndescription: Relit selon les règles du dépôt.\n---\n\nRelis.\n');
    await app.api('POST', '/api/skills/rescan');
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

  /* ---------- LES TYPES DE CHAMPS DU PANNEAU D'UN NŒUD (champs.js, champs-listes.js) ----------
     Chaque champ est rempli par le vrai geste ; l'effet se lit dans le document de l'écran (`definition()`),
     puis par l'API une fois enregistré quand le champ part au serveur. */
  const champ = (cle) => e.panneau.locator(`[data-champ="${cle}"]`);
  /* Attendre qu'un paramètre du nœud vaille `voulu` dans le document de l'écran (undefined : clé absente). */
  const attendreParam = (cle, nom, voulu) => page.waitForFunction(([c, k, v]) => {
    const n = PL_FEN.editeur.definition().noeuds.find((x) => x.cle === c);
    return n && JSON.stringify((n.params || {})[k]) === v;
  }, [cle, nom, voulu === undefined ? undefined : JSON.stringify(voulu)]);
  /* Choisir dans un combo à recherche du panneau : taper (facultatif), puis cliquer l'option (sa valeur, ou un
     filtre Playwright comme `{ hasText }`). */
  async function choisirCombo(racine, combo, texte, option) {
    const saisie = racine.locator(`[data-combo="${combo}"]`);
    await saisie.click();
    if (texte) await saisie.pressSequentially(texte);
    const opts = racine.locator('.combo-options:not([hidden]) .combo-opt[data-v]');
    const opt = typeof option === 'string' ? opts.and(page.locator(`[data-v=${JSON.stringify(option)}]`)) : opts.filter(option);
    await opt.first().waitFor();
    await opt.first().click();
  }

  /* « CI rouge » ne vérifie qu'UNE branche par dépôt : son déclencheur ne demande pas de base. Dès qu'un nœud du
     dessin en lit une (une Approbation n'est pas déclarée « sans base »), elle revient ; et une base déjà enregistrée
     n'est jamais cachée. */
  test('Ch-depots — la base n’est demandée que si un nœud du dessin la lit', async () => {
    const ci = (params) => doc([N('depart', 'declencheur.horaire', 0, 0, { nom: 'Chaque matin', params }), N('chaque', 'pour_chaque', 1, 0, { nom: 'Chaque', params: { liste: 'depots' } }), N('ci', 'ci', 2, 0, { nom: 'CI' }), N('todo', 'sortie', 3, 0, { nom: 'Todo', params: { variante: 'todo', titre: 'CI rouge', texte: 'x' } })],
      [F('f1', 'depart', 'fait', 'chaque'), F('f2', 'chaque', 'chaque', 'ci'), F('f3', 'ci', 'rouge', 'todo')]);
    await e.ouvrir(ci({ horaire: 'daily 07:00' }));
    await e.selectionner('depart');
    const ligne = (k) => champ('depots').locator(`.pl-depot[data-rang="${k}"]`);
    await champ('depots').locator('[data-ajouter-depot]').click();
    await ligne(0).locator('[data-combo="pl-depot-head"]').waitFor();
    assert.equal(await ligne(0).locator('[data-combo="pl-depot-base"]').count(), 0, 'pas de champ « Base »');
    await choisirCombo(ligne(0), 'pl-depot-id', 'paie', 'gitlab:grp/paiement');
    await choisirCombo(ligne(0), 'pl-depot-head', 'main', 'main');
    await attendreParam('depart', 'depots', [{ depot: 'gitlab:grp/paiement', head: 'main' }]);
    // Une base déjà enregistrée reste visible, donc effaçable.
    await e.ouvrir(ci({ horaire: 'daily 07:00', depots: [{ depot: 'gitlab:grp/paiement', base: 'develop', head: 'main' }] }));
    await e.selectionner('depart');
    assert.equal(await ligne(0).locator('[data-combo="pl-depot-base"]').inputValue(), 'develop');
  });

  test('Ch-horaire / Ch-depots / nombre — l’horaire, les dépôts (base, retirer une ligne) et « − » d’un déclencheur horaire, relus par l’API', async () => {
    await e.ouvrir(doc([N('depart', 'declencheur.horaire', 0, 0, { nom: 'Chaque matin' }), N('ok', 'approbation', 1, 0, { nom: 'OK', params: { texte: 'On continue ?' } })], [F('f1', 'depart', 'fait', 'ok')]));
    await e.selectionner('depart');
    // l'horaire : un texte libre, avec sa note
    assert.equal(await champ('horaire').getAttribute('data-type-champ'), 'horaire');
    assert.equal(await champ('horaire').locator('.pl-champ-note').isVisible(), true, 'la note de syntaxe');
    await champ('horaire').locator('[data-v]').fill('weekly mon,thu 07:00');
    await attendreParam('depart', 'horaire', 'weekly mon,thu 07:00');
    await champ('horaire').locator('[data-v]').fill('');
    await attendreParam('depart', 'horaire', undefined);
    await champ('horaire').locator('[data-v]').fill('daily 06:30');
    await attendreParam('depart', 'horaire', 'daily 06:30');
    // les dépôts : deux lignes, une base choisie sur la seconde, puis la première retirée
    const ligne = (k) => champ('depots').locator(`.pl-depot[data-rang="${k}"]`);
    await champ('depots').locator('[data-ajouter-depot]').click();
    await choisirCombo(ligne(0), 'pl-depot-id', 'paie', 'gitlab:grp/paiement');
    await attendreParam('depart', 'depots', [{ depot: 'gitlab:grp/paiement' }]);
    await champ('depots').locator('[data-ajouter-depot]').click();
    await choisirCombo(ligne(1), 'pl-depot-id', 'compta', 'gitlab:grp/compta');
    await attendreParam('depart', 'depots', [{ depot: 'gitlab:grp/paiement' }, { depot: 'gitlab:grp/compta' }]);
    // la forge n'est pas joignable ici : la branche tapée reste proposée (saisie libre)
    await choisirCombo(ligne(1), 'pl-depot-base', 'develop', 'develop');
    await attendreParam('depart', 'depots', [{ depot: 'gitlab:grp/paiement' }, { depot: 'gitlab:grp/compta', base: 'develop' }]);
    await ligne(0).locator('[data-retirer]').click();
    await attendreParam('depart', 'depots', [{ depot: 'gitlab:grp/compta', base: 'develop' }]);
    assert.equal(await champ('depots').locator('.pl-depot').count(), 1, 'une seule ligne reste à l’écran');
    assert.equal(await ligne(0).locator('[data-combo="pl-depot-base"]').inputValue(), 'develop');
    // « − » d'un nombre : part du défaut (20), et s'arrête au minimum (1)
    await champ('max_par_jour').locator('[data-pas="-1"]').click();
    await attendreParam('depart', 'max_par_jour', 19);
    assert.equal(await champ('max_par_jour').locator('[data-v]').inputValue(), '19');
    await champ('simultanes').locator('[data-pas="-1"]').click();
    await attendreParam('depart', 'simultanes', 1);
    const p = await e.enregistrer(`Horaire ${Date.now()}`);
    const d = p.definition.noeuds.find((n) => n.cle === 'depart').params;
    assert.equal(d.horaire, 'daily 06:30');
    assert.deepEqual(d.depots, [{ depot: 'gitlab:grp/compta', base: 'develop' }]);
    assert.equal(d.max_par_jour, 19);
    assert.equal(d.simultanes, 1);
  });

  test('Ch-evenement — l’événement d’un déclencheur : la liste proposée est celle du catalogue', async () => {
    await e.ouvrir(doc([N('depart', 'declencheur.evenement', 0, 0, { nom: 'Sur événement' }), N('ok', 'approbation', 1, 0, { nom: 'OK', params: { texte: 'On continue ?' } })], [F('f1', 'depart', 'fait', 'ok')]));
    await e.selectionner('depart');
    const saisie = champ('evenement').locator('[data-v]');
    const liste = await saisie.getAttribute('list');
    assert.deepEqual(await page.locator(`${R} datalist[id="${liste}"] option`).evaluateAll((os) => os.map((o) => o.value)), catalogue.evenements, 'les événements du catalogue');
    assert.equal(await champ('evenement').locator('.pl-champ-note').isVisible(), true);
    await saisie.fill(catalogue.evenements[0]);
    await attendreParam('depart', 'evenement', catalogue.evenements[0]);
    await saisie.fill('');
    await attendreParam('depart', 'evenement', undefined);
  });

  test('Ch-noeud — choisir un nœud amont du bon type, revenir à « le plus proche » ; sans candidat, la note le dit', async () => {
    const s = socle();
    s.noeuds.push(N('diag', 'diagnostic', 4, 0, { nom: 'Diagnostic' }));
    s.fleches.push(F('f4', 'verif', 'echec', 'diag'));
    await e.ouvrir(s);
    await e.selectionner('diag');
    const options = (cle) => champ(cle).locator('option').evaluateAll((os) => os.map((o) => o.value));
    assert.deepEqual(await options('verification'), ['', 'verif'], 'seules les Vérifications en amont');
    assert.deepEqual(await options('session'), ['', 'codage'], 'seuls les Codages en amont');
    assert.equal(await champ('verification').locator('.pl-champ-note').count(), 0);
    await champ('verification').locator('[data-v]').selectOption('verif');
    await attendreParam('diag', 'verification', 'verif');
    await champ('session').locator('[data-v]').selectOption('codage');
    await attendreParam('diag', 'session', 'codage');
    await champ('verification').locator('[data-v]').selectOption('');
    await attendreParam('diag', 'verification', undefined);
    // sans aucun nœud du type en amont : seule l'option vide, et la note nomme le type attendu
    await e.ouvrir(doc([DEPART(), N('diag', 'diagnostic', 1, 0, { nom: 'Diagnostic' })], [F('f1', 'depart', 'fait', 'diag')]));
    await e.selectionner('diag');
    assert.deepEqual(await options('verification'), ['']);
    assert.equal(await champ('verification').locator('.pl-champ-note').textContent(), DICO_ED.fr['pled.noeud.aucun'].replace('{types}', DICO.fr['pl.noeud.verification.nom']));
  });

  test('Ch-profil — le profil d’agent d’un Codage : choisi dans la liste, puis « Aucun profil » retire la clé', async () => {
    await e.ouvrir(socle());
    await e.selectionner('codage');
    await choisirCombo(champ('profil'), 'pl-profil', 'Relec', 'Relecteur');
    await attendreParam('codage', 'profil', 'Relecteur');
    assert.equal(await champ('profil').locator('[data-combo="pl-profil"]').inputValue(), 'Relecteur');
    await choisirCombo(champ('profil'), 'pl-profil', '', '');
    await attendreParam('codage', 'profil', undefined);
    await page.waitForFunction((sel) => document.querySelector(sel).value === '', `${R} [data-champ="profil"] [data-combo="pl-profil"]`);
  });

  test('Ch-skill — « méthode : skill » fait paraître le champ ; le skill choisi garde son nom et son dépôt', async () => {
    const s = socle();
    s.noeuds.push(N('diag', 'diagnostic', 4, 0, { nom: 'Diagnostic' }));
    s.fleches.push(F('f4', 'verif', 'echec', 'diag'));
    await e.ouvrir(s);
    await e.selectionner('diag');
    assert.equal(await champ('skill').count(), 0, 'masqué tant que la méthode est « intégrée »');
    await champ('methode').locator('[data-v]').selectOption('skill');
    await champ('skill').waitFor();
    await choisirCombo(champ('skill'), 'pl-skill', 'revue', { hasText: 'revue-maison' });
    await attendreParam('diag', 'skill', { name: 'revue-maison', depot: 'gitlab:grp/paiement' });
    assert.equal(await champ('skill').locator('[data-combo="pl-skill"]').inputValue(), 'revue-maison — grp/paiement');
  });

  test('Ch-formulaire — le formulaire de lancement : ajouter, retirer, type, libellé, obligatoire ; « Lancer… » marque l’obligatoire d’un *', async () => {
    await e.ouvrir(doc([DEPART(), N('ok', 'approbation', 1, 0, { nom: 'OK', params: { texte: 'On continue ?' } })], [F('f1', 'depart', 'fait', 'ok')]));
    await e.selectionner('depart');
    const form = champ('formulaire');
    const ligne = (k) => form.locator(`.pl-form-ligne[data-rang="${k}"]`);
    const formulaire = async () => (await e.definition()).formulaire;
    const attendreForm = (pred) => page.waitForFunction(pred);
    assert.equal(await form.locator('.pl-champ-note').textContent(), DICO_ED.fr['pled.form.vide']);
    const types = catalogue.types_formulaire;
    for (let k = 0; k < 3; k += 1) {
      await form.locator('[data-ajouter-champ]').click();
      await ligne(k).waitFor();
    }
    let f = await formulaire();
    assert.deepEqual(f.map((c) => c.type), types.slice(0, 3), 'chaque ajout prend un type pas encore pris');
    assert.deepEqual(f.map((c) => c.libelle), types.slice(0, 3).map((t) => DICO.fr[`pl.typeform.${t}`]));
    assert.ok(f.every((c) => c.obligatoire === false));
    // retirer celui du milieu
    await ligne(1).locator('[data-retirer]').click();
    await attendreForm(() => PL_FEN.editeur.definition().formulaire.length === 2);
    assert.equal(await form.locator('.pl-form-ligne').count(), 2);
    // le premier : un libellé et obligatoire ; le dernier change de type
    await ligne(0).locator('[data-libelle]').fill('Ticket Jira');
    await ligne(0).locator('[data-obligatoire]').click();
    const autre = types.find((t) => t !== types[2] && t !== types[0]);
    await ligne(1).locator('[data-type]').selectOption(autre);
    await attendreForm(() => { const x = PL_FEN.editeur.definition().formulaire; return x[0].libelle === 'Ticket Jira' && x[0].obligatoire === true; });
    f = await formulaire();
    assert.deepEqual(f.map((c) => [c.type, c.libelle, c.obligatoire]), [[types[0], 'Ticket Jira', true], [autre, DICO.fr[`pl.typeform.${types[2]}`], false]]);
    const p = await e.enregistrer(`Formulaire ${Date.now()}`);
    assert.deepEqual(p.definition.formulaire, f, 'relu par l’API');
    assert.equal(p.draft, false, 'un pipeline valide, donc lançable');
    // « Lancer… » : le champ obligatoire porte son *, l'autre se dit facultatif
    await e.fermer();
    await page.evaluate(() => plCharger({ force: true }));
    await page.locator(`#plListe [data-action="pl-lancer"][data-uid="${p.uid}"]`).click();
    await page.locator('#plLancerModal:not([hidden])').waitFor();
    const lchamp = (cle) => page.locator(`#plLancerForm [data-champ="${cle}"]`);
    await lchamp(f[0].cle).waitFor();
    assert.match(await lchamp(f[0].cle).locator('.pl-lchamp-nom').textContent(), /^Ticket Jira\s*\*$/);
    assert.equal(await lchamp(f[1].cle).locator('.pl-lrequis').count(), 0);
    await page.locator('#plLancerModal .pl-fen-pied [data-action="pl-lan-fermer"]').click();
    await page.locator('#plLancerModal').waitFor({ state: 'hidden' });
  });

  test('Ch-var — « Insérer une variable » (en ligne) pose {{nœud.sortie}} au curseur, et la variable se montre par le nom du nœud', async () => {
    const s = socle();
    s.noeuds.push(N('ok', 'approbation', 4, 0, { nom: 'Feu vert' }));
    s.fleches.push(F('f4', 'verif', 'fait', 'ok'));
    await e.ouvrir(s);
    await e.selectionner('ok');
    const zone = champ('texte').locator('[data-v]');
    await zone.fill('AB');
    await attendreParam('ok', 'texte', 'AB');
    // le curseur entre A et B, au clavier
    await zone.press('End');
    await zone.press('ArrowLeft');
    await champ('texte').locator('[data-var]').click();
    const menu = page.locator(`${R} .pl-menu`);
    await menu.waitFor();
    // Un libellé se lit en entier : aucun n'est coupé par « … », et le menu tient dans la fenêtre.
    assert.deepEqual(await menu.evaluate((m) => { const r = m.getBoundingClientRect(); return [[...m.querySelectorAll('.pl-menu-el > span:first-child')].filter((s) => s.scrollWidth > s.clientWidth + 1 || getComputedStyle(s).textOverflow === 'ellipsis').length, r.left >= 0 && r.right <= window.innerWidth]; }), [0, true]);
    await menu.locator('[data-cherche$=" verif.verdict"]').click();
    await menu.waitFor({ state: 'detached' });
    await attendreParam('ok', 'texte', 'A{{verif.verdict}}B');
    assert.equal(await zone.inputValue(), 'A{{verif.verdict}}B');
    const pastille = champ('texte').locator('.pl-var');
    assert.equal(await pastille.count(), 1);
    assert.equal(await pastille.getAttribute('data-connue'), '1');
    assert.equal(await pastille.textContent(), 'Vérification.verdict', 'montrée par le NOM du nœud');
    assert.equal(await page.locator(`${R} .pl-plein`).count(), 0, 'sans passer par le plein écran');
    /* LA ZONE DONNE DE LA PLACE : elle grandit avec le texte, et une hauteur tirée à la main survit au panneau
       réécrit (choisir un autre nœud, revenir) — elle repartait à sa taille de départ. */
    const haut = () => champ('texte').locator('[data-v]').evaluate((t) => Math.round(t.getBoundingClientRect().height));
    const depart = await haut();
    await zone.fill(Array.from({ length: 14 }, (_, i) => `ligne ${i + 1}`).join('\n'));
    await page.waitForFunction(({ sel, h }) => document.querySelector(sel).getBoundingClientRect().height > h + 100, { sel: `${R} [data-champ="texte"] [data-v]`, h: depart });
    await zone.evaluate((t) => { t.style.height = '333px'; });   // ce que fait le coin tiré
    await page.waitForFunction((sel) => document.querySelector(sel).hasAttribute('data-tire'), `${R} [data-champ="texte"] [data-v]`);
    await e.selectionner('verif');
    await e.selectionner('ok');
    await page.waitForFunction((sel) => { const t = document.querySelector(sel); return t && Math.round(t.getBoundingClientRect().height) === 333; }, `${R} [data-champ="texte"] [data-v]`);
  });

  test('Ch-conditions — ajouter et retirer une ligne de règle, « toutes » / « au moins une », relu par l’API', async () => {
    const s = socle();
    s.noeuds.push(N('cond', 'condition', 4, 0, { nom: 'Condition' }));
    s.fleches.push(F('f4', 'verif', 'fait', 'cond'));
    await e.ouvrir(s);
    await e.selectionner('cond');
    const regle = champ('regle');
    const ligne = (k) => regle.locator(`.pl-cond-ligne[data-rang="${k}"]`);
    assert.equal(await regle.locator('.pl-cond-ligne').count(), 1, 'une ligne vide pour commencer');
    assert.equal(await regle.locator('[data-mode]').count(), 0, 'pas de mode à une seule ligne');
    // 1re ligne : un texte « contient » …
    await ligne(0).locator('[data-gauche]').selectOption('review.rapport');
    await page.waitForFunction((sel) => document.querySelector(sel).value === 'contient', `${R} [data-champ="regle"] .pl-cond-ligne[data-rang="0"] [data-op]`);
    await ligne(0).locator('[data-droite]').fill('RAS');
    await attendreParam('cond', 'regle', { tous: [{ gauche: 'review.rapport', op: 'contient', droite: 'RAS' }] });
    // … 2e ligne : un nombre, le champ de droite devient numérique
    await regle.locator('[data-ajouter-ligne]').click();
    await ligne(1).locator('[data-gauche]').selectOption('review.note');
    await page.waitForFunction((sel) => { const x = document.querySelector(sel); return x && x.type === 'number'; }, `${R} [data-champ="regle"] .pl-cond-ligne[data-rang="1"] [data-droite]`);
    await ligne(1).locator('[data-op]').selectOption('>=');
    await ligne(1).locator('[data-droite]').fill('8');
    const deux = [{ gauche: 'review.rapport', op: 'contient', droite: 'RAS' }, { gauche: 'review.note', op: '>=', droite: 8 }];
    await attendreParam('cond', 'regle', { tous: deux });
    // à deux lignes, le mode paraît : « au moins une »
    await regle.locator('[data-mode]').selectOption('un');
    await attendreParam('cond', 'regle', { un: deux });
    // retirer la 1re : il reste la seconde, et le mode disparaît
    await ligne(0).locator('[data-retirer]').click();
    await attendreParam('cond', 'regle', { un: [deux[1]] });
    assert.equal(await regle.locator('.pl-cond-ligne').count(), 1);
    assert.equal(await regle.locator('[data-mode]').count(), 0);
    const p = await e.enregistrer(`Condition ${Date.now()}`);
    assert.deepEqual(p.definition.noeuds.find((n) => n.cle === 'cond').params.regle, { un: [deux[1]] });
  });

  test('vérificateurs et nombre — cocher, descendre, décocher ; « − » s’arrête au minimum ; relu par l’API', async () => {
    await e.ouvrir(socle());
    await e.selectionner('verif');
    const liste = champ('verificateurs');
    await liste.locator('.pl-verif[data-nom="unit"]').waitFor();
    assert.equal(await liste.locator('.pl-verif[data-nom="lint"][data-coche]').count(), 1);
    // cocher « unit » : il passe en second ; puis descendre « lint » : l'ordre s'inverse
    await liste.locator('[data-verif="unit"]').click();
    await attendreParam('verif', 'verificateurs', ['lint', 'unit']);
    await liste.locator('[data-descendre="lint"]').click();
    await attendreParam('verif', 'verificateurs', ['unit', 'lint']);
    assert.deepEqual(await liste.locator('.pl-verif[data-coche]').evaluateAll((els) => els.map((x) => x.dataset.nom)), ['unit', 'lint'], 'l’ordre se voit');
    assert.equal(await liste.locator('[data-descendre="lint"]').isDisabled(), true, 'le dernier ne descend plus');
    // décocher « unit » : la ligne reste, décochée
    await liste.locator('[data-verif="unit"]').click();
    await attendreParam('verif', 'verificateurs', ['lint']);
    await liste.locator('.pl-verif[data-nom="unit"]:not([data-coche])').waitFor();
    // « − » sur les essais : 2 (défaut) → 1, puis reste à 1
    await champ('essais').locator('[data-pas="-1"]').click();
    await attendreParam('verif', 'essais', 1);
    await champ('essais').locator('[data-pas="-1"]').click();
    assert.equal(await champ('essais').locator('[data-v]').inputValue(), '1');
    const p = await e.enregistrer(`Vérifs ${Date.now()}`);
    const v = p.definition.noeuds.find((n) => n.cle === 'verif').params;
    assert.deepEqual(v.verificateurs, ['lint']);
    assert.equal(v.essais, 1);
  });

  test('aucune erreur JavaScript pendant ces parcours', () => { assert.deepEqual(erreurs, []); });
});
