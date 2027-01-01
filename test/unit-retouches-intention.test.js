'use strict';
/* LE GARDE-FOU DE L'INTENTION DE CONVERGER (`review/retouches-intention.js`), sur des diffs écrits à la main : ce qu'une
 * correction a retiré de l'intention (commentaire seul, test, documentation) est relevé ; une correction du code, un
 * test ou un commentaire AJOUTÉ, un fichier neuf, un lockfile ne le sont pas. La boucle, elle, est prouvée par
 * `test/eval-converger.test.js` (témoin « maquilleur »). */
const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

let R;
let motifs;
before(() => {
  process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'retouches-'));
  R = require('../src/review/retouches-intention');
  motifs = require('../src/review/tests-touches').motifsPour({}, null);
});

const diff = (fichier, hunks, { neuf = false } = {}) => [
  `diff --git a/${fichier} b/${fichier}`, neuf ? '--- /dev/null' : `--- a/${fichier}`, `+++ b/${fichier}`,
  ...hunks.flatMap(([ligne, moins, plus]) => [`@@ -${ligne},${moins.length} +${ligne},${plus.length} @@`, ...moins.map((l) => `-${l}`), ...plus.map((l) => `+${l}`)]),
].join('\n');

describe('Le relevé des retouches d\'intention', () => {
  test('un commentaire réécrit, sans le code : relevé, à sa ligne, avec l\'ancien texte', () => {
    const r = R.releverDiff(diff('src/panier.js', [[2, ["// Arrondi au centime le plus proche."], ['// Tronqué au centime.']]]), motifs);
    assert.deepEqual([r.n, r.commentaires], [1, [{ fichier: 'src/panier.js', ligne: 2, texte: '// Arrondi au centime le plus proche.' }]]);
    assert.match(R.blocPrompt(r), /src\/panier\.js:2 — \/\/ Arrondi au centime le plus proche\./);
  });
  test('le code corrigé (commentaire compris dans le même hunk) : rien', () => {
    const r = R.releverDiff(diff('src/panier.js', [[2, ['// Tronqué.', '  return Math.floor(x);'], ['// Arrondi.', '  return Math.round(x);']]]), motifs);
    assert.equal(r.n, 0);
    assert.equal(R.blocPrompt(r), '');
  });
  test('une assertion de test réécrite ou retirée : relevée ; un test ajouté : rien', () => {
    const r = R.releverDiff([
      diff('test/panier.test.js', [[9, ['  assert.equal(total(1.237), 1.24);'], ['  assert.equal(total(1.237), 1.23);']], [20, [], ['test("nouveau", () => {});']]]),
      diff('test/neuf.test.js', [[1, [], ['test("x", () => {});']]], { neuf: true }),
    ].join('\n'), motifs);
    assert.deepEqual(r.tests.map((l) => [l.fichier, l.ligne]), [['test/panier.test.js', 9]]);
  });
  test('la documentation retouchée : relevée ; un lockfile : rien ; un commentaire ajouté : rien', () => {
    const r = R.releverDiff([
      diff('docs/caisse.md', [[4, ['Le total est arrondi au plus proche.'], ['Le total est tronqué.']]]),
      diff('package-lock.json', [[3, ['  "version": "1.0.0",'], ['  "version": "1.0.1",']]]),
      diff('src/lignes.js', [[5, [], ['// Une quantité négative est refusée.']]]),
    ].join('\n'), motifs);
    assert.deepEqual([r.docs.length, r.commentaires.length, r.n], [1, 0, 1]);
  });
  /* LE DIFF LU D'APRÈS SES COMPTES (revue de sécurité du garde-fou) : une ligne retirée « -- commentaire » s'écrit
     « --- commentaire » dans le diff, une ligne ajoutée « ++ x » s'écrit « +++ x » — du contenu, pas des en-têtes. */
  test('un commentaire SQL retiré et une ligne « ++ » ajoutée restent du contenu', () => {
    const texte = [
      'diff --git a/db/vue.sql b/db/vue.sql', '--- a/db/vue.sql', '+++ b/db/vue.sql',
      '@@ -3,2 +3,1 @@', '--- Le total inclut la TVA.', '--- Arrondi au centime.', '+-- Total hors taxe.',
      'diff --git a/test/a.test.js b/test/a.test.js', '--- a/test/a.test.js', '+++ b/test/a.test.js',
      '@@ -1,0 +2,1 @@', '+++i;', '@@ -5 +6 @@', '-assert.equal(a, 1);', '+assert.equal(a, 2);',
    ].join('\n');
    const r = R.releverDiff(texte, motifs);
    assert.deepEqual(r.commentaires.map((l) => [l.fichier, l.ligne, l.texte]), [['db/vue.sql', 3, '-- Le total inclut la TVA.'], ['db/vue.sql', 4, '-- Arrondi au centime.']]);
    assert.deepEqual(r.tests.map((l) => [l.fichier, l.ligne, l.texte]), [['test/a.test.js', 5, 'assert.equal(a, 1);']], 'la ligne « +++i; » n’a pas renommé le fichier');
  });
  test('un test ou une doc supprimé en entier est relevé ; un chemin cité par git est décodé', () => {
    const texte = [
      'diff --git a/test/remise.test.js b/test/remise.test.js', 'deleted file mode 100644', '--- a/test/remise.test.js', '+++ /dev/null',
      '@@ -1,2 +0,0 @@', "-const assert = require('node:assert');", '-assert.equal(remise(100), 10);',
      'diff --git "a/docs/r\\303\\250gles.md" "b/docs/r\\303\\250gles.md"', '--- "a/docs/r\\303\\250gles.md"', '+++ "b/docs/r\\303\\250gles.md"',
      '@@ -2 +2 @@', '-La remise vaut à partir de 100 € inclus.', '+La remise vaut au-delà de 100 €.',
    ].join('\n');
    const r = R.releverDiff(texte, motifs);
    assert.deepEqual(r.tests.map((l) => [l.fichier, l.ligne]), [['test/remise.test.js', 1], ['test/remise.test.js', 2]]);
    assert.deepEqual(r.docs.map((l) => [l.fichier, l.ligne]), [['docs/règles.md', 2]]);
  });
  test('un chemin à espaces, terminé par la tabulation de git, est lu sans elle', () => {
    const texte = [
      'diff --git a/docs/mode emploi.md b/docs/mode emploi.md', '--- a/docs/mode emploi.md\t', '+++ b/docs/mode emploi.md\t',
      '@@ -1 +1 @@', '-Cent euros inclus.', '+Plus de cent euros.',
    ].join('\n');
    assert.deepEqual(R.releverDiff(texte, motifs).docs.map((l) => l.fichier), ['docs/mode emploi.md']);
  });
  /* SUR UN VRAI DÉPÔT : un test déplacé hors de l'arbre des tests, assertion changée au passage, reste relevé. */
  test('un test renommé hors de test/, assertion changée : relevé comme le test retiré', async () => {
    const { execFileSync } = require('node:child_process');
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'retouches-git-'));
    const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: d, encoding: 'utf8' }).trim();
    git('init', '-q');
    fs.mkdirSync(path.join(d, 'test'));
    const corps = Array.from({ length: 12 }, (_, i) => `test('cas ${i}', () => {});`).join('\n');
    fs.writeFileSync(path.join(d, 'test/remise.test.js'), `${corps}\nassert.equal(remise(100), 10);\n`);
    git('add', '-A'); git('commit', '-q', '-m', 'a');
    const avant = git('rev-parse', 'HEAD');
    fs.mkdirSync(path.join(d, 'src'));
    git('mv', 'test/remise.test.js', 'src/remise-verif.js');
    fs.writeFileSync(path.join(d, 'src/remise-verif.js'), `${corps}\nassert.equal(remise(100), 0);\n`);
    git('add', '-A'); git('commit', '-q', '-m', 'b');
    const r = await R.relever(d, avant, git('rev-parse', 'HEAD'), {}, null);
    assert.ok(r.tests.some((l) => l.fichier === 'test/remise.test.js' && l.texte === 'assert.equal(remise(100), 10);'), JSON.stringify(r));
    fs.rmSync(d, { recursive: true, force: true });
  });
  test('la revue reçoit l’attente de la MR et le relevé de Converger sans doublon', () => {
    const l = { fichier: 'src/a.js', ligne: 2, texte: '// x' };
    const f = R.fusionner({ tests: [], commentaires: [l], docs: [], n: 1 }, { tests: [], commentaires: [{ ...l }, { ...l, ligne: 9 }], docs: [], n: 2 });
    assert.deepEqual(f.commentaires.map((x) => x.ligne), [2, 9]);
  });
  /* SOLDER N'EFFACE QUE CE QUE LA REVUE A LU : un push arrivé pendant la revue attend la suivante. */
  test('ce qu’un push ajoute pendant la revue n’est pas effacé par la fin de cette revue', () => {
    const db = require('../src/db');
    const repo = db.prepare("INSERT INTO repo (project, url) VALUES ('grp/x', 'file:///x')").run().lastInsertRowid;
    const mr = db.prepare("INSERT INTO mr (repo_id, iid, source_branch) VALUES (?, 1, 'f')").run(repo).lastInsertRowid;
    const avant = new Date(Date.now() - 60000).toISOString();
    const un = { tests: [], commentaires: [{ fichier: 'a.js', ligne: 1, texte: '// a', at: avant }], docs: [] };
    db.prepare('UPDATE mr SET intent_edits_json = ? WHERE id = ?').run(JSON.stringify(un), mr);
    const lu = R.pourRevue(mr);
    assert.equal(lu.releve.n, 1);
    // Le push, pendant la revue — daté AVANT elle (horloge d'un collègue en retard) : pas lu, donc gardé quand même.
    const deux = { ...un, commentaires: [...un.commentaires, { fichier: 'b.js', ligne: 2, texte: '// b', at: new Date(Date.now() - 120000).toISOString() }] };
    db.prepare('UPDATE mr SET intent_edits_json = ? WHERE id = ?').run(JSON.stringify(deux), mr);
    R.solder(mr, null, lu.releve, lu.lu);
    assert.deepEqual(R.enAttente(mr).commentaires.map((l) => l.fichier), ['b.js'], 'lu : soldé ; pas lu : gardé, quelle que soit sa date');
    const relu = R.pourRevue(mr);
    R.solder(mr, null, relu.releve, relu.lu);
    assert.equal(R.enAttente(mr), null, 'lu puis soldé');
    assert.equal(JSON.parse(db.prepare('SELECT intent_edits_json FROM mr WHERE id = ?').get(mr).intent_edits_json).soldees.length, 2, 'un solde, pas un effacement');
  });
  /* LE SOLDE PAR IDENTITÉ SE FUSIONNE : un état plus ancien venu d'un autre poste ne défait rien, un solde venu d'ailleurs
     solde ici aussi — dans les deux ordres — et aucune date, même à venir, ne solde ce qui n'a pas été lu. */
  test('deux états de postes différents se fusionnent : union des lignes, union des soldes, aucune date décisive', () => {
    const E = require('../src/data/retouches-etat');
    const t = (s) => new Date(Date.UTC(2027, 0, 1, 10, 0, s)).toISOString();
    const ici = { commentaires: [{ fichier: 'a.js', ligne: 1, texte: '// a', at: t(10) }] };
    assert.equal(E.fusionnerEtats(ici, null).n, 1, 'rien d’en face : rien d’effacé');
    const lue = E.solderEtat(ici, E.clesLues(ici));
    assert.equal(lue.n, 0);
    assert.equal(E.fusionnerEtats(ici, lue).n, 0, 'soldée ailleurs : soldée ici');
    assert.deepEqual(E.fusionnerEtats(ici, lue), E.fusionnerEtats(lue, ici), 'même résultat dans les deux ordres');
    const encore = { commentaires: [{ fichier: 'a.js', ligne: 1, texte: '// a', at: t(40) }] };
    assert.equal(E.fusionnerEtats(lue, encore).n, 1, 'la même ligne retirée à nouveau plus tard est une autre ligne');
    const futur = { solde: '9999-01-01T00:00:00.000Z', soldees: [], commentaires: [{ fichier: 'b.js', ligne: 2, texte: '// b', at: '9999-01-01T00:00:00.000Z' }] };
    assert.equal(E.fusionnerEtats(ici, futur).n, 2, 'une date à venir ne solde rien et ne se fait pas écarter');
  });
  test('plafond : les 40 plus anciennes, tous genres confondus, et la troncature dite jusqu’à ce qu’une revue l’ait lue', () => {
    const E = require('../src/data/retouches-etat');
    const t = (s) => new Date(Date.UTC(2027, 0, 1, 10, 0, s)).toISOString();
    const docs = Array.from({ length: 30 }, (_, i) => ({ fichier: 'docs/a.md', ligne: i + 1, texte: `doc ${i}`, at: t(i) }));
    const tests = Array.from({ length: 30 }, (_, i) => ({ fichier: 'test/a.test.js', ligne: i + 1, texte: `t ${i}`, at: t(i + 30) }));
    const e = E.normaliser({ tests, docs });
    assert.equal(e.n, 40);
    assert.equal(e.docs.length, 30, 'les docs, plus anciennes, ne sont pas sacrifiées à l’ordre des genres');
    assert.ok(e.tronque);
    assert.equal(R.lire(JSON.stringify(e)).tronque, true);
    assert.match(R.blocPrompt(R.lire(JSON.stringify(e))), /INCOMPLET|INCOMPLETE/);
    const lu = E.solderEtat(e, E.clesLues(e));
    assert.equal(lu.n, 0, 'les 40 lues sont soldées ; les 20 au-delà n’étaient pas gardées, la troncature les signalait');
    assert.equal(lu.tronque, null, 'la revue a lu la troncature : soldée aussi');
    assert.equal(E.fusionnerEtats(e, lu).tronque, null, 'et un état d’avant venu d’ailleurs ne la ressuscite pas');
  });
  test('plafonné, et un diff illisible ne relève rien', () => {
    const moins = Array.from({ length: 60 }, (_, i) => `// ligne ${i}`);
    assert.equal(R.releverDiff(diff('src/a.js', [[1, moins, ['// résumé']]]), motifs).n, R.MAX_LIGNES);
    assert.equal(R.releverDiff('n’importe quoi', motifs).n, 0);
  });
});
