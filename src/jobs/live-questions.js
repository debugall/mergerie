'use strict';
/* LES QUESTIONS DU MINI-JEU DU LIVE — la partie pure : des données en entrée, des questions en
   sortie, aucun accès à la base ni au disque (c'est `live-jeux.js` qui les rassemble).

   UN JEU QUI N'INVENTE RIEN. Chaque bonne réponse est un fait que Mergerie tient déjà :
   une étape de la carte des workflows dont la preuve a été rouverte dans le code, une règle
   écrite sur une étape prouvée, un fichier relevé dans les merge requests, une flèche de la
   carte des services du documentaliste. Les leurres sont tirés des mêmes sources : un mauvais
   choix est toujours une vraie étape, un vrai fichier, un vrai workflow — juste pas le bon.

   Six familles :
     etape   — l'étape manquante d'un parcours ;
     code    — dans quel fichier vit ce symbole (variante `depot` : dans quel dépôt vit ce fichier) ;
     regle   — à quel workflow appartient cette règle ;
     ordre   — remettre quatre étapes dans l'ordre ;
     brulant — le fichier qui a le plus changé ces trente jours ;
     appel   — qui appelle qui, vrai ou faux.

   Le texte affiché est construit par l'écran (i18n) : on ne rend ici que des données. */

const PAR_FAMILLE = 3;
const OPTIONS = 4;

function melanger(liste, rnd) {
  const a = [...liste];
  for (let i = a.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const uniques = (liste) => [...new Set(liste.filter(Boolean))];

/* Bonne réponse + leurres, mélangés : `options` et l'index de la bonne. Moins de deux options
   ne fait pas une question. */
function choix(bonne, leurres, rnd, n = OPTIONS) {
  const autres = melanger(uniques(leurres).filter((x) => x !== bonne), rnd).slice(0, n - 1);
  if (!autres.length) return null;
  const options = melanger([bonne, ...autres], rnd);
  return { options, bonne: options.indexOf(bonne) };
}

const prouvee = (e) => (e.preuves || []).some((p) => p.ok);
const preuveDe = (e) => {
  const p = (e.preuves || []).find((x) => x.ok);
  return p ? { projet: p.projet, fichier: p.fichier, ligne: p.ligne, symbole: p.symbole } : null;
};

/* LE CHEMIN PRINCIPAL d'un workflow : depuis la première étape qu'aucune flèche n'atteint, on suit
   à chaque pas la première transition vers une étape pas encore vue. C'est le parcours « tout
   se passe bien » que le cartographe écrit en premier ; les branches restent des leurres. */
function chemin(w) {
  const etapes = w.etapes || [];
  if (!etapes.length) return [];
  const parId = new Map(etapes.map((e) => [e.id, e]));
  const atteintes = new Set((w.transitions || []).map((t) => t.vers));
  let courante = etapes.find((e) => !atteintes.has(e.id)) || etapes[0];
  const vus = new Set();
  const out = [];
  while (courante && !vus.has(courante.id)) {
    vus.add(courante.id);
    out.push(courante);
    const suite = (w.transitions || []).find((t) => t.de === courante.id && !vus.has(t.vers));
    courante = suite ? parId.get(suite.vers) : null;
  }
  return out;
}

/* `cartes` : [{ agent, workflows }] — les cartes en service des agents de domaine. */
function toutesLesEtapes(cartes) {
  return cartes.flatMap((c) => c.workflows.flatMap((w) => w.etapes.map((e) => ({ c, w, e }))));
}

function questionsEtape(cartes, rnd) {
  const toutes = toutesLesEtapes(cartes);
  const out = [];
  for (const c of cartes) {
    for (const w of c.workflows) {
      const ch = chemin(w);
      if (ch.length < 3) continue;
      // Une fenêtre de quatre étapes au plus, dont celle à cacher : une étape PROUVÉE, pas la première.
      const candidates = ch.map((e, i) => ({ e, i })).filter(({ e, i }) => i > 0 && prouvee(e));
      if (!candidates.length) continue;
      const { e: cachee, i } = candidates[Math.floor(rnd() * candidates.length)];
      const debut = Math.max(0, Math.min(i - 1, ch.length - 4));
      const fenetre = ch.slice(debut, debut + 4);
      const surChemin = new Set(fenetre.map((x) => x.titre));
      // Les leurres : d'abord les branches du même workflow, puis les étapes des autres.
      const memes = w.etapes.filter((x) => !surChemin.has(x.titre)).map((x) => x.titre);
      const ailleurs = toutes.filter((x) => x.w !== w).map((x) => x.e.titre).filter((t) => !surChemin.has(t));
      const leurres = [...melanger(memes, rnd), ...melanger(ailleurs, rnd)];
      const ch4 = uniques(leurres).filter((t) => t !== cachee.titre).slice(0, OPTIONS - 1);
      const q = choix(cachee.titre, ch4, rnd);
      if (!q) continue;
      out.push({
        type: 'etape', agent: c.agent, workflow: w.nom,
        chemin: fenetre.map((x) => (x === cachee ? null : x.titre)),
        ...q, explication: cachee.explication, preuve: preuveDe(cachee),
      });
    }
  }
  return melanger(out, rnd).slice(0, PAR_FAMILLE);
}

/* Un symbole qui apprend quelque chose : « const a » ou « x » ne désigne aucun fichier, « pending » ou « status »
   non plus — un mot du vocabulaire courant se trouve partout. Un mot seul, tout en minuscules, doit donc être long
   (huit lettres : « encaisser » oui, « pending » non) et absent de la liste des termes passe-partout ; un nom composé
   (`validerPanier`, `calculer_remise`, `Stock.reserver`) ou une signature passe dès quatre caractères. */
const GENERIQUES = /^(module\.exports|exports|export default|default|main|index|init|run|constructor|return|import|require|const|function|pending|status|state|value|values|data|result|results|config|options|params|handler|callback|error|errors|items|item|name|type|title|label|message|response|request|payload|context|props|events|event|update|create|delete|remove|render|process|execute|handle|validate|loading|success|failure)$/i;
const parlant = (s) => {
  const nu = String(s || '').replace(/^(export\s+)?(const|let|var|function|class|def|async|public|private)\s+/, '').trim();
  if (nu.length < 4 || GENERIQUES.test(nu)) return false;
  const motSeul = /^[a-z]+$/.test(nu);
  return !motSeul || nu.length >= 8;
};

/* « Où vit ce code ? » : un symbole d'une preuve retrouvée, et quatre fichiers. L'extrait (cinq
   lignes autour de la ligne citée) vient du clone quand on l'a : `extrait(preuve)`. */
function questionsCode(cartes, fichiers, extrait, rnd) {
  const toutes = toutesLesEtapes(cartes);
  const cle = (p) => `${p.projet} · ${p.fichier}`;
  const connus = uniques([
    ...toutes.flatMap((x) => x.e.preuves.map(cle)),
    ...fichiers.map((f) => `${f.projet} · ${f.path}`),
  ]);
  const vus = new Set();
  const out = [];
  for (const { c, w, e } of melanger(toutes, rnd)) {
    const p = e.preuves.find((x) => x.ok && parlant(x.symbole));
    if (!p || vus.has(cle(p))) continue;
    vus.add(cle(p));
    // Le même chemin dans un autre dépôt n'est pas un leurre : le symbole seul ne les départage pas.
    const q = choix(cle(p), connus.filter((k) => !k.endsWith(` · ${p.fichier}`)), rnd);
    if (!q) continue;
    const ext = extrait(p);
    out.push({
      type: 'code', agent: c.agent, workflow: w.nom, etape: e.titre, symbole: p.symbole,
      extrait: ext ? ext.lignes : null, premiere: ext ? ext.premiere : null,
      ...q, preuve: { projet: p.projet, fichier: p.fichier, ligne: p.ligne },
    });
    if (out.length >= PAR_FAMILLE) break;
  }
  return out;
}

/* Variante sans carte des workflows : dans quel dépôt vit ce fichier ? Seulement un chemin qu'on
   ne voit que dans UN dépôt — `package.json` est partout et ne serait pas une question. */
function questionsDepot(fichiers, rnd) {
  const parChemin = new Map();
  for (const f of fichiers) {
    if (!parChemin.has(f.path)) parChemin.set(f.path, new Map());
    parChemin.get(f.path).set(f.projet, (parChemin.get(f.path).get(f.projet) || 0) + f.mrs);
  }
  const projets = uniques(fichiers.map((f) => f.projet));
  if (projets.length < 2) return [];
  const out = [];
  for (const [p, par] of melanger([...parChemin], rnd)) {
    if (par.size !== 1 || !p.includes('/')) continue;
    const [projet, mrs] = [...par][0];
    const q = choix(projet, projets, rnd);
    if (!q) continue;
    out.push({ type: 'depot', fichier: p, ...q, mrs });
    if (out.length >= PAR_FAMILLE) break;
  }
  return out;
}

function questionsRegle(cartes, rnd) {
  const workflows = cartes.flatMap((c) => c.workflows.map((w) => w.nom));
  if (uniques(workflows).length < 2) return [];
  const out = [];
  for (const { c, w, e } of melanger(toutesLesEtapes(cartes), rnd)) {
    if (!prouvee(e) || !(e.regles || []).length) continue;
    const regle = e.regles[Math.floor(rnd() * e.regles.length)];
    const q = choix(w.nom, workflows, rnd);
    if (!q) continue;
    out.push({ type: 'regle', agent: c.agent, regle, etape: e.titre, ...q, preuve: preuveDe(e) });
    if (out.length >= PAR_FAMILLE) break;
  }
  return out;
}

/* « Remets dans l'ordre » : quatre étapes consécutives du chemin principal, montrées dans le
   désordre (A, B, C, D) ; chaque option est un ordre (« B → D → A → C »), une seule est le bon.
   `etapes` est l'ordre montré, `ordre` les index de `etapes` dans le bon ordre. */
function questionsOrdre(cartes, rnd) {
  const out = [];
  for (const c of cartes) {
    for (const w of c.workflows) {
      const ch = chemin(w);
      if (ch.length < 4) continue;
      const d = Math.floor(rnd() * (ch.length - 3));
      const bonnes = ch.slice(d, d + 4).map((e) => e.titre);
      if (uniques(bonnes).length < 4) continue;
      let montre = melanger(bonnes, rnd);
      if (montre.every((t, i) => t === bonnes[i])) montre = [...montre.slice(1), montre[0]];
      const ordre = bonnes.map((t) => montre.indexOf(t));
      const juste = ordre.join(',');
      // Des ordres faux mais plausibles : deux voisins échangés, ou un ordre tiré au hasard.
      const leurres = new Set();
      for (let k = 0; k < 3; k += 1) { const x = [...ordre]; [x[k], x[k + 1]] = [x[k + 1], x[k]]; leurres.add(x.join(',')); }
      for (let k = 0; k < 6; k += 1) leurres.add(melanger(ordre, rnd).join(','));
      leurres.delete(juste);
      const q = choix(juste, [...leurres], rnd);
      if (!q) continue;
      out.push({
        type: 'ordre', agent: c.agent, workflow: w.nom, etapes: montre, ordre,
        options: q.options.map((s) => s.split(',').map(Number)), bonne: q.bonne,
      });
    }
  }
  return melanger(out, rnd).slice(0, PAR_FAMILLE);
}

/* « Le fichier brûlant » : dans un dépôt, le fichier touché par le plus de merge requests ces
   trente jours, touché au moins deux fois. Une égalité en tête n'empêche pas la question : on en
   garde UN, et les leurres sont pris parmi les fichiers strictement moins touchés — jamais deux
   bonnes réponses. `compte` donne le chiffre de chaque option, pour la révélation. */
function questionsBrulant(fichiers, rnd) {
  const parProjet = new Map();
  for (const f of fichiers) {
    if (!parProjet.has(f.projet)) parProjet.set(f.projet, []);
    parProjet.get(f.projet).push(f);
  }
  const out = [];
  for (const [projet, liste] of melanger([...parProjet], rnd)) {
    const haut = Math.max(...liste.map((f) => f.mrs));
    if (haut < 2) continue;
    const tete = liste.filter((f) => f.mrs === haut);
    const elu = tete[Math.floor(rnd() * tete.length)];
    const q = choix(elu.path, liste.filter((f) => f.mrs < haut).map((f) => f.path), rnd);
    if (!q) continue;
    const n = new Map(liste.map((f) => [f.path, f.mrs]));
    out.push({ type: 'brulant', projet, jours: 30, ...q, compte: q.options.map((p) => n.get(p) || 0) });
    if (out.length >= PAR_FAMILLE) break;
  }
  return out;
}

/* « Qui appelle qui ? » : vrai ou faux, d'après les flèches de la carte des services. Une fois
   sur deux une vraie flèche ; sinon une paire SANS flèche dans ce sens — de préférence la flèche
   à l'envers, le piège le plus instructif. `bonne` : 0 = vrai, 1 = faux. */
function questionsAppel(appels, rnd) {
  const cle = (a, b) => `${a}\u0000${b}`;
  const existe = new Map(appels.map((x) => [cle(x.de, x.vers), x]));
  const noeuds = uniques(appels.flatMap((x) => [x.de, x.vers]));
  if (appels.length < 1 || noeuds.length < 2) return [];
  const faux = [];
  for (const x of appels) if (!existe.has(cle(x.vers, x.de))) faux.push({ de: x.vers, vers: x.de, inverse: x });
  for (const a of noeuds) for (const b of noeuds) {
    if (a !== b && !existe.has(cle(a, b)) && !existe.has(cle(b, a))) faux.push({ de: a, vers: b, inverse: null });
  }
  const vrais = melanger(appels, rnd);
  const fauxM = [...melanger(faux.filter((f) => f.inverse), rnd), ...melanger(faux.filter((f) => !f.inverse), rnd)];
  const out = [];
  for (let k = 0; out.length < PAR_FAMILLE && (k < vrais.length || k < fauxM.length); k += 1) {
    const premierVrai = rnd() < 0.5;
    for (const vrai of premierVrai ? [true, false] : [false, true]) {
      if (out.length >= PAR_FAMILLE) break;
      if (vrai && vrais[k]) out.push({ type: 'appel', de: vrais[k].de, vers: vrais[k].vers, moyen: vrais[k].moyen || '', options: ['vrai', 'faux'], bonne: 0 });
      if (!vrai && fauxM[k]) {
        const f = fauxM[k];
        out.push({ type: 'appel', de: f.de, vers: f.vers, options: ['vrai', 'faux'], bonne: 1,
          inverse: f.inverse ? { de: f.inverse.de, vers: f.inverse.vers, moyen: f.inverse.moyen || '' } : null });
      }
    }
  }
  return out;
}

/* LES FLÈCHES D'UNE PAGE DU DOCUMENTALISTE. Deux écritures : le `flowchart` Mermaid qu'on lui
   demande (`api_core[api-core] -->|REST| billing[billing]`, `a -- REST --> b`), et la liste à
   puces qu'il écrit parfois (`- webapp → api-core (HTTP)`). Un nœud se nomme par son libellé
   quand il en a un. Ce qu'on ne sait pas lire est ignoré, jamais deviné. */
const FORME = /(\w+)\s*(\[\(|\(\[|\[\[|\(\(|\[|\(|\{)\s*"?([^\]\)\}"]*?)"?\s*(\)\]|\]\)|\]\]|\)\)|\]|\)|\})/g;
function appelsDe(texte) {
  const out = [];
  const lignes = String(texte || '').split('\n');
  let mermaid = false;
  let flow = false;
  let libelles = new Map();
  const nom = (id) => libelles.get(id) || id;
  for (const brute of lignes) {
    const l = brute.trim();
    if (/^```\s*mermaid/i.test(l)) { mermaid = true; flow = false; libelles = new Map(); continue; }
    if (mermaid && l.startsWith('```')) { mermaid = false; continue; }
    if (mermaid) {
      if (/^(flowchart|graph)\b/i.test(l)) { flow = true; continue; }
      if (!flow) continue;
      const sansFormes = l.replace(FORME, (m, id, o, lib) => { if (lib.trim()) libelles.set(id, lib.trim()); return id; });
      let m = sansFormes.match(/^(\w+)\s*(?:-->|==>|-\.->)\s*(?:\|([^|]*)\|\s*)?(\w+)\s*;?$/);
      if (!m) {
        const m2 = sansFormes.match(/^(\w+)\s*(?:--|==|-\.)\s*([^>]+?)\s*(?:-->|==>|\.->)\s*(\w+)\s*;?$/);
        if (m2) m = m2;
      }
      if (m) out.push({ de: m[1], vers: m[3], moyen: (m[2] || '').trim(), mermaid: true });
      continue;
    }
    const b = l.match(/^(?:[-*]\s+)?`?([\w./@-]+)`?\s*(?:→|->|⟶)\s*`?([\w./@-]+)`?\s*(?:\(([^)]*)\))?\s*$/);
    if (b) out.push({ de: b[1], vers: b[2], moyen: (b[3] || '').trim() });
  }
  // Les identifiants Mermaid prennent leur libellé, une fois tout le bloc lu (un nœud peut être nommé plus bas).
  return out.map((x) => (x.mermaid ? { de: nom(x.de), vers: nom(x.vers), moyen: x.moyen } : x))
    .filter((x) => x.de && x.vers && x.de !== x.vers);
}

/* Toutes les familles, entrelacées : on ne joue pas trois fois la même d'affilée. */
function construire({ cartes = [], fichiers = [], recents = [], appels = [], extrait = () => null, rnd = Math.random } = {}) {
  const familles = [
    questionsEtape(cartes, rnd),
    cartes.length ? questionsCode(cartes, fichiers, extrait, rnd) : questionsDepot(fichiers, rnd),
    questionsRegle(cartes, rnd),
    questionsOrdre(cartes, rnd),
    questionsBrulant(recents, rnd),
    questionsAppel(dedoublonner(appels), rnd),
  ].map((f) => f.slice(0, PAR_FAMILLE)).filter((f) => f.length);
  const ordreFamilles = melanger(familles, rnd);
  const out = [];
  for (let k = 0; k < PAR_FAMILLE; k += 1) for (const f of ordreFamilles) if (f[k]) out.push(f[k]);
  return out;
}
function dedoublonner(appels) {
  const vus = new Set();
  return appels.filter((x) => { const k = `${x.de}\u0000${x.vers}`; if (vus.has(k)) return false; vus.add(k); return true; });
}

module.exports = { construire, chemin, appelsDe, melanger, parlant, PAR_FAMILLE };
