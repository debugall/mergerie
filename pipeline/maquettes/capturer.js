'use strict';
/* Régénère les captures de la maquette : `node pipeline/maquettes/capturer.js` depuis la racine du projet.
   Un PNG par écran et par thème, à côté de ce fichier. */
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');

const ECRANS = ['liste', 'editeur', 'fleche', 'lancer', 'lancement', 'aide'];
const THEMES = [['dark', 'sombre'], ['light', 'clair']];

(async () => {
  const navigateur = await chromium.launch();
  const page = await navigateur.newPage({ viewport: { width: 1720, height: 960 }, deviceScaleFactor: 1.5 });
  const base = pathToFileURL(path.join(__dirname, 'maquette.html')).href;
  for (const [n, ecran] of ECRANS.entries()) {
    for (const [theme, nom] of THEMES) {
      await page.goto(`${base}?ecran=${ecran}&theme=${theme}`);
      const fichier = path.join(__dirname, `${n + 1}-${ecran}-${nom}.png`);
      await page.screenshot({ path: fichier });
      console.log(path.basename(fichier));
    }
  }
  await navigateur.close();
})();
