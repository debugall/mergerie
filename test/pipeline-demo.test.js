'use strict';
/* LE MODE DÉMO MONTRE LES PIPELINES (A-NRG-09) : `scripts/demo-seed.js` sème trois pipelines et un lancement dans
   chaque état — et rien ne s'y déclenche tout seul. Le script tourne dans un processus enfant, sur un dossier de
   données jetable posé dans SON environnement (il commence par effacer sa cible). */
const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const RACINE = path.join(__dirname, '..');

describe('La démo montre les pipelines', () => {
  test('A-NRG-09 trois pipelines et leurs lancements, dans chaque état', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'demo-pipelines-'));
    const env = { ...process.env, MERGERIE_DATA_DIR: dir, MERGERIE_DEMO: '1' };
    execFileSync('node', [path.join(RACINE, 'scripts', 'demo-seed.js')], { env, stdio: 'pipe', cwd: RACINE });
    const fichier = path.join(dir, 'pipelines.json');
    // Relu dans un fichier : `process.exit` couperait une sortie longue écrite dans un tube.
    const lecture = `const p = require('./src/jobs/pipeline');
      const pipelines = p.donnees.tous().map((x) => ({ name: x.name, draft: x.draft, enabled: x.enabled, declencheur: p.declencheurs.declencheurDe(x).type }));
      const runs = p.actions.lister({ limite: 50 }).runs.map((r) => ({ id: r.id, etat: r.etat, outcome: r.outcome, a_toi: r.a_toi, parcours: r.parcours.length, nom: r.pipeline_name }));
      const boucle = runs.find((r) => r.etat === 'a_toi');
      // L'export en code autonome marche en démo (il ne lit ni forge ni Jira) : celui du pipeline manuel.
      const manuel = p.donnees.tous().find((x) => p.declencheurs.declencheurDe(x).type === 'declencheur.manuel');
      const ap = p.exportCode.apercu(manuel.uid, { forge: 'gitlab', langue: 'fr' });
      const archive = ap.refus.length ? null : p.exportCode.archiver(manuel.uid, { forge: 'gitlab', langue: 'fr' });
      const exportDemo = { nom: manuel.name, refus: ap.refus, octets: archive ? archive.zip.length : 0 };
      const detail = boucle ? p.actions.vue(boucle.id) : null;
      require('fs').writeFileSync(process.argv[1], JSON.stringify({ pipelines, runs, boucle: detail && detail.fleches.f5, noeuds: detail && detail.noeuds, exportDemo }));
      process.exit(0);`;
    execFileSync('node', ['-e', lecture, fichier], { env, cwd: RACINE, stdio: 'pipe' });
    const d = JSON.parse(fs.readFileSync(fichier, 'utf8'));
    try {
      assert.equal(d.pipelines.length, 3);
      assert.deepEqual(d.pipelines.map((p) => p.declencheur).sort(), ['declencheur.evenement', 'declencheur.horaire', 'declencheur.manuel']);
      assert.ok(d.pipelines.every((p) => p.enabled === false), 'rien n’est armé en démo');
      assert.ok(d.pipelines.every((p) => p.draft === false), JSON.stringify(d.pipelines));
      // Un lancement dans chaque état.
      const etats = d.runs.map((r) => (r.etat === 'termine' ? `termine/${r.outcome}` : r.etat)).sort();
      assert.deepEqual(etats, ['a_toi', 'arrete', 'en_cours', 'termine/avec_echecs', 'termine/vert']);
      // « À toi » : une approbation, avec sa réponse possible ; la boucle des retours de review est à 2/3.
      const atoi = d.runs.find((r) => r.etat === 'a_toi');
      assert.deepEqual([atoi.a_toi[0].cle, atoi.a_toi[0].code, atoi.a_toi[0].actions], ['base_rouge', 'approbation', ['continuer', 'refuser']]);
      assert.deepEqual(d.boucle, { parcours: 2, emprunts: 2, max: 3 });
      assert.equal(d.noeuds.review.tour, 3);
      assert.equal(d.noeuds.tests.etat, 'a_venir');
      assert.ok(d.runs.every((r) => r.parcours >= 2));
      assert.deepEqual(d.exportDemo.refus, [], 'le pipeline manuel de la démo s’exporte');
      assert.ok(d.exportDemo.octets > 10000, JSON.stringify(d.exportDemo));
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });
});
