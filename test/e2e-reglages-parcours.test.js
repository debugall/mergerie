'use strict';
/* RÉGLAGES — S'Y RETROUVER ET SAVOIR CE QUI EST ENREGISTRÉ.
 *
 * Douze sections, cent soixante-dix champs, et un formulaire éclaté sur six d'entre elles :
 *   - UNE BARRE dit, de section en section, qu'il reste des modifications ; « Enregistrer » les envoie (relu par
 *     l'API), « Annuler » rend au champ ce que le serveur tient, et rien n'est parti ;
 *   - LE MENU dit ce que chaque section contient : « GitLab et GitHub » (et non « Git »), « Agent IA » sous
 *     Connexion, « Exporter une sauvegarde » (et non « Sauvegarder », qui se lisait « Enregistrer ») ;
 *   - GÉNÉRAL range thème, langue et densité ensemble, sous « Affichage », avant « Données » ;
 *   - LE FILTRE du menu masque les sections qui ne portent pas le mot cherché, sans toucher à une valeur saisie ;
 *   - LA PALETTE trouve un réglage par son nom (« densité ») et ouvre la section qui le porte.
 *
 * Un seul `startApp()`, un seul navigateur. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();

describe('Réglages — barre des modifications, filtre, palette, rangement', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let navigateur; let page;
  const erreurs = [];

  before(async () => {
    app = await startApp();
    await app.configure();
    navigateur = await lancerNavigateur();
    page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 } });
    page.on('pageerror', (e) => erreurs.push(e.message));
    await page.goto(app.base);
    await page.waitForSelector('nav button[data-tab="admin"]');
  });
  after(async () => {
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
  });

  const section = async (sub) => {
    await page.locator('nav button[data-tab="admin"]').click();
    await page.locator(`#tab-admin .reglages-menu [data-sub="${sub}"]`).click();
    await page.waitForSelector(`#sub-${sub}.active`);
  };
  const config = async () => (await app.api('GET', '/api/config')).body;
  /* Le champ est rempli par un chargement asynchrone : on attend la valeur du serveur avant d'y toucher, sinon ce
     qu'on tape peut être écrasé par la réponse — et la barre ne s'afficherait pas pour la raison qu'on croit. */
  const attendreValeur = (nom, valeur) => page.waitForFunction(([n, v]) => {
    const c = document.querySelector('#configForm').elements[n];
    return c && String(c.value) === String(v);
  }, [nom, valeur]);

  test('le menu : « GitLab et GitHub », puis « Agent IA » sous Connexion ; la règle d’enregistrement est écrite', async () => {
    await section('gitcfg');
    const menu = await page.locator('#tab-admin .reglages-menu > *').evaluateAll((els) => els
      .filter((e) => !e.hidden).map((e) => (e.dataset.sub ? e.dataset.sub : `famille:${e.textContent.trim()}`)));
    assert.deepEqual(menu.slice(0, 3), ['famille:Connexion', 'gitcfg', 'aisession'], 'l’agent se règle juste après la forge');
    assert.equal(await page.locator('#tab-admin .reglages-menu [data-sub="gitcfg"]').textContent(), 'GitLab et GitHub');
    assert.equal(await page.locator('#tab-admin .reglages-menu [data-sub="aisession"]').textContent(), 'Agent IA');
    assert.equal(await page.locator('#sub-gitcfg h2').first().textContent(), 'GitLab et GitHub');
    assert.match(await page.locator('.reglages-regle').textContent(), /s’applique tout de suite.*attendent « Enregistrer »/);
    assert.equal(await page.locator('#reglagesBarre').isVisible(), false, 'rien de modifié : pas de barre');
  });

  test('Général : thème, langue et densité se suivent sous « Affichage », avant « Données » et son export', async () => {
    await section('config');
    const ordre = await page.evaluate(() => {
      const repere = (sel) => document.querySelector(`#sub-config ${sel}`);
      const els = {
        affichage: repere('[data-i18n="settings.general.affichage"]'), theme: repere('#themeSelect'), langue: repere('#langSelect'),
        densite: repere('#densitySelect'), donnees: repere('[data-i18n="settings.general.donnees"]'),
        retention: repere('[name="retention_days"]'), export: repere('#btnBackup'), menus: repere('#navPrefs'),
      };
      return Object.entries(els).sort((a, b) => (a[1].compareDocumentPosition(b[1]) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)).map(([k]) => k);
    });
    assert.deepEqual(ordre, ['affichage', 'theme', 'langue', 'densite', 'donnees', 'retention', 'export', 'menus']);
    assert.equal((await page.locator('#btnBackup').textContent()).trim(), 'Exporter une sauvegarde');
  });

  test('modifier un champ fait apparaître la barre, qui suit dans une autre section ; « Annuler » rend la valeur du serveur', async () => {
    const avant = String((await config()).retention_days);
    await section('config');
    await attendreValeur('retention_days', avant);
    await page.locator('#sub-config [name="retention_days"]').fill('41');
    await page.waitForSelector('#reglagesBarre:not([hidden])');
    assert.match(await page.locator('#reglagesBarre').textContent(), /Modifications non enregistrées/);
    // Changer de section ne perd ni la saisie ni l'avertissement.
    await page.locator('#tab-admin .reglages-menu [data-sub="mr"]').click();
    await page.waitForSelector('#sub-mr.active');
    assert.equal(await page.locator('#reglagesBarre').isVisible(), true, 'la barre suit dans la section voisine');
    await page.locator('#reglagesBarreAnnuler').click();
    await page.waitForSelector('#reglagesBarre', { state: 'hidden' });
    await attendreValeur('retention_days', avant);
    assert.equal(String((await config()).retention_days), avant, 'rien n’est parti au serveur');
  });

  test('« Enregistrer » de la barre envoie la modification et la barre disparaît', async () => {
    await section('config');
    await attendreValeur('retention_days', String((await config()).retention_days));
    await page.locator('#sub-config [name="retention_days"]').fill('37');
    await page.waitForSelector('#reglagesBarre:not([hidden])');
    await page.locator('#reglagesBarreEnregistrer').click();
    await page.waitForSelector('#reglagesBarre', { state: 'hidden' });
    // L'écran n'est pas l'état du serveur : on relit.
    assert.equal(String((await config()).retention_days), '37');
  });

  test('le filtre du menu ne garde que les sections qui portent le mot ; Entrée ouvre la première, Échap le vide', async () => {
    await section('gitcfg');
    const visibles = () => page.locator('#tab-admin .reglages-menu [data-sub]').evaluateAll((els) => els
      .filter((e) => e.getClientRects().length > 0).map((e) => e.dataset.sub));
    const toutes = await visibles();
    await page.locator('#reglagesFiltre').fill('densite');   // sans accent : on tape vite
    await page.waitForFunction(() => [...document.querySelectorAll('#tab-admin .reglages-menu [data-sub]')]
      .filter((e) => e.getClientRects().length > 0).length === 1);
    assert.deepEqual(await visibles(), ['config']);
    const familles = await page.locator('#tab-admin .reglages-menu .reglages-famille').evaluateAll((els) => els
      .filter((e) => e.getClientRects().length > 0).map((e) => e.textContent.trim()));
    assert.equal(familles.length, 1, 'une famille sans section visible ne titre plus rien');
    await page.locator('#reglagesFiltre').press('Enter');
    await page.waitForSelector('#sub-config.active');
    // Un mot que rien ne porte : le menu le dit au lieu de rester vide.
    await page.locator('#reglagesFiltre').fill('zzzzqq');
    await page.waitForSelector('#reglagesFiltreRien:not([hidden])');
    await page.locator('#reglagesFiltre').press('Escape');
    await page.waitForFunction((n) => [...document.querySelectorAll('#tab-admin .reglages-menu [data-sub]')]
      .filter((e) => e.getClientRects().length > 0).length === n, toutes.length);
    assert.equal(await page.locator('#reglagesFiltre').inputValue(), '');
    assert.equal(await page.locator('#reglagesFiltreRien').isVisible(), false);
    assert.equal(await page.locator('#sub-config.active').count(), 1, 'vider le filtre ne change pas de section');
  });

  test('la palette trouve « densité » et ouvre Réglages → Général', async () => {
    await page.locator('nav button[data-tab="review"]').click();
    await page.waitForSelector('#tab-review.active');
    await page.locator('#paletteTrigger').click();
    await page.waitForSelector('#paletteModal:not([hidden])');
    await page.locator('#paletteInput').fill('densité');
    const ligne = page.locator('#paletteList .palette-item', { hasText: /Réglages — Général/ }).first();
    await ligne.waitFor();
    await ligne.click();
    await page.waitForSelector('#paletteModal', { state: 'hidden' });
    await page.waitForSelector('#tab-admin.active #sub-config.active');
    assert.equal(await page.locator('#densitySelect').isVisible(), true);
    assert.deepEqual(erreurs, []);
  });
});
