'use strict';
/* GIT → « DÉPÔT LOCAL » À PLUSIEURS DÉPÔTS, ET PAR-DESSUS N'IMPORTE QUEL ÉCRAN.
 *
 *   - un onglet par dépôt ouvert ; « Ouvrir un dépôt » en ajoute un, un clic passe de l'un à l'autre,
 *     et chaque dépôt retrouve SA vue (fichiers cochés, message de commit en cours) ;
 *   - les pastilles disent ce qui attend sur chaque dépôt, même celui qu'on ne regarde pas ;
 *   - la liste des dépôts ouverts survit au rechargement ; fermer un onglet ne touche pas au dépôt ;
 *   - le bouton de l'en-tête, Ctrl+Shift+G et la palette ouvrent la MÊME zone dans une fenêtre par-dessus
 *     l'écran courant (le message commencé y est), Échap la referme et la rend au sous-onglet ;
 *   - la route des résumés rend une ligne par dépôt, une erreur sur la sienne. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {
  startApp, makeRemoteRepo, git, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels,
} = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Git → Dépôt local : plusieurs dépôts, et la fenêtre', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page; let racine; let idRacine;
  const erreurs = [];
  const onglet = (nom) => page.locator('#atlDepots .atl-depot', { has: page.locator('.atl-depot-projet', { hasText: new RegExp(`^${nom}`) }) });
  const statut = (nom) => git(path.join(racine, nom), ['status', '--porcelain']).split('\n').filter(Boolean).sort();

  before(async () => {
    app = await startApp();
    await app.configure();
    racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    for (const nom of ['alpha', 'beta']) {
      const distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, `rem-${nom}-`)));
      git(racine, ['clone', distant.bare, nom]);
      poserIdentiteGit(path.join(racine, nom));
    }
    // alpha : propre. beta : deux fichiers en cours.
    fs.writeFileSync(path.join(racine, 'beta', 'src/app.js'), 'const a = 2;\n');
    fs.writeFileSync(path.join(racine, 'beta', 'note.txt'), 'à faire\n');
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;

    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await afficherMenusOptionnels(page);
    await page.goto(app.base);
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  test('première visite : le premier projet s’ouvre seul, dans son onglet', async () => {
    await page.waitForSelector('#gsub-local.active #atlCorps .atl-tete');
    assert.equal(await page.locator('#atlDepots .atl-depot').count(), 1);
    assert.equal(await onglet('alpha').evaluate((e) => e.classList.contains('active')), true);
  });

  test('« Ouvrir un dépôt » ajoute un onglet et y passe ; les pastilles disent ce qui attend', async () => {
    await page.locator('#atlDepotPlus').click();
    await page.locator('#atlAjout [data-combo="atl-projet"]').fill('beta');
    await page.locator('#atlAjout .combo-opt[data-v="beta"]').click();
    await page.waitForSelector('#atlAjout', { state: 'hidden' });
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="note.txt"]');
    assert.equal(await page.locator('#atlDepots .atl-depot').count(), 2);
    assert.equal(await onglet('beta').evaluate((e) => e.classList.contains('active')), true);
    await page.waitForFunction(() => /●2/.test([...document.querySelectorAll('#atlDepots .atl-depot')].find((e) => /beta/.test(e.textContent)).textContent));
    assert.match(await onglet('beta').locator('.atl-depot-ref').innerText(), /main/);
  });

  test('chaque dépôt retrouve sa vue : fichier coché et message de commit', async () => {
    await page.locator('#atlGrille .atl-fichier[data-path="note.txt"] .atl-coche').click();
    await page.locator('#atlMessage').fill('wip beta');
    await onglet('alpha').locator('.atl-depot-nom').click();
    await page.waitForFunction(() => document.querySelector('#atlDepots .atl-depot.active').textContent.includes('alpha')
      && document.querySelector('#atlCorps .atl-tete') && !document.querySelector('#atlGrille .atl-fichier'));
    // alpha, qu'on ne regarde plus, garde sa pastille : beta en a deux en cours.
    assert.match(await onglet('beta').innerText(), /●2/);
    await onglet('beta').locator('.atl-depot-nom').click();
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="note.txt"]');
    assert.equal(await page.locator('#atlGrille .atl-fichier[data-path="note.txt"] .atl-coche').isChecked(), true);
    assert.equal(await page.locator('#atlMessage').inputValue(), 'wip beta');
  });

  test('la liste des dépôts ouverts survit au rechargement', async () => {
    await page.reload();
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#tab-git .subnav [data-gsub="local"]').click();
    await page.waitForSelector('#atlGrille .atl-fichier[data-path="note.txt"]');
    assert.deepEqual(await page.locator('#atlDepots .atl-depot-projet').allInnerTexts(), ['alpha', 'beta']);
    assert.equal(await onglet('beta').evaluate((e) => e.classList.contains('active')), true, 'on revient sur le dernier regardé');
  });

  test('la fenêtre : par-dessus un autre écran, la même zone, Échap la rend au sous-onglet', async () => {
    await page.locator('#atlMessage').fill('commencé dans l’onglet');
    await page.locator('nav button[data-tab="notes"]').click();
    await page.waitForSelector('#tab-notes.active');
    // La pastille de l'en-tête : les fichiers en cours de tous les dépôts ouverts.
    assert.equal(await page.locator('#atlFenetreN').innerText(), '2');
    await page.locator('#atlFenetreBtn').click();
    // L'ouverture relit l'état et redessine la zone : écrire avant la fin, c'est écrire dans le champ qu'elle remplace.
    await page.waitForSelector('#atlFenetre:not([hidden]) #atlZone #atlCorps:not([aria-busy]) #atlGrille .atl-fichier');
    assert.equal(await page.locator('#tab-notes.active').count(), 1, 'l’écran courant ne change pas');
    assert.equal(await page.locator('#atlFenetre #atlMessage').inputValue(), 'commencé dans l’onglet', 'la même zone, pas une copie');
    await page.locator('#atlFenetre #atlMessage').fill('fini dans la fenêtre');
    await page.keyboard.press('Escape');
    await page.waitForSelector('#atlFenetre', { state: 'hidden' });
    assert.equal(await page.locator('#atlMaison #atlZone').count(), 1, 'la zone est rendue au sous-onglet');

    await page.keyboard.press('Control+Shift+G');
    await page.waitForSelector('#atlFenetre:not([hidden]) #atlZone');
    await page.locator('#atlFenetreFermer').click();
    await page.waitForSelector('#atlFenetre', { state: 'hidden' });

    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#gsub-local.active #atlMessage');
    assert.equal(await page.locator('#atlMessage').inputValue(), 'fini dans la fenêtre');
    assert.equal(await page.locator('#atlAilleurs').isHidden(), true);
  });

  test('la palette ouvre la fenêtre sur un dépôt ouvert', async () => {
    await onglet('alpha').locator('.atl-depot-nom').click();
    await page.waitForFunction(() => document.querySelector('#atlDepots .atl-depot.active').textContent.includes('alpha'));
    await page.locator('nav button[data-tab="notes"]').click();
    await page.click('#paletteTrigger');
    await page.waitForSelector('#paletteModal:not([hidden])');
    await page.fill('#paletteInput', 'Dépôt local : beta');
    await page.waitForFunction(() => [...document.querySelectorAll('#paletteList .palette-item')].some((e) => e.textContent.includes('Dépôt local : beta')));
    await page.locator('#paletteList .palette-item', { hasText: 'Dépôt local : beta' }).first().click();
    await page.waitForSelector('#atlFenetre:not([hidden]) #atlGrille .atl-fichier[data-path="note.txt"]');
    assert.equal(await onglet('beta').evaluate((e) => e.classList.contains('active')), true);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#atlFenetre', { state: 'hidden' });
  });

  /* Rechercher : le contenu de tous les fichiers du dépôt ouvert, suivis ET nouveaux, par `git grep`. */
  test('rechercher dans le contenu : les nouveaux fichiers compris, casse, expression, chemins exclus', async () => {
    const q = (p) => app.api('GET', `/api/git/atelier/recherche?root_id=${idRacine}&name=beta&${new URLSearchParams(p)}`);
    const chemins = (r) => r.body.fichiers.map((x) => x.path).sort();
    let r = await q({ q: 'FAIRE' });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(chemins(r), ['note.txt'], 'un fichier jamais ajouté est cherché aussi');
    assert.deepEqual(r.body.fichiers[0].lignes, [{ n: 1, texte: 'à faire' }]);
    assert.equal((await q({ q: 'FAIRE', casse: 1 })).body.fichiers.length, 0, 'la casse respectée sur demande');
    r = await q({ q: 'a *= *[0-9]', regex: 1 });
    assert.deepEqual(chemins(r), ['src/app.js']);
    assert.equal((await q({ q: 'a *= *[0-9]' })).body.fichiers.length, 0, 'texte exact par défaut');
    assert.equal((await q({ q: 'faire', chemin: '!note.txt' })).body.fichiers.length, 0, 'un chemin exclu');
    assert.deepEqual(chemins(await q({ q: 'faire', chemin: '*.txt' })), ['note.txt']);
    r = await q({ q: '(', regex: 1 });
    assert.notEqual(r.status, 200);
    assert.match(r.body.error, /Expression régulière/);
  });

  test('l’onglet Rechercher : une ligne trouvée ouvre le fichier à cet endroit, puis dans Fichiers ; la recherche reste au dépôt', async () => {
    await page.locator('nav button[data-tab="git"]').click();
    await page.locator('#atlCorps [data-atab="recherche"]').click();
    await page.locator('#atlRechQ').fill('faire');
    const ligneTrouvee = page.locator('#atlRechRes .atl-rech-ligne[data-rech-path="note.txt"]');
    await ligneTrouvee.waitFor();
    assert.equal(await ligneTrouvee.locator('.atl-rech-mark').innerText(), 'faire');
    await ligneTrouvee.click();
    await page.locator('#atlRechVue .atl-rech-bande[data-ligne="1"]').waitFor();
    // Un autre dépôt n'a pas cette recherche ; revenir rend la sienne.
    await onglet('alpha').locator('.atl-depot-nom').click();
    await page.waitForFunction(() => document.querySelector('#atlDepots .atl-depot.active').textContent.includes('alpha') && ATL_RECH.q === '');
    await onglet('beta').locator('.atl-depot-nom').click();
    await page.waitForFunction(() => document.querySelector('#atlRechQ') && document.querySelector('#atlRechQ').value === 'faire');
    await ligneTrouvee.click();
    await page.locator('#atlRechDetail [data-rech-fichiers]').click();
    await page.waitForSelector('#atlArbDetail .atl-fich-code');
    assert.equal(await page.locator('#atlCorps [data-atab="fichiers"]').evaluate((e) => e.classList.contains('active')), true);
    assert.match(await page.locator('#atlArbDetail .atl-detail-tete code').innerText(), /note\.txt/);
  });

  /* REVENIR SUR UN DÉPÔT ROUVRE CE QU'IL MONTRAIT : le fichier de l'onglet Fichiers, le commit de l'Historique, la
     ligne trouvée — sans rien rouvrir à la main. Chaque dépôt garde le sien. */
  test('passer d’un dépôt à l’autre garde le fichier ouvert, le commit choisi, la ligne trouvée', async () => {
    const actif = (nom) => page.waitForFunction((n) => document.querySelector('#atlDepots .atl-depot.active').textContent.includes(n), nom);
    // beta est sur Fichiers, note.txt ouvert (test précédent). alpha ouvre README.md dans Fichiers.
    await onglet('alpha').locator('.atl-depot-nom').click();
    await actif('alpha');
    await page.locator('#atlCorps [data-atab="fichiers"]').click();
    await page.locator('#atlArbre .tree-file', { hasText: 'README.md' }).click();
    await page.waitForFunction(() => /README\.md/.test((document.querySelector('#atlArbDetail .atl-detail-tete code') || {}).textContent || ''));
    await onglet('beta').locator('.atl-depot-nom').click();
    await actif('beta');
    await page.waitForFunction(() => document.querySelector('#atlArbDetail .atl-fich-code')
      && /note\.txt/.test(document.querySelector('#atlArbDetail .atl-detail-tete code').textContent), null, { timeout: 15000 });
    // L'Historique : un commit ouvert, gardé au retour.
    await page.locator('#atlCorps [data-atab="historique"]').click();
    const premier = page.locator('#atlLogListe .atl-commit-ligne').first();
    await premier.waitFor();
    const sha = await premier.getAttribute('data-sha');
    await premier.click();
    await page.waitForSelector(`#atlLogListe .atl-commit-ligne.active[data-sha="${sha}"]`);
    await onglet('alpha').locator('.atl-depot-nom').click();
    await actif('alpha');
    // alpha retrouve SON onglet et SON fichier.
    await page.waitForFunction(() => /README\.md/.test((document.querySelector('#atlArbDetail .atl-detail-tete code') || {}).textContent || ''));
    await onglet('beta').locator('.atl-depot-nom').click();
    await actif('beta');
    await page.waitForSelector(`#atlLogListe .atl-commit-ligne.active[data-sha="${sha}"]`);
    await page.waitForFunction(() => !!document.querySelector('#atlDetail .atl-detail-tete'));
    // La recherche rend aussi sa ligne trouvée.
    await page.locator('#atlCorps [data-atab="recherche"]').click();
    await page.locator('#atlRechVue .atl-rech-bande[data-ligne="1"]').waitFor();
  });

  /* CHANGER D'ONGLET NE RELIT RIEN : ni un volet déjà vu, ni un dépôt déjà ouvert — un fichier écrit sur le disque entre-temps
     n'apparaît pas tant qu'on ne demande pas ↻, qui relit l'état ET le volet ouvert. On compte les lectures du serveur. */
  test('passer d’un onglet à l’autre redessine sans relire ; ↻ relit', async () => {
    const actif = (nom) => page.waitForFunction((n) => document.querySelector('#atlDepots .atl-depot.active').textContent.includes(n), nom);
    const lus = [];
    const ecoute = (req) => { const m = /\/api\/git\/atelier\/([a-z/-]+)\?/.exec(req.url()); if (m && req.method() === 'GET') lus.push(m[1]); };
    await onglet('beta').locator('.atl-depot-nom').click();
    await actif('beta');
    await page.locator('#atlCorps [data-atab="fichiers"]').click();
    await page.locator('#atlArbre .tree-file', { hasText: 'note.txt' }).waitFor();
    await page.locator('#atlCorps [data-atab="stash"]').click();
    await page.locator('#atlStashListe .atl-vide, #atlStashListe li').first().waitFor();
    page.on('request', ecoute);
    try {
      // Volets déjà vus : Fichiers, Stash, Historique, Modifications — puis l'autre dépôt, et retour.
      for (const v of ['fichiers', 'historique', 'stash', 'modifs', 'fichiers']) {
        await page.locator(`#atlCorps [data-atab="${v}"]`).click();
        await page.waitForFunction((x) => document.querySelector(`#atlCorps [data-atab="${x}"]`).classList.contains('active'), v);
      }
      await page.locator('#atlArbre .tree-file', { hasText: 'note.txt' }).waitFor();
      await onglet('alpha').locator('.atl-depot-nom').click();
      await actif('alpha');
      await page.locator('#atlArbre .tree-file', { hasText: 'README.md' }).waitFor();
      fs.writeFileSync(path.join(racine, 'beta', 'nouveau-sur-disque.txt'), 'x\n');
      await onglet('beta').locator('.atl-depot-nom').click();
      await actif('beta');
      await page.locator('#atlArbre .tree-file', { hasText: 'note.txt' }).waitFor();
      assert.deepEqual(lus, [], `aucune lecture en changeant d'onglet : ${lus.join(', ')}`);
      assert.equal(await page.locator('#atlArbre .tree-file', { hasText: 'nouveau-sur-disque.txt' }).count(), 0, 'pas relu : le fichier écrit n’est pas encore là');
      // ↻ : l'état et l'arbre sont relus, le nouveau fichier apparaît.
      await page.locator('#atlRelire').click();
      await page.locator('#atlArbre .tree-file', { hasText: 'nouveau-sur-disque.txt' }).waitFor();
      assert.ok(lus.includes('etat') && lus.includes('arbre'), `↻ relit l'état et le volet : ${lus.join(', ')}`);
    } finally {
      page.off('request', ecoute);
      fs.rmSync(path.join(racine, 'beta', 'nouveau-sur-disque.txt'), { force: true });
    }
  });

  /* LA BARRE DES DÉPÔTS EST FIGÉE : la page défile, elle reste sous l'en-tête, et le détail ouvert se cale sous elle ;
     dans la fenêtre « Dépôts locaux », qui défile elle-même, elle reste en haut du cadre. Une page assez longue pour
     défiler est simulée par une liste plus haute (une marge intérieure ne compte pas : un élément collant reste dans le contenu de son parent). */
  test('la barre des dépôts reste en place quand on défile, sur la page comme dans la fenêtre', async () => {
    await page.locator('nav button[data-tab="git"]').click();
    await page.waitForSelector('#gsub-local.active #atlDepots .atl-depot');
    await page.locator('#atlCorps [data-atab="modifs"]').click();
    await page.locator('#atlGrille .atl-fichier[data-path="note.txt"] .atl-ouvrir').click();
    await page.waitForSelector('#atlGrille .atl-detail .atl-diff, #atlGrille .atl-detail pre');
    // Une liste longue, comme un dépôt en plein travail : c'est elle qui donne sa hauteur à la grille.
    await page.addStyleTag({ content: '#atlGrille .atl-liste { min-height: 4000px; }' });
    const mesure = () => page.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { entete: r('body > header').bottom, barre: r('#atlDepots').top, barreBas: r('#atlDepots').bottom, fond: getComputedStyle(document.querySelector('#atlDepots')).backgroundColor };
    });
    const proche = (a, b, msg) => assert.ok(Math.abs(a - b) <= 1, `${msg} : ${a} ≠ ${b}`);
    await page.evaluate(() => window.scrollTo(0, 800));
    await page.waitForFunction(() => window.scrollY >= 800);
    const a = await mesure();
    proche(a.barre, a.entete, 'collée sous l’en-tête');
    assert.notEqual(a.fond, 'rgba(0, 0, 0, 0)', 'un fond opaque');
    await page.evaluate(() => window.scrollTo(0, 2000));
    await page.waitForFunction(() => window.scrollY >= 2000);
    proche((await mesure()).barre, a.barre, 'elle ne bouge pas');
    // Sous la barre : l'en-tête du dépôt, puis ses onglets, figés eux aussi ; le détail collant se cale dessous.
    const pile = await page.evaluate(() => ['#atlDepots', '#atlCorps .atl-tete', '#atlCorps .atl-onglets-barre'].map((x) => { const r = document.querySelector(x).getBoundingClientRect(); return [r.top, r.bottom]; }));
    proche(pile[1][0], pile[0][1], 'l’en-tête du dépôt sous la barre');
    proche(pile[2][0], pile[1][1], 'les onglets sous l’en-tête');
    await page.waitForFunction(() => {
      const d = document.querySelector('#atlGrille .atl-detail'); const b = document.querySelector('#atlCorps .atl-onglets-barre');
      return d && Math.abs(d.getBoundingClientRect().top - b.getBoundingClientRect().bottom) <= 1;
    }, null, { timeout: 5000 }).catch(async () => assert.fail(`détail sous la barre : ${JSON.stringify(await page.evaluate(() => [document.querySelector('#atlGrille .atl-detail').getBoundingClientRect().top, document.querySelector('#atlDepots').getBoundingClientRect().bottom]))}`));
    await page.evaluate(() => window.scrollTo(0, 0));

    // La fenêtre : son corps défile, la barre reste en haut du cadre.
    await page.locator('#atlFenetreBtn').click();
    await page.waitForSelector('#atlFenetre:not([hidden]) #atlZone #atlCorps:not([aria-busy]) #atlGrille .atl-fichier');
    await page.evaluate(() => { document.querySelector('#atlFenetreCorps').scrollTop = 1500; });
    const f = await page.evaluate(() => ({ corps: document.querySelector('#atlFenetreCorps').getBoundingClientRect().top, barre: document.querySelector('#atlFenetre #atlDepots').getBoundingClientRect().top }));
    proche(f.barre, f.corps, 'en haut de la fenêtre');
    await page.locator('#atlFenetreFermer').click();
    await page.waitForSelector('#atlFenetre', { state: 'hidden' });
  });

  test('fermer un onglet le retire de la barre, sans toucher au dépôt', async () => {
    const avant = statut('beta');
    await page.locator('nav button[data-tab="git"]').click();
    await onglet('beta').locator('.atl-depot-fermer').click();
    await page.waitForFunction(() => document.querySelectorAll('#atlDepots .atl-depot').length === 1);
    await page.waitForFunction(() => document.querySelector('#atlDepots .atl-depot.active').textContent.includes('alpha'));
    assert.deepEqual(statut('beta'), avant, 'le travail en cours de beta est toujours là');
  });

  test('les résumés : une ligne par dépôt, une erreur sur la sienne', async () => {
    const r = await app.api('POST', '/api/git/atelier/resumes', { depots: [
      { root_id: idRacine, name: 'beta' }, { root_id: idRacine, name: 'absent' },
    ] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body[0].fichiers, 2);
    assert.equal(r.body[0].branch, 'main');
    assert.equal(r.body[0].conflits, 0);
    assert.ok(r.body[1].error, 'un dossier absent est une erreur sur sa ligne, pas un refus du tout');
    assert.equal(erreurs.length, 0, `aucune erreur JS : ${erreurs.join(' | ')}`);
  });
});
