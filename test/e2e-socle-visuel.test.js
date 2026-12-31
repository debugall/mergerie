'use strict';
/* LE SOCLE VISUEL, dans un vrai navigateur : ce qu'aucun écran ne possède et que tous montrent.
 *
 * Quatre défauts sont passés sans qu'un test bronche, parce que chacun tenait à une règle CSS ou à un
 * geste commun, jamais à une fonction :
 *   - la pastille de filtre (`.chip`) logeait dans la feuille de l'onglet Liens ; l'onglet parti en
 *     plugin, la pastille active ne se distinguait plus de ses voisines, sur six écrans ;
 *   - la barre « Enregistrer » collante des Réglages glissait SOUS le bandeau fixe du bas ;
 *   - un champ posé hors d'un `.form` (répondre à l'IA, commenter un plan) gardait la police à
 *     chasse fixe et le fond gris du navigateur ;
 *   - à l'ouverture d'une modale, le focus restait sur la page cachée derrière.
 *
 * Un seul `startApp()` : le serveur tourne en processus.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR, afficherMenusOptionnels } = require('./helpers/app');

const { dispo } = navigateurDispo();
const ATTENTE = 20000;

describe('Socle visuel', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app;
  let navigateur;
  let page;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1400, height: 900 } });
    await afficherMenusOptionnels(page);
    page.on('pageerror', (e) => erreurs.push(String(e)));
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="admin"]', { timeout: ATTENTE });
  });
  after(async () => { if (navigateur) await navigateur.close(); if (app) await app.stop(); });

  const theme = (t) => page.evaluate((v) => document.documentElement.setAttribute('data-theme', v), t);
  const onglet = async (t) => {
    await page.locator(`nav button[data-tab="${t}"]`).click();
    await page.waitForSelector(`#tab-${t}.active`, { timeout: ATTENTE });
  };

  test('une pastille de filtre active se distingue des autres, dans les deux thèmes', async () => {
    await onglet('dashboard');
    await page.waitForSelector('#dashboard [data-stats-jours].active', { timeout: ATTENTE });
    for (const t of ['dark', 'light']) {
      await theme(t);
      const fonds = await page.evaluate(() => {
        const fond = (el) => getComputedStyle(el).backgroundColor;
        const active = document.querySelector('#dashboard [data-stats-jours].active');
        const autre = document.querySelector('#dashboard [data-stats-jours]:not(.active)');
        return { active: fond(active), autre: fond(autre), rayon: getComputedStyle(autre).borderTopLeftRadius,
          pressee: active.getAttribute('aria-pressed'), relachee: autre.getAttribute('aria-pressed') };
      });
      assert.notEqual(fonds.active, fonds.autre, `thème ${t} : la période choisie a le fond de ses voisines (${fonds.active})`);
      assert.notEqual(fonds.rayon, '0px', `thème ${t} : la pastille a perdu son dessin (bouton natif du navigateur)`);
      assert.equal(fonds.pressee, 'true');
      assert.equal(fonds.relachee, 'false');
    }
    await theme('dark');
    // Le choix suit le clic : c'est l'état qui est porté, pas un habillage figé.
    await page.locator('#dashboard [data-stats-jours="7"]').click();
    await page.waitForSelector('#dashboard [data-stats-jours="7"].active[aria-pressed="true"]', { timeout: ATTENTE });
  });

  test('un champ posé hors d’un formulaire prend le thème, pas le rendu du navigateur', async () => {
    await onglet('task');
    const s = await page.evaluate(() => {
      const hote = document.querySelector('#tab-task');
      const zone = document.createElement('textarea');
      const champ = document.createElement('input');
      hote.append(zone, champ);
      const lire = (el) => { const c = getComputedStyle(el); return { police: c.fontFamily, fond: c.backgroundColor, rayon: c.borderTopLeftRadius }; };
      const panel2 = (() => { const t = document.createElement('div'); t.style.background = 'var(--panel2)'; hote.append(t); const v = getComputedStyle(t).backgroundColor; t.remove(); return v; })();
      const r = { zone: lire(zone), champ: lire(champ), corps: getComputedStyle(document.body).fontFamily, panel2 };
      zone.remove(); champ.remove();
      return r;
    });
    for (const quoi of ['zone', 'champ']) {
      assert.equal(s[quoi].police, s.corps, `${quoi} : police du navigateur (${s[quoi].police}) au lieu de celle de l’application`);
      assert.equal(s[quoi].fond, s.panel2, `${quoi} : fond natif au lieu de celui du thème`);
      assert.notEqual(s[quoi].rayon, '0px');
    }
  });

  test('Réglages : la barre « Enregistrer » reste au-dessus du bandeau du bas', async () => {
    await onglet('admin');
    await page.locator('#tab-admin .subnav [data-sub="aisession"]').click();
    await page.waitForSelector('#sub-aisession.active', { timeout: ATTENTE });
    await page.waitForSelector('#aiSaveBar button', { state: 'visible', timeout: ATTENTE });
    const mesurer = () => page.evaluate(() => {
      const b = document.querySelector('#aiSaveBar button').getBoundingClientRect();
      const pied = document.querySelector('#footer');
      return { bas: b.bottom, haut: b.top, pied: pied.hidden ? window.innerHeight : pied.getBoundingClientRect().top, fenetre: window.innerHeight };
    });
    // La section est plus haute que l'écran : la barre est donc bien en position collante.
    assert.ok(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight + 100), 'la section doit défiler pour que la barre colle');
    const avec = await mesurer();
    assert.ok(avec.bas <= avec.pied + 0.5, `le bouton descend à ${avec.bas}px, le bandeau commence à ${avec.pied}px`);
    assert.ok(avec.haut > 0 && avec.bas <= avec.fenetre, 'le bouton est à l’écran');

    await page.locator('#footerHide').click();
    await page.waitForFunction(() => document.querySelector('#footer').hidden, null, { timeout: ATTENTE });
    const sans = await mesurer();
    assert.ok(sans.bas <= sans.fenetre + 0.5, 'bandeau masqué, le bouton reste dans la fenêtre');
    assert.ok(sans.bas > avec.bas, 'bandeau masqué, la barre redescend dans la place libérée');
    await page.locator('#footerShow').click();
    await page.waitForFunction(() => !document.querySelector('#footer').hidden, null, { timeout: ATTENTE });
  });

  test('une modale prend le focus, le garde sous Tab, et le rend à ce qui l’a ouverte', async () => {
    const etat = () => page.evaluate(() => {
      const m = document.querySelector('#shortcutsModal');
      const a = document.activeElement;
      return { ouverte: !m.hidden, dedans: m.contains(a), actif: a ? `${a.tagName}#${a.id}` : '' };
    });
    await page.locator('#footerHelp').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => { const m = document.querySelector('#shortcutsModal'); return !m.hidden && m.contains(document.activeElement); }, null, { timeout: ATTENTE });
    const boite = await page.evaluate(() => {
      const b = document.querySelector('#shortcutsModal .modal-box');
      return { role: b.getAttribute('role'), modal: b.getAttribute('aria-modal'), nomme: !!document.getElementById(b.getAttribute('aria-labelledby') || '') };
    });
    assert.deepEqual(boite, { role: 'dialog', modal: 'true', nomme: true });

    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(i % 4 === 3 ? 'Shift+Tab' : 'Tab');
      const e = await etat();
      assert.ok(e.dedans, `après ${i + 1} tabulation(s), le focus est sorti de la modale : ${e.actif}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
    await page.waitForFunction(() => document.activeElement && document.activeElement.id === 'footerHelp', null, { timeout: ATTENTE });
  });

  test('une modale qui a un champ y pose le focus, et trente tabulations ne l’en sortent pas', async () => {
    await onglet('task');
    await page.locator('#btnNewTask').click();
    await page.waitForFunction(() => {
      const m = document.querySelector('#taskModal'); const a = document.activeElement;
      return !m.hidden && m.contains(a) && /^(TEXTAREA|INPUT|SELECT)$/.test(a.tagName);
    }, null, { timeout: ATTENTE });
    for (let i = 0; i < 30; i++) await page.keyboard.press('Tab');
    assert.ok(await page.evaluate(() => document.querySelector('#taskModal').contains(document.activeElement)), 'trente tabulations plus loin, le focus est toujours dans la modale');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#taskModal').hidden, null, { timeout: ATTENTE });
  });

  /* ---- Les repères de navigation (revue UI/UX, P1) ---- */

  test('« Aide », dans le menu, ouvre les raccourcis et la légende des pastilles', async () => {
    await page.locator('#sidebarAide').click();
    await page.waitForFunction(() => !document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
    const texte = await page.locator('#shortcutsList').innerText();
    assert.match(texte, /Chantiers/, 'la légende dit aussi ce que compte la pastille des Chantiers');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
  });

  test('Reviews : trois stades nommés par qui doit agir, une phrase sous chacun, et Période en quatrième', async () => {
    await onglet('review');
    const libelles = await page.$$eval('#tab-review .segmented > button', (bs) => bs.map((b) => b.querySelector('[data-i18n]').textContent.trim()));
    assert.deepEqual(libelles, ['À reviewer', 'Reviewées', 'Traitées', 'Période']);
    const phrases = [];
    for (const seg of ['to_review', 'reviewed', 'done']) {
      await page.locator(`#tab-review .segmented [data-seg="${seg}"]`).click();
      await page.waitForFunction((s) => document.querySelector(`#tab-review .segmented [data-seg="${s}"]`).classList.contains('active'), seg);
      phrases.push((await page.locator('#segAide').textContent()).trim());
    }
    assert.equal(new Set(phrases).size, 3, `une phrase par stade : ${phrases.join(' | ')}`);
    assert.match(phrases[0], /IA/);
    assert.match(phrases[1], /à toi/);
    // Période : la vue remplace la file, aucun stade n'est actif ; un stade la referme.
    await page.locator('#tab-review .segmented [data-rvue="periode"]').click();
    await page.waitForSelector('#tab-review.vue-periode #periodeBarre', { timeout: ATTENTE });
    assert.equal(await page.locator('#toReviewList').isVisible(), false);
    assert.equal(await page.locator('#tab-review .segmented [data-seg].active').count(), 0);
    await page.locator('#tab-review .segmented [data-seg="to_review"]').click();
    await page.waitForFunction(() => !document.querySelector('#tab-review').classList.contains('vue-periode'));
    assert.equal(await page.locator('#periodeBox').isVisible(), false);
    assert.equal(await page.locator('#toReviewList').isVisible(), true);
  });

  test('Notes n’a plus de sous-onglet « Aujourd’hui » ni « Période », et s’ouvre sur les todos', async () => {
    await onglet('notes');
    assert.deepEqual(await page.$$eval('#tab-notes .subnav > button', (bs) => bs.map((b) => b.dataset.nsub)), ['todos', 'pages', 'agents']);
    assert.equal(await page.locator('#notesSubTodos').isVisible(), true);
  });

  test('l’en-tête nomme ses deux boutons quand il a la place, et l’activité n’a plus l’icône de « Rafraîchir »', async () => {
    assert.equal(await page.locator('#activiteBtn use').getAttribute('href'), '#i-pouls');
    assert.equal(await page.locator('#aFaireBtn .activite-lib').isVisible(), true);
    assert.equal(await page.locator('#activiteBtn .activite-lib').isVisible(), true);
    // Les états d'abord, un filet, puis les fenêtres : À faire · Activité | Live · Dépôts locaux.
    const ordre = await page.$$eval('.header-right > *', (els) => els.filter((e) => !e.hidden)
      .map((e) => (e.classList.contains('entete-filet') ? '|' : (e.querySelector('button') || e).id)));
    assert.deepEqual(ordre.slice(-5), ['aFaireBtn', 'activiteBtn', '|', 'liveBtn', 'atlFenetreBtn']);
    // Au repos, le libellé ne doit pas laisser croire que quelque chose tourne : « Activité », pas « En cours ».
    assert.equal(await page.locator('#activiteBtn .activite-lib').textContent(), 'Activité');
    await page.setViewportSize({ width: 1000, height: 900 });
    assert.equal(await page.locator('#aFaireBtn .activite-lib').isVisible(), false, 'sous 1100 px, l’icône seule');
    await page.setViewportSize({ width: 1400, height: 900 });
    assert.match(await page.locator('#paletteTrigger').textContent(), /Aller à…/);
  });

  /* ---- Les finitions (revue UI/UX, P3) ---- */

  test('Échap range une fenêtre où l’on a écrit au lieu de jeter la saisie ; « × » la ferme pour de bon', async () => {
    await onglet('task');
    await page.locator('#btnNewTask').click();
    await page.waitForFunction(() => !document.querySelector('#taskModal').hidden && document.activeElement === document.querySelector('#taskPrompt'), null, { timeout: ATTENTE });
    await page.locator('#taskPrompt').fill('une demande que je ne veux pas retaper');
    await page.keyboard.press('Escape');
    // Rangée, pas fermée : elle est dans le dock du menu, et son texte n'a pas bougé.
    await page.waitForSelector('#modalDock [data-dock-open="taskModal"]', { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => document.querySelector('#taskModal').hidden), true);
    await page.locator('#modalDock [data-dock-open="taskModal"]').click();
    await page.waitForFunction(() => !document.querySelector('#taskModal').hidden, null, { timeout: ATTENTE });
    assert.equal(await page.locator('#taskPrompt').inputValue(), 'une demande que je ne veux pas retaper');
    // « – » et « × » côte à côte, en haut à droite.
    const outils = await page.locator('#taskModal .modal-outils > button').evaluateAll((els) => els.map((e) => e.className));
    assert.deepEqual(outils, ['modal-reduire', 'modal-fermer']);
    await page.locator('#taskModal .modal-fermer').click();
    await page.waitForFunction(() => document.querySelector('#taskModal').hidden && document.querySelector('#modalDock').hidden, null, { timeout: ATTENTE });
    // Une fenêtre vierge, elle, se ferme d'un Échap comme avant : rien à garder, rien dans le dock.
    await page.locator('#btnNewTask').click();
    await page.waitForFunction(() => !document.querySelector('#taskModal').hidden && document.activeElement === document.querySelector('#taskPrompt'), null, { timeout: ATTENTE });
    assert.equal(await page.locator('#taskPrompt').inputValue(), '', 'fermée par « × », la saisie n’a pas été gardée');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#taskModal').hidden, null, { timeout: ATTENTE });
    assert.equal(await page.evaluate(() => document.querySelector('#modalDock').hidden), true);
  });

  test('une fenêtre de lecture a son « × » en haut à droite, posé sur un titre qui ne défile pas', async () => {
    await page.setViewportSize({ width: 1400, height: 520 });
    await page.locator('#sidebarAide').click();
    await page.waitForFunction(() => !document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
    await page.locator('#shortcutsModal .modal-box').evaluate((el) => { el.scrollTop = el.scrollHeight; });
    const g = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const boite = r('#shortcutsModal .modal-box'); const titre = r('#shortcutsModal h3'); const x = r('#shortcutsModal .modal-fermer');
      const dessus = document.elementFromPoint(x.left + x.width / 2, x.top + x.height / 2);
      return {
        titreEnHaut: Math.abs(titre.top - boite.top) <= 2,
        croixSurLeTitre: x.top >= titre.top && x.bottom <= titre.bottom + 1 && x.right <= boite.right,
        cliquable: !!(dessus && dessus.closest('.modal-fermer')),
      };
    });
    assert.deepEqual(g, { titreEnHaut: true, croixSurLeTitre: true, cliquable: true });
    await page.locator('#shortcutsModal .modal-fermer').click();
    await page.waitForFunction(() => document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
    await page.setViewportSize({ width: 1400, height: 900 });
  });

  test('ouvrir une fenêtre ne décale pas la page', async () => {
    await onglet('admin');   // une page plus haute que la fenêtre : elle a une barre de défilement
    const largeur = () => page.evaluate(() => Math.round(document.querySelector('header').getBoundingClientRect().width));
    const avant = await largeur();
    await page.locator('#sidebarAide').click();
    await page.waitForFunction(() => !document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
    assert.equal(await largeur(), avant, 'l’en-tête garde sa largeur : la gouttière de défilement reste réservée');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#shortcutsModal').hidden, null, { timeout: ATTENTE });
  });

  test('menu réduit : les pastilles sont des points dans le coin, elles ne recouvrent plus l’icône', async () => {
    await page.setViewportSize({ width: 1024, height: 900 });
    // On montre une pastille de chaque sorte sans attendre que les données en fassent paraître une.
    const g = await page.evaluate(() => {
      const bouton = document.querySelector('nav button[data-tab="review"]');
      const pastilles = [...bouton.querySelectorAll('.nav-count, .nav-health')];
      pastilles.forEach((x) => { x.hidden = false; x.textContent = '128'; });
      const icone = bouton.querySelector('svg').getBoundingClientRect();
      const centreX = icone.left + icone.width / 2;
      return pastilles.map((x) => {
        const r = x.getBoundingClientRect();
        return { largeur: Math.round(r.width), hauteur: Math.round(r.height), horsDuCentre: r.left > centreX, texte: getComputedStyle(x).fontSize };
      });
    });
    assert.ok(g.length >= 2, 'Reviews porte un compte et une alerte');
    for (const x of g) assert.deepEqual(x, { largeur: 7, hauteur: 7, horsDuCentre: true, texte: '0px' });
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.reload();
    await page.waitForSelector('nav button[data-tab="admin"]', { timeout: ATTENTE });
  });

  test('une petite commande se clique sur 24 px au moins, sans avoir grossi', async () => {
    const cree = await app.api('POST', '/api/repos', { url: 'https://gitlab.test/grp/socle.git', project: 'grp/socle' });
    assert.ok(cree.status < 300, `le dépôt témoin est créé (${cree.status})`);
    await onglet('admin');
    await page.locator('#tab-admin .reglages-menu [data-sub="repos"]').click();
    await page.waitForSelector('#sub-repos.active', { timeout: ATTENTE });
    await page.waitForSelector('#repoList .lien-reglage', { timeout: ATTENTE });
    const z = await page.locator('#repoList .lien-reglage').first().evaluate((el) => {
      const r = el.getBoundingClientRect();
      const zone = getComputedStyle(el, '::after');
      const cx = r.left + r.width / 2; const cy = r.top + r.height / 2;
      const touche = (dy) => { const t = document.elementFromPoint(cx, cy + dy); return !!(t && t.closest('.lien-reglage') === el); };
      return { dessin: Math.round(r.height), zone: parseFloat(zone.height), haut: touche(-11), bas: touche(11) };
    });
    assert.ok(z.dessin < 24, `le lien garde sa taille de texte (${z.dessin} px)`);
    assert.ok(z.zone >= 24, `sa zone de clic fait ${z.zone} px`);
    assert.deepEqual([z.haut, z.bas], [true, true], 'onze pixels au-dessus et au-dessous du centre, c’est encore lui');
    // Les deux cases d'une rangée de dépôt tiennent chacune sur une ligne.
    const cases = await page.locator('#repoList .repo-row').first().locator('.repo-case').evaluateAll((els) => els.map((e) => e.getClientRects().length === 1 && e.getBoundingClientRect().height < 30));
    assert.deepEqual(cases, [true, true]);
  });

  test('la palette ne répète plus « Action » à droite de chaque ligne, mais dit qu’un résultat est un réglage', async () => {
    await page.locator('#paletteTrigger').click();
    await page.waitForFunction(() => !document.querySelector('#paletteModal').hidden, null, { timeout: ATTENTE });
    await page.locator('#paletteInput').fill('densité');
    await page.waitForFunction(() => [...document.querySelectorAll('#paletteList .palette-item')].some((l) => /Réglages — Général/.test(l.textContent)), null, { timeout: ATTENTE });
    const lignes = await page.locator('#paletteList .palette-item').evaluateAll((els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
    assert.ok(lignes.some((l) => /Réglages — Général.*Réglage$/.test(l)), `la section est étiquetée « Réglage » : ${lignes.join(' | ')}`);
    assert.ok(!lignes.some((l) => /Action$/.test(l)), `plus d’étiquette « Action » : ${lignes.join(' | ')}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('#paletteModal').hidden, null, { timeout: ATTENTE });
  });

  test('aucune erreur JavaScript pendant le parcours', () => {
    assert.deepEqual(erreurs, []);
  });
});
