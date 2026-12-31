'use strict';
/* LE JEU DE DÉMO SE SÈME DANS UNE LANGUE.
 *
 * `scripts/demo-seed.js` écrit du contenu en base — titres de merge requests, rapports, sessions, notes — une
 * fois : contrairement aux réponses simulées de `src/demo/`, il ne peut pas suivre la langue de l'écran. Il
 * était en français quoi qu'il arrive : une démo anglaise montrait des menus anglais autour de cartes françaises.
 * `MERGERIE_DEMO_LANG=en` (ou `mergerie demo --lang en`) le sème en anglais.
 *
 * On lit la base SEMÉE, pas le script : une phrase traduite que le semis n'écrit pas ne traduit rien.
 * Le script est lancé en processus, avec son propre MERGERIE_DATA_DIR — il efface le dossier qu'on lui donne.
 */
const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

const RACINE = path.resolve(__dirname, '..');
const ACCENTS = /[àâäçéèêëîïôöùûüÀÂÄÇÉÈÊËÎÏÔÖÙÛÜœ]/;
/* Ce qui reste français dans un semis anglais, et pourquoi : les NOMS DE STATUT Jira sont comparés par nom
   (surveillance d'un ticket : un nom traduit serait un « statut changé » à chaque bascule de langue). */
const STATUTS_JIRA = /À faire|En cours|En revue|Terminé|Bloqué|En attente de recette/g;

describe('La langue du jeu de démo', () => {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), 'mergerie-seed-lang-'));
  const bases = {};

  const semer = (nom, lang) => {
    const dir = path.join(racine, nom);
    const env = { ...process.env, MERGERIE_DATA_DIR: dir };
    delete env.MERGERIE_DEMO_LANG;
    if (lang) env.MERGERIE_DEMO_LANG = lang;
    execFileSync(process.execPath, [path.join(RACINE, 'scripts', 'demo-seed.js')], { env, stdio: 'pipe', cwd: RACINE });
    return { dir, db: new DatabaseSync(path.join(dir, 'reviewer.db'), { readOnly: true }) };
  };
  const colonne = (db, table, col) => db.prepare(`SELECT ${col} AS v FROM ${table} WHERE ${col} IS NOT NULL`).all().map((r) => String(r.v));
  const rapports = (b) => colonne(b.db, 'review_version', 'md_path').filter((p) => fs.existsSync(p)).map((p) => fs.readFileSync(p, 'utf8'));

  before(() => { bases.fr = semer('fr', null); bases.en = semer('en', 'en'); });
  after(() => {
    for (const b of Object.values(bases)) b.db.close();
    fs.rmSync(racine, { recursive: true, force: true });
  });

  test('sans rien demander, le semis est en français — et la configuration aussi', () => {
    const { db } = bases.fr;
    assert.equal(db.prepare('SELECT language FROM local_config WHERE id = 1').get().language, 'fr');
    assert.ok(colonne(db, 'mr', 'title').some((t) => ACCENTS.test(t)), 'des titres de MR français');
    assert.ok(rapports(bases.fr).some((r) => /## Note globale/.test(r)), 'le rapport garde son titre de note');
  });

  test('chaque review semée garde son diff rattaché à sa version — sans quoi il est jeté au démarrage et « Ouvrir le code » part cloner', () => {
    const { db } = bases.fr;
    const sans = db.prepare(`SELECT mr.iid FROM review JOIN mr ON mr.id = review.mr_id
      WHERE review.diff_path IS NOT NULL AND review.diff_path != '' AND review.diff_version_uid IS NULL`).all().map((r) => r.iid);
    assert.deepEqual(sans, []);
    assert.ok(db.prepare("SELECT COUNT(*) AS n FROM review WHERE diff_version_uid IS NOT NULL").get().n >= 10);
  });

  test('MERGERIE_DEMO_LANG=en : la configuration, les agents livrés et les prompts suivent', () => {
    const { db } = bases.en;
    assert.equal(db.prepare('SELECT language FROM local_config WHERE id = 1').get().language, 'en');
    const livres = db.prepare('SELECT subagents_json FROM agent WHERE builtin_key IS NOT NULL').all();
    assert.ok(livres.length >= 3, 'les agents livrés sont semés');
    assert.doesNotMatch(JSON.stringify(livres), /chercheur|explorateur/, 'leurs sous-agents portent un nom anglais');
  });

  /* LE CŒUR. La règle générale plutôt qu'une liste de phrases : plus un accent dans ce que les écrans
     montrent en premier. Les colonnes sont celles des cartes et des listes de chaque onglet. */
  test('en anglais, ce que les cartes et les listes affichent n’a plus de français', () => {
    const { db } = bases.en;
    const vues = [
      ['mr', 'title'], ['task', 'label'], ['task', 'prompt'], ['local_task', 'label'], ['local_task', 'prompt'],
      ['note_page', 'title'], ['note_page', 'content'], ['todo', 'title'], ['agent', 'name'], ['agent', 'description'],
      ['verifier', 'name'], ['workspace', 'name'], ['workspace', 'goal'], ['workspace_decision', 'title'], ['workspace_decision', 'body'], ['question', 'prompt'], ['pipeline', 'name'],
      ['comment_log', 'body'], ['mr_comment_draft', 'body'], ['question', 'questions_json'], ['feed', 'title'],
    ];
    const fautives = [];
    for (const [table, col] of vues) {
      const valeurs = colonne(db, table, col);
      assert.ok(valeurs.length, `${table}.${col} est semé`);
      for (const v of valeurs) {
        for (const ligne of v.replace(STATUTS_JIRA, '').split('\n')) if (ACCENTS.test(ligne)) fautives.push(`${table}.${col} : ${ligne.slice(0, 100)}`);
      }
    }
    assert.deepEqual(fautives, [], 'aucune ligne ne doit rester en français');
  });

  /* Le rapport est LU par du code : la note s'extrait du titre « Overall score » comme de « Note globale ». */
  test('en anglais, les rapports de review gardent une note lisible', () => {
    const lus = rapports(bases.en);
    assert.ok(lus.length >= 5, `des rapports sont écrits (${lus.length})`);
    for (const r of lus) {
      assert.match(r, /## Overall score\n\*\*\d+(\.\d+)?\/10\*\*/, r.slice(0, 80));
      assert.doesNotMatch(r, /## Note globale|## Résumé|## Points relevés/);
    }
    const notes = bases.en.db.prepare('SELECT COUNT(*) c FROM review_version WHERE note_value IS NOT NULL').get().c;
    assert.equal(notes, bases.fr.db.prepare('SELECT COUNT(*) c FROM review_version WHERE note_value IS NOT NULL').get().c, 'autant de notes dans les deux langues');
  });

  /* Les deux semis ont la MÊME forme : traduire ne doit ni ajouter ni perdre une ligne (une requête qui
     cherche un libellé par son nom français ne trouverait plus rien en anglais, sans erreur). */
  test('les deux langues sèment exactement les mêmes lignes', () => {
    const compter = (db) => Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      .map(({ name }) => [name, db.prepare(`SELECT COUNT(*) c FROM "${name}"`).get().c]));
    assert.deepEqual(compter(bases.en.db), compter(bases.fr.db));
    // Les liens posés par recherche de libellé : le plan rattaché à son chantier, l'agent du chantier.
    for (const b of [bases.fr, bases.en]) {
      const non = (sql) => b.db.prepare(sql).get().c;
      assert.ok(non('SELECT COUNT(*) c FROM workspace_ticket') > 0);
      // L'épreuve du vérificateur : la même épreuve « 3 sur 4 », une refusée, une ligne écartée, dans les deux langues.
      assert.equal(non("SELECT COUNT(*) c FROM verifier_probe WHERE status = 'done'"), 1);
      assert.equal(non("SELECT COUNT(*) c FROM verifier_probe_item WHERE outcome = 'detected'"), 3);
      assert.equal(non("SELECT COUNT(*) c FROM verifier_probe_item WHERE outcome = 'refused' AND reason = 'fichier-test'"), 1);
      assert.equal(non('SELECT COUNT(*) c FROM verifier_probe_dismissal'), 1);
    }
    assert.notEqual(bases.fr.db.prepare('SELECT rule FROM verifier_probe_item WHERE position = 1').get().rule,
      bases.en.db.prepare('SELECT rule FROM verifier_probe_item WHERE position = 1').get().rule, 'la règle est traduite');
  });
});
