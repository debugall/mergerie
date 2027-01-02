'use strict';
/* UNIT TESTS OF THE VALIDATION STEPS: what the paths cannot pin down one by one — `verificateurs.json` read
   strictly, a command's process group killed at its end and at its time limit, the whole environment given to
   the commands, the COUVERT and DIAGNOSTIC blocks read safely, an approval taking a yes or a no only, on the page
   too. Only the steps this program has are tested (a pipeline without verification has no etapes/verifier.js). */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const has = (f) => fs.existsSync(path.join(ROOT, 'etapes', `${f}.js`));
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

if (has('verifier')) {
  const { loadVerifiers, read } = require('../lib/verificateurs'); // eslint-disable-line global-require
  const { runCommand, commandEnv } = require('../lib/commandes'); // eslint-disable-line global-require

  test('verifiers: verificateurs.json absent or empty gives nothing to run, malformed is refused and named, defaults filled, hashed', () => {
    const dir = tmp('verifs-');
    const put = (v) => fs.writeFileSync(path.join(dir, 'verificateurs.json'), typeof v === 'string' ? v : JSON.stringify(v));
    try {
      assert.equal(loadVerifiers(dir), null, 'no file: nothing to run (the step fails)');
      assert.equal(read(dir).sha, 'absent');
      put({ verificateurs: [] });
      assert.equal(loadVerifiers(dir), null, 'empty list: nothing to run');
      put({ verificateurs: [{ nom: 'unit', commandes: ['npm test'] }] });
      assert.deepEqual(loadVerifiers(dir), { verifiers: [{ nom: 'unit', depots: ['*'], commandes: ['npm test'], delai_s: 900, rejouer_sur_base: true, env: [] }], essais: 2 });
      const sha = read(dir).sha;
      put({ verificateurs: [{ nom: 'unit', commandes: ['npm test '] }] });
      assert.notEqual(read(dir).sha, sha, 'any change of the bytes changes the hash a resume compares');
      for (const bad of ['{ not json', [], { verificateurs: {} }, { verificateurs: [{ nom: '', commandes: ['x'] }] }, { verificateurs: [{ nom: 'a', commandes: [] }] },
        { verificateurs: [{ nom: 'a', commandes: [' '] }] }, { verificateurs: [{ nom: 'a', commandes: ['x'], depots: ['depot-1'] }] }, { verificateurs: [{ nom: 'a', commandes: ['x'], delai_s: 0 }] },
        { verificateurs: [{ nom: 'a', commandes: ['x'], rejouer_sur_base: 'oui' }] }, { verificateurs: [{ nom: 'a', commandes: ['x'] }, { nom: 'a', commandes: ['y'] }] },
        { verificateurs: [{ nom: 'a', commandes: ['x'] }], essais: 9 }, { verificateurs: [{ nom: 'a', commandes: ['x'], env: ['A B'] }] }, { verificateurs: [{ nom: 'a', commandes: ['x'], env: 'FORGE_TOKEN' }] }]) {
        put(bad);
        assert.throws(() => loadVerifiers(dir), /verificateurs\.json/, JSON.stringify(bad));
      }
      put({ verificateurs: [{ nom: 'a', commandes: ['x'], depots: ['DEPOT_2'], delai_s: 30, rejouer_sur_base: false, env: ['NPM_TOKEN'] }], essais: 1 });
      assert.deepEqual(loadVerifiers(dir).verifiers[0], { nom: 'a', depots: ['DEPOT_2'], commandes: ['x'], delai_s: 30, rejouer_sur_base: false, env: ['NPM_TOKEN'] });
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

  test('verifier command: the environment WITHOUT the program\'s secrets, one given back by name, plus VERIF_COTE; its git stops at its folder', { skip: process.platform === 'win32' }, async () => {
    const dir = tmp('verif-cmd-');
    const SET = { UNIT_VERIF_VAR: 'seen-by-the-command', FORGE_TOKEN: 'unit-forge-aaaaaaaa', JIRA_TOKEN: 'unit-jira-bbbbbbbb', JIRA_EMAIL: 'dev@example.invalid', NOTIF_WEBHOOK: 'https://hooks.example.invalid/x', ANTHROPIC_API_KEY: 'unit-anthropic-cccc', GH_TOKEN: 'unit-gh-dddddddd', KIT_GIT_HOST: 'forge.example.invalid', NPM_TOKEN: 'unit-npm-eeeeeeee', DB_PASSWORD: 'unit-db-ffffffff' };
    const before = Object.fromEntries(Object.keys(SET).map((k) => [k, process.env[k]]));
    Object.assign(process.env, SET);
    try {
      const names = Object.keys(SET);
      const show = names.map((k) => `${k}=$\{${k}:-none}`).join(' ');
      const r = await runCommand(`echo ${show} side=$VERIF_COTE; git rev-parse --show-toplevel 2>/dev/null || echo no-repo`, { cwd: dir, timeoutS: 30, side: 'base' });
      assert.equal(r.code, 0);
      assert.match(r.output, /UNIT_VERIF_VAR=seen-by-the-command/);
      assert.match(r.output, /side=base/);
      for (const k of names.filter((x) => x !== 'UNIT_VERIF_VAR')) assert.match(r.output, new RegExp(`${k}=none`), `${k} is not given to the command`);
      assert.match(r.output, /no-repo/, 'no enclosing repository is found from the folder');
      const back = await runCommand('echo "npm=${NPM_TOKEN:-none}"', { cwd: dir, timeoutS: 30, side: 'branche', allow: ['NPM_TOKEN'] });
      assert.match(back.output, /npm=\*\*\*/, 'given back by name (`env`), and still masked in the output');
      assert.deepEqual(Object.keys(commandEnv({ PATH: '/bin', FORGE_TOKEN: 'x', MY_SECRET: 'y', HOME: '/h' })).sort(), ['HOME', 'PATH']);
    } finally {
      for (const [k, v] of Object.entries(before)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('verifier command: its output is masked before it is cut, a token at the boundary never leaks in part', { skip: process.platform === 'win32' }, async () => {
    const dir = tmp('verif-mask-');
    const before = process.env.FORGE_TOKEN;
    process.env.FORGE_TOKEN = 'unit-forge-secret-0123456789abcdef';
    try {
      const { OUTPUT_MAX } = require('../lib/commandes'); // eslint-disable-line global-require
      // The token ends 5 characters into the kept window: a raw cut would keep its last 5 characters alone.
      const pad = OUTPUT_MAX * 3 - process.env.FORGE_TOKEN.length + 5;
      const r = await runCommand(`"${process.execPath}" -e "process.stdout.write('x'.repeat(${pad}) + process.env.FORGE_TOKEN + 'y'.repeat(${OUTPUT_MAX} - 5))"`, { cwd: dir, timeoutS: 60, side: 'branche', allow: ['FORGE_TOKEN'] });
      assert.equal(r.code, 0);
      assert.ok(!r.output.includes(process.env.FORGE_TOKEN.slice(-5)), 'no end of the token');
      assert.ok(r.output.endsWith('y'.repeat(OUTPUT_MAX - 5)), 'the end of the output is kept');
      const r2 = await runCommand(`"${process.execPath}" -e "console.log(process.env.FORGE_TOKEN)"`, { cwd: dir, timeoutS: 60, side: 'branche', allow: ['FORGE_TOKEN'] });
      assert.match(r2.output, /\*\*\*/);
      assert.ok(!r2.output.includes('unit-forge-secret'));
    } finally {
      if (before === undefined) delete process.env.FORGE_TOKEN; else process.env.FORGE_TOKEN = before;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('verifier command: stopped at its time limit, its background children killed with its group', { skip: process.platform === 'win32' }, async () => {
    const dir = tmp('verif-kill-');
    const pidFile = path.join(dir, 'pid');
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    const gone = async (pid) => { for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => { setTimeout(r, 20); }); return !alive(pid); }; // eslint-disable-line no-await-in-loop
    try {
      const t0 = Date.now();
      const slow = await runCommand('sleep 60', { cwd: dir, timeoutS: 1, side: 'branche' });
      assert.equal(slow.timedOut, true);
      assert.equal(slow.code, 124);
      assert.ok(Date.now() - t0 < 20000, 'settled at the time limit');
      const quick = await runCommand(`sleep 300 </dev/null >/dev/null 2>&1 & echo $! > '${pidFile}'; echo done`, { cwd: dir, timeoutS: 30, side: 'branche' });
      assert.equal(quick.code, 0);
      assert.ok(await gone(Number(fs.readFileSync(pidFile, 'utf8'))), 'the background child is killed when the command ends');
      const holding = await runCommand(`sleep 300 & echo $! > '${pidFile}'; echo done`, { cwd: dir, timeoutS: 60, side: 'branche' });
      assert.equal(holding.timedOut, false, 'a child holding the output does not hold the command open');
      assert.ok(await gone(Number(fs.readFileSync(pidFile, 'utf8'))));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
}

if (has('tests')) {
  const { readCovered, safePath } = require('../etapes/tests'); // eslint-disable-line global-require
  test('tests: a COUVERT block at the nonce, its paths relative and inside the repository', () => {
    const n = 'a1b2c3d4e5f60718';
    const block = (body, nonce = n) => `Covered.\n<<<COUVERT ${nonce}\n${body}\nCOUVERT ${nonce}>>>\n`;
    assert.deepEqual(readCovered(block('par: test/a.test.js\npar: DEPOT_1:test/b.test.js\nraison: both'), n), { par: ['test/a.test.js', 'test/b.test.js'], raison: 'both' });
    assert.equal(readCovered(block('par: test/a.test.js', 'ffffffffffffffff'), n), null, 'another nonce is no block');
    assert.ok(readCovered(block('raison: trust me'), n).refus, 'no path named');
    for (const bad of ['../outside.js', '/etc/passwd', 'C:\\x.js', 'test/../../x', '.git/config', 'sub/.GIT/hooks/x', '']) {
      assert.equal(safePath(bad), null, bad);
      if (bad) assert.ok(readCovered(block(`par: ${bad}`), n).refus, bad);
    }
    assert.equal(safePath('./test\\unit.js'), 'test/unit.js');
  });
}

if (has('diagnostic')) {
  const { readDiagnosis } = require('../etapes/diagnostic'); // eslint-disable-line global-require
  test('diagnostic: the cause of the block at the nonce, unknown otherwise', () => {
    const n = '0f1e2d3c4b5a6978';
    const block = (cause) => `<<<DIAGNOSTIC ${n}\ncause: ${cause}\npreuve: red before the branch\nDIAGNOSTIC ${n}>>>`;
    assert.deepEqual(readDiagnosis(block('base'), n), { cause: 'base', preuve: 'red before the branch' });
    assert.equal(readDiagnosis(block('Environnement (the database)'), n).cause, 'environnement');
    assert.equal(readDiagnosis(block('everything'), n).cause, 'inconnu');
    assert.equal(readDiagnosis(block('base'), 'ffffffffffffffff').cause, 'inconnu');
  });
}

if (has('approbation')) {
  const { decisionOf } = require('../etapes/approbation'); // eslint-disable-line global-require
  const etat = require('../lib/etat'); // eslint-disable-line global-require
  const journal = require('../lib/journal'); // eslint-disable-line global-require
  test('approval: a yes or a no, nothing else — in the file as on the page, with the id of the waiting questions', async () => {
    for (const [v, d] of [['oui', 'oui'], ['YES', 'oui'], [' y ', 'oui'], ['non', 'non'], ['no', 'non'], ['peut-être', null], ['', null], [undefined, null], [['oui'], null]]) {
      assert.equal(decisionOf({ decision: v }), d, JSON.stringify(v));
    }
    const dir = tmp('ui-approval-');
    const before = etat.stateDir();
    etat.setStateDir(dir);
    journal.setQuiet(true);
    const ui = await require('../ui/serveur').startUi({ form: [] }); // eslint-disable-line global-require
    try {
      const base = ui.url.split('#')[0].replace(/\/$/, '');
      const id = 'run-approval';
      fs.mkdirSync(etat.runDir(id), { recursive: true });
      const qid = 'a'.repeat(32);
      etat.writeJsonAtomic(path.join(etat.runDir(id), 'questions.json'), { id: qid, noeud: 'accord', approbation: true, questions: [{ id: 'decision', question: 'Go on?' }] });
      ui.attach(id);
      const post = (reponses, token = ui.token, questionsId = qid) => fetch(`${base}/api/repondre`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Jeton': token }, body: JSON.stringify({ id: questionsId, reponses }) });
      assert.equal((await post({ decision: 'oui' }, 'x')).status, 403, 'the token is needed');
      assert.equal((await post({ decision: 'oui' }, ui.token, 'b'.repeat(32))).status, 400, 'the id of other questions is refused');
      assert.equal((await post({ decision: 'oui' }, ui.token, null)).status, 400, 'no id is refused');
      for (const bad of [{ decision: 'peut-etre' }, { decision: ['oui'] }, {}, { autre: 'oui' }]) assert.equal((await post(bad)).status, 400, JSON.stringify(bad));
      assert.ok(!fs.existsSync(path.join(etat.runDir(id), 'reponses.json')), 'nothing written for a refused answer');
      assert.equal((await post({ decision: 'non', commentaire: 'x'.repeat(5000), extra: 'dropped' })).status, 200);
      const file = JSON.parse(fs.readFileSync(path.join(etat.runDir(id), 'reponses.json'), 'utf8'));
      assert.equal(file.id, qid, 'written with the id of the questions');
      const kept = file.reponses;
      assert.deepEqual(Object.keys(kept).sort(), ['commentaire', 'decision']);
      assert.equal(kept.decision, 'non');
      assert.equal(kept.commentaire.length, 2000);
    } finally {
      await new Promise((r) => { ui.close(r); });
      journal.setQuiet(false);
      etat.setStateDir(before);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
