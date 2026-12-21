'use strict';
/* LE DOSSIER D'HOMOLOGATION ET L'ÉTIQUETTE (revue RSSI, B3) : `--exiger` accepte le commit homologué suivi du seul
   dossier (résultats, preuves), jamais autre chose ; il exige ce commit dans `main` et une étiquette `v*` signée sur
   HEAD ; `--consigner` rattache une preuve au commit homologué. Dans un dépôt jetable : le script y est copié. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const PREUVES = ['copilot-reel', 'isolation-macos', 'isolation-linux', 'windows', 'siem'];

describe('Homologation : --exiger et --consigner (B3)', () => {
  let depot; let cle;
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: depot, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${a.join(' ')} : ${r.stderr}`);
    return r.stdout.trim();
  };
  const script = (...a) => spawnSync(process.execPath, [path.join(depot, 'scripts', 'homologation.js'), ...a], { cwd: depot, encoding: 'utf8' });
  const ecrire = (rel, txt) => { fs.mkdirSync(path.dirname(path.join(depot, rel)), { recursive: true }); fs.writeFileSync(path.join(depot, rel), txt); };
  const exiger = () => { const r = script('--exiger'); return { ok: r.status === 0, sortie: r.stdout + r.stderr }; };

  before(() => {
    depot = fs.mkdtempSync(path.join(os.tmpdir(), 'homologation-'));
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 'essai@example.invalid');
    git('config', 'user.name', 'Essai');
    git('config', 'commit.gpgsign', 'false');
    // Une clé SSH jetable pour signer l'étiquette, et la liste des signataires que `git verify-tag` consulte.
    cle = path.join(depot, '..', `${path.basename(depot)}-cle`);
    assert.equal(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'essai', '-f', cle]).status, 0);
    fs.writeFileSync(`${cle}.signataires`, `essai@example.invalid ${fs.readFileSync(`${cle}.pub`, 'utf8').trim()}\n`);
    git('config', 'gpg.format', 'ssh');
    git('config', 'user.signingkey', cle);
    git('config', 'gpg.ssh.allowedSignersFile', `${cle}.signataires`);
    ecrire('scripts/homologation.js', fs.readFileSync(path.join(__dirname, '..', 'scripts', 'homologation.js'), 'utf8'));
    ecrire('src/code.js', 'module.exports = 1;\n');
    git('add', '-A'); git('commit', '-q', '-m', 'code homologué');
  });
  after(() => {
    for (const p of [depot, cle, `${cle}.pub`, `${cle}.signataires`]) fs.rmSync(p, { recursive: true, force: true });
  });

  test('le commit homologué suivi du seul dossier, dans main, étiquette signée : --exiger réussit ; sinon il dit pourquoi', () => {
    const homologue = git('rev-parse', 'HEAD');
    // Les résultats d'un --executer sur ce commit propre.
    ecrire('docs/admin/homologation-resultats.json', JSON.stringify({ env: { commit: homologue, brouillon: false, total: { pass: 3, fail: 0, skip: 0 } }, fichiers: {} }));
    // --consigner, lancé APRÈS (le dossier n'est pas encore commité) : la preuve vise le commit homologué.
    ecrire('rapport.txt', 'rapport du poste');
    for (const id of PREUVES.filter((x) => x !== 'copilot-reel')) assert.equal(script('--consigner', id, 'rapport.txt').status, 0);
    fs.rmSync(path.join(depot, 'rapport.txt'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(depot, 'docs/admin/preuves/siem.json'), 'utf8')).commit, homologue);
    // Une preuve Copilot non réussie n'est jamais jointe.
    ecrire('copilot.json', JSON.stringify({ ok: false, resultats: { sondes: { a: { etat: 'fuite' } } } }));
    assert.equal(script('--consigner', 'copilot-reel', 'copilot.json').status, 1);
    ecrire('copilot.json', JSON.stringify({ ok: true, resultats: { sondes: { a: { etat: 'bloque' } } } }));
    assert.equal(script('--consigner', 'copilot-reel', 'copilot.json').status, 0);
    fs.rmSync(path.join(depot, 'copilot.json'));
    git('add', '-A'); git('commit', '-q', '-m', 'dossier d’homologation');

    // Pas d'étiquette, puis une étiquette non signée : refus.
    let r = exiger();
    assert.equal(r.ok, false);
    assert.match(r.sortie, /aucune étiquette v\*/);
    git('tag', 'v1.0.0');
    assert.match(exiger().sortie, /non signée ou signature non vérifiable/);
    git('tag', '-d', 'v1.0.0');
    // Signée : réussit.
    git('tag', '-s', 'v1.0.0', '-m', '1.0.0');
    r = exiger();
    assert.equal(r.ok, true, r.sortie);
    assert.match(r.sortie, new RegExp(`commit ${homologue.slice(0, 12)}, étiquette v1\\.0\\.0`));

    // Un arbre modifié : refus.
    ecrire('src/code.js', 'module.exports = 2;\n');
    assert.match(exiger().sortie, /arbre modifié/);
    git('checkout', '-q', '--', 'src/code.js');

    // Du code changé APRÈS le commit homologué, même étiqueté et signé : refus, avec le fichier.
    ecrire('src/code.js', 'module.exports = 3;\n');
    git('commit', '-q', '-am', 'changement après homologation');
    git('tag', '-s', 'v1.0.1', '-m', '1.0.1');
    r = exiger();
    assert.equal(r.ok, false);
    assert.match(r.sortie, /modifié depuis le commit homologué .*src\/code\.js/);
    git('reset', '-q', '--hard', 'v1.0.0');
    // Revue : du code RENOMMÉ dans le dossier d'homologation (git n'en montrerait que l'arrivée) — refus quand même.
    git('mv', 'src/code.js', 'docs/admin/preuves/code.js');
    git('commit', '-q', '-m', 'déplacé dans le dossier');
    git('tag', '-s', 'v1.0.2', '-m', '1.0.2');
    r = exiger();
    assert.equal(r.ok, false, r.sortie);
    assert.match(r.sortie, /modifié depuis le commit homologué .*src\/code\.js/);
    git('reset', '-q', '--hard', 'v1.0.0');

    // Le commit homologué hors de main (une branche de travail) : refus.
    git('checkout', '-q', '-b', 'managed');
    git('branch', '-f', 'main', `${homologue}~0`);
    git('checkout', '-q', '--orphan', 'vide'); git('rm', '-rq', '--cached', '.');
    fs.writeFileSync(path.join(depot, 'x'), 'x'); git('add', 'x'); git('commit', '-q', '-m', 'autre histoire');
    git('branch', '-f', 'main', 'vide');
    git('checkout', '-q', '-f', 'managed');
    fs.rmSync(path.join(depot, 'x'), { force: true });
    r = exiger();
    assert.equal(r.ok, false);
    assert.match(r.sortie, /n'est pas dans main/);
  });
});
