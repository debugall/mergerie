'use strict';
/* CE QUI CHANGE AVEC LA LANGUE DU FILM (`LANGUE=fr|en`, défaut fr) : le ticket, le dépôt de départ, ce que les
   trois personnes tapent, et les libellés de l'interface que le parcours cherche par leur texte. La narration est
   dans `narration.mjs`, ce que l'agent répond dans `agent-film.js` (fr) et `agent-en.js`. */
const LANGUE = process.env.LANGUE === 'en' ? 'en' : 'fr';

const FR = {
  ticket: {
    titre: 'Plafonner les remises commerciales', statut: 'À faire',
    description: [
      'Des commerciaux accordent des remises de 40 %, parfois plus. La direction financière demande un plafond.',
      'Une remise ne doit plus dépasser le plafond en vigueur. Au-delà, la facture est refusée avec un message clair.',
    ],
    debut: 'Des commerciaux accordent',
  },
  todos: ['Relire la grille de TVA 2027', 'Mettre à jour le runbook de facturation'],
  roles: { lea: 'Développeuse — elle pilote la session', claire: 'Développeuse — elle connaît la finance', ali: 'Lead technique' },
  posteDe: 'Poste de', surLePoste: 'Sur le poste de',
  ui: { lirePlan: 'Lire le plan', aFaire: 'À faire', merger: 'Merger', mergee: 'mergée', reponseIa: null },
  saisie: {
    nom: 'Plafond de remise par pays',
    claire: 'Le plafond dépend du pays : 30 % en France, 15 % au Portugal.',
    questionAli: 'Le plafond : une table en base, ou en configuration ?',
    prompt: '\n\nLe plafond dépend du pays : 30 % en France, 15 % au Portugal, 25 % ailleurs. Il se lit en configuration, derrière une seule fonction.',
    avisPlan: 'Que pensez-vous du plan ?',
    ali: 'Le plan oublie les remises déjà accordées au-dessus du plafond. Il faut les migrer.',
    questionLea: 'Le code respecte-t-il le plan ?',
    avisMr: 'Un dernier regard avant de merger ?',
    claireMr: 'Relu : le message d’erreur est clair. Pour moi, c’est bon.',
    aliMr: 'Bon pour moi aussi.',
  },
};

const EN = {
  ticket: {
    titre: 'Cap commercial discounts', statut: 'To Do',
    description: [
      'Sales reps grant discounts of 40%, sometimes more. Finance is asking for a cap.',
      'A discount must no longer exceed the cap in force. Above it, the invoice is refused with a clear message.',
    ],
    debut: 'Sales reps grant',
  },
  todos: ['Review the 2027 VAT grid', 'Update the billing runbook'],
  roles: { lea: 'Developer — she drives the session', claire: 'Developer — she knows finance', ali: 'Tech lead' },
  posteDe: 'Workstation', surLePoste: 'Over to',
  ui: { lirePlan: 'Read the plan', aFaire: 'To do', merger: 'Merge', mergee: 'merged', reponseIa: "The AI's answer" },
  saisie: {
    nom: 'Discount cap by country',
    claire: 'The cap depends on the country: 30% in France, 15% in Portugal.',
    questionAli: 'The cap: a database table, or configuration?',
    prompt: '\n\nThe cap depends on the country: 30% in France, 15% in Portugal, 25% elsewhere. It is read from configuration, behind a single function.',
    avisPlan: 'What do you think of the plan?',
    ali: 'The plan forgets discounts already granted above the cap. They need a migration.',
    questionLea: 'Does the code follow the plan?',
    avisMr: 'A last look before merging?',
    claireMr: 'Read it: the error message is clear. Fine by me.',
    aliMr: 'Fine by me too.',
  },
};

/* Le dépôt de code tel qu'il est AVANT le ticket. */
const DEPOT = {
  fr: {
    commit: 'Facturation : lignes, remises, total hors taxes',
    fichiers: {
      'README.md': '# Facturation\n\nCalcul des factures de la boutique : lignes, remises, TVA.\n',
      'src/remise.js': [
        "'use strict';", '',
        '/** Applique une remise commerciale à un montant hors taxes. `taux` : 0.2 pour 20 %. */',
        'function appliquerRemise(montant, taux) {',
        "  if (taux < 0 || taux > 1) throw new Error('taux de remise invalide');",
        '  return Math.round(montant * (1 - taux) * 100) / 100;', '}', '',
        'module.exports = { appliquerRemise };', '',
      ].join('\n'),
      'src/facture.js': [
        "'use strict';", "const { appliquerRemise } = require('./remise');", '',
        '/** Le total hors taxes d’une facture : la somme des lignes, remise du client déduite. */',
        'function totalHt(facture) {',
        '  const brut = facture.lignes.reduce((s, l) => s + l.quantite * l.prixUnitaire, 0);',
        '  return appliquerRemise(brut, facture.remise || 0);', '}', '',
        'module.exports = { totalHt };', '',
      ].join('\n'),
      'test/remise.test.js': [
        "'use strict';", "const { test } = require('node:test');", "const assert = require('node:assert/strict');",
        "const { appliquerRemise } = require('../src/remise');", '',
        "test('20 % de remise sur 100 €', () => {", '  assert.equal(appliquerRemise(100, 0.2), 80);', '});', '',
      ].join('\n'),
    },
  },
  en: {
    commit: 'Billing: lines, discounts, total before tax',
    fichiers: {
      'README.md': '# Billing\n\nComputes the shop\'s invoices: lines, discounts, VAT.\n',
      'src/discount.js': [
        "'use strict';", '',
        '/** Applies a commercial discount to an amount before tax. `rate`: 0.2 for 20%. */',
        'function applyDiscount(amount, rate) {',
        "  if (rate < 0 || rate > 1) throw new Error('invalid discount rate');",
        '  return Math.round(amount * (1 - rate) * 100) / 100;', '}', '',
        'module.exports = { applyDiscount };', '',
      ].join('\n'),
      'src/invoice.js': [
        "'use strict';", "const { applyDiscount } = require('./discount');", '',
        '/** The total before tax of an invoice: the sum of its lines, minus the customer discount. */',
        'function totalBeforeTax(invoice) {',
        '  const gross = invoice.lines.reduce((s, l) => s + l.quantity * l.unitPrice, 0);',
        '  return applyDiscount(gross, invoice.discount || 0);', '}', '',
        'module.exports = { totalBeforeTax };', '',
      ].join('\n'),
      'test/discount.test.js': [
        "'use strict';", "const { test } = require('node:test');", "const assert = require('node:assert/strict');",
        "const { applyDiscount } = require('../src/discount');", '',
        "test('20% off 100', () => {", '  assert.equal(applyDiscount(100, 0.2), 80);', '});', '',
      ].join('\n'),
    },
  },
};

module.exports = { LANGUE, T: LANGUE === 'en' ? EN : FR, DEPOT: DEPOT[LANGUE] };
