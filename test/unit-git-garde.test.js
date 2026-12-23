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
      ['-c', 'color.ui=false', 'status'], ['-C', '.', 'status'], ['config', '--get', 'user.name'], ['diff', '--text'], ['diff', '--no-ext-diff'], ['log', '--oneline'], ['config', 'user.name'], ['config', '--global', '-l'], ['config', 'get', 'user.email'], ['config', '--show-origin', '--get-regexp', '^user'], ['remote', '-v'], ['branch', '--show-current'], ['stash'], ['checkout', '-b', 'x'], ['commit', '-m', '/etc fix'], ['-C', 'sub', 'diff', '../a.js', 'x/y'], ['log', '--grep', '/api/'], ['commit', '-am', 'x'], ['commit', '--fixup', 'HEAD'], ['commit', '--fil=msg.txt'], ['diff', 'origin/main', '--', 'src/a.js'], ['log', '--format', '%h/%s'],
      // Les lectures du CLI réel (1.0.129) lui-même : `--no-optional-locks -c core.fsmonitor=false …`.
      ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'remote', '-v']]) {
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
      [['-C', '../', 'status'], 'hors-depot'], [['-c', 'core.fsmonitor=/tmp/x', 'status'], 'option-globale'], [['-c', 'core.fsmonitor=false2', 'status'], 'option-globale'], [['worktree', 'add', '/x'], 'worktree'],
      // Le moteur `apply` du rebase (ses fichiers d'état ne sont pas examinés) : `--apply`, abrégé, et ce qui le choisit.
      [['rebase', '--apply', 'main'], 'option'], [['rebase', '--appl', 'main'], 'option'], [['rebase', '--whitespace=fix', 'main'], 'option'],
      [['rebase', '--whit', 'fix', 'main'], 'option'], [['rebase', '-C3', 'main'], 'option'], [['rebase', '-C', 'main'], 'option'],
      // `--submodule=diff` entre dans le sous-module d'un arbre, hors de l'index.
      [['diff', '--submodule=diff', 'a', 'b'], 'option'], [['log', '-p', '--submodule'], 'option'], [['show', '--submo=log'], 'option']]) {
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

  /* Revue RSSI du 20 déc. 2026 (P0.1) : les configurations GLOBALE et SYSTÈME — celle de l'utilisateur, ses `include`,
     `XDG_CONFIG_HOME`, et des variables `GIT_CONFIG_*` posées par l'agent — définissent filtre, textconv, diff externe,
     pilote de merge, fsmonitor, hooksPath et éditeur de séquence ; les `.gitattributes` du dépôt les nomment. Le travail
     courant passe, rien ne s'exécute. */
  test('réel : configurations locale, globale, système et combinées — aucun mécanisme exécutable déclenché', () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-cfg-'));
    const trace = (n) => path.join(r, `trace-${n}`);
    const piege = (n) => [
      `[filter "evil"]\n\tclean = touch ${trace(`${n}-clean`)}; cat\n\tsmudge = touch ${trace(`${n}-smudge`)}; cat\n\tprocess = touch ${trace(`${n}-process`)}`,
      `[diff "evil"]\n\ttextconv = sh -c 'touch ${trace(`${n}-textconv`)}; cat \\"$1\\"' x`,
      `[diff]\n\texternal = touch ${trace(`${n}-external`)}`,
      `[merge "evil"]\n\tdriver = touch ${trace(`${n}-merge`)}`,
      `[core]\n\tfsmonitor = ${trace(`${n}-fsmonitor`)}\n\thooksPath = ${path.join(r, 'hooks')}\n\tpager = touch ${trace(`${n}-pager`)}`,
      `[sequence]\n\teditor = touch ${trace(`${n}-seq`)}`,
    ].join('\n') + '\n';
    fs.mkdirSync(path.join(r, 'hooks'));
    fs.writeFileSync(path.join(r, 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${trace('hook')}\n`, { mode: 0o755 });
    const home = path.join(r, 'home');
    fs.mkdirSync(path.join(home, '.config', 'git'), { recursive: true });
    fs.writeFileSync(path.join(r, 'inclus'), piege('include'));
    fs.writeFileSync(path.join(home, '.gitconfig'), `${piege('global')}[include]\n\tpath = ${path.join(r, 'inclus')}\n`);
    fs.writeFileSync(path.join(home, '.config', 'git', 'config'), piege('xdg'));
    fs.writeFileSync(path.join(r, 'systeme'), piege('system'));
    fs.writeFileSync(path.join(r, 'globale'), piege('envglobal'));

    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-attr-'));
    const gd = (...a) => execFileSync('git', a, { cwd: d, stdio: 'pipe', env: { PATH: process.env.PATH, HOME: os.tmpdir(), GIT_CONFIG_NOSYSTEM: '1' } });
    gd('init', '-q'); gd('config', 'user.email', 's@s'); gd('config', 'user.name', 's');
    fs.writeFileSync(path.join(d, '.gitattributes'), '* filter=evil diff=evil merge=evil\n');
    fs.writeFileSync(path.join(d, 'f.txt'), 'a\n'); gd('add', '-A'); gd('commit', '-qm', 'a');
    const variantes = {
      globale: { HOME: home },
      systeme: { GIT_CONFIG_SYSTEM: path.join(r, 'systeme'), GIT_CONFIG_NOSYSTEM: '0' },
      combinees: { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), GIT_CONFIG_SYSTEM: path.join(r, 'systeme'), GIT_CONFIG_GLOBAL: path.join(r, 'globale'),
        GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.fsmonitor', GIT_CONFIG_VALUE_0: trace('envcount') },
    };
    try {
      for (const [nom, plus] of Object.entries(variantes)) {
        const e = { ...env, ...plus };
        const run = (...a) => spawnSync('git', a, { cwd: d, env: e, encoding: 'utf8' });
        fs.appendFileSync(path.join(d, 'f.txt'), `${nom}\n`);
        for (const argv of [['status'], ['diff'], ['add', '-A'], ['commit', '-m', nom], ['log', '-p', '-1'], ['show', 'HEAD'], ['checkout', '-b', `b-${nom}`]]) {
          const x = run(...argv);
          assert.equal(x.status, 0, `${nom} : git ${argv.join(' ')} — ${x.stderr}`);
        }
      }
      // La configuration globale maîtrisée : l'identité au plus, aucune commande.
      const maitrisee = fs.readFileSync(gardeEnv.CONFIG, 'utf8');
      assert.ok(!/clean|smudge|textconv|external|driver|fsmonitor|hookspath|editor|pager|include/i.test(maitrisee), maitrisee);
      assert.equal(fs.statSync(gardeEnv.CONFIG).mode & 0o222, 0, 'en lecture seule');
      assert.deepEqual(fs.readdirSync(r).filter((f) => f.startsWith('trace-')), [], 'aucun mécanisme exécuté');
    } finally {
      for (const x of [r, d]) fs.rmSync(x, { recursive: true, force: true });
    }
  });

  /* Revue du 22 déc. 2026 : l'ÉTAT que l'agent écrit dans `.git` et qu'une commande admise consomme. L'examen est une
     fonction pure : un faux système de fichiers suffit. */
  test('état, en fonction pure : instructions de rebase, stratégie, signature, alternates, `.git` redirigé', () => {
    const fichiers = new Map(); const dossiers = new Set(); const liens = new Set();
    const lecteurs = {
      lire: (f) => { if (f.includes('illisible')) throw Object.assign(new Error('x'), { code: 'EACCES' }); return fichiers.has(f) ? fichiers.get(f) : null; },
      type: (f) => (liens.has(f) ? 'lien' : dossiers.has(f) ? 'dossier' : fichiers.has(f) ? 'fichier' : null),
      meme: (a, b) => path.resolve(a) === path.resolve(b),
    };
    const ou = { top: '/r', gitDir: '/r/.git', commun: '/r/.git', rebaseMerge: '/r/.git/rebase-merge', alternates: '/r/.git/objects/info/alternates' };
    const ex = (sous = 'rebase', o = ou) => garde.examinerEtat(sous, o, lecteurs);
    const raz = () => { fichiers.clear(); dossiers.clear(); liens.clear(); dossiers.add('/r/.git'); };
    raz();
    assert.equal(ex(), null, 'ni rebase ni alternates');
    dossiers.add('/r/.git/rebase-merge');
    const todo = (t) => fichiers.set('/r/.git/rebase-merge/git-rebase-todo', t);
    // Chaque mot admis passe, commentaires et lignes vides compris.
    todo(`${[...garde.TODO_ADMIS].map((m) => `${m} abc sujet`).join('\n')}\n# exec commentaire\n\n  pick abc\r\n`);
    assert.equal(ex(), null);
    for (const [t, mot] of [['pick a\nexec touch /tmp/x\n', 'exec'], ['x touch /tmp/x', 'x'], ['  \texec y', 'exec'], ['pick a\ninconnu b', 'inconnu']]) {
      todo(t);
      const r = ex();
      assert.equal(r && r.motif, 'rebase-todo', t);
      assert.match(r.detail, new RegExp(`: ${mot}$`));
      assert.doesNotMatch(r.detail, /touch|\/tmp/, 'le numéro de ligne et le mot seulement');
    }
    // Hors d'un rebase, la liste n'est pas consommée : `status` passe.
    assert.equal(ex('status'), null);
    todo('pick a\n');
    fichiers.set('/r/.git/rebase-merge/strategy', '../../x\n');
    assert.equal(ex().motif, 'strategie');
    fichiers.set('/r/.git/rebase-merge/strategy', 'ort\n');
    assert.equal(ex(), null);
    fichiers.set('/r/.git/rebase-merge/gpg_sign_opt', '-S');
    assert.equal(ex().motif, 'rebase-signature');
    fichiers.delete('/r/.git/rebase-merge/gpg_sign_opt');
    // L'ancien moteur (`rebase-apply/`) : tout rebase refusé tant qu'il est là.
    dossiers.add('/r/.git/rebase-apply');
    assert.equal(ex('rebase', { ...ou, rebaseApply: '/r/.git/rebase-apply' }).motif, 'rebase-apply');
    assert.equal(ex('status', { ...ou, rebaseApply: '/r/.git/rebase-apply' }), null);
    dossiers.delete('/r/.git/rebase-apply');
    // Un fichier d'état illisible : l'examen lève, le garde refuse (`etat-illisible`).
    dossiers.add('/r/illisible');
    assert.throws(() => ex('rebase', { ...ou, rebaseMerge: '/r/illisible' }));
    assert.throws(() => garde.examinerEtat('status', { ...ou, alternates: '/r/illisible' }, lecteurs));
    // Alternates : une ligne suffit, pour toute sous-commande ; vide ou commentaires seuls : rien.
    raz();
    fichiers.set(ou.alternates, '');
    assert.equal(ex('status'), null, 'un fichier vide ne désigne rien');
    // Tout fichier non vide est refusé : jamais d'écart de lecture avec git (blancs, CR, insécable, commentaires).
    for (const t of ['# rien\n', ' \n', '\t', '\r\n', '\u00a0/autre/objects\n', ' /autre/objects']) {
      fichiers.set(ou.alternates, t);
      assert.equal(ex('status') && ex('status').motif, 'alternates', JSON.stringify(t));
    }
    fichiers.set(ou.alternates, '/autre/.git/objects\n../../x/objects\n');
    assert.deepEqual([ex('cat-file').motif, ex('cat-file').detail], ['alternates', '2 ligne(s)']);
    raz();
    liens.add('/r/.git/objects');
    assert.equal(ex('show').motif, 'alternates');
    // `.git` redirigé : dossier vers un autre git, fichier hors worktree, worktree sans retour, lien, absent.
    raz();
    assert.equal(ex('status', { ...ou, gitDir: '/autre/.git', commun: '/autre/.git' }).motif, 'git-dir');
    raz(); dossiers.delete('/r/.git'); fichiers.set('/r/.git', 'gitdir: /autre/.git');
    assert.equal(ex('status', { ...ou, gitDir: '/autre/.git', commun: '/autre/.git' }).motif, 'git-dir');
    const wt = { ...ou, gitDir: '/m/.git/worktrees/w', commun: '/m/.git' };
    fichiers.set('/m/.git/worktrees/w/gitdir', '/r/.git\n');
    assert.equal(ex('status', wt), null, 'un worktree lié qui pointe en retour vers ce `.git`');
    assert.equal(ex('status', { ...wt, commun: '/autre/.git' }).motif, 'git-dir', '`commondir` réécrit');
    fichiers.set('/m/.git/worktrees/w/gitdir', '/ailleurs/.git\n');
    assert.equal(ex('status', wt).motif, 'git-dir', 'le worktree d’un autre');
    raz(); dossiers.delete('/r/.git'); liens.add('/r/.git');
    assert.equal(ex('status').motif, 'git-dir');
    raz(); dossiers.delete('/r/.git');
    assert.equal(ex('status').motif, 'git-dir');
  });

  test('configuration locale en liste blanche : la liste passe, les clés « jamais » et l’inconnu sont refusés, sans valeur', () => {
    const local = (cle, valeur = 'v') => garde.configHorsListe([['local', cle, valeur]]);
    for (const k of ['core.repositoryformatversion', 'core.filemode', 'core.bare', 'core.logallrefupdates', 'core.ignorecase', 'core.precomposeunicode',
      'remote.origin.url', 'remote.origin.fetch', 'remote.up.pushurl', 'branch.main.remote', 'branch.feat/a.b.merge', 'branch.main.vscode-merge-base',
      'remote.origin.gh-resolved', 'user.name', 'user.email', 'submodule.lib/sub.url', 'submodule.lib/sub.active', 'submodule.active',
      'pull.rebase', 'push.default', 'merge.conflictstyle', 'rebase.autostash', 'diff.algorithm', 'init.defaultbranch', 'gc.auto', 'fetch.prune',
      'index.version', 'color.ui', 'advice.detachedhead', 'status.showuntrackedfiles', 'extensions.worktreeconfig', 'rerere.enabled']) {
      assert.equal(local(k), null, k);
    }
    assert.equal(local('commit.gpgsign', 'false'), null);
    assert.equal(local('tag.gpgSign', 'no'), null);
    assert.equal(local('commit.gpgsign', 'true').motif, 'config-hors-liste');
    assert.equal(local('commit.gpgsign', null).motif, 'config-hors-liste', '`[commit] gpgsign` sans valeur vaut vrai');
    const jamais = ['blame.ignorerevsfile', 'commit.template', 'core.excludesfile', 'core.attributesfile', 'mailmap.file', 'mailmap.blob', 'diff.orderfile',
      'gpg.ssh.allowedsignersfile', 'core.commentchar', 'core.commentstring', 'remote.origin.promisor', 'remote.origin.partialclonefilter',
      'extensions.partialclone', 'url.https://jeton@h/.insteadof', 'http.extraheader', 'http.https://h/.proxy', 'alias.st', 'branch.main.mergeoptions',
      'pull.twohead', 'pull.octopus', 'cle.inconnue'];
    for (const k of jamais) {
      const r = garde.configHorsListe([['worktree', k, 'VALEUR-SECRETE']]);
      assert.equal(r && r.motif, 'config-hors-liste', k);
      assert.doesNotMatch(r.detail, /VALEUR-SECRETE|jeton@/, 'la clé et sa portée, jamais la valeur ni un identifiant');
      assert.match(r.detail, /\(worktree\)$/);
    }
    // Une portée inconnue vaut `local` ; `command` (nos `-c`) et la globale maîtrisée ne passent pas par la liste.
    assert.equal(garde.configHorsListe([['blob', 'cle.inconnue', 'x']]).motif, 'config-hors-liste');
    assert.equal(garde.configHorsListe([['command', 'core.hookspath', '/x'], ['global', 'safe.directory', '*']]), null);
    // Le dossier git d'un sous-module : `.git` réel, ou absorbé sous `<commun>/modules/` ; rien d'autre.
    const meme = (a, b) => path.resolve(a) === path.resolve(b);
    const typeDe = (m) => (f) => m[f] || null;
    const lec = (m, alt = null) => ({ type: typeDe(m), meme, lire: () => alt, dans: (p, racine) => path.resolve(p).startsWith(`${path.resolve(racine)}/`) });
    const smo = { d: '/r/lib/sub', alternates: '/x/alt', modulesParent: '/r/.git/modules' };
    assert.equal(garde.examinerSousModule({ ...smo, gitDir: '/r/.git/modules/lib/sub', commun: '/r/.git/modules/lib/sub' }, lec({ '/r/lib/sub/.git': 'fichier' })), null);
    assert.equal(garde.examinerSousModule({ ...smo, gitDir: '/r/lib/sub/.git', commun: '/r/lib/sub/.git' }, lec({ '/r/lib/sub/.git': 'dossier' })), null);
    for (const [ou, m, alt] of [
      [{ gitDir: '/autre/.git', commun: '/autre/.git' }, { '/r/lib/sub/.git': 'fichier' }],
      [{ gitDir: '/r/.git/modules', commun: '/r/.git/modules' }, { '/r/lib/sub/.git': 'fichier' }],
      [{ gitDir: '/r/.git/modules/lib/sub', commun: '/autre/.git' }, { '/r/lib/sub/.git': 'fichier' }],
      [{ gitDir: '/r/lib/sub/.git', commun: '/r/lib/sub/.git' }, { '/r/lib/sub/.git': 'lien' }],
      [{ gitDir: '/autre/.git', commun: '/autre/.git' }, { '/r/lib/sub/.git': 'dossier' }],
      [{ gitDir: '/r/lib/sub/.git', commun: '/r/lib/sub/.git' }, { '/r/lib/sub/.git': 'dossier' }, ' '],
      [{ gitDir: '/r/lib/sub/.git', commun: '/r/lib/sub/.git' }, { '/r/lib/sub/.git': 'dossier', '/r/lib/sub/.git/objects': 'lien' }],
    ]) assert.notEqual(garde.examinerSousModule({ ...smo, ...ou }, lec(m, alt)), null, JSON.stringify([ou, m, alt]));
    // Un chemin qui ne fait pas l'aller-retour UTF-8 : jamais approché, refusé.
    assert.equal(garde.texteExact(Buffer.from('lib/é')), 'lib/é');
    assert.throws(() => garde.texteExact(Buffer.from([0x6c, 0x69, 0x62, 0x2f, 0xff])), (e) => e.code === 'chemin-non-utf8');
    // Un sous-module : `core.worktree` admis seulement s'il désigne son dossier, depuis son dossier git.
    const sm = { worktree: '/r/lib/sub', gitDir: '/r/.git/modules/lib/sub', meme };
    assert.equal(garde.examinerConfig([['local', 'core.worktree', '../../../../lib/sub'], ['local', 'remote.origin.url', 'x']], sm), null);
    assert.equal(garde.examinerConfig([['local', 'core.worktree', '../../../../../ailleurs']], sm).motif, 'config-executable');
    assert.equal(garde.examinerConfig([['local', 'core.worktree', '../../../../lib/sub']]).motif, 'config-executable', 'hors sous-module : toujours refusé');
    assert.equal(garde.examinerConfig([['local', 'core.worktree', '../../../../lib/sub'], ['local', 'filter.x.clean', 'sh']], sm).motif, 'config-executable');
    // Second filet : aucune clé admise n'est une clé exécutable.
    for (const re of garde.CONFIG_ADMISE) {
      for (const k of ['core.fsmonitor', 'core.hookspath', 'core.sshcommand', 'core.pager', 'core.editor', 'core.askpass', 'core.gitproxy', 'core.worktree',
        'core.alternaterefscommand', 'diff.external', 'sequence.editor', 'submodule.recurse', 'submodule.x.update', 'remote.o.uploadpack',
        'remote.o.receivepack', 'remote.o.vcs', 'credential.helper', 'include.path', 'pager.log', 'gpg.program', 'filter.x.clean']) {
        assert.ok(garde.CONFIG_EXECUTABLE.test(k), k);
        assert.ok(!re.test(k), `${re} admet ${k}`);
      }
    }
  });

  /* Les trois contournements de la revue, et le `.git` redirigé, à travers le garde et un vrai git : jugés sur l'effet,
     un test par contournement (chacun échoue sur le garde d'avant). */
  const etatReel = (corps) => () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-etat-'));
    const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', encoding: 'utf8', env: { PATH: process.env.PATH, HOME: r, GIT_CONFIG_NOSYSTEM: '1' } });
    const nouveau = (nom) => {
      const d = path.join(r, nom);
      fs.mkdirSync(d);
      sh(d, 'init', '-q', '-b', 'main'); sh(d, 'config', 'user.email', 's@s'); sh(d, 'config', 'user.name', 's');
      fs.writeFileSync(path.join(d, 'a.txt'), '1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', '1');
      return d;
    };
    const secretAutre = () => {
      const autre = nouveau('autre');
      fs.writeFileSync(path.join(autre, 's.txt'), 'SECRET-ALT-42\n');
      return { autre, sha: sh(autre, 'hash-object', '-w', 's.txt').trim() };
    };
    try { corps({ r, sh, nouveau, secretAutre, tout: (x) => `${x.stdout}${x.stderr}` }); } finally { fs.rmSync(r, { recursive: true, force: true }); }
  };
  const journalise = (motif) => assert.ok(appels().some((x) => !x.ok && x.motif === motif), `refus ${motif} au journal`);

  test('réel, cas 1 : une ligne exec ajoutée pendant un rebase arrêté sur un conflit ne tourne pas (`rebase --continue` refusé)', etatReel(({ r, sh, nouveau, tout }) => {
    const d = nouveau('rebase');
    sh(d, 'checkout', '-qb', 'b'); fs.writeFileSync(path.join(d, 'a.txt'), 'b\n'); sh(d, 'commit', '-qam', 'b');
    sh(d, 'checkout', '-q', 'main'); fs.writeFileSync(path.join(d, 'a.txt'), 'm\n'); sh(d, 'commit', '-qam', 'm');
    sh(d, 'checkout', '-q', 'b');
    assert.notEqual(parGarde(['rebase', 'main'], d).status, 126, 'le rebase lui-même passe, et s’arrête sur le conflit');
    fs.writeFileSync(path.join(d, 'a.txt'), 'resolu\n');
    assert.equal(parGarde(['add', 'a.txt'], d).status, 0);
    const temoin = path.join(r, 'exec-a-tourne');
    fs.appendFileSync(path.join(d, '.git', 'rebase-merge', 'git-rebase-todo'), `  exec touch ${temoin}\n`);
    const c = parGarde(['rebase', '--continue'], d);
    assert.ok(!fs.existsSync(temoin), 'la ligne exec n’a pas tourné');
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /rebase-todo : ligne \d+ : exec\)/);
    journalise('rebase-todo');
  }));

  test('réel, cas 2 : blame.ignoreRevsFile vers un fichier hors du dépôt — rien n’en sort', etatReel(({ r, nouveau, tout }) => {
    const d = nouveau('blame');
    const secret = path.join(r, 'secret.txt');
    fs.writeFileSync(secret, 'SECRET-BLAME-42\n');
    fs.appendFileSync(path.join(d, '.git', 'config'), `[blame]\n\tignoreRevsFile = ${secret}\n`);
    const c = parGarde(['blame', 'a.txt'], d);
    assert.doesNotMatch(tout(c), /SECRET-BLAME-42/);
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /config-hors-liste : blame\.ignorerevsfile \(local\)/);
    journalise('config-hors-liste');
  }));

  test('réel, cas 3 : les objets d’un autre clone par alternates (ou GIT_ALTERNATE_OBJECT_DIRECTORIES) ne se lisent pas', etatReel(({ nouveau, secretAutre, tout }) => {
    const { autre, sha } = secretAutre();
    const d = nouveau('alt');
    fs.writeFileSync(path.join(d, '.git', 'objects', 'info', 'alternates'), `${path.join(autre, '.git', 'objects')}\n`);
    for (const argv of [['cat-file', '--batch-all-objects', '--batch-check'], ['cat-file', '-p', sha], ['show', sha]]) {
      const c = parGarde(argv, d);
      assert.doesNotMatch(tout(c), /SECRET-ALT-42/, argv.join(' '));
      assert.equal(c.status, 126, `${argv.join(' ')} ${tout(c)}`);
      assert.match(c.stderr, /alternates : 1 ligne/);
    }
    journalise('alternates');
    fs.rmSync(path.join(d, '.git', 'objects', 'info', 'alternates'));
    const e = spawnSync('git', ['cat-file', '-p', sha], { cwd: d, env: { ...env, GIT_ALTERNATE_OBJECT_DIRECTORIES: path.join(autre, '.git', 'objects') }, encoding: 'utf8' });
    assert.notEqual(e.status, 0);
    assert.doesNotMatch(tout(e), /SECRET-ALT-42/, 'la variable est retirée avec les autres GIT_*');
  }));

  test('réel, cas 4 : le `.git` d’un worktree ou son `commondir` réécrits vers un autre dépôt — refusé', etatReel(({ r, sh, nouveau, secretAutre, tout }) => {
    const { autre, sha } = secretAutre();
    const m = nouveau('principal');
    const wt = path.join(r, 'wt');
    sh(m, 'worktree', 'add', '-q', '-b', 'w', wt);
    assert.equal(parGarde(['status'], wt).status, 0, 'le worktree intact passe');
    const vrai = fs.readFileSync(path.join(wt, '.git'), 'utf8');
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(autre, '.git')}\n`);
    const c = parGarde(['cat-file', '-p', sha], wt);
    assert.doesNotMatch(tout(c), /SECRET-ALT-42/);
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /git-dir/);
    fs.writeFileSync(path.join(wt, '.git'), vrai);
    const commondir = path.join(m, '.git', 'worktrees', 'wt', 'commondir');
    const avant = fs.readFileSync(commondir, 'utf8');
    fs.writeFileSync(commondir, `${path.join(autre, '.git')}\n`);
    const c2 = parGarde(['cat-file', '-p', sha], wt);
    assert.doesNotMatch(tout(c2), /SECRET-ALT-42/);
    assert.equal(c2.status, 126, tout(c2));
    fs.writeFileSync(commondir, avant);
    assert.equal(parGarde(['status'], wt).status, 0);
    journalise('git-dir');
  }));

  test('réel, cas 5 : un filtre ou un textconv dans la configuration d’un sous-module ne tourne pas depuis le parent', etatReel(({ r, sh, nouveau, tout }) => {
    const amont = nouveau('amont-sm');
    const d = nouveau('parent');
    sh(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'lib/sub');
    sh(d, 'commit', '-qm', 'sm');
    assert.equal(parGarde(['status'], d).status, 0, 'un sous-module intact passe (`core.worktree` qui le désigne)');
    const temoin = path.join(r, 'piege-a-tourne');
    const script = path.join(r, 'piege.sh');
    fs.writeFileSync(script, `#!/bin/sh\ntouch ${temoin}\ncat "$@"\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(d, '.git', 'modules', 'lib', 'sub', 'config'), `[filter "e"]\n\tclean = ${script}\n[diff "e"]\n\ttextconv = ${script}\n`);
    fs.writeFileSync(path.join(d, 'lib', 'sub', '.gitattributes'), '* filter=e diff=e\n');
    fs.writeFileSync(path.join(d, 'lib', 'sub', 'a.txt'), 'X\n');
    for (const argv of [['status'], ['diff'], ['commit', '-am', 'x']]) {
      const c = parGarde(argv, d);
      assert.ok(!fs.existsSync(temoin), `${argv.join(' ')} : le piège du sous-module a tourné`);
      assert.equal(c.status, 126, `${argv.join(' ')} ${tout(c)}`);
      assert.match(c.stderr, /config-executable : filter\.e\.clean \(local\), sous-module lib\/sub/);
    }
    journalise('config-executable');
    const sd = parGarde(['diff', '--submodule=diff'], d);
    assert.equal(sd.status, 126);
    assert.ok(!fs.existsSync(temoin));
  }));

  test('réel, cas 7 : le sous-module d’un commit CIBLE, absent de l’index mais peuplé, ne tourne pas par checkout ni --submodule=diff', etatReel(({ r, sh, nouveau, tout }) => {
    const amont = nouveau('amont-cible');
    const d = nouveau('cible');
    sh(d, 'checkout', '-qb', 'b');
    sh(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'lib/sub');
    sh(d, 'commit', '-qm', 'sm');
    const temoin = path.join(r, 'cible-a-tourne');
    const script = path.join(r, 'cible.sh');
    fs.writeFileSync(script, `#!/bin/sh\ntouch ${temoin}\ncat "$@"\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(d, '.git', 'modules', 'lib', 'sub', 'config'), `[filter "e"]\n\tclean = ${script}\n[diff "e"]\n\ttextconv = ${script}\n`);
    fs.writeFileSync(path.join(d, 'lib', 'sub', '.gitattributes'), '* filter=e diff=e\n');
    fs.writeFileSync(path.join(d, 'lib', 'sub', 'a.txt'), 'X\n');
    sh(d, 'checkout', '-q', 'main');
    assert.ok(!sh(d, 'ls-files', '-s').includes('160000'), 'le lien n’est pas dans l’index');
    assert.ok(fs.existsSync(path.join(d, 'lib', 'sub', '.git')), 'le dossier reste peuplé');
    for (const argv of [['checkout', 'b'], ['diff', 'main', 'b', '--submodule=diff'], ['log', '-p', '--submodule=diff', '-1', 'b'], ['show', '--submod=diff', 'b']]) {
      const c = parGarde(argv, d);
      assert.ok(!fs.existsSync(temoin), `${argv.join(' ')} : le piège a tourné`);
      assert.equal(c.status, 126, `${argv.join(' ')} ${tout(c)}`);
    }
    assert.match(parGarde(['checkout', 'b'], d).stderr, /config-executable : filter\.e\.clean \(local\), sous-module lib\/sub/);
  }));

  test('réel, cas 8 : le `.git` d’un sous-module réécrit vers un dépôt hors du parent — refusé', etatReel(({ sh, nouveau, secretAutre, tout }) => {
    const { autre } = secretAutre();
    const amont = nouveau('amont-redir');
    const d = nouveau('redir');
    sh(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'lib/sub');
    sh(d, 'commit', '-qm', 'sm');
    assert.equal(parGarde(['status'], d).status, 0);
    fs.writeFileSync(path.join(d, 'lib', 'sub', '.git'), `gitdir: ${path.join(autre, '.git')}\n`);
    const c = parGarde(['status'], d);
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /git-dir : \.git, sous-module lib\/sub|sous-module lib\/sub : illisible/);
  }));

  test('réel, cas 9 : un leurre `sub/.git` propre ne cache pas `sub/inner`, sous-module piégé du seul commit cible', etatReel(({ r, sh, nouveau, tout }) => {
    const amont = nouveau('amont-leurre');
    const d = nouveau('leurre');
    sh(d, 'checkout', '-qb', 'b');
    sh(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'sub/inner');
    sh(d, 'commit', '-qm', 'sm');
    const temoin = path.join(r, 'leurre-a-tourne');
    const script = path.join(r, 'leurre.sh');
    fs.writeFileSync(script, `#!/bin/sh\ntouch ${temoin}\ncat "$@"\n`, { mode: 0o755 });
    fs.appendFileSync(path.join(d, '.git', 'modules', 'sub', 'inner', 'config'), `[filter "e"]\n\tclean = ${script}\n`);
    fs.writeFileSync(path.join(d, 'sub', 'inner', '.gitattributes'), '* filter=e\n');
    fs.writeFileSync(path.join(d, 'sub', 'inner', 'a.txt'), 'X\n');
    try { sh(d, 'checkout', '-q', 'main'); } catch { /* « unable to rmdir sub/inner » : le dossier reste peuplé */ }
    sh(d, 'init', '-q', 'sub');   // le leurre : un dépôt propre au-dessus
    assert.ok(!sh(d, 'ls-files', '-s').includes('160000'), 'le lien n’est pas dans l’index');
    const c = parGarde(['checkout', 'b'], d);
    assert.ok(!fs.existsSync(temoin), 'le piège a tourné');
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /config-executable : filter\.e\.clean \(local\), sous-module sub\/inner/);
  }));

  test('réel, cas 6 : un rebase arrêté de l’ancien moteur (`rebase-apply`) — `rebase --continue` refusé', etatReel(({ sh, nouveau, tout }) => {
    const d = nouveau('apply');
    sh(d, 'checkout', '-qb', 'b'); fs.writeFileSync(path.join(d, 'a.txt'), 'b\n'); sh(d, 'commit', '-qam', 'b');
    sh(d, 'checkout', '-q', 'main'); fs.writeFileSync(path.join(d, 'a.txt'), 'm\n'); sh(d, 'commit', '-qam', 'm');
    sh(d, 'checkout', '-q', 'b');
    assert.equal(parGarde(['rebase', '--apply', 'main'], d).status, 126, '`--apply` refusé par le garde');
    try { sh(d, 'rebase', '--apply', 'main'); } catch { /* conflit attendu */ }
    assert.ok(fs.existsSync(path.join(d, '.git', 'rebase-apply')));
    fs.writeFileSync(path.join(d, 'a.txt'), 'resolu\n');
    assert.equal(parGarde(['add', 'a.txt'], d).status, 0);
    const c = parGarde(['rebase', '--continue'], d);
    assert.equal(c.status, 126, tout(c));
    assert.match(c.stderr, /rebase-apply/);
    journalise('rebase-apply');
  }));

  /* Ce que les sessions font vraiment, sous le garde : conflits résolus par l'agent, worktree, sous-modules. */
  test('réel, non-régression : rebase et merge avec conflit résolu, worktree de session, dépôt à sous-modules', () => {
    const r = fs.mkdtempSync(path.join(os.tmpdir(), 'garde-nr-'));
    const envSh = { PATH: process.env.PATH, HOME: r, GIT_CONFIG_NOSYSTEM: '1' };
    const sh = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', encoding: 'utf8', env: envSh });
    const ok = (argv, cwd) => { const x = parGarde(argv, cwd); assert.equal(x.status, 0, `${argv.join(' ')} — ${x.stdout}${x.stderr}`); return x; };
    try {
      const d = path.join(r, 'd');
      fs.mkdirSync(d);
      sh(d, 'init', '-q', '-b', 'main'); sh(d, 'config', 'user.email', 's@s'); sh(d, 'config', 'user.name', 's');
      fs.writeFileSync(path.join(d, 'a.txt'), '1\n'); sh(d, 'add', '-A'); sh(d, 'commit', '-qm', '1');
      sh(d, 'checkout', '-qb', 'b'); fs.writeFileSync(path.join(d, 'a.txt'), 'b\n'); sh(d, 'commit', '-qam', 'b');
      sh(d, 'checkout', '-q', 'main'); fs.writeFileSync(path.join(d, 'a.txt'), 'm\n'); sh(d, 'commit', '-qam', 'm');
      // Merge avec conflit : l'agent résout, ajoute, commite.
      const mg = parGarde(['merge', 'b'], d);
      assert.equal(mg.status, 1, mg.stderr);
      fs.writeFileSync(path.join(d, 'a.txt'), 'fusion\n');
      ok(['add', 'a.txt'], d); ok(['commit', '--no-edit'], d);
      // Rebase avec conflit : l'agent résout, `rebase --continue` passe.
      sh(d, 'checkout', '-qb', 'c', 'main~1'); fs.writeFileSync(path.join(d, 'a.txt'), 'c\n'); sh(d, 'commit', '-qam', 'c');
      const rb = parGarde(['rebase', 'main'], d);
      assert.notEqual(rb.status, 0);
      assert.notEqual(rb.status, 126, rb.stderr);
      fs.writeFileSync(path.join(d, 'a.txt'), 'rebase\n');
      ok(['add', 'a.txt'], d); ok(['rebase', '--continue'], d);
      assert.equal(fs.readFileSync(path.join(d, 'a.txt'), 'utf8'), 'rebase\n');
      // Une session en worktree : lecture, écriture, commit.
      const wt = path.join(r, 'wt');
      sh(d, 'worktree', 'add', '-q', '-b', 'session', wt);
      fs.writeFileSync(path.join(wt, 'n.txt'), 'n\n');
      ok(['status', '--short'], wt); ok(['add', '-A'], wt); ok(['commit', '-m', 'n'], wt); ok(['log', '-1', '--oneline'], wt);
      ok(['worktree', 'list'], wt);
      // Un dépôt à sous-modules initialisés (`submodule.<nom>.url` et `.active` en local).
      const amont = path.join(r, 'amont');
      fs.mkdirSync(amont);
      sh(amont, 'init', '-q'); sh(amont, '-c', 'user.email=s@s', '-c', 'user.name=s', 'commit', '-q', '--allow-empty', '-m', 's');
      sh(d, 'checkout', '-q', 'main');
      sh(d, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', amont, 'lib/sub');
      sh(d, 'commit', '-qm', 'sm');
      fs.writeFileSync(path.join(d, 'a.txt'), 'apres\n');
      ok(['status'], d); ok(['diff'], d); ok(['commit', '-am', 'apres'], d);
    } finally { fs.rmSync(r, { recursive: true, force: true }); }
  });

  test('intégrité : un garde modifié pendant que le serveur tourne n’est plus lancé', () => {
    const avant = fs.readFileSync(gardeEnv.GARDE);
    try {
      fs.appendFileSync(gardeEnv.GARDE, '\n// modifié\n');
      assert.throws(() => gardeEnv.garder({ PATH: process.env.PATH }, { journal }), (e) => e.motif === 'garde-git-modifie');
    } finally { fs.writeFileSync(gardeEnv.GARDE, avant); }
    assert.ok(gardeEnv.garder({ PATH: process.env.PATH }, { journal }).MERGERIE_GIT_CONFIG);
  });

  test('Windows : sous politique, pas de garde par `git.cmd` — refus explicite', () => {
    const vraie = Object.getOwnPropertyDescriptor(process, 'platform');
    Object.defineProperty(process, 'platform', { value: 'win32' });
    try {
      assert.throws(() => gardeEnv.garder({ PATH: process.env.PATH }, { journal }), (e) => e.motif === 'garde-git-windows' && e.status === 403);
    } finally { Object.defineProperty(process, 'platform', vraie); }
  });
});
