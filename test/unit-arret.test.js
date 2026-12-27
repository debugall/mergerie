'use strict';
/* CTRL-C PENDANT QU'UN TRAVAIL TOURNE — la décision (`src/core/arret.js`), jouée sans terminal : ce qui tourne, la
   question et l'arrêt sont injectés. Puis le vrai serveur, sans terminal : il s'arrête sans rien demander. */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { creerArret, REBOND_MS } = require('../src/core/arret');

function banc({ lignes = ['Review — MR 12'], tty = true, reponse = () => false } = {}) {
  const vu = { arrets: 0, dits: [], questions: 0 };
  let now = 1000;
  const surSignal = creerArret({
    enCours: () => (typeof lignes === 'function' ? lignes() : lignes),
    arreter: () => { vu.arrets += 1; },
    demander: () => { vu.questions += 1; return reponse(); },
    dire: (quoi, l) => vu.dits.push(l ? [quoi, l] : [quoi]),
    interactif: () => tty,
    maintenant: () => now,
  });
  return { vu, surSignal, avancer: (ms) => { now += ms; } };
}

describe('Arrêt du serveur — Ctrl-C pendant qu’un travail tourne', () => {
  test('rien ne tourne : Ctrl-C arrête, sans question', async () => {
    const b = banc({ lignes: [] });
    await b.surSignal('SIGINT');
    assert.deepEqual([b.vu.arrets, b.vu.questions], [1, 0]);
  });

  test('un travail tourne : la liste, la question ; « non » → Mergerie continue, et la question se repose au Ctrl-C suivant', async () => {
    const b = banc({ lignes: ['Review — MR 12', '2 jobs en attente dans la file'] });
    await b.surSignal('SIGINT');
    assert.deepEqual([b.vu.arrets, b.vu.questions], [0, 1]);
    assert.deepEqual(b.vu.dits, [['liste', ['Review — MR 12', '2 jobs en attente dans la file']], ['continue']]);
    b.avancer(5000);
    await b.surSignal('SIGINT');
    assert.deepEqual([b.vu.arrets, b.vu.questions], [0, 2]);
  });

  test('la ligne d’un job reprend un titre écrit par quelqu’un d’autre : rien ne pilote le terminal', async () => {
    const b = banc({ lignes: ['Review — \u001b[2J\u001b[1;1H\u001b]0;pwn\u0007Tout va bien\r\nligne 2', 'x\u202egnp.exe\u2066', '\u0007\u001b'] });
    await b.surSignal('SIGINT');
    const [, lignes] = b.vu.dits[0];
    assert.deepEqual(lignes, ['Review — [2J [1;1H ]0;pwn Tout va bien ligne 2', 'x gnp.exe'], 'ni échappement, ni retour chariot, ni marque bidirectionnelle ; une ligne vide disparaît');
    // eslint-disable-next-line no-control-regex
    for (const l of lignes) assert.doesNotMatch(l, /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/);
    const long = banc({ lignes: ['a'.repeat(500)] });
    await long.surSignal('SIGINT');
    assert.equal(long.vu.dits[0][1][0].length, 160);
  });

  test('« oui » → arrêt', async () => {
    const b = banc({ reponse: () => true });
    await b.surSignal('SIGINT');
    assert.deepEqual([b.vu.arrets, b.vu.questions], [1, 1]);
    assert.deepEqual(b.vu.dits.map((x) => x[0]), ['liste']);
  });

  test('un second Ctrl-C pendant la question : arrêt, sans attendre la réponse', async () => {
    let repondre;
    const b = banc({ reponse: () => new Promise((r) => { repondre = r; }) });
    const premiere = b.surSignal('SIGINT');
    b.avancer(2000);
    await b.surSignal('SIGINT');
    assert.equal(b.vu.arrets, 1);
    assert.equal(b.vu.questions, 1, 'la question n’est pas reposée');
    repondre(false);
    await premiere;
  });

  test('deux SIGINT à quelques millisecondes (le terminal ET le lanceur `mergerie`) n’en font qu’un', async () => {
    let repondre;
    const b = banc({ reponse: () => new Promise((r) => { repondre = r; }) });
    const premiere = b.surSignal('SIGINT');
    b.avancer(REBOND_MS - 1);
    await b.surSignal('SIGINT');
    assert.equal(b.vu.arrets, 0, 'le relais du lanceur ne vaut pas confirmation');
    repondre(false);
    await premiere;
    assert.equal(b.vu.arrets, 0);
  });

  test('sans terminal, ou sur SIGTERM : arrêt immédiat, même si un travail tourne', async () => {
    const service = banc({ tty: false });
    await service.surSignal('SIGINT');
    assert.deepEqual([service.vu.arrets, service.vu.questions], [1, 0]);
    const superviseur = banc();
    await superviseur.surSignal('SIGTERM');
    assert.deepEqual([superviseur.vu.arrets, superviseur.vu.questions], [1, 0]);
  });

  test('ne jamais empêcher l’arrêt : lire ce qui tourne échoue, ou la question échoue → on arrête', async () => {
    const casse = banc({ lignes: () => { throw new Error('base fermée'); } });
    await casse.surSignal('SIGINT');
    assert.equal(casse.vu.arrets, 1);
    const muet = banc({ reponse: () => { throw new Error('terminal fermé'); } });
    await muet.surSignal('SIGINT');
    assert.equal(muet.vu.arrets, 1);
  });

  test('le vrai serveur, sans terminal : SIGINT l’arrête, code 0, sans rien demander', async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-arret-'));
    const env = { ...process.env, MERGERIE_DATA_DIR: dataDir, PORT: '0', HOST: '127.0.0.1', COPILOT_DRY_RUN: '1' };
    delete env.MERGERIE_DEMO;
    const child = spawn(process.execPath, [path.join(__dirname, '..', 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let sortie = '';
    child.stdout.on('data', (c) => { sortie += c; });
    child.stderr.on('data', (c) => { sortie += c; });
    const fin = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
    // Prêt : il a dit son adresse.
    const debut = Date.now();
    while (!/https?:\/\/(127\.0\.0\.1|localhost)/.test(sortie)) {
      if (Date.now() - debut > 60000 || child.exitCode !== null) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(sortie, /https?:\/\/(127\.0\.0\.1|localhost)/, sortie);
    child.kill('SIGINT');
    const r = await Promise.race([fin, new Promise((resolve) => setTimeout(() => resolve(null), 15000))]);
    if (!r) child.kill('SIGKILL');
    assert.ok(r, 'le serveur s’est arrêté');
    assert.equal(r.code, 0, sortie);
    assert.doesNotMatch(sortie, /\[o\/N\]|\[y\/N\]/);
  });
});
