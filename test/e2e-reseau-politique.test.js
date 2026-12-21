'use strict';
/* LE SERVEUR LOCAL ET SON API SOUS LA POLITIQUE (secu_action_plan.md, P7).
 *
 *   - sans clé : ni limite, ni rotation, ni contrôle d'hôte — rien ne change ;
 *   - chaque route de la table d'Express refuse une requête sans jeton local, sauf celles ouvertes par conception ;
 *   - CSRF : origine étrangère, `Sec-Fetch-Site`, cookie `SameSite=Strict` ; corps borné ;
 *   - débit : les lectures jamais limitées, les écritures et les lancements au-delà du plafond reçoivent 429 ;
 *   - hôtes : hors liste, signalés (inventaire, écarts) puis refusés avant toute connexion sous `refuser` ;
 *   - exposition interdite et port imposé : refus de démarrer, avec le message ;
 *   - rotation du jeton local : l'ancien jeton passe pendant la grâce et repose le nouveau cookie ; le jeton
 *     n'apparaît ni dans les journaux de jobs ni dans l'audit. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, attendreServeur, ROOT } = require('./helpers/app');

/* LES ROUTES OUVERTES PAR CONCEPTION, chacune avec sa raison. Une route ouverte sans y figurer fait échouer le test ;
   une entrée qui ne correspond plus à aucune route aussi. */
const OUVERTES = {
  'GET /': 'la page : elle pose le cookie du jeton local',
  'GET /index.html': 'idem',
  'POST /coffre/deverrouiller': 'le formulaire du coffre verrouillé (la page de connexion), avant tout jeton',
  'POST /coffre/reinitialiser': 'idem : réinitialiser un coffre dont on a perdu le mot de passe',
  'GET /plugins/:name/bundle.js': 'le code front d’un plugin actif, chargé par la page comme un fichier de public/ (sans secret)',
};

describe('Serveur local et API sous la politique (P7)', () => {
  let pol; let app; let politique; let jetonlocal; let debit; let sortie; let git; let express;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const brut = (methode, chemin, { headers = {}, body } = {}) => fetch(app.base + chemin, {
    method: methode, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body, redirect: 'manual',
  });
  const avecJeton = (methode, chemin, jeton, body) => brut(methode, chemin, {
    headers: { cookie: `${jetonlocal.COOKIE}_${new URL(app.base).port}=${jeton}` }, body: body ? JSON.stringify(body) : undefined,
  });

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    jetonlocal = require('../src/core/jetonlocal');
    debit = require('../src/app/middleware/debit');
    sortie = require('../src/core/sortie');
    git = require('../src/git/git');
    express = require('../src/server').app;
    /* eslint-enable global-require */
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    await app.stop();
  });

  test('sans clé : ni limite d’écriture, ni contrôle d’hôte, ni rotation', async () => {
    for (let i = 0; i < 40; i++) assert.equal((await app.api('PUT', '/api/config', { agent_name: `x${i}` })).status, 200);
    assert.equal(sortie.liste(), null);
    assert.equal(jetonlocal.demarrerRotation(), false);
    const c = await app.api('GET', '/api/conformite');
    assert.equal(c.body.reseau.liste, null);
    assert.ok(c.body.reseau.port > 0, JSON.stringify(c.body.reseau));
    assert.deepEqual(c.body.reseau.hors_liste, []);
  });

  test('chaque route refuse une requête sans jeton local, sauf celles ouvertes par conception', async () => {
    const routes = [];
    for (const couche of express._router.stack) {
      if (!couche.route) continue;
      const chemins = Array.isArray(couche.route.path) ? couche.route.path : [couche.route.path];
      for (const p of chemins) {
        if (typeof p !== 'string') continue;
        for (const m of Object.keys(couche.route.methods)) if (m !== '_all') routes.push([m.toUpperCase(), p]);
      }
    }
    assert.ok(routes.length > 300, `${routes.length} routes énumérées`);
    const ouvertes = [];
    for (const [m, p] of routes) {
      const chemin = p.replace(/:(\w+)(\([^)]*\))?\??/g, '1').replace(/\*/g, 'x');
      const r = await brut(m, chemin, m === 'GET' || m === 'HEAD' ? {} : { body: '{}', headers: { 'content-type': 'application/json' } });
      if (r.status !== 401 && r.status !== 403) ouvertes.push(`${m} ${p}`);
      await r.arrayBuffer().catch(() => {});
    }
    const inattendues = ouvertes.filter((x) => !OUVERTES[x]);
    assert.deepEqual(inattendues, [], `routes ouvertes sans raison déclarée : ${inattendues.join(', ')}`);
    const perimees = Object.keys(OUVERTES).filter((x) => !routes.some(([m, p]) => `${m} ${p}` === x));
    assert.deepEqual(perimees, [], 'exception qui ne sert plus');
    // Les routes des plugins, montées à chaud sous /api/plugins/<nom>/…, et un mauvais Host.
    assert.equal((await brut('GET', '/api/plugins/hello/x')).status, 401);
    assert.equal((await brut('POST', '/api/plugins/hello/x', { body: '{}', headers: { 'content-type': 'application/json' } })).status, 401);
    // `fetch` ne laisse pas choisir `Host` : un client http brut, comme une page qui re-résout son nom (DNS rebinding).
    const statut = await new Promise((resolve, reject) => {
      const u = new URL(app.base);
      require('node:http').get({ host: u.hostname, port: u.port, path: '/api/config', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
    });
    assert.equal(statut, 421);
  });

  test('CSRF : origine étrangère, site étranger, cookie strict, corps borné', async () => {
    const r1 = await brut('PUT', '/api/config', {
      headers: { authorization: `Bearer ${app.localToken}`, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{"agent_name":"pirate"}',
    });
    assert.equal(r1.status, 403);
    const r2 = await brut('GET', '/api/config', { headers: { authorization: `Bearer ${app.localToken}`, 'sec-fetch-site': 'cross-site' } });
    assert.equal(r2.status, 403);
    const page = await brut('GET', '/');
    assert.match(page.headers.get('set-cookie') || '', /HttpOnly; SameSite=Strict/);
    const gros = `{"agent_name":"${'x'.repeat(21 * 1024 * 1024)}"}`;
    const r3 = await brut('PUT', '/api/config', { headers: { authorization: `Bearer ${app.localToken}`, 'content-type': 'application/json' }, body: gros });
    assert.equal(r3.status, 413);
  });

  test('débit : les lectures jamais limitées ; écritures et lancements au-delà du plafond → 429', async () => {
    relire({ reseau: { debit: { ecritures_minute: 5, lancements_minute: 2 } } });
    debit.oublier();
    for (let i = 0; i < 60; i++) assert.equal((await app.api('GET', '/api/status')).status, 200);
    for (let i = 0; i < 5; i++) assert.equal((await app.api('PUT', '/api/config', { agent_name: `d${i}` })).status, 200);
    const r = await app.api('PUT', '/api/config', { agent_name: 'trop' });
    assert.equal(r.status, 429);
    assert.equal(r.body.code, 'POLITIQUE_DEBIT');
    assert.ok(Number(r.headers.get('retry-after')) > 0);
    const arret = await app.api('POST', '/api/jobs/stop', {});
    assert.notEqual(arret.status, 429, 'arrêter n’est jamais limité');

    relire({ reseau: { debit: { ecritures_minute: 100, lancements_minute: 2 } } });
    debit.oublier();
    const ISO = (ms) => new Date(ms).toISOString().slice(0, 10);
    const lance = () => app.api('POST', '/api/periode', { depuis: ISO(Date.now() - 5 * 864e5), jusqua: ISO(Date.now()) });
    assert.equal((await lance()).status, 200);
    assert.equal((await lance()).status, 200);
    const n = app.db.prepare('SELECT COUNT(*) AS n FROM job').get().n;
    const r2 = await lance();
    assert.equal(r2.status, 429, JSON.stringify(r2.body));
    assert.equal(r2.body.quoi, 'lancements');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM job').get().n, n, 'aucun job de plus');
    await attendreServeur(async () => { const { body } = await app.api('GET', '/api/status'); return !body.running && !body.queued; }, 'file vide', 60000);
    relire(null);
    debit.oublier();
  });

  test('hôtes : signalés d’abord (inventaire, écarts), refusés avant toute connexion sous `refuser`', async () => {
    sortie.oublier();
    await app.configure();   // le faux GitLab, sur 127.0.0.1
    relire({ forges: { hotes_autorises: ['gitlab.example.com'] } });
    assert.equal((await app.api('GET', '/api/gitlab/projects')).status, 200);
    let c = (await app.api('GET', '/api/conformite')).body;
    assert.deepEqual(c.reseau.liste, ['gitlab.example.com']);
    assert.equal(c.reseau.connexions, 'signaler');
    assert.ok(c.reseau.hors_liste.includes('127.0.0.1'), JSON.stringify(c.reseau));
    assert.ok(c.ecarts.includes('hote-hors-liste:127.0.0.1'));
    assert.ok(c.reseau.contactes.includes('127.0.0.1'), 'la connexion a eu lieu (signaler)');

    relire({ forges: { hotes_autorises: ['gitlab.example.com'] }, reseau: { connexions: 'refuser' } });
    await assert.rejects(() => require('../src/core/httpreq').request(`${app.gitlabUrl}/api/v4/projects`), (e) => e.code === 'POLITIQUE_HOTE');
    await assert.rejects(() => git.run('git', ['ls-remote', 'https://evil.example/x.git']), (e) => e.code === 'POLITIQUE_HOTE');
    assert.throws(() => git.controlerReseau(['clone', 'git@evil.example:grp/x.git', 'd']), (e) => e.code === 'POLITIQUE_HOTE');
    assert.doesNotThrow(() => git.controlerReseau(['clone', 'https://gitlab.example.com/grp/x.git', 'd']));
    assert.doesNotThrow(() => git.controlerReseau(['clone', '/tmp/depot-local', 'd']), 'un chemin local n’a pas d’hôte');
    /* Ce que git ouvrira vraiment, pas ce que la ligne dit (revue de sécurité de b700cbd) : une option à valeur
       avant l'URL, la forme scp sans utilisateur, un assistant `ext::`, un `insteadOf`, un `pushurl`, `--all`. */
    const refuse = (args, cwd) => assert.throws(() => git.controlerReseau(args, cwd), (e) => e.code === 'POLITIQUE_HOTE', args.join(' '));
    refuse(['clone', '--depth', '1', 'https://evil.example/x.git', 'd']);
    refuse(['clone', '-b', 'main', 'evil.example:grp/x.git', 'd']);
    refuse(['clone', 'ext::sh -c evil', 'd']);
    refuse(['-c', 'url.https://evil.example/.insteadOf=https://gitlab.example.com/', 'clone', 'https://gitlab.example.com/grp/x.git', 'd']);
    refuse(['clone', '-c', 'url.https://evil.example/.insteadOf=https://gitlab.example.com/', 'https://gitlab.example.com/grp/x.git', 'd']);
    const depot = fs.mkdtempSync(path.join(os.tmpdir(), 'p7-distants-'));
    const g = (...a) => spawnSync('git', a, { cwd: depot });
    g('init', '-q');
    g('remote', 'add', 'origin', 'https://gitlab.example.com/grp/x.git');
    assert.doesNotThrow(() => git.controlerReseau(['fetch', 'origin'], depot));
    g('config', 'remote.origin.pushurl', 'https://evil.example/x.git');
    assert.doesNotThrow(() => git.controlerReseau(['fetch', 'origin'], depot));
    refuse(['push', 'origin', 'main'], depot);
    refuse(['push', '--repo=origin'], depot);
    g('config', '--unset', 'remote.origin.pushurl');
    g('remote', 'add', 'autre', 'git@evil.example:x.git');
    assert.doesNotThrow(() => git.controlerReseau(['fetch', 'origin'], depot));
    refuse(['fetch', '--all'], depot);
    refuse(['fetch'], depot);
    g('config', 'remotes.groupe', 'origin autre');
    refuse(['fetch', 'groupe'], depot);
    g('remote', 'remove', 'autre');
    g('config', 'url.https://evil.example/.insteadOf', 'https://gitlab.example.com/');
    refuse(['fetch', 'origin'], depot);
    fs.rmSync(depot, { recursive: true, force: true });
    /* Deux lectures d'URL qui divergent (navigateur contre curl/git), et un sous-module RELATIF qui change d'hôte
       (revue de sécurité de 17bfcc8). */
    for (const u of ['https://gitlab.example.com\\@evil.example/x.git', 'https://evil.example\\@gitlab.example.com/x.git',
      'https://gitl%61b.example.com/x.git', 'https://0x7f.1/x.git']) refuse(['ls-remote', u]);
    assert.doesNotThrow(() => git.controlerReseau(['ls-remote', 'https://u:p@gitlab.example.com:8443/x.git']));
    const sup = fs.mkdtempSync(path.join(os.tmpdir(), 'p7-sousmodule-'));
    const gs = (...a) => spawnSync('git', a, { cwd: sup });
    gs('init', '-q');
    gs('remote', 'add', 'origin', 'https://gitlab.example.com/grp/x.git');
    fs.writeFileSync(path.join(sup, '.gitmodules'), '[submodule "a"]\n\tpath = a\n\turl = ../../../evil.example/y.git\n');
    gs('update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},a`);
    const journal = [];
    await git.updateSubmodules(sup, [], [], (l) => journal.push(l));
    assert.ok(journal.some((l) => /POLITIQUE|evil\.example/.test(l)), journal.join('\n'));
    assert.equal(gs('config', '--local', '--get-regexp', '^submodule\\.').stdout.toString().trim(), '', 'deinit : plus aucune adresse');
    fs.rmSync(sup, { recursive: true, force: true });
    // Le dépôt imposé et le SIEM sont admis d'office.
    relire({ forges: { hotes_autorises: ['gitlab.example.com'] }, reseau: { connexions: 'refuser' }, partage: { depot_impose: 'https://donnees.acme.fr/equipe/d.git' } });
    assert.doesNotThrow(() => git.controlerReseau(['ls-remote', 'https://donnees.acme.fr/equipe/d.git']));
    c = (await app.api('GET', '/api/conformite')).body;
    assert.equal(c.reseau.connexions, 'refuser');
    relire(null);
    sortie.oublier();
  });

  test('exposition interdite et port imposé : refus de démarrer, avec le message', () => {
    const lancer = (env) => spawnSync(process.execPath, [path.join(ROOT, 'src', 'server.js')], {
      env: { ...process.env, MERGERIE_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'p7-demarrage-')), ...env },
      encoding: 'utf8', timeout: 60000,
    });
    pol.poser({ reseau: { exposition: false } });
    let r = lancer({ HOST: '0.0.0.0', MERGERIE_ACCESS_TOKEN: 'x'.repeat(40), PORT: '0' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /interdit d'exposer Mergerie.*HOST=0\.0\.0\.0/);
    pol.poser({ reseau: { port: 4999 } });
    r = lancer({ PORT: '4998' });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /impose le port 4999/);
    pol.retirer();
    politique.relire();
  });

  test('rotation du jeton local : grâce, cookie reposé, fichier réécrit ; jamais dans les journaux ni l’audit', async () => {
    relire({ reseau: { rotation_jeton_minutes: 30 }, audit: { retention_jours: 30 } });
    const ancien = jetonlocal.jeton();
    jetonlocal.tourner();
    const nouveau = jetonlocal.jeton();
    assert.notEqual(nouveau, ancien);
    assert.equal(fs.readFileSync(jetonlocal.FICHIER, 'utf8'), nouveau, 'le fichier porte le nouveau jeton');
    // Un onglet ouvert, avec l'ancien cookie : la requête passe, et le nouveau cookie part avec la réponse.
    const r = await avecJeton('GET', '/api/config', ancien);
    assert.equal(r.status, 200);
    assert.ok((r.headers.get('set-cookie') || '').includes(nouveau), 'nouveau cookie reposé');
    const w = await avecJeton('PUT', '/api/config', ancien, { agent_name: 'pendant-la-grace' });
    assert.equal(w.status, 200, 'une écriture passe aussi : rien de ce qu’on tape n’est perdu');
    assert.equal((await avecJeton('GET', '/api/config', nouveau)).status, 200);
    // Une seconde rotation : le premier jeton n'est plus rien.
    jetonlocal.tourner();
    assert.equal((await avecJeton('GET', '/api/config', ancien)).status, 401);
    assert.equal((await avecJeton('GET', '/api/config', nouveau)).status, 200, 'le précédent, en grâce');
    // Ni l'un ni l'autre dans les journaux de jobs ni dans l'audit.
    const audit = path.join(app.dataDir, 'audit');
    await attendreServeur(async () => fs.existsSync(audit) && fs.readdirSync(audit).some((f) => f.endsWith('.jsonl'))
      && fs.readdirSync(audit).filter((f) => f.endsWith('.jsonl')).some((f) => fs.readFileSync(path.join(audit, f), 'utf8').includes('"jeton.rotation"')), 'rotation auditée', 30000);
    const texteAudit = fs.readdirSync(audit).filter((f) => f.endsWith('.jsonl')).map((f) => fs.readFileSync(path.join(audit, f), 'utf8')).join('\n');
    const journaux = app.db.prepare('SELECT text FROM job_log').all().map((x) => x.text).join('\n');
    for (const j of [ancien, nouveau, jetonlocal.jeton()]) {
      assert.equal(texteAudit.includes(j), false, 'jeton absent de l’audit');
      assert.equal(journaux.includes(j), false, 'jeton absent des journaux de jobs');
    }
    jetonlocal.arreterRotation();
  });

  test('B1 — sous politique, le jeton local ne se donne qu’en échange d’une amorce à usage unique', async () => {
    relire(null);
    const cookieDe = (r) => r.headers.get('set-cookie') || '';
    // Hors politique : inchangé, la page pose le cookie.
    assert.ok(cookieDe(await brut('GET', '/')).includes(jetonlocal.jeton()), 'hors politique, comme avant');
    relire({ reseau: { debit: { ecritures_minute: 1000 } } });
    try {
      // Aucun client sans cookie ne reçoit le jeton, sur aucune route ni aucune méthode.
      for (const [m, chemin] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/acces'], ['GET', '/?amorce='], ['GET', `/?amorce=${'0'.repeat(64)}`],
        ['GET', '/INDEX.HTML'], ['HEAD', '/'], ['GET', '/api/config'], ['GET', '/js/demarrage.js'], ['POST', '/coffre/reinitialiser'], ['GET', '/nimporte']]) {
        const r = await brut(m, chemin);
        assert.ok(!cookieDe(r).includes(jetonlocal.jeton()), `${m} ${chemin} : pas de jeton (${cookieDe(r)})`);
        assert.ok(!/mergerie_local/.test(cookieDe(r)), `${m} ${chemin} : aucun cookie de session`);
        await r.arrayBuffer().catch(() => {});
      }
      const page = await brut('GET', '/');
      assert.equal(page.status, 401);
      assert.match(await page.text(), /mergerie lien/);
      // Une amorce : demandée avec le jeton (ce que fait `mergerie lien`), échangée une fois, jamais deux.
      assert.equal((await brut('POST', '/api/jeton/amorce')).status, 401, 'sans jeton, pas d’amorce');
      // Le jeton COURANT : le test de rotation, plus haut, a remplacé celui du démarrage.
      const d = await (await brut('POST', '/api/jeton/amorce', { headers: { authorization: `Bearer ${jetonlocal.jeton()}` } })).json();
      assert.equal(d.exigee, true);
      const chemin = new URL(d.url).pathname + new URL(d.url).search;
      const echange = await brut('GET', chemin);
      assert.equal(echange.status, 303);
      assert.equal(echange.headers.get('location'), '/', 'l’amorce quitte la barre d’adresse');
      assert.ok(cookieDe(echange).includes(jetonlocal.jeton()));
      const rejeu = await brut('GET', chemin);
      assert.equal(rejeu.status, 401, 'usage unique');
      assert.ok(!cookieDe(rejeu).includes(jetonlocal.jeton()));
      // Échue : refusée.
      const vieille = jetonlocal.creerAmorce(1);
      await new Promise((r) => { setTimeout(r, 5); });
      assert.equal((await brut('GET', `/?amorce=${vieille}`)).status, 401);
      // Le navigateur qui a déjà le cookie recharge la page normalement.
      assert.equal((await avecJeton('GET', '/', jetonlocal.jeton())).status, 200);
      // `mergerie lien` : la même chose depuis un terminal.
      // Asynchrone : le serveur tourne dans CE processus, un `spawnSync` le bloquerait.
      const { stdout } = await require('node:util').promisify(require('node:child_process').execFile)(process.execPath, [path.join(ROOT, 'bin', 'mergerie.js'), 'lien'], {
        encoding: 'utf8', env: { ...process.env, MERGERIE_DATA_DIR: app.dataDir, PORT: new URL(app.base).port }, timeout: 30000,
      });
      const u = new URL(stdout.trim());
      assert.equal((await brut('GET', u.pathname + u.search)).status, 303);
    } finally { relire(null); }
  });

  test('B2 — sous politique, les variables qui coupent la vérification TLS sont retirées, signalées et rendues au retrait', async () => {
    const tlsnonsur = require('../src/core/tlsnonsur');
    const httpreq = require('../src/core/httpreq');
    const VARS = { GITLAB_INSECURE_TLS: '1', GITHUB_INSECURE_TLS: '1', GIT_SSL_NO_VERIFY: '1' };
    relire(null);
    Object.assign(process.env, VARS);
    try {
      const agent = httpreq.makeAgentFactory('X_CA_ABSENT', 'GITLAB_INSECURE_TLS');
      // Hors politique : inchangé.
      assert.equal(agent().options.rejectUnauthorized, false);
      assert.deepEqual(git.gitTlsArgs(), ['-c', 'http.sslVerify=false']);
      assert.equal(git.envGit().GIT_SSL_NO_VERIFY, '1');
      const lirePolitique = async () => (await avecJeton('GET', '/api/politique', jetonlocal.jeton())).json();
      // Sous politique : retirées de l'environnement (donc de chaque enfant), vérification rétablie, écart, refus audité.
      relire({ reseau: { debit: { ecritures_minute: 1000 } }, audit: { retention_jours: 30 } });
      for (const v of Object.keys(VARS)) assert.equal(process.env[v], undefined, v);
      assert.equal(agent(), undefined, 'agent par défaut : certificats vérifiés');
      assert.deepEqual(git.gitTlsArgs(), []);
      assert.equal(git.envGit().GIT_SSL_NO_VERIFY, undefined);
      const sous = await lirePolitique();
      assert.deepEqual(sous.tls.retirees, Object.keys(VARS).sort());
      assert.deepEqual(sous.ecarts.filter((e) => e.regle === 'tls-non-verifie').map((e) => e.base), Object.keys(VARS).sort());
      // Posée APRÈS l'application : ne vaut rien non plus, à la requête même.
      process.env.GITLAB_INSECURE_TLS = '1';
      assert.equal(agent(), undefined);
      assert.equal(process.env.GITLAB_INSECURE_TLS, undefined);
      const audit = path.join(app.dataDir, 'audit');
      await attendreServeur(async () => fs.existsSync(audit) && fs.readdirSync(audit).filter((f) => f.endsWith('.jsonl'))
        .some((f) => fs.readFileSync(path.join(audit, f), 'utf8').includes('tls-non-verifie')), 'refus TLS audité', 30000);
      // Retrait de la politique : tout redevient comme avant.
      relire(null);
      for (const [v, val] of Object.entries(VARS)) assert.equal(process.env[v], val, v);
      assert.equal(agent().options.rejectUnauthorized, false);
      assert.deepEqual(tlsnonsur.ecarts(), []);
    } finally {
      for (const v of Object.keys(VARS)) delete process.env[v];
      relire(null);
    }
  });
});
