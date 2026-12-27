'use strict';
/* LA FORGE DERRIÈRE UN VPN PAS ENCORE CONNECTÉ — de bout en bout.
 *
 * La fausse forge est jointe à travers un relais TCP que le test ferme (« VPN déconnecté » : connexion refusée) puis
 * rouvre sur le même port (« VPN connecté »). Ce qui se prouve :
 *   - pendant la coupure : l'état le dit, la découverte ne lit ni n'écrit rien et ne se dit pas faite, un appel à la
 *     forge est refusé TOUT DE SUITE avec un message clair, un pipeline horaire ne consomme pas son créneau ;
 *   - au retour : l'état se répare, les deux événements sont partis, la découverte de reprise a tourné, le créneau
 *     reporté part une seule fois — même passé la tolérance d'un créneau manqué ;
 *   - à l'écran : la bannière apparaît, « Réessayer » sonde, elle disparaît au retour. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');

/* Un relais TCP vers la fausse forge : `couper()` ferme l'écoute et les connexions, `retablir()` rouvre le même port. */
function relais(cible) {
  const u = new URL(cible);
  const ouvertes = new Set();
  let serveur = null; let port = 0;
  const ecouter = () => new Promise((ok, ko) => {
    serveur = net.createServer((client) => {
      const amont = net.connect(Number(u.port), u.hostname);
      ouvertes.add(client); ouvertes.add(amont);
      const fin = () => { client.destroy(); amont.destroy(); ouvertes.delete(client); ouvertes.delete(amont); };
      client.on('error', fin); amont.on('error', fin); client.on('close', fin); amont.on('close', fin);
      client.pipe(amont); amont.pipe(client);
    });
    serveur.on('error', ko);
    serveur.listen(port, '127.0.0.1', () => { port = serveur.address().port; ok(); });
  });
  const couper = () => new Promise((ok) => { for (const s of ouvertes) s.destroy(); if (!serveur) return ok(); serveur.close(() => ok()); serveur = null; });
  return { ouvrir: ecouter, retablir: ecouter, couper, url: () => `http://127.0.0.1:${port}` };
}

describe('Forge injoignable (VPN pas encore connecté)', () => {
  let app; let r; let repoId; let noeudsTest; let navigateur; let events; let declencheurs; let donnees; let stock; let moteur;
  const projet = 'grp/vpn';
  const vus = [];
  const forges = async () => (await app.api('GET', '/api/status')).body.forges;
  const sonder = async () => (await app.api('POST', '/api/forges/sonder')).body.forges;

  before(async () => {
    app = await startApp();
    r = relais(app.gitlabUrl);
    await r.ouvrir();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure({ gitlab_url: r.url() });
    const repo = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'vpn-')));
    repoId = (await app.api('POST', '/api/repos', { url: repo.url, project: projet })).body.id;
    app.state.mrs[projet] = [{ iid: 7, title: 'MR ouverte', state: 'opened', source_branch: 'feature/x', target_branch: 'main', sha: 'a'.repeat(40), web_url: 'https://gitlab.test/x/7', author: { name: 'Ada', username: 'ada' } }];
    /* eslint-disable global-require */
    events = require('../src/core/events');
    ({ declencheurs, donnees, stock, moteur } = require('../src/jobs/pipeline'));
    noeudsTest = require('./helpers/pipeline-noeuds').installer();
    /* eslint-enable global-require */
    events.on('forge.unreachable', (p) => { vus.push(`coupee:${p.forge}:${p.code}`); });
    events.on('forge.reachable', (p) => { vus.push(`revenue:${p.forge}`); });
  });
  after(async () => {
    if (stock) stock.horloge.maintenant = () => new Date();
    if (navigateur) await navigateur.close();
    if (app) await app.stop();
    if (r) await r.couper();
  });

  test('forge joignable : l’état le dit, et une découverte lit ses merge requests', async () => {
    const [f] = await sonder();
    assert.equal(f.nom, 'GitLab');
    assert.equal(f.etat, 'joignable');
    const d = (await app.api('POST', '/api/discover')).body;
    assert.equal(d.found, 1, JSON.stringify(d));
    assert.deepEqual(d.injoignables, []);
    assert.ok((await app.api('GET', '/api/status')).body.lastDiscoveryAt);
  });

  test('coupure : injoignable, la découverte saute sans rien fermer ni se dire faite, un appel à la forge est refusé tout de suite', async () => {
    const avant = (await app.api('GET', '/api/status')).body.lastDiscoveryAt;
    await r.couper();
    const [f] = await sonder();
    assert.equal(f.etat, 'injoignable');
    assert.ok(['ECONNREFUSED', 'ECONNRESET'].includes(f.code), f.code);
    const t0 = Date.now();
    const d = (await app.api('POST', '/api/discover')).body;
    assert.ok(Date.now() - t0 < 5000, 'pas d’attente réseau : la forge est connue injoignable');
    assert.deepEqual(d.injoignables, [projet]);
    assert.deepEqual(d.errors, [], 'une coupure n’est pas une erreur par dépôt');
    assert.equal((await app.api('GET', '/api/status')).body.lastDiscoveryAt, avant, 'ce tour n’a rien lu : il ne se dit pas fait');
    const mr = app.db.prepare('SELECT closed_seen FROM mr WHERE repo_id = ? AND iid = 7').get(repoId);
    assert.ok(!mr.closed_seen, 'la merge request ouverte n’est pas tenue pour disparue');
    // Un appel direct à la forge : refus immédiat, message qui nomme la forge et le VPN.
    // eslint-disable-next-line global-require
    const forge = require('../src/forge'); const { getConfig } = require('../src/data/config');
    const t1 = Date.now();
    await assert.rejects(forge.clientFor({ forge: 'gitlab' }).listOpenMRs(getConfig(), projet), (e) => e.code === 'FORGE_INJOIGNABLE' && /GitLab/.test(e.message) && /VPN/.test(e.message));
    assert.ok(Date.now() - t1 < 3000);
    await attendreServeur(async () => vus.some((x) => x.startsWith('coupee:GitLab:')), 'l’événement forge.unreachable est parti', 10000);
  });

  test('coupure : un pipeline horaire ne consomme pas son créneau — reporté, dit une fois au journal', async () => {
    const n = (cle, type, col, params = {}) => ({ cle, type, nom: cle, col, lig: 0, params });
    const definition = { format: 1, formulaire: [], noeuds: [n('depart', 'declencheur.horaire', 0, { horaire: 'daily 07:00', depots: [{ depot: `gitlab:${projet}`, head: 'main' }] }), n('a', 'test.etape', 1)], fleches: [{ id: 'f1', de: 'depart', issue: 'fait', vers: 'a' }] };
    const p = (await app.api('POST', '/api/pipelines', { name: 'Horaire sous VPN', definition })).body;
    assert.equal((await app.api('PUT', `/api/pipelines/${p.uid}`, { enabled: true })).status, 200);
    const le = (h, m) => new Date(2026, 10, 30, h, m, 0, 0);
    donnees.ecrireTrigger(p.uid, { depuis: le(6, 0).toISOString() });
    const runs = () => app.db.prepare('SELECT id FROM pipeline_run WHERE pipeline_uid = ?').all(p.uid);
    const tick = async (d) => { stock.horloge.maintenant = () => new Date(d.getTime()); const partis = await declencheurs.tickHoraires(d); await moteur.repos(); return partis; };
    assert.deepEqual(await tick(le(7, 1)), []);
    assert.deepEqual(await tick(le(7, 2)), []);
    assert.equal(runs().length, 0);
    const trigger = donnees.parUid(p.uid).trigger;
    assert.ok(trigger.reporte, 'le créneau est noté reporté');
    assert.ok(!trigger.dernier_creneau, 'et pas consommé');
    assert.equal(declencheurs.lireJournal(p.uid).filter((l) => /report/i.test(l.texte)).length, 1, 'dit une fois, pas à chaque minute');

    // LE VPN SE CONNECTE, 40 minutes après l'heure : le créneau reporté part quand même, une seule fois.
    await r.retablir();
    assert.equal((await sonder())[0].etat, 'joignable');
    noeudsTest.programmer('a', { issue: 'fait' });
    assert.equal((await tick(le(7, 40))).length, 1, 'rattrapé au retour, passé la tolérance d’un créneau manqué');
    assert.deepEqual(await tick(le(7, 41)), [], 'une seule fois');
    assert.equal(runs().length, 1);
    assert.ok(!donnees.parUid(p.uid).trigger.reporte);
  });

  test('retour : l’événement part, et la découverte de reprise tourne toute seule', async () => {
    await attendreServeur(async () => vus.includes('revenue:GitLab'), 'l’événement forge.reachable est parti', 10000);
    assert.deepEqual(vus.filter((x) => x.startsWith('coupee')).length, 1, 'une fois par coupure');
    const avant = (await app.api('GET', '/api/status')).body.lastDiscoveryAt;
    // Une seconde coupure puis un retour : la découverte de reprise pose une date plus récente, sans que personne la demande.
    await r.couper(); assert.equal((await sonder())[0].etat, 'injoignable');
    await r.retablir(); assert.equal((await sonder())[0].etat, 'joignable');
    await attendreServeur(async () => { const s = (await app.api('GET', '/api/status')).body.lastDiscoveryAt; return !!s && s !== avant; }, 'la découverte de reprise a tourné', 30000);
    assert.equal((await forges())[0].etat, 'joignable');
  });

  test('à l’écran : la bannière dit la coupure, « Réessayer » sonde, elle disparaît au retour', { skip: navigateurDispo().dispo ? false : MSG_NAVIGATEUR }, async () => {
    navigateur = await lancerNavigateur();
    const page = await navigateur.newPage();
    const erreurs = [];
    page.on('pageerror', (x) => erreurs.push(x.message));
    await page.goto(app.base);
    await page.locator('nav button[data-tab]').first().waitFor();
    assert.equal(await page.locator('#forgeBanner').isHidden(), true, 'forge joignable : pas de bannière');
    await r.couper();
    await sonder();
    await page.evaluate(() => refreshStatus());
    await page.locator('#forgeBanner').waitFor({ state: 'visible' });
    assert.match(await page.locator('#forgeBannerText').textContent(), /GitLab.*VPN/);
    // « Réessayer » pendant la coupure : toujours là.
    await page.locator('#forgeBannerRetry').click();
    await page.waitForFunction(() => !document.querySelector('#forgeBannerRetry').disabled);
    assert.equal(await page.locator('#forgeBanner').isVisible(), true);
    // Le VPN se connecte : « Réessayer » la fait disparaître.
    await r.retablir();
    await page.locator('#forgeBannerRetry').click();
    await page.locator('#forgeBanner').waitFor({ state: 'hidden' });
    assert.deepEqual(erreurs, []);
    await page.close();
  });
});
