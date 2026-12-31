'use strict';
/* L'ÉPREUVE « IN PLACE » : les cassures sont posées dans le dossier de travail de l'utilisateur. La promesse —
 * « on remet comme on a trouvé » — se prouve sur un vrai dépôt :
 *   - refusée tant que le poste ne l'autorise pas, et sur un dossier qui porte du travail non commité (rien écrit) ;
 *   - le déroulé : même chiffre qu'en worktree, le dossier revient sur sa branche, propre, octet pour octet ;
 *     un fichier ignoré (`.env`) reste où il était ; la note de remise est partie ;
 *   - au démarrage, une note restante est reprise sans lancer de commande : la cassure encore là est remise ; un
 *     fichier modifié depuis n'est PAS écrasé, `restore_error` le dit et la note reste. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { startApp, poserIdentiteGit, attendreServeur } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

const PRIX = "function prix(q) {\n  if (q >= 10) return 9;\n  return 10;\n}\nfunction remise(code) {\n  return code === 'NOEL';\n}\nmodule.exports = { prix, remise };\n";
const TAP = `
const path = require('path');
let m; try { m = require(path.resolve('src/prix.js')); } catch { m = {}; }
const cas = [['prix de 10 vaut 9', () => m.prix(10) === 9], ['prix de 1 vaut 10', () => m.prix(1) === 10]];
console.log('TAP version 13'); console.log('1..' + cas.length);
let ko = 0;
cas.forEach(([n, f], i) => { let ok = false; try { ok = f(); } catch {} if (!ok) ko++; console.log((ok ? 'ok ' : 'not ok ') + (i + 1) + ' - ' + n); });
process.exit(ko ? 1 : 0);
`;

describe('Épreuve du vérificateur — in place', () => {
  let app; let epreuve; let faux; let repoId; let mrId; let workdir; let verifierId; let bin;

  const probeApi = () => app.api('GET', `/api/mrs/${mrId}/probe`);
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);
  const etatDossier = () => ({
    branche: git(workdir, 'rev-parse', '--abbrev-ref', 'HEAD'), head: git(workdir, 'rev-parse', 'HEAD'),
    status: git(workdir, 'status', '--porcelain', '--ignored'),
  });

  before(async () => {
    app = await startApp();
    // eslint-disable-next-line global-require
    epreuve = require('../src/verify/epreuve');
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'epip-bin-'));
    fs.writeFileSync(path.join(bin, 'tap.js'), TAP);
    const distant = fs.mkdtempSync(path.join(os.tmpdir(), 'epip-remote-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(distant, 'README.md'), '# app\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feature/prix');
    fs.mkdirSync(path.join(distant, 'src'));
    fs.writeFileSync(path.join(distant, 'src', 'prix.js'), PRIX);
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'prix');
    const head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');

    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'epip-wd-'));
    workdir = path.join(parent, 'app');
    execFileSync('git', ['clone', '-q', distant, workdir], { stdio: 'pipe' });
    poserIdentiteGit(workdir);
    fs.writeFileSync(path.join(workdir, '.env'), 'SECRET_LOCAL=1\n');

    faux = creerFauxAgent(fs.mkdtempSync(path.join(os.tmpdir(), 'epip-agent-')));
    process.env.COPILOT_DRY_RUN = '0';
    await app.configure({ clone_path: fs.mkdtempSync(path.join(os.tmpdir(), 'epip-clones-')), agent_bin: faux.bin, probe_enabled: '1' });
    faux.jouer('bien');
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: distant })).body.id;
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/app', http_url_to_repo: distant }];
    app.state.mrs['grp/app'] = [{
      iid: 3, title: 'Prix', state: 'opened', source_branch: 'feature/prix', target_branch: 'main',
      web_url: 'https://gitlab.test/grp/app/-/merge_requests/3', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    await calme();
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 3).id;
    const v = await app.api('POST', '/api/verifiers', {
      name: 'tap-ip', kind: 'commands', commands: [`node ${path.join(bin, 'tap.js')}`], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'in_place', workdir, checkout_allowed: true }],
    });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    verifierId = v.body.id;
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: verifierId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await calme();
    const ver = app.db.prepare('SELECT verdict FROM verification ORDER BY id DESC LIMIT 1').get();
    assert.equal(ver.verdict, 'verified_pass');
  });

  after(async () => {
    try { await calme(); } catch { /* on coupe quand même */ }
    process.env.COPILOT_DRY_RUN = '1';
    await app.stop();
  });

  test('refusée tant que le poste ne l’autorise pas, puis sur un dossier qui porte du travail', async () => {
    assert.equal((await probeApi()).body.raison, 'en-place-desactive');
    await app.api('PUT', '/api/config', { probe_in_place_enabled: '1' });
    assert.equal((await probeApi()).body.ok, true);

    const avant = fs.readFileSync(path.join(workdir, 'README.md'), 'utf8');
    fs.writeFileSync(path.join(workdir, 'README.md'), `${avant}travail en cours\n`);
    try {
      const r = await app.api('POST', `/api/mrs/${mrId}/probe`, { verifier_id: verifierId });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'arbre-pas-propre');
      assert.equal(fs.readFileSync(path.join(workdir, 'README.md'), 'utf8'), `${avant}travail en cours\n`);
      assert.equal(git(workdir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    } finally { fs.writeFileSync(path.join(workdir, 'README.md'), avant); }
  });

  test('le déroulé : 2 sur 3, le dossier revient sur sa branche, propre, le .env à sa place, plus de note', async () => {
    const avant = etatDossier();
    const r = await app.api('POST', `/api/mrs/${mrId}/probe`, { verifier_id: verifierId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let v = null;
    await attendreServeur(async () => {
      v = (await app.api('GET', `/api/probes/${r.body.probe.id}`)).body;
      return !['queued', 'running'].includes(v.probe.status);
    }, 'l’épreuve se termine', 120000);
    await calme();
    assert.equal(v.probe.status, 'done', JSON.stringify(v.probe));
    assert.equal(v.probe.mode, 'in_place');
    assert.deepEqual([v.detected, v.total], [2, 3]);
    assert.equal(v.probe.restore_error, null);
    assert.deepEqual(etatDossier(), avant);
    assert.equal(fs.readFileSync(path.join(workdir, '.env'), 'utf8'), 'SECRET_LOCAL=1\n');
    assert.ok(!fs.existsSync(epreuve.cheminNote(r.body.probe.id)), 'la note de remise est partie');
    const dossier = path.dirname(epreuve.cheminNote(1));
    assert.equal(fs.statSync(dossier).mode & 0o777, 0o700);
  });

  test('au démarrage, une note restante : la cassure encore là est remise, sans commande', async () => {
    const probeId = app.db.prepare('SELECT id FROM verifier_probe ORDER BY id DESC LIMIT 1').get().id;
    const f = path.join(workdir, 'README.md');
    const orig = fs.readFileSync(f);
    const casse = Buffer.from(String(orig).replace('# app', '# APP'));
    epreuve.ecrireNote(probeId, { probe_id: probeId, workdir, racine: epreuve.ancrer(workdir), file: 'README.md', line: 1, head_sha: 'inconnu', ref_origine: 'main',
      original_b64: orig.toString('base64'), original_sha256: sha(orig), mutated_sha256: sha(casse) });
    fs.writeFileSync(f, casse);
    assert.equal(await epreuve.reprendreRemises(), 1);
    assert.equal(fs.readFileSync(f, 'utf8'), String(orig));
    assert.ok(!fs.existsSync(epreuve.cheminNote(probeId)));
    assert.equal(git(workdir, 'status', '--porcelain'), '');
  });

  test('au démarrage, un fichier devenu lien dur vers un fichier du poste n’est ni lu ni écrit : restore_error, la note reste', async () => {
    const probeId = app.db.prepare('SELECT id FROM verifier_probe ORDER BY id DESC LIMIT 1').get().id;
    const f = path.join(workdir, 'README.md');
    const orig = fs.readFileSync(f);
    const casse = Buffer.from(String(orig).replace('# app', '# APP'));
    // Le fichier du poste porte exactement la cassure : sans le refus, la remise y écrirait l'original.
    const victime = path.join(path.dirname(workdir), 'profil-du-poste');
    fs.writeFileSync(victime, casse);
    epreuve.ecrireNote(probeId, { probe_id: probeId, workdir, racine: epreuve.ancrer(workdir), file: 'README.md', line: 1, head_sha: 'inconnu', ref_origine: 'main',
      original_b64: orig.toString('base64'), original_sha256: sha(orig), mutated_sha256: sha(casse) });
    fs.unlinkSync(f);
    fs.linkSync(victime, f);
    try {
      assert.equal(await epreuve.reprendreRemises(), 1);
      assert.equal(fs.readFileSync(victime, 'utf8'), String(casse), 'le fichier du poste est intact');
      assert.ok(fs.existsSync(epreuve.cheminNote(probeId)), 'la note reste');
      assert.match((await app.api('GET', `/api/probes/${probeId}`)).body.probe.restore_error, /README\.md/);
    } finally {
      fs.unlinkSync(f);
      fs.writeFileSync(f, orig);
      fs.rmSync(epreuve.cheminNote(probeId), { force: true });
    }
  });

  test('au démarrage, un dossier remplacé par un lien depuis la cassure : rien n’est écrit au bout du lien, la note reste', async () => {
    const probeId = app.db.prepare('SELECT id FROM verifier_probe ORDER BY id DESC LIMIT 1').get().id;
    const orig = fs.readFileSync(path.join(workdir, 'README.md'));
    const casse = Buffer.from(String(orig).replace('# app', '# APP'));
    epreuve.ecrireNote(probeId, { probe_id: probeId, workdir, racine: epreuve.ancrer(workdir), file: 'README.md', line: 1, head_sha: 'inconnu', ref_origine: 'main',
      original_b64: orig.toString('base64'), original_sha256: sha(orig), mutated_sha256: sha(casse) });
    // Le dossier part ailleurs, un lien prend sa place vers un dossier du poste qui porte la cassure.
    const victime = fs.mkdtempSync(path.join(os.tmpdir(), 'epip-victime-'));
    fs.writeFileSync(path.join(victime, 'README.md'), casse);
    const range = `${workdir}.range`;
    fs.renameSync(workdir, range);
    fs.symlinkSync(victime, workdir);
    try {
      assert.equal(await epreuve.reprendreRemises(), 1);
      assert.equal(fs.readFileSync(path.join(victime, 'README.md'), 'utf8'), String(casse), 'rien n’est écrit au bout du lien');
      assert.ok(fs.existsSync(epreuve.cheminNote(probeId)), 'la note reste');
    } finally {
      fs.unlinkSync(workdir);
      fs.renameSync(range, workdir);
      fs.rmSync(epreuve.cheminNote(probeId), { force: true });
    }
    assert.equal(git(workdir, 'status', '--porcelain'), '');
  });

  test('au démarrage, un fichier modifié depuis la cassure n’est pas écrasé : restore_error, la note reste', async () => {
    const probeId = app.db.prepare('SELECT id FROM verifier_probe ORDER BY id DESC LIMIT 1').get().id;
    const f = path.join(workdir, 'README.md');
    const orig = fs.readFileSync(f);
    const casse = Buffer.from(String(orig).replace('# app', '# APP'));
    epreuve.ecrireNote(probeId, { probe_id: probeId, workdir, racine: epreuve.ancrer(workdir), file: 'README.md', line: 1, head_sha: 'inconnu', ref_origine: 'main',
      original_b64: orig.toString('base64'), original_sha256: sha(orig), mutated_sha256: sha(casse) });
    fs.writeFileSync(f, `${orig}une modification humaine\n`);
    try {
      assert.equal(await epreuve.reprendreRemises(), 1);
      assert.equal(fs.readFileSync(f, 'utf8'), `${orig}une modification humaine\n`, 'rien n’est écrit');
      assert.ok(fs.existsSync(epreuve.cheminNote(probeId)), 'la note reste');
      const p = (await app.api('GET', `/api/probes/${probeId}`)).body;
      assert.match(p.probe.restore_error, /README\.md/);
    } finally {
      fs.writeFileSync(f, orig);
      fs.rmSync(epreuve.cheminNote(probeId), { force: true });
    }
  });
});
