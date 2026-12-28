'use strict';
/* `core/joignable.js` — l'état « joignable / injoignable » d'un hôte, sans réseau : la sonde est une fonction du test.
   Ce qui se prouve : une erreur réseau d'un appel réel n'est crue qu'après la sonde ; pendant la coupure `garde`
   refuse tout de suite, et se répare à la première demande une fois l'hôte revenu ; un hôte jamais déclaré passe. */
const { test, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'joignable-'));
const j = require('../src/core/joignable');

const reseau = (code) => Object.assign(new Error(`connect ${code}`), { code });
let etatSonde; let sondes;
const sonde = async () => { sondes += 1; if (etatSonde) throw etatSonde; };
beforeEach(() => { j.oublier(); etatSonde = null; sondes = 0; });

test('hoteDe : https, ssh, forme scp, jeton dans l’adresse — et rien pour un chemin local', () => {
  assert.equal(j.hoteDe('https://gitlab.corp.example/api/v4'), 'gitlab.corp.example');
  assert.equal(j.hoteDe('https://oauth2:secret@GitLab.corp.example/grp/app.git'), 'gitlab.corp.example');
  assert.equal(j.hoteDe('ssh://git@gitlab.corp.example:2222/grp/app.git'), 'gitlab.corp.example');
  assert.equal(j.hoteDe('git@gitlab.corp.example:grp/app.git'), 'gitlab.corp.example');
  for (const local of ['/tmp/depot/origin.git', './origin.git', 'file:///tmp/x.git', 'C:\\depots\\x', '']) assert.equal(j.hoteDe(local), null, local);
});

test('codeReseau : le code de l’erreur, ou ce que git et ssh disent — jamais un refus ni un certificat', () => {
  assert.equal(j.codeReseau(reseau('ENOTFOUND')), 'ENOTFOUND');
  assert.equal(j.codeReseau(new Error('fatal: unable to access \'https://h/x.git/\': Could not resolve host: h')), 'ENOTFOUND');
  assert.equal(j.codeReseau(new Error('ssh: connect to host h port 22: Operation timed out')), 'ETIMEDOUT');
  assert.equal(j.codeReseau(new Error('ssh: connect to host h port 22: Connection refused')), 'ECONNREFUSED');
  assert.equal(j.codeReseau(new Error('remote: HTTP Basic: Access denied')), null);
  assert.equal(j.codeReseau(reseau('UNABLE_TO_VERIFY_LEAF_SIGNATURE')), null);
});

test('un hôte jamais déclaré n’a pas d’état : garde le laisse passer', async () => {
  await j.garde('https://inconnu.example/x');
  j.noter('https://inconnu.example/x', reseau('ECONNREFUSED'));
  assert.equal(j.injoignable('https://inconnu.example/x'), false);
  assert.deepEqual(j.tous(), []);
});

test('une erreur réseau d’un appel réel n’est crue qu’après la sonde de confirmation', async () => {
  j.declarer('https://forge.example/api', { nom: 'GitLab', sonde });
  // La sonde répond : une connexion coupée une fois n'est pas une forge injoignable.
  j.noter('https://forge.example/api/projects', reseau('ECONNRESET'));
  assert.equal(await j.sonder('https://forge.example'), 'joignable');
  // La sonde échoue aussi : injoignable, avec son code.
  etatSonde = reseau('ETIMEDOUT');
  j.noter('https://forge.example/api/projects', reseau('ETIMEDOUT'));
  assert.equal(await j.sonder('https://forge.example'), 'injoignable');
  assert.equal(j.tous()[0].code, 'ETIMEDOUT');
  // Une erreur qui n'est pas du réseau (401) ne dit rien.
  j.oublier(); etatSonde = null; sondes = 0;
  j.declarer('https://forge.example/api', { nom: 'GitLab', sonde });
  j.noter('https://forge.example/api', new Error('401 Unauthorized'));
  assert.equal(sondes, 0);
});

test('pendant la coupure, garde refuse tout de suite ; l’hôte revenu, elle se répare à la première demande', async () => {
  const vus = [];
  j.surChangement((e) => vus.push(`${e.avant}>${e.etat}`));
  j.declarer('https://forge.example/api', { nom: 'GitLab', sonde });
  etatSonde = reseau('ECONNREFUSED');
  await j.sonder('https://forge.example/api');
  const avant = sondes;
  await assert.rejects(j.garde('git@forge.example:grp/app.git'), (e) => e.code === 'FORGE_INJOIGNABLE' && e.status === 503 && /GitLab/.test(e.message) && /ECONNREFUSED/.test(e.message));
  assert.equal(sondes, avant, 'sondé il y a un instant : pas de nouvelle sonde, un refus immédiat');
  assert.equal(j.unInjoignable(), true);
  // Le VPN se connecte : un appel réel qui aboutit réhabilite l'hôte sans attendre la sonde.
  j.noter('https://forge.example/api/x', null);
  await j.garde('https://forge.example/api/x');
  assert.equal(j.injoignable('https://forge.example'), false);
  assert.deepEqual(vus, ['inconnu>injoignable', 'injoignable>joignable']);
});

test('alias : l’API et les clones d’un même service partagent un état, compté une fois', async () => {
  j.declarer('https://api.github.com', { nom: 'GitHub', sonde, alias: ['https://github.com'] });
  etatSonde = reseau('ENOTFOUND');
  await j.sonder('https://api.github.com');
  assert.equal(j.injoignable('git@github.com:org/app.git'), true);
  assert.equal(j.tous().length, 1);
  j.retenir([]);
  assert.equal(j.injoignable('https://github.com/org/app'), false, 'retiré de la configuration : oublié');
});

test('une sonde qui lève autre chose qu’une erreur réseau (certificat) a joint l’hôte', async () => {
  j.declarer('https://forge.example', { nom: 'GitLab', sonde });
  etatSonde = reseau('SELF_SIGNED_CERT_IN_CHAIN');
  assert.equal(await j.sonder('https://forge.example'), 'joignable');
});
