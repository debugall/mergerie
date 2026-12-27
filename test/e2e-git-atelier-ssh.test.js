'use strict';
/* GIT → « DÉPÔT LOCAL » : UN DÉPÔT QUI A SA PROPRE COMMANDE SSH (`core.sshCommand = ssh -i ~/.ssh/cle_du_projet`).
 *
 * C'est la façon courante d'avoir une clé par dépôt. Mergerie posait `GIT_SSH_COMMAND` pour interdire toute invite,
 * et cette variable REMPLACE `core.sshCommand` : le push partait sans la clé du dépôt et échouait (« Could not read
 * from remote repository »), alors qu'il passait dans le terminal et dans l'éditeur.
 *
 * Ici le « ssh » du dépôt est un script qui note ses arguments puis exécute la commande demandée sur place : le push
 * n'aboutit QUE si git est passé par lui. On prouve aussi qu'un refus garde sa cause dans le message.
 * Pas de navigateur ; un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, git, poserIdentiteGit } = require('./helpers/app');

describe('Git → Dépôt local · la commande ssh du dépôt', { skip: process.platform === 'win32' ? 'script sh' : false }, () => {
  let app; let dir; let distant; let idRacine; let journal; let refus;
  const ok = (r) => { assert.ok(r.status >= 200 && r.status < 300, r.text); return r.body; };
  const appels = () => (fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean) : []);
  const commit = (nom) => {
    fs.writeFileSync(path.join(dir, nom), `${nom}\n`);
    git(dir, ['add', nom]); git(dir, ['commit', '-q', '-m', `ajoute ${nom}`]);
    return git(dir, ['rev-parse', 'HEAD']).trim();
  };
  const pousser = () => app.api('POST', '/api/git/atelier/pousser', { root_id: idRacine, name: 'proj' });

  before(async () => {
    app = await startApp();
    await app.configure();
    const racine = path.join(app.dataDir, 'postes');
    fs.mkdirSync(racine, { recursive: true });
    distant = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'rem-')));
    git(racine, ['clone', '-q', distant.bare, 'proj']);
    dir = path.join(racine, 'proj');
    poserIdentiteGit(dir);
    git(dir, ['checkout', '-q', 'main']);

    /* Le faux ssh : il note ses arguments, refuse si le fichier `refus` existe, sinon exécute sur place la commande
       que git lui demande de lancer « là-bas » (son dernier argument). */
    const outils = fs.mkdtempSync(path.join(app.dataDir, 'ssh-'));
    journal = path.join(outils, 'appels.log');
    refus = path.join(outils, 'refus');
    const faux = path.join(outils, 'faux-ssh');
    fs.writeFileSync(faux, `#!/bin/sh
echo "$*" >> "${journal}"
for a in "$@"; do [ "$a" = "-G" ] && exit 0; done
if [ -f "${refus}" ]; then echo "git@hote.invalid: Permission denied (publickey)." >&2; exit 255; fi
for a in "$@"; do derniere="$a"; done
eval "$derniere"
`, { mode: 0o755 });
    git(dir, ['remote', 'set-url', 'origin', `ssh://git@hote.invalid${distant.bare}`]);
    git(dir, ['config', 'core.sshCommand', `${faux} -i /cles/cle_du_projet`]);
    idRacine = ok(await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).id;
  });

  after(async () => { if (app) await app.stop(); });

  test('pousser passe par la commande ssh du dépôt, prolongée de BatchMode : le distant reçoit le commit', async () => {
    const sha = commit('un.txt');
    const r = await pousser();
    assert.equal(r.status, 200, r.text);
    assert.equal(git(distant.bare, ['rev-parse', 'refs/heads/main']).trim(), sha, 'le dépôt nu a reçu le commit');
    const recu = appels().filter((l) => /git-receive-pack/.test(l));
    assert.equal(recu.length, 1);
    assert.match(recu[0], /^-i \/cles\/cle_du_projet -o BatchMode=yes .*git@hote\.invalid/, 'la clé du dépôt, puis « jamais d’invite »');
  });

  test('actualiser (fetch) passe par elle aussi', async () => {
    const avant = appels().length;
    const r = await app.api('POST', '/api/git/atelier/actualiser', { root_id: idRacine, name: 'proj' });
    assert.equal(r.status, 200, r.text);
    assert.ok(appels().slice(avant).some((l) => /^-i \/cles\/cle_du_projet -o BatchMode=yes .*git-upload-pack/.test(l)), appels().slice(avant).join(' | '));
  });

  test('un refus du serveur garde sa cause dans le message, pas seulement la phrase générique de git', async () => {
    commit('deux.txt');
    fs.writeFileSync(refus, '');
    const r = await pousser();
    assert.ok(r.status >= 400, 'le push est refusé');
    assert.match(r.body.error, /Permission denied \(publickey\)/, r.body.error);
    assert.match(r.body.error, /Could not read from remote repository/);
    fs.rmSync(refus);
    assert.equal((await pousser()).status, 200, 'la cause levée, le même push passe');
  });
});
