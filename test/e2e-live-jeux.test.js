'use strict';
/* LE MINI-JEU DU LIVE — des questions sur les dépôts, qui n'inventent rien.
 *
 * Ce qui est prouvé :
 *   — par l'API (`/api/live/jeux`) : les six familles sortent des faits que Mergerie tient déjà,
 *     et chaque bonne réponse EST le fait : l'étape cachée est prouvée par une ligne de code,
 *     l'extrait vient du clone (jamais d'au-delà), le fichier brûlant est bien le plus touché
 *     ces trente jours, une flèche « vraie » est dans la carte des services du documentaliste et
 *     une « fausse » n'y est pas — une page de notes écrite à la main n'est jamais lue ;
 *   — par le générateur, sur cent donnes : jamais une étape sans preuve comme réponse, jamais
 *     deux bonnes réponses (égalité en tête du fichier brûlant), jamais un symbole creux ;
 *   — à l'écran : le quiz occupe la moitié droite du bandeau du haut, à côté du replay, sans
 *     couper « À l'affiche » ; compte à rebours, réponse révélée toute seule, question suivante ;
 *     un clic répond tout de suite et tient la série ; le bandeau en direct (vérifications) le garde.
 *
 * Les données sont posées en base : une cartographie réelle prendrait des minutes d'agent. */

const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, navigateurDispo, lancerNavigateur, MSG_NAVIGATEUR } = require('./helpers/app');
const seed = require('./helpers/stats-seed');

const { dispo } = navigateurDispo();
const J = 86400000;
const ilYa = (ms) => new Date(Date.now() - ms).toISOString();

// Une carte des workflows comme le cartographe la rend, preuves déjà rouvertes (`ok`).
function carte() {
  const p = (fichier, ligne, symbole, ok = true) => ({ projet: 'grp/alpha', fichier, ligne, symbole, ok });
  return {
    workflows: [
      {
        id: 'commande', nom: 'Passer une commande',
        etapes: [
          { id: 'e1', titre: 'Panier validé', type: 'action', regles: ['Un panier vide est refusé.'], preuves: [p('src/panier.js', 3, 'validerPanier')] },
          { id: 'e2', titre: 'Stock réservé', type: 'donnees', regles: ['La réservation expire au bout de 15 minutes.'], preuves: [p('src/stock.js', 2, 'reserverStock')] },
          // Une étape dont la preuve n'a PAS été retrouvée : elle ne doit jamais être la réponse.
          { id: 'e3', titre: 'Étape fantôme', type: 'action', regles: ['Règle sans preuve.'], preuves: [p('src/inexistant.js', 9, 'fantome', false)] },
          { id: 'e4', titre: 'Paiement accepté', type: 'forge', preuves: [p('src/paiement.js', 4, 'encaisser')] },
          { id: 'e5', titre: 'Commande confirmée', type: 'fin', preuves: [] },
          { id: 'e6', titre: 'Paiement refusé', type: 'fin', preuves: [] },
        ],
        transitions: [
          { de: 'e1', vers: 'e2' }, { de: 'e2', vers: 'e3' }, { de: 'e3', vers: 'e4' },
          { de: 'e4', vers: 'e5', libelle: 'accepté' }, { de: 'e4', vers: 'e6', libelle: 'refusé' },
        ],
        issues: [{ etape: 'e5', nature: 'succes' }],
      },
      {
        id: 'remboursement', nom: 'Rembourser un client',
        etapes: [
          { id: 'e1', titre: 'Demande reçue', type: 'action', regles: ['Sous trente jours seulement.'], preuves: [p('src/sav.js', 1, 'recevoirDemande')] },
          { id: 'e2', titre: 'Avoir émis', type: 'donnees', preuves: [p('src/sav.js', 5, 'emettreAvoir')] },
          { id: 'e3', titre: 'Client prévenu', type: 'notification', preuves: [p('src/sav.js', 8, 'prevenir')] },
          { id: 'e3b', titre: 'Lien piégé', type: 'action', preuves: [p('src/lien.js', 1, 'reserverStock')] },
          { id: 'e4', titre: 'Dossier clos', type: 'fin', preuves: [] },
        ],
        transitions: [{ de: 'e1', vers: 'e2' }, { de: 'e2', vers: 'e3' }, { de: 'e3', vers: 'e4' }],
      },
    ],
  };
}

const PAGE_DOC = ['# Carte des services', '', '```mermaid', 'flowchart LR',
  '  front[grp/beta] -->|REST| api[grp/alpha]',
  '  api -- événement --> notif[grp/gamma]',
  '  api --> base[(PostgreSQL)]', '```', '', '- grp/gamma → grp/beta (webhook)'].join('\n');

describe('Live — le mini-jeu des dépôts', () => {
  let app; let db; let ids; let questions;

  before(async () => {
    app = await startApp();
    await app.configure();
    ({ db } = app);
    ids = await seed.creerDepots(app, ['grp/alpha', 'grp/beta', 'grp/gamma']);
    const now = new Date().toISOString();

    // L'agent de domaine et sa version en service, avec sa carte.
    const agent = db.prepare(`INSERT INTO agent (name, kind, scope_kind, knowledge_prompt, created_at, updated_at)
      VALUES ('Commandes', 'explore', 'repos', 'les commandes', ?, ?)`).run(now, now).lastInsertRowid;
    db.prepare(`INSERT INTO agent_knowledge (agent_id, version, md_path, status, created_at, activated_at, workflows_json)
      VALUES (?, 1, '/dev/null', 'active', ?, ?, ?)`).run(agent, now, now, JSON.stringify(carte()));

    // Le clone de grp/alpha : l'extrait de « Où vit ce code ? » vient de là.
    const git = require('../src/git/git');
    const { getConfig } = require('../src/data/config');
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(ids['grp/alpha']);
    const dir = git.cloneDirFor(getConfig(), repo);
    const ecrire = (f, lignes) => { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), lignes.join('\n')); };
    ecrire('src/panier.js', ['// panier', '', 'function validerPanier(p) {', '  if (!p.lignes.length) throw new Error("vide");', '}']);
    ecrire('src/stock.js', ['// stock', 'function reserverStock() {}']);
    ecrire('src/paiement.js', ['// paiement', '', '', 'async function encaisser() {}']);
    // Un lien symbolique du dépôt vers un fichier HORS du clone : jamais lu ni montré.
    fs.writeFileSync(path.join(app.dataDir, 'secret.txt'), 'function reserverStock() { SECRET }\n'.repeat(3));
    fs.symlinkSync(path.join(app.dataDir, 'secret.txt'), path.join(dir, 'src/lien.js'));
    ecrire('src/sav.js', ['function recevoirDemande() {}', '', '', '', 'function emettreAvoir() {}', '', '', 'function prevenir() {}']);

    /* Les fichiers des merge requests : sur grp/alpha, `src/stock.js` touché trois fois ces trente
       jours (le brûlant), `src/panier.js` deux fois, `README.md` une fois ; un vieux merge d'il
       y a deux mois touche `src/vieux.js` cinq fois — hors de la fenêtre. */
    const fichiers = (mrId, liste) => { for (const f of liste) db.prepare('INSERT INTO mr_files (mr_id, path) VALUES (?, ?)').run(mrId, f); };
    for (let k = 0; k < 3; k += 1) {
      const m = seed.insererMr(db, ids['grp/alpha'], 100 + k, { titre: `MR ${k}`, statut: 'to_review', cree: ilYa(J) });
      fichiers(m, k < 2 ? ['src/stock.js', 'src/panier.js'] : ['src/stock.js', 'README.md']);
    }
    for (let k = 0; k < 5; k += 1) {
      const m = seed.insererMr(db, ids['grp/alpha'], 200 + k, { titre: `Vieille ${k}`, statut: 'done', merge: ilYa(60 * J) });
      db.prepare('UPDATE mr SET updated_at = ? WHERE id = ?').run(ilYa(60 * J), m);
      fichiers(m, ['src/vieux.js']);
    }
    const b = seed.insererMr(db, ids['grp/beta'], 300, { titre: 'Front', statut: 'to_review', cree: ilYa(J) });
    fichiers(b, ['web/app.tsx']);

    // La carte des services, écrite par un agent « page de notes »… et un brouillon à la main, jamais lu.
    const page = (titre, contenu) => db.prepare('INSERT INTO note_page (title, content, created_at, updated_at) VALUES (?,?,?,?)').run(titre, contenu, now, now).lastInsertRowid;
    const racine = page('Documentaliste — sortie d’agent', PAGE_DOC);
    db.prepare(`INSERT INTO agent (name, kind, scope_kind, output_kind, output_ref, created_at, updated_at)
      VALUES ('Doc test', 'explore', 'all_repos', 'note_page', ?, ?, ?)`).run(String(racine), now, now);
    page('Brouillon perso', '- grp/alpha → secret-interne (REST)');
  });

  after(async () => { if (app) await app.stop(); });

  test("l'API rend les six familles, chaque bonne réponse étant un fait", async () => {
    const r = await app.api('GET', '/api/live/jeux');
    assert.equal(r.status, 200);
    ({ questions } = r.body);
    assert.equal(r.body.cartes, 1);
    const types = new Set(questions.map((q) => q.type));
    for (const t of ['etape', 'code', 'regle', 'ordre', 'brulant', 'appel']) assert.ok(types.has(t), `famille ${t} absente`);

    const wf = carte().workflows;
    const etapes = wf.flatMap((w) => w.etapes);
    const prouvee = (titre) => etapes.find((e) => e.titre === titre).preuves.some((p) => p.ok);
    for (const q of questions) {
      assert.ok(q.bonne >= 0 && q.bonne < q.options.length, `${q.type} : index de la bonne réponse`);
      assert.equal(new Set(q.options.map(String)).size, q.options.length, `${q.type} : options distinctes`);
      if (q.type === 'etape') {
        assert.ok(prouvee(q.options[q.bonne]), 'l’étape cachée est prouvée');
        assert.equal(q.chemin.filter((x) => x == null).length, 1, 'une seule case cachée');
      }
      if (q.type === 'regle') {
        const w = wf.find((x) => x.nom === q.options[q.bonne]);
        assert.ok(w.etapes.some((e) => (e.regles || []).includes(q.regle) && prouvee(e.titre)));
      }
      if (q.type === 'code') {
        assert.match(q.options[q.bonne], new RegExp(`^grp/alpha · ${q.preuve.fichier.replace('.', '\\.')}$`));
        if (q.preuve.fichier === 'src/lien.js') assert.equal(q.extrait, null, 'le lien piégé : symbole seul');
        else {
          assert.ok(q.extrait, 'extrait lu dans le clone');
          assert.ok(q.extrait.join('\n').includes(q.symbole), 'le symbole est dans l’extrait');
        }
      }
      if (q.type === 'ordre') {
        const w = wf.find((x) => x.nom === q.workflow);
        const titres = w.etapes.map((e) => e.titre);
        const dansLOrdre = q.ordre.map((i) => q.etapes[i]).map((t) => titres.indexOf(t));
        assert.deepEqual(dansLOrdre, [...dansLOrdre].sort((a, b2) => a - b2), 'le bon ordre suit le chemin');
        assert.deepEqual(q.options[q.bonne], q.ordre);
      }
      if (q.type === 'brulant') {
        assert.equal(q.projet, 'grp/alpha');
        assert.equal(q.options[q.bonne], 'src/stock.js');
        assert.equal(q.compte[q.bonne], 3);
        assert.ok(!q.options.includes('src/vieux.js'), 'hors des trente jours');
      }
      if (q.type === 'appel') {
        const vraies = [['grp/beta', 'grp/alpha'], ['grp/alpha', 'grp/gamma'], ['grp/alpha', 'PostgreSQL'], ['grp/gamma', 'grp/beta']];
        const existe = vraies.some(([a, b]) => a === q.de && b === q.vers);
        assert.equal(q.bonne, existe ? 0 : 1, `${q.de} → ${q.vers}`);
        assert.ok(![q.de, q.vers].includes('secret-interne'), 'un brouillon de notes n’est jamais lu');
      }
    }
    assert.ok(!JSON.stringify(r.body).includes('SECRET'), 'un lien symbolique hors du clone n’est jamais lu');
    assert.ok(!JSON.stringify(r.body).includes('Étape fantôme') || questions.every((q) => q.type !== 'etape' || q.options[q.bonne] !== 'Étape fantôme'));
  });

  test('le générateur, sur cent donnes : jamais de réponse sans preuve, jamais deux bonnes réponses', () => {
    const gen = require('../src/jobs/live-questions');
    const wf = require('../src/agent/workflows');
    const cartes = [{ agent: 'A', workflows: wf.normaliser(carte()) }];
    for (const w of cartes[0].workflows) for (const e of w.etapes) for (const p of e.preuves) p.ok = p.fichier !== 'src/inexistant.js';
    // Une égalité en tête : `a.js` et `b.js` touchés trois fois chacun.
    const recents = [{ projet: 'x', path: 'a.js', mrs: 3 }, { projet: 'x', path: 'b.js', mrs: 3 }, { projet: 'x', path: 'c.js', mrs: 1 }, { projet: 'x', path: 'd.js', mrs: 2 }];
    let graine = 7;
    const rnd = () => { graine = (graine * 1103515245 + 12345) % 2147483648; return graine / 2147483648; };
    for (let k = 0; k < 100; k += 1) {
      for (const q of gen.construire({ cartes, recents, appels: gen.appelsDe(PAGE_DOC), rnd })) {
        if (q.type === 'etape' || q.type === 'regle') assert.notEqual(q.etape || q.options[q.bonne], 'Étape fantôme');
        if (q.type === 'code') assert.notEqual(q.preuve.fichier, 'src/inexistant.js');
        if (q.type === 'brulant') {
          const tete = q.options.filter((o) => ['a.js', 'b.js'].includes(o));
          assert.equal(tete.length, 1, 'une seule des deux ex æquo parmi les options');
          assert.equal(q.options[q.bonne], tete[0]);
        }
      }
    }
    // Le parseur : libellés Mermaid, flèche étiquetée des deux écritures, liste à puces.
    assert.deepEqual(gen.appelsDe(PAGE_DOC), [
      { de: 'grp/beta', vers: 'grp/alpha', moyen: 'REST' },
      { de: 'grp/alpha', vers: 'grp/gamma', moyen: 'événement' },
      { de: 'grp/alpha', vers: 'PostgreSQL', moyen: '' },
      { de: 'grp/gamma', vers: 'grp/beta', moyen: 'webhook' },
    ]);
    // Un mot du vocabulaire courant ne désigne aucun fichier ; un nom composé ou un mot long, si.
    assert.deepEqual(['pending', 'status', 'handler', 'data', 'items'].filter(gen.parlant), []);
    assert.deepEqual(['encaisser', 'validerPanier', 'calculer_remise', 'Stock.reserver', 'createPool'].filter(gen.parlant),
      ['encaisser', 'validerPanier', 'calculer_remise', 'Stock.reserver', 'createPool']);
    // Un symbole creux ne fait pas une question « où vit ce code ».
    const creux = [{ agent: 'A', workflows: [{ nom: 'W', etapes: [{ id: 'e1', titre: 'T', regles: [], preuves: [{ projet: 'p', fichier: 'f.js', ligne: 1, symbole: 'module.exports', ok: true }] }], transitions: [] }] }];
    assert.equal(gen.construire({ cartes: creux, fichiers: [{ projet: 'p', path: 'g.js', mrs: 1 }], rnd }).filter((q) => q.type === 'code').length, 0);
  });

  describe("à l'écran", { skip: !dispo && MSG_NAVIGATEUR }, () => {
    let navigateur; let page;
    before(async () => {
      navigateur = await lancerNavigateur();
      // 1000 px de haut : le bandeau garde ses tailles de texte (le format compact a son propre test, plus bas).
      page = await navigateur.newPage({ viewport: { width: 1500, height: 1000 }, reducedMotion: 'reduce' });
      await page.goto(`${app.base}/#/live`);
      await page.waitForFunction(() => typeof liveJeu !== 'undefined' && liveJeu.questions.length > 0);
      await page.evaluate(() => localStorage.removeItem(LIVE_JEU_SERIE));
    });
    after(async () => { if (navigateur) await navigateur.close(); });

    test("le quiz occupe la moitié droite du bandeau, se révèle seul et enchaîne", async () => {
      // Dès l'ouverture, sans attendre : la moitié droite du bandeau, à côté du replay.
      await page.locator('#liveJeuCorps .live-jeu[data-phase="question"]').waitFor();
      assert.ok(await page.locator('#liveVue .live-zone-bandeau.a-jeu').isVisible());
      assert.ok(await page.locator('#liveReplay').isVisible(), 'le replay reste là');
      assert.ok(await page.locator('#liveAffiche').isVisible(), 'À l’affiche n’est pas coupée');
      const replay = await page.locator('#liveReplay').boundingBox();
      const jeu = await page.locator('#liveJeu').boundingBox();
      assert.ok(jeu.x >= replay.x + replay.width - 1, 'le quiz à droite du replay');
      assert.match(await page.locator('#liveJeuCorps .live-jeu-chrono b').textContent(), /^\d+$/);
      // Personne ne clique : le temps écoulé, la réponse se montre d'elle-même, seule avec sa preuve.
      const tour = await page.evaluate(() => liveJeu.tour);
      await page.evaluate(() => { liveJeu.debut -= LIVE_JEU_QUESTION_S; });
      await page.locator('#liveJeuCorps .live-jeu[data-phase="reponse"]').waitFor();
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-option.is-bonne').count(), 1);
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-option:visible').count(), 1, 'les autres options s’effacent');
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-verdict').textContent(), 'La réponse');
      // Puis la question suivante, sans pause.
      await page.evaluate(() => { liveJeu.debut -= LIVE_JEU_REPONSE_S; });
      await page.waitForFunction((n) => liveJeu.tour > n && liveJeu.phase === 'question', tour);
      await page.locator('#liveJeuCorps .live-jeu[data-phase="question"]').waitFor();
    });

    test('un clic répond tout de suite, la série se tient dans ce navigateur', async () => {
      const lancer = (type) => page.evaluate((t) => liveJeuLancer(liveEtat.tic, liveJeu.questions.find((q) => q.type === t && (t !== 'code' || q.extrait))), type);
      await lancer('brulant');
      const bonne = await page.evaluate(() => liveJeu.q.bonne);
      await page.locator(`#liveJeuCorps [data-jeu-option="${bonne}"]`).click();
      await page.locator('#liveJeuCorps .live-jeu-reponse.is-right').waitFor();
      assert.match(await page.locator('#liveJeuCorps .live-jeu-option.is-bonne').textContent(), /src\/stock\.js — 3 MR/);
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-serie').textContent(), 'Série : 1');

      // L'étape manquante, ratée exprès : la bonne case se remplit, la série retombe.
      await lancer('etape');
      const q = await page.evaluate(() => liveJeu.q);
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-etape.is-trou').textContent(), '?');
      await page.locator(`#liveJeuCorps [data-jeu-option="${(q.bonne + 1) % q.options.length}"]`).click();
      await page.locator('#liveJeuCorps .live-jeu-reponse.is-wrong').waitFor();
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-etape.is-revele').textContent(), q.options[q.bonne]);
      assert.match(await page.locator('#liveJeuCorps .live-jeu-source').textContent(), /grp\/alpha · src\/\w+\.js:\d+/);
      assert.equal(await page.locator('#liveJeuCorps .live-jeu-serie').count(), 0);

      // Où vit ce code : l'extrait du clone, la ligne citée surlignée à la révélation.
      await lancer('code');
      assert.ok(await page.locator('#liveJeuCorps .live-jeu-extrait').isVisible());
      await page.evaluate(() => { liveJeu.debut -= LIVE_JEU_QUESTION_S; });
      await page.locator('#liveJeuCorps .live-jeu-extrait .is-cible').waitFor();
    });

    test('quand le bandeau passe en direct, le quiz garde sa moitié', async () => {
      // Une vérification qui tourne : le bandeau montre « Vérifications en cours ».
      db.prepare(`INSERT INTO verification (verifier_name, status, targets_json, started_at, created_at)
        VALUES ('integ', 'running', ?, ?, ?)`).run(JSON.stringify([{ repo_id: ids['grp/alpha'], mr_id: null }]), new Date().toISOString(), new Date().toISOString());
      await page.waitForFunction(() => document.querySelector('#liveVue .live-zone-bandeau').dataset.etat === 'direct', null, { timeout: 20000 });
      assert.ok(await page.locator('#liveVerifs').isVisible());
      assert.ok(await page.locator('#liveJeuCorps .live-jeu').isVisible());
    });

    test('sur un écran de 800 px de haut, chaque question tient dans le bandeau, posée comme révélée', async () => {
      const p = await navigateur.newPage({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
      await p.goto(`${app.base}/#/live`);
      await p.waitForFunction(() => typeof liveJeu !== 'undefined' && liveJeu.questions.length > 0);
      const deborde = await p.evaluate(async () => {
        const out = [];
        for (const q of liveJeu.questions) {
          for (const phase of ['question', 'reponse']) {
            liveJeuLancer(liveEtat.tic, q);
            if (phase === 'reponse') liveJeuReveler();
            await new Promise((ok) => requestAnimationFrame(() => ok()));
            const box = document.querySelector('.live-jeu-bandeau');
            if (box.scrollHeight > box.clientHeight + 1) out.push(`${q.type}/${phase} ${box.scrollHeight} > ${box.clientHeight}`);
          }
        }
        return { n: liveJeu.questions.length, out };
      });
      assert.ok(deborde.n >= 5, `des questions de plusieurs familles : ${deborde.n}`);
      assert.deepEqual(deborde.out, []);
      // Le format compact : le titre général s'efface, la famille de la question le remplace.
      assert.ok(!(await p.locator('#liveJeuTitre').isVisible()));
      await p.close();
    });
  });
});
