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
 *
 * LES COMPOSANTS, pour la vue d'ensemble : chaque écran, route, job, stockage ou service tiers
 * que les workflows traversent, dessiné UNE fois dans le couloir de sa couche, et chaque
 * workflow devient un chemin numéroté à travers eux. Un composant sans preuve n'existe pas ;
 * une étape qui ne nomme pas le sien (ou en nomme un inconnu) est rattachée à un composant
 * DÉDUIT du chemin du fichier qu'elle cite — c'est aussi ce qui donne une vue d'ensemble à
 * une carte d'avant les composants. Les composants déduits sont recalculés à chaque lecture,
 * jamais repris du JSON rangé.
 */
const fs = require('node:fs');
const path = require('node:path');

const TYPES = ['action', 'ia', 'decision', 'attente', 'git', 'forge', 'donnees', 'notification', 'fin'];
const NATURES = ['succes', 'echec', 'annulation', 'attente'];
const MAX = { workflows: 20, etapes: 16, regles: 6, preuves: 4, transitions: 60, texte: 600, composants: 30 };
// Les couloirs de la vue d'ensemble, dans l'ordre où ils se lisent ; `autre` n'est que pour les déduits.
const COUCHES = ['ecran', 'api', 'async', 'donnees', 'externe'];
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

/* Une preuve : l'objet `{ projet, fichier, ligne, symbole }`, ou la citation `chemin:ligne`
   qu'un agent écrit parfois à la place. `null` sans fichier. */
function preuveDe(p) {
  if (typeof p === 'string') {
    const m = p.trim().match(/^(.+?):(\d+)$/);
    p = m ? { fichier: m[1], ligne: m[2] } : null;
  }
  if (!p || typeof p !== 'object') return null;
  const out = {
    projet: txt(p.projet, 200),
    fichier: txt(p.fichier, 300),
    ligne: Math.max(0, Math.trunc(Number(p.ligne) || 0)),
    symbole: txt(p.symbole, 120),
    /* Gardé pour RELIRE une carte rangée (`relire`) ; à l'ingestion, `verifierPreuves` le
       réécrit pour chaque preuve — un agent qui écrirait `ok: true` n'obtient rien. */
    ok: p.ok === true,
  };
  return out.fichier ? out : null;
}

function etapeDe(e, ids) {
  let id = txt(e.id, 20) || `e${ids.size + 1}`;
  while (ids.has(id)) id += 'b';
  ids.add(id);
  const composant = slug(e.composant);
  return {
    id,
    titre: txt(e.titre, 80) || id,
    type: TYPES.includes(e.type) ? e.type : 'action',
    explication: txt(e.explication),
    regles: liste(e.regles, MAX.regles, 300),
    preuves: tableau(e.preuves).slice(0, MAX.preuves).map(preuveDe).filter(Boolean),
    ...(composant ? { composant } : {}),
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
function verifierPreuves(workflows, dirs, composants = []) {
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
  const verifier = (p) => {
    const projet = dirs.has(p.projet) ? p.projet : seul;
    if (projet) p.projet = projet;
    const norm = path.posix.normalize(String(p.fichier).replace(/\\/g, '/')).replace(/^\.\//, '');
    p.fichier = norm;
    const dir = projet ? dirs.get(projet) : null;
    const L = dir && !norm.startsWith('/') && !norm.split('/').includes('..') ? lignesDe(path.join(dir, norm)) : null;
    if (!L || p.ligne < 1 || p.ligne > L.length) { p.ok = false; return; }
    if (!p.symbole) { p.ok = true; return; }
    const zone = L.slice(Math.max(0, p.ligne - 1 - FENETRE), p.ligne + FENETRE).join('\n');
    p.ok = zone.includes(p.symbole)
      || p.symbole.split(/[\s.()#:,;'"`{}[\]]+/).filter((x) => x.length > 3).some((x) => zone.includes(x));
  };
  for (const w of workflows || []) for (const e of w.etapes) e.preuves.forEach(verifier);
  // Même contrôle pour la preuve d'un composant : un composant qui ne tient pas se voit aussi.
  for (const c of composants || []) if (c.preuve) verifier(c.preuve);
  return workflows;
}

/* LES COMPOSANTS rendus par l'agent : bornés, chacun avec sa preuve (sans elle, il disparaît),
   sa couche dans la liste fermée (inconnue → `externe`). Un composant marqué `derive` vient
   d'un JSON rangé : on l'ignore, il sera recalculé. Retire aux étapes la référence à un
   composant qui n'existe pas — `rattacher` leur en déduira un. */
function normaliserComposants(brut, workflows) {
  const out = [];
  const vus = new Set();
  const source = brut && !Array.isArray(brut) ? tableau(brut.composants) : [];
  for (const c of source) {
    if (out.length >= MAX.composants) break;
    if (!c || typeof c !== 'object' || c.derive) continue;
    const preuve = preuveDe(c.preuve || tableau(c.preuves)[0]);
    if (!preuve) continue;
    let id = slug(c.id || c.nom) || `c${out.length + 1}`;
    while (vus.has(id)) id += '-2';
    vus.add(id);
    out.push({ id, nom: txt(c.nom, 60) || id, couche: COUCHES.includes(c.couche) ? c.couche : 'externe', role: txt(c.role, 300), preuve });
  }
  for (const w of workflows || []) for (const e of w.etapes) if (e.composant && !vus.has(e.composant)) delete e.composant;
  return out;
}

/* LA COUCHE D'UN FICHIER, par son chemin : de quoi tracer une vue d'ensemble quand l'agent n'a
   pas nommé le composant. Grossier par construction — c'est une heuristique, et l'écran dit que
   le composant est déduit. L'ordre compte : `public/js/ecrans/jobs/` est un écran, pas un job. */
function coucheDuChemin(fichier) {
  const f = String(fichier || '').toLowerCase().replace(/\\/g, '/');
  const segs = f.split('/');
  const dossiers = segs.slice(0, -1);
  const a = (re) => dossiers.some((d) => re.test(d)) || re.test(segs[segs.length - 1].replace(/\.[^.]+$/, ''));
  if (/\.(jsx|tsx|vue|svelte|html?|css|scss|less)$/.test(f) || /^(public|front|frontend|web|webapp|ui|static|www|app-front)$/.test(dossiers[0] || '')) return 'ecran';
  if (a(/^(jobs?|queues?|workers?|cron|crons|scheduler|schedulers?|tasks?|events?|consumers?|listeners?|batch|batches)$/)) return 'async';
  if (a(/^(db|database|databases|schema|schemas|migrations?|models?|repositor(y|ies)|stores?|storage|cache|sql|prisma|entities|dao|data)$/)) return 'donnees';
  if (a(/^(forge|forges|clients?|sdk|integrations?|gateways?|adapters?|providers?|external|vendors?|third[-_]?party)$/)) return 'externe';
  if (a(/^(routes?|controllers?|handlers?|api|apis|endpoints?|server|resources?|rest|graphql|app)$/)) return 'api';
  if (a(/^(components?|pages?|views?|screens?|ecrans?|cli|bin|commands?|templates?)$/)) return 'ecran';
  return 'autre';
}

/* Rattache chaque étape à un composant. Celle qui n'en a pas reçoit un composant DÉDUIT de sa
   première preuve (son dossier, sur trois niveaux au plus, dans sa couche par le chemin) ;
   celle qui ne cite aucun fichier — une fin, souvent — se passe où se passait l'étape d'où elle
   vient. Rend la liste complète : ceux de l'agent, puis les déduits (`derive: true`). */
function rattacher(workflows, composants) {
  const tous = [...composants];
  const parId = new Map(tous.map((c) => [c.id, c]));
  const projets = new Set((workflows || []).flatMap((w) => w.etapes.flatMap((e) => e.preuves.map((p) => p.projet))).filter(Boolean));
  for (const w of workflows || []) {
    for (const e of w.etapes) {
      if (e.composant) continue;
      const p = e.preuves.find((x) => x.ok) || e.preuves[0];
      if (!p) continue;
      const segs = p.fichier.split('/');
      let dossier = segs.length > 1 ? segs.slice(0, Math.min(3, segs.length - 1)).join('/') : segs[0];
      // Un fichier posé à la racine d'un dossier générique (`src/db.js`) est son propre composant.
      if (segs.length === 2 && /^(src|lib|app|server|source)$/i.test(segs[0])) dossier = p.fichier.replace(/\.[^./]+$/, '');
      const couche = coucheDuChemin(p.fichier);
      const court = p.projet ? p.projet.split('/').pop() : '';
      const id = slug(`auto ${p.projet} ${couche} ${dossier}`) || 'auto';
      if (!parId.has(id)) {
        const c = { id, nom: txt(projets.size > 1 && court ? `${court} · ${dossier}` : dossier, 60), couche, role: '', preuve: { ...p }, derive: true };
        parId.set(id, c); tous.push(c);
      }
      e.composant = id;
    }
    // Les étapes sans fichier : le composant de leur prédécesseur, transitions d'abord, ordre ensuite.
    for (let tour = 0; tour < w.etapes.length; tour += 1) {
      let change = false;
      w.etapes.forEach((e, i) => {
        if (e.composant) return;
        const t = w.transitions.find((x) => x.vers === e.id && (w.etapes.find((y) => y.id === x.de) || {}).composant);
        const avant = t ? w.etapes.find((y) => y.id === t.de) : null;
        const prec = avant || (i > 0 && w.etapes[i - 1].composant ? w.etapes[i - 1] : null);
        if (prec) { e.composant = prec.composant; change = true; }
      });
      if (!change) break;
    }
  }
  return tous;
}

/* Du JSON (brut ou rangé) à la carte servie : workflows, composants rattachés, statistiques.
   `dirs` donné : chaque preuve est rouverte (ingestion) ; absent : celles du JSON sont gardées. */
function assembler(brut, dirs = null) {
  const workflows = normaliser(brut);
  const composants = normaliserComposants(brut, workflows);
  if (dirs) verifierPreuves(workflows, dirs, composants);
  return { workflows, composants: rattacher(workflows, composants), stats: stats(workflows) };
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
  return assembler(brut, dirs);
}

/* RELIRE une carte rangée, avant de la servir : celle d'une version venue du dépôt partagé n'est
   pas passée par l'ingestion de CE poste. Même bornes, mêmes listes blanches — l'écran ne reçoit
   jamais un type ou une nature qu'il n'a pas prévus. */
function relire(json) {
  let v = null;
  try { v = JSON.parse(String(json || '')); } catch { v = null; }
  if (!v || typeof v !== 'object') return null;
  const carte = assembler(v);
  return carte.workflows.length ? carte : null;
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
      composant: '<id du composant où se passe l’étape>',
    }],
    transitions: [{ de: 'e1', vers: 'e2', libelle: '<condition courte>', async: false }],
    issues: [{ etape: '<id d’une étape fin>', nature: 'succes|echec|annulation|attente' }],
    attention: ['<coût IA, écriture chez les autres, irréversible, fragile…>'],
    liens: [{ vers: '<id d’un autre workflow>', libelle: '<déclenche, alimente…>' }],
  }],
  composants: [{
    id: '<kebab-case>', nom: '<2 à 5 mots>', couche: COUCHES.join('|'), role: '<1 phrase>',
    preuve: { projet: '<projet>', fichier: '<chemin dans le dépôt>', ligne: 1, symbole: '<texte présent sur cette ligne>' },
  }],
});

module.exports = {
  lire, normaliser, normaliserComposants, coucheDuChemin, rattacher, assembler, verifierPreuves, stats, construire, relire,
  sansPreuve, GABARIT, TYPES, NATURES, COUCHES, MAX,
};
