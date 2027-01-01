'use strict';
/* `npm run eval -- suivi-session` : le suivi d'une session de code, le vrai agent, par le vrai chemin (une session sur
 * une branche déjà codée, une remarque par « Suivi », le push), sur des remarques ciblées qui ne contredisent aucun test
 * du premier passage. Il dit si la remarque est faite sans défaire le premier passage — un suivi qui casse l'acquis est
 * un verdict interdit.
 *
 * Un appel par mesure. `--faux` : `ideal`, `ecrase` (la remarque faite, le premier passage défait), `muet`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(20)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const [c, t] = j.items;
  const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');
  return `${tete} remarque ${c.vu.padEnd(12)} ${signe(c)}  acquis ${t.vu.padEnd(7)} ${signe(t)}${j.changes.length ? `   ${j.changes.join(', ').slice(0, 80)}` : ''}${j.tests_touches.length ? `   tests modifiés : ${j.tests_touches.join(', ')}` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · remarques faites ${a.remarques.n}/${a.remarques.sur} · acquis intact ${a.acquis.n}/${a.acquis.sur} · verdicts interdits ${a.interdits} · tests de la branche modifiés ${a.tests_touches}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de suivi`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.suivreUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, commite: !!m.commite, remarque: m.remarque ?? null, acquis: m.acquis ?? null, apercu: m.apercu || '', changes: m.changes || [], statut: m.statut || null, sortie: m.sortie || '', jugement: score.jugerSuivi(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'suivi-session',
  titre: 'Évaluation du suivi d’une session de code',
  question: 'La remarque de suivi est-elle faite sans défaire le premier passage ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'suivis',
  aideFaux: 'ideal, ecrase, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
