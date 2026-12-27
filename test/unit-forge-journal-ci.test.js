'use strict';
/* Le journal d'un job de CI tel qu'on le lit dans Mergerie (`src/forge/journal-ci.js`) : couleurs, sections GitLab,
   retours chariot et horodatages GitHub retirés ; la FIN gardée dans une borne de lignes et d'octets ; les jetons
   de ce poste et ce qui ressemble à un secret masqués. Pur : rien de `src/` qui touche une base. */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { nettoyerJournal, extraireEchecs, etatJobGitlab, MAX_LIGNES } = require('../src/forge/journal-ci');

test('couleurs, sections, retours chariot et horodatages retirés', () => {
  const r = nettoyerJournal('\x1b[0Ksection_start:1766400000:prepare[collapsed=true]\r\x1b[0KPréparation\n'
    + '2026-12-01T10:00:00.1234567Z bonjour\n10%\r55%\r100%\r\n\x1b[31;1mERREUR\x1b[0m\nsection_end:1766400001:prepare\r\x1b[0K\n');
  assert.equal(r.texte, 'Préparation\nbonjour\n100%\nERREUR\n');
  assert.equal(r.tronque, false);
});

test('la fin est gardée, bornée en lignes puis en octets', () => {
  const r = nettoyerJournal(Array.from({ length: MAX_LIGNES + 500 }, (_, i) => `l${i}`).join('\n'));
  assert.equal(r.tronque, true);
  assert.equal(r.lignes, MAX_LIGNES + 500);
  assert.equal(r.montrees, MAX_LIGNES);
  assert.match(r.texte, /^l500\n/);
  assert.match(r.texte, /l2499$/);
  const gros = nettoyerJournal(Array.from({ length: 300 }, (_, i) => `${i} ${'x'.repeat(2000)}`).join('\n'));
  assert.equal(gros.tronque, true);
  assert.ok(Buffer.byteLength(gros.texte) <= 400 * 1024);
  assert.match(gros.texte, /^\d+ x/, 'coupé sur une frontière de ligne');
  assert.match(gros.texte, /299 x+$/);
});

test('les valeurs exactes données et les motifs de jetons sont masqués', () => {
  const r = nettoyerJournal('echo s3cr3t-du-poste-42\ntoken=glpat-abcdefghijklmnopqrstuvwx fin\ncourt=abc\n', { masques: ['s3cr3t-du-poste-42', 'abc'] });
  assert.equal(r.texte, 'echo [secret masqué]\ntoken=[secret masqué] fin\ncourt=abc');
});

test('une clé privée est masquée en entier — bloc complet, bloc sans fin, fin orpheline après la coupe', () => {
  const bloc = '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\nqwerty\n-----END RSA PRIVATE KEY-----';
  assert.equal(nettoyerJournal(`avant\n${bloc}\naprès\n`).texte, 'avant\n[clé privée masquée]\naprès');
  assert.equal(nettoyerJournal('x\n-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXk\nsuite\n').texte, 'x\n[clé privée masquée]');
  // Le début du bloc est parti avec la coupe des 2 000 lignes : son corps et sa fin restent, et sont masqués.
  const orpheline = Array.from({ length: MAX_LIGNES + 10 }, (_, i) => `k${i}`).join('\n') + '\n-----END PRIVATE KEY-----\nfin\n';
  assert.equal(nettoyerJournal(`-----BEGIN PRIVATE KEY-----\n${orpheline}`.replace('-----BEGIN PRIVATE KEY-----\n', 'pas une clé\n')).texte.split('\n')[0], '[clé privée masquée]');
});

test('un brut énorme est coupé à sa fin avant tout traitement, sans inventer le total, et reste rapide', () => {
  const debut = Date.now();
  const r = nettoyerJournal(`${'section_start:1:a['.padEnd(5000, 'x')}\n`.repeat(1000) + 'dernière\n');
  assert.ok(Date.now() - debut < 2000);
  assert.equal(r.tronque, true);
  assert.equal(r.lignes, null, 'le total n’est pas connu');
  assert.match(r.texte, /dernière$/);
});

test('l’état d’un job GitLab sur le vocabulaire commun', () => {
  assert.deepEqual(['success', 'failed', 'running', 'created', 'waiting_for_resource', 'manual', 'skipped', 'canceling', ''].map(etatJobGitlab),
    ['success', 'failed', 'running', 'pending', 'pending', 'manual', 'skipped', 'canceled', 'pending']);
});

/* CE QU'ON REMET À UN AGENT : LES ZONES D'ÉCHEC. Mesuré sur la CI de ce dépôt — 40 181 lignes, les deux `not ok` vers la
   ligne 10 830, vingt minutes de suite après eux : la fin du journal n'en disait rien. */
test('extraireEchecs : les échecs où qu’ils soient, les premiers d’abord, puis la fin ; borné, masqué', () => {
  const bruit = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `2026-12-27T20:54:53.1422018Z     ok ${a + i} - cas ${a + i} TypeError attendu`).join('\n');
  const brut = `${bruit(1, 5000)}\n2026-12-27T20:54:53.1Z     not ok 5001 - total faux\n2026-12-27T20:54:53.1Z       error: 'attendu 3, reçu 4 jeton-secret-du-poste'\n${bruit(5002, 30000)}\n`
    + `\x1b[31mAssertionError: seconde cause\x1b[0m\n${bruit(30001, 40000)}\n# fail 2\n##[error]Process completed with exit code 1.\n`;
  const r = extraireEchecs(brut, { masques: ['jeton-secret-du-poste'], max: 5500 });
  assert.equal(r.lignes, 40004);
  assert.equal(r.zones, 2, 'deux zones avant la fin : un « ok » qui cite TypeError n’en est pas une');
  assert.ok(r.texte.length <= 5800, String(r.texte.length));
  assert.match(r.texte, /^\[ligne 4998\]\n/);
  assert.match(r.texte, /not ok 5001 - total faux\n\s+error: 'attendu 3, reçu 4 \[secret masqué\]'/);
  assert.match(r.texte, /AssertionError: seconde cause/);
  assert.ok(r.texte.indexOf('not ok 5001') < r.texte.indexOf('seconde cause'));
  assert.match(r.texte, /# fail 2\n##\[error\]Process completed with exit code 1\.$/);
  assert.ok(!/cas 2500\b/.test(r.texte) && !/cas 20000\b/.test(r.texte) && !r.texte.includes('\x1b') && !/2026-12-27T/.test(r.texte));
});

test('extraireEchecs : aucune forme d’échec reconnue → la fin seule ; trop de zones → les premières, et le dire', () => {
  const calme = Array.from({ length: 500 }, (_, i) => `étape ${i + 1}`).join('\n');
  const r = extraireEchecs(calme, { max: 5500 });
  assert.equal(r.zones, 0);
  assert.match(r.texte, /^étape 381\n/);
  assert.match(r.texte, /étape 500$/);
  const partout = Array.from({ length: 400 }, (_, i) => `${'x'.repeat(60)}\n`.repeat(40) + `not ok ${i + 1} - cas ${i + 1}`).join('\n');
  const p = extraireEchecs(partout, { max: 3000 });
  assert.ok(p.texte.length <= 3300, String(p.texte.length));
  assert.match(p.texte, /not ok 1 - cas 1\b/);
  assert.match(p.texte, /autre\(s\) zone\(s\) d'échec non reprise\(s\)/);
  assert.match(p.texte, /not ok 400 - cas 400$/);
  assert.equal(extraireEchecs('').texte, '');
});

/* UNE LISTE DE FORMES, PAS UNE DÉTECTION D'OUTIL : chaque outil courant a ici la ligne qu'il écrit quand il échoue. Un
   outil ajouté à `MARQUE_ECHEC` ajoute sa ligne ; une ligne qui n'est PAS un échec ne doit pas en devenir un. */
test('extraireEchecs : la ligne d’échec de chaque outil courant est reconnue, le bruit ne l’est pas', () => {
  const autour = (ligne) => `${'calme\n'.repeat(300)}${ligne}\n${'calme\n'.repeat(300)}`;
  const echecs = {
    'node:test': '    not ok 16 - total faux',
    jest: 'FAIL src/panier.test.js',
    pytest: 'FAILED tests/test_panier.py::test_total - assert 3 == 4',
    'pytest (section)': '=================================== FAILURES ===================================',
    'pytest (ligne E)': 'E       assert 3 == 4',
    'go test': '--- FAIL: TestTotal (0.00s)',
    phpunit: 'There was 1 failure:',
    'phpunit (assertion)': 'Failed asserting that 4 matches expected 3.',
    'phpunit (bilan)': 'FAILURES!',
    php: 'PHP Fatal error:  Uncaught TypeError: total(): Argument #1 must be of type int',
    maven: '[ERROR] Tests run: 12, Failures: 1, Errors: 0, Skipped: 0',
    'maven (surefire)': 'Tests run: 3, Failures: 1, Errors: 0, Skipped: 0, Time elapsed: 0.04 s <<< FAILURE! - in PanierTest',
    gradle: 'BUILD FAILED in 12s',
    eslint: '  12:5  error  \'total\' is assigned a value but never used  no-unused-vars',
    'eslint (bilan)': '✖ 3 problems (3 errors, 0 warnings)',
    tsc: 'src/panier.ts(12,5): error TS2322: Type \'string\' is not assignable to type \'number\'.',
    rustc: 'error[E0308]: mismatched types',
    gcc: 'panier.c:12:5: error: expected \';\' before \'}\' token',
    java: 'java.lang.NullPointerException: Cannot invoke "Panier.total()"',
    python: 'Traceback (most recent call last):',
    go: 'panic: runtime error: index out of range [3] with length 3',
    npm: 'npm ERR! code ELIFECYCLE',
    'GitHub Actions': '##[error]Process completed with exit code 1.',
    'GitLab runner': 'ERROR: Job failed: exit code 1',
  };
  for (const [outil, ligne] of Object.entries(echecs)) {
    const r = extraireEchecs(autour(ligne));
    assert.equal(r.zones, 1, `${outil} : « ${ligne} »`);
    assert.ok(r.texte.includes(ligne.trim()), outil);
  }
  for (const ligne of ['    ok 12 - rend une TypeError quand le total manque', '0 errors, 0 warnings', 'Tests run: 12, Failures: 0, Errors: 0, Skipped: 0', '[INFO] BUILD SUCCESS', 'on_failure: never', 'Downloading error-stack-parser-2.1.4.tgz', '  12:5  warning  Unexpected console statement  no-console']) {
    assert.equal(extraireEchecs(autour(ligne)).zones, 0, `pas un échec : « ${ligne} »`);
  }
});

/* Revue de sécurité : découper AVANT de masquer laissait sortir le corps d'une clé privée dont l'en-tête était hors de
   la fenêtre gardée, et aucun plafond ne bornait un journal énorme. */
test('extraireEchecs : masqué avant d’être découpé (clé privée à cheval sur une fenêtre, jeton), et borné', () => {
  const corps = Array.from({ length: 40 }, (_, i) => `MIIEvQIBADANBgkqhkiG9w0BAQEFAASC${String(i).padStart(4, '0')}`).join('\n');
  // L'en-tête de la clé est 30 lignes AVANT l'échec : hors de la fenêtre (3 lignes avant), son corps dedans.
  const brut = `${'calme\n'.repeat(500)}-----BEGIN RSA PRIVATE KEY-----\n${corps.split('\n').slice(0, 30).join('\n')}\nnot ok 1 - total faux\n${corps.split('\n').slice(30).join('\n')}\n-----END RSA PRIVATE KEY-----\n`
    + `jeton imprimé : jeton-secret-du-poste\n${'calme\n'.repeat(500)}`;
  const r = extraireEchecs(brut, { masques: ['jeton-secret-du-poste'] });
  assert.ok(!/MIIEvQIBADANBgkqhkiG9w0BAQEFAASC/.test(r.texte), 'aucune ligne du corps de la clé');
  assert.ok(!r.texte.includes('jeton-secret-du-poste'));
  // Une clé qui contient elle-même la marque d'échec : masquée en bloc, la zone montre le masque.
  const dedans = extraireEchecs(`${'calme\n'.repeat(300)}AssertionError: avant\n-----BEGIN PRIVATE KEY-----\n${corps}\n-----END PRIVATE KEY-----\n${'calme\n'.repeat(300)}`);
  assert.match(dedans.texte, /AssertionError: avant\n\[clé privée masquée\]/);
  assert.ok(!/MIIEvQ/.test(dedans.texte));
  // Quarante Mo : la tête et la queue sont lues, le milieu non — et vite.
  const debut = Date.now();
  const enorme = extraireEchecs(`not ok 1 - au début\n${'x'.repeat(99)}\n`.repeat(1) + `${'y'.repeat(99)}\n`.repeat(400000) + 'not ok 2 - à la fin\n');
  assert.ok(Date.now() - debut < 5000, `${Date.now() - debut} ms`);
  assert.match(enorme.texte, /not ok 1 - au début/);
  assert.match(enorme.texte, /not ok 2 - à la fin$/);
  assert.ok(enorme.lignes < 200000, 'le milieu n’a pas été découpé en lignes');
});

test('extraireEchecs — un code de couleur DANS un en-tête de clé ou dans un secret ne déjoue pas le masque', () => {
  const E = '\x1b[0m';
  const corps = Array.from({ length: 8 }, (_, i) => `MIIEowIBAAKCAQEA${i}abcdefghijklmnop`).join('\n');
  const brut = `${'calme\n'.repeat(50)}not ok 1 - faux\n-----BEGIN RSA${E} PRIVATE KEY-----\n${corps}\n-----END RSA PRIVATE KEY-----\njeton=jeton-se${E}cret-du-poste\n`;
  const r = extraireEchecs(brut, { masques: ['jeton-secret-du-poste'] });
  assert.ok(r.texte.includes('not ok 1'), r.texte);
  assert.ok(!r.texte.includes('MIIEowIBAAKCAQEA'), 'le corps de la clé ne sort pas');
  assert.ok(!r.texte.includes('jeton-secret-du-poste'), 'le secret ne sort pas');
});
