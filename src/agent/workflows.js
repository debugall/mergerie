'use strict';
/* LA CARTE DES WORKFLOWS d'un agent de domaine.
 *
 * Le document de connaissance dit OÙ est le sujet ; la carte des workflows dit CE QU'IL FAIT :
 * chaque parcours fonctionnel (un déclencheur → un résultat observable) en diagramme d'état,
 * avec ses décisions, ses boucles, ses passages par la file et ses fins. C'est le cartographe
 * qui l'écrit — seul quelque chose qui comprend le code sait dire « ici on refuse parce que la
 * branche d'un collègue réécrirait les consignes de l'agent » — dans un bloc `<<<WORKFLOWS>>>`.
 *
 * Ce module ne fait confiance à ce bloc pour rien :
 *   — `normaliser` le ramène à une forme bornée (tailles, types, identifiants, transitions qui
 *     relient des étapes existantes), parce qu'un JSON d'agent est une donnée, pas un contrat ;
 *   — `verifierPreuves` ROUVRE chaque preuve `projet / fichier:ligne` sous le clone et cherche
 *     son symbole autour de la ligne : une étape qu'aucune preuve ne tient se voit à l'écran.
 * Même règle que les chemins de la carte (`knowledge.verifierChemins`) : la marque est posée
 * par le code, sur le texte de l'agent — c'est ce qui la rend fiable.
 */
const fs = require('node:fs');
const path = require('node:path');

const TYPES = ['action', 'ia', 'decision', 'attente', 'git', 'forge', 'donnees', 'notification', 'fin'];
const NATURES = ['succes', 'echec', 'annulation', 'attente'];
const MAX = { workflows: 20, etapes: 16, regles: 6, preuves: 4, transitions: 60, texte: 600 };
// Autour de la ligne citée, combien de lignes on lit pour y trouver le symbole.
const FENETRE = 15;

const txt = (v, n = MAX.texte) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);
const tableau = (v) => (Array.isArray(v) ? v : []);
const liste = (v, n, lg) => tableau(v).map((x) => txt(x, lg)).filter(Boolean).slice(0, n);
const slug = (s) => txt(s, 60).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/* Le contenu du bloc : du JSON, parfois enveloppé d'une clôture Markdown que l'agent a ajoutée
   par habitude. Illisible = `null`, jamais une exception — le run vaut mieux que son protocole. */
function lire(bloc) {
  const s = String(bloc || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch { return null; }
}

function etapeDe(e, ids) {
  let id = txt(e.id, 20) || `e${ids.size + 1}`;
  while (ids.has(id)) id += 'b';
  ids.add(id);
  return {
    id,
    titre: txt(e.titre, 80) || id,
    type: TYPES.includes(e.type) ? e.type : 'action',
    explication: txt(e.explication),
    regles: liste(e.regles, MAX.regles, 300),
    preuves: tableau(e.preuves).slice(0, MAX.preuves).filter((p) => p && typeof p === 'object').map((p) => ({
      projet: txt(p.projet, 200),
      fichier: txt(p.fichier, 300),
      ligne: Math.max(0, Math.trunc(Number(p.ligne) || 0)),
      symbole: txt(p.symbole, 120),
      /* Gardé pour RELIRE une carte rangée (`relire`) ; à l'ingestion, `verifierPreuves` le
         réécrit pour chaque preuve — un agent qui écrirait `ok: true` n'obtient rien. */
      ok: p.ok === true,
    })).filter((p) => p.fichier),
  };
}

function normaliser(brut) {
  const source = Array.isArray(brut) ? brut : tableau(brut && brut.workflows);
  const vus = new Set();
  const out = [];
  for (const w of source.slice(0, MAX.workflows)) {
    if (!w || typeof w !== 'object') continue;
    const ids = new Set();
    const etapes = tableau(w.etapes).slice(0, MAX.etapes).filter((e) => e && typeof e === 'object').map((e) => etapeDe(e, ids));
    if (!etapes.length) continue;
    let id = slug(w.id || w.nom) || `w${out.length + 1}`;
    while (vus.has(id)) id += '-2';
    vus.add(id);
    out.push({
      id,
      nom: txt(w.nom, 80) || id,
      but: txt(w.but),
      declencheur: txt(w.declencheur, 400),
      resultat: txt(w.resultat, 400),
      etapes,
      // Une transition vers une étape qui n'existe pas dessinerait une flèche vers rien.
      transitions: tableau(w.transitions).filter((t) => t && ids.has(String(t.de)) && ids.has(String(t.vers)))
        .slice(0, MAX.transitions)
        .map((t) => ({ de: String(t.de), vers: String(t.vers), libelle: txt(t.libelle, 120), async: !!(t.async || t.asynchrone) })),
      issues: tableau(w.issues).filter((i) => i && ids.has(String(i.etape)) && NATURES.includes(i.nature))
        .map((i) => ({ etape: String(i.etape), nature: i.nature })),
      attention: liste(w.attention, 4, 300),
      liens: tableau(w.liens).filter((l) => l && typeof l === 'object')
        .map((l) => ({ vers: slug(l.vers), libelle: txt(l.libelle, 120) })).filter((l) => l.vers),
    });
  }
  const connus = new Set(out.map((w) => w.id));
  for (const w of out) w.liens = w.liens.filter((l) => connus.has(l.vers) && l.vers !== w.id);
  return out;
}

/* ROUVRIR CHAQUE PREUVE. `dirs` : projet → dossier du clone. Une preuve tient si le fichier
   existe sous le clone (jamais ailleurs : `..` et chemins absolus refusés), si la ligne existe,
   et si son symbole se lit à moins de FENETRE lignes — une ligne décalée de trois par un commit
   récent reste une preuve, un symbole inventé non. Sans projet nommé et avec un seul dépôt, la
   preuve est rattachée à ce dépôt. Annote `ok` sur place et rend la liste. */
function verifierPreuves(workflows, dirs) {
  const cache = new Map();
  const lignesDe = (f) => {
    if (!cache.has(f)) {
      let v = null;
      try { v = fs.readFileSync(f, 'utf8').split('\n'); } catch { v = null; }
      cache.set(f, v);
    }
    return cache.get(f);
  };
  const seul = dirs.size === 1 ? [...dirs.keys()][0] : null;
  for (const w of workflows || []) {
    for (const e of w.etapes) {
      for (const p of e.preuves) {
        const projet = dirs.has(p.projet) ? p.projet : seul;
        if (projet) p.projet = projet;
        const norm = path.posix.normalize(String(p.fichier).replace(/\\/g, '/')).replace(/^\.\//, '');
        p.fichier = norm;
        const dir = projet ? dirs.get(projet) : null;
        const L = dir && !norm.startsWith('/') && !norm.split('/').includes('..') ? lignesDe(path.join(dir, norm)) : null;
        if (!L || p.ligne < 1 || p.ligne > L.length) { p.ok = false; continue; }
        if (!p.symbole) { p.ok = true; continue; }
        const zone = L.slice(Math.max(0, p.ligne - 1 - FENETRE), p.ligne + FENETRE).join('\n');
        p.ok = zone.includes(p.symbole)
          || p.symbole.split(/[\s.()#:,;'"`{}[\]]+/).filter((x) => x.length > 3).some((x) => zone.includes(x));
      }
    }
  }
  return workflows;
}

/* Une FIN sans preuve citée n'est pas suspecte : « la notification est reçue » ne tient sur aucune
   ligne de code. Une fin qui en cite et dont aucune ne tient, si. */
const sansPreuve = (e) => (e.preuves.length ? !e.preuves.some((p) => p.ok) : e.type !== 'fin');

function stats(workflows) {
  const etapes = (workflows || []).flatMap((w) => w.etapes);
  const preuves = etapes.flatMap((e) => e.preuves);
  return {
    workflows: (workflows || []).length,
    etapes: etapes.length,
    preuves: preuves.length,
    preuves_ok: preuves.filter((p) => p.ok).length,
    // Une étape qu'aucune preuve ne tient : l'écran la marque, le CTO la lit avec réserve.
    sans_preuve: etapes.filter(sansPreuve).length,
  };
}

/* Du bloc brut à ce qu'on range : `null` si le bloc est absent ou illisible. */
function construire(bloc, dirs) {
  const brut = lire(bloc);
  if (!brut) return null;
  const workflows = verifierPreuves(normaliser(brut), dirs);
  return { workflows, stats: stats(workflows) };
}

/* RELIRE une carte rangée, avant de la servir : celle d'une version venue du dépôt partagé n'est
   pas passée par l'ingestion de CE poste. Même bornes, mêmes listes blanches — l'écran ne reçoit
   jamais un type ou une nature qu'il n'a pas prévus. */
function relire(json) {
  let v = null;
  try { v = JSON.parse(String(json || '')); } catch { v = null; }
  if (!v || typeof v !== 'object') return null;
  const liste = normaliser(v);
  return liste.length ? { workflows: liste, stats: stats(liste) } : null;
}

/* Le gabarit du bloc, envoyé au cartographe tel quel : c'est un contrat de machine, comme
   l'en-tête `<<<AGENT>>>`. Les noms de champs sont ceux que `normaliser` lit. */
const GABARIT = JSON.stringify({
  workflows: [{
    id: '<kebab-case>', nom: '<3 à 7 mots>', but: '<1 à 2 phrases>', declencheur: '<écran → bouton, échéance, événement…>',
    resultat: '<ce qui existe ou a changé à la fin>',
    etapes: [{
      id: 'e1', titre: '<2 à 6 mots>', type: 'action|ia|decision|attente|git|forge|donnees|notification|fin',
      explication: '<1 à 2 phrases : ce qui se passe et pourquoi>', regles: ['<règle avec ses valeurs>'],
      preuves: [{ projet: '<projet>', fichier: '<chemin dans le dépôt>', ligne: 1, symbole: '<texte présent sur cette ligne>' }],
    }],
    transitions: [{ de: 'e1', vers: 'e2', libelle: '<condition courte>', async: false }],
    issues: [{ etape: '<id d’une étape fin>', nature: 'succes|echec|annulation|attente' }],
    attention: ['<coût IA, écriture chez les autres, irréversible, fragile…>'],
    liens: [{ vers: '<id d’un autre workflow>', libelle: '<déclenche, alimente…>' }],
  }],
});

module.exports = { lire, normaliser, verifierPreuves, stats, construire, relire, sansPreuve, GABARIT, TYPES, NATURES, MAX };
