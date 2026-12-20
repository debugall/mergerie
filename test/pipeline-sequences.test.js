'use strict';
/* DES SUITES D'ACTIONS TIRÉES AU HASARD SUR LES LANCEMENTS — et des règles vérifiées après chaque pas.
 *
 * Les tests écrits à la main suivent un chemin qu'on a imaginé ; les bugs d'ordre (arrêter puis répondre,
 * passer un nœud déjà fini, relancer pendant qu'un autre attend) se cachent dans ceux qu'on n'a pas imaginés.
 * Ici, une graine choisit une suite d'actions — lancer, répondre, arrêter, reprendre, rejouer, passer,
 * relancer — sur trois formes de pipeline, et chaque pas est suivi de la vérification de règles qui doivent
 * tenir QUEL QUE SOIT l'ordre :
 *   - aucune réponse 5xx ; un refus est un 400/404/409, jamais une panne ;
 *   - un état connu ; « terminé » ⇔ une date de fin ; « à toi » a quelque chose à dire ; un lancement fini
 *     ne bouge plus (mêmes passages, mêmes issues) ;
 *   - un passage appartient à un nœud de la définition et ne prend qu'une issue que son type déclare ;
 *   - une approbation ne sort `continuer` / `refuser` que si quelqu'un l'a dit (ou l'a passée, ou qu'une relance
 *     l'a reprise telle quelle du lancement source) ;
 *   - sur les formes synchrones (approbation, condition, sortie : rien ne tourne en fond), le modèle sait
 *     d'avance ce que l'action doit rendre : arrêter un lancement fini ou arrêté → 409, reprendre un
 *     lancement qui n'est pas arrêté → 409, répondre à une approbation qui attend → son issue, tout de suite ;
 *     répondre ou passer sur un lancement arrêté → 409 (on le reprend d'abord).
 * Un échec imprime la graine et les actions jouées : `MERGERIE_SEQ_SEEDS=<graine> node --test <ce fichier>`
 * rejoue exactement la même suite. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

const GRAINES = (process.env.MERGERIE_SEQ_SEEDS || '11,23,37,41,59').split(',').map(Number).filter(Number.isFinite);
const PAS = Number(process.env.MERGERIE_SEQ_STEPS) || 35;

/* mulberry32 : un générateur déterministe, la graine suffit à rejouer. */
function generateur(graine) {
  let a = graine >>> 0;
  const suivant = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let x = a;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
  return { suivant, choisir: (l) => l[Math.floor(suivant() * l.length)], vrai: (p) => suivant() < p };
}

describe('Pipelines — suites d’actions générées, règles vérifiées à chaque pas', () => {
  let app; let repoId; let issuesDe; let formes;

  const n = (cle, type, col, params = {}, extra = {}) => ({ cle, type, nom: cle, col, lig: extra.lig || 0, params, ...extra });
  const fl = (...lignes) => lignes.map(([de, issue, vers, extra], i) => ({ id: `f${i + 1}`, de, issue, vers, ...(extra || {}) }));
  const appro = (cle, col, lig = 0) => n(cle, 'approbation', col, { texte: `On continue (${cle}) ?` }, { lig });

  before(async () => {
    app = await startApp();
    await app.api('PUT', '/api/config', { pipelines_enabled: '1' });
    await app.configure({ review_explain: '0' });
    const depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'seq-')));
    app.state.mrs['grp/seq'] = [];
    repoId = (await app.api('POST', '/api/repos', { url: depot.url, project: 'grp/seq' })).body.id;
    const types = (await app.api('GET', '/api/pipeline-node-types')).body.types;
    issuesDe = new Map(types.map((d) => [d.type, (d.issues || []).map((i) => (typeof i === 'string' ? i : i.cle))]));
    const form = [{ cle: 'depots', type: 'perimetre', libelle: 'Dépôts', obligatoire: false }];
    const creer = async (nom, noeuds, fleches) => {
      const r = await app.api('POST', '/api/pipelines', { name: nom, definition: { format: 1, formulaire: form, noeuds: [n('depart', 'declencheur.manuel', 0), ...noeuds], fleches } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.draft, false, JSON.stringify(r.body.validation));
      return r.body;
    };
    formes = [
      // Une boucle : refuser deux fois ramène à la première question, puis s'épuise.
      { sync: true, p: await creer('Seq boucle', [appro('a', 1), appro('b', 2, 1), n('note', 'sortie', 2, { variante: 'notifier', texte: 'ok {{pipeline.nom}}' })],
        fl(['depart', 'fait', 'a'], ['a', 'continuer', 'note'], ['a', 'refuser', 'b'], ['b', 'continuer', 'a', { max: 2 }])) },
      // Deux questions en parallèle, une condition sur la première réponse.
      { sync: true, p: await creer('Seq parallèle', [appro('x', 1), appro('y', 1, 1),
        n('si', 'condition', 2, { regle: { tous: [{ gauche: 'x.commentaire', op: 'est_vide' }] } }),
        n('fin', 'sortie', 3, { variante: 'notifier', texte: 'fini' })],
      fl(['depart', 'fait', 'x'], ['depart', 'fait', 'y'], ['x', 'continuer', 'si'], ['si', 'oui', 'fin'])) },
      // Une session de codage (dry-run) : ça tourne en fond, seules les règles générales s'appliquent.
      { sync: false, p: await creer('Seq codage', [n('codage', 'codage', 1, { mode: 'nouvelle', prompt: 'Ajoute un fichier', push: false, mr: 'non' }), appro('relire', 2)],
        fl(['depart', 'fait', 'codage'], ['codage', 'fait', 'relire'])) },
    ];
  });
  after(async () => { if (app) await app.stop(); });

  const lire = async (id) => app.api('GET', `/api/pipeline-runs/${id}`);

  for (const graine of GRAINES) {
    test(`graine ${graine} : ${PAS} actions tirées au hasard, aucune règle enfreinte`, async () => {
      const g = generateur(graine);
      const journal = [];
      const runs = new Map();           // id → { forme, figes: null | signature au moment où il a fini }
      const reponses = new Map();       // passage id → issue que nous avons donnée (réponse ou « passer »)
      const echouer = (msg) => assert.fail(`${msg}\n  graine ${graine} — rejouer : MERGERIE_SEQ_SEEDS=${graine} node --test test/pipeline-sequences.test.js\n  actions :\n    ${journal.join('\n    ')}`);
      const appeler = async (methode, url, corps) => {
        const r = await app.api(methode, url, corps);
        if (r.status >= 500) echouer(`${methode} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
        if (![200, 400, 404, 409].includes(r.status)) echouer(`${methode} ${url} → statut inattendu ${r.status}`);
        return r;
      };
      const signature = (v) => JSON.stringify(v.passages.map((p) => [p.id, p.issue, p.etat]));

      async function verifier() {
        for (const [id, suivi] of runs) {
          const r = await lire(id);
          if (r.status !== 200) echouer(`lancement ${id} illisible : ${r.status}`);
          const v = r.body;
          if (!['en_cours', 'a_toi', 'termine', 'arrete'].includes(v.etat)) echouer(`lancement ${id} : état inconnu ${v.etat}`);
          if (v.finished_at && v.etat !== 'termine') echouer(`lancement ${id} : fini mais « ${v.etat} »`);
          if (v.finished_at && !['vert', 'avec_echecs'].includes(v.outcome)) echouer(`lancement ${id} : issue de fin inconnue ${v.outcome}`);
          if (v.etat === 'a_toi' && !v.a_toi.length) echouer(`lancement ${id} : « à toi » sans rien à dire`);
          const cles = new Set(v.definition.noeuds.map((x) => x.cle));
          const types = new Map(v.definition.noeuds.map((x) => [x.cle, x.type]));
          const ids = new Set(v.passages.map((p) => p.id));
          for (const p of v.passages) {
            // Une relance reprend tel quel un passage vert du lancement source, réponse comprise (`moteur.reprise`).
            if (p.repris_de && reponses.has(p.repris_de)) reponses.set(p.id, reponses.get(p.repris_de));
            if (!cles.has(p.cle)) echouer(`lancement ${id} : passage ${p.id} d'un nœud absent (${p.cle})`);
            if (p.issue != null && !String(p.issue).startsWith('_') && !issuesDe.get(types.get(p.cle)).includes(p.issue)) echouer(`lancement ${id} : ${p.cle} a pris « ${p.issue} », que son type ne déclare pas`);
            if (types.get(p.cle) === 'approbation' && ['continuer', 'refuser'].includes(p.issue) && reponses.get(p.id) !== p.issue) {
              echouer(`lancement ${id} : l’approbation ${p.cle} (passage ${p.id}) a pris « ${p.issue} » sans que personne l’ait dit (${reponses.get(p.id) || 'aucune réponse'})`);
            }
          }
          for (const x of v.a_toi) if (x.passage && !ids.has(x.passage)) echouer(`lancement ${id} : « à toi » sur un passage inexistant (${x.passage})`);
          if (v.finished_at) {
            if (suivi.figes && suivi.figes !== signature(v)) echouer(`lancement ${id} : a bougé après sa fin`);
            suivi.figes = signature(v);
          }
        }
      }

      const ouverts = () => [...runs.keys()];
      const ACTIONS = {
        async lancer() {
          const forme = g.choisir(formes);
          const r = await appeler('POST', `/api/pipelines/${forme.p.uid}/runs`, { entrees: { depots: [{ repo_id: repoId, base: 'main', head: `ai/seq-${graine}-${runs.size}` }] } });
          journal.push(`lancer « ${forme.p.name} » → ${r.status}${r.body && r.body.id ? ` #${r.body.id}` : ''}`);
          if (r.status === 200) runs.set(r.body.id, { forme, figes: null });
        },
        async repondre(id, avant, sync) {
          const choix = g.choisir(['continuer', 'refuser']);
          const attente = avant.a_toi.filter((x) => x.code === 'approbation');
          const cible = attente.length && g.vrai(0.85) ? g.choisir(attente).cle : g.choisir(avant.definition.noeuds.filter((x) => x.type === 'approbation')).cle;
          const p = avant.passages.filter((x) => x.cle === cible).pop();
          const r = await appeler('POST', `/api/pipeline-runs/${id}/nodes/${cible}/answer`, { reponse: choix });
          journal.push(`#${id} répondre ${cible} « ${choix} » → ${r.status}`);
          if (r.status === 200 && p) reponses.set(p.id, choix);
          if (!sync) return;
          const attendait = attente.some((x) => x.cle === cible) && avant.etat !== 'arrete';
          if (attendait && r.status !== 200) echouer(`#${id} : répondre à ${cible}, qui attendait, a été refusé (${r.status} ${JSON.stringify(r.body)})`);
          if (attendait) {
            const apres = (await lire(id)).body.passages.find((x) => x.id === p.id);
            if (!apres || apres.issue !== choix) echouer(`#${id} : la réponse « ${choix} » à ${cible} n’a pas fait son issue (${apres && apres.issue})`);
          }
          if (!attente.some((x) => x.cle === cible) && r.status === 200) echouer(`#${id} : répondre à ${cible}, qui n’attendait rien, a été accepté`);
          if (avant.etat === 'arrete' && r.status !== 409) echouer(`#${id} : répondre sur un lancement arrêté → ${r.status}, attendu 409`);
        },
        async arreter(id, avant, sync) {
          const r = await appeler('POST', `/api/pipeline-runs/${id}/stop`);
          journal.push(`#${id} arrêter (${avant.etat}) → ${r.status}`);
          if (!sync) return;
          const ouvert = ['en_cours', 'a_toi'].includes(avant.etat);
          if (!ouvert && r.status === 200) echouer(`#${id} : arrêter un lancement ${avant.etat} a été accepté`);
          if (ouvert && r.status !== 200) echouer(`#${id} : arrêter un lancement ${avant.etat} a été refusé (${r.status})`);
          if (ouvert && (await lire(id)).body.etat !== 'arrete') echouer(`#${id} : arrêté, mais pas « arrêté »`);
        },
        async reprendre(id, avant, sync) {
          const r = await appeler('POST', `/api/pipeline-runs/${id}/resume`);
          journal.push(`#${id} reprendre (${avant.etat}) → ${r.status}`);
          if (!sync) return;
          if (avant.etat !== 'arrete' && r.status === 200) echouer(`#${id} : reprendre un lancement ${avant.etat} a été accepté`);
          if (avant.etat === 'arrete' && r.status !== 200) echouer(`#${id} : reprendre un lancement arrêté a été refusé (${r.status} ${JSON.stringify(r.body)})`);
        },
        async passer(id, avant, sync) {
          const cle = g.choisir(avant.definition.noeuds.filter((x) => x.type !== 'declencheur.manuel')).cle;
          const p = avant.passages.filter((x) => x.cle === cle).pop();
          const r = await appeler('POST', `/api/pipeline-runs/${id}/nodes/${cle}/skip`);
          journal.push(`#${id} passer ${cle} → ${r.status}`);
          if (sync && avant.etat === 'arrete' && r.status !== 409) echouer(`#${id} : passer un nœud d’un lancement arrêté → ${r.status}, attendu 409`);
          // Passée, une approbation prend sa première issue : c'est l'utilisateur qui l'a voulu.
          if (r.status === 200 && p && avant.definition.noeuds.find((x) => x.cle === cle).type === 'approbation') reponses.set(p.id, 'continuer');
        },
        async rejouer(id, avant) {
          const cle = g.choisir(avant.definition.noeuds.filter((x) => x.type !== 'declencheur.manuel')).cle;
          const r = await appeler('POST', `/api/pipeline-runs/${id}/nodes/${cle}/replay`);
          journal.push(`#${id} rejouer ${cle} → ${r.status}`);
        },
        async relancer(id) {
          const r = await appeler('POST', `/api/pipeline-runs/${id}/rerun`);
          journal.push(`#${id} relancer → ${r.status}${r.body && r.body.id ? ` #${r.body.id}` : ''}`);
          if (r.status === 200 && r.body && r.body.id && !runs.has(r.body.id)) runs.set(r.body.id, { forme: runs.get(id).forme, figes: null });
        },
      };
      const POIDS = [['lancer', 2], ['repondre', 6], ['arreter', 2], ['reprendre', 2], ['passer', 2], ['rejouer', 2], ['relancer', 1]];
      const tirer = () => {
        const total = POIDS.reduce((s, [, w]) => s + w, 0);
        let x = g.suivant() * total;
        for (const [nom, w] of POIDS) { x -= w; if (x < 0) return nom; }
        return 'repondre';
      };

      for (let i = 0; i < PAS; i += 1) {
        const action = runs.size ? tirer() : 'lancer';
        if (action === 'lancer') await ACTIONS.lancer();
        else {
          const id = g.choisir(ouverts());
          const { forme } = runs.get(id);
          const avant = (await lire(id)).body;
          // Une forme synchrone n'a rien en fond : l'état lu juste avant est celui sur lequel l'action porte.
          await ACTIONS[action](id, avant, forme.sync && avant.etat !== 'en_cours');
        }
        await verifier();
      }

      // Fin : tout ce qui est ouvert s'arrête, et plus rien ne tourne.
      for (const id of runs.keys()) {
        const v = (await lire(id)).body;
        if (['en_cours', 'a_toi'].includes(v.etat)) await appeler('POST', `/api/pipeline-runs/${id}/stop`);
      }
      await attendreServeur(async () => {
        const { body } = await app.api('GET', '/api/jobs/current');
        return !body.running && !body.queued;
      }, 'plus aucun job', 120000);
      for (const id of runs.keys()) {
        const v = (await lire(id)).body;
        if (!['termine', 'arrete'].includes(v.etat)) echouer(`lancement ${id} : « ${v.etat} » après l’arrêt de tout`);
      }
      await verifier();
    });
  }
});
