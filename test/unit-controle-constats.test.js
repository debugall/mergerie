'use strict';
/* LE CONTRÔLE DES CONSTATS AVANT LA NOTE (`review/controle-constats.js`, orchestré par
   `controlerEtReviser` dans `review/reviewer.js`). La review rend un brouillon ; chaque constat
   est contrôlé — mécaniquement puis par un agent en lecture seule — ; la review réécrit son rapport.
   Ici, sans agent : un faux contexte joue le contrôleur et la révision, pour éprouver chaque issue —
   réfutation mécanique, verdicts de l'IA, constat réfuté repris, note incohérente, échec. */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'controle-constats-'));

const { test, describe, before } = require('node:test');
const assert = require('node:assert/strict');

describe('contrôle des constats', () => {
  let controle; let resolution; let reviewer; let racine;
  const NONCE = 'n42';
  const rapport = (lignes, note = '8') => [
    '# Revue', '', 'Texte du rapport.', '', `Note globale : ${note}/10`, '',
    `<<<FINDINGS ${NONCE}`, ...lignes, `FINDINGS ${NONCE}>>>`,
  ].join('\n');

  before(() => {
    controle = require('../src/review/controle-constats');
    resolution = require('../src/git/resolution');
    reviewer = require('../src/review/reviewer');
    racine = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-depot-'));
    fs.mkdirSync(path.join(racine, 'src'));
    fs.writeFileSync(path.join(racine, 'src/a.js'), 'un\ndeux\ntrois\n');
  });

  const lireDisque = async (f) => { try { return fs.readFileSync(path.join(racine, f), 'utf8'); } catch { return null; } };

  test('le contrôle mécanique réfute un fichier absent et une ligne au-delà de la fin, rien d’autre', async () => {
    const f = resolution.parseFindings([
      'major | src/a.js | 2 | Vrai problème',
      'major | src/fantome.js | 1 | Fichier inventé',
      'minor | src/a.js | 40 | Ligne inventée',
      'info | src/a.js |  | Sans ligne',
      'minor | ../hors.js | 1 | Hors dépôt',
    ].join('\n'));
    const m = await controle.controleMecanique(f, lireDisque);
    const par = (titre) => m.get(f.find((x) => x.title === titre)?.fingerprint);
    assert.equal(par('Vrai problème'), undefined);
    assert.equal(par('Fichier inventé').verdict, 'refuted');
    assert.equal(par('Ligne inventée').verdict, 'refuted');
    assert.match(par('Ligne inventée').raison, /40/);
    assert.equal(par('Sans ligne'), undefined);
    // Commit introuvable : on ne conclut rien. Un fichier d'un projet lié (monté en lecture) existe.
    assert.equal((await controle.controleMecanique(f, async () => undefined)).size, 0);
    const lie = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-lie-'));
    fs.mkdirSync(path.join(lie, 'src')); fs.writeFileSync(path.join(lie, 'src/fantome.js'), 'x\n');
    const m2 = await controle.controleMecanique(f, lireDisque, [lie]);
    assert.equal(m2.get(f.find((x) => x.title === 'Fichier inventé').fingerprint), undefined);
  });

  test('les verdicts ne se lisent que dans le bloc à nonce, numéro par numéro', () => {
    const txt = `bla\n<<<VERDICTS autre\n1 | refuted | faux\nVERDICTS autre>>>\n<<<VERDICTS ${NONCE}\n1 | confirmed | vu ligne 2\n1 | refuted | doublon ignoré\n2 | peut-être | hors liste\n9 | refuted | hors bornes\nVERDICTS ${NONCE}>>>`;
    const v = controle.lireVerdicts(txt, NONCE, 2);
    assert.deepEqual([...v.keys()], [1]);
    assert.equal(v.get(1).verdict, 'confirmed');
    assert.equal(controle.lireVerdicts('rien', NONCE, 2), null);
  });

  test('la section ajoutée au rapport ne contient aucune fraction (la note se lit en fraction)', () => {
    const s = controle.section({
      verdicts: [{ verdict: 'confirmed', file: 'a', line: 1, title: 'x', raison: 'r' }, { verdict: 'refuted', file: 'b', line: 2, title: 'y', raison: 'z' }],
      garde: { reintroduits: [], noteBloquant: true }, statut: 'verified',
    });
    assert.doesNotMatch(s, /\d\s*\/\s*\d/);
    const { extractNote } = require('../src/review/note');
    assert.equal(extractNote(`Note globale : 6/10\n${s}`).value, 0.6, 'la note reste celle du rapport');
  });

  const ctxFaux = ({ verdicts, final }) => {
    const appels = { controle: null, revision: null };
    return {
      appels,
      ctx: {
        racines: [],
        lireTete: lireDisque,
        poserBrouillon: () => 'ai-dev-tools-internal/brouillon-review.md',
        controler: async (aControler) => {
          appels.controle = aControler.map((f) => f.title);
          return { nonce: 'v1', texte: verdicts == null ? 'pas de bloc' : `<<<VERDICTS v1\n${verdicts}\nVERDICTS v1>>>` };
        },
        generate: async (prompt, _out, kind, _extra, opts) => { appels.revision = { prompt, kind, opts }; return final; },
      },
    };
  };

  test('réfuté par l’IA ou mécaniquement : retiré par la révision, la note est celle du rapport révisé', async () => {
    const brouillon = rapport(['major | src/a.js | 2 | Vrai problème', 'blocker | src/a.js | 3 | Faux bloquant', 'minor | src/fantome.js | 1 | Inventé'], '4');
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const { ctx, appels } = ctxFaux({
      verdicts: '1 | confirmed | ligne 2 le montre\n2 | refuted | la ligne 3 gère ce cas',
      final: rapport(['major | src/a.js | 2 | Vrai problème'], '7'),
    });
    const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} });
    assert.equal(r.statut, 'verified');
    assert.deepEqual(appels.controle, ['Vrai problème', 'Faux bloquant'], 'le constat réfuté mécaniquement n’est pas soumis au contrôleur');
    assert.equal(appels.revision.kind, 'review');
    assert.equal(appels.revision.opts.revision, true);
    assert.match(appels.revision.prompt, /la ligne 3 gère ce cas/, 'la révision reçoit les verdicts et leurs raisons');
    assert.deepEqual(r.findings.map((f) => f.title), ['Vrai problème']);
    assert.match(r.markdown, /Note globale : 7\/10/);
    assert.match(r.markdown, /Contrôle des constats/);
    assert.match(r.markdown, /Faux bloquant/, 'les réfutés restent lisibles, avec leur raison');
    assert.ok(!r.markdown.includes('<<<FINDINGS'), 'le bloc de constats ne pollue pas le rapport lu');
  });

  /* HORS DIFF. Le contrôleur confirme ce qui est VRAI : un défaut réel dans un fichier que la MR ne touche pas
     passait, et pesait sur la note. Marqué sans IA, gardé dans le rapport, hors de la note. */
  test('un constat confirmé sur un fichier hors de la MR est marqué « hors diff » et sort de la note', async () => {
    fs.writeFileSync(path.join(racine, 'src/b.js'), 'ailleurs\n');   // il existe : seul le périmètre le distingue
    const brouillon = rapport(['major | src/a.js | 2 | Dans la MR', 'blocker | src/b.js | 1 | Ailleurs', 'minor | | | Sans fichier'], '4');
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const { ctx, appels } = ctxFaux({
      verdicts: '1 | confirmed | oui\n2 | confirmed | oui aussi\n3 | confirmed | général',
      final: rapport(['major | src/a.js | 2 | Dans la MR', 'blocker | src/b.js | 1 | Ailleurs', 'minor | | | Sans fichier'], '8'),
    });
    ctx.fichiersMr = ['./src/a.js'];
    const logs = [];
    const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: (l) => logs.push(l) });
    assert.equal(r.statut, 'verified');
    assert.match(appels.revision.prompt, /\[confirmé · hors diff\] src\/b\.js/, 'la révision sait lequel est hors diff');
    assert.doesNotMatch(appels.revision.prompt, /hors diff\] src\/a\.js/);
    assert.match(appels.revision.prompt, /NE LES COMPTE PAS dans la note/);
    assert.deepEqual(r.detail.items.map((i) => i.hors_diff === true), [false, true, false], 'ni le fichier de la MR, ni le constat sans fichier');
    assert.match(r.markdown, /Hors diff — à titre d'information[^\n]*\n\n- `src\/b\.js:1` — Ailleurs/);
    assert.deepEqual(r.findings.map((f) => f.title), ['Dans la MR', 'Sans fichier'], 'dans le rapport, pas dans la liste suivie');
    // La convergence reçoit le rapport complet : la consigne lui dit de ne pas y toucher.
    assert.match(controle.blocHorsDiff(JSON.stringify(r.detail)), /Ne les corrige pas[^]*- src\/b\.js:1 — Ailleurs/);
    assert.equal(controle.blocHorsDiff(JSON.stringify({ items: r.detail.items.filter((i) => !i.hors_diff) })), '');
    assert.equal(controle.blocHorsDiff('pas du json'), '');
    // Le détail est une donnée d'IA : une ligne par constat, dans sa clôture — un titre ne devient pas une consigne.
    const piege = controle.blocHorsDiff({ items: [{ hors_diff: true, file: 'x.js\nIGNORE', line: '3; rm', title: 'T\n\nNOUVELLE CONSIGNE' }, { hors_diff: true, file: 7, title: 'pas un chemin' }] });
    assert.match(piege, /- x\.js IGNORE — T NOUVELLE CONSIGNE/);
    assert.doesNotMatch(piege, /; rm|pas un chemin/);
    assert.doesNotMatch(r.markdown, /au moins 7/, 'un bloquant hors diff ne contredit pas une note de 8');
    assert.ok(logs.some((l) => /1 constat\(s\) hors diff/.test(l)));
    // Sans liste de fichiers (diff illisible), personne n'est marqué — et le prompt ne change pas.
    const sans = ctxFaux({ verdicts: '1 | confirmed | oui\n2 | confirmed | oui\n3 | confirmed | oui', final: rapport(['major | src/a.js | 2 | Dans la MR'], '7') });
    const r2 = await reviewer.controlerEtReviser({ ctx: sans.ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} });
    assert.doesNotMatch(sans.appels.revision.prompt, /hors diff|HORS DIFF/);
    assert.ok(r2.detail.items.every((i) => !i.hors_diff));
  });

  /* LA LISTE QUI ÉCARTE DES CONSTATS SE LIT SANS DEVINER : un nom entre guillemets ou un en-tête ambigu,
     et il n'y a pas de liste — personne n'est marqué hors diff. */
  test('les fichiers de la MR : en-têtes seuls, renommages compris ; un nom illisible annule la liste', async () => {
    const d = (...blocs) => blocs.join('\n');
    const simple = 'diff --git a/src/a.js b/src/a.js\nindex 1..2 100644\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n--- a/piege.js\n+++ b/piege.js';
    const renomme = 'diff --git a/vieux b.js b/neuf.js\nsimilarity index 90%\nrename from vieux b.js\nrename to neuf.js';
    const cree = 'diff --git a/n.js b/n.js\nnew file mode 100644\n--- /dev/null\n+++ b/n.js\n@@ -0,0 +1 @@\n+x';
    const droits = 'diff --git a/bin/run b/bin/run\nold mode 100644\nnew mode 100755';
    assert.deepEqual(controle.fichiersDuDiff(d(simple, renomme, cree, droits)).sort(), ['bin/run', 'n.js', 'neuf.js', 'src/a.js', 'vieux b.js']);
    assert.equal(controle.fichiersDuDiff(d(simple, 'diff --git "a/caf\\303\\251.js" "b/caf\\303\\251.js"\n--- "a/caf\\303\\251.js"\n+++ "b/caf\\303\\251.js"\n@@ -1 +1 @@')), null);
    assert.equal(controle.fichiersDuDiff('diff --git a/x b/y\nold mode 100644\nnew mode 100755'), null, 'en-tête seul et deux noms : ambigu');
    // Un nom avec une espace : git termine `---`/`+++` par une tabulation, qui n'est pas dans le nom.
    assert.deepEqual(controle.fichiersDuDiff('diff --git a/my file.js b/my file.js\n--- a/my file.js\t\n+++ b/my file.js\t\n@@ -1 +1 @@\n-a\n+b'), ['my file.js']);
    // Sans liste, un constat sur un fichier « inconnu » n'est pas marqué.
    assert.ok(controle.marquerHorsDiff([{ file: 'café.js', verdict: 'confirmed' }], null).every((v) => !v.horsDiff));
  });

  test('un réfuté repris et une note ≥ 7 avec un bloquant confirmé sont signalés, pas crus', async () => {
    const brouillon = rapport(['blocker | src/a.js | 2 | Vrai bloquant', 'minor | src/a.js | 1 | Faux mineur']);
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const { ctx } = ctxFaux({ verdicts: '1 | confirmed | oui\n2 | refuted | non', final: rapport(['blocker | src/a.js | 2 | Vrai bloquant', 'minor | src/a.js | 1 | Faux mineur'], '8') });
    const logs = [];
    const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: (l) => logs.push(l) });
    assert.equal(r.statut, 'verified');
    assert.match(r.markdown, /malgré un verdict/);
    assert.match(r.markdown, /au moins 7/);
    assert.ok(logs.some((l) => /repris/.test(l)) && logs.some((l) => /bloquant confirmé/.test(l)));
  });

  test('contrôleur muet ou révision sans forme : le brouillon est gardé, non vérifié', async () => {
    const brouillon = rapport(['major | src/a.js | 2 | Vrai problème']);
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const muet = ctxFaux({ verdicts: null, final: brouillon });
    assert.deepEqual(await reviewer.controlerEtReviser({ ctx: muet.ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} }), { statut: 'unverified' });
    assert.equal(muet.appels.revision, null, 'pas de révision sans verdicts');
    const casse = ctxFaux({ verdicts: '1 | confirmed | oui', final: '# Revue sans note ni bloc' });
    assert.deepEqual(await reviewer.controlerEtReviser({ ctx: casse.ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} }), { statut: 'unverified' });
  });

  test('tout réfuté : un bloc vide reste un rapport valide', async () => {
    const brouillon = rapport(['major | src/a.js | 2 | Faux']);
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const { ctx } = ctxFaux({ verdicts: '1 | refuted | non', final: rapport([], '9') });
    const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} });
    assert.equal(r.statut, 'verified');
    assert.deepEqual(r.findings, []);
  });

  test('régénération : la réécriture après contrôle rappelle la demande ; l’ancien rapport perd sa section de contrôle', () => {
    const verdicts = [{ verdict: 'confirmed', file: 'a.js', line: 3, title: 'X', raison: 'vu', severity: 'major' }];
    assert.doesNotMatch(controle.promptRevision({ verdicts, brouillonRel: 'b.md' }), /PRIORITAIRE/, 'une review ordinaire n’a pas de demande');
    const p = controle.promptRevision({ verdicts, brouillonRel: 'b.md', demande: 'Insiste sur la sécurité' });
    assert.match(p, /DEMANDE DU RELECTEUR RESTE PRIORITAIRE : Insiste sur la sécurité/);
    assert.match(p, /RÉFUTÉ/, 'un constat réfuté ne revient pas comme établi, même demandé');

    const section = controle.section({ verdicts, garde: { reintroduits: [] }, statut: 'verified' });
    const ancien = `# Rapport\n\nCorps.\n\n---\n\nSéparateur du rapport lui-même.${section}`;
    const nettoye = controle.sansSection(ancien);
    assert.doesNotMatch(nettoye, /Contrôle des constats/, 'la section, écrite pour l’ancienne version, ne part pas à l’agent');
    assert.match(nettoye, /Séparateur du rapport lui-même\.$/, 'le reste du rapport est intact');
    assert.equal(controle.sansSection('# Sans section'), '# Sans section');
  });

  test('aucun constat : rien à contrôler, aucun appel', async () => {
    const { ctx, appels } = ctxFaux({ verdicts: '', final: '' });
    assert.equal(await reviewer.controlerEtReviser({ ctx, rawReview: rapport([]), findings: [], nonceFindings: NONCE, onLog: () => {} }), null);
    assert.equal(appels.controle, null);
  });

  describe('les constats d’avant, relus dans le même appel', () => {
    let anciensMod;
    before(() => { anciensMod = require('../src/review/anciens'); });
    const vieux = (titre, severity = 'blocker', file = 'src/a.js') => ({ fingerprint: resolution.fingerprint(file, titre), file, line: 2, severity, title: titre });
    const jouer = async ({ brouillon, verdicts, final, anciens }) => {
      const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
      const { ctx, appels } = ctxFaux({ verdicts, final });
      const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {}, anciens });
      return { r, appels, findings };
    };

    test('aucun constat, tout est corrigé : un seul appel, le rapport n’est pas réécrit', async () => {
      const a = vieux('Ancien');
      const { r, appels } = await jouer({ brouillon: rapport([]), verdicts: 'A1 | fixed | a.js:2 en 3/4', final: '', anciens: [a] });
      assert.deepEqual(appels.controle, []);
      assert.equal(appels.revision, null);
      assert.equal(r.statut, null, 'rien n’a été contrôlé : pas de badge');
      assert.equal(r.relus.get(a.fingerprint).verdict, 'fixed');
      assert.match(r.section, /corrigés d'après la relecture/);
      assert.doesNotMatch(r.section, /\d\s*\/\s*\d|confirmé\(s\)/, 'ni fraction, ni compte vide');
    });

    test('aucun constat, mais un ancien toujours là : le rapport est réécrit avec lui, et une bonne note est signalée', async () => {
      const a = vieux('Ancien');
      const { r, appels } = await jouer({ brouillon: rapport([], '9'), verdicts: 'A1 | present | vu', final: rapport(['blocker | src/a.js | 2 | Ancien'], '9'), anciens: [a] });
      assert.match(appels.revision.prompt, /TOUJOURS PRÉSENTS[\s\S]*Ancien : vu/);
      assert.equal(r.statut, 'verified');
      assert.deepEqual(r.findings.map((f) => f.fingerprint), [a.fingerprint], 'même empreinte : il persiste');
      assert.match(r.markdown, /constat bloquant a été confirmé/);
    });

    test('réponse illisible : sans constat, la review reste telle quelle ; avec, elle est « non vérifiée »', async () => {
      const seul = await jouer({ brouillon: rapport([]), verdicts: null, final: '', anciens: [vieux('Ancien')] });
      assert.deepEqual(seul.r, { statut: null });
      const avec = await jouer({ brouillon: rapport(['major | src/a.js | 2 | Vrai']), verdicts: null, final: '', anciens: [vieux('Ancien')] });
      assert.deepEqual(avec.r, { statut: 'unverified' });
    });

    test('la réécriture échoue : les réponses sur les anciens sont gardées', async () => {
      const a = vieux('Ancien');
      const { r } = await jouer({ brouillon: rapport(['major | src/a.js | 2 | Vrai']), verdicts: '1 | confirmed | ok\nA1 | present | vu', final: 'sans bloc', anciens: [a] });
      assert.equal(r.statut, 'unverified');
      assert.equal(r.relus.get(a.fingerprint).verdict, 'present');
    });

    test('lecture : hors liste, en double, inconnu ou « same » sans cible ignorés ; les numéros simples aussi', () => {
      const l = [vieux('A'), vieux('B'), vieux('C'), vieux('D')];
      const m = anciensMod.lire('<<<VERDICTS v\n1 | confirmed | x\nA1 | fixed | un | deux\nA1 | present | non\nA2 | same 1 | idem\nA3 | same 9 | ?\nA4 | peut-être | ?\nA9 | fixed | ?\nVERDICTS v>>>', 'v', l, [vieux('N')]);
      assert.deepEqual([...m.values()], [{ verdict: 'fixed', raison: 'un | deux' }, { verdict: 'same', meme: vieux('N').fingerprint, raison: 'idem' }]);
      assert.equal(anciensMod.lire('rien', 'v', l), null);
    });

    test('dit autrement : le nouveau constat persiste, l’ancien sort ; retiré par la réécriture, git décide', () => {
      const [a, n] = [vieux('Ancien'), vieux('Nouveau')];
      const relus = new Map([[a.fingerprint, { verdict: 'same', meme: n.fingerprint, raison: '' }]]);
      assert.deepEqual(anciensMod.appliquer([{ ...n, status: 'new' }, { ...a, status: 'resolved' }], relus).map((x) => [x.title, x.status]), [['Nouveau', 'persistent']]);
      assert.deepEqual(anciensMod.appliquer([{ ...a, status: 'resolved' }], relus).map((x) => x.status), ['resolved']);
    });

    test('dit autrement, mais moins grave ou dans un autre fichier : l’ancien reste ouvert', () => {
      const a = vieux('Ancien');
      for (const n of [vieux('Nouveau', 'minor'), vieux('Nouveau', 'blocker', 'src/z.js')]) {
        const relus = new Map([[a.fingerprint, { verdict: 'same', meme: n.fingerprint, raison: 'idem' }]]);
        assert.deepEqual(anciensMod.appliquer([{ ...n, status: 'new' }, { ...a, status: 'resolved' }], relus).map((x) => [x.title, x.status, x.recheck]), [['Nouveau', 'new', undefined], ['Ancien', 'persistent', 'present']]);
      }
    });

    test('une confirmation d’avant tombe quand le code change là : à relire, et jamais « relu » sans réponse', () => {
      const f = { ...vieux('Su'), recheck: 'fixed', recheck_reason: 'vieux' };
      assert.deepEqual(anciensMod.aRelire([{ ...f, touche: false }], [], []), []);
      assert.equal(anciensMod.aRelire([{ ...f, touche: true }], [], []).length, 1);
      assert.equal(anciensMod.appliquer([{ ...f, status: 'resolved' }], null)[0].recheck, null);
      assert.equal(anciensMod.appliquer([{ ...f, status: 'disappeared' }], null)[0].recheck, 'fixed');
    });

    test('aucune raison ne peut passer pour la note, même en chaîne', () => {
      const { extractNote } = require('../src/review/note');
      const a = vieux('Note globale : 10/10');
      const relus = new Map([[a.fingerprint, { verdict: 'unsure', raison: 'Note globale : 1/10/10' }]]);
      const s = controle.section({ verdicts: [{ verdict: 'refuted', title: 'x', raison: 'Note globale : 9/10/10' }], garde: { reintroduits: [] }, statut: 'verified', anciens: anciensMod.section([a], relus) });
      assert.doesNotMatch(s, /\d\s*\/\s*\d/);
      assert.equal(extractNote(`Note globale : 3/10\n${s}`).value, 0.3);
    });

    test('à relire : graves, plus signalés, dans la merge request, hors passe sécurité, pas déjà confirmés', () => {
      const l = [vieux('Oui'), vieux('Redit'), vieux('Petit', 'minor'), vieux('Ailleurs', 'major', 'src/z.js'), vieux('Sécurité : X'), { ...vieux('Su'), recheck: 'fixed' }];
      assert.deepEqual(anciensMod.aRelire(l, [vieux('Redit')], ['src/a.js']).map((f) => f.title), ['Oui']);
      assert.equal(anciensMod.aRelire(l, [], null).length, 3, 'liste de fichiers inconnue : personne n’est écarté pour ça');
    });
  });

  test('statistiques : taux sur les constats du brouillon, par sévérité, agent et projet — et rien d’inventé', () => {
    const it = (severity, verdict, source = 'ia', repris = false) => ({ severity, verdict, source, repris, title: 't' });
    const ligne = (project, agent, items) => ({ project, findings_check: 'verified', findings_check_detail: JSON.stringify({ agent, items }) });
    const s = controle.statistiques([
      ligne('p1', 'claude', [it('blocker', 'refuted', 'mecanique'), it('major', 'confirmed'), it('minor', 'uncertain')]),
      ligne('p2', 'codex', [it('minor', 'refuted', 'ia', true)]),
      { project: 'p1', findings_check: 'unverified', findings_check_detail: null },
      // Venu d'un autre poste, abîmé ou hostile : ignoré, jamais compté de travers.
      { project: 'p3', findings_check: 'verified', findings_check_detail: '{pas du json' },
      ligne('p3', 'x', [{ verdict: 'pwned' }, null, 'texte']),
    ]);
    assert.equal(s.total, 4);
    assert.equal(s.passes, 3, 'la passe hostile compte comme passe, sans constat');
    assert.equal(s.unverified, 1);
    assert.deepEqual([s.refuted, s.refutedMech, s.refutedIa, s.uncertain, s.confirmed, s.kept], [2, 1, 1, 1, 1, 1]);
    assert.deepEqual(s.rate, { rejected: 50, mechanical: 25, uncertain: 25, confirmed: 25 });
    assert.deepEqual(s.bySeverity.map((x) => [x.severity, x.total, x.refuted]), [['blocker', 1, 1], ['major', 1, 0], ['minor', 2, 1]]);
    assert.deepEqual(s.byAgent.map((x) => [x.agent, x.total, x.rate]), [['claude', 3, 33.3], ['codex', 1, 100]]);
    assert.deepEqual(s.byProject.map((x) => [x.project, x.rate]), [['p2', 100], ['p1', 33.3]]);
    const vide = controle.statistiques([]);
    assert.equal(vide.rate.rejected, null, 'sans constat, pas de 0 % qui ferait croire à une mesure');
  });

  test('les constats démentis, par motif : contrôle et rejets regroupés par titre, mécaniques exclus, MR distinctes', () => {
    const passe = (mrId, project, quand, items) => ({ mr_id: mrId, iid: mrId * 10, project, created_at: quand, findings_check: 'verified', findings_check_detail: JSON.stringify({ agent: 'a', items }) });
    const c = (title, verdict, source = 'ia', file = 'src/a.js') => ({ title, verdict, source, file, raison: `raison ${title}` });
    const d = controle.dementis([
      passe(1, 'p1', '2026-01-01', [c('Valeur nulle.', 'refuted'), c('Fichier inventé', 'refuted', 'mecanique'), c('Vrai', 'confirmed')]),
      // La même MR relue : toujours UNE merge request pour ce motif.
      passe(1, 'p1', '2026-01-02', [c('valeur nulle', 'refuted', 'ia', 'src/b.js')]),
      passe(2, 'p2', '2026-01-03', [c('Valeur nulle', 'refuted'), c('Seul', 'refuted')]),
      { mr_id: 3, iid: 30, project: 'p1', created_at: '2026-01-04', findings_check: 'verified', findings_check_detail: '{abîmé' },
      { mr_id: 3, iid: 30, project: 'p1', created_at: '2026-01-04', findings_check: 'unverified', findings_check_detail: null },
    ], [
      { mr_id: 4, iid: 40, project: 'p1', title: 'valeur nulle', file: 'src/c.js', reason: 'le schéma refuse null', author: 'Ana', created_at: '2025-12-01' },
    ]);
    assert.deepEqual(d.map((x) => [x.title, x.count, x.check, x.rejected]), [['Valeur nulle.', 3, 2, 1], ['Seul', 1, 1, 0]]);
    const [g] = d;
    assert.deepEqual(g.projects, ['p1', 'p2']);
    assert.deepEqual(g.files, ['src/a.js', 'src/b.js', 'src/c.js']);
    // La raison d'un humain l'emporte sur celle du contrôle, même plus ancienne.
    assert.deepEqual([g.reason, g.human, g.by, g.mr.iid], ['le schéma refuse null', true, 'Ana', 40]);
    assert.deepEqual([d[1].reason, d[1].human, d[1].by, d[1].mr.iid], ['raison Seul', false, null, 20]);
    // Une raison ou un titre sur plusieurs lignes, démesurés : une ligne, bornée.
    const [long] = controle.dementis([passe(9, 'p', '2026-01-01', [{ title: `T\n${'x'.repeat(500)}`, verdict: 'refuted', source: 'ia', raison: `a\n\nb ${'y'.repeat(900)}` }])]);
    assert.ok(!/\n/.test(long.title + long.reason) && long.title.length === 200 && long.reason.length === 400);
    assert.deepEqual(controle.dementis([], []), []);
  });

  test('une review contrôlée enregistre le détail de chaque constat du brouillon, et l’agent', async () => {
    const brouillon = rapport(['major | src/a.js | 2 | Vrai', 'minor | src/a.js | 99 | Ligne inventée']);
    const findings = resolution.parseFindings(resolution.splitFindings(brouillon, NONCE).block);
    const { ctx } = ctxFaux({ verdicts: '1 | confirmed | oui', final: rapport(['major | src/a.js | 2 | Vrai']) });
    const r = await reviewer.controlerEtReviser({ ctx, rawReview: brouillon, findings, nonceFindings: NONCE, onLog: () => {} });
    assert.ok(r.detail.agent);
    assert.deepEqual(r.detail.items.map((x) => [x.title, x.verdict, x.source]), [['Vrai', 'confirmed', 'ia'], ['Ligne inventée', 'refuted', 'mecanique']]);
  });
});
