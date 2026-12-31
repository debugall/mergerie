'use strict';
/* UN ACCENT COUPÉ EN DEUX PAR LE TUYAU. Un `é` fait deux octets ; quand la sortie de l'agent arrive en morceaux, la coupure peut
 * tomber au milieu. Décoder chaque morceau à part en faisait « �� », au journal comme dans le rapport. Le faux binaire écrit le
 * premier octet, attend, puis le second — sur les trois chemins qui lisent un agent. */
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-utf8-'));
process.env.MERGERIE_DATA_DIR = tmp;
delete process.env.COPILOT_DRY_RUN;
delete process.env.COPILOT_ARGS;

const TEXTE = 'Vérifié : tout est à jour';
const bin = (nom) => {
  const f = path.join(tmp, nom);
  fs.writeFileSync(f, `#!${process.execPath}
const texte = ${JSON.stringify(TEXTE)};
if (process.argv.includes('--version')) { console.log('1.0.0'); process.exit(0); }
if (process.argv.includes('--help')) { console.log('--output-format --allow-tool --deny-tool'); process.exit(0); }
const sortie = Buffer.from(${JSON.stringify(nom)} === 'claude'
  ? JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', result: texte }) + '\\n' : texte + '\\n');
const i = sortie.indexOf(0xC3) + 1;
process.stdout.write(sortie.subarray(0, i), () => setTimeout(() => process.stdout.write(sortie.subarray(i)), 150));
`, 'utf8');
  fs.chmodSync(f, 0o755);
  return f;
};
process.env.COPILOT_BIN = bin('claude');
// Après les variables d'environnement : `core/paths` les lit au chargement.
const session = require('../src/agent/session');
const copilot = require('../src/agent/copilot');

after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

describe('Un caractère accentué coupé entre deux morceaux', () => {
  for (const [dit, nom, lancer] of [
    ['Claude, en événements', 'claude', (cwd, onLog) => session.runInSession({ key: 'a', prompt: 'x', cwd, saveur: 'review', onLog })],
    ['Copilot, en session', 'copilot', (cwd, onLog) => session.runInSession({ key: 'b', prompt: 'x', cwd, saveur: 'review', onLog })],
    ['sans session', 'inconnu', (cwd, onLog) => copilot.runPrompt('x', cwd, { kind: 'explain' }, onLog)],
  ]) {
    test(dit, async () => {
      process.env.COPILOT_BIN = bin(nom);
      const journal = [];
      const r = await lancer(fs.mkdtempSync(path.join(tmp, 'w-')), (m) => journal.push(String(m)));
      const rendu = typeof r === 'string' ? r : JSON.stringify(r);
      assert.ok(rendu.includes(TEXTE), rendu);
      assert.ok(!journal.join('\n').includes('\uFFFD'), journal.join('\n'));
    });
  }
});
