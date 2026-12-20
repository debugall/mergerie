'use strict';
/* LE MODE SÉCURISÉ IMPOSÉ PAR LA POLITIQUE, CÔTÉ AGENT (secu_action_plan.md, P1).
 *
 * Un serveur, un faux agent lancé par le vrai chemin (`helpers/faux-agent.js`), une politique signée
 * `agents.mode: secure` posée puis retirée à chaud. Ce qu'on prouve :
 *   - sans politique, rien ne change : `--yolo` est retiré en silence, `large` et `Bash(*)` s'enregistrent ;
 *   - sous politique, ce qui ÉLARGIT est refusé à l'écriture (403) et au lancement (le run finit en erreur
 *     lisible, journalisée), ce qui RESTREINT (`--sandbox read-only`) reste filtré en silence ;
 *   - `large` déjà en base se lit `allowlist` sans être réécrit, et revient au retrait de la politique ;
 *   - un profil d'agent à liste d'outils joker est refusé à l'enregistrement et marqué non conforme. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

describe('Politique — mode sécurisé imposé à l’agent', () => {
  let pol; let app; let politique; let agentpolicy; let faux; let mrId;
  const refus = [];
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
  let config;
  const brute = (champ) => config.configBrute()[champ];
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const SECURISE = { agents: { mode: 'secure' } };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    /* Le `.env` du poste (chargé par le serveur en processus, sans écraser ce qui est déjà posé) peut porter
       `COPILOT_ARGS=--dangerously-skip-permissions` : sous politique, il bloquerait les lancements (P1, voulu).
       Vide ici, pour que le test ne dépende pas du poste qui le joue. */
    process.env.AGENT_ARGS = '';
    process.env.COPILOT_ARGS = '';
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    agentpolicy = require('../src/agent/policy');
    config = require('../src/data/config');
    require('../src/core/events').on('politique.refus', (p) => { refus.push(p); });
    /* eslint-enable global-require */
    const distant = fs.mkdtempSync(path.join(os.tmpdir(), 'politique-agents-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'base\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(distant, 'a.txt'), 'tete\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'tete');
    const head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');
    await app.configure({ review_explain: '0' });
    await app.api('POST', '/api/repos', { project: 'grp/pol', url: distant });
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/pol', http_url_to_repo: distant }];
    app.state.mrs['grp/pol'] = [{
      iid: 3, title: 'Tête', state: 'opened', source_branch: 'feat', target_branch: 'main',
      web_url: 'http://x/3', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 3).id;
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    faux.jouer('bien');
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
  });
  after(async () => {
    pol.retirer();
    politique.relire();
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

  test('sans politique : rien ne change — arguments larges retirés en silence, `large` et `Bash(*)` enregistrés', async () => {
    assert.equal(politique.agentsSecurises(), false);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--yolo', agent_write_mode: 'large', agent_write_allow: 'Bash(*)' })).status, 200);
    assert.equal(brute('agent_write_mode'), 'large');
    const m = await reviewer();
    assert.equal(m.last_error, null, 'la review passe');
    assert.ok(faux.appels().length, 'l’agent a été lancé');
    assert.ok(faux.appels().every((a) => !a.args.includes('--yolo')), '`--yolo` retiré en silence, comme avant');
    assert.deepEqual(agentpolicy.allowlistEcriture().filter((x) => /Bash\(\*\)/.test(x)), ['Bash(*)'], 'le joker passe hors politique');
    const p = await app.api('POST', '/api/agents', { name: 'Joker libre', allowed_tools_json: ['Bash(*)'] });
    assert.equal(p.status, 201, JSON.stringify(p.body));
    assert.deepEqual(p.body.policy_nonconform, []);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '', agent_write_allow: '' })).status, 200);
  });

  test('sous politique : `large` se lit `allowlist`, le formulaire ne l’écrase pas, `large` reçu est refusé', async () => {
    relire(SECURISE);
    assert.equal(politique.agentsSecurises(), true);
    assert.equal((await app.api('GET', '/api/config')).body.agent_write_mode, 'allowlist');
    assert.equal((await app.api('GET', '/api/config')).body.policy.agents_securises, true);
    // Le formulaire renvoie ce qu'il affiche : accepté, mais `large` reste en base.
    assert.equal((await app.api('PUT', '/api/config', { agent_write_mode: 'allowlist', agent_name: 'x' })).status, 200);
    assert.equal(brute('agent_write_mode'), 'large');
    // `sandbox` reste un choix libre ; revenir à `large` ensuite est refusé.
    assert.equal((await app.api('PUT', '/api/config', { agent_write_mode: 'sandbox' })).status, 200);
    assert.equal(brute('agent_write_mode'), 'sandbox');
    const r = await app.api('PUT', '/api/config', { agent_write_mode: 'large' });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.match(r.body.error, /agent_write_mode/);
  });

  test('sous politique : arguments larges, joker et variable large refusés à l’écriture ; ce qui restreint passe', async () => {
    for (const [champ, valeur] of [
      ['agent_args', '--yolo'], ['agent_args', '--permission-mode bypassPermissions'], ['agent_args', '--sandbox=danger-full-access'],
      ['agent_args', '-s danger-full-access'], ['agent_write_allow', 'Read, Bash(*)'], ['agent_write_allow', 'shell'], ['agent_env', 'COPILOT_ALLOW_ALL=true'],
    ]) {
      const r = await app.api('PUT', '/api/config', { [champ]: valeur });
      assert.equal(r.status, 403, `${champ}=${valeur} : ${JSON.stringify(r.body)}`);
    }
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--sandbox read-only' })).status, 200, 'restrictif : accepté');
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: 'Bash(npm test:*)' })).status, 200, 'entrée précise : acceptée');
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '', agent_write_allow: '' })).status, 200);
  });

  test('sous politique : une configuration large déjà en base fait REFUSER le lancement, message et journal à l’appui', async () => {
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '--yolo' })).status, 200);
    relire(SECURISE);
    const bandeau = (await app.api('GET', '/api/politique')).body;
    assert.equal(bandeau.agent_bloque && bandeau.agent_bloque.motif, 'argument-large', 'annoncé avant le premier lancement');
    refus.length = 0;
    const m = await reviewer();
    assert.match(String(m.last_error), /--yolo/, 'le run dit quoi retirer');
    assert.equal(faux.appels().length, 0, 'l’agent n’a jamais été lancé');
    assert.ok(refus.some((r) => r.quoi === 'agent' && r.motif === 'argument-large'), JSON.stringify(refus));

    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_args: '', agent_env: 'COPILOT_ALLOW_ALL=1' })).status, 200);
    relire(SECURISE);
    assert.throws(() => agentpolicy.exigerConformite({ backend: 'copilot', argsUtilisateur: [] }), (e) => e.code === 'POLITIQUE_AGENT' && e.motif === 'variable-large');
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_env: '' })).status, 200);
    relire(SECURISE);
    // Ce qui restreint n'est pas refusé, `-y` hors gemini non plus : retirés en silence comme avant.
    assert.doesNotThrow(() => agentpolicy.exigerConformite({ backend: 'codex', argsUtilisateur: ['--sandbox', 'read-only', '-y'] }));
    assert.throws(() => agentpolicy.exigerConformite({ backend: 'gemini', argsUtilisateur: ['-y'] }), /-y/);
    // Ce qui élargit par ce que l'option charge ou porte, pas par son nom.
    for (const args of [['--settings', 'perso.json'], ['--mcp-config', 'm.json'], ['--full-auto'], ['--allowedTools', 'Read', 'Bash(*)'],
      ['--allowedTools=Bash(sh:*)'], ['-c', 'sandbox_mode=danger-full-access'], ['-a', 'never'], ['-s', 'danger-full-access'], ['-sdanger-full-access'], ['-s=danger-full-access'], ['-s', '--yolo']]) {
      assert.throws(() => agentpolicy.exigerConformite({ backend: 'codex', argsUtilisateur: args }), (e) => e.motif === 'argument-large', args.join(' '));
    }
    assert.doesNotThrow(() => agentpolicy.exigerConformite({ backend: 'claude', argsUtilisateur: ['--allowedTools', 'Bash(npm test:*)', '--model', 'x'] }));
    // gemini : `-s` est un drapeau sans valeur, il n'avale pas le `--yolo` qui le suit.
    assert.throws(() => agentpolicy.exigerConformite({ backend: 'gemini', argsUtilisateur: ['-s', '--yolo'] }), /--yolo/);
    // Backend inconnu (un binaire non reconnu peut être codex) : les alias courts sont lus, dans le doute.
    assert.throws(() => agentpolicy.exigerConformite({ backend: 'unknown', argsUtilisateur: ['-a', 'never'] }), (e) => e.motif === 'argument-large');
    assert.throws(() => agentpolicy.exigerConformite({ backend: 'claude', argsUtilisateur: ['--permission-mode', '--yolo'] }), /--yolo/);
    assert.doesNotThrow(() => agentpolicy.exigerConformite({ backend: 'codex', argsUtilisateur: ['-s', 'workspace-write', '-a', 'on-request'] }));
    assert.throws(() => agentpolicy.avecMode('yolo', () => 1), (e) => e.code === 'POLITIQUE_AGENT');
    assert.equal(agentpolicy.integriteExigee(), true);
  });

  test('sous politique : un joker écrit en base est retiré au lancement ; un profil joker est refusé, l’ancien marqué', async () => {
    // Une base écrite sans passer par l'API (synchro, édition à la main) : la politique retirée, le temps d'écrire.
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: 'Read, Bash(*)' })).status, 200);
    relire(SECURISE);
    const liste = agentpolicy.allowlistEcriture();
    assert.ok(!liste.includes('Bash(*)'), JSON.stringify(liste));
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_write_allow: '' })).status, 200);
    relire(SECURISE);

    const r = await app.api('POST', '/api/agents', { name: 'Joker refusé', allowed_tools_json: ['Bash(*:*)'] });
    assert.equal(r.status, 400, JSON.stringify(r.body));
    assert.ok(r.body.errors.includes('agents.err.policy-tools'));
    assert.equal((await app.api('POST', '/api/agents', { name: 'Précis', allowed_tools_json: ['Bash(npm test:*)'] })).status, 201);
    const ancien = (await app.api('GET', '/api/agents')).body.find((a) => a.name === 'Joker libre');
    assert.deepEqual(ancien.policy_nonconform, ['Bash(*)']);
    assert.throws(() => agentpolicy.exigerOutilsConformes(['Bash(*)']), (e) => e.motif === 'outil-large');
    // Un interpréteur suivi d'un joker exécute n'importe quoi.
    for (const j of ['Bash(sh:*)', 'Bash(env *)', 'Bash(python3 -c:*)', 'Bash(*)', 'Bash(/bin/sh:*)', 'Bash(command sh:*)', 'Bash(busybox sh -c)', 'Bash(node)', 'shell(sh)', 'Bash(node -e)', 'Bash("sh":*)', 'Bash(\'/bin/sh\' -c)', 'Bash(nice -n 5 sh)', 'Bash(nice -n 5 sh -c:*)',
      'Bash(C:\\Windows\\System32\\cmd.exe /c)', 'Bash(s\\h:*)', 'Bash("C:\\Python311\\python.exe":*)', 'Bash(powershell.exe -Command)', 'Bash(powershell /Command Get-Item)', 'Bash(cmd /S /C dir)', 'Bash(pwsh.exe script.ps1)', 'Bash(c\\md /c dir)', 'Bash(power\\shell Get-Item)',
      // Joker collé au nom (copilot lit `shell(bash*)` comme un préfixe).
      'shell(bash*)', 'Bash(python3*)', 'shell(/usr/bin/env*)']) {
      assert.throws(() => agentpolicy.exigerOutilsConformes([j]), (e) => e.motif === 'outil-large', j);
    }
    assert.doesNotThrow(() => agentpolicy.exigerOutilsConformes(['Bash(npm test:*)', 'Bash(git status)', 'Bash(node scripts/build.js)', 'Bash(node /opt/outils/build.js)']));
  });

  test('retrait de la politique : `large` revient tel qu’il était, plus aucun refus', async () => {
    relire(null);
    assert.equal((await app.api('PUT', '/api/config', { agent_write_mode: 'large' })).status, 200);
    relire(SECURISE);
    assert.equal((await app.api('PUT', '/api/config', { agent_write_mode: 'allowlist' })).status, 200);
    relire(null);
    assert.equal((await app.api('GET', '/api/config')).body.agent_write_mode, 'large');
    assert.equal((await app.api('GET', '/api/politique')).body.agent_bloque, null);
    assert.equal(agentpolicy.integriteExigee(), agentpolicy.modeSecurise());
  });
});
