'use strict';
/* LA CHAÎNE DE VALIDATION PREND TEL QUEL UN DÉPÔT HORS SESSION. Un vérificateur couvre le dépôt de la session (A)
 * et un voisin (B) qui n'en fait pas partie. Ses commandes « dans chaque dépôt » ne vont que dans A ; B n'est préparé
 * que pour une commande « une fois » qui le désigne. Il n'est plus mis sur sa branche par défaut : il est lu dans
 * l'état où il est, sans fetch, sans checkout, sans restauration — base et branche.
 *   — non désigné : jamais préparé, rien n'y tourne ;
 *   — en place : dans le dossier déclaré, sur sa branche locale, modifications non commitées comprises ; le dossier
 *     n'a pas bougé après la passe, et le journal dit ce qui a été vu ;
 *   — worktree avec un clone local (sous une racine déclarée) : dans ce clone, tel quel ;
 *   — worktree sans clone local : le clone de Mergerie au commit où il se trouve, sans fetch ;
 *   — le dépôt de la session, lui, reste vérifié sur la base puis sur la branche poussée.
 * Agent en dry-run, git réel, un script qui note où il tourne et ce qu'il voit. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

describe('Chaîne de validation : un dépôt hors session pris tel quel', () => {
  let app; let a; let b; let aId; let bId; let vId; let bin; let racine; let monB; let monA; let n = 0;
  const trace = () => (fs.existsSync(path.join(bin, 'trace')) ? fs.readFileSync(path.join(bin, 'trace'), 'utf8') : '')
    .split('\n').filter(Boolean).map((l) => { const [depot, dir, branche, sha, sale] = l.split('|'); return { depot, dir, branche, sha, sale: sale === 'sale' }; });
  const deB = () => trace().filter((x) => x.depot === 'B');
  const deA = () => trace().filter((x) => x.depot === 'A');
  // Une session sur A, sa chaîne jusqu'au vert ; rend ses vérifications.
  const passe = async () => {
    fs.rmSync(path.join(bin, 'trace'), { force: true });
    n += 1;
    const t = await app.api('POST', '/api/tasks', {
      kind: 'code', prompt: `tel quel ${n}`, auto_push: true, verify_chain: [vId], targets: [{ repo_id: aId, branch: `ai/tel-quel-${n}` }],
    });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    await app.api('POST', `/api/tasks/${t.body.id}/run`);
    await attendreServeur(async () => ['passed', 'validated'].includes(((await app.api('GET', `/api/tasks/${t.body.id}/chaine`)).body || {}).status),
      'la chaîne va au vert', 90000);
    return app.db.prepare(`SELECT v.* FROM verification v JOIN verif_chaine c ON c.id = v.chaine_id WHERE c.task_id = ? ORDER BY v.id`).all(t.body.id);
  };
  const journal = (verifs) => verifs.map((v) => v.log_excerpt || '').join('\n');
  const cibleB = (v) => JSON.parse(v.targets_json).find((c) => c.repo_id === bId);
  // Dans chaque dépôt (A seulement), puis une fois dans B.
  const commandes = () => [path.join(bin, 'v.sh'), { command: path.join(bin, 'v.sh'), scope: 'global', repo_id: bId }];
  // Un mode pour tout le vérificateur : en place, A a aussi son dossier (un clone propre, hors de la racine locale).
  const verifier = (ligneB, cmds = commandes()) => app.api('PUT', `/api/verifiers/${vId}`, {
    name: 'voisin', kind: 'commands', commands: cmds, timeout_s: 60, run_base: 0,
    repos: [ligneB.mode === 'in_place' ? { repo_id: aId, mode: 'in_place', workdir: monA, checkout_allowed: true } : { repo_id: aId, mode: 'worktree' }, { repo_id: bId, ...ligneB }],
  });

  before(async () => {
    app = await startApp();
    await app.configure();
    a = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'a-')));
    b = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'b-')));
    fs.writeFileSync(path.join(a.work, 'A.txt'), 'a\n'); git(a.work, ['add', '-A']); git(a.work, ['commit', '-qm', 'A']); git(a.work, ['push', '-q', 'origin', 'main']);
    fs.writeFileSync(path.join(b.work, 'B.txt'), 'b\n'); git(b.work, ['add', '-A']); git(b.work, ['commit', '-qm', 'B']); git(b.work, ['push', '-q', 'origin', 'main']);
    aId = (await app.api('POST', '/api/repos', { url: a.url, project: 'grp/a' })).body.id;
    bId = (await app.api('POST', '/api/repos', { url: b.url, project: 'grp/b' })).body.id;
    // Mon clone de B, sous une racine locale : sur une branche à moi, jamais poussée, avec une modification en cours.
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'tel-quel-racine-'));
    monB = path.join(racine, 'b');
    execFileSync('git', ['clone', '-q', b.url, monB], { stdio: 'pipe' });
    git(monB, ['checkout', '-qb', 'ma-branche']);
    fs.writeFileSync(path.join(monB, 'B.txt'), 'b local\n'); git(monB, ['commit', '-qam', 'local']);
    fs.writeFileSync(path.join(monB, 'B.txt'), 'b en cours\n');
    monA = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tel-quel-a-')), 'a');
    execFileSync('git', ['clone', '-q', a.url, monA], { stdio: 'pipe' });
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'tel-quel-bin-'));
    fs.writeFileSync(path.join(bin, 'v.sh'), `#!/bin/sh
s=$(git status --porcelain --untracked-files=no | grep -q . && echo sale)
echo "$(test -f A.txt && echo A)$(test -f B.txt && echo B)|$(pwd -P)|$(git rev-parse --abbrev-ref HEAD)|$(git rev-parse HEAD)|$s" >> '${bin}/trace'
exit 0
`, { mode: 0o755 });
    vId = (await app.api('POST', '/api/verifiers', {
      name: 'voisin', kind: 'commands', commands: commandes(), timeout_s: 60, run_base: 0,
      repos: [{ repo_id: aId, mode: 'in_place', workdir: monA, checkout_allowed: true }, { repo_id: bId, mode: 'in_place', workdir: monB, checkout_allowed: true }],
    })).body.id;
    assert.ok(vId, 'vérificateur créé, en place pour ses deux dépôts');
  });
  after(async () => { if (app) await app.stop(); });

  test('en place : dans mon dossier, sur ma branche, modification comprise — et rien n’a bougé', async () => {
    const avant = git(monB, ['rev-parse', 'HEAD']);
    const verifs = await passe();
    const vus = deB();
    // Une fois par côté, par la commande « une fois » : la commande « dans chaque dépôt » n'y est pas allée.
    assert.equal(vus.length, 2, 'B vu à la base et à la branche, une fois chacune');
    for (const x of vus) {
      assert.equal(x.dir, fs.realpathSync(monB), 'dans mon dossier');
      assert.equal(x.branche, 'ma-branche', 'sur ma branche, pas sur la branche par défaut');
      assert.equal(x.sha, avant);
      assert.equal(x.sale, true, 'avec la modification non commitée');
    }
    assert.equal(git(monB, ['rev-parse', '--abbrev-ref', 'HEAD']), 'ma-branche', 'mon dossier n’a pas bougé');
    assert.equal(git(monB, ['rev-parse', 'HEAD']), avant);
    assert.equal(fs.readFileSync(path.join(monB, 'B.txt'), 'utf8'), 'b en cours\n', 'ma modification est intacte');
    assert.match(journal(verifs), /grp\/b \(hors session\) : pris tel quel dans .* ma-branche @ [0-9a-f]{12}, avec des modifications non commitées/);
    const c = cibleB(verifs[verifs.length - 1]);
    assert.equal(c.tel_quel, true);
    assert.equal(c.head_sha, avant, 'le rapport garde le commit vu');
    // Le dépôt de la session, lui : la base (main) puis la branche poussée.
    assert.deepEqual([...new Set(deA().map((x) => x.sha))], [git(a.bare, ['rev-parse', 'main']), git(a.bare, ['rev-parse', `ai/tel-quel-${n}`])]);
  });

  test('worktree avec un clone local : dans ce clone, tel quel', async () => {
    assert.equal((await verifier({ mode: 'worktree' })).status, 200);
    const r = await app.api('POST', '/api/local-roots', { path: racine });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const verifs = await passe();
    const vus = deB();
    assert.ok(vus.length >= 2);
    for (const x of vus) assert.deepEqual([x.dir, x.branche, x.sale], [fs.realpathSync(monB), 'ma-branche', true]);
    assert.equal(fs.readFileSync(path.join(monB, 'B.txt'), 'utf8'), 'b en cours\n');
    assert.equal(cibleB(verifs[0]).workdir, monB);
    await app.api('DELETE', `/api/local-roots/${r.body.id}`);
  });

  test('worktree sans clone local : le clone de Mergerie au commit où il est, sans fetch', async () => {
    await passe();   // le clone de Mergerie existe désormais
    const vu = deB()[0].sha;
    // B avance sur la forge : sans fetch, la chaîne ne le voit pas.
    fs.writeFileSync(path.join(b.work, 'B.txt'), 'b avance\n'); git(b.work, ['commit', '-qam', 'avance']); git(b.work, ['push', '-q', 'origin', 'main']);
    const verifs = await passe();
    const vus = deB();
    assert.ok(vus.length >= 2);
    for (const x of vus) {
      assert.notEqual(x.dir, fs.realpathSync(monB), 'pas dans mon dossier');
      assert.equal(x.sha, vu, 'le commit où était le clone, pas la nouvelle tête de la forge');
    }
    assert.notEqual(vu, git(b.bare, ['rev-parse', 'main']));
    assert.match(journal(verifs), /grp\/b \(hors session\) : pas de clone local, pris tel quel dans le clone de Mergerie, .* sans fetch/);
  });

  /* LE CAS COURANT : un vérificateur couvre plusieurs dépôts, la session n'en touche qu'un. La commande « dans chaque
     dépôt » ne tourne que dans celui de la session ; l'autre n'est ni préparé ni touché. */
  test('non désigné par une commande « une fois » : le voisin hors session n’est pas vérifié', async () => {
    assert.equal((await verifier({ mode: 'worktree' }, [path.join(bin, 'v.sh')])).status, 200);
    const verifs = await passe();
    assert.equal(deB().length, 0, 'rien n’a tourné dans B');
    assert.ok(deA().length >= 2, 'A vérifié à la base et à la branche');
    for (const v of verifs) assert.equal(cibleB(v), undefined, 'B ne fait pas partie de la vérification');
  });

  /* UNE VÉRIFICATION D'AVANT LA RÈGLE, relancée depuis son rapport : ses dépôts portent encore B tel quel, sans la
     marque « une fois seulement ». La relance applique la règle : B n'est pas repris, rien n'y tourne. */
  test('relancer depuis le rapport une vérification d’avant la règle : le voisin non désigné n’est pas repris', async () => {
    const verifs = await passe();
    const v = verifs[verifs.length - 1];
    const ancienne = [...JSON.parse(v.targets_json).filter((c) => c.repo_id !== bId),
      { repo_id: bId, mr_id: null, head_sha: null, base_sha: null, branch: null, tag: null, mode: 'worktree', tel_quel: true }];
    app.db.prepare('UPDATE verification SET targets_json = ? WHERE id = ?').run(JSON.stringify(ancienne), v.id);
    fs.rmSync(path.join(bin, 'trace'), { force: true });
    const r = await app.api('POST', `/api/verifications/${v.id}/relaunch`, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const id = r.body.verification ? r.body.verification.id : r.body.id;
    await attendreServeur(async () => !['queued', 'running'].includes((app.db.prepare('SELECT status FROM verification WHERE id = ?').get(id) || {}).status),
      'la relance se termine', 60000);
    assert.equal(deB().length, 0, 'rien n’a tourné dans B');
    assert.ok(deA().length >= 1, 'A vérifié');
    assert.equal(cibleB(app.db.prepare('SELECT * FROM verification WHERE id = ?').get(id)), undefined);
  });
});
