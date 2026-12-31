'use strict';
/* TOUTE CASE D'OPTION S'EXPLIQUE AU SURVOL.
 *
 *   1. dans la page servie, chaque case a une bulle ⓘ ou un texte au survol — une case ajoutée sans explication échoue ici ;
 *   2. survoler la case ou son libellé ouvre la bulle de l'ⓘ, et la quitter la referme. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

const { dispo } = navigateurDispo();
/* Sans explication propre, avec la raison. */
const EXCEPTIONS = {
  confirmCheck: 'le libellé et le contexte viennent de la question posée par la fenêtre de confirmation',
};

describe('Les cases à cocher s’expliquent', { skip: dispo ? false : MSG_NAVIGATEUR }, () => {
  let app; let nav; let page;
  before(async () => {
    app = await startApp();
    nav = await lancerNavigateur();
    page = await nav.newPage({ viewport: { width: 1280, height: 900 } });
    await page.goto(app.base);
    await page.waitForFunction(() => typeof navTab === 'function');
  });
  after(async () => { if (nav) await nav.close(); if (app) await app.stop(); });

  test('chaque case de la page servie a une bulle ou un texte au survol, en français et en anglais', async () => {
    const muettes = await page.evaluate(async (exceptions) => {
      const doc = new DOMParser().parseFromString(await (await fetch('/')).text(), 'text/html');
      return [...doc.querySelectorAll('input[type="checkbox"]')].filter((c) => !exceptions.includes(c.id)).filter((c) => {
        const l = c.closest('label') || c.parentElement;
        const bulle = l.querySelector('.hint') || (l.nextElementSibling && l.nextElementSibling.matches('.hint') ? l.nextElementSibling : null);
        const cles = [bulle && bulle.dataset.i18nTip, l.dataset.i18nTitle, c.dataset.i18nTitle,
          ...[...l.querySelectorAll('[data-i18n-title]')].map((x) => x.dataset.i18nTitle)].filter(Boolean);
        return !cles.length || cles.some((k) => tr(k) === k);
      }).map((c) => c.id || c.name || c.dataset.notif || c.outerHTML);
    }, Object.keys(EXCEPTIONS));
    assert.deepEqual(muettes, [], 'cases sans explication');
  });

  test('survoler la case ou son libellé ouvre la bulle, en sortir la ferme', async () => {
    const cle = await page.evaluate(() => {
      const h = [...document.querySelectorAll('label.inline-check .hint[data-i18n-tip]')].find((x) => x.closest('label').querySelector('input[type="checkbox"]'));
      const hote = h.closest('label').cloneNode(true);
      hote.id = 'caseTemoin'; hote.hidden = false;
      hote.style.cssText = 'position:fixed;top:200px;left:300px;z-index:50;background:#888';
      document.body.appendChild(hote);
      return h.dataset.tip;
    });
    assert.ok(cle);
    const ouverte = () => page.waitForFunction((t) => { const b = document.querySelector('#tip'); return b.classList.contains('on') && b.textContent === t; }, cle);
    const fermee = () => page.waitForFunction(() => !document.querySelector('#tip').classList.contains('on'));
    for (const cible of ['input', 'span']) {
      await page.locator(`#caseTemoin ${cible}`).first().hover();
      await ouverte();
      await page.mouse.move(5, 5);
      await fermee();
    }
  });
});
