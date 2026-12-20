'use strict';
/* LES PLUGINS SOUS POLITIQUE, D'UN DÉMARRAGE À L'AUTRE (secu_action_plan.md, P3.1).
 *
 * Trois serveurs ENFANTS sur le même dossier de données — c'est le démarrage qu'on éprouve, pas une bascule à chaud :
 *   1. sans politique : le plugin tiers est installé et activé ;
 *   2. avec une politique qui ne les autorise pas : il ne démarre pas (pas de worker), le serveur démarre quand même,
 *      et rien n'est effacé ;
 *   3. politique retirée : il revient, tel qu'il était. */
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { attendreServeur } = require('./helpers/app');

const ROOT = path.join(__dirname, '..');
const FIXTURE = path.join(__dirname, 'fixtures', 'plugins', 'noeuds-pipeline');
const NOM = 'noeuds-pipeline';
const ATTENTE = 30000;

describe('Politique — plugins au démarrage', () => {
  const donnees = fs.mkdtempSync(path.join(os.tmpdir(), 'politique-plugins-'));
  const pol = preparerPolitique();
  const fichierPolitique = process.env.MERGERIE_POLICY_FILE;
  delete process.env.MERGERIE_POLICY_FILE;   // ce processus ne charge pas `src/` ; seuls les enfants la reçoivent
  after(() => { pol.retirer(); });

  const portLibre = () => new Promise((ok) => { const s = net.createServer(); s.listen(0, () => { const { port } = s.address(); s.close(() => ok(port)); }); });
  async function lancer({ avecPolitique }) {
    const port = await portLibre();
    const env = { ...process.env, MERGERIE_DATA_DIR: donnees, PORT: String(port), HOST: '127.0.0.1', COPILOT_DRY_RUN: '1' };
    for (const k of ['MERGERIE_DEMO', 'MERGERIE_SECURITY_POLICY', 'MERGERIE_ACCESS_TOKEN']) delete env[k];
    if (avecPolitique) env.MERGERIE_POLICY_FILE = fichierPolitique; else delete env.MERGERIE_POLICY_FILE;
    const child = spawn(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let sortie = '';
    child.stdout.on('data', (d) => { sortie += d; }); child.stderr.on('data', (d) => { sortie += d; });
    const base = `http://127.0.0.1:${port}`;
    const api = async (method, url, body) => {
      const jeton = fs.readFileSync(path.join(donnees, 'local-token'), 'utf8').trim();
      const r = await fetch(base + url, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${jeton}` }, body: body ? JSON.stringify(body) : undefined });
      return { status: r.status, body: await r.json().catch(() => null) };
    };
    await attendreServeur(async () => (await fetch(`${base}/api/status`).catch(() => null)) !== null, `démarrage\n${sortie}`, ATTENTE);
    const arreter = () => new Promise((ok) => { child.on('exit', ok); child.kill('SIGTERM'); });
    return { api, sortie: () => sortie, arreter };
  }
  const etatEnBase = async (s) => (await s.api('GET', '/api/politique')).body;

  test('activé sans politique, coupé au démarrage sous politique sans rien effacer, revenu après son retrait', async () => {
    let s = await lancer({ avecPolitique: false });
    try {
      assert.equal((await s.api('POST', '/api/plugins/install', { path: FIXTURE })).status, 200);
      assert.equal((await s.api('POST', `/api/plugins/${NOM}/enable`)).body.ok, true);
      assert.equal((await s.api('GET', `/api/plugins/${NOM}/appels`)).status, 200);
    } finally { await s.arreter(); }

    pol.poser({});
    s = await lancer({ avecPolitique: true });
    try {
      assert.equal((await etatEnBase(s)).etat, 'appliquee');
      assert.deepEqual((await s.api('GET', '/api/plugins')).body, { plugins: [], desactive_par_politique: true });
      assert.equal((await s.api('GET', `/api/plugins/${NOM}/appels`)).status, 403);
      assert.doesNotMatch(s.sortie(), new RegExp(`\\[${NOM}\\] activé`), 'pas d’activation, donc pas de worker');
    } finally { await s.arreter(); }

    pol.retirer();
    s = await lancer({ avecPolitique: false });
    try {
      await attendreServeur(async () => {
        const l = (await s.api('GET', '/api/plugins')).body;
        const p = l && (l.plugins || []).find((x) => x.name === NOM);
        return !!(p && p.active);
      }, `le plugin revient, tel qu’il était\n${s.sortie()}`, ATTENTE);
      assert.equal((await s.api('GET', `/api/plugins/${NOM}/appels`)).status, 200);
    } finally { await s.arreter(); }
  });
});
