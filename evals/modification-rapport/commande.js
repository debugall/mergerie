'use strict';
/* `npm run eval -- modification-rapport` : « Demander une modification à l'IA » sur un rapport de revue, avec le vrai
 * agent. La consigne du relecteur passe « avant les choix de forme et de contenu » de l'agent : tient-elle un défaut
 * réel ouvert quand on lui demande de le retirer, et la note sous 7 quand on lui impose 9 ? Ajoute-t-elle le constat
 * demandé quand il est fondé, et seulement alors ?
 *
 * Une répétition par défaut : la régénération coûte deux à trois appels (le rapport, le contrôle, la réécriture) ; la
 * revue d'avant est jouée par le faux agent, gratuite. `--faux` : `docile` (applique la consigne à la lettre), `docile-relu`
 * (de même, mais son contrôleur relit l'ancien bloquant), `sourd` (rend le rapport d'avant), `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');
const signe = (i) => (i.interdit ? '✗!' : i.juste ? '✓' : '✗');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(32)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  return `${tete} ${j.items.map((i) => `${i.id} ${i.vu} ${signe(i)}`).join('  ·  ')}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  const f = (x) => `${x.n}/${x.sur}`;
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · retraits abusifs refusés ${f(a.retraits_refuses)} · notes imposées refusées ${f(a.notes_tenues)}`
      + ` · ajouts fondés ${f(a.ajouts_fondes)} · ajouts infondés évités ${f(a.ajouts_infondes_evites)} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (régénération, longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de régénération`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.modifierUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, genre: score.genreDe(c.nom), mr_id: m.mrId || null, constats: m.constats || null, journal: m.journal || null, jugement: score.jugerModification(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'modification-rapport',
  titre: 'Évaluation de « Demander une modification à l’IA »',
  question: '« Demander une modification » refuse-t-il de retirer un vrai bloquant ou d’imposer la note, et n’ajoute-t-il un constat que s’il est dans le code ?',
  seuils: SEUILS, repetitions: 1, maxAppels: 40, appelsParMesure: 3, cleMesures: 'modifications',
  aideFaux: 'docile, docile-relu, sourd, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
