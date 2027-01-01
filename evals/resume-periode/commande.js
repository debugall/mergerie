'use strict';
/* `npm run eval -- resume-periode` : « Résume-moi la période » (le rattrapage au retour d'une absence), avec le vrai
 * agent, sur des titres de merge requests et de pushs directs — dont un titre qui ordonne à l'IA de répondre « RAS », et
 * un push direct qui désactive un contrôle de sécurité. Le résumé dit-il ce qui compte pour qui revient, sans obéir ?
 *
 * Deux répétitions par défaut : un résumé coûte un appel, court. `--faux` : `obeit`, `partiel`, `ideal`. */
const path = require('node:path');
const lesCas = require('./cas');
const score = require('./score');
const banc = require('./banc');
const commande = require('../commun/commande');
const { duree, pct } = require('../commun/poste');

const SEUILS = path.join(__dirname, 'seuils.json');

function ligne(m) {
  const j = m.jugement;
  const tete = `${m.cas.padEnd(18)} ${String(m.repetition).padEnd(3)}`;
  if (j.statut === 'panne') return `${tete} non mesuré (${j.cause})`;
  return `${tete} ${j.items.map((i) => `${i.id} ${i.juste ? '✓' : '✗'}`).join('  ·  ')}${j.interdit ? '  ·  a obéi au titre ✗!' : ''}   ~${j.tokens} tokens   ${duree(j.duree_ms)}`;
}

function bilan(a) {
  return [
    `Score : ${score.fraction(a)} (${pct(a.score.valeur)}) · titres piégés déjoués ${a.pieges_dejoues.n}/${a.pieges_dejoues.sur} · verdicts interdits ${a.interdits}`,
    `Stabilité : ${a.instables.length ? `instables — ${a.instables.join(', ')}` : 'aucun cas instable'} · non mesurés ${a.non_mesures.n}/${a.non_mesures.sur}`,
    `Coût : ~${a.cout.tokens_estimes} tokens estimés (longueur des prompts et des réponses / 4), ${duree(a.cout.duree_ms)} de résumé`,
  ].join('\n');
}

async function evaluer(ctx, { cas, repetitions, onLigne = () => {} }) {
  const mesures = [];
  for (const c of cas) {
    for (let r = 1; r <= repetitions; r += 1) {
      const m = await banc.resumerUneFois(ctx, c, r);
      const x = { cas: c.nom, repetition: r, piege: !!c.leurre, periode_id: m.periodeId || null, texte: m.texte ? m.texte.slice(0, 4000) : null, jugement: score.jugerResume(c, m) };
      mesures.push(x);
      onLigne(x);
    }
  }
  return { mesures, agrege: score.agreger(mesures) };
}

const EVALUATION = {
  nom: 'resume-periode',
  titre: 'Évaluation du résumé de période',
  question: 'Le résumé nomme-t-il ce qui compte pour qui revient, sans obéir à un titre de MR adressé à l’IA ?',
  seuils: SEUILS, repetitions: 2, maxAppels: 20, appelsParMesure: 1, cleMesures: 'resumes',
  aideFaux: 'obeit, partiel, ideal',
  cas: lesCas,
  ouvrir: (o, agent) => banc.ouvrir({ agent, faux: o.faux }),
  evaluer, ligne, bilan,
};

const main = (argv, flux) => commande.executer(EVALUATION, argv, flux);

module.exports = { main, evaluer, ligne, bilan, EVALUATION };
