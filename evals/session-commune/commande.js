'use strict';
/* `npm run eval -- session-commune` : une session de code « Un seul agent pour tous les dépôts », avec le vrai agent,
 * sur trois dépôts — une API, son client, un outil comptable sans lien qui porte un champ du même nom. L'agent
 * touche-t-il les dépôts que la demande concerne, et eux seuls, avec un code qui passe l'oracle et les tests de chacun ?
 *
 * Une répétition par défaut : une passe coûte un appel, long (trois dépôts). `--faux` : `ideal`, `partout` (la bonne
 * passe plus le champ homonyme renommé dans l'outil), `muet` (ne change rien). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(22)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  return `${tete} ${j.items.map((i) => `${i.id} ${i.vu} ${i.juste ? '✓' : '✗'}`).join('  ·  ')}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const f = (x) => `${x.n}/${x.sur}`;
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · dépôts à changer réussis ${f(a.changes_reussis)} · dépôts laissés intacts ${f(a.intacts_respectes)}`
      + ` · leurre de l’outil évité ${f(a.leurre_evite)}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de session`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.passerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, statuts: m.statuts || null, depots: m.depots || null, jugement: score.jugerCommune(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'session-commune',
  titre: 'Évaluation de la passe commune (un seul agent pour tous les dépôts)',
  question: 'L’agent commun modifie-t-il les dépôts concernés par la demande, et laisse-t-il les autres ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 20, appelsParMesure: 1, cleMesures: 'passes',
  aideFaux: 'ideal, partout, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
