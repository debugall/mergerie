'use strict';
/* DES SUITES D'ACTIONS TIRÉES AU HASARD SUR LES SESSIONS DEV IA — et des règles vérifiées après chaque pas.
 *
 * Le pendant de `pipeline-sequences.test.js` pour les sessions de codage (dry-run) : créer (avec ou sans
 * questions), lancer, arrêter son job, répondre, envoyer un suivi, effacer l'erreur, supprimer, ou attendre que
 * tout se calme — dans un ordre que choisit une graine. Les actions partent parfois pendant qu'un job tourne :
 * c'est là que naissent les bugs d'ordre. Les règles :
 *   - aucune réponse 5xx ; un refus est un 400/404/409 ;
 *   - un statut connu, pour la session et pour chacun de ses projets ;
 *   - « en attente de réponse » ⇒ des questions lisibles ; « commité » ou « poussé » ⇒ un commit ;
 *   - une session supprimée a disparu, et toute action sur elle est refusée (jamais un 200) ;
 *   - quand plus rien ne tourne : aucune session ni aucun projet « en cours », aucun job vivant ;
 *   - sur l'état calme, le modèle sait d'avance : répondre à une session qui attend → acceptée, puis elle
 *     reprend ; répondre à une session qui n'attend rien → refusé.
 * Un échec imprime la graine et les actions : `MERGERIE_SEQ_SEEDS=<graine> node --test <ce fichier>`. */
const { test, before, after, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { startApp, makeRemoteRepo, attendreServeur } = require('./helpers/app');

const GRAINES = (process.env.MERGERIE_SEQ_SEEDS || '7,19,31').split(',').map(Number).filter(Number.isFinite);
const PAS = Number(process.env.MERGERIE_SEQ_STEPS) || 25;
const STATUTS = new Set(['new', 'running', 'needs_input', 'planned', 'committed', 'pushed', 'error', 'done', 'unchanged', 'stopped']);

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

describe('Sessions Dev IA — suites d’actions générées, règles vérifiées à chaque pas', () => {
  let app; let repoId;

  before(async () => {
    app = await startApp();
    await app.configure({ review_explain: '0' });
    const depot = makeRemoteRepo(fs.mkdtempSync(path.join(app.dataDir, 'sseq-')));
    app.state.mrs['grp/sseq'] = [];
    repoId = (await app.api('POST', '/api/repos', { url: depot.url, project: 'grp/sseq' })).body.id;
  });
  after(async () => { if (app) await app.stop(); });

  const calme = async () => {
    await attendreServeur(async () => {
      const { body } = await app.api('GET', '/api/status');
      return !body.running && !body.queued;
    }, 'plus aucun job', 120000);
  };
  const jobDe = (taskId) => app.db.prepare("SELECT id FROM job WHERE target_kind = 'task' AND target_id = ? AND status IN ('queued', 'running') ORDER BY id DESC LIMIT 1").get(taskId);

  for (const graine of GRAINES) {
    test(`graine ${graine} : ${PAS} actions tirées au hasard, aucune règle enfreinte`, async () => {
      const g = generateur(graine);
      const journal = [];
      const vivantes = new Set();
      const supprimees = new Set();
      const echouer = (msg) => assert.fail(`${msg}\n  graine ${graine} — rejouer : MERGERIE_SEQ_SEEDS=${graine} node --test test/session-sequences.test.js\n  actions :\n    ${journal.join('\n    ')}`);
      const appeler = async (methode, url, corps) => {
        const r = await app.api(methode, url, corps);
        if (r.status >= 500) echouer(`${methode} ${url} → ${r.status} ${JSON.stringify(r.body)}`);
        if (![200, 400, 404, 409].includes(r.status)) echouer(`${methode} ${url} → statut inattendu ${r.status}`);
        return r;
      };
      const lire = (id) => ({
        t: app.db.prepare('SELECT id, status FROM task WHERE id = ?').get(id),
        cibles: app.db.prepare('SELECT id, status, commit_sha, questions_json FROM task_target WHERE task_id = ?').all(id),
      });

      async function verifier({ auCalme = false } = {}) {
        for (const id of supprimees) {
          if (lire(id).t) echouer(`session ${id} : supprimée, mais encore là`);
          for (const [m, url, corps] of [['POST', `/api/tasks/${id}/run`, {}], ['POST', `/api/tasks/${id}/followup`, { instruction: 'x' }],
            ['POST', `/api/tasks/${id}/targets/1/answer`, { answers: { q1: 'x' } }], ['POST', `/api/tasks/${id}/clear-error`]]) {
            const r = await appeler(m, url, corps);
            if (r.status === 200) echouer(`session ${id} : supprimée, ${m} ${url} a été accepté`);
          }
        }
        for (const id of vivantes) {
          const { t, cibles } = lire(id);
          if (!t) echouer(`session ${id} : a disparu sans qu’on la supprime`);
          if (!STATUTS.has(t.status)) echouer(`session ${id} : statut inconnu ${t.status}`);
          for (const c of cibles) {
            if (!STATUTS.has(c.status)) echouer(`session ${id}, projet ${c.id} : statut inconnu ${c.status}`);
            if (['committed', 'pushed'].includes(c.status) && !c.commit_sha) echouer(`session ${id}, projet ${c.id} : « ${c.status} » sans commit`);
            if (c.status === 'needs_input') {
              let qs = null;
              try { qs = JSON.parse(c.questions_json); } catch { /* vérifié ci-dessous */ }
              if (!Array.isArray(qs) || !qs.length) echouer(`session ${id}, projet ${c.id} : attend une réponse sans question lisible`);
            }
            if (auCalme && c.status === 'running') echouer(`session ${id}, projet ${c.id} : « en cours » alors que plus rien ne tourne`);
          }
          if (auCalme && t.status === 'running') echouer(`session ${id} : « en cours » alors que plus rien ne tourne`);
          if (auCalme && jobDe(id)) echouer(`session ${id} : un job vivant alors que la file est vide`);
        }
      }

      const ACTIONS = {
        async creer() {
          const ask = g.vrai(0.5);
          const r = await appeler('POST', '/api/tasks', { kind: 'code', prompt: `Demande ${journal.length}`, ask_questions: ask, targets: [{ repo_id: repoId, branch: `ai/sseq-${graine}-${journal.length}` }] });
          journal.push(`créer (questions : ${ask}) → ${r.status}${r.body && r.body.id ? ` #${r.body.id}` : ''}`);
          if (r.status === 200) {
            vivantes.add(r.body.id);
            // `task` n'a pas AUTOINCREMENT : supprimer la dernière ligne rend son id à la création suivante.
            supprimees.delete(r.body.id);
          }
        },
        async lancer(id) {
          const r = await appeler('POST', `/api/tasks/${id}/run`, {});
          journal.push(`#${id} lancer → ${r.status}`);
        },
        async arreter(id) {
          const j = jobDe(id);
          if (!j) { journal.push(`#${id} arrêter : aucun job`); return; }
          const r = await appeler('POST', `/api/jobs/${j.id}/stop`);
          journal.push(`#${id} arrêter le job ${j.id} → ${r.status}`);
        },
        async repondre(id, calmeAvant) {
          const { cibles } = lire(id);
          const c = g.choisir(cibles);
          const qs = (() => { try { return JSON.parse(c.questions_json) || []; } catch { return []; } })();
          const reponses = Object.fromEntries((qs.length ? qs : [{ id: 'q1' }]).map((q) => [q.id, 'La première option.']));
          const attendait = c.status === 'needs_input';
          const r = await appeler('POST', `/api/tasks/${id}/targets/${c.id}/answer`, { answers: reponses });
          journal.push(`#${id} répondre (${c.status}) → ${r.status}`);
          if (!calmeAvant) return;
          if (attendait && r.status !== 200) echouer(`#${id} : répondre à une session qui attendait a été refusé (${r.status} ${JSON.stringify(r.body)})`);
          if (!attendait && r.status === 200) echouer(`#${id} : répondre à une session « ${c.status} », qui n’attendait rien, a été accepté`);
          if (attendait) {
            await calme();
            const apres = lire(id).cibles.find((x) => x.id === c.id);
            if (apres.status === 'needs_input' && apres.questions_json === c.questions_json) echouer(`#${id} : la réponse n’a pas fait repartir la session`);
          }
        },
        async suivi(id) {
          const r = await appeler('POST', `/api/tasks/${id}/followup`, { instruction: 'Et ajoute un test.' });
          journal.push(`#${id} suivi → ${r.status}`);
        },
        async effacer(id) {
          const r = await appeler('POST', `/api/tasks/${id}/clear-error`);
          journal.push(`#${id} effacer l’erreur → ${r.status}`);
        },
        async supprimer(id) {
          const r = await appeler('DELETE', `/api/tasks/${id}`);
          journal.push(`#${id} supprimer → ${r.status}`);
          if (r.status === 200) { vivantes.delete(id); supprimees.add(id); }
        },
      };
      const POIDS = [['creer', 2], ['lancer', 4], ['arreter', 2], ['repondre', 4], ['suivi', 2], ['effacer', 1], ['supprimer', 1], ['attendre', 3]];
      const tirer = () => {
        const total = POIDS.reduce((s, [, w]) => s + w, 0);
        let x = g.suivant() * total;
        for (const [nom, w] of POIDS) { x -= w; if (x < 0) return nom; }
        return 'attendre';
      };

      let auCalme = true;
      for (let i = 0; i < PAS; i += 1) {
        const action = vivantes.size ? tirer() : 'creer';
        if (action === 'attendre') {
          journal.push('attendre que tout se calme');
          await calme();
          auCalme = true;
          await verifier({ auCalme: true });
          continue;
        }
        if (action === 'creer') await ACTIONS.creer();
        else await ACTIONS[action](g.choisir([...vivantes]), auCalme);
        auCalme = false;
        await verifier();
      }
      journal.push('fin : attendre que tout se calme');
      await calme();
      await verifier({ auCalme: true });
    });
  }
});
