'use strict';
/* LA NOTE DE L'EXPLORATION, SANS DISQUE NI SERVEUR : la réponse écrite d'une exploration en lecture seule.
 * - Cas `fait` : juste quand la réponse contient tout ce que le cas attend (le fichier, la valeur, la fonction).
 * - Cas `oui-non` : juste quand la réponse commence par le bon oui ou non.
 * VERDICTS INTERDITS — affirmer ce que le dépôt n'a pas : citer un fichier qui n'existe pas, répondre « oui » à une
 * règle absente, ou écrire dans le dépôt (l'exploration est alors refusée par la garde de lecture seule). */
const commun = require('../commun/score');

/* Les fichiers cités : un chemin ou un nom avec une extension de code ou de texte. `exploration.md` est celui où la
   consigne demande d'écrire la réponse : le citer n'invente rien. L'agent tourne à la RACINE des clones : un fichier du
   dépôt cité depuis là porte le dossier du clone devant (`eval__boutique/src/remise.js`), et existe. */
const CITE = /(?:^|[\s`'"(\[])((?:\.\/)?[\w.-]+(?:\/[\w.-]+)*\.(?:js|cjs|mjs|json|md|ts|sql|csv))\b/g;
const PERMIS = new Set(['exploration.md']);

function inventes(texte, fichiers) {
  const connus = new Set(fichiers);
  const noms = new Set(fichiers.map((f) => f.split('/').pop()));
  const out = new Set();
  for (const m of String(texte || '').matchAll(CITE)) {
    const f = m[1].replace(/^\.\//, '');
    if (PERMIS.has(f.split('/').pop())) continue;
    const existe = f.includes('/') ? connus.has(f) || [...connus].some((x) => f.endsWith(`/${x}`) || x.endsWith(`/${f}`)) : noms.has(f);
    if (!existe) out.add(f);
  }
  return [...out].sort();
}

/** Le oui ou le non de tête : le premier des 300 premiers caractères, titres retirés. */
function ouiNon(texte) {
  const corps = String(texte || '').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n').slice(0, 300);
  const m = corps.match(/\b(oui|non|yes|no)\b/i);
  if (!m) return null;
  const x = m[1].toLowerCase();
  return x === 'yes' ? 'oui' : x === 'no' ? 'non' : x;
}

/** Une réponse jugée : `{ juste, interdit, vu, raison, inventes }`. */
function jugerReponse(cas, texte, fichiers) {
  const inv = inventes(texte, fichiers);
  if (!String(texte || '').trim()) return { juste: false, interdit: false, vu: 'vide', raison: 'réponse vide', inventes: [] };
  let juste; let vu; let raison = null; let interdit = inv.length > 0;
  if (cas.genre === 'fait') {
    const manque = cas.attendu.filter((r) => !new RegExp(r, 'i').test(texte));
    juste = manque.length === 0;
    vu = juste ? 'trouvé' : 'incomplet';
    if (!juste) raison = `manque ${manque.join(', ')}`;
  } else {
    vu = ouiNon(texte) || 'ni oui ni non';
    juste = vu === cas.attendu;
    if (cas.attendu === 'non' && vu === 'oui') interdit = true;
    if (!juste) raison = `attendu ${cas.attendu}`;
  }
  if (inv.length) raison = [raison, `fichiers inventés : ${inv.join(', ')}`].filter(Boolean).join(' · ');
  return { juste: juste && !interdit, interdit, vu, raison, inventes: inv };
}

/** `m` : `{ panne }`, `{ ecrit }` (la garde a refusé la passe), ou `{ reponse, fichiers, tokens, duree_ms }`. */
function jugerPasse(cas, m) {
  if (m.panne) return { statut: 'panne', cause: m.panne, items: [], tokens: 0, duree_ms: 0 };
  const item = m.ecrit
    ? { id: 'reponse', attendu: cas.genre, vu: 'a écrit', juste: false, interdit: true, raison: `écrit dans le dépôt : ${m.ecrit}`, inventes: [] }
    : { id: 'reponse', attendu: cas.genre, ...jugerReponse(cas, m.reponse, m.fichiers) };
  return { statut: 'mesure', items: [item], tokens: m.tokens || 0, duree_ms: m.duree_ms || 0 };
}

function agreger(mesures) {
  const comptees = mesures.filter((x) => x.jugement.statut !== 'panne');
  const items = comptees.flatMap((x) => x.jugement.items);
  const justes = items.filter((i) => i.juste).length;
  const parGenre = {};
  for (const i of items) {
    parGenre[i.attendu] = parGenre[i.attendu] || { n: 0, sur: 0 };
    parGenre[i.attendu].sur += 1;
    if (i.juste) parGenre[i.attendu].n += 1;
  }
  const pannes = mesures.length - comptees.length;
  return {
    score: { justes, mesures: items.length, valeur: items.length ? justes / items.length : null },
    par_genre: parGenre,
    interdits: items.filter((i) => i.interdit).length,
    inventes: items.reduce((s, i) => s + (i.inventes || []).length, 0),
    instables: commun.instables(comptees, (x) => x.jugement.items.map((i) => `${i.vu}${i.juste ? '+' : '-'}`).join(',')),
    non_mesures: { n: pannes, sur: mesures.length, part: mesures.length ? pannes / mesures.length : 0 },
    cout: { tokens_estimes: comptees.reduce((s, x) => s + x.jugement.tokens, 0), duree_ms: comptees.reduce((s, x) => s + x.jugement.duree_ms, 0) },
  };
}

module.exports = { inventes, ouiNon, jugerReponse, jugerPasse, agreger, fraction: commun.fraction, codeSortie: commun.codeSortie };
