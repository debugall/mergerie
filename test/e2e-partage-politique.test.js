'use strict';
/* LE DÉPÔT PARTAGÉ SOUS LA POLITIQUE DE L'ORGANISATION (secu_action_plan.md, P5).
 *
 * Deux postes, un vrai dépôt nu, de vrais commits — comme `unit-datasync`. Chaque poste tourne dans son
 * sous-processus, avec SA base et, s'il y a lieu, SA politique : le dépôt est commun, et un poste sous politique
 * côtoie des collègues qui n'en ont pas.
 *
 * LES DEUX ÉPREUVES D'ABORD, parce qu'elles gardent ce qui ne se rattrape pas :
 * — sans politique, rien ne change ;
 * — fermer une catégorie NE SUPPRIME RIEN : ni le fichier dans le dépôt (il est à l'équipe), ni la ligne ici.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const BALISE = '<<<MERGERIE-JSON>>>';
const JOUR = 24 * 3600 * 1000;
const JETON = `ghp_${'A1b2C3d4E5'.repeat(4)}`;

let racine;

/* Une politique signée dans son propre dossier, comme `helpers/politique.js`, mais sans toucher à
   `process.env` : chaque poste reçoit la sienne. */
function politique(contenu) {
  const dossier = fs.mkdtempSync(path.join(racine, 'pol-'));
  const fichier = path.join(dossier, 'mergerie-policy.json');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(path.join(dossier, 'mergerie-policy.pub'), publicKey.export({ type: 'spki', format: 'pem' }));
  const brut = Buffer.from(JSON.stringify({ version: 'p5', expire_le: new Date(Date.now() + 90 * JOUR).toISOString(), ...contenu }, null, 2));
  fs.writeFileSync(`${fichier}.sig`, crypto.sign(null, brut, privateKey).toString('base64'));
  fs.writeFileSync(fichier, brut);
  return fichier;
}

/* Le code d'un poste : sa base, sa politique (ou aucune), son identité git. */
function dans(poste, corps, pol = null, envSup = {}) {
  const script = `
    const MSGS = { titreVide: 'v', inconnue: 'i', tropProfond: 'p', soiMeme: 's',
      prioriteInvalide: 'p', dateInvalide: 'd', lienInvalide: 'l', statutInvalide: 'st' };
    const r = (m) => require(${JSON.stringify(ROOT)} + '/src/' + m);
    const db = r('db'); const store = r('data/store'); const datasync = r('data/datasync');
    const notes = r('notes/notes'); const config = r('data/config');
    (async () => {
      const sortie = await (${corps})({ db, store, datasync, notes, config, MSGS, r });
      process.stdout.write(${JSON.stringify(BALISE)} + JSON.stringify(sortie === undefined ? null : sortie));
    })().catch((e) => { process.stderr.write(String((e && e.stack) || e)); process.exit(1); });
  `;
  const env = { ...process.env, MERGERIE_DATA_DIR: poste, ...envSup };
  delete env.MERGERIE_POLICY_FILE;
  if (pol) env.MERGERIE_POLICY_FILE = pol;
  for (const k of ['AUTHOR', 'COMMITTER']) {
    env[`GIT_${k}_NAME`] = path.basename(poste);
    env[`GIT_${k}_EMAIL`] = `${path.basename(poste)}@example.com`;
  }
  const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', env, maxBuffer: 16 * 1024 * 1024 });
  const i = out.indexOf(BALISE);
  return i === -1 ? null : JSON.parse(out.slice(i + BALISE.length));
}

/* Un dépôt nu et deux postes rattachés. */
function equipe(nom) {
  const nu = path.join(racine, `${nom}.git`);
  const A = path.join(racine, `${nom}-A`);
  const B = path.join(racine, `${nom}-B`);
  fs.mkdirSync(A); fs.mkdirSync(B);
  execFileSync('git', ['init', '--bare', '--initial-branch=main', nu], { stdio: 'ignore' });
  for (const p of [A, B]) {
    dans(p, `async ({ config, datasync }) => {
      config.updateConfig({ data_repo_url: ${JSON.stringify(nu)}, data_repo_branch: 'main', data_sync_seconds: '10' });
      await datasync.rattacher({});
    }`);
  }
  return { nu, A, B };
}

/* Ce que le dépôt nu porte, à sa tête : les chemins, et le contenu d'un fichier. */
const fichiersDu = (nu) => execFileSync('git', ['--git-dir', nu, 'ls-tree', '-r', '--name-only', 'main'], { encoding: 'utf8' }).split('\n').filter(Boolean);
const contenuDu = (nu, f) => execFileSync('git', ['--git-dir', nu, 'show', `main:${f}`], { encoding: 'utf8' });

const NOTE = (titre, contenu) => `async ({ notes, datasync, MSGS }) => {
  const p = notes.creerPage({ title: ${JSON.stringify(titre)}, content: ${JSON.stringify(contenu)} }, MSGS);
  notes.majPage(p.id, { shared: 1 }, MSGS);
  await datasync.commiter('note');
  await datasync.tour();
  return p.id;
}`;
const VERIF = (nom, cmd) => `async ({ db, datasync }) => {
  const v = db.prepare("INSERT INTO verifier (name, command, created_at) VALUES (?, '', ?)").run(${JSON.stringify(nom)}, new Date().toISOString()).lastInsertRowid;
  db.prepare('INSERT INTO verifier_command (verifier_id, position, command) VALUES (?, 0, ?)').run(v, ${JSON.stringify(cmd)});
  await datasync.commiter('verifier');
  await datasync.tour();
  return v;
}`;
const TOUR = `async ({ datasync }) => { await datasync.tour(); }`;

describe('P5 — dépôt partagé sous politique', () => {
  before(() => { racine = fs.mkdtempSync(path.join(os.tmpdir(), 'proj-partage-p5-')); });
  after(() => { try { fs.rmSync(racine, { recursive: true, force: true }); } catch { /* best-effort */ } });

  test('sans politique, deux postes synchronisent tout, comme avant', () => {
    const { A, B } = equipe('sans');
    dans(A, NOTE('Libre', 'texte'));
    dans(A, VERIF('Tests', 'npm test'));
    const chezB = dans(B, `async ({ db, datasync }) => {
      await datasync.tour();
      return { notes: db.prepare('SELECT title FROM note_page').all().map((r) => r.title), verifs: db.prepare('SELECT name FROM verifier').all().map((r) => r.name) };
    }`);
    assert.deepEqual(chezB, { notes: ['Libre'], verifs: ['Tests'] });
  });

  test('une catégorie fermée n’est ni lue ni écrite — et RIEN n’est supprimé, ni dans le dépôt ni ici', () => {
    const { nu, A, B } = equipe('filtre');
    // B a déjà un vérificateur, partagé AVANT la politique.
    dans(B, VERIF('De B', 'make check'));
    dans(A, TOUR);
    const pol = politique({ partage: { categories: ['notes'] } });
    const fichierB = fichiersDu(nu).find((f) => f.startsWith('verifiers/') && contenuDu(nu, f).includes('De B'));
    assert.ok(fichierB, 'le vérificateur de B est dans le dépôt');

    // A (sans politique) écrit une note et un vérificateur ; B (sous politique) ne reçoit que la note.
    dans(A, NOTE('Pour tous', 'ok'));
    dans(A, VERIF('De A', 'npm test'));
    const r = dans(B, `async ({ db, datasync, notes, MSGS, r }) => {
      await datasync.tour();
      const recu = { notes: db.prepare('SELECT title FROM note_page').all().map((x) => x.title), verifs: db.prepare('SELECT name FROM verifier ORDER BY name').all().map((x) => x.name) };
      // B modifie puis SUPPRIME son propre vérificateur : rien ne part, rien n'est retiré du dépôt.
      const v = db.prepare("SELECT id FROM verifier WHERE name = 'De B'").get().id;
      db.prepare("UPDATE verifier SET name = 'De B modifié' WHERE id = ?").run(v);
      await datasync.commiter('maj'); await datasync.tour();
      db.prepare('DELETE FROM verifier_command WHERE verifier_id = ?').run(v);
      db.prepare('DELETE FROM verifier WHERE id = ?').run(v);
      await datasync.commiter('suppr'); await datasync.tour();
      // …et B écrit une note, qui part — et l'envoi est publié (audit) avec les catégories en vigueur (revue : un objet
      // étalé comme un tableau levait APRÈS le push, l'envoi passait pour un refus et n'était jamais audité).
      const envois = [];
      r('core/events').on('partage.envoi', (d) => { envois.push(d); });
      const p = notes.creerPage({ title: 'De B', content: 'note' }, MSGS);
      notes.majPage(p.id, { shared: 1 }, MSGS);
      await datasync.commiter('note'); const t = await datasync.tour();
      return { ...recu, envois: envois.map((e) => e.categories), erreur: (t && t.error) || null };
    }`, pol);
    assert.deepEqual(r.envois, [['notes']], 'l’envoi publié, avec ses catégories');
    assert.equal(r.erreur, null);
    delete r.envois; delete r.erreur;
    assert.deepEqual(r, { notes: ['Pour tous'], verifs: ['De B'] }, 'la note arrive, le vérificateur de A non ; celui de B reste');
    const tete = fichiersDu(nu);
    assert.ok(tete.includes(fichierB), 'le fichier du vérificateur de B est TOUJOURS dans le dépôt');
    assert.match(contenuDu(nu, fichierB), /De B/);
    assert.doesNotMatch(contenuDu(nu, fichierB), /modifié/, 'la modification sous filtre n’est pas partie');
    assert.ok(tete.some((f) => f.startsWith('verifiers/') && contenuDu(nu, f).includes('De A')), 'celui de A aussi');
    assert.ok(tete.includes('notes/de-b.md'), 'la catégorie ouverte part normalement');
    // A, sans politique, a toujours les deux vérificateurs.
    const chezA = dans(A, `async ({ db, datasync }) => { await datasync.tour(); return db.prepare('SELECT name FROM verifier ORDER BY name').all().map((x) => x.name); }`);
    assert.deepEqual(chezA, ['De A', 'De B']);
  });

  test('catalogue : chaque table partagée a sa catégorie, fermée par ses liens ; un nom inconnu est un écart, pas une panne', () => {
    const { A } = equipe('catalogue');
    const pol = politique({ partage: { categories: ['reviews', 'specs', 'inexistante'] } });
    const r = dans(A, `async ({ store, r }) => {
      const c = r('data/categories');
      const pol = r('core/politique');
      const a = c.actives();
      return {
        etat: pol.etat().etat,
        sansCategorie: store.tablesFichier().filter((t) => !c.categorieDe(t)),
        categories: a.categories, inconnues: a.inconnues, fermees: a.fermees,
        ecarts: r('data/config').ecartsPolitique().filter((e) => e.champ.startsWith('partage')).map((e) => e.regle),
        sessionsSansNom: c.calculer(['sessions', 'specs']).categories,
        cles: c.CATALOGUE.map((x) => x.cle),
      };
    }`, pol);
    assert.equal(r.etat, 'appliquee', 'un nom inconnu ne met pas le poste en mode restreint');
    assert.deepEqual(r.sansCategorie, [], 'aucune table partagée hors catalogue');
    assert.deepEqual(r.categories, ['mrs', 'reviews'], 'reviews entraîne mrs ; specs reste fermée');
    assert.deepEqual(r.inconnues, ['inexistante']);
    assert.deepEqual(r.fermees, [{ cle: 'specs', faute: 'sessions' }], 'une sensible n’est jamais entraînée');
    assert.deepEqual(r.ecarts.sort(), ['categorie-fermee:sessions', 'categorie-inconnue']);
    assert.deepEqual(r.sessionsSansNom, ['sessions', 'specs'], 'nommée, la sensible s’ouvre');
    const doc = fs.readFileSync(path.join(ROOT, 'docs/admin/DONNEES-PARTAGEES.md'), 'utf8');
    for (const k of r.cles) assert.ok(doc.includes(`| \`${k}\` |`), `le catalogue documente « ${k} »`);
  });

  test('un jeton bloque l’envoi — la note reste ici et l’écran dit pourquoi ; SHA et base64 passent', () => {
    const { nu, A } = equipe('secrets');
    const pol = politique({ partage: { secrets: 'bloquer' } });
    const sha = 'a'.repeat(40);
    const r = dans(A, `async (o) => {
      await (${NOTE('Rapport', `commit ${sha}\nuuid 123e4567-e89b-12d3-a456-426614174000\nblob aGVsbG8gd29ybGQgdGhpcyBpcyBiYXNlNjQgZGF0YQ==`)})(o);
      const id = await (${NOTE('Fuite', `token ${JETON}`)})(o);
      return { ici: o.db.prepare('SELECT title FROM note_page ORDER BY title').all().map((x) => x.title), liste: o.r('data/partage-filtre').liste(), id };
    }`, pol);
    const tete = fichiersDu(nu);
    assert.ok(tete.includes('notes/rapport.md'), 'un rapport plein de SHA et de base64 part');
    assert.ok(!tete.includes('notes/fuite.md'), 'la note au jeton ne part pas');
    assert.deepEqual(r.ici, ['Fuite', 'Rapport'], 'elle reste ici');
    const b = r.liste.find((x) => x.chemin === 'notes/fuite.md');
    assert.ok(b && b.bloque.some((x) => x.type === 'github'), 'la raison est gardée pour l’écran');
    assert.ok(!JSON.stringify(r.liste).includes(JETON), 'l’écran ne montre pas le secret');
    // Corrigée, elle part.
    dans(A, `async ({ notes, datasync, MSGS }) => {
      notes.majPage(${r.id}, { content: 'token retiré' }, MSGS);
      await datasync.commiter('fix'); await datasync.tour();
    }`, pol);
    assert.ok(fichiersDu(nu).includes('notes/fuite.md'), 'une fois corrigée, elle repart');
    assert.ok(!execFileSync('git', ['--git-dir', nu, 'log', '-p', '--all'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).includes(JETON), 'le jeton n’est dans aucun commit');
  });

  test('une pièce jointe au jeton bloque tout l’élément ; une image ordinaire passe', () => {
    const { A } = equipe('pieces');
    const pol = politique({ partage: { secrets: 'bloquer' } });
    const env = path.join(racine, 'pieces.env');
    fs.writeFileSync(env, `GITHUB_TOKEN=${JETON}\n`);
    // Un jeton à cheval sur deux morceaux d'1 Mo, au-delà des 8 Mo d'avant : vu quand même.
    const gros = path.join(racine, 'gros.bin');
    fs.writeFileSync(gros, Buffer.concat([Buffer.alloc(9 * 1024 * 1024 - 10, 0x20), Buffer.from(JETON)]));
    const png = path.join(racine, 'capture.png');
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4, 5, 6]));
    const r = dans(A, `async ({ r }) => {
      const f = r('data/partage-filtre');
      const doc = [{ chemin: 'sessions/s/attachments/p.json', contenu: '{}' }];
      return {
        env: f.exporter('piece_jointe', doc, [{ chemin: 'sessions/s/attachments/p.env', source: ${JSON.stringify(env)} }]),
        png: f.exporter('piece_jointe', doc, [{ chemin: 'sessions/s/attachments/p.png', source: ${JSON.stringify(png)} }]),
        recue: f.binaireAdmis('sessions/s/attachments/q.env', ${JSON.stringify(env)}),
        gros: f.binaireAdmis('sessions/s/attachments/g.bin', ${JSON.stringify(gros)}),
        illisible: f.binaireAdmis('sessions/s/attachments/x.bin', '/nexiste/pas'),
      };
    }`, pol);
    assert.deepEqual(r, { env: false, png: true, recue: false, gros: false, illisible: false });
  });

  test('à l’import : un document au jeton n’entre pas, et la version déjà présente reste', () => {
    const { A, B } = equipe('import');
    const pol = politique({ partage: { secrets: 'bloquer' } });
    const id = dans(A, NOTE('Partagée', 'propre'));
    dans(B, TOUR, pol);
    dans(A, `async ({ notes, datasync, MSGS }) => {
      notes.majPage(${id}, { content: 'fuite ${JETON}' }, MSGS);
      await datasync.commiter('fuite'); await datasync.tour();
    }`);
    const r = dans(B, `async ({ db, datasync, r }) => {
      await datasync.tour();
      return { contenu: db.prepare("SELECT content FROM note_page WHERE slug = 'partagee'").get().content, liste: r('data/partage-filtre').liste() };
    }`, pol);
    assert.equal(r.contenu, 'propre', 'la version déjà présente reste');
    assert.ok(r.liste.some((x) => x.sens === 'import' && x.chemin === 'notes/partagee.md'));
  });

  test('un motif de la politique bloque, jamais sur un champ d’identité ; en « signaler », le jeton part signalé', () => {
    const { nu, A } = equipe('motifs');
    const pol = politique({ partage: { motifs: { client: 'CLI-\\d{6}' } } });
    dans(A, NOTE('Client', 'dossier CLI-123456'), pol);
    assert.ok(!fichiersDu(nu).includes('notes/client.md'), 'le motif bloque');
    const scan = dans(A, `async ({ r }) => {
      const s = r('core/secrets-scan');
      const motifs = s.motifsPolitique({ mail: '@acme\\\\.fr' });
      return {
        auteur: s.scannerDocument({ author: 'jean@acme.fr', body: 'ok' }, { motifs }).bloquants.length,
        corps: s.scannerDocument({ author: 'x', body: 'écrire à jean@acme.fr' }, { motifs }).bloquants.length,
      };
    }`);
    assert.deepEqual(scan, { auteur: 0, corps: 1 });
    const { nu: nu2, A: A2 } = equipe('signaler');
    const pol2 = politique({ partage: { secrets: 'signaler' } });
    const r = dans(A2, `async (o) => { await (${NOTE('Signalée', `t ${JETON}`)})(o); return o.r('data/partage-filtre').liste(); }`, pol2);
    assert.ok(fichiersDu(nu2).includes('notes/signalee.md'), 'en « signaler », elle part');
    assert.ok(r.some((x) => x.chemin === 'notes/signalee.md' && !x.bloque.length && x.signale.length));
  });

  test('dépôt imposé hors des hôtes autorisés : un écart, et la synchronisation tourne', () => {
    const { nu, A } = equipe('impose');
    const pol = politique({ partage: { depot_impose: nu }, forges: { hotes_autorises: ['gitlab.acme.fr'] } });
    const r = dans(A, `async (o) => {
      await (${NOTE('Toujours', 'ok')})(o);
      return { ecarts: o.config.ecartsPolitique().map((e) => e.regle), erreur: o.datasync.statut().erreur };
    }`, pol);
    assert.ok(r.ecarts.includes('hote-non-autorise'));
    assert.equal(r.erreur, null);
    assert.ok(fichiersDu(nu).includes('notes/toujours.md'));
  });

  test('traçabilité : le poste part en trailer opaque, jamais son nom ; l’import émet son événement', () => {
    const { nu, A, B } = equipe('trace');
    const pol = politique({ partage: { tracer_poste: true } });
    dans(A, NOTE('Tracée', 'ok'), pol);
    const log = execFileSync('git', ['--git-dir', nu, 'log', '-1', '--format=%B', 'main'], { encoding: 'utf8' });
    assert.match(log, /Mergerie-Poste: [0-9a-f]{16}/);
    assert.ok(!log.includes(os.hostname()), 'aucun nom de machine');
    const ev = dans(B, `async ({ datasync, r }) => {
      const recus = [];
      r('core/events').on('partage.import', (d) => { recus.push(d); });
      await datasync.tour();
      return recus;
    }`, pol);
    assert.equal(ev.length, 1);
    assert.ok(ev[0].commits.some((c) => c.auteur.endsWith('-A') && /^[0-9a-f]{16}$/.test(c.poste || '')), JSON.stringify(ev));
  });

  /* ---------- Lot 2 : rétention et purge ---------- */

  const QUESTION = (prompt, joursAvant) => `async ({ db, datasync }) => {
    const at = new Date(Date.now() - ${joursAvant} * 864e5).toISOString();
    db.prepare('INSERT INTO question (prompt, shared, created_at, updated_at) VALUES (?, 1, ?, ?)').run(${JSON.stringify(prompt)}, at, at);
    await datasync.commiter('question'); await datasync.tour();
  }`;
  const PROMPTS = `async ({ db, datasync }) => { await datasync.tour(); return db.prepare('SELECT prompt FROM question ORDER BY prompt').all().map((x) => x.prompt); }`;
  const questionsDu = (nu) => fichiersDu(nu).filter((f) => /^sessions\/[^/]+\/question\.json$/.test(f));

  test('rétention locale : l’échu quitte CE poste, reste dans le dépôt, et ne revient pas à l’import', () => {
    const { nu, A, B } = equipe('retention');
    dans(A, QUESTION('ancienne', 200));
    dans(A, QUESTION('recente', 2));
    const pol = politique({ retention: { categories: { sessions: 30, notes: 10 } } });
    const r = dans(B, `async ({ db, datasync, r, config }) => {
      await datasync.tour();
      const avant = db.prepare('SELECT prompt FROM question ORDER BY prompt').all().map((x) => x.prompt);
      // Revue : le vivant ne s'efface pas — une session en cours depuis longtemps, ses passes ; ni une reprise récente.
      const vieux = new Date(Date.now() - 200 * 864e5).toISOString();
      const depot = db.prepare("INSERT INTO repo (project, url) VALUES ('ret/vivant', 'https://h/ret/vivant.git')").run().lastInsertRowid;
      const t = db.prepare("INSERT INTO task (repo_id, prompt, branch, status, created_at, updated_at) VALUES (?, 'en cours', 'b', 'running', ?, ?)").run(depot, vieux, vieux).lastInsertRowid;
      db.prepare("INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, created_at) VALUES ('task', ?, 'u', 1, 'code', 'p', ?)").run(t, vieux);
      db.prepare("INSERT INTO question (prompt, status, created_at, updated_at) VALUES ('reprise', 'done', ?, ?)").run(vieux, new Date().toISOString());
      // Revue : de même une session hors dépôt en cours et une question qui attend une réponse, avec passes et pièces.
      const lt = db.prepare("INSERT INTO local_task (prompt, status, created_at, updated_at) VALUES ('hors depot', 'running', ?, ?)").run(vieux, vieux).lastInsertRowid;
      const qa = db.prepare("INSERT INTO question (prompt, status, created_at, updated_at) VALUES ('attend', 'needs_input', ?, ?)").run(vieux, vieux).lastInsertRowid;
      for (const [scope, id] of [['local', lt], ['ask', qa]]) {
        db.prepare("INSERT INTO agent_pass (scope, task_id, unit_id, n, kind, prompt, created_at) VALUES (?, ?, 'u', 1, 'code', 'p', ?)").run(scope, id, vieux);
        db.prepare("INSERT INTO piece_jointe (scope, owner_id, path, name, created_at) VALUES (?, ?, 'p', 'n', ?)").run(scope, id, vieux);
      }
      const bilan = r('data/retention-partage').purger();
      const vivants = { task: db.prepare('SELECT COUNT(*) AS n FROM task WHERE id = ?').get(t).n, pass: db.prepare("SELECT COUNT(*) AS n FROM agent_pass WHERE scope = 'task' AND task_id = ?").get(t).n };
      vivants.horsTask = db.prepare("SELECT (SELECT COUNT(*) FROM agent_pass WHERE (scope = 'local' AND task_id = ?) OR (scope = 'ask' AND task_id = ?)) AS passes, (SELECT COUNT(*) FROM piece_jointe WHERE (scope = 'local' AND owner_id = ?) OR (scope = 'ask' AND owner_id = ?)) AS pieces").get(lt, qa, lt, qa);
      db.prepare("DELETE FROM question WHERE prompt IN ('reprise', 'attend')").run();
      db.prepare('DELETE FROM local_task WHERE id = ?').run(lt);
      db.prepare("DELETE FROM agent_pass WHERE scope IN ('local', 'ask')").run();
      db.prepare("DELETE FROM piece_jointe WHERE scope IN ('local', 'ask')").run();
      await datasync.commiter('apres'); await datasync.tour();
      return { avant, bilan, vivants, apres: db.prepare('SELECT prompt FROM question').all().map((x) => x.prompt),
        ecarts: config.ecartsPolitique().map((e) => e.regle) };
    }`, pol);
    assert.deepEqual(r.avant, ['ancienne', 'recente']);
    assert.deepEqual(r.bilan, { question: 1 });
    assert.deepEqual(r.vivants, { task: 1, pass: 1, horsTask: { passes: 2, pieces: 2 } }, 'une session en cours (de dépôt, hors dépôt, question en attente) et ses passes restent');
    assert.deepEqual(r.apres, ['recente']);
    assert.ok(r.ecarts.includes('retention-non-purgeable'), 'une catégorie que la rétention ne sait pas traiter est un écart');
    assert.equal(questionsDu(nu).length, 2, 'le dépôt garde les deux : la rétention est locale');
    // A réécrit l'ancienne : elle revient dans le dépôt, pas chez B.
    dans(A, `async ({ db, datasync }) => {
      db.prepare("UPDATE question SET prompt = 'ancienne v2' WHERE prompt = 'ancienne'").run();
      await datasync.commiter('maj'); await datasync.tour();
    }`);
    assert.deepEqual(dans(B, PROMPTS, pol), ['recente'], 'l’échu ne revient pas');
    assert.deepEqual(dans(A, PROMPTS), ['ancienne v2', 'recente'], 'A, sans politique, garde tout');
  });

  test('outil d’administration : retire du dépôt avec pierre tombale ; aucun poste ne fait revenir l’élément', () => {
    const { nu, A, B } = equipe('tombes');
    dans(A, QUESTION('vieille', 200));
    dans(A, QUESTION('jeune', 1));
    assert.deepEqual(dans(B, PROMPTS), ['jeune', 'vieille']);
    // B modifie la vieille SANS avoir synchronisé : son commit la réécrit.
    dans(B, `async ({ db, store }) => {
      db.prepare("UPDATE question SET prompt = 'vieille par B' WHERE prompt = 'vieille'").run();
      store.ecouler();
    }`);
    const clone = path.join(racine, 'admin-clone');
    execFileSync('git', ['clone', '-q', nu, clone]);
    // L'admin a son identité git : sans elle, le commit du script échoue sur un poste (ou un runner) qui n'en a pas.
    execFileSync('git', ['-C', clone, 'config', 'user.name', 'dsi']);
    execFileSync('git', ['-C', clone, 'config', 'user.email', 'dsi@x']);
    const sec = execFileSync(process.execPath, [path.join(ROOT, 'scripts/retention-partagee.js'), clone, '--categorie', 'sessions', '--jours', '30'], { encoding: 'utf8' });
    assert.match(sec, /1 élément\(s\) — rien n’est changé/, 'à blanc d’abord');
    assert.equal(questionsDu(nu).length, 2);
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/retention-partagee.js'), clone, '--categorie', 'sessions', '--jours', '30', '--appliquer'], { encoding: 'utf8' });
    execFileSync('git', ['-C', clone, '-c', 'user.name=dsi', '-c', 'user.email=dsi@x', 'push', '-q', 'origin', 'HEAD:main']);
    assert.equal(questionsDu(nu).length, 1);
    assert.deepEqual(dans(A, PROMPTS), ['jeune'], 'la pierre tombale retire la ligne chez A');
    assert.deepEqual(dans(B, `async ({ db, datasync }) => { await datasync.commiter('b'); await datasync.tour(); return db.prepare('SELECT prompt FROM question ORDER BY prompt').all().map((x) => x.prompt); }`), ['jeune'],
      'B, qui l’avait modifiée, la perd aussi');
    assert.equal(questionsDu(nu).length, 1, 'le commit de B ne l’a pas fait revenir');
    assert.ok(fichiersDu(nu).some((f) => f.startsWith('tombes/')));
  });

  test('purge par l’auteur : suppression partout, pierre tombale ; un autre poste est refusé', async () => {
    const { nu, A, B } = equipe('purge');
    dans(A, NOTE('A purger', 'x'));
    // Une capture de la page, dans le dossier de son nom (revue : elle restait dans le dépôt après la purge).
    dans(A, `async ({ r, datasync }) => { r('data/store').ecrireFichier('notes/a-purger/capture.png', 'PNG'); await datasync.commiter('image'); await datasync.tour(); }`);
    assert.ok(fichiersDu(nu).includes('notes/a-purger/capture.png'), fichiersDu(nu).join(' '));
    dans(B, TOUR);
    const refus = dans(B, `async ({ r }) => { try { await r('data/partage-purge').purger('notes/a-purger.md'); return 'passe'; } catch (e) { return e.code; } }`);
    assert.equal(refus, 'PURGE_AUTEUR');
    dans(A, `async ({ r, datasync }) => { await r('data/partage-purge').purger('notes/a-purger.md'); await datasync.commiter('purge'); await datasync.tour(); }`);
    assert.ok(!fichiersDu(nu).includes('notes/a-purger.md'));
    assert.ok(!fichiersDu(nu).includes('notes/a-purger/capture.png'), 'ses captures partent avec elle');
    assert.ok(fichiersDu(nu).some((f) => f.startsWith('tombes/')));
    assert.deepEqual(dans(B, `async ({ db, datasync }) => { await datasync.tour(); return db.prepare('SELECT title FROM note_page').all(); }`), []);
  });

  test('une pierre tombale non authentifiée : son nom doit être l’empreinte de son chemin, et dix d’un coup sont refusées', () => {
    const { nu, A, B } = equipe('tombes-forgees');
    for (let i = 0; i < 12; i++) dans(A, NOTE(`N${i}`, 'x'));
    dans(B, TOUR);
    const clone = path.join(racine, 'forge-tombes');
    execFileSync('git', ['clone', '-q', nu, clone]);
    fs.mkdirSync(path.join(clone, 'tombes'));
    const h = (c) => crypto.createHash('sha256').update(c).digest('hex');
    // Une pierre mal nommée (elle désigne n0 sous un autre nom) : ignorée.
    fs.writeFileSync(path.join(clone, 'tombes', `${'0'.repeat(64)}.json`), JSON.stringify({ chemin: 'notes/n0.md' }));
    for (let i = 1; i < 12; i++) fs.writeFileSync(path.join(clone, 'tombes', `${h(`notes/n${i}.md`)}.json`), JSON.stringify({ chemin: `notes/n${i}.md` }));
    execFileSync('git', ['-C', clone, 'add', '-A']);
    execFileSync('git', ['-C', clone, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'tombes']);
    execFileSync('git', ['-C', clone, 'push', '-q', 'origin', 'HEAD:main']);
    const r = dans(B, `async ({ db, datasync }) => { await datasync.tour(); return { n: db.prepare('SELECT COUNT(*) n FROM note_page').get().n, erreur: datasync.statut().erreur }; }`);
    assert.equal(r.n, 12, 'onze pierres non authentifiées d’un coup : le garde-fou refuse');
    assert.match(String(r.erreur), /hydratation refusée/);
  });

  /* ---------- Lot 3 : signature, branche protégée, réécriture ---------- */

  test('signature : signé passe ; un commit non signé après « depuis » suspend tout ; sans clé, on reçoit sans envoyer', () => {
    const { nu, A, B } = equipe('signature');
    const cle = path.join(racine, 'cle-A');
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', cle]);
    const pub = fs.readFileSync(`${cle}.pub`, 'utf8').trim().split(/\s+/).slice(0, 2).join(' ');
    const depuis = execFileSync('git', ['--git-dir', nu, 'rev-parse', 'main'], { encoding: 'utf8' }).trim();
    const pol = politique({ partage: { signature: { depuis, signataires: [`A@example.com ${pub}`] } } });
    for (const [k, v] of [['gpg.format', 'ssh'], ['user.signingkey', cle]]) execFileSync('git', ['-C', path.join(A, 'shared'), 'config', k, v]);

    dans(A, NOTE('Signée', 'ok'), pol);
    const recu = dans(B, `async (o) => {
      await o.datasync.tour();
      const titres = o.db.prepare('SELECT title FROM note_page').all().map((x) => x.title);
      // B n'a pas de clé : sa note reste ici, et l'état le dit.
      await (${NOTE('De B', 'x')})(o);
      return { titres, erreur: o.datasync.statut().erreur };
    }`, pol);
    assert.deepEqual(recu.titres, ['Signée'], 'un commit signé par une clé autorisée passe');
    assert.match(recu.erreur, /clé de signature/);
    assert.ok(!fichiersDu(nu).includes('notes/de-b.md'), 'B ne pousse rien sans clé');

    // Un commit non signé poussé à la main.
    const intrus = path.join(racine, 'intrus');
    execFileSync('git', ['clone', '-q', nu, intrus]);
    fs.writeFileSync(path.join(intrus, 'README.md'), 'intrus\n');
    execFileSync('git', ['-C', intrus, 'add', '-A']);
    execFileSync('git', ['-C', intrus, '-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'unsigned']);
    execFileSync('git', ['-C', intrus, 'push', '-q', 'origin', 'HEAD:main']);
    const r = dans(A, `async (o) => {
      await (${NOTE('Après intrus', 'x')})(o);
      return o.datasync.statut().erreur;
    }`, pol);
    assert.match(r, /n'est pas signé/);
    // Une fusion non signée ne passe pas davantage, même si ses parents le sont.
    execFileSync('git', ['-C', intrus, 'reset', '-q', '--hard', 'HEAD~1']);
    execFileSync('git', ['-C', intrus, 'checkout', '-q', '-b', 'cote']);
    fs.writeFileSync(path.join(intrus, 'AUTRE.md'), 'x\n');
    execFileSync('git', ['-C', intrus, 'add', '-A']);
    execFileSync('git', ['-C', intrus, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qm', 'cote']);
    const fusion = dans(A, `async ({ r }) => {
      const g = r('data/partage-garde');
      const { execFileSync } = require('node:child_process');
      const git = async (a) => execFileSync('git', ['-C', ${JSON.stringify(intrus)}, ...a], { encoding: 'utf8' }).trim();
      await git(['checkout', '-q', 'main']);
      await git(['-c', 'user.name=x', '-c', 'user.email=x@x', 'merge', '-q', '--no-ff', '-m', 'fusion', 'cote']);
      return g.verifierSignatures(git, 'HEAD');
    }`, pol);
    assert.equal(fusion && fusion.raison, 'non-signe');
    assert.ok(!fichiersDu(nu).includes('notes/apres-intrus.md'), 'rien ne part tant que l’intrus est là');
  });

  test('branche protégée : demandée à la forge, gardée une heure ; sans réponse sûre, refus', () => {
    const { A } = equipe('branche');
    const pol = politique({ partage: { branche_protegee: true } });
    const r = dans(A, `async ({ r, config, datasync }) => {
      const b = r('data/partage-branche');
      config.updateConfig({ gitlab_url: 'https://gitlab.test', access_token: 'jeton' });
      const url = 'https://gitlab.test/grp/data.git';
      const avec = (noms) => ({ listProtectedBranches: async () => noms });
      const out = {};
      out.protegee = await b.verifier(url, 'main', { client: avec(['main']) });
      b.oublier();
      out.non = await b.verifier(url, 'main', { client: avec(['develop']) });
      out.cache = await b.verifier(url, 'main', { client: avec(['main']) });
      out.apresHeure = await b.verifier(url, 'main', { client: avec(['main']), maintenant: Date.now() + b.CACHE_MS + 1 });
      b.oublier();
      out.horsForge = await b.verifier('/srv/data.git', 'main');
      b.oublier();
      await datasync.tour();
      out.tour = datasync.statut().erreur;
      return out;
    }`, pol);
    assert.deepEqual({ ...r, tour: undefined }, { protegee: null, non: 'non-protegee', cache: 'non-protegee', apresHeure: null, horsForge: 'hors-forge', tour: undefined });
    assert.match(r.tour, /aucune forge configurée/);
  });

  test('réécriture annoncée : l’historique perd le fichier, et chaque poste se recale sans perte ni résurrection', () => {
    const { nu, A, B } = equipe('reecriture');
    dans(A, NOTE('Secrète', 'contenu-confidentiel'));
    dans(A, NOTE('Gardée', 'ok'));
    dans(B, TOUR);
    // B écrit une note qu'il n'a pas encore envoyée.
    dans(B, `async ({ notes, datasync, MSGS }) => {
      const p = notes.creerPage({ title: 'Locale B', content: 'pas envoyée' }, MSGS);
      notes.majPage(p.id, { shared: 1 }, MSGS);
      await datasync.commiter('locale');
    }`);
    const clone = path.join(racine, 'admin-reecriture');
    execFileSync('git', ['clone', '-q', nu, clone]);
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/purge-historique.js'), clone, '--chemin', 'notes/secrete.md', '--appliquer'], {
      encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'dsi', GIT_AUTHOR_EMAIL: 'dsi@x', GIT_COMMITTER_NAME: 'dsi', GIT_COMMITTER_EMAIL: 'dsi@x' },
    });
    execFileSync('git', ['-C', clone, 'push', '-q', '--force', 'origin', 'HEAD:main']);
    execFileSync('git', ['--git-dir', nu, 'gc', '-q', '--prune=now']);
    assert.ok(!execFileSync('git', ['--git-dir', nu, 'log', '-p', '--all'], { encoding: 'utf8', maxBuffer: 64 << 20 }).includes('contenu-confidentiel'), 'hors de l’historique');

    const titres = `async ({ db, datasync }) => { await datasync.tour(); return db.prepare('SELECT title FROM note_page ORDER BY title').all().map((x) => x.title); }`;
    assert.deepEqual(dans(B, titres), ['Gardée', 'Locale B'], 'B se recale : la purge part, sa note locale reste');
    assert.ok(fichiersDu(nu).includes('notes/locale-b.md'), 'et repart');
    assert.ok(!fichiersDu(nu).includes('notes/secrete.md'), 'sans faire revenir la purgée');
    assert.deepEqual(dans(A, titres), ['Gardée', 'Locale B'], 'A, qui l’avait écrite, se recale aussi');
    assert.ok(!fichiersDu(nu).includes('notes/secrete.md'));
  });
});
