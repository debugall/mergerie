'use strict';
/* NUMÉROTER LE DIFF DONNÉ À L'IA.
 *
 * Un rapport de review cite « src/foo.js ligne 137 ». Ce numéro doit tomber sur la ligne que
 * l'écran affiche à droite, sinon le lecteur suit une piste fausse — et doute ensuite du
 * rapport entier pour un chiffre. Or l'IA ne reçoit qu'un patch : les numéros n'y vivent que
 * dans les en-têtes `@@`, tout le reste est à recompter à la main.
 *
 * Ce fichier surveille le comptage qu'on fait à sa place. Trois choses cassent en silence :
 *   1. le décalage après une ligne SUPPRIMÉE (elle n'existe pas dans la version finale) ;
 *   2. la remise à zéro à chaque hunk et à chaque FICHIER ;
 *   3. les lignes qui ne sont pas du contenu (en-têtes, « \ No newline ») comptées par erreur.
 */

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { annoterDiff, lignesAncrables, decoderNom, MAX_LIGNES } = require('../src/git/diffnum');

const numeroDe = (vue, motif) => {
  const l = vue.split('\n').find((x) => x.includes(motif));
  const m = l && /^\s*(\d+) /.exec(l);
  return m ? Number(m[1]) : null;
};

describe('Diff numéroté pour la review', () => {
  const diff = [
    'diff --git a/src/foo.js b/src/foo.js',
    'index 1111111..2222222 100644',
    '--- a/src/foo.js',
    '+++ b/src/foo.js',
    '@@ -28,4 +28,5 @@ function x() {',
    '   const a = 1;',
    '+  const b = 2;',
    '-  const c = 3;',
    '   return a;',
    '@@ -80,2 +81,3 @@ function y() {',
    '   const d = 4;',
    '+  const e = 5;',
  ].join('\n');

  test('chaque ligne porte son numéro dans la version FINALE', () => {
    const vue = annoterDiff(diff);
    assert.equal(numeroDe(vue, 'const a = 1'), 28);
    assert.equal(numeroDe(vue, 'const b = 2'), 29, 'la ligne ajoutée suit le contexte');
    /* La ligne SUPPRIMÉE n'existe pas dans la version finale : elle n'a pas de numéro, et
       surtout elle n'en consomme pas — c'est là que le décalage se glisse. */
    assert.equal(numeroDe(vue, 'const c = 3'), null, 'une ligne supprimée n’est pas numérotée');
    assert.equal(numeroDe(vue, 'return a'), 30, 'et la suivante ne saute pas un numéro');
  });

  test('chaque hunk repart de l’en-tête @@, pas du compteur précédent', () => {
    const vue = annoterDiff(diff);
    assert.equal(numeroDe(vue, 'const d = 4'), 81);
    assert.equal(numeroDe(vue, 'const e = 5'), 82);
  });

  test('chaque fichier est annoncé et repart de ses propres numéros', () => {
    const deux = `${diff}\n${[
      'diff --git a/src/bar.js b/src/bar.js',
      '--- a/src/bar.js',
      '+++ b/src/bar.js',
      '@@ -1,2 +1,3 @@',
      ' const z = 0;',
      '+const w = 1;',
    ].join('\n')}`;
    const vue = annoterDiff(deux);
    assert.ok(vue.includes('=== src/foo.js ==='));
    assert.ok(vue.includes('=== src/bar.js ==='));
    assert.equal(numeroDe(vue, 'const w = 1'), 2, 'le second fichier ne continue pas le compteur du premier');
  });

  test('un fichier créé se numérote à partir de 1', () => {
    const vue = annoterDiff([
      'diff --git a/src/neuf.js b/src/neuf.js',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/neuf.js',
      '@@ -0,0 +1,2 @@',
      "+'use strict';",
      '+module.exports = {};',
    ].join('\n'));
    assert.equal(numeroDe(vue, "'use strict'"), 1);
    assert.equal(numeroDe(vue, 'module.exports'), 2);
  });

  /* Les en-têtes de patch ne sont pas du contenu : les compter décalerait TOUT le fichier
     de trois lignes, silencieusement. */
  test('les en-têtes et « \\ No newline » ne consomment aucun numéro', () => {
    const vue = annoterDiff([
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1,1 +1,2 @@',
      ' un',
      '+deux',
      '\\ No newline at end of file',
    ].join('\n'));
    assert.equal(numeroDe(vue, ' un'), 1);
    assert.equal(numeroDe(vue, 'deux'), 2);
    assert.equal(numeroDe(vue, 'No newline'), null);
    assert.ok(!vue.includes('index 1111'), 'les en-têtes de patch ne sont pas recopiés');
  });

  test('un diff vide ou illisible ne fabrique rien', () => {
    assert.equal(annoterDiff(''), '');
    assert.equal(annoterDiff(null), '');
    // Du texte sans en-tête de fichier : rien à numéroter, on n'invente pas de fichier.
    assert.equal(annoterDiff('juste du texte\nsans diff'), '');
  });

  /* Un diff géant gonflerait le prompt sans rien apprendre de plus : on borne — et on le DIT,
     sinon une vue coupée passe pour la vue entière. */
  test('la vue est bornée, et la troncature est annoncée', () => {
    const gros = ['diff --git a/g.txt b/g.txt', '--- a/g.txt', '+++ b/g.txt', '@@ -1,1 +1,50000 @@'];
    for (let i = 0; i < MAX_LIGNES + 50; i += 1) gros.push(`+ligne ${i}`);
    const vue = annoterDiff(gros.join('\n'));
    assert.ok(vue.split('\n').length <= MAX_LIGNES + 1);
    assert.match(vue, /tronqu/i);
  });
});

/* UNE MR ÉCRIT LE CONTENU DE SES LIGNES, pas la structure du diff. Une ligne ajoutée dont le texte commence par `++ b/x`
   s'écrit `+++ b/x` : prise pour un en-tête, elle ouvrait un faux fichier et renumérotait tout ce que lit l'IA (revue de
   sécurité du 1er janv. 2027). Un nom que git met entre guillemets rattachait ses lignes au fichier précédent. */
describe('Diff numéroté : ce que la MR écrit ne change pas la structure', () => {
  const piege = [
    'diff --git a/src/a.js b/src/a.js',
    '--- a/src/a.js',
    '+++ b/src/a.js',
    '@@ -1,2 +1,4 @@',
    ' const un = 1;',
    '+++ b/src/faux.js',
    '--- a/src/faux.js',
    '+const trois = 3;',
    'diff --git "a/\\303\\251t\\303\\251.js" "b/\\303\\251t\\303\\251.js"',
    'new file mode 100644',
    '--- /dev/null',
    '+++ "b/\\303\\251t\\303\\251.js"',
    '@@ -0,0 +1 @@',
    '+const e = 1;',
  ].join('\n');

  test('une ligne « +++ b/x » dans un hunk est du contenu, pas un en-tête', () => {
    const vue = annoterDiff(piege);
    assert.equal(vue.includes('=== src/faux.js ==='), false, 'aucun faux fichier');
    assert.equal(numeroDe(vue, 'const trois'), 3, 'la numérotation continue dans le vrai fichier');
    assert.deepEqual([...lignesAncrables(piege).get('src/a.js').keys()], [1, 2, 3]);
    assert.equal(lignesAncrables(piege).has('src/faux.js'), false);
  });

  test('un nom entre guillemets est décodé, et ses lignes ne vont pas au fichier précédent', () => {
    const vue = annoterDiff(piege);
    assert.ok(vue.includes('=== été.js ==='));
    assert.equal(numeroDe(vue, 'const e = 1'), 1);
    assert.deepEqual([...lignesAncrables(piege).get('été.js').keys()], [1]);
    assert.equal(decoderNom('"b/a\\"q\\\\.js"'), 'b/a"q\\.js');
    assert.equal(decoderNom('"b/\\z"'), null, 'un échappement inconnu : illisible');
    assert.equal(decoderNom('b/x.js'), 'b/x.js');
  });

  test('un nom qui porte un saut de ligne ne fabrique pas un faux en-tête de fichier', () => {
    const diff = [
      'diff --git "a/x\\n=== src/faux.js ===" "b/x\\n=== src/faux.js ==="',
      'new file mode 100644',
      '--- /dev/null',
      '+++ "b/x\\n=== src/faux.js ==="',
      '@@ -0,0 +1 @@',
      '+const un = 1;',
    ].join('\n');
    const vue = annoterDiff(diff);
    assert.equal(vue.split('\n').includes('=== src/faux.js ==='), false, 'aucune ligne d’en-tête forgée');
    assert.ok(vue.includes('=== "x\\n=== src/faux.js ===" ==='), 'le nom, échappé sur une ligne');
    assert.deepEqual([...lignesAncrables(diff).get('x\n=== src/faux.js ===').keys()], [1], 'la clé garde le nom exact');
  });
});
