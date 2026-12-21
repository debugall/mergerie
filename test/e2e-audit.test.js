'use strict';
/* LE JOURNAL D'AUDIT ET SON EXPÉDITION (secu_action_plan.md, P6).
 *
 *   - sans clé `audit` dans la politique, rien : ni fichier, ni connexion ;
 *   - avec : les événements attendus, corrélés (utilisateur, dépôt, commit), dans un journal chaîné ;
 *   - aucun secret dans l'audit — un jeton connu, posé dans la configuration, un prompt et une erreur ;
 *   - un collecteur syslog TLS reçoit ; coupé, la file attend, puis se vide ; pleine, elle écarte et le dit ;
 *   - un SIEM injoignable ne retient ni un geste, ni l'arrêt ;
 *   - une ligne modifiée à la main est détectée (`mergerie audit verifier`) ; un second processus n'écrit pas. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const tls = require('node:tls');
const https = require('node:https');
const { execFileSync, spawnSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp, poserIdentiteGit, attendreServeur, ROOT } = require('./helpers/app');
const { creerFauxAgent } = require('./helpers/faux-agent');

// Des jetons FACTICES, assemblés à l'exécution : leur forme suffit à la détection, et aucun scanner ne les prend pour vrais.
const JETON = ['glpat', 'AUDITaudit0123456789xyz'].join('-');
const JETON_GH = `ghp_${'Audit'.repeat(6)}012345`;

/* Un certificat jetable pour le collecteur (openssl : présent sur macOS et dans node:22). */
function certificat() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-tls-'));
  const r = spawnSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=localhost',
    '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'pipe' });
  if (r.status !== 0) return null;
  return { key: fs.readFileSync(path.join(dir, 'k.pem'), 'utf8'), cert: fs.readFileSync(path.join(dir, 'c.pem'), 'utf8') };
}

/* Un collecteur syslog TLS (RFC 5425 : trames « longueur message »). */
function collecteur(cle) {
  const recus = [];
  const sockets = new Set();
  const serveur = tls.createServer({ key: cle.key, cert: cle.cert }, (s) => {
    sockets.add(s);
    let tampon = Buffer.alloc(0);   // en OCTETS : la longueur RFC 5425 compte des octets, pas des caractères
    s.on('data', (d) => {
      tampon = Buffer.concat([tampon, d]);
      for (;;) {
        const m = /^(\d+) /.exec(tampon.toString('latin1', 0, 12));
        if (!m || tampon.length < m[0].length + Number(m[1])) break;
        const msg = tampon.toString('utf8', m[0].length, m[0].length + Number(m[1]));
        tampon = tampon.subarray(m[0].length + Number(m[1]));
        recus.push(JSON.parse(msg.slice(msg.indexOf('{'))));
      }
    });
    s.on('close', () => sockets.delete(s));
  });
  return {
    recus,
    ecouter: (port = 0) => new Promise((r) => serveur.listen(port, '127.0.0.1', () => r(serveur.address().port))),
    fermer: () => new Promise((r) => { for (const s of sockets) s.destroy(); serveur.close(() => r()); }),
  };
}

const cle = certificat();

describe('Audit (P6)', { skip: cle ? false : 'openssl absent' }, () => {
  let pol; let app; let politique; let audit; let envoi; let events; let col; let port;
  let faux; let mrId; let distant; let head;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const dossier = () => path.join(app.dataDir, 'audit');
  const lignes = () => {
    try {
      return fs.readdirSync(dossier()).filter((f) => f.endsWith('.jsonl')).sort()
        .flatMap((f) => fs.readFileSync(path.join(dossier(), f), 'utf8').split('\n').filter(Boolean));
    } catch { return []; }
  };
  const evenements = (type) => lignes().map((l) => JSON.parse(l)).filter((e) => !type || e.type === type);
  // Le bus appelle ses abonnés en différé : on attend la ligne, jamais on ne parie sur l'instant.
  const attendre = (type, n = 1) => attendreServeur(async () => evenements(type).length >= n, `${n} × ${type} dans l'audit`, 30000);
  const AUDIT = () => ({ audit: { destination: `syslog://127.0.0.1:${port}`, ca: cle.cert, retention_jours: 30 } });
  const calme = () => attendreServeur(async () => {
    const { body } = await app.api('GET', '/api/status');
    return !body.running && !body.queued;
  }, 'la file est vide', 90000);
  const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe' }).toString().trim();

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    // Le `.env` d'un poste de dev peut poser des arguments larges : sous politique, ils bloqueraient les lancements (P1).
    process.env.AGENT_ARGS = '';
    process.env.COPILOT_ARGS = '';
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    audit = require('../src/data/audit');
    envoi = require('../src/data/audit-envoi');
    events = require('../src/core/events');
    /* eslint-enable global-require */
    col = collecteur(cle);
    port = await col.ecouter();
    distant = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-depot-'));
    git(distant, 'init', '-q', '-b', 'main');
    poserIdentiteGit(distant);
    fs.writeFileSync(path.join(distant, 'a.txt'), 'base\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'base');
    git(distant, 'checkout', '-q', '-b', 'feat');
    fs.writeFileSync(path.join(distant, 'a.txt'), 'tete\n');
    git(distant, 'add', '-A'); git(distant, 'commit', '-qm', 'tete');
    head = git(distant, 'rev-parse', 'HEAD');
    git(distant, 'checkout', '-q', 'main');
    await app.configure({ review_explain: '0' });
    await app.api('POST', '/api/repos', { project: 'grp/audit', url: distant });
    app.state.projects = [{ id: 1, path_with_namespace: 'grp/audit', http_url_to_repo: distant }];
    app.state.mrs['grp/audit'] = [{
      iid: 4, title: 'Tête', state: 'opened', source_branch: 'feat', target_branch: 'main',
      web_url: 'http://x/4', sha: head, created_at: new Date().toISOString(), author: { name: 'A' },
    }];
    await app.api('POST', '/api/discover');
    mrId = (await app.api('GET', '/api/mrs')).body.find((m) => m.iid === 4).id;
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    try { await calme(); } catch { /* on coupe quand même */ }
    await app.stop();
    await col.fermer();
  });

  test('sans clé `audit` : ni fichier, ni connexion — même sous une politique', async () => {
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'avant', access_token: JETON })).status, 200);
    relire({ agents: { mode: 'secure' } });
    assert.equal(audit.actif(), false);
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'sans-audit' })).status, 200);
    assert.equal(fs.existsSync(dossier()), false, 'aucun dossier d’audit');
    assert.equal(col.recus.length, 0);
    const c = await app.api('GET', '/api/conformite');
    assert.equal(c.status, 200);
    assert.equal(c.body.audit.actif, false);
  });

  test('avec la clé : démarrage, conformité, et l’état de conformité sans aucun secret', async () => {
    relire({ agents: { mode: 'secure' }, ...AUDIT() });
    assert.equal(audit.actif(), true);
    await attendre('mergerie.demarrage');
    await attendre('politique.chargement');
    await attendre('conformite.etat');
    const e = evenements('mergerie.demarrage')[0];
    assert.equal(e.v, 1);
    assert.match(e.id, /^[0-9A-HJKMNP-TV-Z]{26}$/);
    assert.match(e.poste_id, /^[0-9a-f]{16}$/);
    assert.ok(e.utilisateur && typeof e.utilisateur.compte === 'string');
    assert.equal(e.politique, 'test-1');
    // R7 : un premier essai d'expédition dès le démarrage de l'audit, sans attendre la minuterie.
    await attendreServeur(async () => col.recus.some((x) => x.type === 'mergerie.demarrage'), 'le démarrage est expédié aussitôt', 30000);
    const c = await app.api('GET', '/api/conformite');
    assert.equal(c.body.politique.etat, 'appliquee');
    assert.equal(c.body.audit.actif, true);
    assert.equal(c.body.mode, 'gere');
    assert.ok(!JSON.stringify(c.body).includes(JETON));
    /* B4 : version et empreinte du code de ce Mergerie, envoyées au SIEM une fois calculées ; un checkout de dev est
       modifiable par son compte — un écart, la politique reste appliquée. */
    await attendreServeur(async () => evenements('conformite.etat').some((x) => x.donnees && x.donnees.installation && /^[0-9a-f]{64}$/.test(String(x.donnees.installation.empreinte))),
      'empreinte de l’installation dans l’état de conformité', 60000);
    const inst = (await app.api('GET', '/api/conformite')).body;
    assert.match(inst.installation.empreinte, /^[0-9a-f]{64}$/);
    assert.ok(inst.installation.modifiable.length && inst.ecarts.includes('installation-modifiable'), JSON.stringify(inst.ecarts));
  });

  test('config.modification : seules les valeurs qui changent, un jeton jamais en clair', async () => {
    const avant = evenements('config.modification').length;
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'audite', access_token: JETON_GH })).status, 200);
    await attendre('config.modification', avant + 1);
    const apres = evenements('config.modification');
    assert.equal(apres.length, avant + 1);
    const changes = apres[apres.length - 1].donnees.changes;
    assert.ok(changes.some((x) => x.cle === 'agent_name'), JSON.stringify(apres.map((x) => x.donnees)));
    assert.deepEqual(changes.find((x) => x.cle === 'agent_name'), { cle: 'agent_name', avant: 'sans-audit', apres: 'audite' });
    assert.deepEqual(changes.find((x) => x.cle === 'access_token'), { cle: 'access_token', secret: true });
    // Dix sauvegardes identiques (la sauvegarde automatique) : rien.
    for (let i = 0; i < 10; i++) assert.equal((await app.api('PUT', '/api/config', { agent_name: 'audite' })).status, 200);
    // Un repère écrit APRÈS les dix sauvegardes, par le même bus : quand il est là, tout ce qui précède y serait.
    await events.emit('politique.refus', { quoi: 'repere' });
    await attendre('securite.refus');
    assert.equal(evenements('config.modification').length, avant + 1);
  });

  test('securite.refus : `--yolo` sous mode sécurisé, et l’émetteur du bus garde son nom', async () => {
    const vus = [];
    const off = events.on('politique.refus', (p) => { vus.push(p); });
    const r = await app.api('PUT', '/api/config', { agent_args: '--yolo' });
    off();
    assert.equal(r.status, 403);
    assert.equal(vus.length, 1, 'le bus parle toujours de `politique.refus`');
    await attendreServeur(async () => evenements('securite.refus').some((x) => x.donnees.quoi === 'config'), 'le refus est audité', 30000);
    const refus = evenements('securite.refus').filter((x) => x.donnees.quoi === 'config');
    assert.equal(refus[refus.length - 1].donnees.quoi, 'config');
  });

  test('agent.lancement et agent.fin : une review par un vrai processus, prompt réduit à son empreinte', async () => {
    process.env.COPILOT_DRY_RUN = '0';
    faux = creerFauxAgent(fs.mkdtempSync(path.join(app.dataDir, 'faux-agent-')));
    faux.jouer('bien');
    assert.equal((await app.api('PUT', '/api/config', { agent_bin: faux.bin })).status, 200);
    const r = await app.api('POST', `/api/mrs/${mrId}/review`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    await calme();
    process.env.COPILOT_DRY_RUN = '1';
    const mr = app.db.prepare('SELECT last_error FROM mr WHERE id = ?').get(mrId);
    assert.equal(mr.last_error, null, `la review passe (${faux.appels().length} appel(s)) ${mr.last_error}`);
    await attendre('agent.lancement');
    await attendre('agent.fin');
    const lancements = evenements('agent.lancement');
    assert.ok(lancements[lancements.length - 1].donnees.empreinte, 'avec l’empreinte du binaire');
    const fins = evenements('agent.fin');
    const f = fins[fins.length - 1].donnees;
    assert.equal(f.issue, 'ok');
    assert.match(f.prompt.sha256, /^[0-9a-f]{64}$/);
    assert.ok(f.prompt.taille > 0);
  });

  test('commande.execution : un vérificateur — utilisateur, dépôt, commit', async () => {
    const repoId = (await app.api('GET', '/api/repos')).body.find((x) => x.project === 'grp/audit').id;
    const v = await app.api('POST', '/api/verifiers', {
      name: 'audit-v', kind: 'commands', commands: ['true'], timeout_s: 60, run_base: false,
      repos: [{ repo_id: repoId, mode: 'worktree' }],
    });
    assert.equal(v.status, 200, JSON.stringify(v.body));
    const r = await app.api('POST', `/api/mrs/${mrId}/verify`, { verifier_id: v.body.id });
    assert.ok([200, 202].includes(r.status), JSON.stringify(r.body));
    await attendreServeur(async () => evenements('commande.execution').length > 0, 'la commande est journalisée', 90000);
    await calme();
    const c = evenements('commande.execution').pop();
    assert.equal(c.donnees.commande, 'true');
    assert.equal(c.donnees.depot, 'grp/audit');
    assert.equal(c.donnees.commit, head);
    assert.equal(c.donnees.code, 0);
    assert.ok(c.utilisateur.compte);
    // R7 : le lancement du vérificateur lui-même, en plus de ses commandes.
    const l = evenements('verificateur.lancement').pop();
    assert.ok(l, 'verificateur.lancement est audité');
    assert.equal(l.donnees.verificateur, 'audit-v');
    assert.deepEqual(l.donnees.depots, ['grp/audit']);
    assert.equal(l.donnees.commandes, 1);
    assert.equal(l.donnees.origine, 'manuel');
  });

  test('aucun secret dans tout l’audit : ni en clair, ni dans une erreur, ni dans un prompt', async () => {
    // Une erreur et un refus qui portent le jeton : l'audit les masque.
    await events.emit('politique.refus', { quoi: 'test', detail: `jeton ${JETON} refusé`, authorization: `Bearer ${JETON}` });
    await attendreServeur(async () => evenements('securite.refus').some((x) => x.donnees.quoi === 'test'), 'le refus piégé est audité', 30000);
    audit.ecrire('agent.fin', { erreur: `échec avec ${JETON_GH}`, prompt: `prompt ${JETON}`.repeat(300) });
    const tout = lignes().join('\n');
    assert.ok(tout.length > 0);
    assert.equal(tout.includes(JETON), false, 'jeton GitLab absent');
    assert.equal(tout.includes(JETON_GH), false, 'jeton GitHub absent');
    assert.equal(tout.includes('Bearer'), false, 'en-tête masqué en entier');
  });

  test('le collecteur TLS reçoit ; coupé, la file attend puis se vide', async () => {
    let r = await envoi.tour();
    while (r.envoyes) r = await envoi.tour();
    // `end()` rend la main quand les octets sont partis, pas quand le collecteur les a lus : on attend l'effet.
    await attendreServeur(async () => col.recus.length === lignes().length, 'le collecteur a tout reçu', 30000);
    assert.equal(envoi.retard().retard, 0);

    await col.fermer();
    audit.ecrire('test.coupure', { n: 1 });
    audit.ecrire('test.coupure', { n: 2 });
    r = await envoi.tour();
    assert.ok(r.erreur, 'l’envoi échoue sans bloquer');
    // Les deux lignes, plus l'échec d'expédition journalisé à la bascule (R7).
    assert.equal(envoi.retard().retard, 3);

    col = collecteur(cle);
    await col.ecouter(port);
    r = await envoi.tour();
    assert.equal(r.envoyes, 3);
    await attendreServeur(async () => col.recus.length === 3, 'le collecteur a reçu la file', 30000);
    assert.deepEqual(col.recus.filter((e) => e.type === 'test.coupure').map((e) => e.donnees.n), [1, 2]);
    assert.equal(col.recus.filter((e) => e.type === 'audit.echec').length, 1);
    assert.equal(envoi.retard().retard, 0);
  });

  test('destination HTTPS : un POST d’un tableau JSON, avec l’en-tête `audit.entete`', async () => {
    const recus = [];
    const srv = https.createServer({ key: cle.key, cert: cle.cert }, (req, res) => {
      let corps = '';
      req.on('data', (d) => { corps += d; });
      req.on('end', () => { recus.push({ auth: req.headers['x-siem-cle'], lignes: JSON.parse(corps) }); res.end('ok'); });
    });
    const p = await new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
    try {
      relire({ audit: { destination: `https://127.0.0.1:${p}/ingest`, ca: cle.cert, entete: 'X-Siem-Cle: cle-de-test', retention_jours: 30 } });
      audit.ecrire('test.https', { n: 1 });
      let r = await envoi.tour();
      while (r.envoyes) r = await envoi.tour();
      assert.ok(recus.length >= 1, JSON.stringify(r));
      assert.ok(recus.every((x) => x.auth === 'cle-de-test'), 'l’en-tête de la politique accompagne chaque envoi');
      assert.ok(recus.flatMap((x) => x.lignes).some((e) => e.type === 'test.https'));
      // Revue : l'état de la politique servi au navigateur ne porte pas le jeton d'ingestion.
      const pol = await app.api('GET', '/api/politique');
      assert.equal(pol.body.etat, 'appliquee');
      assert.ok(!JSON.stringify(pol.body).includes('cle-de-test'), 'aucun jeton SIEM dans /api/politique');
      assert.ok(!JSON.stringify((await app.api('GET', '/api/conformite')).body).includes('cle-de-test'));
    } finally {
      relire(AUDIT());
      await new Promise((r) => srv.close(() => r()));
    }
  });

  test('SIEM injoignable : un geste répond aussitôt, l’arrêt est borné, la file pleine écarte et le dit', async () => {
    await col.fermer();
    envoi.plafond(3);
    for (let i = 0; i < 6; i++) audit.ecrire('test.plein', { i });
    const t0 = Date.now();
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'injoignable' })).status, 200);
    assert.ok(Date.now() - t0 < 2000, 'le geste n’attend pas le SIEM');
    const r = await envoi.tour();
    assert.ok(r.erreur);
    const ecart = evenements('audit.ecart').pop();
    assert.ok(ecart && ecart.donnees.ecartes >= 4, JSON.stringify(ecart));
    assert.equal(envoi.retard().en_retard, true);
    const c = await app.api('GET', '/api/conformite');
    assert.ok(c.body.ecarts.includes('audit-en-retard'));
    const t1 = Date.now();
    await envoi.arreter(2000);
    assert.ok(Date.now() - t1 < 3000, 'arrêt borné');
    envoi.plafond(50000);
  });

  test('R7 : audit obligatoire, retard en minutes, échec d’expédition, binaire changé, activation de plugin — sans secret', async () => {
    // `obligatoire` sans destination : l'audit local tourne, et c'est un écart — jamais un blocage.
    relire({ agents: { mode: 'secure' }, audit: { obligatoire: true } });
    assert.equal(audit.actif(), true);
    let c = (await app.api('GET', '/api/conformite')).body;
    assert.ok(c.ecarts.includes('audit-sans-destination'), JSON.stringify(c.ecarts));
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'obligatoire' })).status, 200, 'rien n’est bloqué');

    // SIEM muet au-delà de `retard_max_minutes` : en retard (écart), d'après l'âge de la plus vieille ligne en attente.
    relire({ agents: { mode: 'secure' }, audit: { ...AUDIT().audit, obligatoire: true, retard_max_minutes: 5 } });
    col = collecteur(cle);
    await col.ecouter(port);
    let r = await envoi.tour();
    while (r.envoyes) r = await envoi.tour();   // la file vidée (et ses écartés oubliés) avant l'épreuve
    await col.fermer();
    audit.ecrire('test.retard', {});
    assert.equal(envoi.retard().en_retard, false, 'à l’instant : pas en retard');
    assert.equal(envoi.retard(Date.now() + 6 * 60_000).en_retard, true, 'six minutes plus tard : en retard');
    // Revue RSSI du 20 déc. 2026 (P0.6) : un redémarrage ne remet pas le retard à zéro — il se lit dans le journal.
    const cleEnvoi = require.resolve('../src/data/audit-envoi');
    const ancien = require.cache[cleEnvoi];
    delete require.cache[cleEnvoi];
    try { assert.equal(require('../src/data/audit-envoi').retard(Date.now() + 6 * 60_000).en_retard, true, 'module rechargé : toujours en retard'); }   // eslint-disable-line global-require
    finally { require.cache[cleEnvoi] = ancien; }
    // Revue n°2 (P1.2) : sans `bloquer_si_retard`, un écart seulement ; avec, aucun lancement tant que l'audit est muet.
    assert.doesNotThrow(() => envoi.exigerRemontee('agent', Date.now() + 6 * 60_000));
    relire({ agents: { mode: 'secure' }, audit: { ...AUDIT().audit, obligatoire: true, retard_max_minutes: 5, bloquer_si_retard: true } });
    assert.doesNotThrow(() => envoi.exigerRemontee('agent'), 'à l’instant : rien n’est bloqué');
    assert.throws(() => envoi.exigerRemontee('agent', Date.now() + 6 * 60_000), (e) => e.status === 403 && e.motif === 'audit-en-retard');
    assert.equal((await app.api('PUT', '/api/config', { agent_name: 'bloque' })).status, 200, 'les réglages restent permis');
    relire({ agents: { mode: 'secure' }, audit: { obligatoire: true, bloquer_si_retard: true } });
    assert.throws(() => envoi.exigerRemontee('verificateur'), (e) => e.motif === 'audit-sans-destination');
    const agentpolicy = require('../src/agent/policy');   // eslint-disable-line global-require
    assert.throws(() => agentpolicy.argvPermissions({ backend: 'claude', bin: 'claude', extra: [], kind: 'review', cwd: app.dataDir }),
      (e) => e.motif === 'audit-sans-destination', 'le vrai chemin de lancement d’un agent');
    relire({ agents: { mode: 'secure' }, audit: { ...AUDIT().audit, obligatoire: true, retard_max_minutes: 5 } });

    // L'échec d'expédition, journalisé une fois à la bascule, pas à chaque essai.
    const avant = evenements('audit.echec').length;
    assert.ok((await envoi.tour()).erreur);
    assert.ok((await envoi.tour()).erreur);
    await attendre('audit.echec', avant + 1);
    assert.equal(evenements('audit.echec').length, avant + 1, 'une fois');
    assert.equal(evenements('audit.echec').pop().donnees.destination, `127.0.0.1:${port}`);
    col = collecteur(cle);
    await col.ecouter(port);
    r = await envoi.tour();
    while (r.envoyes) r = await envoi.tour();

    // Le binaire d'un agent vu pour la première fois, puis changé.
    const conformite = require('../src/agent/conformite');   // eslint-disable-line global-require
    const bin = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'audit-bin-')), 'outil');
    fs.writeFileSync(bin, '#!/bin/sh\necho "outil 1.0.0"\n', { mode: 0o755 });
    conformite.oublier();
    await conformite.preparer(bin, 'generic');
    await attendreServeur(async () => evenements('agent.binaire').some((x) => x.donnees.chemin === fs.realpathSync(bin)), 'agent.binaire', 30000);
    const n = evenements('agent.binaire').length;
    conformite.oublier();
    await conformite.preparer(bin, 'generic');
    await new Promise((res) => setImmediate(res));
    assert.equal(evenements('agent.binaire').length, n, 'même empreinte : pas de nouvel événement');
    fs.writeFileSync(bin, '#!/bin/sh\necho "outil 1.0.1"\n', { mode: 0o755 });
    conformite.oublier();
    await conformite.preparer(bin, 'generic');
    await attendre('agent.binaire', n + 1);
    const b = evenements('agent.binaire').pop().donnees;
    assert.match(b.precedente, /^[0-9a-f]{64}$/);
    assert.notEqual(b.precedente, b.empreinte);

    // Une tentative d'activation de plugin (refusée : la politique les coupe), sentinelle dans le nom.
    const plugins = require('../src/plugins');   // eslint-disable-line global-require
    await assert.rejects(plugins.activer(`piege-${JETON}`));
    await attendreServeur(async () => evenements('plugin.activation').some((x) => x.donnees.resultat === 'refuse'), 'plugin.activation', 30000);

    // SENTINELLE : aucun des secrets semés n'apparaît, dans aucun événement.
    const tout = lignes().join('\n');
    assert.equal(tout.includes(JETON), false);
    assert.equal(tout.includes(JETON_GH), false);
    relire({ agents: { mode: 'secure' }, ...AUDIT() });
  });

  test('chaîne : intacte, puis une ligne modifiée est détectée ; un second processus n’écrit pas', () => {
    const cli = (env = {}) => spawnSync(process.execPath, [path.join(ROOT, 'bin', 'mergerie.js'), 'audit', 'verifier'],
      { env: { ...process.env, MERGERIE_DATA_DIR: app.dataDir, ...env }, encoding: 'utf8' });
    let r = cli();
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /chaîne intacte/);

    // Un autre processus sur le même dossier : lecteur, il n'écrit rien (le serveur est l'écrivain).
    const n = lignes().length;
    const autre = spawnSync(process.execPath, ['-e', `
      const a = require(${JSON.stringify(path.join(ROOT, 'src', 'data', 'audit.js'))});
      process.stdout.write(String(a.ecrire('test.autre', {})));
    `], { env: { ...process.env, MERGERIE_DATA_DIR: app.dataDir }, encoding: 'utf8' });
    assert.equal(autre.stdout.trim().split('\n').pop(), 'null', autre.stderr);
    assert.equal(lignes().length, n);
    assert.equal(cli().status, 0, 'la chaîne tient toujours');

    // Un verrou laissé par un processus vivant mais PÉRIMÉ (PID recyclé, serveur tué) ne fait pas taire l'audit.
    const ailleurs = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-verrou-'));
    fs.mkdirSync(path.join(ailleurs, 'audit'));
    const essai = (ts) => {
      fs.writeFileSync(path.join(ailleurs, 'audit', '.ecrivain'), JSON.stringify({ pid: process.pid, nonce: 'autre', ts }));
      return spawnSync(process.execPath, ['-e', `
        const a = require(${JSON.stringify(path.join(ROOT, 'src', 'data', 'audit.js'))});
        const e = a.ecrire('test.verrou', {});
        process.stdout.write(e ? 'ecrit:' + e.seq : 'null');
      `], { env: { ...process.env, MERGERIE_DATA_DIR: ailleurs }, encoding: 'utf8' }).stdout.trim().split('\n').pop();
    };
    assert.equal(essai(Date.now()), 'null', 'verrou frais d’un processus vivant : lecteur');
    assert.equal(essai(Date.now() - 10 * 60_000), 'ecrit:1', 'verrou périmé : repris, séquence à 1');
    assert.equal(essai(Date.now() - 10 * 60_000), 'ecrit:2', 'la séquence continue');

    // Les numéros de séquence se suivent ; une ligne retirée se voit (chaîne ou séquence).
    const seqs = evenements().map((e) => e.seq);
    assert.ok(seqs.every((x, i) => i === 0 || x === seqs[i - 1] + 1), JSON.stringify(seqs.slice(0, 20)));

    const f = fs.readdirSync(dossier()).filter((x) => x.endsWith('.jsonl')).sort().pop();
    const contenu = fs.readFileSync(path.join(dossier(), f), 'utf8').split('\n');
    contenu[1] = contenu[1].replace('"type":"', '"type":"x');
    fs.writeFileSync(path.join(dossier(), f), contenu.join('\n'));
    r = cli();
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ROMPUE/);
  });
});
