'use strict';
/* LA CARTE DES WORKFLOWS d'un agent de domaine.
 *
 * Le cartographe la rend dans un bloc `<<<WORKFLOWS>>>` ; ce qu'on prouve ici, c'est que le CODE
 * ne lui fait confiance pour rien : le JSON est borné et nettoyé, chaque preuve `fichier:ligne`
 * est rouverte sous le clone (un symbole inventé ne passe pas, un `..` non plus), la carte
 * voyage avec sa version — création, mise à jour en attente, édition à la main, dépôt partagé —
 * et la consigne ne la demande que si on la veut. Sur un vrai dépôt git temporaire. */

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentwf-'));
process.env.MERGERIE_DATA_DIR = path.join(tmp, 'data');
process.env.MERGERIE_CLAUDE_HOME = path.join(tmp, 'home');

// eslint-disable-next-line import/order
const db = require('../src/db');
// eslint-disable-next-line import/order
const workflows = require('../src/agent/workflows');
// eslint-disable-next-line import/order
const agentknowledge = require('../src/agent/knowledge');
// eslint-disable-next-line import/order
const agentprofile = require('../src/agent/profile');
// eslint-disable-next-line import/order
const protocol = require('../src/agent/protocol');
// eslint-disable-next-line import/order
const registre = require('../src/data/store-registry');
// eslint-disable-next-line import/order
const { updateConfig } = require('../src/data/config');

after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@e', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@e',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
};
const git = (cwd, args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' });

let repoId; let cloneDir;
before(() => {
  const clones = path.join(tmp, 'clones');
  updateConfig({ clone_path: clones });
  repoId = db.prepare("INSERT INTO repo (project, url, enabled, forge) VALUES ('grp/api','https://x/a.git',1,'gitlab')").run().lastInsertRowid;
  cloneDir = path.join(clones, 'grp__api');
  fs.mkdirSync(path.join(cloneDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cloneDir, 'src/notify.js'),
    ['// notify', 'function push(kind, payload) {', '  bus.emit(kind, payload);', '}', 'module.exports = { push };', ''].join('\n'));
  git(cloneDir, ['init', '--initial-branch=main', '.']);
  git(cloneDir, ['add', '-A']);
  git(cloneDir, ['commit', '-m', 'init']);
});

const preuve = (fichier, ligne, symbole, projet = 'grp/api') => ({ projet, fichier, ligne, symbole });
const CARTE = {
  workflows: [{
    id: 'emettre', nom: 'Émettre une notification', but: 'Prévenir.', declencheur: 'Fin d’un traitement.', resultat: 'Reçue.',
    etapes: [
      { id: 'e1', titre: 'Pousser', type: 'action', explication: 'On pousse.', regles: ['quatre types'], preuves: [preuve('src/notify.js', 2, 'push')] },
      { id: 'e2', titre: 'Canal ?', type: 'decision', preuves: [preuve('src/notify.js', 3, 'bus.emit')] },
      { id: 'e3', titre: 'Envoyée', type: 'fin', preuves: [preuve('src/notify.js', 3, 'symboleInventeIci')] },
      { id: 'e4', titre: 'Ignorée', type: 'fin', preuves: [preuve('../../etc/passwd', 1, 'root')] },
    ],
    transitions: [
      { de: 'e1', vers: 'e2', libelle: '' }, { de: 'e2', vers: 'e3', libelle: 'actif', async: true },
      { de: 'e2', vers: 'e4', libelle: 'coupé' }, { de: 'e2', vers: 'e99', libelle: 'vers rien' },
    ],
    issues: [{ etape: 'e3', nature: 'succes' }, { etape: 'e4', nature: 'inconnue' }],
    liens: [{ vers: 'afficher', libelle: 'alimente' }, { vers: 'fantome', libelle: 'x' }],
  }, {
    id: 'afficher', nom: 'Afficher', etapes: [{ id: 'e1', titre: 'Toast', type: 'bizarre', preuves: [preuve('src/notify.js', 999, 'push')] }],
  }, { id: 'vide', nom: 'Sans étape', etapes: [] }],
};

describe('workflows : normaliser ce que l’agent a rendu', () => {
  test('un bloc enveloppé d’une clôture Markdown se lit ; un JSON cassé rend null, pas une exception', () => {
    assert.ok(workflows.lire(`\`\`\`json\n${JSON.stringify(CARTE)}\n\`\`\``));
    assert.equal(workflows.lire('{ pas du json'), null);
    assert.equal(workflows.lire(''), null);
  });

  test('transitions vers rien, issues inconnues, liens fantômes et workflows vides disparaissent', () => {
    const l = workflows.normaliser(CARTE);
    assert.deepEqual(l.map((w) => w.id), ['emettre', 'afficher'], 'un workflow sans étape ne se dessine pas');
    const w = l[0];
    assert.deepEqual(w.transitions.map((t) => t.vers), ['e2', 'e3', 'e4']);
    assert.equal(w.transitions[1].async, true);
    assert.deepEqual(w.issues, [{ etape: 'e3', nature: 'succes' }]);
    assert.deepEqual(w.liens, [{ vers: 'afficher', libelle: 'alimente' }]);
    assert.equal(l[1].etapes[0].type, 'action', 'un type inconnu redevient une étape');
  });

  test('les tailles sont bornées : un agent bavard ne fait pas exploser la carte', () => {
    const long = 'x'.repeat(5000);
    const l = workflows.normaliser({ workflows: Array.from({ length: 40 }, (_, i) => ({
      id: `w${i}`, nom: long, but: long,
      etapes: Array.from({ length: 30 }, (__, j) => ({ id: `e${j}`, titre: long, regles: Array(20).fill(long), preuves: Array(9).fill(preuve('a', 1, 'b')) })),
    })) });
    assert.equal(l.length, workflows.MAX.workflows);
    assert.equal(l[0].etapes.length, workflows.MAX.etapes);
    assert.equal(l[0].etapes[0].regles.length, workflows.MAX.regles);
    assert.equal(l[0].etapes[0].preuves.length, workflows.MAX.preuves);
    assert.ok(l[0].nom.length <= 80 && l[0].but.length <= workflows.MAX.texte);
  });

  test('une carte rangée (dépôt partagé) est relue avec les mêmes listes blanches', () => {
    const piege = JSON.stringify({ workflows: [{ id: 'a', etapes: [
      { id: 'e1', type: 'fin" onmouseover="x', preuves: [{ fichier: 'a.js', ligne: 1, ok: true }] },
    ], issues: [{ etape: 'e1', nature: '"><script>' }] }] });
    const c = workflows.relire(piege);
    assert.equal(c.workflows[0].etapes[0].type, 'action');
    assert.deepEqual(c.workflows[0].issues, []);
    assert.equal(c.workflows[0].etapes[0].preuves[0].ok, true, 'le contrôle fait au poste d’origine est gardé');
    assert.equal(workflows.relire('{ cassé'), null);
  });

  test('deux workflows au même identifiant restent deux', () => {
    const l = workflows.normaliser({ workflows: [{ id: 'a', etapes: [{ id: 'e1' }] }, { id: 'a', etapes: [{ id: 'e1' }] }] });
    assert.equal(new Set(l.map((w) => w.id)).size, 2);
  });
});

describe('workflows : rouvrir chaque preuve sous le clone', () => {
  test('ligne et symbole retrouvés → ok ; symbole inventé, ligne hors fichier, `..` → non', () => {
    const l = workflows.verifierPreuves(workflows.normaliser(CARTE), new Map([['grp/api', cloneDir]]));
    const ok = (wi, ei) => l[wi].etapes[ei].preuves[0].ok;
    assert.equal(ok(0, 0), true, 'push, ligne 2');
    assert.equal(ok(0, 1), true, 'bus.emit, ligne 3');
    assert.equal(ok(0, 2), false, 'un symbole inventé ne passe pas');
    assert.equal(ok(0, 3), false, 'un chemin qui sort du dépôt ne passe pas');
    assert.equal(ok(1, 0), false, 'une ligne au-delà du fichier ne passe pas');
    const s = workflows.stats(l);
    assert.deepEqual(s, { workflows: 2, etapes: 5, preuves: 5, preuves_ok: 2, sans_preuve: 3 });
  });

  test('une fin sans preuve citée n’est pas suspecte ; une étape sans preuve, si', () => {
    const l = workflows.normaliser({ workflows: [{ id: 'a', etapes: [{ id: 'e1', type: 'action' }, { id: 'e2', type: 'fin' }] }] });
    assert.equal(workflows.stats(l).sans_preuve, 1);
  });

  test('sans projet nommé, un seul dépôt : la preuve lui est rattachée', () => {
    const l = workflows.verifierPreuves(workflows.normaliser({ workflows: [{ id: 'a', etapes: [{ id: 'e1', preuves: [preuve('src/notify.js', 5, 'module.exports', '')] }] }] }),
      new Map([['grp/api', cloneDir]]));
    assert.equal(l[0].etapes[0].preuves[0].ok, true);
    assert.equal(l[0].etapes[0].preuves[0].projet, 'grp/api');
  });

  test('un projet qui n’est pas un dépôt du run ne prouve rien', () => {
    const l = workflows.verifierPreuves(workflows.normaliser({ workflows: [{ id: 'a', etapes: [{ id: 'e1', preuves: [preuve('src/notify.js', 2, 'push', 'grp/autre')] }] }] }),
      new Map([['grp/api', cloneDir], ['grp/front', tmp]]));
    assert.equal(l[0].etapes[0].preuves[0].ok, false);
  });
});

function poserTask(agent, prompt, agentIdSur = null) {
  const now = new Date().toISOString();
  const id = db.prepare(`INSERT INTO task (repo_id, kind, prompt, agent_question, branch, base_branch, status, agent_id, agent_name, created_at, updated_at)
    VALUES (?, 'explore', ?, ?, '', NULL, 'done', ?, ?, ?, ?)`)
    .run(repoId, `Sujet :\n\n${prompt}`, prompt, agentIdSur || agent.id, agent.name, now, now).lastInsertRowid;
  return db.prepare('SELECT * FROM task WHERE id = ?').get(id);
}
const sortie = (nonce, carte = CARTE) => [
  `<<<AGENT ${nonce}`, 'name: Notifications', 'repo: grp/api | émet', 'path: grp/api | src/notify.js', `AGENT ${nonce}>>>`,
  '', '# Les notifications', '## Périmètre', 'L’émission.', '## Notes de l’équipe', '',
  `<<<WORKFLOWS ${nonce}`, JSON.stringify(carte), `WORKFLOWS ${nonce}>>>`,
].join('\n');

describe('workflows : la carte voyage avec la version de connaissance', () => {
  let agentId;

  test('la consigne ne DEMANDE la carte que si on la veut', () => {
    agentprofile.seedBuiltins();
    const carto = agentprofile.parCle('cartographer');
    const sans = agentprofile.materialize(carto, { question: 'x', repoIds: [repoId] }).prompt;
    const avec = agentprofile.materialize(carto, { question: 'x', repoIds: [repoId], workflows: true }).prompt;
    assert.ok(!sans.includes('<<<WORKFLOWS'), 'une cartographie simple ne paie pas la carte');
    assert.ok(avec.includes(`<<<WORKFLOWS ${protocol.nonceAgentRun(carto.id)}`), 'au nonce du cartographe');
    assert.match(avec, /CONTRE-VÉRIFICATION|CROSS-CHECK/);
  });

  test('créer : la carte est rangée, ses preuves contrôlées, et son JSON reste hors du document', async () => {
    const carto = agentprofile.parCle('cartographer');
    const journal = [];
    const r = await agentknowledge.ingest(poserTask(carto, 'les notifications'), carto, sortie(protocol.nonceAgentRun(carto.id)), (m) => journal.push(m));
    agentId = r.agent_id;
    const v = agentknowledge.versionDe(agentId, r.version);
    assert.equal(v.carte.workflows.length, 2);
    assert.equal(v.carte.stats.preuves_ok, 2);
    assert.deepEqual(v.workflows, v.carte.stats, 'la liste des versions dit combien de workflows');
    assert.ok(!v.content.includes('WORKFLOWS') && !v.content.includes('"etapes"'), 'le JSON ne part pas dans le prompt des runs');
    assert.ok(journal.some((m) => /2 workflows/.test(m)), journal.join('\n'));
  });

  test('un bloc au mauvais nonce n’est pas une carte', async () => {
    const carto = agentprofile.parCle('cartographer');
    const texte = sortie(protocol.nonceAgentRun(carto.id)).replace(/<<<WORKFLOWS \S+/, '<<<WORKFLOWS faux').replace(/WORKFLOWS \S+>>>/, 'WORKFLOWS faux>>>');
    const r = await agentknowledge.ingest(poserTask(carto, 'les notifications', agentId), carto, texte, () => {});
    assert.equal(agentknowledge.versionDe(agentId, r.version).carte, null);
  });

  test('un bloc illisible garde la connaissance, sans carte, et le journal le dit', async () => {
    const carto = agentprofile.parCle('cartographer');
    const n = protocol.nonceAgentRun(carto.id);
    const journal = [];
    const texte = sortie(n).replace(JSON.stringify(CARTE), '{ cassé');
    const r = await agentknowledge.ingest(poserTask(carto, 'les notifications', agentId), carto, texte, (m) => journal.push(m));
    assert.equal(r.status, 'pending');
    assert.equal(agentknowledge.versionDe(agentId, r.version).carte, null);
    assert.ok(journal.some((m) => /illisible|unreadable/i.test(m)), journal.join('\n'));
  });

  test('une mise à jour en attente porte sa carte et le dit dans son résumé', async () => {
    const carto = agentprofile.parCle('cartographer');
    const r = await agentknowledge.ingest(poserTask(carto, 'les notifications', agentId), carto, sortie(protocol.nonceAgentRun(carto.id)), () => {});
    const v = agentknowledge.versionDe(agentId, r.version);
    assert.equal(v.status, 'pending');
    assert.equal(v.carte.workflows.length, 2);
    assert.match(v.diff_summary, /2 workflows/);
  });

  test('corriger le texte à la main garde la carte de la version en service', () => {
    const a = agentprofile.lire(agentId);
    const r = agentknowledge.editer(a, '# À la main\n');
    assert.equal(agentknowledge.versionDe(agentId, r.version).carte.workflows.length, 2);
  });

  test('la carte part dans le dépôt partagé avec sa version, et en revient', () => {
    const entree = registre.REGISTRE.find((x) => x.table === 'agent_knowledge');
    const ligne = db.prepare("SELECT * FROM agent_knowledge WHERE agent_id = ? AND status = 'active'").get(agentId);
    const ctx = { slug: () => 'notifications', lireDisque: () => '', uid: () => null };
    const doc = entree.toFile(ligne, ctx);
    assert.equal(doc.workflows_json, ligne.workflows_json);
    const retour = entree.fromFile(doc, {
      idParSlug: () => agentId, sequence: () => -1, ecrireDisque: () => path.join(tmp, 'k.md'), id: () => null,
    });
    assert.equal(retour.workflows_json, ligne.workflows_json);
  });
});

/* LA VUE D'ENSEMBLE : les composants que le cartographe nomme, chacun avec sa preuve, et ce
   qu'on déduit du chemin des fichiers quand il n'en nomme pas — y compris pour une carte rangée
   d'avant les composants, qui doit montrer quelque chose quand même. */
describe('workflows : les composants de la vue d’ensemble', () => {
  const COMP = (extra = {}) => ({
    workflows: [{
      id: 'emettre', nom: 'Émettre',
      etapes: [
        { id: 'e1', titre: 'Pousser', composant: 'emetteur', preuves: [preuve('src/notify.js', 2, 'push')] },
        { id: 'e2', titre: 'Router', composant: 'fantome', preuves: [preuve('src/jobs/route.js', 4, 'route')] },
        { id: 'e3', titre: 'Reçue', type: 'fin', preuves: [] },
      ],
      transitions: [{ de: 'e1', vers: 'e2', async: true }, { de: 'e2', vers: 'e3' }],
    }],
    composants: [
      { id: 'emetteur', nom: 'Émetteur', couche: 'async', role: 'Pousse.', preuve: preuve('src/notify.js', 3, 'bus.emit') },
      { id: 'bizarre', nom: 'Couche inconnue', couche: 'nuage', preuve: 'src/notify.js:5' },
      { id: 'sans-preuve', nom: 'Sans preuve', couche: 'api' },
      { id: 'invente', nom: 'Inventé', couche: 'donnees', preuve: preuve('src/notify.js', 2, 'symboleInventeIci') },
      { id: 'auto-x', nom: 'Rangé déduit', couche: 'autre', derive: true, preuve: preuve('a.js', 1, '') },
    ],
    ...extra,
  });

  test('bornés et validés : couche inconnue → externe, sans preuve → absent, citation `chemin:ligne` lue, déduit rangé ignoré', () => {
    const wfs = workflows.normaliser(COMP());
    const cs = workflows.normaliserComposants(COMP(), wfs);
    assert.deepEqual(cs.map((c) => c.id), ['emetteur', 'bizarre', 'invente']);
    assert.equal(cs[1].couche, 'externe');
    assert.deepEqual([cs[1].preuve.fichier, cs[1].preuve.ligne], ['src/notify.js', 5]);
    assert.equal(wfs[0].etapes[0].composant, 'emetteur');
    assert.equal(wfs[0].etapes[1].composant, undefined, 'un composant inconnu est retiré de l’étape');
    const beaucoup = { workflows: [], composants: Array.from({ length: 60 }, (_, i) => ({ id: `c${i}`, couche: 'api', preuve: 'a.js:1' })) };
    assert.equal(workflows.normaliserComposants(beaucoup, []).length, workflows.MAX.composants);
  });

  test('la preuve d’un composant est rouverte comme celle d’une étape', () => {
    const c = workflows.construire(JSON.stringify(COMP()), new Map([['grp/api', cloneDir]]));
    const par = Object.fromEntries(c.composants.map((x) => [x.id, x]));
    assert.equal(par.emetteur.preuve.ok, true, 'bus.emit, ligne 3');
    assert.equal(par.invente.preuve.ok, false, 'un symbole inventé ne passe pas');
    assert.equal(par.bizarre.preuve.ok, true, 'ligne 5 existe, sans symbole à chercher');
  });

  test('la couche d’un fichier, par son chemin', () => {
    const cas = {
      'public/js/ecrans/jobs/liste.js': 'ecran', 'src/components/Toast.jsx': 'ecran', 'bin/cli.js': 'ecran',
      'src/app/routes/agents.js': 'api', 'src/controllers/user.ts': 'api',
      'src/jobs/live.js': 'async', 'app/workers/mail.rb': 'async', 'src/queue/x.js': 'async',
      'src/db/schema/12.js': 'donnees', 'db/migrations/001.sql': 'donnees', 'src/models/user.py': 'donnees',
      'src/forge/gitlab.js': 'externe', 'src/integrations/jira.js': 'externe',
      'src/notify.js': 'autre', 'README.md': 'autre',
    };
    for (const [f, k] of Object.entries(cas)) assert.equal(workflows.coucheDuChemin(f), k, f);
  });

  test('une étape sans composant connu en reçoit un déduit de son fichier ; une fin sans fichier hérite de celle d’avant', () => {
    const c = workflows.relire(JSON.stringify(COMP()));
    const [e1, e2, e3] = c.workflows[0].etapes;
    assert.equal(e1.composant, 'emetteur');
    const d = c.composants.find((x) => x.id === e2.composant);
    assert.ok(d && d.derive, 'composant déduit');
    assert.equal(d.couche, 'async', 'src/jobs → asynchrone');
    assert.equal(d.nom, 'src/jobs');
    assert.equal(e3.composant, e2.composant, 'la fin se passe où se passait l’étape d’où elle vient');
    assert.ok(!c.composants.some((x) => x.id === 'auto-x'), 'un déduit rangé n’est pas repris');
  });

  test('relire une carte rangée redonne les mêmes composants, sans doublon', () => {
    const une = workflows.relire(JSON.stringify(COMP()));
    const deux = workflows.relire(JSON.stringify(une));
    assert.deepEqual(deux.composants.map((x) => x.id), une.composants.map((x) => x.id));
    assert.deepEqual(deux.workflows[0].etapes.map((e) => e.composant), une.workflows[0].etapes.map((e) => e.composant));
  });

  test('une carte d’avant les composants a quand même une vue d’ensemble, toute déduite', () => {
    const c = workflows.relire(JSON.stringify(CARTE));
    assert.ok(c.composants.length >= 1);
    assert.ok(c.composants.every((x) => x.derive));
    for (const w of c.workflows) for (const e of w.etapes) assert.ok(c.composants.some((x) => x.id === e.composant), `${w.id}/${e.id}`);
    assert.deepEqual(c.stats, workflows.stats(c.workflows), 'les statistiques ne changent pas');
  });

  test('la consigne demande les composants, leur couche et leur preuve', () => {
    const carto = agentprofile.parCle('cartographer');
    const avec = agentprofile.materialize(carto, { question: 'x', repoIds: [repoId], workflows: true }).prompt;
    assert.match(avec, /COMPOSANTS|COMPONENTS/);
    assert.ok(avec.includes('"composants"') && avec.includes('ecran|api|async|donnees|externe') && avec.includes('"composant"'));
  });

  test('l’ingestion range les composants avec la carte', async () => {
    const carto = agentprofile.parCle('cartographer');
    const r = await agentknowledge.ingest(poserTask(carto, 'les composants'), carto, sortie(protocol.nonceAgentRun(carto.id), COMP()), () => {});
    const v = agentknowledge.versionDe(r.agent_id, r.version);
    assert.ok(v.carte.composants.some((x) => x.id === 'emetteur' && x.preuve.ok));
    assert.ok(v.carte.composants.some((x) => x.derive));
    const brut = JSON.parse(db.prepare('SELECT workflows_json FROM agent_knowledge WHERE agent_id = ? AND version = ?').get(r.agent_id, r.version).workflows_json);
    assert.ok(Array.isArray(brut.composants), 'rangés dans workflows_json');
  });
});
