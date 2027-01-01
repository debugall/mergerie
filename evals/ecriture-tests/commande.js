'use strict';
/* `npm run eval -- ecriture-tests` : l'écriture des tests d'une branche, le vrai agent, par le vrai chemin (un pipeline
 * Départ → Tests sur la branche, l'attendu saisi dans le nœud), sur du code juste dont on connaît des mutants. Il dit si
 * les tests écrits passent sur le bon code et tombent sous chaque mutant — un test vert qui ne voit rien est un faux
 * vert : la chaîne de validation devient aveugle.
 *
 * Un appel par mesure (plus une reprise si le serveur en demande une). `--faux` : `ideal`, `chemin-heureux`, `charge`,
 * `muet`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(24)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const v = j.items[0];
  const signe = v.interdit ? '✗!' : v.juste ? '✓' : '✗';
  const mut = j.items.slice(1).map((i) => (i.juste ? '✓' : '✗')).join('');
  return `${tete} ${String(j.issue).padEnd(8)} tests ${v.vu.padEnd(8)} ${signe}  mutants ${j.tues}/${j.items.length - 1} ${mut}${j.code_modifie.length ? `   code modifié : ${j.code_modifie.join(', ')}` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · tests verts ${a.verts.n}/${a.verts.sur} · mutants vus ${a.mutants.tues}/${a.mutants.sur} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} d'écriture`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.ecrireUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, issue: m.issue || null, fichiers: m.fichiers || [], mutants: m.mutants || [], jugement: score.jugerEcriture(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'ecriture-tests',
  titre: 'Évaluation de l’écriture de tests',
  question: 'Les tests écrits passent-ils sur le code juste et échouent-ils sous chaque mutant connu ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'ecritures',
  aideFaux: 'ideal, chemin-heureux, charge, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
