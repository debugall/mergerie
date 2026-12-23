'use strict';
/* UN ÉCHANGE RÉSEAU QUI ÉCHOUE EN PASSANT EST REJOUÉ (`core/reessai.js`).
 *
 * Contre un vrai dépôt servi en HTTP (`helpers/git-http`) dont la passerelle répond 503 les premières
 * fois : le clone et le fetch passent au deuxième ou troisième essai, et le journal le dit. Une panne
 * qui dure échoue au bout de trois essais ; un refus (jeton manquant) échoue du premier coup. Côté
 * API de la forge, seul un GET est rejoué : rejouer un POST dont la réponse s'est perdue créerait
 * une seconde merge request.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync } = require('node:child_process');
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-'));
process.env.MERGERIE_RETRY_DELAYS_MS = '0,0';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { serveurGitHttp } = require('./helpers/git-http');

const JETON = 'glpat-REESSAI-0123456789';
const g = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const entete = ['-c', `http.extraHeader=Authorization: Basic ${Buffer.from(`oauth2:${JETON}`).toString('base64')}`];

describe('Relance des échanges réseau passagers', () => {
  let reessai;
  before(() => { reessai = require('../src/core/reessai'); });

  test('ce qui est passager, et ce qui est un refus', () => {
    const p = (message, code) => reessai.gitPassager(Object.assign(new Error(message), code ? { code } : {}));
    assert.equal(p('fatal: unable to access \'https://x/\': Could not resolve host: x'), true);
    assert.equal(p('fatal: unable to access \'https://x/\': Failed to connect to x port 443: Connection timed out'), true);
    assert.equal(p('error: RPC failed; curl 56 OpenSSL SSL_read: Connection reset by peer\nfatal: early EOF'), true);
    assert.equal(p('fatal: unable to access \'https://x/\': The requested URL returned error: 503'), true);
    assert.equal(p('ssh: connect to host x port 22: Operation timed out\nfatal: Could not read from remote repository.'), true);
    assert.equal(p('git fetch : délai dépassé après 1000 ms', 'ETIMEDOUT'), true, 'notre propre délai');
    assert.equal(p('fatal: Authentication failed for \'https://x/\''), false);
    assert.equal(p('fatal: unable to access \'https://x/\': The requested URL returned error: 403'), false);
    assert.equal(p('remote: Repository not found.\nfatal: repository \'https://x/\' not found'), false);
    assert.equal(p('git@x: Permission denied (publickey).\nfatal: Could not read from remote repository.'), false);
    assert.equal(p(' ! [rejected]        main -> main (fetch first)'), false);
    assert.equal(p('error: pathspec \'x\' did not match'), false, 'une erreur locale');
  });

  test('rejouée jusqu’au succès, arrêtée sur un refus, bornée à trois essais', async () => {
    let n = 0;
    assert.equal(await reessai.avecReessais(async () => { n += 1; if (n < 3) throw new Error('Connection reset'); return 'ok'; },
      { passager: reessai.gitPassager }), 'ok');
    assert.equal(n, 3);
    n = 0;
    await assert.rejects(() => reessai.avecReessais(async () => { n += 1; throw new Error('Authentication failed'); }, { passager: reessai.gitPassager }));
    assert.equal(n, 1, 'un refus ne se rejoue pas');
    n = 0;
    await assert.rejects(() => reessai.avecReessais(async () => { n += 1; throw new Error('early EOF'); }, { passager: reessai.gitPassager }), /early EOF/);
    assert.equal(n, 3, 'trois essais, puis la dernière erreur');
  });

  test('les attentes se règlent, et « 0 » coupe la relance', () => {
    const avant = process.env.MERGERIE_RETRY_DELAYS_MS;
    try {
      delete process.env.MERGERIE_RETRY_DELAYS_MS;
      assert.deepEqual(reessai.delais(), [2000, 5000], 'par défaut : 2 s puis 5 s');
      process.env.MERGERIE_RETRY_DELAYS_MS = '0';
      assert.deepEqual(reessai.delais(), []);
      process.env.MERGERIE_RETRY_DELAYS_MS = '100,200,300';
      assert.deepEqual(reessai.delais(), [100, 200, 300]);
    } finally { process.env.MERGERIE_RETRY_DELAYS_MS = avant; }
  });
});

describe('git : clone, fetch et push rejoués derrière une passerelle en difficulté', () => {
  let serveur; let git; let racine;

  before(async () => {
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-forge-'));
    const nu = path.join(racine, 'grp', 'app.git');
    fs.mkdirSync(nu, { recursive: true });
    g(nu, 'init', '--bare', '--initial-branch=main');
    const travail = fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-travail-'));
    g(travail, 'init', '--initial-branch=main');
    fs.writeFileSync(path.join(travail, 'a.txt'), 'un\n');
    g(travail, 'add', '-A');
    g(travail, '-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-qm', 'init');
    g(travail, 'push', '-q', nu, 'main');
    serveur = await serveurGitHttp({ racine, utilisateur: 'oauth2', jeton: JETON });
    git = require('../src/git/git');
  });
  after(async () => { if (serveur) await serveur.close(); });

  const url = () => `${serveur.url}/grp/app.git`;

  test('un clone qui reçoit deux 503 passe au troisième essai, et le journal le dit', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-clone-')), 'app');
    serveur.etat.pannes = 2;
    const journal = [];
    await git.run('git', [...entete, 'clone', url(), dir], { onLog: (l) => journal.push(l) });
    assert.ok(fs.existsSync(path.join(dir, 'a.txt')), 'le clone a abouti');
    assert.equal(journal.filter((l) => l.startsWith('↻')).length, 2, journal.join('\n'));
    assert.match(journal.find((l) => l.startsWith('↻')), /git clone.*2\/3/);
  });

  test('une panne qui dure échoue au bout de trois essais, avec l’erreur de git', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-clone-')), 'app');
    const avant = serveur.recus.length;
    serveur.etat.pannes = Infinity;
    try {
      await assert.rejects(() => git.run('git', [...entete, 'clone', url(), dir]), /503/);
    } finally { serveur.etat.pannes = 0; }
    assert.equal(serveur.recus.length - avant, 3, 'trois essais, pas un de plus');
    assert.equal(fs.existsSync(dir), false, 'pas de dossier à moitié écrit laissé derrière');
  });

  test('un refus (sans jeton) échoue du premier coup', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-clone-')), 'app');
    const avant = serveur.recus.length;
    await assert.rejects(() => git.run('git', ['clone', url(), dir]));
    assert.equal(serveur.recus.length - avant, 1, 'aucune relance sur un refus');
  });

  test('fetch et push rejoués aussi ; une commande locale jamais', async () => {
    const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'reessai-clone-')), 'app');
    await git.run('git', [...entete, 'clone', url(), dir]);
    serveur.etat.pannes = 1;
    await git.run('git', [...entete, 'fetch', 'origin'], { cwd: dir });
    assert.equal(serveur.etat.pannes, 0, 'la panne a bien été rencontrée');
    fs.writeFileSync(path.join(dir, 'b.txt'), 'deux\n');
    g(dir, 'add', '-A');
    g(dir, '-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-qm', 'deux');
    serveur.etat.pannes = 1;
    await git.run('git', [...entete, 'push', 'origin', 'main'], { cwd: dir });
    assert.equal(g(path.join(racine, 'grp', 'app.git'), 'log', '-1', '--format=%s', 'main'), 'deux', 'le push est arrivé');
    let n = 0;
    await assert.rejects(() => git.run('git', ['checkout', 'nulle-part'], { cwd: dir, onLog: (l) => { if (l.startsWith('↻')) n += 1; } }));
    assert.equal(n, 0);
  });
});

describe('API de la forge : seul un GET est rejoué', () => {
  let reessai;
  before(() => { reessai = require('../src/core/reessai'); });

  const reponses = (statuts) => { let i = 0; const appels = []; return { appels, fn: async () => { appels.push(i); return { status: statuts[Math.min(i++, statuts.length - 1)] }; } }; };

  test('un GET en 502 puis 200 aboutit ; un 404 ne se rejoue pas ; un 503 qui dure est rendu tel quel', async () => {
    const a = reponses([502, 200]);
    assert.equal((await reessai.lectureRejouee('GET', a.fn)).status, 200);
    assert.equal(a.appels.length, 2);
    const b = reponses([404]);
    assert.equal((await reessai.lectureRejouee('GET', b.fn)).status, 404);
    assert.equal(b.appels.length, 1);
    const c = reponses([503]);
    assert.equal((await reessai.lectureRejouee(undefined, c.fn)).status, 503, 'sans méthode, c’est un GET');
    assert.equal(c.appels.length, 3);
  });

  test('un POST, un PUT ne sont jamais rejoués', async () => {
    for (const m of ['POST', 'PUT', 'DELETE']) {
      const r = reponses([503, 200]);
      assert.equal((await reessai.lectureRejouee(m, r.fn)).status, 503);
      assert.equal(r.appels.length, 1, m);
    }
  });

  test('une connexion coupée sur un GET est rejouée, à travers le vrai client GitLab', async () => {
    let n = 0;
    const s = http.createServer((req, res) => {
      n += 1;
      if (n === 1) { req.socket.destroy(); return; }
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"username":"moi","name":"Moi"}');
    });
    await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
    try {
      const gitlab = require('../src/forge/gitlab');
      const r = await gitlab.currentUser({ gitlab_url: `http://127.0.0.1:${s.address().port}`, access_token: 'x' });
      assert.deepEqual(r, { username: 'moi', name: 'Moi' });
      assert.equal(n, 2);
    } finally { await new Promise((ok) => s.close(ok)); }
  });
});
