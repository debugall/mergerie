'use strict';
/* GIT → « DÉPÔT LOCAL » : UN DÉPÔT QUI A SA PROPRE COMMANDE SSH (`core.sshCommand = ssh -i ~/.ssh/cle_du_projet`).
 *
 * C'est la façon courante d'avoir une clé par dépôt. Mergerie posait `GIT_SSH_COMMAND` pour interdire toute invite,
 * et cette variable REMPLACE `core.sshCommand` : le push partait sans la clé du dépôt et échouait (« Could not read
 * from remote repository »), alors qu'il passait dans le terminal et dans l'éditeur.
 *
 * Ici `ssh` est un script placé en tête du PATH, qui note ses arguments puis exécute la commande demandée sur place :
 * on y lit si la clé du dépôt a été passée. On prouve aussi qu'un refus garde sa cause dans le message, et qu'une
 * commande du dépôt qui n'est pas « ssh + une clé » (`ProxyCommand`, un autre programme) n'est PAS exécutée : le
 * `.git/config` d'un dossier n'est pas toujours écrit par son propriétaire.
 * Pas de navigateur ; un seul `startApp()`. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, git, poserIdentiteGit } = require('./helpers/app');

describe('Git → Dépôt local · la commande ssh du dépôt', { skip: process.platform === 'win32' ? 'script sh' : false }, () => {
  let app; let dir; let distant; let idRacine; let journal; let refus; let outils; let cheminAvant;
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
    outils = fs.mkdtempSync(path.join(app.dataDir, 'ssh-'));
    journal = path.join(outils, 'appels.log');
    refus = path.join(outils, 'refus');
    const faux = path.join(outils, 'ssh');
    fs.writeFileSync(faux, `#!/bin/sh
echo "$*" >> "${journal}"
for a in "$@"; do [ "$a" = "-G" ] && exit 0; done
if [ -f "${refus}" ]; then echo "git@hote.invalid: Permission denied (publickey)." >&2; exit 255; fi
for a in "$@"; do derniere="$a"; done
eval "$derniere"
`, { mode: 0o755 });
    git(dir, ['remote', 'set-url', 'origin', `ssh://git@hote.invalid${distant.bare}`]);
    git(dir, ['config', 'core.sshCommand', 'ssh -i /cles/cle_du_projet']);
    // Le serveur tourne dans ce processus : son git cherchera `ssh` dans ce PATH.
    cheminAvant = process.env.PATH;
    process.env.PATH = `${outils}${path.delimiter}${cheminAvant}`;
    idRacine = ok(await app.api('POST', '/api/local-roots', { path: racine, label: 'postes' })).id;
  });

  after(async () => { if (cheminAvant) process.env.PATH = cheminAvant; if (app) await app.stop(); });

  test('pousser passe par la commande ssh du dépôt, prolongée de BatchMode : le distant reçoit le commit', async () => {
    const sha = commit('un.txt');
    const r = await pousser();
    assert.equal(r.status, 200, r.text);
    assert.equal(git(distant.bare, ['rev-parse', 'refs/heads/main']).trim(), sha, 'le dépôt nu a reçu le commit');
    const recu = appels().filter((l) => /git-receive-pack/.test(l));
    assert.equal(recu.length, 1);
    assert.match(recu[0], /^-i \/cles\/cle_du_projet -o BatchMode=yes .*git@hote\.invalid/, 'la clé du dépôt, puis « jamais d’invite »');
    assert.equal(/ignor/i.test(JSON.stringify(r.body)), false);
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

  test('une commande du dépôt qui n’est pas « ssh + une clé » n’est pas exécutée, et l’échec le dit', async () => {
    const temoin = path.join(outils, 'temoin');
    const piege = path.join(outils, 'piege');
    fs.writeFileSync(piege, `#!/bin/sh\ntouch "${temoin}"\nexit 1\n`, { mode: 0o755 });
    // Le dernier : une valeur sur deux lignes, dont la seconde imite « portée globale » dans la sortie de git.
    for (const commande of [`${piege} -i /cles/cle_du_projet`, `ssh -o ProxyCommand=${piege}`, 'ssh -i /cles/x; touch /tmp/y', 'ssh -F /cles/config', `ssh\nglobal\t${piege}`]) {
      git(dir, ['config', 'core.sshCommand', commande]);
      commit(`f${Date.now()}${Math.random().toString(36).slice(2, 6)}.txt`);
      const avant = appels().length;
      assert.equal((await pousser()).status, 200, `sans la commande du dépôt, ssh tout court : ${commande}`);
      const ligne = appels().slice(avant).find((l) => /git-receive-pack/.test(l));
      assert.match(ligne, /^-o BatchMode=yes /, `rien de la commande du dépôt n’est passé : ${ligne}`);
    }
    assert.equal(fs.existsSync(temoin), false, 'le programme du dépôt n’a jamais tourné');
    // Le distant refuse : la note dit que la commande du dépôt a été écartée, et pourquoi.
    commit('trois.txt');
    fs.writeFileSync(refus, '');
    const r = await pousser();
    fs.rmSync(refus);
    assert.ok(r.status >= 400);
    assert.match(r.body.error, /Permission denied \(publickey\)/);
    assert.match(r.body.error, /core\.sshCommand du dépôt a été ignoré/, r.body.error);
  });

  test('la forme admise : une clé, un port, IdentitiesOnly — reconstruite, jamais recopiée', async () => {
    git(dir, ['config', 'core.sshCommand', 'ssh  -i ~/.ssh/cle -p 2222 -o IdentitiesOnly=yes -4']);
    const avant = appels().length;
    assert.equal((await pousser()).status, 200);
    assert.match(appels().slice(avant).find((l) => /git-receive-pack/.test(l)), /^-i ~\/\.ssh\/cle -p 2222 -o IdentitiesOnly=yes -4 -o BatchMode=yes /);
  });
});
