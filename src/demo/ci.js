'use strict';
/* La CI de la forge SIMULÉE pour le mode démo : pas de forge derrière, mais le badge d'une carte doit s'ouvrir sur
 * quelque chose de lisible. L'état dépend de l'id de la merge request (le même au badge et au détail) ; un
 * pipeline rouge a un job de tests en échec avec un vrai journal à lire, et le bouton Enquêter derrière.
 * Les gestes (relancer, annuler, lancer, nouveau pipeline) changent cet état en mémoire, le temps du processus :
 * relancer fait tourner, annuler annule, et le détail relu le montre. */

const ETATS = ['success', 'failed', 'running', 'success'];
const COUVERTURE = [83.4, 61, null, 92.7];
const SIMULE = new Map();   // mrId -> { tests, deploy } posés par un geste

function etats(mr) {
  const s = SIMULE.get(Number(mr.id));
  const tests = s ? s.tests : ETATS[Number(mr.id) % ETATS.length];
  // Le déploiement attend une main après des tests verts, est sauté après un échec, attend son tour sinon.
  const deploy = s && s.deploy ? s.deploy : tests === 'success' ? 'manual' : tests === 'running' ? 'pending' : 'skipped';
  return { tests, deploy };
}
function etatPipeline({ tests, deploy }) {
  if (tests === 'failed') return 'failed';
  if (tests === 'canceled') return 'canceled';
  if (tests === 'running' || deploy === 'running') return 'running';
  return 'success';
}

function badge(mr) {
  return { state: etatPipeline(etats(mr)), url: null, label: '', coverage: COUVERTURE[Number(mr.id) % COUVERTURE.length] };
}

function gestesJob(e) {
  if (e === 'manual') return ['lancer'];
  if (e === 'running' || e === 'pending') return ['annuler'];
  if (e === 'success' || e === 'failed' || e === 'canceled') return ['relancer'];
  return [];
}

function detail(mr) {
  const e = etats(mr);
  const state = etatPipeline(e);
  const base = Number(mr.id) * 100;
  const job = (n, name, stage, etat, duration) => ({
    id: String(base + n), name, stage, state: etat, duration, url: null, allow_failure: false,
    failure_reason: etat === 'failed' ? 'script_failure' : null,
    logs: !['pending', 'manual', 'skipped', 'running'].includes(etat), gestes: gestesJob(etat),
  });
  const jobs = [
    job(1, 'install', 'build', 'success', 42),
    job(2, 'lint', 'test', 'success', 18),
    job(3, 'unit-tests', 'test', e.tests, e.tests === 'running' ? null : 131),
    job(4, 'deploy-preview', 'deploy', e.deploy, e.deploy === 'success' ? 64 : null),
  ];
  const gestes = ['nouveau'];
  if (jobs.some((j) => j.state === 'failed' || j.state === 'canceled')) gestes.unshift('relancer-echecs');
  if (state === 'running') gestes.unshift('annuler');
  return { id: String(base), state, url: null, label: `#${base}`, sha: mr.current_sha || null, jobs, gestes };
}

function geste(mr, nom, job) {
  const e = etats(mr);
  const n = job == null ? null : Number(String(job).slice(-1));
  if (nom === 'nouveau' || nom === 'relancer-echecs' || (nom === 'relancer' && n === 3)) { e.tests = 'running'; e.deploy = 'pending'; }
  else if (nom === 'annuler') {
    if (n === 4 || (n == null && ['running', 'pending'].includes(e.deploy))) e.deploy = 'canceled';
    if ((n == null || n === 3) && e.tests === 'running') e.tests = 'canceled';
  }
  else if ((nom === 'lancer' || nom === 'relancer') && n === 4) e.deploy = 'running';
  SIMULE.set(Number(mr.id), e);
  return { ok: true, n: 1, demo: true };
}

function workflows() {
  return [{ id: '101', name: 'CI', path: '.github/workflows/ci.yml' }, { id: '102', name: 'Deploy preview', path: '.github/workflows/deploy.yml' }];
}

function journal(mr, job) {
  const echec = etats(mr).tests === 'failed' && String(job).endsWith('3');
  const lignes = [
    '\x1b[0Ksection_start:1766400000:prepare_script\r\x1b[0KPreparing environment',
    'Running on runner-ci-02 via docker (node:22)',
    '$ npm ci',
    'added 412 packages in 9s',
    '$ npm test',
    'TAP version 13',
    'ok 1 - auth › login with valid credentials',
    'ok 2 - auth › refresh token',
  ];
  if (echec) {
    lignes.push(
      '\x1b[31mnot ok 3 - auth › expired token is rejected\x1b[0m',
      '  ---',
      '  error: expected 401, received 500',
      '  at AuthController.login (src/auth/controller.js:48:17)',
      '  TypeError: Cannot read properties of undefined (reading \'exp\')',
      '  ...',
      '# tests 3', '# pass 2', '# fail 1',
      '\x1b[31;1mERROR: Job failed: exit code 1\x1b[0m',
    );
  } else {
    lignes.push('ok 3 - auth › expired token is rejected', '# tests 3', '# pass 3', '# fail 0', '\x1b[32;1mJob succeeded\x1b[0m');
  }
  return `${lignes.join('\n')}\n`;
}

module.exports = { badge, detail, journal, geste, workflows };
