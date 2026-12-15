'use strict';
/* GIT → « DÉPÔT LOCAL » : ANNULER UN SOUS-MODULE, PUIS RÉTABLIR.
 *
 * `git checkout HEAD -- sub` ne remet que le pointeur du parent : le sous-module gardait son commit
 * et ses fichiers, et « Annuler » ne faisait rien de visible. On prouve, sur de vrais dépôts :
 *   - annuler un sous-module qui a avancé d'un commit, modifié un fichier suivi et créé un fichier
 *     non suivi rend le parent PROPRE, le sous-module revenu au commit enregistré ;
 *   - rien n'est détruit : le travail est dans le stash du sous-module ;
 *   - rétablir ramène la branche, le commit, la modification et le fichier non suivi, et retire le stash ;
 *   - un sous-module retravaillé depuis l'annulation n'est pas écrasé : rétablir refuse. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, git, poserIdentiteGit } = require('./helpers/app');

describe('Dépôt local : annuler un sous-module', () => {
  let app; let racine; let dir; let sub; let idRacine; let enregistre;
  const statut = () => git(dir, ['status', '--porcelain']).split('\n').filter(Boolean);
  const corps = (extra) => ({ root_id: idRacine, name: 'proj', ...extra });

  before(async () => {
    app = await startApp();
    await app.configure();
    racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    // Le dépôt du sous-module : un nu, alimenté par un premier commit.
    const amont = path.join(app.dataDir, 'lib-amont');
    fs.mkdirSync(amont);
    git(amont, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(amont);
    fs.writeFileSync(path.join(amont, 'outil.js'), 'module.exports = 1;\n');
    git(amont, ['add', '.']);
    git(amont, ['commit', '-q', '-m', 'outil']);
    // Le parent, qui l'embarque.
    dir = path.join(racine, 'proj');
    fs.mkdirSync(dir);
    git(dir, ['init', '-q', '-b', 'main']);
    poserIdentiteGit(dir);
    fs.writeFileSync(path.join(dir, 'README.md'), '# proj\n');
    git(dir, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'lib/sub']);
    git(dir, ['add', '.']);
    git(dir, ['commit', '-q', '-m', 'avec le sous-module']);
    sub = path.join(dir, 'lib/sub');
    poserIdentiteGit(sub);
    enregistre = git(sub, ['rev-parse', 'HEAD']).trim();
    idRacine = (await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).body.id;
    assert.ok(idRacine);
  });

  after(async () => { await app.stop(); });

  test('le statut reconnaît le sous-module et dit ce qui a changé dedans', async () => {
    // Un commit de plus, un fichier suivi modifié, un fichier jamais suivi.
    fs.writeFileSync(path.join(sub, 'outil.js'), 'module.exports = 2;\n');
    git(sub, ['commit', '-q', '-am', 'avance']);
    fs.writeFileSync(path.join(sub, 'outil.js'), 'module.exports = 3;\n');
    fs.writeFileSync(path.join(sub, 'brouillon.txt'), 'à garder\n');
    const r = await app.api('GET', `/api/git/atelier/etat?root_id=${idRacine}&name=proj`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const f = r.body.files.find((x) => x.path === 'lib/sub');
    assert.ok(f, JSON.stringify(r.body.files));
    assert.deepEqual(f.sousModule, { commit: true, modifie: true, nonSuivi: true });
  });

  let sauvegarde;
  test('annuler : le parent est propre, le sous-module au commit enregistré, son travail dans son stash', async () => {
    const avance = git(sub, ['rev-parse', 'HEAD']).trim();
    const r = await app.api('POST', '/api/git/atelier/annuler', corps({ paths: ['lib/sub'] }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    sauvegarde = r.body.sauvegarde.id;
    assert.deepEqual(statut(), [], 'plus rien à annuler dans le parent');
    assert.equal(git(sub, ['rev-parse', 'HEAD']).trim(), enregistre);
    assert.equal(fs.readFileSync(path.join(sub, 'outil.js'), 'utf8'), 'module.exports = 1;\n');
    assert.equal(fs.existsSync(path.join(sub, 'brouillon.txt')), false);
    assert.equal(git(sub, ['stash', 'list']).trim().split('\n').filter(Boolean).length, 1, 'mis de côté, pas effacé');
    assert.equal(git(sub, ['rev-parse', 'main']).trim(), avance, 'la branche n’a pas bougé');
  });

  test('rétablir : branche, commit, modification et fichier non suivi reviennent ; le stash est retiré', async () => {
    const r = await app.api('POST', '/api/git/atelier/retablir', corps({ id: sauvegarde }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(git(sub, ['symbolic-ref', '--short', 'HEAD']).trim(), 'main');
    assert.notEqual(git(sub, ['rev-parse', 'HEAD']).trim(), enregistre);
    assert.equal(fs.readFileSync(path.join(sub, 'outil.js'), 'utf8'), 'module.exports = 3;\n');
    assert.equal(fs.readFileSync(path.join(sub, 'brouillon.txt'), 'utf8'), 'à garder\n');
    assert.equal(git(sub, ['stash', 'list']).trim(), '');
  });

  test('un sous-module retravaillé depuis l’annulation : rétablir refuse au lieu d’écraser', async () => {
    const r = await app.api('POST', '/api/git/atelier/annuler', corps({ paths: ['lib/sub'] }));
    assert.equal(r.status, 200, JSON.stringify(r.body));
    fs.writeFileSync(path.join(sub, 'outil.js'), 'module.exports = 9;\n');
    const re = await app.api('POST', '/api/git/atelier/retablir', corps({ id: r.body.sauvegarde.id }));
    assert.equal(re.status, 409, JSON.stringify(re.body));
    assert.match(re.body.error, /lib\/sub/);
    assert.equal(fs.readFileSync(path.join(sub, 'outil.js'), 'utf8'), 'module.exports = 9;\n', 'le nouveau travail est intact');
  });
});
