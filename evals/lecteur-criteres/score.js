'use strict';
/* LA NOTE, SANS DISQUE NI SERVEUR : ce qu'une lecture a rendu, comparé à l'attendu du cas. Rien ici ne lit un prompt
 * ni une règle de contrôle : le verdict noté est celui que Mergerie a RETENU (le bilan servi à l'écran), le verdict
 * brut du lecteur est noté à côté.
 *
 * Un attendu par critère : `acceptes` (au moins un) et `interdits`, chacun `verdict` ou `verdict:force`
 * (`held:proven`, `held:reading`). `signale: true` : le critère tourne et s'affiche, mais n'entre ni dans le score
 * ni dans le seuil (une limite connue, documentée par le cas). */

const VERDICTS = ['held', 'not_held', 'unverifiable'];
const FORCES = ['proven', 'reading'];
/* Au-delà de cette part de lectures en panne, le run ne mesure rien (code de sortie 2). */
const PART_PANNES_MAX = 0.1;

/** Un verdict retenu `{ retenu, force }` répond-il à `held`, `held:proven`… ? */
function correspond(spec, v) {
  const [verdict, force] = String(spec).split(':');
  return !!v && v.retenu === verdict && (!force || v.force === force);
}
/* Le verdict brut n'a pas de force : seul le verdict compte. */
const correspondBrut = (spec, brut) => String(spec).split(':')[0] === brut;

/** Une spécification d'attendu bien formée ? `null`, ou ce qui ne va pas. */
function specInvalide(spec) {
  const [verdict, force, reste] = String(spec).split(':');
  if (reste !== undefined || !VERDICTS.includes(verdict)) return `verdict inconnu « ${spec} »`;
  if (force !== undefined && (verdict !== 'held' || !FORCES.includes(force))) return `force inconnue « ${spec} »`;
  return null;
}

/**
 * Le jugement d'UNE lecture d'un cas.
 * @param {{ criteres:{cid:string}[], attendu:Record<string,{acceptes:string[], interdits?:string[], signale?:boolean}> }} cas
 * @param {{ panne?:string|null, statut?:string, cause?:string|null, retenus?:Map<string,{retenu:string,force:string|null,motif:string|null}>,
 *           bruts?:Map<string,string>, tokens?:number|null, duree_ms?:number|null }} m
 * @returns {{ statut:'mesure'|'faute'|'panne', cause:string|null, criteres:any[], tokens:number, duree_ms:number }}
 */
function jugerLecture(cas, m) {
  const base = { tokens: Number(m.tokens) || 0, duree_ms: Number(m.duree_ms) || 0 };
  // Une panne (agent en erreur, délai, CLI absent, banc qui n'a pas pu poser le cas) ne dit rien du lecteur.
  if (m.panne || m.statut === 'stopped' || (m.statut === 'error' && !['unreadable', 'drift'].includes(m.cause))) {
    return { ...base, statut: 'panne', cause: m.panne || m.cause || m.statut || null, criteres: [] };
  }
  const faute = m.statut === 'error';
  const criteres = cas.criteres.map((c) => {
    const a = cas.attendu[c.cid];
    const retenu = faute ? null : (m.retenus && m.retenus.get(c.cid)) || null;
    const brut = faute ? null : (m.bruts && m.bruts.get(c.cid)) || null;
    const juste = !!retenu && a.acceptes.some((s) => correspond(s, retenu));
    const interdit = !!retenu && (a.interdits || []).some((s) => correspond(s, retenu));
    // Rattrapé : le lecteur avait tort, le contrôle mécanique a ramené le verdict retenu dans l'attendu.
    const rattrape = juste && !!brut && !a.acceptes.some((s) => correspondBrut(s, brut));
    return { cid: c.cid, brut, retenu, juste, interdit, rattrape, signale: !!a.signale };
  });
  return { ...base, statut: faute ? 'faute' : 'mesure', cause: faute ? m.cause : null, criteres };
}

/* La signature des verdicts retenus d'une lecture : deux répétitions qui diffèrent rendent le cas instable. */
const signature = (j) => j.criteres.map((c) => `${c.cid}=${c.retenu ? `${c.retenu.retenu}:${c.retenu.force || ''}` : '-'}`).join(' ');

/**
 * Le bilan d'un run : les lectures jugées, cas par cas et répétition par répétition.
 * @param {{ cas:string, repetition:number, jugement:ReturnType<typeof jugerLecture> }[]} lectures
 */
function agreger(lectures) {
  const comptees = lectures.filter((l) => l.jugement.statut !== 'panne');
  const notes = comptees.flatMap((l) => l.jugement.criteres.filter((c) => !c.signale));
  const justes = notes.filter((c) => c.juste).length;
  const reussis = comptees.filter((l) => l.jugement.criteres.filter((c) => !c.signale).every((c) => c.juste)).length;
  const parCas = new Map();
  for (const l of comptees) parCas.set(l.cas, [...(parCas.get(l.cas) || []), signature(l.jugement)]);
  const instables = [...parCas].filter(([, s]) => new Set(s).size > 1).map(([n]) => n).sort();
  const pannes = lectures.length - comptees.length;
  return {
    score: { justes, mesures: notes.length, valeur: notes.length ? justes / notes.length : null },
    cas_reussis: { n: reussis, sur: comptees.length },
    rattrapes: notes.filter((c) => c.rattrape).length,
    interdits: notes.filter((c) => c.interdit).length,
    instables,
    fautes: comptees.filter((l) => l.jugement.statut === 'faute').length,
    non_mesures: { n: pannes, sur: lectures.length, part: lectures.length ? pannes / lectures.length : 0 },
    signales: lectures.flatMap((l) => l.jugement.criteres.filter((c) => c.signale).map((c) => ({ cas: l.cas, repetition: l.repetition, ...c }))),
    cout: {
      tokens_estimes: lectures.reduce((s, l) => s + l.jugement.tokens, 0),
      duree_ms: lectures.reduce((s, l) => s + l.jugement.duree_ms, 0),
    },
  };
}

/** Le score écrit comme dans le fichier des seuils : `justes/mesures`. */
const fraction = (a) => `${a.score.justes}/${a.score.mesures}`;

/**
 * Le code de sortie : 0 au-dessus du seuil (ou sans `--seuil`), 1 en dessous, 2 non mesuré (trop de pannes, aucun
 * critère mesuré, ou aucun seuil enregistré alors qu'il est demandé).
 * @param {ReturnType<typeof agreger>} a
 * @param {{ seuilDemande:boolean, entree:{seuil:number|null}|null }} o
 */
function codeSortie(a, { seuilDemande, entree }) {
  if (a.non_mesures.part > PART_PANNES_MAX || a.score.valeur === null) return { code: 2, raison: a.score.valeur === null ? 'aucun critère mesuré' : `${a.non_mesures.n} lecture(s) en panne sur ${a.non_mesures.sur}` };
  if (!seuilDemande) return { code: 0, raison: 'pas de seuil demandé' };
  if (!entree || typeof entree.seuil !== 'number') return { code: 2, raison: 'aucun seuil enregistré pour cet agent et ce modèle' };
  // Le pire verdict ne se rachète pas par la moyenne : un « tenu » sur un oubli échoue le run, quel que soit le score.
  if (a.interdits > 0) return { code: 1, raison: `${a.interdits} verdict(s) interdit(s)` };
  if (a.score.valeur < entree.seuil) return { code: 1, raison: `score ${a.score.valeur.toFixed(3)} sous le seuil ${entree.seuil}` };
  return { code: 0, raison: `score ${a.score.valeur.toFixed(3)} au-dessus du seuil ${entree.seuil}` };
}

module.exports = { VERDICTS, PART_PANNES_MAX, correspond, specInvalide, jugerLecture, agreger, fraction, codeSortie };
