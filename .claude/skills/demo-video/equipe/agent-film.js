'use strict';
/* L'AGENT DU FILM — un programme scénarisé, lancé par Mergerie comme un vrai CLI d'IA (`agent_bin`, `-p <prompt>`),
   donc par le vrai chemin : politique, dossier de travail, sortie analysée, commit fait par Mergerie.
   Il note chaque appel (`appels.ndjson`) et répond selon ce que le prompt demande : un avis, un plan, du code.
   Rien d'intelligent ici : le film montre la session d'équipe, pas un modèle. */
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.AGENT_FILM_DIR;
const argv = process.argv.slice(2);
if (argv[0] === '--version') { process.stdout.write('agent-ia 1.0.0\n'); process.exit(0); }
if (argv[0] === '--help') { process.stdout.write('agent-ia : -p <prompt>\n'); process.exit(0); }
const i = argv.lastIndexOf('-p');
const prompt = i >= 0 ? String(argv[i + 1] || '') : '';
const cwd = process.cwd();

const genre = /te demande TON AVIS/.test(prompt) ? 'avis'
  : /rends le PLAN COMPLET/.test(prompt) ? 'plan-revise'
    : /rédige un PLAN/.test(prompt) ? 'plan'
      : /Demande de suivi/.test(prompt) ? 'suivi'
        : 'code';
if (DIR) { try { fs.appendFileSync(path.join(DIR, 'appels.ndjson'), `${JSON.stringify({ genre, cwd, prompt: prompt.slice(0, 6000) })}\n`); } catch { /* le journal ne fait pas échouer l'agent */ } }

const ecrire = (rel, texte) => { const f = path.join(cwd, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, texte); };

const PLAN = (avecMigration) => [
  '# Plan — plafonner les remises par pays',
  '',
  '## Fichiers',
  '- `src/plafonds.js` (nouveau) : le plafond de chaque pays, 30 % en France, 15 % au Portugal, 25 % ailleurs.',
  '- `src/remise.js` : `appliquerRemise` reçoit le pays et refuse un taux au-dessus du plafond.',
  '- `src/facture.js` : passe le pays de la facture.',
  '- `test/remise.test.js` : un cas sous le plafond, un cas au-dessus.',
  ...(avecMigration ? ['- `scripts/migrer-remises.js` (nouveau) : ramène au plafond les remises déjà accordées, par lots de 500, et les consigne.'] : []),
  '',
  '## Étapes',
  '1. Écrire la table des plafonds et sa lecture par pays.',
  '2. Brancher le contrôle dans `appliquerRemise`, avec une erreur qui dit le plafond.',
  '3. Faire suivre le pays depuis la facture.',
  ...(avecMigration ? ['4. Écrire la migration des remises existantes, rejouable, par lots de 500.', '5. Couvrir par les tests.'] : ['4. Couvrir par les tests.']),
  '',
  '## Risques',
  ...(avecMigration
    ? ['- La migration touche des factures déjà émises : elle ne modifie que les brouillons, et consigne le reste.']
    : ['- Les factures sans pays : je leur applique le plafond par défaut.']),
].join('\n');

function coder() {
  ecrire('src/plafonds.js', [
    "'use strict';",
    '',
    '/** Le plafond de remise commerciale, par pays (code ISO). Décidé par la direction financière. */',
    'const PLAFONDS = { FR: 0.30, PT: 0.15 };',
    'const PLAFOND_PAR_DEFAUT = 0.25;',
    '',
    'const plafondPour = (pays) => PLAFONDS[String(pays || \'\').toUpperCase()] ?? PLAFOND_PAR_DEFAUT;',
    '',
    'module.exports = { plafondPour, PLAFONDS, PLAFOND_PAR_DEFAUT };',
    '',
  ].join('\n'));
  ecrire('src/remise.js', [
    "'use strict';",
    "const { plafondPour } = require('./plafonds');",
    '',
    '/** Applique une remise commerciale à un montant hors taxes. `taux` : 0.2 pour 20 %.',
    ' *  Refuse un taux au-dessus du plafond du pays. */',
    'function appliquerRemise(montant, taux, pays) {',
    "  if (taux < 0 || taux > 1) throw new Error('taux de remise invalide');",
    '  const plafond = plafondPour(pays);',
    '  if (taux > plafond) {',
    '    throw new Error(`remise de ${Math.round(taux * 100)} % refusée : le plafond est de ${Math.round(plafond * 100)} %`);',
    '  }',
    '  return Math.round(montant * (1 - taux) * 100) / 100;',
    '}',
    '',
    'module.exports = { appliquerRemise };',
    '',
  ].join('\n'));
  ecrire('src/facture.js', [
    "'use strict';",
    "const { appliquerRemise } = require('./remise');",
    '',
    '/** Le total hors taxes d’une facture : la somme des lignes, remise du client déduite. */',
    'function totalHt(facture) {',
    '  const brut = facture.lignes.reduce((s, l) => s + l.quantite * l.prixUnitaire, 0);',
    '  return appliquerRemise(brut, facture.remise || 0, facture.pays);',
    '}',
    '',
    'module.exports = { totalHt };',
    '',
  ].join('\n'));
  ecrire('scripts/migrer-remises.js', [
    "'use strict';",
    "const { plafondPour } = require('../src/plafonds');",
    '',
    '/** Ramène au plafond les remises des factures en brouillon, par lots de 500. Rejouable. */',
    'async function migrer(depot, { lot = 500 } = {}) {',
    '  let corrigees = 0;',
    '  for (;;) {',
    '    const factures = await depot.brouillonsAuDessusDuPlafond(lot);',
    '    if (!factures.length) return corrigees;',
    '    for (const f of factures) await depot.plafonner(f.id, plafondPour(f.pays));',
    '    corrigees += factures.length;',
    '  }',
    '}',
    '',
    'module.exports = { migrer };',
    '',
  ].join('\n'));
  ecrire('test/remise.test.js', [
    "'use strict';",
    "const { test } = require('node:test');",
    "const assert = require('node:assert/strict');",
    "const { appliquerRemise } = require('../src/remise');",
    '',
    "test('20 % de remise sur 100 €', () => {",
    "  assert.equal(appliquerRemise(100, 0.2, 'FR'), 80);",
    '});',
    '',
    "test('une remise au-dessus du plafond est refusée', () => {",
    "  assert.throws(() => appliquerRemise(100, 0.4, 'FR'), /plafond est de 30 %/);",
    '});',
    '',
  ].join('\n'));
}

function suivre() {
  const f = path.join(cwd, 'test', 'remise.test.js');
  fs.appendFileSync(f, [
    "test('au Portugal, le plafond est de 15 %', () => {",
    "  assert.equal(appliquerRemise(100, 0.15, 'PT'), 85);",
    "  assert.throws(() => appliquerRemise(100, 0.2, 'PT'), /plafond est de 15 %/);",
    '});',
    '',
  ].join('\n'));
}

function avis() {
  if (/respecte-t-il le plan/.test(prompt)) {
    return [
      '**Oui, le code suit le plan.** Lu sur la branche de travail :',
      '',
      '- `src/plafonds.js` porte bien les deux plafonds et le défaut ;',
      '- `appliquerRemise` refuse au-dessus du plafond, avec le plafond dans le message ;',
      '- la migration passe par lots de 500 et ne touche que les brouillons.',
      '',
      '**Ce qui manque** : aucun test ne couvre le Portugal. C’est le cas que le ticket visait.',
    ].join('\n');
  }
  if (/ou en configuration \?/.test(prompt)) {
    return [
      '**En configuration, dans le code, pour commencer.**',
      '',
      '- Deux pays et une valeur par défaut : une table en base serait une migration et un écran d’administration pour trois lignes.',
      '- Un plafond change rarement, et sur décision de la direction financière : une merge request relue est une bonne trace.',
      '',
      '**Le risque** : si les commerciaux doivent un jour le régler eux-mêmes, il faudra la table. Je garderais la lecture derrière une seule fonction, pour que ce jour-là rien d’autre ne bouge.',
    ].join('\n');
  }
  return [
    '**Rien ne s’y oppose.**',
    '',
    '- Le plafond par pays et la migration répondent au ticket.',
    '- Les tests couvrent la France et le Portugal.',
    '',
    'Je relirais une dernière fois le message d’erreur : c’est lui que le commercial lira.',
  ].join('\n');
}

const EN = process.env.AGENT_FILM_LANGUE === 'en' ? require('./agent-en.js') : null;
const sortieEn = () => {
  if (genre === 'avis') return EN.avis(prompt);
  if (genre === 'plan') return EN.PLAN(false);
  if (genre === 'plan-revise') return EN.PLAN(true);
  if (genre === 'suivi') { fs.appendFileSync(path.join(cwd, EN.SUIVI.fichier), EN.SUIVI.ajout); return EN.SUIVI.sortie; }
  for (const [rel, texte] of Object.entries(EN.FICHIERS)) ecrire(rel, texte);
  return EN.FAIT;
};
const sortie = () => {
  if (EN) return sortieEn();
  if (genre === 'avis') return avis();
  if (genre === 'plan') return PLAN(false);
  if (genre === 'plan-revise') return PLAN(true);
  if (genre === 'suivi') { suivre(); return 'J’ai ajouté le test du Portugal : 15 % accepté, 20 % refusé avec le plafond dans le message.'; }
  coder();
  return [
    '# Fait',
    '',
    '- `src/plafonds.js` : 30 % en France, 15 % au Portugal, 25 % par défaut.',
    '- `appliquerRemise` refuse une remise au-dessus du plafond du pays, et le dit.',
    '- `scripts/migrer-remises.js` : les brouillons existants sont ramenés au plafond, par lots de 500.',
    '- Deux tests : sous le plafond, au-dessus.',
  ].join('\n');
};

// Un agent ne répond pas dans la seconde : le film doit montrer l'attente.
setTimeout(() => { process.stdout.write(`${sortie()}\n`); }, Number(process.env.AGENT_FILM_DELAI || 3500));
