'use strict';
/* LE DÉCOR DES PIPELINES EN MODE DÉMO : trois pipelines (les modèles livrés, complétés avec les dépôts et les
   vérificateurs du décor) et un lancement dans chaque état — terminé vert, terminé avec des échecs suivis,
   arrêté sur une approbation avec une boucle à 2/3, en cours, arrêté à la main. Rien ne se déclenche en démo :
   ces lancements sont posés tels quels, et leurs passages terminés ne sont jamais réévalués. */
const donnees = require('./donnees');
const modeles = require('./modeles');
const stock = require('./stock');
const depots = require('./depots');
const { L } = require('../../demo/langue');

function semer(db, at) {
  const repos = db.prepare('SELECT * FROM repo WHERE enabled = 1 ORDER BY id LIMIT 3').all();
  const verificateurs = db.prepare("SELECT name FROM verifier WHERE kind = 'commands' ORDER BY id LIMIT 2").all().map((v) => v.name);
  if (!repos.length) return { pipelines: 0, lancements: 0 };
  const cles = repos.map((r) => depots.cleDepot(r));
  const completer = (cle) => {
    const m = modeles.lire(cle);
    for (const n of m.definition.noeuds) {
      if (n.type === 'verification') n.params.verificateurs = verificateurs.slice(0, n.cle === 'verif_tests' ? 1 : 2);
      if (n.type === 'declencheur.horaire') n.params.depots = cles.map((c) => ({ depot: c, base: 'develop', head: 'develop' }));
    }
    return donnees.creer({ name: m.nom, definition: m.definition });
  };
  const p1 = completer('ticket-mr');
  const p2 = completer('mr-review-verif');
  // Partagé avec l'équipe : la liste le dit, et l'éditeur montre la case cochée.
  donnees.partager(p2.uid, true);
  completer('release-nocturne');

  const perimetre = [{ repo_id: repos[0].id, base: 'main', head: 'feature/PROJ-1408-echeancier', head_sha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', mr_iid: 260, mr_url: null }];
  const ticket = { key: 'PROJ-1408', summary: L('Un devis renvoie trois échéances', 'A quote returns three instalments'), context: L('Un devis doit renvoyer trois échéances, la dernière soldant le reste.', 'A quote must return three instalments, the last one settling the remainder.') };
  const session = db.prepare("SELECT id FROM task WHERE kind = 'code' ORDER BY id DESC LIMIT 1").get();
  const mr = db.prepare('SELECT id FROM mr ORDER BY id DESC LIMIT 1').get();
  let n = 0;

  /* Un lancement posé : `passages` = [[cle, issue | null, { sorties, tour, statut, ref, state }]] dans l'ordre. */
  function lancement(p, { passages, joursAvant, duree = 0.02, finished = true, outcome = 'vert', stopped = false, compteurs = {}, attente = {}, entrees = {}, par = 'manual' }) {
    const debut = at(joursAvant);
    const fin = at(Math.max(0, joursAvant - duree));
    const info = db.prepare(`INSERT INTO pipeline_run (pipeline_uid, pipeline_name, definition_json, adjusted, inputs_json, triggered_by, compteurs_json, attente_json,
        started_at, finished_at, stopped_at, outcome) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`).run(p.uid, p.name, JSON.stringify(p.definition), JSON.stringify(entrees), par,
      JSON.stringify({ emprunts: {}, accordes: {}, parcours: {}, ...compteurs }), JSON.stringify({ arrivees: [], pauses: [], atoi: [], ...attente }),
      debut, finished ? fin : null, stopped ? fin : null, finished ? outcome : null);
    const runId = Number(info.lastInsertRowid);
    stock.journal(runId, null, null, L(`${p.name} — lancement de démonstration`, `${p.name} — demonstration run`));
    for (const [cle, issue, x = {}] of passages) {
      const id = stock.creerPassage({ runId, cle, tour: x.tour || 1, entrees: { perimetre }, params: {}, via: [], state: x.state === undefined ? null : x.state });
      const actif = issue == null;
      db.prepare(`UPDATE pipeline_run_node SET ref_kind = ?, ref_id = ?, issue = ?, statut = ?, outputs_json = ?, suivi = ?, started_at = ?, ended_at = ? WHERE id = ?`).run(
        x.ref ? x.ref[0] : 'demo', x.ref ? x.ref[1] : runId, issue, actif ? null : (x.statut || (issue === 'echec' ? 'echec' : 'fait')),
        actif ? null : JSON.stringify({ perimetre, ...(x.sorties || {}) }), actif ? 0 : 1, debut, actif ? null : fin, id);
      const noeud = p.definition.noeuds.find((y) => y.cle === cle);
      stock.journal(runId, cle, x.tour || 1, `${(noeud && noeud.nom) || cle}${actif ? '' : ` → ${issue}`}`);
    }
    n += 1;
    return runId;
  }
  const refSession = session ? ['task', session.id] : null;
  const refMr = mr ? ['mr', mr.id] : null;
  const depart = ['depart', 'fait', { ref: ['depart', 0], sorties: { ticket, depots: perimetre } }];
  const review = (tour, note) => ['review', 'fait', { tour, ref: refMr, sorties: { note, rapport: L(`Rapport de review — passe ${tour}`, `Review report — pass ${tour}`), bloquants: note < 8 ? 1 : 0, majeurs: 1, mineurs: 2 } }];

  // Terminé, tout vert : le chemin principal jusqu'à la notification.
  lancement(p1, {
    joursAvant: 2, entrees: { ticket: ticket.key }, compteurs: { parcours: { f1: 1, f2: 1, f3: 1, f6: 1, f10: 1, f11: 1, f16: 1, f17: 1 } },
    passages: [depart, ['codage', 'fait', { ref: refSession, sorties: { session: session ? session.id : 0, resume: L('Échéancier ajouté.', 'Payment schedule added.') } }], review(1, 8.4), ['assez', 'oui'],
      ['verif', 'vert', { sorties: { verdict: { ok: true, verdict: 'vert', casses: [] }, casses: [] } }], ['tests', 'couvert', { ref: refSession, sorties: { couvert_par: 'tests/echeancier.test.js' } }],
      ['mr_prete', 'fait', { ref: refMr }], ['jira', 'fait'], ['notifier', 'fait']],
  });
  // Terminé avec des échecs suivis : la branche cassait un vérificateur, le diagnostic a corrigé, la suite est passée.
  lancement(p1, {
    joursAvant: 1, outcome: 'avec_echecs', entrees: { ticket: 'PROJ-1409' }, compteurs: { emprunts: { f9: 1 }, parcours: { f1: 1, f2: 1, f3: 1, f6: 1, f8: 1, f9: 1, f10: 1, f11: 1 } },
    passages: [depart, ['codage', 'fait', { ref: refSession }], review(1, 8.1), ['assez', 'oui'],
      ['verif', 'branche_cassee', { sorties: { verdict: { ok: false, verdict: 'branche_cassee', casses: [{ test: 'echeancier > solde le reste' }], verificateur: verificateurs[0] || 'unitaires' }, casses: ['echeancier > solde le reste'] } }],
      ['diag', 'corrige', { ref: refSession, sorties: { cause: 'branche', preuve: L('La dernière échéance arrondissait au centime inférieur.', 'The last instalment was rounding down to the cent.') } }],
      ['verif', 'vert', { tour: 2 }], ['tests', 'couvert', { ref: refSession }], ['mr_prete', 'echec', { statut: 'echec', sorties: { raison: L('La forge a refusé : merge request verrouillée.', 'The forge refused: merge request locked.') } }]],
  });
  // « À toi » : la note est montée en deux tours de boucle (2/3), la base est rouge — une approbation attend.
  lancement(p1, {
    joursAvant: 0.2, finished: false, entrees: { ticket: 'PROJ-1410' }, compteurs: { emprunts: { f5: 2 }, parcours: { f1: 1, f2: 1, f3: 3, f4: 2, f5: 2, f6: 1, f7: 1 } },
    passages: [depart, ['codage', 'fait', { ref: refSession }], review(1, 6.8), ['assez', 'non'], ['retours', 'fait', { ref: refSession }],
      review(2, 7.6), ['assez', 'non', { tour: 2 }], ['retours', 'fait', { tour: 2, ref: refSession }], review(3, 8.4), ['assez', 'oui', { tour: 3 }],
      ['verif', 'base_cassee', { sorties: { verdict: { ok: false, verdict: 'base_cassee', casses: [{ test: 'tarifs > pays inconnu' }], verificateur: verificateurs[0] || 'unitaires' } } }],
      ['base_rouge', null, { ref: ['approbation', 0], state: { reponse: null } }]],
  });
  // En cours : une merge request vient d'arriver, sa review est faite, une flèche attend son heure.
  lancement(p2, {
    joursAvant: 0.01, finished: false, par: 'evenement', entrees: { evenement: 'mr.created' }, compteurs: { parcours: { f1: 1 } },
    attente: { pauses: [{ fleche: 'f2', passage: 0, du: new Date(Date.now() + 365 * 86400000).toISOString() }] },
    passages: [['depart', 'fait', { ref: ['depart', 0], sorties: { evenement: 'mr.created', titre: L('feat: échéancier', 'feat: payment schedule') } }], review(1, 8.2)],
  });
  // Arrêté à la main, sur une approbation.
  lancement(p1, {
    joursAvant: 3, finished: false, stopped: true, entrees: { ticket: 'PROJ-1402' }, compteurs: { parcours: { f1: 1, f2: 1, f3: 1, f6: 1, f7: 1 } },
    passages: [depart, ['codage', 'fait', { ref: refSession }], review(1, 8.0), ['assez', 'oui'], ['verif', 'base_cassee'], ['base_rouge', null, { ref: ['approbation', 0], state: { reponse: null } }]],
  });
  return { pipelines: 3, lancements: n };
}

module.exports = { semer };
