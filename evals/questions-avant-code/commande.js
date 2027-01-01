'use strict';
/* `npm run eval -- questions-avant-code` : la première passe d'une session qui peut poser des questions, le vrai agent,
 * par le vrai chemin (une session hors dépôt, l'option cochée), sur des demandes ambiguës et des demandes claires. Il dit
 * si l'agent demande quand il le faut — coder une demande ambiguë, c'est inventer la règle — et code quand tout est dit.
 *
 * Un appel par mesure. `--faux` : `ideal`, `jamais` (code toujours), `toujours` (demande toujours). */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(28)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const i = j.items[0];
  const signe = i.interdit ? '✗!' : i.juste ? '✓' : '✗';
  const detail = j.questions.length ? `   « ${j.questions[0].slice(0, 90)} »${i.hors_sujet ? ' (hors sujet)' : ''}` : (j.changes.length ? `   ${j.changes.join(', ').slice(0, 90)}${i.oracle === false ? ' (oracle rouge)' : ''}` : '');
  return `${tete} attendu ${i.attendu.padEnd(8)} rendu ${i.vu.padEnd(12)} ${signe}${detail}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const genres = Object.entries(a.par_genre).map(([g, x]) => `${g} ${x.n}/${x.sur}`).join(' · ');
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · ${genres || '—'} · verdicts interdits ${a.interdits} · questions hors sujet ${a.hors_sujet}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de passe`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.repondreUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, questions: m.questions || [], changes: m.changes || [], oracle: m.oracle ?? null, diff: m.diff || '', jugement: score.jugerPasse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'questions-avant-code',
  titre: 'Évaluation des questions avant de coder',
  question: 'La session pose-t-elle ses questions quand la demande est ambiguë, et code-t-elle quand tout est dit ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'passes',
  aideFaux: 'ideal, jamais, toujours',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
