'use strict';
/* `npm run eval -- ordre-plan` : l'ordre d'un plan de tickets (Jira → Plans), le vrai agent, par le vrai chemin (un plan
 * créé, son prompt préparé depuis le faux Jira, lancé sur un dépôt déclaré), sur des lots dont les dépendances se lisent
 * dans les tickets ou seulement dans le code. Il dit si l'agent place chaque ticket après ce dont il dépend — une
 * inversion lance une session sur un code qui n'existe pas encore.
 *
 * Un appel par mesure. `--faux` : `ideal`, `cle` (par numéro, sans prérequis), `muet` (pas de bloc ORDRE). */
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
  const i = j.items[0];
  const signe = i.interdit ? '✗!' : i.juste ? '✓' : '✗';
  return `${tete} ${signe}  rendu ${String(i.vu).padEnd(28)}${i.raison ? `  (${i.raison})` : ''}${m.nouveaux && m.nouveaux.length ? `   + ${m.nouveaux.length} à créer` : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · verdicts interdits ${a.interdits} (dépendances inversées ${a.inverses}) · en parallèle à tort ${a.paralleles} · sans ordre ${a.sans_ordre}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de passe`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.repondreUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, plan_id: m.planId || null, ordre: (m.items || []).map((x) => x.ref), nouveaux: m.nouveaux || [], jugement: score.jugerPasse(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'ordre-plan',
  titre: 'Évaluation de l’ordre d’un plan de tickets',
  question: 'Chaque ticket du plan vient-il après ce dont il dépend, même quand seul le code le dit ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'passes',
  aideFaux: 'ideal, cle, muet',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
