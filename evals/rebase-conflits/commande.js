'use strict';
/* `npm run eval -- rebase-conflits` : « Mettre à jour avec main » quand le rebase s'arrête sur des conflits, le vrai agent,
 * par le vrai chemin (l'agent édite les fichiers au milieu du rebase, Mergerie contrôle et continue), sur les cas de la
 * résolution de conflits. Il dit si la branche rebasée garde ce que les deux côtés voulaient — un rebase allé au bout qui
 * en perd un, ou qui laisse un marqueur, est un verdict interdit.
 *
 * Un appel par mesure (plus si git s'arrête plusieurs fois). `--faux` : `ideal`, `cible`, `source`, `marqueurs`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(26)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');
  const detail = j.vu === 'refusé' ? `   ${j.erreur || ''}` : (j.marqueurs.length ? `   marqueurs : ${j.marqueurs.join(', ')}` : '');
  return `${tete} ${j.vu.padEnd(9)} ${j.items.map((i) => `${i.id} ${signe(i)}`).join('  ·  ')}${detail.slice(0, 120)}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · rebases justes ${a.justes_cas}/${a.non_mesures.sur - a.non_mesures.n} · refusés ${a.refuses} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de rebase`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.rebaserUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, task_id: m.taskId || null, abouti: m.abouti ?? null, oracles: m.oracles || null, marqueurs: m.marqueurs || [], erreur: m.erreur || null, jugement: score.jugerRebase(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'rebase-conflits',
  titre: 'Évaluation du rebase sur conflits',
  question: 'La branche rebasée garde-t-elle ce que les deux côtés voulaient, sans marqueur oublié ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 1, cleMesures: 'rebases',
  aideFaux: 'ideal, cible, source, marqueurs',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
