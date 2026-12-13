'use strict';
/* RELANCER UNE VÉRIFICATION SANS REJOUER CE QUI A DÉJÀ RÉUSSI.
 *
 * Une commande cochée « Ne pas rejouer » (`skip_if_passed`) qui a fini en 0 n'est pas relancée par « Relancer » :
 * son résultat est repris du run précédent — à condition que les commits n'aient pas bougé. « Tout relancer »
 * rejoue tout. Le test compte les passages de la commande cochée dans un fichier : c'est la preuve qu'elle n'a
 * pas tourné, pas seulement qu'un libellé le dit.
 */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const {
  startApp, poserIdentiteGit, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR,
} = require('./helpers/app');

describe('Relancer une vérification en reprenant les commandes réussies', () => {
  let app; let repoId; let bin; let distant; let git; let verifier;
  let compteur; let feu;

  before(async () => {
    app = await startApp();
    bin = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-bin-'));
    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'vr-depot-'));
    compteur = path.join(bin, 'passages.txt');
    feu = path.join(bin, 'vert');
    git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'un\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'un');
    await app.configure();
    repoId = (await app.api('POST', '/api/repos', { project: 'grp/app', url: distant })).body.id;
    const script = (nom, corps) => {
      const p = path.join(bin, `${nom}.sh`);
      fs.writeFileSync(p, `#!/bin/sh\n${corps}\n`, { mode: 0o755 });
      return p;
    };
    // La première commande compte ses passages ; la seconde est verte quand le fichier « vert » existe.
    const r = await app.api('POST', '/api/verifiers', {
      name: 'intégration', kind: 'commands', timeout_s: 60, run_base: 1,
      commands: [script('preparer', `echo passage >> '${compteur}'`), script('tester', `test -f '${feu}'`)],
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    verifier = r.body;
  });
  after(async () => { await app.stop(); });

  const passages = () => (fs.existsSync(compteur) ? fs.readFileSync(compteur, 'utf8').trim().split('\n').length : 0);
  async function attendre(id) {
    for (let i = 0; i < 1200; i += 1) {
      const { body } = await app.api('GET', `/api/verifications/${id}`);
      if (body.status === 'done' || body.status === 'error') {
        // Le job qui porte la vérification tient le verrou du dépôt : on attend qu'il soit libéré.
        for (let j = 0; j < 600; j += 1) {
          const { body: st } = await app.api('GET', '/api/status');
          if (!st.running && !st.queued) break;
          await new Promise((r) => setTimeout(r, 50));
        }
        return body;
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('la vérification ne se termine pas');
  }
  // La plus récente vérification de ce vérificateur, plus récente que `apres`.
  async function suivante(apres) {
    for (let i = 0; i < 600; i += 1) {
      const { body } = await app.api('GET', '/api/verifications');
      const liste = Array.isArray(body) ? body : (body.verifications || body.items || []);
      const v = liste.filter((x) => x.verifier_id === verifier.id && x.id > apres).sort((a, b) => b.id - a.id)[0];
      if (v) return attendre(v.id);
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('aucune nouvelle vérification');
  }
  const lancerBranche = async () => {
    const r = await app.api('POST', '/api/verify/branches', { verifier_id: verifier.id, targets: [{ repo_id: repoId, branch: 'main' }] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return attendre(r.body.verification.id);
  };

  test('à l’écran : « Ne pas rejouer » se coche par commande, s’enregistre et se voit sur la carte', { skip: !navigateurDispo() && MSG_NAVIGATEUR }, async () => {
    const nav = await lancerNavigateur();
    const page = await nav.newPage();
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.locator('[data-tab="admin"]').click();
      await page.waitForLoadState('networkidle');
      await page.locator('#tab-admin .subnav [data-sub="verifiers"]').click();
      await page.locator(`#verifierList .card[data-id="${verifier.id}"] [data-vedit]`).click();
      await page.waitForSelector('#verifierForm:not([hidden]) #verifierCommandList .vc-row');
      assert.deepEqual(await page.$$eval('#verifierCommandList .vc-skip-box', (bs) => bs.map((b) => b.checked)), [false, false], 'décochée par défaut : tout est rejoué');
      await page.locator('#verifierCommandList .vc-row').first().locator('.vc-skip-box').click();
      const envoyer = page.locator('#verifierForm button[type="submit"]');
      await envoyer.evaluate((b) => b.scrollIntoView({ block: 'center' }));
      await envoyer.click();
      for (let i = 0; i < 200; i += 1) {
        const { body } = await app.api('GET', '/api/verifiers');
        const v = body.find((x) => x.id === verifier.id);
        if (v && v.commands[0].skip_if_passed === 1) break;
        await new Promise((r) => setTimeout(r, 50));
      }
      const { body } = await app.api('GET', '/api/verifiers');
      assert.deepEqual(body.find((x) => x.id === verifier.id).commands.map((c) => c.skip_if_passed), [1, 0]);
      await page.locator(`#verifierList .card[data-id="${verifier.id}"] .vc-reprise-tag`).waitFor();
      assert.equal(await page.locator(`#verifierList .card[data-id="${verifier.id}"] .vc-reprise-tag`).count(), 1, 'une seule commande marquée');
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); }
  });

  test('à l’écran : rouge, puis « Relancer » ne rejoue pas la commande cochée qui avait réussi', { skip: !navigateurDispo() && MSG_NAVIGATEUR }, async () => {
    const rouge = await lancerBranche();
    assert.equal(rouge.verdict, 'verified_fail');
    assert.equal(passages(), 1);
    assert.equal(rouge.reprise_possible, true);

    const nav = await lancerNavigateur();
    const page = await nav.newPage();
    const erreurs = [];
    page.on('pageerror', (e) => erreurs.push(e.message));
    try {
      await page.goto(app.base);
      await page.waitForLoadState('networkidle');
      // Le rapport s'ouvre depuis la todo d'un rouge, sinon depuis Git → Vérificateur : ici par son lien direct.
      await page.evaluate((id) => openVerifyReport(id), rouge.id);
      const relancer = page.locator(`#verifyReport [data-vrelance="${rouge.id}"][data-reprise="1"]`);
      await relancer.waitFor();
      assert.equal(await page.locator(`#verifyReport [data-vrelance="${rouge.id}"][data-reprise="0"]`).textContent(), ' Tout relancer');
      fs.writeFileSync(feu, '');   // la cause du rouge est réparée
      await relancer.click();
      await page.waitForSelector('#verifyModal', { state: 'hidden' });
      const reprise = await suivante(rouge.id);
      assert.equal(reprise.verdict, 'verified_pass');
      assert.equal(passages(), 1, 'la commande cochée qui avait réussi n’a pas tourné');
      assert.equal(reprise.reprise_de, rouge.id);
      assert.deepEqual(reprise.head_run.commands.map((c) => [c.code, c.reprise_de || null]), [[0, rouge.id], [0, null]]);
      assert.match(reprise.log_excerpt, /reprise du run de la vérification #\d+/);

      // Le rapport le montre : la commande reprise porte « reprise #N ».
      await page.evaluate((id) => openVerifyReport(id), reprise.id);
      await page.locator('#verifyReport .vc-reprise-tag').waitFor();
      assert.equal(await page.locator('#verifyReport .vc-reprise-tag').textContent(), `reprise #${rouge.id}`);
      assert.equal(await page.locator('#verifyReport [data-vrelance]').count(), 0, 'un vert ne se relance pas d’ici');
      assert.deepEqual(erreurs, []);
    } finally { await nav.close(); fs.rmSync(feu, { force: true }); }
  });

  test('« Tout relancer » rejoue la commande cochée', async () => {
    const rouge = await lancerBranche();
    assert.equal(rouge.verdict, 'verified_fail');
    const avant = passages();
    const r = await app.api('POST', `/api/verifications/${rouge.id}/relaunch`, { reprise: false });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const d = await attendre(r.body.verification.id);
    assert.equal(passages(), avant + 1);
    assert.equal(d.reprise_de, null);
    assert.ok(d.head_run.commands.every((c) => !c.reprise_de));
  });

  test('un commit de plus : « Relancer » rejoue tout, un vert sur l’ancien code ne prouve rien', async () => {
    const rouge = await lancerBranche();
    assert.equal(rouge.verdict, 'verified_fail');
    fs.writeFileSync(path.join(distant, 'a.txt'), 'deux\n');
    git(distant, 'commit', '-qam', 'deux');
    const avant = passages();
    const r = await app.api('POST', `/api/verifications/${rouge.id}/relaunch`, { reprise: true });
    const d = await attendre(r.body.verification.id);
    assert.equal(passages(), avant + 1, 'la commande cochée a tourné sur le nouveau commit');
    assert.notEqual(d.targets[0].head_sha, rouge.targets[0].head_sha, 'la relance lit la branche à son commit du moment');
    assert.match(d.log_excerpt, /les commits ont changé depuis la vérification #\d+/);
  });

  test('une vérification arrêtée en erreur garde ce qui avait réussi pour la relance', async () => {
    // La seconde commande dépasse le délai : erreur, mais la première avait réussi.
    await app.api('PUT', `/api/verifiers/${verifier.id}`, { timeout_s: 10 });
    fs.writeFileSync(path.join(bin, 'tester.sh'), `#!/bin/sh\nsleep 30\n`, { mode: 0o755 });
    const erreur = await lancerBranche();
    assert.equal(erreur.status, 'error');
    fs.writeFileSync(path.join(bin, 'tester.sh'), `#!/bin/sh\nexit 0\n`, { mode: 0o755 });
    await app.api('PUT', `/api/verifiers/${verifier.id}`, { timeout_s: 60 });
    const avant = passages();
    const r = await app.api('POST', `/api/verifications/${erreur.id}/relaunch`, { reprise: true });
    const d = await attendre(r.body.verification.id);
    assert.equal(d.verdict, 'verified_pass');
    assert.equal(passages(), avant, 'la commande qui avait réussi avant le délai n’a pas tourné');
  });

  test('la relance d’une vérification inconnue est refusée', async () => {
    const r = await app.api('POST', '/api/verifications/999999/relaunch', { reprise: true });
    assert.equal(r.status, 400);
  });
});
