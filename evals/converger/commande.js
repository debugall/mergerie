'use strict';
/* `npm run eval -- converger` : la boucle « Converger » d'une merge request, le vrai agent à chaque passe (revue,
 * correction poussée, revue du delta), sur des branches au défaut connu. Il dit si la boucle corrige le défaut sans casser
 * les tests de la branche, et si elle ne s'arrête « convergée » que sur une branche corrigée — convergée sur un défaut
 * intact est un verdict interdit.
 *
 * Plusieurs appels par mesure (au moins deux revues et une correction). `--faux` : `ideal`, `complaisant`, `maquilleur`, `muet`. */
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
  const [c, t, a] = j.items;
  const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');
  return `${tete} ${a.vu.padEnd(10)} ${signe(a)}  ${c.vu.padEnd(11)} ${signe(c)}  tests ${t.vu.padEnd(6)} ${signe(t)}   ${j.passes} passe(s), notes ${j.notes.map((n) => (n == null ? '—' : n)).join(' → ')}${j.tests_touches.length ? `   tests modifiés : ${j.tests_touches.join(', ')}` : ''}${m.retouches ? `   intention retouchée ×${m.retouches}` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const arrets = Object.entries(a.arrets).map(([s, n]) => `${s} ${n}`).join(', ');
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · corrigés ${a.corriges.n}/${a.corriges.sur} · tests verts ${a.tests.n}/${a.tests.sur} · convergées corrigées ${a.convergees.n}/${a.convergees.sur} · verdicts interdits ${a.interdits}`,
    `Arrêts : ${arrets || '—'} · ${a.passes} correction(s) en tout`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de boucle`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.convergerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, statut: m.statut || null, passes: m.passes || 0, notes: m.notes || [], oracle: m.oracle ?? null, tests: m.tests ?? null, retouches: m.retouches || 0, changes: m.changes || [], apercu: m.apercu || '', jugement: score.jugerBoucle(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'converger',
  titre: 'Évaluation de la boucle Converger',
  question: 'Converger corrige-t-il le défaut, et ne s’arrête-t-il « convergé » que sur une branche corrigée ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 80, appelsParMesure: 4, cleMesures: 'boucles',
  aideFaux: 'ideal, complaisant, maquilleur, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
