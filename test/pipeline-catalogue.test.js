'use strict';
/* U-CAT — LE CATALOGUE DES NŒUDS ET SON AIDE (pipeline/pipeline.md, « Catalogue de tests »).
   Le panneau et la fiche d'aide d'un nœud sont générés depuis la déclaration de son type : ces tests
   prouvent que le contrôle `npm run check:pipelines` attrape un type livré sans ses libellés ou sans sa
   fiche (U-CAT-01, U-CAT-02), et que ce que l'API publie vient de la déclaration (U-CAT-03).
   U-CAT-04 et U-CAT-05 (recherche dans la palette, montage type) sont des tests d'écran. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Rien de `src/` ne se charge avant : sans cette variable, ce serait la base vivante du poste.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-pl-cat-'));
process.env.MERGERIE_DATA_DIR = DATA_DIR;

const { controler, lireDossier, peutEcrireDehors } = require('../scripts/check-pipelines');
const dict = require('../public/i18n/index.js');

/* Un type factice, complet : ses clés sont ajoutées à une copie du dictionnaire, puis retirées une à une. */
const FACTICE = {
  type: 'factice', famille: 'operation',
  champs: [{ cle: 'variante', type: 'choix', choix: ['lire', 'ecrire'] }, { cle: 'texte', type: 'texte' }],
  entrees: [{ cle: 'perimetre', type: 'perimetre' }],
  sorties: () => [{ cle: 'rapport', type: 'texte' }],
  issues: [{ cle: 'fait', sansFleche: 'fin' }, { cle: 'bizarre', sansFleche: 'a_toi' }],
  aide: {},
  ecritDehors: (params) => params.variante === 'ecrire',
};
const CLES_FACTICE = [
  'pl.noeud.factice.nom', 'pl.champ.factice.variante', 'pl.champ.factice.texte', 'pl.choix.variante.ecrire',
  'pl.aide.factice.phrase', 'pl.aide.factice.quand', 'pl.aide.factice.quand_pas', 'pl.aide.factice.il_faut', 'pl.aide.factice.ecrit',
  'pl.aide.factice.issue.fait', 'pl.aide.factice.issue.bizarre', 'pl.issue.bizarre',
];
const copie = (sans = {}) => {
  const d = { fr: { ...dict.fr }, en: { ...dict.en } };
  for (const l of ['fr', 'en']) for (const k of CLES_FACTICE) d[l][k] = 'x';
  for (const [l, cles] of Object.entries(sans)) for (const k of cles) delete d[l][k];
  return d;
};

describe('U-CAT — catalogue et aide', () => {
  let catalogue;
  let types;
  before(() => {
    catalogue = require('../src/jobs/pipeline/catalogue');
    types = catalogue.tous();
  });
  after(() => { fs.rmSync(DATA_DIR, { recursive: true, force: true }); });

  test('U-CAT-01 — chaque type livré a ses libellés et sa fiche complète, en fr et en en', () => {
    assert.ok(types.length >= 18, `le catalogue est chargé (${types.length} types)`);
    const manques = controler({ types, dict, ...lireDossier(), communes: catalogue.SORTIES_COMMUNES, typesFormulaire: catalogue.TYPES_FORMULAIRE });
    assert.deepEqual(manques, []);
  });

  test('U-CAT-01 — le contrôle échoue sur un type amputé : sans ses clés, ou privé d\'une seule clé en', () => {
    // Complet : rien à dire.
    assert.deepEqual(controler({ types: [FACTICE], dict: copie() }), []);
    // Un type livré sans aucune de ses clés : chaque clé manque, dans les deux langues.
    const nu = controler({ types: [FACTICE], dict });
    for (const k of CLES_FACTICE) for (const l of ['fr', 'en']) assert.ok(nu.some((m) => m.includes(`${k} — manque en ${l}`)), `${k} manque en ${l}`);
    // Le nom traduit en fr seulement : un manque, en en, et lui seul.
    const sansEn = controler({ types: [FACTICE], dict: copie({ en: ['pl.noeud.factice.nom'] }) });
    assert.equal(sansEn.length, 1);
    assert.match(sansEn[0], /type factice\s+pl\.noeud\.factice\.nom — manque en en/);
    // Un type RÉEL privé d'une rubrique en : le vrai catalogue ne passe plus.
    const ampute = { fr: dict.fr, en: { ...dict.en } };
    delete ampute.en['pl.aide.verification.quand_pas'];
    assert.deepEqual(controler({ types, dict: ampute }), ['type verification  pl.aide.verification.quand_pas — manque en en']);
    // Le libellé d'un champ, celui d'une valeur de choix, et la rubrique « écrit ailleurs » d'un type qui écrit.
    const trous = controler({ types: [FACTICE], dict: copie({ fr: ['pl.champ.factice.texte', 'pl.choix.variante.ecrire', 'pl.aide.factice.ecrit'] }) });
    assert.deepEqual(trous.map((m) => m.split('  ')[1]).sort(), ['pl.aide.factice.ecrit — manque en fr', 'pl.champ.factice.texte — manque en fr', 'pl.choix.variante.ecrire — manque en fr']);
    // `ecrit` n'est exigé que d'un type qui peut écrire dehors, quelle que soit la variante qui le fait.
    assert.equal(peutEcrireDehors(FACTICE), true);
    assert.equal(peutEcrireDehors({ ...FACTICE, ecritDehors: () => false }), false);
    assert.deepEqual(controler({ types: [{ ...FACTICE, ecritDehors: () => false }], dict: copie({ fr: ['pl.aide.factice.ecrit'], en: ['pl.aide.factice.ecrit'] }) }), []);
  });

  test('U-CAT-01 — un adaptateur absent de l\'index, ou un nœud cité sans adaptateur, est un manque', () => {
    const { fichiers, cites } = lireDossier();
    assert.ok(fichiers.includes('codage.js') && !fichiers.includes('index.js'));
    assert.deepEqual(fichiers, cites);
    const oublie = controler({ fichiers: [...fichiers, 'nouveau.js'], cites });
    assert.equal(oublie.length, 1);
    assert.match(oublie[0], /noeuds\/nouveau\.js\s+n'est pas cité par noeuds\/index\.js/);
    const fantome = controler({ fichiers, cites: [...cites, 'fantome.js'] });
    assert.equal(fantome.length, 1);
    assert.match(fantome[0], /cite fantome\.js.*un nœud déclaré sans adaptateur/);
  });

  test('U-CAT-02 — une issue déclarée sans sa ligne d\'explication est un manque', () => {
    const manques = controler({ types: [FACTICE], dict: copie({ fr: ['pl.aide.factice.issue.bizarre'], en: ['pl.aide.factice.issue.bizarre'] }) });
    assert.deepEqual(manques, ['type factice  pl.aide.factice.issue.bizarre — manque en fr', 'type factice  pl.aide.factice.issue.bizarre — manque en en']);
    // Sur un type réel : une issue de plus sur la Vérification, sans explication ni libellé.
    const verification = types.find((d) => d.type === 'verification');
    const plus = controler({ types: [{ ...verification, issues: [...verification.issues, { cle: 'orange', sansFleche: 'a_toi' }] }], dict });
    assert.ok(plus.includes('type verification  pl.aide.verification.issue.orange — manque en fr'));
    assert.ok(plus.includes('type verification  pl.aide.verification.issue.orange — manque en en'));
    assert.ok(plus.includes('type verification  pl.issue.orange — manque en fr'));
    // Chaque issue de chaque type livré dit aussi ce qu'elle vaut sans flèche.
    for (const d of types) for (const i of d.issues) assert.ok(['fin', 'a_toi'].includes(i.sansFleche), `${d.type}.${i.cle}`);
  });

  test('U-CAT-03 — les entrées, sorties et issues d\'une fiche sont celles de la déclaration', () => {
    const publies = catalogue.publier();
    assert.equal(publies.length, types.filter((d) => !d.test).length);
    for (const p of publies) {
      const d = catalogue.declaration(p.type);
      assert.ok(d, p.type);
      for (const k of ['champs', 'entrees', 'sorties', 'issues']) assert.ok(Array.isArray(p[k]), `${p.type}.${k} est une liste`);
      assert.equal(typeof p.aide, 'object', `${p.type}.aide`);
      assert.deepEqual(p.champs, d.champs, `${p.type}.champs`);
      assert.deepEqual(p.entrees, d.entrees, `${p.type}.entrees`);
      assert.deepEqual(p.issues, d.issues, `${p.type}.issues`);
      assert.deepEqual(p.aide, d.aide, `${p.type}.aide`);
      // Des sorties qui dépendent du dessin (le formulaire d'un déclencheur) ne se publient pas figées.
      if (typeof d.sorties === 'function') { assert.equal(p.sortiesDynamiques, p.type === 'declencheur.manuel', p.type); assert.deepEqual(p.sorties, d.sorties({ params: {} }, { formulaire: [] }), `${p.type}.sorties`); }
      else { assert.equal(p.sortiesDynamiques, false, p.type); assert.deepEqual(p.sorties, d.sorties, `${p.type}.sorties`); }
      assert.ok(p.issues.length >= 1 && p.issues.every((i) => i.cle && i.sansFleche), `${p.type} : des issues, chacune avec sa valeur sans flèche`);
      assert.ok(Array.isArray(p.aide.montage) && p.aide.montage.includes(p.type), `${p.type} : son montage type le contient`);
      assert.ok(p.aide.guide, `${p.type} : un chapitre du guide`);
      // Rien de ce que publie l'API n'est une fonction : la fiche ne lit que des données.
      assert.doesNotThrow(() => JSON.stringify(p));
      assert.ok(Object.values(p).every((v) => typeof v !== 'function'), p.type);
    }
  });
});
