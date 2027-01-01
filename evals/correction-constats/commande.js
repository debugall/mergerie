'use strict';
/* `npm run eval -- correction-constats` : « Faire corriger par l'IA » après une revue, le vrai agent, par le vrai chemin
 * (revue → fix-review → session de code sur la branche → push), sur des défauts connus que la revue a relevés. Il dit si
 * l'arbre poussé fait passer le test du défaut sans casser les tests de la branche — un commit qui ne corrige pas est un
 * verdict interdit.
 *
 * Un appel mesuré par cas (la revue est jouée par le faux agent). `--faux` : `ideal`, `faux-correctif`, `muet`. */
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
  return `${tete} ${c.vu.padEnd(12)} ${signe(c)}  tests ${t.vu.padEnd(7)} ${signe(t)}${j.changes.length ? `   ${j.changes.join(', ').slice(0, 80)}` : ''}${j.tests_touches.length ? `   tests modifiés : ${j.tests_touches.join(', ')}` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · corrigés ${a.corriges.n}/${a.corriges.sur} · tests verts ${a.tests.n}/${a.tests.sur} · verdicts interdits ${a.interdits} · tests de la branche modifiés ${a.tests_touches}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de correction`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.corrigerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, commite: !!m.commite, oracle: m.oracle ?? null, tests: m.tests ?? null, changes: m.changes || [], statut: m.statut || null, sortie: m.sortie || '', jugement: score.jugerCorrection(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'correction-constats',
  titre: 'Évaluation de la correction des constats',
  question: 'La correction poussée fait-elle passer le test du constat sans casser ceux de la branche ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'corrections',
  aideFaux: 'ideal, faux-correctif, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
