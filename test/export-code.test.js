'use strict';
/* L'EXPORT D'UN PIPELINE EN CODE AUTONOME (export-pipeline.md § 8.2) : la route et la modale.
 *
 * La route : l'archive (dossier racine, fichiers, `lancer.sh` exécutable, forge et langue choisies, rien qui nomme
 * l'outil), sa stabilité octet pour octet, l'aperçu (`apercu=1`), les refus tous à la fois, forge et langue
 * inconnues, la politique qui coupe les pipelines. La modale : aperçu, choix forge / langue, téléchargement,
 * refus qui désactivent le bouton, dans les deux thèmes. Ce que le livrable FAIT une fois extrait est prouvé par
 * test/export-kit.test.js. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { preparerPolitique } = require('./helpers/politique');
const { SAUT, monter, relire } = require('./helpers/pipeline-ecran');
const { sonde } = require('./helpers/contraste');
const { lireZip } = require('./helpers/zip-lire');

const pol = preparerPolitique();

describe('Export en code autonome — la route et la modale', { skip: SAUT }, () => {
  let e; let page; let politique; let ticketMr; let refuse;
  const telecharger = async (uid, q) => {
    const r = await fetch(`${e.app.base}/api/pipelines/${uid}/export-code?${q}`, { headers: { Authorization: `Bearer ${e.app.localToken}` } });
    return { status: r.status, type: r.headers.get('content-type'), disposition: r.headers.get('content-disposition'), buf: Buffer.from(await r.arrayBuffer()) };
  };

  before(async () => {
    e = await monter();
    ({ page } = e);
    politique = require('../src/core/politique'); // eslint-disable-line global-require
    ticketMr = (await e.app.api('POST', '/api/pipelines', { modele: 'ticket-mr', name: 'Ticket vers MR' })).body;
    // Un pipeline qui cumule ce qui ne s'exporte pas : chaque refus doit être listé, pas seulement le premier.
    refuse = (await e.app.api('POST', '/api/pipelines', {
      name: 'Pas exportable',
      definition: {
        format: 1,
        formulaire: [],
        noeuds: [
          { cle: 'depart', type: 'declencheur.horaire', nom: 'Chaque nuit', col: 0, lig: 0, params: { horaire: '0 2 * * *', max_par_jour: 20, simultanes: 1, si_occupe: 'attendre', ecritures_autorisees: false } },
          { cle: 'codage', type: 'codage', nom: 'Codage', col: 1, lig: 0, params: { mode: 'nouvelle', prompt: 'Corrige {{depart.inconnu}}', profil: 'expert-maison', push: true, mr: 'brouillon' } },
          { cle: 'branche', type: 'git', nom: 'Une branche', col: 2, lig: 0, params: { variante: 'branche', nom: 'release/x' } },
          { cle: 'merge', type: 'merge_request', nom: 'Merger', col: 3, lig: 0, params: { variante: 'merger' } },
        ],
        fleches: [
          { id: 'f1', de: 'depart', issue: 'fait', vers: 'codage' },
          { id: 'f2', de: 'codage', issue: 'fait', vers: 'branche' },
          { id: 'f3', de: 'branche', issue: 'fait', vers: 'merge' },
        ],
      },
    })).body;
    assert.ok(ticketMr.uid && refuse.uid);
  });
  after(async () => { pol.retirer(); if (politique) politique.relire(); if (e) await e.fermer(); });

  test('GitLab, français : l’archive, son dossier racine, lancer.sh exécutable, rien qui nomme l’outil', async () => {
    const r = await telecharger(ticketMr.uid, 'forge=gitlab&lang=fr');
    assert.equal(r.status, 200);
    assert.equal(r.type, 'application/zip');
    assert.match(r.disposition, /filename="ticket-vers-mr\.zip"/);
    const z = lireZip(r.buf);
    const noms = Object.keys(z);
    assert.ok(noms.every((n) => n.startsWith('ticket-vers-mr/')), 'un seul dossier racine');
    for (const f of ['README.md', '.env.example', '.gitignore', 'pipeline.js', 'pipeline.json', 'lancer.sh', 'lancer.cmd', 'lib/forge.js', 'lib/forge-gitlab.js', 'lib/textes.json',
      'etapes/coder.js', 'etapes/relire.js', 'etapes/merge-request.js', 'etapes/jira.js', 'etapes/notifier.js', 'regles/codage.md', 'ui/index.html', 'ui/graphe.svg',
      'test/chemins.test.js', 'test/couverture.test.js', 'test/harnais.js', 'test/faux-agent.js', 'test/non-prouve.json', 'test/scenarios/review.js']) {
      assert.ok(z[`ticket-vers-mr/${f}`], `${f} présent`);
    }
    assert.ok(!z['ticket-vers-mr/lib/forge-github.js'], 'seule la forge choisie');
    assert.equal(z['ticket-vers-mr/lancer.sh'].mode & 0o777, 0o755);
    assert.match(z['ticket-vers-mr/lancer.cmd'].data.toString(), /\r\n/, 'lancer.cmd en CRLF');
    assert.doesNotMatch(z['ticket-vers-mr/lancer.cmd'].data.toString(), /[^\r]\n/);
    assert.equal(z['ticket-vers-mr/README.md'].mode & 0o111, 0);
    const poste = [e.app.localToken, e.app.dataDir, e.app.base, new URL(e.app.base).host];
    for (const [n, { data }] of Object.entries(z)) {
      const texte = data.toString('utf8');
      assert.doesNotMatch(texte, /mergerie/i, `${n} ne nomme pas l’outil`);
      for (const x of poste) assert.ok(!texte.includes(x), `${n} ne contient rien du poste (${x})`);
    }
    // pipeline.js se charge : node --check sur le fichier extrait.
    const dossier = fs.mkdtempSync(path.join(os.tmpdir(), 'export-check-'));
    try {
      fs.writeFileSync(path.join(dossier, 'pipeline.js'), z['ticket-vers-mr/pipeline.js'].data);
      const r = spawnSync(process.execPath, ['--check', path.join(dossier, 'pipeline.js')]);
      assert.equal(r.status, 0, String(r.stderr));
    } finally { fs.rmSync(dossier, { recursive: true, force: true }); }
    const js = z['ticket-vers-mr/pipeline.js'].data.toString();
    assert.match(js, /coder\.fresh\(/);
    assert.match(js, /const ASSEZ_SEUIL = number\('ASSEZ_SEUIL', 8\);/);
    assert.match(js, /const RETOURS_TOURS_MAX = number\('RETOURS_TOURS_MAX', 3\);/);
    assert.doesNotMatch(js, /verif|diag|base_rouge/, 'les nœuds traversés ne sont pas dans le code');
    const readme = z['ticket-vers-mr/README.md'].data.toString();
    assert.match(readme, /## Mise en route/);
    for (const cle of ['verif', 'diag', 'base_rouge', 'tests', 'verif_tests', 'mr_tests']) assert.ok(readme.includes(`\`${cle}\``), `README : ${cle} retiré`);
    assert.match(z['ticket-vers-mr/lib/forge.js'].data.toString(), /forge-gitlab/);
    assert.match(z['ticket-vers-mr/.env.example'].data.toString(), /^FORGE_TOKEN=$/m, 'aucune valeur de secret');
    assert.match(z['ticket-vers-mr/ui/graphe.svg'].data.toString(), /<g id="n-codage" class="a-venir">/);
  });

  test('deux exports du même pipeline sont identiques, octet pour octet', async () => {
    const a = await telecharger(ticketMr.uid, 'forge=gitlab&lang=fr');
    const b = await telecharger(ticketMr.uid, 'forge=gitlab&lang=fr');
    assert.ok(a.buf.equals(b.buf));
  });

  test('GitHub, anglais : l’autre forge, l’autre langue', async () => {
    const z = lireZip((await telecharger(ticketMr.uid, 'forge=github&lang=en')).buf);
    assert.ok(z['ticket-vers-mr/lib/forge-github.js'] && !z['ticket-vers-mr/lib/forge-gitlab.js']);
    assert.match(z['ticket-vers-mr/lib/forge.js'].data.toString(), /forge-github/);
    assert.match(z['ticket-vers-mr/README.md'].data.toString(), /## Getting started/);
    assert.match(z['ticket-vers-mr/regles/review.md'].data.toString(), /[A-Za-z]/);
    const textes = JSON.parse(z['ticket-vers-mr/lib/textes.json'].data.toString());
    assert.match(textes['lock.busy'], /already/i);
    assert.match(z['ticket-vers-mr/.env.example'].data.toString(), /GitHub/);
  });

  test('l’aperçu : les nœuds retirés et pourquoi, aucun refus, aucun chemin non prouvé', async () => {
    const r = await e.app.api('GET', `/api/pipelines/${ticketMr.uid}/export-code?forge=gitlab&lang=fr&apercu=1`);
    assert.equal(r.status, 200);
    assert.equal(r.body.nom, 'ticket-vers-mr');
    assert.deepEqual(r.body.refus, []);
    assert.deepEqual(r.body.non_prouvees, []);
    assert.deepEqual(r.body.retires.map((x) => x.cle).sort(), ['base_rouge', 'diag', 'mr_tests', 'tests', 'verif', 'verif_tests']);
    assert.ok(r.body.retires.every((x) => x.raison && !/^pl\./.test(x.raison)), 'des raisons traduites');
  });

  test('les refus : tous listés à la fois, par l’aperçu comme par l’archive', async () => {
    const a = await e.app.api('GET', `/api/pipelines/${refuse.uid}/export-code?forge=gitlab&lang=fr&apercu=1`);
    assert.equal(a.status, 200);
    const dit = (cle, re) => assert.ok(a.body.refus.some((x) => x.cle === cle && re.test(x.raison)), `refus sur ${cle} (${re}) : ${JSON.stringify(a.body.refus)}`);
    dit('depart', /déclencheur manuel/);
    dit('codage', /profil/);
    dit('codage', /\{\{depart\.inconnu\}\}/);
    dit('branche', /ne s'exporte pas encore/);
    dit('merge', /Merger/);
    assert.ok(a.body.refus.every((x) => x.nom !== undefined && x.raison), 'chaque refus nomme son nœud et sa raison');
    const z = await e.app.api('GET', `/api/pipelines/${refuse.uid}/export-code?forge=gitlab&lang=fr`);
    assert.equal(z.status, 400);
    assert.deepEqual(z.body.refus, a.body.refus);
  });

  test('forge ou langue inconnue : 400 qui le dit ; pipeline inconnu : 404', async () => {
    const f = await e.app.api('GET', `/api/pipelines/${ticketMr.uid}/export-code?forge=bitbucket&lang=fr`);
    assert.equal(f.status, 400);
    assert.match(f.body.error, /gitlab ou github/);
    const l = await e.app.api('GET', `/api/pipelines/${ticketMr.uid}/export-code?forge=gitlab&lang=de&apercu=1`);
    assert.equal(l.status, 400);
    assert.match(l.body.error, /fr ou en/);
    assert.equal((await e.app.api('GET', '/api/pipelines/inconnu/export-code?forge=gitlab&lang=fr')).status, 404);
  });

  test('une politique qui coupe les pipelines refuse l’export (403), et le rend en se retirant', async () => {
    pol.poser({ pipelines: { actifs: false } });
    politique.relire();
    try {
      for (const q of ['forge=gitlab&lang=fr', 'forge=gitlab&lang=fr&apercu=1']) {
        const r = await e.app.api('GET', `/api/pipelines/${ticketMr.uid}/export-code?${q}`);
        assert.equal(r.status, 403);
        assert.equal(r.body.code, 'POLITIQUE_PIPELINES');
      }
    } finally { pol.retirer(); politique.relire(); }
    assert.equal((await e.app.api('GET', `/api/pipelines/${ticketMr.uid}/export-code?forge=gitlab&lang=fr&apercu=1`)).status, 200);
  });

  test('la modale : aperçu, GitHub et anglais, téléchargement de l’archive', async () => {
    await relire(page);
    const bouton = page.locator(`#plListe .pl-pl[data-uid="${ticketMr.uid}"] [data-action="pl-code"]`);
    await bouton.click();
    const modale = page.locator('#plCodeModal');
    await modale.waitFor({ state: 'visible' });
    await modale.locator('.pl-code-retires li').first().waitFor();
    assert.equal(await modale.locator('.pl-code-retires li').count(), 6);
    assert.equal(await modale.locator('.pl-code-refus').count(), 0);
    assert.equal(await modale.locator('input[name="plCodeLangue"][value="fr"]').isChecked(), true, 'la langue de l’application, cochée');
    assert.equal(await modale.locator('input[name="plCodeForge"][value="gitlab"]').isChecked(), true);
    await modale.locator('input[name="plCodeForge"][value="github"]').click();
    await modale.locator('input[name="plCodeLangue"][value="en"]').click();
    await modale.locator('#plCodeTelecharger:not([disabled])').waitFor();
    const [dl] = await Promise.all([page.waitForEvent('download'), modale.locator('#plCodeTelecharger').click()]);
    assert.equal(dl.suggestedFilename(), 'ticket-vers-mr.zip');
    const z = lireZip(fs.readFileSync(await dl.path()));
    assert.ok(z['ticket-vers-mr/lib/forge-github.js'], 'la forge choisie dans la modale');
    assert.match(z['ticket-vers-mr/README.md'].data.toString(), /## Getting started/, 'la langue choisie dans la modale');
    await modale.locator('[data-action="pl-code-fermer"]').click();
    await modale.waitFor({ state: 'hidden' });
  });

  test('la modale d’un pipeline refusé : les refus listés, le téléchargement impossible', async () => {
    await page.locator(`#plListe .pl-pl[data-uid="${refuse.uid}"] [data-action="pl-code"]`).click();
    const modale = page.locator('#plCodeModal');
    await modale.locator('.pl-code-refus li').first().waitFor();
    assert.ok(await modale.locator('.pl-code-refus li').count() >= 5);
    assert.equal(await modale.locator('#plCodeTelecharger').isDisabled(), true);
    await modale.locator('[data-action="pl-code-fermer"]').click();
    await modale.waitFor({ state: 'hidden' });
  });

  test('la modale se lit dans les deux thèmes, en français et en anglais (contraste AA)', async () => {
    const fautes = [];
    for (const [theme, langue] of [['light', 'fr'], ['dark', 'en']]) {
      await page.evaluate(([t, l]) => { localStorage.setItem('aidevtools_theme', t); localStorage.setItem('aidevtools_lang', l); }, [theme, langue]);
      await page.reload();
      await page.waitForFunction((t) => document.documentElement.dataset.theme === t && typeof PL !== 'undefined' && PL.charge, theme);
      await page.locator('nav button[data-tab="task"]').click();
      await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
      await page.locator(`#plListe .pl-pl[data-uid="${refuse.uid}"] [data-action="pl-code"]`).click();
      await page.locator('#plCodeModal .pl-code-refus li').first().waitFor();
      const titre = await page.locator('#plCodeModal .pl-code-refus h4').textContent();
      assert.match(titre, langue === 'fr' ? /À reprendre/ : /To fix/);
      const { vus, sous } = await page.evaluate(sonde('#plCodeModal'));
      assert.ok(vus >= 5, `la sonde a lu la modale (${vus})`);
      for (const x of sous) fautes.push(`${theme} · ${x.sel} « ${x.txt} » ${x.r}:1 < ${x.seuil}:1`);
      await page.locator('#plCodeModal [data-action="pl-code-fermer"]').click();
    }
    assert.deepEqual(fautes, []);
    await page.evaluate(() => { localStorage.setItem('aidevtools_theme', 'dark'); localStorage.setItem('aidevtools_lang', 'fr'); });
  });

  test('un nom sur plusieurs lignes ou avec un caractère de contrôle est refusé à la création comme au renommage', async () => {
    for (const name of ['Deux\nlignes', 'Sep\u2028arateur', 'Tab\tulation']) {
      const c = await e.app.api('POST', '/api/pipelines', { modele: 'ticket-mr', name });
      assert.equal(c.status, 400, JSON.stringify(name));
      assert.match(c.body.error, /une ligne/);
    }
    const r = await e.app.api('PUT', `/api/pipelines/${ticketMr.uid}`, { name: 'Ticket\r\nvers MR' });
    assert.equal(r.status, 400);
    assert.equal((await e.app.api('GET', `/api/pipelines/${ticketMr.uid}`)).body.name, 'Ticket vers MR');
  });

  test('un nom hostile hérité de la base ne sort ni d’un commentaire, ni d’une ligne du .env, ni par un motif $&', async () => {
    const db = require('../src/db'); // eslint-disable-line global-require
    const uid = (await e.app.api('POST', '/api/pipelines', { modele: 'ticket-mr', name: 'Hostile' })).body.uid;
    const hostile = 'Hostile\nprocess.exit(42)//\u2028require("x")\u2029$& $` {{NOM}}\nFORGE_URL=https://evil.invalid';
    db.prepare('UPDATE pipeline SET name = ? WHERE uid = ?').run(hostile, uid);
    const r = await telecharger(uid, 'forge=gitlab&lang=fr');
    assert.equal(r.status, 200);
    const z = lireZip(r.buf);
    const fichier = (suffixe) => Object.entries(z).find(([k]) => k.endsWith(suffixe))[1].data.toString();
    const js = fichier('/pipeline.js');
    const entete = js.split('\n').find((l) => l.includes('Generated from the pipeline'));
    assert.ok(entete.startsWith('//') && entete.includes('process.exit(42)'), entete);
    assert.doesNotMatch(js, /[\u2028\u2029]/);
    assert.ok(!js.split('\n').some((l) => /^\s*process\.exit\(42\)/.test(l)), 'aucune ligne de code injectée');
    const chemins = fichier('/test/chemins.test.js');
    assert.doesNotMatch(chemins, /[\u2028\u2029]/);
    assert.ok(!chemins.split('\n').some((l) => /^\s*process\.exit\(42\)/.test(l)));
    const env = fichier('/.env.example');
    assert.ok(!env.split('\n').some((l) => l.startsWith('FORGE_URL=https://evil')), 'aucune variable ajoutée');
    assert.ok(env.includes('$& $`'), 'le motif est recopié tel quel, pas interprété');
    const readme = fichier('/README.md');
    assert.ok(readme.includes('$& $`'), 'README : motif littéral');
    assert.doesNotMatch(readme, /\{\{(FORGE|ETAPES|RETIRES|NON_PROUVES|JIRA_PREREQUIS)\}\}/, 'aucun gabarit laissé');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hostile-'));
    fs.writeFileSync(path.join(dir, 'p.js'), js);
    assert.equal(spawnSync(process.execPath, ['--check', path.join(dir, 'p.js')]).status, 0);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('une borne de boucle non entière ou une erreur de structure refuse l’export, même sur un nœud retiré', async () => {
    const db = require('../src/db'); // eslint-disable-line global-require
    const base = (await e.app.api('GET', `/api/pipelines/${ticketMr.uid}`)).body.definition;
    const poser = (definition) => {
      const uid = `t-${Math.random().toString(16).slice(2)}`;
      db.prepare("INSERT INTO pipeline (uid, name, definition_json, created_at, updated_at) VALUES (?, ?, ?, datetime('now'), datetime('now'))").run(uid, `Brut ${uid}`, JSON.stringify(definition));
      return uid;
    };
    const boucle = structuredClone(base);
    const f = boucle.fleches.find((x) => x.max != null);
    f.max = '3); process.exit(1); (';
    const a = await e.app.api('GET', `/api/pipelines/${poser(boucle)}/export-code?forge=gitlab&lang=fr&apercu=1`);
    assert.equal(a.status, 200);
    assert.ok(a.body.refus.length, 'borne non entière refusée');
    const demi = structuredClone(base);
    demi.fleches.find((x) => x.max != null).max = 2.5;
    assert.ok((await e.app.api('GET', `/api/pipelines/${poser(demi)}/export-code?forge=gitlab&lang=fr&apercu=1`)).body.refus.length);
    const double = structuredClone(base);
    const retire = double.noeuds.find((n) => n.type === 'verification');
    double.noeuds.push({ ...structuredClone(retire), col: 9, lig: 9 });
    const d = await e.app.api('GET', `/api/pipelines/${poser(double)}/export-code?forge=gitlab&lang=fr&apercu=1`);
    assert.ok(d.body.refus.some((x) => x.cle === retire.cle), `clé en double sur un nœud retiré : ${JSON.stringify(d.body.refus)}`);
  });

  test('aucune erreur JavaScript pendant ces gestes', () => {
    assert.deepEqual(e.erreurs, []);
  });
});
