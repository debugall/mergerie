'use strict';
/* LES PIPELINES SONT-ILS ACTIFS SUR CE POSTE ? Oui, sauf quand la politique de l'organisation les coupe
 * (`pipelines.actifs: false` recouvre `pipelines_enabled` à « 0 », `core/politique.js`). Coupés : aucun
 * déclencheur automatique ne part (horaire, événement, ticket), ni « ce qui m'attend », ni le Live, ni la pastille
 * ne les comptent, et l'écran disparaît. Les lancements déjà partis vont au bout ; l'API reste servie (l'écran
 * l'appelle seulement quand il est là). */
const { getConfig } = require('../../data/config');

function actif() {
  try { return String(getConfig().pipelines_enabled) !== '0'; } catch { return false; }
}

module.exports = { actif };
