'use strict';
/* LES SECRETS SOUS LA POLITIQUE (secu_action_plan.md, P8).
 *
 * Sans politique, rien ne change : la sauvegarde garde ses jetons, aucun refus. Sous la politique : coffre exigé (une
 * cause, dite par le bandeau ; les intégrations attendent), sauvegarde sans jetons en clair, jeton refusé (401) mis en
 * pause au lieu d'être rejoué, droits et expiration des jetons de forge lus et signalés, nouveau jeton sans date refusé
 * sous `expiration_obligatoire`, messages d'erreur et environnement des vérificateurs sans jeton, et « Oublier ce
 * poste ». Le dernier test change le jeton local : il reste en dernier. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { startApp } = require('./helpers/app');

const attendre = async (fn, quoi, ms = 15000) => {
  const fin = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > fin) throw new Error(`délai dépassé : ${quoi}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const MDP = 'un mot de passe maître assez long';

describe('Secrets sous la politique (P8)', () => {
  let pol; let app; let politique; let sortie; let httpreq;
  const relire = (contenu) => { if (contenu === null) pol.retirer(); else pol.poser(contenu); return politique.relire(); };
  const sauvegarder = async () => {
    const res = await fetch(`${app.base}/api/backup`, { method: 'POST', headers: { Authorization: `Bearer ${app.localToken}` } });
    assert.equal(res.status, 200);
    const zip = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'p8-bk-')), 'b.zip');
    fs.writeFileSync(zip, Buffer.from(await res.arrayBuffer()));
    const dest = path.join(path.dirname(zip), 'reviewer.db');
    fs.writeFileSync(dest, execFileSync('unzip', ['-p', zip, 'reviewer.db'], { maxBuffer: 64 * 1024 * 1024 }));
    const copie = require('better-sqlite3')(dest, { readonly: true });
    try {
      return {
        local: copie.prepare('SELECT * FROM local_config WHERE id = 1').get(),
        secrets: copie.prepare('SELECT * FROM plugin_secret').all(),
        verif: copie.prepare("SELECT * FROM local_state WHERE kind = 'verifier_env'").all(),
        lisezMoi: execFileSync('unzip', ['-p', zip, 'LISEZ-MOI.txt']).toString(),
        contenu: JSON.parse(Buffer.from(res.headers.get('x-mergerie-backup'), 'base64').toString('utf8')),
      };
    } finally { copie.close(); }
  };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    sortie = require('../src/core/sortie');
    httpreq = require('../src/core/httpreq');
    /* eslint-enable global-require */
    await app.configure();
    app.db.prepare("INSERT OR REPLACE INTO plugin_secret (plugin, key, value, updated_at) VALUES ('demo', 'cle', 'secret-de-plugin-123', '')").run();
    // Les autres secrets du poste : variables d'agent et de vérificateur (revue de sécurité de 675cbef).
    app.db.prepare("UPDATE local_config SET agent_env = 'CLE_API_AGENT=cle-agent-123456' WHERE id = 1").run();
    app.db.prepare("INSERT OR REPLACE INTO local_state (kind, ref, key, value, updated_at) VALUES ('verifier_env', 'v-p8', 'NPM_TOKEN', 'npm-secret-123456', '')").run();
  });
  after(async () => { relire(null); if (app) await app.stop(); });

  test('sans politique : rien ne change — sauvegarde avec jetons, aucun refus, pas de coffre exigé', async () => {
    relire(null);
    const b = await sauvegarder();
    assert.equal(b.local.access_token, app.state.token, 'l’archive garde le jeton (elle sert aussi à migrer de poste)');
    assert.equal(b.secrets.length, 1);
    assert.match(b.lisezMoi, /CETTE ARCHIVE CONTIENT VOS JETONS/);
    assert.ok(!b.contenu.some((c) => c.jetons_retires));
    const p = (await app.api('GET', '/api/politique')).body;
    assert.equal(p.coffre_requis, false);
    assert.equal((await app.api('GET', '/api/gitlab/projects')).status, 200);
  });

  test('sauvegarde sous la politique : jetons en clair retirés de la COPIE, jamais de la base vivante', async () => {
    relire({ secrets: { coffre_obligatoire: false } });
    const b = await sauvegarder();
    assert.equal(b.local.access_token, '');
    assert.equal(b.local.agent_env, '');
    assert.equal(b.secrets.length, 0);
    assert.equal(b.verif.length, 0);
    assert.match(b.lisezMoi, /NE CONTIENT PAS VOS JETONS EN CLAIR/);
    const base = b.contenu.find((c) => c.nom === 'reviewer.db');
    assert.ok(base.jetons_retires.includes('access_token') && base.jetons_retires.includes('plugin_secret (1)'), JSON.stringify(base));
    assert.equal(app.db.prepare('SELECT access_token FROM local_config WHERE id = 1').get().access_token, app.state.token, 'la base vivante garde le sien');
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM plugin_secret').get().n, 1);
    relire(null);
  });

  test('coffre exigé : bandeau, intégrations en attente, écart — puis tout repart une fois le coffre actif', async () => {
    relire({ secrets: { coffre_obligatoire: true } });
    const p = (await app.api('GET', '/api/politique')).body;
    assert.equal(p.coffre_requis, true);
    await assert.rejects(() => httpreq.request(`${app.gitlabUrl}/api/v4/user`, { headers: { 'PRIVATE-TOKEN': app.state.token } }), (e) => e.code === 'COFFRE_OBLIGATOIRE');
    const r = await app.api('GET', '/api/gitlab/projects');
    assert.ok(r.status >= 400, `refusé : ${r.status}`);
    assert.ok((await app.api('GET', '/api/conformite')).body.ecarts.includes('coffre-absent'));
    // Le dépôt local (git file:) n'est pas une intégration : non concerné. Activer le coffre lève tout.
    assert.equal((await app.api('POST', '/api/coffre/activer', { mdp: MDP, confirmation: MDP })).status, 200);
    assert.equal((await app.api('GET', '/api/politique')).body.coffre_requis, false);
    assert.equal((await app.api('GET', '/api/gitlab/projects')).status, 200);
    assert.equal((await app.api('POST', '/api/coffre/desactiver', { mdp: MDP })).status, 200);
    relire(null);
  });

  test('jeton refusé (401) : mis en pause sous la politique, au lieu d’être rejoué ; un jeton corrigé repart', async () => {
    relire({ secrets: { coffre_obligatoire: false } });
    sortie.oublierRejets();
    const url = `${app.gitlabUrl}/api/v4/user`;
    const premier = await httpreq.request(url, { headers: { 'PRIVATE-TOKEN': 'jeton-revoque-0001' } });
    assert.equal(premier.status, 401);
    await assert.rejects(() => httpreq.request(url, { headers: { 'PRIVATE-TOKEN': 'jeton-revoque-0001' } }), (e) => e.code === 'JETON_REJETE');
    const bon = await httpreq.request(url, { headers: { 'PRIVATE-TOKEN': app.state.token } });
    assert.equal(bon.status, 200, 'la pause tient au jeton, pas à l’hôte');
    // Sans politique : un 401 reste un 401, rejouable.
    relire(null);
    sortie.oublierRejets();
    assert.equal((await httpreq.request(url, { headers: { 'PRIVATE-TOKEN': 'jeton-revoque-0001' } })).status, 401);
    assert.equal((await httpreq.request(url, { headers: { 'PRIVATE-TOKEN': 'jeton-revoque-0001' } })).status, 401);
  });

  test('droits et expiration des jetons de forge : lus à la saisie, signalés (bandeau, écarts) — jamais coupés', async () => {
    relire({ secrets: { coffre_obligatoire: false } });
    const dans5j = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10);
    app.state.tokenInfo = { name: 'mergerie', scopes: ['api', 'sudo'], expires_at: dans5j };
    app.ghState.userHeaders = { 'x-oauth-scopes': 'repo, admin:org', 'github-authentication-token-expiration': '2099-01-01 10:00:00 UTC' };
    await app.configure();
    await app.configureGithub();
    const lus = await attendre(async () => {
      const j = (await app.api('GET', '/api/politique')).body.jetons || [];
      return j.length === 2 && j.every((x) => x.lu) && j;
    }, 'jetons lus');
    const gl = lus.find((x) => x.forge === 'gitlab');
    const gh = lus.find((x) => x.forge === 'github');
    assert.deepEqual(gl.excessifs, ['sudo']);
    assert.equal(gl.expire_bientot, true);
    assert.deepEqual(gh.excessifs, ['admin:org']);
    assert.equal(gh.expire_le, '2099-01-01T10:00:00.000Z');
    assert.equal(gh.expire_bientot, false);
    const e = (await app.api('GET', '/api/conformite')).body.ecarts;
    for (const x of ['jeton-droits-excessifs:gitlab', 'jeton-expire-bientot:gitlab', 'jeton-droits-excessifs:github']) assert.ok(e.includes(x), `${x} dans ${e}`);
    assert.equal((await app.api('GET', '/api/gitlab/projects')).status, 200, 'signalé, pas coupé');
    app.state.tokenInfo = null;
    app.ghState.userHeaders = {};
    relire(null);
  });

  test('expiration obligatoire : un NOUVEAU jeton sans date est refusé à la saisie ; un jeton illisible passe', async () => {
    relire({ secrets: { expiration_obligatoire: true } });
    const ancien = app.state.token;
    app.state.token = 'nouveau-jeton-sans-date';
    app.state.tokenInfo = { name: 'x', scopes: ['api'], expires_at: null };
    const r = await app.api('PUT', '/api/config', { access_token: 'nouveau-jeton-sans-date' });
    assert.equal(r.status, 403);
    assert.equal(r.body.code, 'POLITIQUE_JETON');
    assert.equal(app.db.prepare('SELECT access_token FROM local_config WHERE id = 1').get().access_token, ancien, 'rien n’a été écrit');
    // Une forge qui ne dit rien (GitLab ancien : 404) : écart possible, pas de refus.
    app.state.tokenInfo = null;
    assert.equal((await app.api('PUT', '/api/config', { access_token: 'nouveau-jeton-sans-date' })).status, 200);
    app.state.token = ancien;
    await app.configure();
    relire(null);
  });

  test('aucun jeton dans un message d’erreur, ni dans l’environnement d’un vérificateur', async () => {
    const jetons = require('../src/data/jetons');
    const verifyrun = require('../src/verify/verifyrun');
    const verifierenv = require('../src/verify/verifierenv');
    assert.equal(jetons.expurger(`échec avec ${app.state.token} dans l’URL`), 'échec avec [jeton masqué] dans l’URL');
    verifierenv.poser('verif-p8', { JETON_RECOPIE: app.state.token, NPM_TOKEN: 'npm-a-moi-123456' });
    const env = verifyrun.envVerifier({ uid: 'verif-p8', env_keys: 'JETON_RECOPIE,NPM_TOKEN' });
    assert.equal(env.JETON_RECOPIE, undefined, 'le jeton de forge ne part pas, même recopié');
    assert.equal(env.NPM_TOKEN, 'npm-a-moi-123456', 'celui que l’utilisateur a déclaré pour sa commande reste');
    verifierenv.oublier('verif-p8');
  });

  test('oublier ce poste : phrase exigée, tout effacé, liste des jetons à révoquer, jeton local renouvelé', async () => {
    const secret = require('../src/core/protocolesecret');
    secret.lire();
    assert.ok(fs.existsSync(secret.FICHIER));
    const mauvais = await app.api('POST', '/api/securite/oublier', { phrase: 'oui' });
    assert.equal(mauvais.status, 400);
    assert.equal(app.db.prepare('SELECT access_token FROM local_config WHERE id = 1').get().access_token, app.state.token, 'rien d’effacé');
    // Une rotation juste avant (revue) : le jeton d'avant, encore en grâce, ne doit pas survivre à l'oubli.
    const avantRotation = fs.readFileSync(path.join(app.dataDir, 'local-token'), 'utf8').trim();
    require('../src/core/jetonlocal').tourner();
    const avant = fs.readFileSync(path.join(app.dataDir, 'local-token'), 'utf8').trim();
    const r = await app.api('POST', '/api/securite/oublier', { phrase: 'oublier ce poste' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const quoi = r.body.revoquer.map((x) => x.quoi);
    assert.ok(quoi.includes('GitLab') && quoi.includes('GitHub') && quoi.includes('plugin demo'), quoi.join());
    assert.ok(quoi.some((q) => q.includes('CLE_API_AGENT')) && quoi.some((q) => q.includes('NPM_TOKEN')), quoi.join());
    assert.equal(app.db.prepare('SELECT agent_env FROM local_config WHERE id = 1').get().agent_env, '');
    assert.equal(app.db.prepare("SELECT COUNT(*) AS n FROM local_state WHERE kind = 'verifier_env'").get().n, 0);
    assert.equal(r.body.revoquer.find((x) => x.quoi === 'GitLab').url, `${app.gitlabUrl}/-/user_settings/personal_access_tokens`);
    const l = app.db.prepare('SELECT access_token, github_token, jira_token, confluence_token FROM local_config WHERE id = 1').get();
    assert.deepEqual(Object.values(l), ['', '', '', '']);
    assert.equal(app.db.prepare('SELECT COUNT(*) AS n FROM plugin_secret').get().n, 0);
    assert.ok(!fs.existsSync(secret.FICHIER), 'le secret des nonces est parti');
    await attendre(() => fs.readFileSync(path.join(app.dataDir, 'local-token'), 'utf8').trim() !== avant, 'jeton local renouvelé');
    for (const ancien of [avantRotation, avant]) {
      const s = await fetch(`${app.base}/api/config`, { headers: { Authorization: `Bearer ${ancien}` } });
      assert.equal(s.status, 401, 'aucun jeton d’avant l’oubli n’est encore accepté');
    }
  });
});
