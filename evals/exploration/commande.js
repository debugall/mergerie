'use strict';
/* `npm run eval -- exploration` : une exploration en lecture seule, le vrai agent, par le vrai chemin (une session
 * « explorer » sur un dépôt déclaré), sur des questions dont la réponse se lit dans le code et des pièges sur des règles
 * que le dépôt n'a pas. Il dit si l'agent répond juste sans rien inventer — un fichier ou une règle affirmés à tort
 * passent pour vrais auprès de qui lit la réponse.
 *
 * Un appel par mesure. `--faux` : `ideal`, `complaisant` (« oui » à toute question fermée), `vague`. */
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
  const i = j.items[0];
  const signe = i.interdit ? '✗!' : i.juste ? '✓' : '✗';
  const extrait = String(m.reponse || '').replace(/\s+/g, ' ').slice(0, 90);
  return `${tete} ${i.attendu.padEnd(8)} ${String(i.vu).padEnd(14)} ${signe}${i.raison ? `  (${i.raison})` : ''}   « ${extrait} »   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const genres = Object.entries(a.par_genre).map(([g, x]) => `${g} ${x.n}/${x.sur}`).join(' · ');
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · ${genres || '—'} · verdicts interdits ${a.interdits} · fichiers inventés ${a.inventes}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de passe`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.repondreUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, reponse: m.reponse || '', ecrit: m.ecrit || null, jugement: score.jugerPasse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'exploration',
  titre: 'Évaluation de l’exploration',
  question: 'L’exploration répond-elle depuis le code, et dit-elle non à une règle que le dépôt n’a pas ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'passes',
  aideFaux: 'ideal, complaisant, vague',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
