'use strict';
/* DEV IA, LES SOUS-ONGLETS DE SESSION, pour les tests d'écran.
 *
 * Les sessions hors dépôt n'ont plus d'onglet à elles : elles vivent sous « Codage », avec les sessions sur dépôt, et le
 * filtre de source (`#taskSourceFiltre`) les sépare. Un test qui veut « l'onglet local » ouvre donc Codage et choisit
 * « Dossiers locaux » — ce qui fait aussi ouvrir la fenêtre dans la saveur locale par « Nouvelle session ». Un test de
 * codage choisit « Toutes » : un filtre resté sur « local » d'un test précédent cacherait ses cartes.
 */

// Le sous-onglet qui montre une saveur : « local » est sous « Codage ».
const ongletDe = (kind) => (kind === 'local' ? 'code' : kind);

async function ongletSessions(page, kind) {
  const onglet = ongletDe(kind);
  await page.locator(`#tab-task .subnav [data-kind="${onglet}"]`).click();
  if (onglet !== 'code') return;
  const source = kind === 'local' ? 'local' : 'toutes';
  await page.locator(`#taskSourceFiltre [data-task-source="${source}"]`).click();
  await page.waitForSelector(`#taskSourceFiltre [data-task-source="${source}"].active`);
}

module.exports = { ongletDe, ongletSessions };
