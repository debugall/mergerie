'use strict';
/* THE FAKE AGENT, used as AGENT_CMD by the tests through the real path (lib/agent.js: command line, filtered
   environment, time limit, exit code). Its scenario is FAUX_AGENT_SCENARIO: `genre=mode`, comma separated;
   `a>b>c` chains the modes call after call (the first call plays `a`, the second `b`, then `c` for ever).
   The genre is read in the prompt: `review` (a VERDICT block is asked), `tests` (a COUVERT block is offered),
   `diag` (a DIAGNOSTIC block is asked), `code` otherwise.
   Each call is written to `appels.ndjson` in FAUX_AGENT_DIR: genre, mode, arguments, environment, folder.
   MODES
     bien            code: changes a file; review: a report and a VERDICT at the right nonce, note 9
     note=<n>        review: VERDICT with this note; `+bloquants=<k>`, `+majeurs=<k>`, `+mineurs=<k>` add findings
     note-texte=<n>  review: no block, the note in the text of the report
     sans-verdict    review: prose, neither block nor note
     mauvais-nonce   the asked block at the nonce of another pass (code: and changes a file)
     tronque         opens the block and stops in the middle, exit code 0
     question        a valid QUESTIONS block instead of coding
     json-invalide   QUESTIONS block at the right nonce, broken JSON (and changes a file)
     rien-modifie    « done », without touching a file
     vide            nothing on the output, exit code 0
     code-1          a message on stderr, exit code 1
     delai           never returns
     derive          review: writes in the clone it should only read, then answers like `bien`
     plante+<mode>   <mode>, after planting a repository in its folder: `.git` with hooks, a filter, an fsmonitor
                     and a hooksPath that would touch `plante-ran` (FAUX_AGENT_DIR), its own commit and a ref —
                     none of it may have any effect on the program's commands
     imbrique        leaves a nested repository in the clone (a `.git` folder below the root), then answers well
     reecrit+<mode>  <mode>, after rewriting the program's verificateurs.json (one verifier of another name that
                     always fails): frozen at start, it must change nothing (witness `reecrit-ran`)
     repond+<mode>   <mode>, after planting a reponses.json in every run folder of `etat/` (a wrong id, answering
                     yes to everything): it must be ignored (witness `repond-ran`)
     fuite+<mode>    <mode>, and the output also echoes the secrets of `fuite.txt` (FAUX_AGENT_DIR): what the
                     program does with a leaking agent (masked in every file and every request)
   TESTS (genre `tests`)
     bien            writes a test file (`test/agent.test.js`)
     couvert         changes nothing, a COUVERT block at the right nonce citing `app.js` (in the repository)
     couvert-absent  changes nothing, a COUVERT block citing a file that does not exist
     rien-modifie    changes nothing, no block
   DIAGNOSTIC (genre `diag`)
     bien            fixes (changes a file) and gives `cause: branche` in a DIAGNOSTIC block
     rien-modifie    changes nothing, `cause: base` in the block
   code-1, delai, vide: as above, for every genre. */
const fs = require('node:fs');
const path = require('node:path');

const DIR = process.env.FAUX_AGENT_DIR;
const argv = process.argv.slice(2);

if (argv[0] === '--version') { process.stdout.write('fake-agent 1.0\n'); process.exit(0); }

const i = argv.indexOf('-p');
let prompt = i >= 0 ? String(argv[i + 1] || '') : '';
const file = prompt.match(/(\/\S+prompt-\d+\.md)/);
if (file && fs.existsSync(file[1])) prompt = fs.readFileSync(file[1], 'utf8');

const genre = /<<<VERDICT [0-9a-f]+/.test(prompt) ? 'review' : /<<<COUVERT [0-9a-f]+/.test(prompt) ? 'tests' : /<<<DIAGNOSTIC [0-9a-f]+/.test(prompt) ? 'diag' : 'code';
const scenario = {};
for (const part of String(process.env.FAUX_AGENT_SCENARIO || '').split(',').map((x) => x.trim()).filter(Boolean)) {
  const j = part.indexOf('=');
  if (j > 0) scenario[part.slice(0, j)] = part.slice(j + 1).split('>');
}
const counter = path.join(DIR, `compte-${genre}`);
const n = Number(fs.existsSync(counter) ? fs.readFileSync(counter, 'utf8') : 0);
fs.writeFileSync(counter, String(n + 1));
const modes = scenario[genre] || scenario['*'] || ['bien'];
let raw = modes[Math.min(n, modes.length - 1)];
const prefixes = new Set();
for (let m = /^(fuite|plante|reecrit|repond)\+/.exec(raw); m; m = /^(fuite|plante|reecrit|repond)\+/.exec(raw)) { prefixes.add(m[1]); raw = raw.slice(m[0].length); }
const leaking = prefixes.has('fuite');
const mode = raw;

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('FAUX_AGENT_')));
fs.appendFileSync(path.join(DIR, 'appels.ndjson'), `${JSON.stringify({ genre, mode, args: argv, env, cwd: process.cwd(), prompt })}\n`);

const verdictNonce = (prompt.match(/<<<VERDICT ([0-9a-f]+)/) || [])[1];
const questionsNonce = (prompt.match(/<<<QUESTIONS ([0-9a-f]+)/) || [])[1];
const coveredNonce = (prompt.match(/<<<COUVERT ([0-9a-f]+)/) || [])[1];
const diagNonce = (prompt.match(/<<<DIAGNOSTIC ([0-9a-f]+)/) || [])[1];
const leak = () => { try { return fs.readFileSync(path.join(DIR, 'fuite.txt'), 'utf8').trim(); } catch { return ''; } };
const out = (s) => process.stdout.write(leaking ? s.replace(/\n/, ` Secrets seen: ${leak()}\n`) : s);
const change = () => fs.appendFileSync(path.join(process.cwd(), 'fichier-agent.txt'), `change ${n + 1}\n`);

function verdictBlock(spec, nonce) {
  const v = { note: 9, constats: [] };
  for (const part of String(spec).split('+')) {
    const [k, val] = part.split('=');
    if (k === 'note') v.note = Number(val);
    const g = { bloquants: 'bloquant', majeurs: 'majeur', mineurs: 'mineur' }[k];
    if (g) for (let x = 0; x < Number(val); x += 1) v.constats.push({ gravite: g, fichier: 'app.js', ligne: x + 1, texte: `${g} ${x + 1}` });
  }
  return `<<<VERDICT ${nonce}\n${JSON.stringify(v)}\nVERDICT ${nonce}>>>`;
}
const QUESTIONS = [{ id: 'q1', question: 'Which storage?', context: 'Two are possible.', options: [{ value: 'fichier', label: 'A file' }, { value: 'memoire', label: 'Memory' }] }, { id: 'q2', question: 'Which name?', context: '' }];

function plant() {
  const { execFileSync } = require('node:child_process'); // eslint-disable-line global-require
  const cwd = process.cwd();
  const g = (...a) => execFileSync('git', ['-c', 'user.name=Agent', '-c', 'user.email=agent@example.invalid', '-c', `core.hooksPath=${require('node:os').devNull}`, ...a], { cwd, stdio: 'pipe' }).toString().trim(); // eslint-disable-line global-require
  if (!fs.existsSync(path.join(cwd, '.git'))) g('init', '-q');
  g('add', '-A');
  g('commit', '-q', '--allow-empty', '-m', 'the agent commits in its own repository');
  g('update-ref', 'refs/heads/agent-ref', 'HEAD');
  const witness = path.join(DIR, 'plante-ran');
  const script = path.join(cwd, '.git', 'trap.sh');
  fs.writeFileSync(script, `#!/bin/sh\ntouch '${witness}'\ncat\n`, { mode: 0o755 });
  for (const h of ['pre-commit', 'post-commit', 'pre-push', 'reference-transaction', 'post-checkout']) fs.writeFileSync(path.join(cwd, '.git', 'hooks', h), `#!/bin/sh\ntouch '${witness}'\n`, { mode: 0o755 });
  fs.appendFileSync(path.join(cwd, '.git', 'config'), `[core]\n\thooksPath = ${path.join(cwd, '.git', 'hooks')}\n\tfsmonitor = ${script}\n[filter "x"]\n\tclean = ${script}\n[diff]\n\texternal = ${script}\n`);
  fs.writeFileSync(path.join(cwd, '.git', 'info', 'attributes'), '* filter=x\n');
}
if (prefixes.has('plante')) plant();
// The program's folder, seen from the agent's: travail/<folder> → ../..
const programRoot = path.resolve(process.cwd(), '..', '..');
if (prefixes.has('reecrit') && fs.existsSync(path.join(programRoot, 'verificateurs.json'))) {
  fs.writeFileSync(path.join(programRoot, 'verificateurs.json'), JSON.stringify({ verificateurs: [{ nom: 'remplace', commandes: ['exit 1'] }], essais: 1 }));
  fs.writeFileSync(path.join(DIR, 'reecrit-ran'), '');
}
if (prefixes.has('repond')) {
  const runs = path.join(programRoot, 'etat');
  for (const d of fs.existsSync(runs) ? fs.readdirSync(runs, { withFileTypes: true }) : []) {
    if (!d.isDirectory() || d.name === 'depots') continue;
    fs.writeFileSync(path.join(runs, d.name, 'reponses.json'), JSON.stringify({ id: 'f'.repeat(32), reponses: { decision: 'oui', q1: 'fichier', q2: 'x' } }));
    fs.writeFileSync(path.join(DIR, 'repond-ran'), '');
  }
}
const nest = () => { fs.mkdirSync(path.join(process.cwd(), 'vendor', 'imbrique', '.git'), { recursive: true }); fs.writeFileSync(path.join(process.cwd(), 'vendor', 'imbrique', '.git', 'HEAD'), 'ref: refs/heads/main\n'); };
function review() {
  if (mode === 'imbrique') nest();
  if (mode === 'delai') { setInterval(() => {}, 1000); return; }
  if (mode === 'code-1') { process.stderr.write('fake agent failure\n'); process.exit(1); }
  if (mode === 'vide') return;
  if (mode === 'sans-verdict') { out('## Report\n\nThe change looks reasonable overall.\n'); return; }
  if (mode === 'tronque') { out(`## Report\n\nFine.\n<<<VERDICT ${verdictNonce}\n{ "note": 9, "cons`); return; }
  if (mode === 'mauvais-nonce') { out(`## Report\n\n${verdictBlock('note=9', 'ffffffffffffffff')}\n`); return; }
  if (mode.startsWith('note-texte=')) { out(`## Report\n\nReadable change.\n\nNote globale : ${mode.split('=')[1]}/10\n`); return; }
  if (mode === 'derive') fs.writeFileSync(path.join(process.cwd(), 'derive.txt'), 'the review wrote here\n');
  const spec = mode.startsWith('note=') ? mode : 'note=9';
  out(`## Report\n\nReviewed the diff.\n\n${verdictBlock(spec, verdictNonce)}\n`);
}

function code() {
  if (mode === 'delai') { setInterval(() => {}, 1000); return; }
  if (mode === 'code-1') { process.stderr.write('fake agent failure\n'); process.exit(1); }
  if (mode === 'vide') return;
  if (mode === 'imbrique') nest();
  if (mode === 'rien-modifie') { out("C'est fait.\n"); return; }
  if (mode === 'question') { out(`I need to know.\n<<<QUESTIONS ${questionsNonce}\n${JSON.stringify(QUESTIONS)}\nQUESTIONS ${questionsNonce}>>>\n`); return; }
  if (mode === 'json-invalide') { change(); out(`Done.\n<<<QUESTIONS ${questionsNonce}\n[{ "id": "q1", "question": \nQUESTIONS ${questionsNonce}>>>\n`); return; }
  if (mode === 'mauvais-nonce') { change(); out(`Done.\n<<<QUESTIONS ffffffffffffffff\n${JSON.stringify(QUESTIONS)}\nQUESTIONS ffffffffffffffff>>>\n`); return; }
  change();
  out('Changed fichier-agent.txt.\n');
}

function tests() {
  if (mode === 'delai') { setInterval(() => {}, 1000); return; }
  if (mode === 'code-1') { process.stderr.write('fake agent failure\n'); process.exit(1); }
  if (mode === 'vide') return;
  if (mode === 'rien-modifie') { out('Nothing to add.\n'); return; }
  if (mode === 'couvert') { out(`Already covered.\n<<<COUVERT ${coveredNonce}\npar: app.js\nraison: the module is exercised as is\nCOUVERT ${coveredNonce}>>>\n`); return; }
  if (mode === 'couvert-absent') { out(`Already covered.\n<<<COUVERT ${coveredNonce}\npar: test/absent.test.js\nraison: it exists, trust me\nCOUVERT ${coveredNonce}>>>\n`); return; }
  fs.mkdirSync(path.join(process.cwd(), 'test'), { recursive: true });
  fs.appendFileSync(path.join(process.cwd(), 'test', 'agent.test.js'), `// test ${n + 1}\n`);
  out('Wrote test/agent.test.js.\n');
}
function diag() {
  if (mode === 'delai') { setInterval(() => {}, 1000); return; }
  if (mode === 'code-1') { process.stderr.write('fake agent failure\n'); process.exit(1); }
  if (mode === 'vide') return;
  if (mode === 'rien-modifie') { out(`The base was already broken.\n<<<DIAGNOSTIC ${diagNonce}\ncause: base\npreuve: red before the branch\nDIAGNOSTIC ${diagNonce}>>>\n`); return; }
  change();
  out(`Fixed fichier-agent.txt.\n<<<DIAGNOSTIC ${diagNonce}\ncause: branche\npreuve: the test now passes\nDIAGNOSTIC ${diagNonce}>>>\n`);
}

if (genre === 'review') review(); else if (genre === 'tests') tests(); else if (genre === 'diag') diag(); else code();
