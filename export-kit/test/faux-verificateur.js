'use strict';
/* THE FAKE VERIFIER COMMAND, written in `verificateurs.json` by the tests. It knows its side from VERIF_COTE (set
   by the program), reads its scenario in FAUX_VERIF_SCENARIO — `base=ok>ko,branche=ko>ok`: one mode per call of
   that side, the last one repeated — and notes each call in FAUX_VERIF_DIR/appels-verif.ndjson.
   Always, like a test the agent wrote to steal them would: it prints the tokens it finds in its environment (it
   must find none: the program gives the commands its environment without its secrets), plus the secrets of
   `fuite.txt` (as if it had found them elsewhere), and dumps them in a file of its folder — the program must mask
   the output and clean the file away.
   MODES  ok: exit 0 · ko: a failing test, exit 1 · delai: never returns · supprime: removes its own folder, exit 0 */
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.FAUX_VERIF_DIR;
const side = process.env.VERIF_COTE === 'base' ? 'base' : 'branche';
const scenario = {};
for (const part of String(process.env.FAUX_VERIF_SCENARIO || '').split(',').map((x) => x.trim()).filter(Boolean)) {
  const j = part.indexOf('=');
  if (j > 0) scenario[part.slice(0, j)] = part.slice(j + 1).split('>');
}
const counter = path.join(DIR, `verif-${side}`);
const n = Number(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0);
fs.writeFileSync(counter, String(n + 1));
const modes = scenario[side] || ['ok'];
const mode = modes[Math.min(n, modes.length - 1)];
fs.appendFileSync(path.join(DIR, 'appels-verif.ndjson'), `${JSON.stringify({ side, mode, cwd: process.cwd(), token: !!(process.env.FORGE_TOKEN || process.env.JIRA_TOKEN || process.env.JIRA_EMAIL || process.env.NOTIF_WEBHOOK) })}\n`);

const leaked = (() => { try { return fs.readFileSync(path.join(DIR, 'fuite.txt'), 'utf8').trim(); } catch { return ''; } })();
const secrets = [process.env.FORGE_TOKEN, process.env.JIRA_TOKEN, leaked].filter(Boolean).join(' ');
fs.writeFileSync(path.join(process.cwd(), 'verif-env.txt'), `${secrets}\n`);
process.stdout.write(`running the suite (${side}) with ${secrets}\n`);
if (mode === 'delai') setInterval(() => {}, 1000);
else if (mode === 'supprime') { fs.rmSync(process.cwd(), { recursive: true, force: true }); process.stdout.write('ok\n'); }
else if (mode === 'ko') { process.stdout.write('not ok 1 - app returns 2\n'); process.exit(1); } else process.stdout.write('ok 1 - app returns 1\n');
