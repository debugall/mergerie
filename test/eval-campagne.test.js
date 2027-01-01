'use strict';
/* LA CAMPAGNE D'ÉVALUATIONS, de bout en bout avec le faux agent (`evals/campagne.js`) :
 *   - l'arbre courant : un run par évaluation, une ligne d'historique chacun, au score du témoin ;
 *   - une autre version (`--ref`) : un worktree, le banc d'aujourd'hui recopié, la ligne porte le commit de la ref, et
 *     le worktree est retiré à la fin ;
 *   - un run qui ne mesure rien laisse une ligne sans score, avec sa raison — jamais un résultat ;
 *   - au-delà du plafond d'appels, rien ne part.
 * Chaque run est un processus à part : pas de serveur dans ce fichier. */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { ROOT } = require('./helpers/app');

const campagne = require(path.join(ROOT, 'evals', 'campagne'));
const historique = require(path.join(ROOT, 'evals', 'commun', 'historique'));
const comparer = require(path.join(ROOT, 'evals', 'comparer'));

// Une copie sans `.git` (le rejeu de la CI part d'un `git archive`) ne sait pas poser de worktree.
const estDepot = (() => { try { execFileSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT, stdio: 'ignore' }); return true; } catch { return false; } })();

describe('Campagne d’évaluations', () => {
  let dossier; const sortie = []; const dire = (s) => sortie.push(s);
  before(() => { dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'campagne-test-')); });
  after(() => { fs.rmSync(dossier, { recursive: true, force: true }); });
  const worktrees = () => execFileSync('git', ['worktree', 'list'], { cwd: ROOT, encoding: 'utf8' }).split('\n').filter((l) => l.includes('mergerie-campagne-')).length;

  test('l’arbre courant puis une autre version : une ligne par run, le commit de la version, le worktree retiré', { skip: !estDepot && 'pas un dépôt git' }, async () => {
    const avant = worktrees();
    const cas = ['--cas', 'critere-oublie,critere-oublie-jumeau'];
    assert.equal(await campagne.principal(['--evals', 'revue-intention', '--faux', 'ideal', '--runs', '1', ...cas, '--historique', dossier, '--etiquette', 'ici'], { dire }), 0);
    const tete = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
    assert.equal(await campagne.principal(['--evals', 'revue-intention', '--faux', 'ideal', '--runs', '1', ...cas, '--historique', dossier, '--ref', 'HEAD', '--etiquette', 'tete'], { dire }), 0);
    const lignes = historique.lire(dossier, 'revue-intention');
    assert.equal(lignes.length, 2);
    for (const l of lignes) assert.deepEqual([l.score, l.agent, l.modele], [{ n: 2, sur: 2 }, 'faux', 'ideal']);
    assert.ok(tete.startsWith(lignes[1].commit), `${lignes[1].commit} n’est pas HEAD`);
    assert.equal(lignes[1].ref, 'HEAD');
    assert.equal(worktrees(), avant, 'le worktree de la campagne est resté');
    const [r] = comparer.comparer(lignes, { a: 'ici', b: 'tete' });
    assert.equal(r.verdict, 'indistinguable');
  });

  test('un run qui ne mesure rien laisse une ligne sans score, avec sa raison', async () => {
    const code = await campagne.principal(['--evals', 'revue', '--faux', 'ideal', '--runs', '1', '--cas', 'inexistant', '--historique', dossier, '--etiquette', 'vide'], { dire });
    assert.equal(code, 2);
    const l = historique.lire(dossier, 'revue').pop();
    assert.equal(l.score, null);
    assert.match(l.non_mesurable, /cas inconnu/);
  });

  test('au-delà du plafond d’appels, rien ne part', async () => {
    const n = historique.lire(dossier).length;
    assert.equal(await campagne.principal(['--evals', 'revue', '--runs', '2', '--max-appels', '5', '--historique', dossier, '--agent-bin', '/bin/false'], { dire }), 2);
    assert.equal(historique.lire(dossier).length, n);
  });
});
