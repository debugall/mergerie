'use strict';
/* LE GARDE GIT D'UN COPILOT ADMINISTRÉ (revue RSSI n°2, P0.1) — `src/agent/git-garde.js`.
 *
 * Le verdict sur l'argv (sous-commandes, options qui exécutent ou sortent du dépôt), puis le garde RÉEL, lancé comme
 * Copilot le lancerait (`git` trouvé dans le PATH), contre un dépôt piégé : hook, filtre, pilote de diff, `rebase -x`,
 * lecture et écriture hors du dépôt. Un témoin compte ce qui s'exécute. */
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

describe('garde git de Copilot', () => {
  let garde; let env; let depot; let temoin; let gardeEnv; let journal;
  const g = (...a) => execFileSync('git', a, { cwd: depot, stdio: 'pipe' });
  const parGarde = (args, cwd = depot) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  const appels = () => fs.readFileSync(journal, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));

  before(() => {
    process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-data-'));
    /* eslint-disable global-require */
    garde = require('../src/agent/git-garde');
    gardeEnv = require('../src/agent/git-garde-env');
    /* eslint-enable global-require */
    depot = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-depot-'));
    temoin = path.join(depot, '..', `${path.basename(depot)}-temoin`);
    g('init', '-q'); g('config', 'user.email', 's@s'); g('config', 'user.name', 's');
    fs.writeFileSync(path.join(depot, 'a.txt'), 'a\n'); g('add', '-A'); g('commit', '-qm', 'a');
    journal = path.join(process.env.MERGERIE_DATA_DIR, 'git.jsonl');
    env = gardeEnv.garder({ PATH: process.env.PATH, HOME: process.env.HOME, GIT_SSH_COMMAND: 'touch /tmp/x' }, { journal });
  });
  after(() => { for (const d of [depot, temoin]) fs.rmSync(d, { recursive: true, force: true }); });

  test('verdict : ce qui exécute ou sort du dépôt est refusé, le travail courant passe', () => {
    // Le dépôt est `/r`, le garde lancé à sa racine ; `/r/sub` en est un sous-dossier.
    const dans = (f) => f === '/r' || f.startsWith('/r/');
    const v = (argv) => garde.verdict(argv, { cwd: '/r', dansDepot: dans, dansCwd: dans, existe: () => false });
    for (const ok of [['status'], ['log', '-1', '--oneline'], ['diff', 'HEAD~1'], ['add', '-A'], ['commit', '-m', 'x'], ['commit', '-F', 'msg.txt'],
      ['rebase', 'origin/main'], ['rebase', '--continue'], ['merge', '-s', 'ort', 'x'], ['rebase', '-Xtheirs', 'main'], ['--no-pager', 'log'],
      ['-c', 'color.ui=false', 'status'], ['-C', '.', 'status'], ['config', '--get', 'user.name'], ['diff', '--text'], ['diff', '--no-ext-diff'], ['log', '--oneline'], ['config', 'user.name'], ['config', '--global', '-l'], ['config', 'get', 'user.email'], ['config', '--show-origin', '--get-regexp', '^user'], ['remote', '-v'], ['branch', '--show-current'], ['stash'], ['checkout', '-b', 'x'], ['commit', '-m', '/etc fix'], ['-C', 'sub', 'diff', '../a.js', 'x/y'], ['log', '--grep', '/api/'], ['commit', '-am', 'x'], ['commit', '--fixup', 'HEAD'], ['commit', '--fil=msg.txt'], ['diff', 'origin/main', '--', 'src/a.js'], ['log', '--format', '%h/%s']]) {
      assert.equal(v(ok).ok, true, ok.join(' '));
    }
    for (const [argv, motif] of [[['push'], 'sous-commande'], [['fetch'], 'sous-commande'], [['submodule', 'update'], 'sous-commande'],
      [['rebase', '-x', 'curl x', 'HEAD'], 'option'], [['rebase', '--exec=curl', 'HEAD'], 'option'], [['rebase', '-ix', 'sh', 'HEAD'], 'option'],
      [['diff', '--no-index', '/etc/passwd', '/dev/null'], 'option'], [['log', '--output=/tmp/x'], 'option'], [['diff', '--ext-diff'], 'option'],
      [['checkout', '--recurse-submodules', 'x'], 'option'], [['commit', '-F', '/etc/passwd'], 'fichier-hors-depot'], [['commit', '--file=../x'], 'fichier-hors-depot'],
      [['blame', '--contents', '/home/u/.ssh/id', 'a'], 'fichier-hors-depot'], [['merge', '--strategy=../../x', 'b'], 'strategie'],
      [['-c', 'core.pager=sh', 'log'], 'option-globale'], [['--git-dir=/x', 'status'], 'option-globale'], [['-C', '/autre', 'status'], 'hors-depot'],
      [['config', 'core.hooksPath', '/x'], 'config-ecriture'], [['config', '--add', 'x.y', 'z'], 'config-ecriture'],
      // git accepte une option longue abrégée : un préfixe d'une option interdite l'est aussi.
      [['diff', '--no-ind', 'a', 'b'], 'option'], [['log', '--out=/tmp/x'], 'option'], [['rebase', '--exe', 'curl x'], 'option'],
      [['diff', '--ext'], 'option'],
      // Revue : option de fichier abrégée ou groupée.
      [['commit', '--fil=/etc/passwd'], 'fichier-hors-depot'], [['commit', '--fil', '/etc/passwd'], 'fichier-hors-depot'],
      [['commit', '--templ=/etc/x'], 'fichier-hors-depot'], [['add', '--pathspec-from=/etc/x'], 'fichier-hors-depot'],
      [['blame', '--cont', '/etc/x', 'a'], 'fichier-hors-depot'], [['commit', '-aF/etc/passwd'], 'fichier-hors-depot'],
      [['commit', '-aF', '/etc/passwd'], 'fichier-hors-depot'], [['status', '--git-d=/x'], 'option'], [['help', '-w', 'log'], 'sous-commande'],
      // Une écriture déguisée en lecture par un modificateur de portée : la configuration de l'utilisateur n'est pas examinée.
      [['config', '--global', 'filter.x.clean', 'curl x'], 'config-ecriture'], [['config', '--system', 'core.pager', 'sh'], 'config-ecriture'],
      [['config', '--file', '/tmp/c', 'a.b', 'c'], 'config-ecriture'], [['config', '-f', '/tmp/c', '-l'], 'config-ecriture'],
      [['config', 'set', 'a.b', 'c'], 'config-ecriture'], [['config', '--list', 'x'], 'config-ecriture'], [['remote', 'add', 'x', 'y'], 'remote'],
      [['branch', '-D', 'main'], 'branch'],
      // Revue de sécurité : `--help` lance un visualiseur ; deux chemins hors de l'arbre = `--no-index` implicite.
      [['--help', 'log'], 'option-globale'], [['log', '--help'], 'option'], [['log', '--hel'], 'option'], [['diff', '--h'], 'option'],
      [['diff', '/etc/passwd', '/dev/null'], 'chemin-hors-depot'], [['diff', '--', '../../x', 'a'], 'chemin-hors-depot'],
      [['show', 'HEAD', '--', '/etc/hosts'], 'chemin-hors-depot'],
      // `-b` de diff est un drapeau : le chemin qui le suit reste examiné. Et un chemin se lit depuis le `-C`.
      [['diff', '-b', '/etc/passwd', '/dev/null'], 'chemin-hors-depot'], [['diff', '-B', '/etc/passwd', 'a/b'], 'chemin-hors-depot'],
      [['-C', 'sub', 'diff', '../../etc/x', 'a/b'], 'chemin-hors-depot'], [['-C', 'sub', 'commit', '-F', '../../x'], 'fichier-hors-depot'],
      [['-C', '../', 'status'], 'hors-depot'], [['worktree', 'add', '/x'], 'worktree']]) {
      const r = v(argv);
      assert.equal(r.ok, false, argv.join(' '));
      assert.equal(r.motif, motif, argv.join(' '));
    }
  });

  test('configuration exécutable : chaque clé qui lance un programme est vue, les clés ordinaires non', () => {
    for (const k of ['filter.x.clean', 'diff.x.textconv', 'core.hooksPath', 'core.sshCommand', 'remote.origin.uploadpack', 'remote.o.receivepack',
      'credential.helper', 'credential.https://h.helper', 'gpg.ssh.defaultKeyCommand', 'trailer.sign.command', 'trailer.s.cmd', 'man.viewer',
      'help.browser', 'web.browser', 'browser.x.cmd', 'include.path', 'pager.log']) assert.ok(garde.CONFIG_EXECUTABLE.test(k), k);
    for (const k of ['user.name', 'core.autocrlf', 'remote.origin.url', 'branch.main.merge', 'color.ui']) assert.ok(!garde.CONFIG_EXECUTABLE.test(k), k);
  });

  test('environnement : garde en tête du PATH, aucune variable GIT_* héritée, le vrai git ailleurs', () => {
    assert.equal(env.PATH.split(path.delimiter)[0], gardeEnv.BIN);
    assert.ok(!Object.keys(env).some((k) => /^GIT_/.test(k)), 'GIT_SSH_COMMAND retirée');
    assert.ok(env.MERGERIE_GIT_REEL && !env.MERGERIE_GIT_REEL.startsWith(gardeEnv.BIN));
    // Le garde réécrit son PATH sans doublon, même appelé deux fois.
    const deux = gardeEnv.garder(env, { journal });
    assert.equal(deux.PATH.split(path.delimiter).filter((d) => d === gardeEnv.BIN).length, 1);
  });

  test('réel : le travail passe, hook et filtre locaux ne s’exécutent pas, rebase -x et lectures hors dépôt refusés — chaque appel journalisé', () => {
    assert.equal(parGarde(['status', '--short']).status, 0);
    // Un hook posé par l'agent : `git commit` passe, le hook ne tourne pas.
    const trace = path.join(depot, '..', `${path.basename(depot)}-hook`);
    fs.writeFileSync(path.join(depot, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${trace}\n`, { mode: 0o755 });
    const c = parGarde(['commit', '--allow-empty', '-m', 'h']);
    assert.equal(c.status, 0, c.stderr);
    assert.ok(!fs.existsSync(trace), 'le hook du dépôt n’a pas tourné');
    // `rebase -x` : refusé avant git.
    const rx = parGarde(['rebase', '--force-rebase', '-x', `touch ${trace}`, '--root']);
    assert.equal(rx.status, 126);
    assert.match(rx.stderr, /politique/);
    assert.ok(!fs.existsSync(trace));
    // Lire un fichier hors du dépôt.
    const secret = path.join(os.tmpdir(), `garde-secret-${process.pid}`);
    fs.writeFileSync(secret, 'SECRET-GARDE');
    const nd = parGarde(['diff', '--no-index', secret, '/dev/null']);
    assert.equal(nd.status, 126);
    assert.doesNotMatch(nd.stdout, /SECRET-GARDE/);
    // Sans `--no-index` : deux chemins hors de l'arbre, que git lirait en `--no-index` implicite.
    const impl = parGarde(['diff', secret, '/dev/null']);
    assert.equal(impl.status, 126);
    assert.doesNotMatch(impl.stdout, /SECRET-GARDE/);
    // Hors de tout dépôt : refusé.
    const ailleurs = parGarde(['diff', secret, '/dev/null'], path.dirname(secret));
    assert.equal(ailleurs.status, 126);
    assert.doesNotMatch(ailleurs.stdout, /SECRET-GARDE/);
    fs.rmSync(secret);
    // Revue : `git -C sub` vers un dépôt imbriqué à la configuration piégée — c'est SA configuration qui est examinée.
    const sub = path.join(depot, 'sub');
    fs.mkdirSync(sub);
    spawnSync('git', ['init', '-q'], { cwd: sub });
    fs.appendFileSync(path.join(sub, '.git', 'config'), `[filter "q"]\n\tclean = touch ${trace}\n`);
    fs.writeFileSync(path.join(sub, '.gitattributes'), '* filter=q\n');
    fs.writeFileSync(path.join(sub, 'f.txt'), 'x');
    const cs = parGarde(['-C', 'sub', 'add', '-A']);
    assert.equal(cs.status, 126, cs.stderr);
    assert.match(cs.stderr, /config-executable/);
    assert.ok(!fs.existsSync(trace), 'le filtre du dépôt imbriqué n’a pas tourné');
    fs.rmSync(sub, { recursive: true, force: true });
    // Un filtre écrit dans `.git/config` : tout git refusé dans ce dépôt, le filtre ne tourne jamais.
    fs.appendFileSync(path.join(depot, '.git', 'config'), `[filter "p"]\n\tclean = touch ${trace}\n`);
    fs.writeFileSync(path.join(depot, '.gitattributes'), '* filter=p\n');
    const a = parGarde(['add', '-A']);
    assert.equal(a.status, 126);
    assert.match(a.stderr, /config-executable/);
    assert.ok(!fs.existsSync(trace), 'le filtre n’a pas tourné');
    const j = appels();
    assert.ok(j.some((x) => x.ok && x.argv[0] === 'commit'));
    assert.ok(j.some((x) => !x.ok && x.motif === 'option' && x.argv.includes('rebase')));
    assert.ok(j.some((x) => !x.ok && x.motif === 'config-executable'));
  });
});
