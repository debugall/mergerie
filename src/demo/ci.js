'use strict';
/* La CI de la forge SIMULÉE pour le mode démo : pas de forge derrière, mais le badge d'une carte doit s'ouvrir sur
 * quelque chose de lisible. L'état dépend de l'id de la merge request (le même au badge et au détail) ; un
 * pipeline rouge a un job de tests en échec avec un vrai journal à lire, et le bouton Enquêter derrière. */

const ETATS = ['success', 'failed', 'running', 'success'];
const etat = (mr) => ETATS[Number(mr.id) % ETATS.length];
const COUVERTURE = [83.4, 61, null, 92.7];

function badge(mr) {
  return { state: etat(mr), url: null, label: '', coverage: COUVERTURE[Number(mr.id) % COUVERTURE.length] };
}

function detail(mr) {
  const e = etat(mr);
  const base = Number(mr.id) * 100;
  const job = (n, name, stage, state, duration, logs = true) => ({
    id: String(base + n), name, stage, state, duration, url: null, allow_failure: false, failure_reason: state === 'failed' ? 'script_failure' : null, logs,
  });
  const tests = { success: 'success', failed: 'failed', running: 'running' }[e];
  return {
    state: e, url: null, label: `#${base}`, sha: mr.current_sha || null,
    jobs: [
      job(1, 'install', 'build', 'success', 42),
      job(2, 'lint', 'test', 'success', 18),
      job(3, 'unit-tests', 'test', tests, e === 'running' ? null : 131, e !== 'running'),
      job(4, 'deploy-preview', 'deploy', e === 'success' ? 'success' : 'pending', e === 'success' ? 64 : null, e === 'success'),
    ],
  };
}

function journal(mr, job) {
  const echec = etat(mr) === 'failed' && String(job).endsWith('3');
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

module.exports = { badge, detail, journal };
