'use strict';
/* LA POLITIQUE NE SE CONTOURNE PAS (revue RSSI n°2, P0.5, P1.3, P1.4).
 *
 * Un serveur sous une politique stricte, et un utilisateur qui essaie tout ce qui n'est pas l'écran :
 *   - la BASE SQLite écrite directement (mode de l'agent, pipelines, vérifications automatiques, plugins) ;
 *   - l'API appelée sans l'écran (valeurs contraires à la politique, plugins, pipelines) ;
 *   - le FICHIER de politique changé sous un serveur qui tourne : remplacé, retiré, signature cassée, clé remplacée,
 *     expiré, champ inconnu — le lancement suivant le voit, sans attendre la relecture périodique ;
 *   - un lancement après un remplacement que personne n'a relu (`politique.aJour`, appelé par chaque lancement) ;
 *   - un seul point d'exécution des commandes de vérificateur (toutes les origines y passent, isolées).
 * Sans politique, rien de tout cela ne joue : dit par le dernier test. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const crypto = require('node:crypto');
const path = require('node:path');
const { preparerPolitique } = require('./helpers/politique');
const { startApp } = require('./helpers/app');
const { lireSource: sourceDe } = require('./helpers/sources');

const STRICTE = {
  agents: { mode: 'secure', backends_autorises: ['copilot'] },
  plugins: { actifs: false },
  pipelines: { actifs: false },
  verificateurs: { automatiques: false, isolation: true, home_jetable: true },
};

describe('Politique — non-contournement', () => {
  let pol; let app; let politique; let config;
  const relire = (contenu, o) => { if (contenu === null) pol.retirer(); else pol.poser(contenu, o); return politique.relire(); };

  before(async () => {
    pol = preparerPolitique();
    delete process.env.MERGERIE_SECURITY_POLICY;
    app = await startApp();
    /* eslint-disable global-require */
    politique = require('../src/core/politique');
    config = require('../src/data/config');
    /* eslint-enable global-require */
  });
  after(async () => {
    pol.retirer();
    politique.relire();
    await app.stop();
  });

  test('base écrite directement : les valeurs contraires à la politique sont recouvertes à la lecture', async () => {
    relire(STRICTE);
    // Ce qu'un utilisateur ferait avec `sqlite3` : chaque table où vit le champ.
    for (const [champ, v] of [['agent_mode', 'yolo'], ['agent_write_mode', 'large'], ['pipelines_enabled', 1], ['auto_review_new', 1], ['auto_rereview_stale', 1]]) {
      for (const table of ['config', 'local_config']) { try { app.db.prepare(`UPDATE ${table} SET ${champ} = ? WHERE id = 1`).run(v); } catch { /* pas dans cette table */ } }
    }
    const c = config.getConfig();
    assert.equal(c.agent_mode, 'secure');
    assert.equal(c.agent_write_mode, 'allowlist', '`large` se lit `allowlist` sous mode sécurisé');
    assert.equal(String(c.pipelines_enabled), '0');
    assert.equal(String(c.auto_review_new), '0');
    const vu = (await app.api('GET', '/api/config')).body;
    assert.equal(vu.agent_mode, 'secure', 'l’API rend la valeur imposée, pas celle de la base');
    // Les coupures se lisent dans la politique, jamais dans la base.
    assert.equal(politique.pluginsCoupes(), true);
    assert.equal(politique.pipelinesCoupes(), true);
    assert.equal(politique.verifsAutoInterdites(), true);
    // La politique elle-même ne vit pas dans la base : `core/politique.js` ne l'ouvre jamais.
    assert.doesNotMatch(sourceDe('core/politique.js'), /require\(['"]\.\.\/db|require\(['"]\.\.\/data\//);
  });

  test('API sans l’écran : valeurs contraires refusées côté serveur, plugins et pipelines fermés', async () => {
    relire(STRICTE);
    // La base revenue à des valeurs permises (le test précédent l'a écrite) : la route juge une écriture NOUVELLE.
    for (const [champ, v] of [['agent_mode', 'secure'], ['agent_write_mode', 'sandbox']]) {
      for (const table of ['config', 'local_config']) { try { app.db.prepare(`UPDATE ${table} SET ${champ} = ? WHERE id = 1`).run(v); } catch { /* pas dans cette table */ } }
    }
    for (const [corps, re] of [[{ agent_write_mode: 'large' }, /./], [{ agent_args: '--yolo' }, /./], [{ agent_backend: 'claude' }, /./], [{ agent_write_allow: 'Bash(*)' }, /./], [{ agent_mode: 'yolo' }, /./], [{ pipelines_enabled: '1' }, /./], [{ auto_review_new: '1' }, /./]]) {
      const r = await app.api('PUT', '/api/config', corps);
      assert.equal(r.status, 403, `${JSON.stringify(corps)} : ${JSON.stringify(r.body)}`);
      assert.match(String(r.body.error), re);
    }
    assert.equal((await app.api('GET', '/api/config')).body.agent_mode, 'secure');
    // Pipelines : import, création, lancement refusés (403) ; l'arrêt reste permis.
    for (const [m, u, b] of [['POST', '/api/pipelines/import', { nom: 'x', noeuds: [] }], ['POST', '/api/pipelines', { nom: 'x' }]]) {
      const r = await app.api(m, u, b);
      assert.equal(r.status, 403, `${u} : ${r.status}`);
    }
    // Plugins : installation, activation refusées.
    for (const [m, u, b] of [['POST', '/api/plugins/install', { url: 'https://exemple.test/p.git' }], ['POST', '/api/plugins/x/enable', {}],
      ['POST', '/api/plugins/rescan', {}], ['PUT', '/api/plugins/x/settings', {}]]) {
      const r = await app.api(m, u, b);
      assert.equal(r.status, 403, `${u} : ${r.status} ${JSON.stringify(r.body)}`);
    }
  });

  test('fichier changé sous un serveur qui tourne : le lancement suivant le voit, sans relecture', () => {
    relire({ ...STRICTE, version: 'v1' });
    assert.equal(politique.etat().version, 'v1');
    // Remplacée : la version en cache reste v1 tant que personne ne relit — `aJour` (appelé par chaque lancement) la voit.
    pol.poser({ ...STRICTE, version: 'v2' });
    assert.equal(politique.etat().version, 'v1', 'le cache n’a pas encore relu');
    assert.equal(politique.aJour().version, 'v2');
    // Signature cassée, champ inconnu, expirée, clé remplacée : mode restreint, jamais une lecture permissive.
    pol.poser({ ...STRICTE, version: 'v3' }, { falsifier: true });
    assert.equal(politique.aJour().etat, 'restreint');
    // Une politique cassée ne rouvre rien : plugins, pipelines et vérifications automatiques restent coupés (P1.3, P1.4).
    assert.deepEqual([politique.pluginsCoupes(), politique.pipelinesCoupes(), politique.verifsAutoInterdites()], [true, true, true]);
    pol.poser({ ...STRICTE, version: 'v4', inconnu: { x: 1 } });
    assert.deepEqual([politique.aJour().etat, politique.etat().raison], ['restreint', 'schema']);
    pol.poser({ ...STRICTE, version: 'v5', verificateurs: { ...STRICTE.verificateurs, regle_inventee: true } });
    assert.equal(politique.aJour().etat, 'restreint', 'une règle de sécurité inconnue : refus, pas une interprétation');
    pol.poser({ ...STRICTE, version: 'v6', expire_le: new Date(Date.now() - 1000).toISOString() });
    assert.deepEqual([politique.aJour().etat, politique.etat().raison], ['restreint', 'expiree']);
    pol.poser({ ...STRICTE, version: 'v7' });
    assert.equal(politique.aJour().etat, 'appliquee');
    const cle = path.join(pol.dossier, 'mergerie-policy.pub');
    const vraie = fs.readFileSync(cle);
    fs.writeFileSync(cle, crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }));
    try { assert.equal(politique.aJour().etat, 'restreint', 'clé remplacée : la signature ne tient plus'); } finally { fs.writeFileSync(cle, vraie); }
    assert.equal(politique.aJour().etat, 'appliquee');
    // Retirée : ici, le fichier de test (`MERGERIE_POLICY_FILE`) — sur un poste administré, la clé du dossier système
    // fait du retrait un mode restreint (`administreParDossier`, test unitaire).
    pol.retirer();
    assert.equal(politique.aJour().etat, 'absente');
  });

  test('un lancement d’agent après un remplacement non relu est jugé par la NOUVELLE politique', () => {
    const agentpolicy = require('../src/agent/policy');   // eslint-disable-line global-require
    relire({ agents: { mode: 'secure' } });
    pol.poser({ agents: { mode: 'secure', backends_autorises: ['codex'] } });   // personne ne relit
    assert.throws(() => agentpolicy.argvPermissions({ backend: 'claude', bin: 'claude', extra: [], kind: 'review', cwd: app.dataDir }),
      (e) => /backend|politique|policy/i.test(String(e.motif || e.message)));
    relire(null);
  });

  test('chaque job part sous la politique en vigueur ; un seul point d’exécution des vérificateurs, isolé', () => {
    // L'ordonnanceur relit avant de lancer un job mis en file : le job est jugé au départ, jamais à la mise en file.
    assert.match(sourceDe('jobs/ordonnanceur.js'), /function launch\(entry, lane\) \{[\s\S]{0,400}politique'\)\.aJour\(\)/);
    for (const f of ['verify/verifyrun.js', 'jobs/pipeline/moteur.js', 'plugins/chargeur.js']) assert.match(sourceDe(f), /aJour\(\)/, f);
    // Toutes les origines (main, automatique, pipeline, chaîne de validation, synchronisation) passent par
    // `executerVerification`, qui n'a qu'un `spawn` — celui que l'isolation enveloppe.
    const vr = sourceDe('verify/verifyrun.js');
    assert.equal((vr.match(/\bspawn\(/g) || []).length, 1);
    assert.match(vr, /isolation\.envelopper\(programme, args, bac\)/);
    for (const f of ['verify/verify.js', 'verify/politique-verif.js', 'verify/verifierenv.js', 'jobs/verifications.js', 'review/converge.js']) {
      assert.doesNotMatch(sourceDe(f), /\bspawn(Sync)?\(|execFile(Sync)?\(/, `${f} ne lance aucune commande de vérificateur`);
    }
  });

  test('sans politique, rien ne change : la base fait foi', async () => {
    relire(null);
    app.db.prepare('UPDATE local_config SET agent_mode = ? WHERE id = 1').run('yolo');
    assert.equal(config.getConfig().agent_mode, 'yolo');
    app.db.prepare('UPDATE local_config SET agent_mode = ? WHERE id = 1').run('secure');
    assert.equal(politique.pluginsCoupes(), false);
    assert.equal(politique.pipelinesCoupes(), false);
  });
});
