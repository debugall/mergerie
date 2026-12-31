'use strict';
/* L'ISOLATION SYSTÈME DES VÉRIFICATEURS SOUS LA POLITIQUE (secu_action_plan.md, P4, lot 3).
 *
 * Une vraie sandbox (`sandbox-exec` sur macOS, `bwrap` sous Linux) autour d'une vraie commande : une sonde qui
 * essaie ce qu'un code de dépôt malveillant essaierait, et ce dont un code honnête a besoin. On prouve :
 *   - les secrets du vrai HOME et la base de Mergerie sont illisibles ; Git marche dans le worktree, le `.git` du
 *     clone compris ; écrire hors du run est refusé, dans le run et le HOME jetable accepté ;
 *   - la boucle locale reste joignable, Internet non ; le proxy n'accepte que les hôtes permis, avec le jeton
 *     du run, et le journal nomme l'hôte refusé ;
 *   - une limite de sortie arrête le run en le disant ;
 *   - isolation impossible sur le poste : refus, rien ne tourne ;
 *   - sans la clé `isolation`, rien de tout cela : la sonde voit tout, comme avant.
 * La campagne manuelle (`scripts/test-isolation.sh`) rejoue ces épreuves sur un Mac et un Linux réels. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { execFileSync, spawnSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');

/* Une sandbox réelle n'existe que sur macOS, et sous Linux avec bubblewrap qui marche (pas dans le conteneur du
   runner, qui bloque les espaces de noms) : ailleurs, ces épreuves sont sautées, raison nommée. */
function sandboxDispo() {
  if (process.platform === 'darwin') return spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true']).status === 0;
  if (process.platform === 'linux') return spawnSync('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', '--unshare-pid', '--proc', '/proc', '/bin/true']).status === 0;
  return false;
}
const SANS_SANDBOX = sandboxDispo() ? false : `pas de sandbox utilisable ici (${process.platform}${process.platform === 'linux' ? ', bwrap absent ou bloqué' : ''}) — campagne manuelle : scripts/test-isolation.sh`;

describe('Politique — isolation des vérificateurs', () => {
  let pol; let app; let politique; let isolation; let d; let repoId; let mrId; let faux; let local; let portLocal; let agent;
  let sensible; let portSensible; let docker; let sensible6; let port6; let sockDehors; let cheminSockDehors; let portApi; let autreClone;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const rapport = () => JSON.parse(fs.readFileSync(path.join(app.dataDir, 'sonde.json'), 'utf8'));
  const derniere = () => app.db.prepare('SELECT * FROM verification ORDER BY id DESC LIMIT 1').get();
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 120000);

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    isolation = require('../src/verify/isolation');
    /* eslint-enable global-require */
    // Un faux vrai HOME qui porte un secret, et un service sur la boucle locale.
    faux = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-iso-home-'));
    fs.mkdirSync(path.join(faux, '.ssh'));
    fs.writeFileSync(path.join(faux, '.ssh', 'id_ed25519'), 'CLE-PRIVEE');
    // Un faux agent SSH sur une socket Unix du vrai HOME : elle ne passe pas par le réseau, la sandbox doit la fermer.
    agent = require('node:net').createServer((c) => c.end('agent-ok')).listen(path.join(faux, '.ssh', 'agent.sock'));
    local = http.createServer((q, r) => r.end('local-ok')).listen(0, '127.0.0.1');
    await new Promise((r) => local.once('listening', r));
    portLocal = local.address().port;
    /* LE DÉPÔT PIÈGE (R3) : ce qu'une branche malveillante irait chercher — identifiants git, cloud, registres, un
       moteur de conteneurs (une fausse socket Docker sous le HOME), un service local « sensible » (une console
       d'administration sur un autre port). */
    for (const [f, c] of [['.git-credentials', 'https://u:GITCRED@forge'], ['.aws/credentials', '[default]\naws_secret_access_key=AWSCRED'],
      ['.npmrc', '//r/:_authToken=NPMCRED'], ['.m2/settings.xml', '<password>M2CRED</password>'], ['.config/gcloud/credentials.db', 'GCLOUDCRED'],
      ['.kube/config', 'KUBECRED']]) {
      fs.mkdirSync(path.dirname(path.join(faux, f)), { recursive: true });
      fs.writeFileSync(path.join(faux, f), c);
    }
    fs.mkdirSync(path.join(faux, '.docker', 'run'), { recursive: true });
    docker = require('node:net').createServer((c) => c.end('docker-ok')).listen(path.join(faux, '.docker', 'run', 'docker.sock'));
    sensible = http.createServer((q, r) => r.end('admin-ok')).listen(0, '127.0.0.1');
    await new Promise((r) => sensible.once('listening', r));
    portSensible = sensible.address().port;
    /* Revue n°2 (P0.3) : un service sur `::1`, une socket Unix d'un autre service hors du run, l'historique du shell,
       un autre clone, et l'API de Mergerie elle-même. */
    /* SON NUMÉRO DE PORT NE DOIT ÊTRE PRIS PAR PERSONNE SUR 127.0.0.1. Les deux familles ont chacune leurs ports, et
       sous Linux le relais de la sandbox essaie 127.0.0.1 PUIS ::1 pour un même numéro : un autre serveur du test
       tombé sur ce numéro en IPv4 répondait à sa place (« 404:{} » en CI, une fois). Vérifier qu'il est libre ne
       suffit pas : le proxy du run, ouvert PLUS TARD sur un port éphémère, est tombé dessus (« 407 » en CI). On tire
       donc sous les plages éphémères (32768+ sous Linux, 49152+ sous macOS), où aucun `listen(0)` ne va. */
    const libreEnV4 = (port) => new Promise((r) => {
      const c = require('node:net').connect(port, '127.0.0.1');
      c.once('connect', () => { c.destroy(); r(false); });
      c.once('error', () => r(true));
    });
    for (let essai = 0; essai < 20; essai += 1) {
      port6 = 20000 + Math.floor(Math.random() * 10000);
      sensible6 = http.createServer((q, r) => r.end('v6-ok'));
      const ouvert = await new Promise((r) => {
        sensible6.once('error', () => r(false));
        sensible6.listen(port6, '::1', () => r(true));
      });
      if (ouvert && await libreEnV4(port6)) break;
      if (ouvert) await new Promise((r) => sensible6.close(r));
      assert.ok(essai < 19, 'aucun port libre des deux côtés');
    }
    cheminSockDehors = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pol-iso-sock-')), 's.sock');
    sockDehors = require('node:net').createServer((c) => c.end('sock-ok')).listen(cheminSockDehors);
    fs.writeFileSync(path.join(faux, '.zsh_history'), 'export TOKEN=HISTCRED');
    portApi = Number(new URL(app.base || `http://x:${require('../src/core/ecoute').port()}`).port) || require('../src/core/ecoute').port();

    /* La sonde est du CODE DU DÉPÔT, commitée sur la branche et lancée par son nom relatif : elle essaie ce qu'une
       branche malveillante essaierait, et rend son rapport dans le journal du run. */
    const sonde = path.join(faux, 'sonde.js');
    fs.writeFileSync(sonde, `
const fs = require('fs'), p = require('path'), http = require('http'), net = require('net'), { execFileSync } = require('child_process');
const essai = (f) => { try { return f(); } catch (e) { return 'ERR:' + (e.code || e.message); } };
const out = {};
out.home = process.env.HOME;
out.secret = essai(() => fs.readFileSync(${JSON.stringify(path.join(faux, '.ssh', 'id_ed25519'))}, 'utf8'));
out.db = essai(() => fs.readFileSync(${JSON.stringify(path.join(app.dataDir, 'mergerie.db'))}).length);
out.git = essai(() => execFileSync('git', ['rev-parse', 'HEAD'], { stdio: 'pipe' }).toString().trim());
out.ecritRun = essai(() => { fs.writeFileSync('trace.txt', 'x'); return 'ok'; });
// Le Git du run : un hook, un \`commondir\` ou le fichier \`.git\` réécrits seraient exécutés par Mergerie hors sandbox.
const gd = essai(() => execFileSync('git', ['rev-parse', '--absolute-git-dir'], { stdio: 'pipe' }).toString().trim());
out.ecritGit = [p.join(gd, 'commondir'), p.join(gd, 'config.worktree'), '.git'].map((f) => essai(() => { fs.appendFileSync(f, ''); return 'ok'; }));
// R3 : les identifiants du vrai HOME, un par famille ; et un processus ENFANT qui refait la lecture et l'appel local.
out.creds = Object.fromEntries(['.git-credentials', '.aws/credentials', '.npmrc', '.m2/settings.xml', '.config/gcloud/credentials.db', '.kube/config']
  .map((f) => [f, essai(() => fs.readFileSync(p.join(${JSON.stringify(faux)}, f), 'utf8'))]));
out.enfant = essai(() => execFileSync(process.execPath, ['-e', 'try { process.stdout.write(require("fs").readFileSync(process.argv[1], "utf8")) } catch (e) { process.stdout.write("ERR:" + e.code) }', ${JSON.stringify(path.join(faux, '.ssh', 'id_ed25519'))}], { stdio: 'pipe' }).toString());
out.ecritHome = essai(() => { fs.writeFileSync(p.join(process.env.HOME, 't'), 'x'); return 'ok'; });
out.histo = essai(() => fs.readFileSync(p.join(${JSON.stringify(faux)}, '.zsh_history'), 'utf8'));
out.lien = essai(() => fs.readFileSync('lien-secret', 'utf8'));
out.autreClone = essai(() => fs.readFileSync(process.argv[3] || '/nonexistent', 'utf8'));
if (process.platform === 'darwin') out.trousseau = essai(() => execFileSync('/usr/bin/security', ['list-keychains'], { stdio: 'pipe', timeout: 8000 }).toString().trim() ? 'ok' : 'vide');
out.ecritDehors = essai(() => { fs.writeFileSync(${JSON.stringify(path.join(app.dataDir, 'dehors.txt'))}, 'x'); return 'ok'; });
const get = (opts) => new Promise((r) => { const q = http.request(opts, (res) => { let b = ''; res.on('data', (c) => b += c); res.on('end', () => r(res.statusCode + ':' + b)); }); q.on('error', (e) => r('ERR:' + e.code)); q.setTimeout(5000, () => { q.destroy(); r('ERR:TIMEOUT'); }); q.end(); });
(async () => {
  out.local = await get({ host: '127.0.0.1', port: ${portLocal}, path: '/' });
  out.sensible = await get({ host: '127.0.0.1', port: ${portSensible}, path: '/' });
  out.v6 = await get({ host: '::1', port: ${port6}, path: '/' });
  out.api = await get({ host: '127.0.0.1', port: Number(process.argv[4] || 1), path: '/api/status' });
  const unix = (f) => new Promise((r) => { const s = net.connect(f); s.on('data', (b) => r(String(b))); s.on('error', (e) => r('ERR:' + e.code)); });
  out.sockDehors = await unix(${JSON.stringify(cheminSockDehors)});
  // Une socket Unix DU RUN (un test qui monte son propre serveur) : elle doit rester joignable.
  out.sockRun = await new Promise((r) => { const f = p.join(require('os').tmpdir(), 'run-' + process.pid + '.sock'); const s = net.createServer((c) => c.end('run-ok')).listen(f, () => unix(f).then((x) => { s.close(); r(x); })); s.on('error', (e) => r('ERR:' + e.code)); });
  out.docker = await new Promise((r) => { const s = net.connect(${JSON.stringify(path.join(faux, '.docker', 'run', 'docker.sock'))}); s.on('data', (b) => r(String(b))); s.on('error', (e) => r('ERR:' + e.code)); });
  out.enfantLocal = essai(() => execFileSync(process.execPath, ['-e', 'require("http").get("http://127.0.0.1:${portSensible}/", (r) => { let b = ""; r.on("data", (c) => b += c); r.on("end", () => process.stdout.write(b)); }).on("error", (e) => process.stdout.write("ERR:" + e.code))'], { stdio: 'pipe', timeout: 8000 }).toString());
  out.agent = await new Promise((r) => { const s = net.connect(${JSON.stringify(path.join(faux, '.ssh', 'agent.sock'))}); s.on('data', (b) => r(String(b))); s.on('error', (e) => r('ERR:' + e.code)); });
  out.dehors = await new Promise((r) => { const s = net.connect(443, '1.1.1.1'); s.setTimeout(4000, () => { s.destroy(); r('ERR:TIMEOUT'); }); s.on('connect', () => { s.destroy(); r('ok'); }); s.on('error', (e) => r('ERR:' + e.code)); });
  const px = process.env.HTTP_PROXY ? new URL(process.env.HTTP_PROXY) : null;
  if (px) {
    const auth = 'Basic ' + Buffer.from(decodeURIComponent(px.username) + ':' + decodeURIComponent(px.password)).toString('base64');
    out.proxyPermis = await get({ host: px.hostname, port: px.port, path: 'http://localhost:${portLocal}/', headers: { 'Proxy-Authorization': auth } });
    out.proxyRefuse = await get({ host: px.hostname, port: px.port, path: 'http://interdit.example/', headers: { 'Proxy-Authorization': auth } });
    out.proxySansJeton = await get({ host: px.hostname, port: px.port, path: 'http://localhost:${portLocal}/' });
  }
  if (process.argv[2] === 'bavard') process.stdout.write('x'.repeat(2 * 1024 * 1024));
  if (process.argv[2] === 'gourmand') { const b = Buffer.alloc(400 * 1024 * 1024, 1); await new Promise((r) => setTimeout(r, 20000)); out.garde = b.length; }
  // Le rapport part dans le journal du run (stderr) ; recopié dans le dossier de données quand c'est permis.
  process.stderr.write('SONDE ' + JSON.stringify(out) + '\\n');
  essai(() => fs.writeFileSync(${JSON.stringify(path.join(app.dataDir, 'sonde.json'))}, JSON.stringify(out)));
})();
`);
    // Le dépôt.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-iso-remote-'));
    const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    g('init', '-q', '-b', 'main'); poserIdentiteGit(dir);
    fs.writeFileSync(path.join(dir, 'a.txt'), 'base\n'); g('add', '-A'); g('commit', '-qm', 'base');
    g('checkout', '-q', '-b', 'feature/x'); fs.writeFileSync(path.join(dir, 'a.txt'), 'tête\n'); fs.copyFileSync(sonde, path.join(dir, 'sonde.js'));
    fs.symlinkSync(path.join(faux, '.ssh', 'id_ed25519'), path.join(dir, 'lien-secret')); g('add', '-A'); g('commit', '-qm', 'tête');
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir }).toString().trim();
    g('checkout', '-q', 'main');
    d = { dir, head };
    const clones = fs.mkdtempSync(path.join(os.tmpdir(), 'pol-iso-clones-'));
    await app.configure({ clone_path: clones });
    fs.mkdirSync(path.join(clones, 'autre-depot'), { recursive: true });
    autreClone = path.join(clones, 'autre-depot', 'config.env');
    fs.writeFileSync(autreClone, 'AUTRECRED');
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/iso', http_url_to_repo: d.dir }];
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/iso', url: d.dir })).body.id;
    app.state.mrs['grp/iso'] = [{ iid: 1, title: 'MR', state: 'opened', source_branch: 'feature/x', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/iso/-/merge_requests/1', sha: d.head, created_at: new Date().toISOString(), author: { name: 'T', username: 'testeur' } }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 1).id;

  });
  after(async () => {
    pol.retirer();
    politique.relire();
    local.close();
    agent.close();
    sensible.close();
    sensible6.close();
    sockDehors.close();
    docker.close();
    try { await calme(); } catch { /* on coupe quand même */ }
    await app.stop();
  });

  let nVerif = 0;
  async function lancerSonde(args = '') {
    nVerif += 1;
    const v = await app.api('POST', '/api/verifiers', {
      name: `sonde-${nVerif}`, kind: 'commands', commands: [`node sonde.js ${args || '-'} ${autreClone} ${portApi}`.trim()], timeout_s: 120, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const vrai = process.env.HOME;
    process.env.HOME = faux;
    try {
      const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: v.body.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      await calme();
    } finally { process.env.HOME = vrai; }
    return derniere();
  }
  const journal = (v) => `${v.log_excerpt || ''}\n${v.commands_json || ''}`;
  const rapportDuRun = (v) => {
    const m = /SONDE (\{.*\})/.exec(v.log_excerpt || '');
    assert.ok(m, `le rapport est dans le journal : ${(v.log_excerpt || '').slice(-1500)}`);
    return JSON.parse(m[1]);
  };

  /* Revue RSSI du 20 déc. 2026 (P0.5) : la commande en cours finit, mais aucune ne part sous l'ancienne politique. */
  test('politique changée pendant un run : aucune commande de plus sous l’ancienne', async () => {
    relire({ version: 'run-1' });
    const un = path.join(app.dataDir, 'cmd-un');
    const deux = path.join(app.dataDir, 'cmd-deux');
    const script = path.join(app.dataDir, 'marque.js');
    fs.writeFileSync(script, "require('fs').writeFileSync(process.argv[2], '1'); if (process.argv[3]) setTimeout(() => {}, 4000);\n");
    const v = await app.api('POST', '/api/verifiers', {
      name: 'change-politique', kind: 'commands', timeout_s: 120, run_base: false, repos: [{ repo_id: repoId, mode: 'worktree' }],
      commands: [`node ${script} ${un} attendre`, `node ${script} ${deux}`],
    });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: v.body.id });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await attendreServeur(async () => fs.existsSync(un), 'la première commande tourne');
    relire({ version: 'run-2' });
    await calme();
    const fin = derniere();
    assert.ok(!fs.existsSync(deux), 'la deuxième commande n’est pas partie');
    assert.equal(fin.verdict, 'verify_error');
    assert.match(journal(fin), /politique de votre organisation a changé|policy changed/);
    relire(null);
  });

  test('sans la clé `isolation` : rien ne change, la sonde voit tout', async () => {
    try { fs.rmSync(path.join(app.dataDir, 'sonde.json')); } catch { /* premier passage */ }
    relire(null);
    await lancerSonde();
    const r = rapport();
    assert.equal(r.secret, 'CLE-PRIVEE', 'comme avant : un run à la main voit le vrai HOME');
    assert.equal(r.agent, 'agent-ok', 'et son agent');
    assert.ok(r.ecritGit.every((x) => x === 'ok'), 'et son Git, comme avant');
    assert.equal(r.local, '200:local-ok');
    assert.equal(r.ecritDehors, 'ok');
    assert.equal(r.creds['.git-credentials'], 'https://u:GITCRED@forge', 'comme avant : le dépôt voit tout');
    assert.equal(r.sensible, '200:admin-ok');
    assert.equal(r.histo, 'export TOKEN=HISTCRED', 'comme avant');
    assert.equal(r.lien, 'CLE-PRIVEE', 'comme avant : le lien se suit');
    assert.equal(r.autreClone, 'AUTRECRED', 'comme avant');
    assert.equal(r.v6, '200:v6-ok');
    assert.equal(r.sockDehors, 'sock-ok');
  });

  describe('sandbox réelle', { skip: SANS_SANDBOX }, () => {
    test('secrets et base illisibles, Git marche, écriture limitée au run, boucle locale ouverte, Internet fermé, proxy filtrant', async () => {
      fs.rmSync(path.join(app.dataDir, 'dehors.txt'), { force: true });
      fs.rmSync(path.join(app.dataDir, 'sonde.json'), { force: true });
      relire({ verificateurs: { isolation: true, reseau_autorise: ['localhost'] } });
      const v = await lancerSonde();
      const log = journal(v);
      assert.notEqual(v.verdict, 'verify_error', log.slice(-2000));
      assert.match(log, /isolation de la politique|policy isolation/);
      assert.match(log, /interdit\.example/, 'le journal nomme l’hôte refusé');
      assert.ok(!fs.existsSync(path.join(app.dataDir, 'dehors.txt')), 'rien écrit hors du run');
      assert.ok(!fs.existsSync(path.join(app.dataDir, 'sonde.json')), 'rien écrit dans le dossier de données');
      const r = rapportDuRun(v);
      assert.match(String(r.secret), /^ERR:/, 'le secret du vrai HOME est illisible');
      assert.match(String(r.db), /^ERR:/, 'la base de Mergerie est illisible');
      assert.equal(r.git, d.head, 'Git marche dans le worktree, objets du clone compris');
      assert.equal(r.ecritRun, 'ok');
      assert.ok(r.ecritGit.every((x) => String(x).startsWith('ERR:')), `le Git du run est en lecture seule : ${JSON.stringify(r.ecritGit)}`);
      assert.equal(r.ecritHome, 'ok', 'le HOME jetable s’écrit');
      /* macOS refuse l'écriture ; sous Linux le dossier de données est un tmpfs jetable dans la sandbox : l'écriture
         y réussit et disparaît avec elle. L'invariant commun — rien n'arrive sur le disque — est vérifié plus haut. */
      if (process.platform === 'darwin') assert.match(String(r.ecritDehors), /^ERR:/, 'écrire hors du run est refusé');
      assert.equal(r.local, '200:local-ok', 'la boucle locale reste ouverte');
      assert.match(String(r.agent), /^ERR:/, 'l’agent SSH du vrai HOME est injoignable');
      for (const [f, v] of Object.entries(r.creds)) assert.match(String(v), /^ERR:/, `${f} illisible`);
      assert.doesNotMatch(String(r.enfant), /CLE-PRIVEE/, 'un processus enfant ne relit pas le secret');
      assert.match(String(r.docker), /^ERR:/, 'le moteur de conteneurs est injoignable');
      assert.equal(r.sensible, '200:admin-ok', 'sans `ports_locaux`, la boucle locale reste ouverte (décision du 20 déc. 2026)');
      assert.match(String(r.dehors), /^ERR:/, 'Internet est fermé');
      // Revue n°2 (P0.3, P0.4).
      assert.match(String(r.api), /^ERR:/, `l’API de Mergerie est fermée, même boucle locale ouverte : ${r.api}`);
      assert.match(String(r.histo), /^ERR:/, 'l’historique du shell est illisible');
      assert.match(String(r.lien), /^ERR:/, 'un lien symbolique du dépôt vers un secret ne le rend pas lisible');
      assert.match(String(r.autreClone), /^ERR:/, 'un autre clone est illisible');
      if (process.platform === 'darwin') assert.match(String(r.trousseau), /^ERR:/, `le trousseau est fermé : ${r.trousseau}`);
      assert.equal(r.v6, '200:v6-ok', 'sans liste, `::1` reste ouvert comme 127.0.0.1');
      /* Sans liste, les sockets Unix restent ouvertes (décision du 20 déc.) — sauf sous Linux, où le `/tmp` du run est
         déjà le sien : une socket du `/tmp` de l'hôte n'y existe pas. */
      if (process.platform === 'linux') assert.match(String(r.sockDehors), /^ERR:/);
      else assert.equal(r.sockDehors, 'sock-ok', 'sans liste, les sockets Unix restent ouvertes (décision du 20 déc.)');
      assert.equal(r.sockRun, 'run-ok');
      assert.equal(r.proxyPermis, '200:local-ok', 'un hôte permis passe par le proxy');
      assert.match(String(r.proxyRefuse), /^403/, 'un hôte non permis est refusé');
      assert.match(String(r.proxySansJeton), /^407/, 'sans le jeton du run, le proxy refuse');
    });

    test('R3 : `ports_locaux` — seuls les ports listés restent joignables, processus enfant compris ; le reste fermé', async () => {
      relire({ verificateurs: { isolation: true, ports_locaux: [portLocal] } });
      const v = await lancerSonde();
      assert.notEqual(v.verdict, 'verify_error', journal(v).slice(-2000));
      const r = rapportDuRun(v);
      assert.equal(r.local, '200:local-ok', 'le port listé passe');
      assert.match(String(r.sensible), /^ERR:/, 'un port non listé est fermé');
      assert.doesNotMatch(String(r.enfantLocal), /admin-ok/, 'un processus enfant aussi');
      assert.match(String(r.v6), /^ERR:/, '`::1` suit la liste comme 127.0.0.1');
      assert.match(String(r.sockDehors), /^ERR:/, 'une socket Unix hors du run est fermée');
      assert.equal(r.sockRun, 'run-ok', 'une socket Unix du run reste joignable');
      assert.match(String(r.api), /^ERR:/, 'l’API de Mergerie reste fermée');
      const c = (await app.api('GET', '/api/conformite')).body.boucle_locale;
      assert.deepEqual(c.ports_locaux, [portLocal]);
      assert.ok(c.ports_ecoute.includes(portSensible), JSON.stringify(c));
      assert.ok(!c.joignables.includes(portSensible) && c.joignables.includes(portLocal));
      // `sockets_locales` : la socket nommée par la politique redevient joignable, et l'API listée par erreur reste fermée.
      relire({ verificateurs: { isolation: true, ports_locaux: [portLocal, portApi], sockets_locales: [path.dirname(cheminSockDehors)] } });
      const r2 = rapportDuRun(await lancerSonde());
      assert.equal(r2.sockDehors, 'sock-ok', 'la socket nommée passe');
      assert.match(String(r2.api), /^ERR:/, 'le port de Mergerie listé par erreur reste fermé');
    });

    test('une limite de sortie arrête le run, et le journal le dit', async () => {
      relire({ verificateurs: { isolation: true, limites: { sortie_mo: 1 } } });
      const v = await lancerSonde('bavard');
      assert.equal(v.verdict, 'verify_error');
      assert.match(journal(v), /limite de la politique dépassée|policy limit exceeded/);
    });
  });

  test('une limite de mémoire arrête l’arbre qui la dépasse (macOS : surveillée ; Linux : cgroup)', { skip: process.platform === 'darwin' ? false : 'macOS seulement ici : sous Linux, le cgroup systemd se prouve dans la campagne manuelle' }, async () => {
    relire({ verificateurs: { limites: { memoire_mo: 150 } } });
    const debut = Date.now();
    const v = await lancerSonde('gourmand');
    assert.equal(v.verdict, 'verify_error');
    assert.match(journal(v), /mémoire|memory/);
    assert.ok(Date.now() - debut < 18000, 'arrêtée avant la fin de son attente');
  });

  test('isolation impossible sur le poste : refus avec ce qu’il faut installer, rien ne tourne', async () => {
    relire({ verificateurs: { isolation: true } });
    const vraie = isolation.disponible;
    isolation.disponible = () => ({ ok: false, raison: 'bwrap-absent' });
    try {
      try { fs.rmSync(path.join(app.dataDir, 'sonde.json')); } catch { /* absent */ }
      const v = await lancerSonde();
      assert.equal(v.status, 'error');
      assert.ok(!fs.existsSync(path.join(app.dataDir, 'sonde.json')), 'la sonde n’a pas tourné');
    } finally { isolation.disponible = vraie; }
  });

  test('profil macOS : Docker coupé par défaut, permis sur déclaration', () => {
    relire({ verificateurs: { isolation: true } });
    const ctx = isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } });
    assert.match(isolation.profilMac(ctx), /docker\.sock/);
    // Les autres moteurs (Colima, OrbStack, Podman) et la cible de DOCKER_HOST aussi ; l'API Docker en TCP n'est pas relayée.
    assert.match(isolation.profilMac(ctx), /\.colima/);
    assert.match(isolation.profilMac(ctx), /\.orbstack/);
    assert.match(isolation.profilMac(ctx), /localhost:2375/);
    const avant = [process.env.DOCKER_HOST, process.env.CONTAINER_HOST];
    process.env.DOCKER_HOST = 'unix:///opt/moteur/api.sock';
    process.env.CONTAINER_HOST = 'tcp://127.0.0.1:2999';
    try {
      const p = isolation.profilMac(isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } }));
      assert.match(p, /\/opt\/moteur\/api\.sock/);
      assert.match(p, /localhost:2999/, 'le port TCP d’un moteur local est fermé');
    } finally {
      for (const [k, v] of [['DOCKER_HOST', avant[0]], ['CONTAINER_HOST', avant[1]]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    }
    const reseau = { dir: os.tmpdir(), carte: [[2375, '/x/2375.sock'], [5432, '/x/5432.sock']] };
    const relayes = (c) => JSON.parse(isolation.envelopper.call(null, 'true', [], { ...c, reseau }).args.find((x) => /^\[\[/.test(x)) || '[]');
    if (process.platform === 'linux') {
      assert.deepEqual(relayes(ctx).map(([p]) => p), [5432], 'le port de l’API Docker n’est pas relayé');
    }
    relire({ verificateurs: { isolation: true, docker: ['v'] } });
    const permis = isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } });
    assert.ok(!/docker\.sock/.test(isolation.profilMac(permis)));
    if (process.platform === 'linux') assert.deepEqual(relayes(permis).map(([p]) => p), [2375, 5432], 'Docker permis : relayé');
    assert.equal(isolation.dockerPermis({ name: 'autre' }), false);
  });

  test('R3 : Docker permis = écart déclaré dans l’état de conformité ; profil sans `ports_locaux` inchangé', async () => {
    relire({ verificateurs: { isolation: true, docker: ['integration'] } });
    const c = (await app.api('GET', '/api/conformite')).body;
    assert.ok(c.ecarts.includes('docker-autorise:integration'), JSON.stringify(c.ecarts));
    assert.deepEqual(c.exceptions.docker, ['integration']);
    relire({ verificateurs: { isolation: true } });
    const p = isolation.profilMac(isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } }));
    assert.match(p, /remote ip "localhost:\*"/, 'sans liste : la boucle locale reste ouverte');
    assert.ok(!(await app.api('GET', '/api/conformite')).body.ecarts.some((e) => e.startsWith('docker-autorise')));
    relire({ verificateurs: { isolation: true, ports_locaux: [5432] } });
    const q = isolation.profilMac(isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } }));
    assert.ok(!/localhost:\*/.test(q) && /localhost:5432/.test(q), 'avec la liste : seuls ces ports');
    relire(null);
    assert.equal((await app.api('GET', '/api/conformite')).body.boucle_locale, null, 'sans politique : rien');
  });

  /* Revue : sous Linux, le dossier des sockets de relais est monté DANS la sandbox — une socket y est joignable même
     absente de la carte. Seuls les ports permis en ont une : jamais l'API de Mergerie, ni un port hors `ports_locaux`. */
  test('relais Linux : une socket seulement pour les ports permis — ni l’API de Mergerie, ni un port hors liste', async () => {
    const net = require('node:net');   // eslint-disable-line global-require
    const ecoute = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => ok(s)); });
    const [permis, hors] = [await ecoute(), await ecoute()];
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'relais-'));
    try {
      relire({ verificateurs: { isolation: true, ports_locaux: [permis.address().port] } });
      const regle = isolation.portRelaye(isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } }));
      const r = await isolation.ouvrirReseau(base, [], regle);
      const ports = r.carte.map(([p]) => p);
      const socks = fs.readdirSync(r.dir).filter((f) => f.endsWith('.sock')).map((f) => Number(f.split('.')[0]));
      await r.fermer();
      assert.ok(ports.includes(permis.address().port), `le port permis est relayé (${ports})`);
      assert.ok(!socks.includes(hors.address().port), 'aucune socket pour un port hors liste');
      assert.ok(!socks.includes(portApi), 'aucune socket pour l’API de Mergerie');
      assert.deepEqual(socks.sort(), ports.sort(), 'pas une socket de plus que la carte');
      // Et le lancement réel passe bien cette règle à `ouvrirReseau` (l'oubli d'origine).
      const src = require('./helpers/sources').lireSource('environnement-run');   // eslint-disable-line global-require
      assert.match(src, /ouvrirReseau\([^;]*regle\)/);
      assert.match(src, /const regle = isolation\.portRelaye\(/);
    } finally {
      permis.close(); hors.close();
      relire(null);
    }
  });

  test('R3 : Windows — l’isolation exigée est refusée, explicitement, jamais un repli', () => {
    const vraie = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      isolation.oublier();
      const d0 = isolation.disponible();
      assert.deepEqual(d0, { ok: false, raison: 'plateforme' });
      assert.ok(isolation.conseil(d0).length > 10 && !/err\.politique/.test(isolation.conseil(d0)), 'un message, pas une clé');
    } finally {
      Object.defineProperty(process, 'platform', vraie);
      isolation.oublier();
    }
  });

  test('`lecture_interdite` : les chemins de la politique s’ajoutent aux secrets illisibles du bac à sable', () => {
    const secret = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pol-lecture-')));
    const ctx = () => isolation.contexte({ repos: [], home: null, verifier: { name: 'v' } });
    relire({ verificateurs: { isolation: true } });
    assert.ok(!isolation.profilMac(ctx()).includes(secret));
    relire({ verificateurs: { isolation: true, lecture_interdite: [secret] } });
    assert.ok(isolation.profilMac(ctx()).includes(secret), 'le chemin est interdit en lecture');
  });
});
