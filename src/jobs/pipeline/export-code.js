'use strict';
/* L'EXPORT D'UN PIPELINE EN CODE AUTONOME (export-pipeline.md, lots 1 et 2). Le livrable est un dossier de code
   lisible, sans Mergerie ni dépendance : `pipeline.js` généré depuis le graphe, et ce que le kit (`export-kit/`)
   apporte — étapes, bibliothèque, page locale, tests, textes, consignes, gabarits.

   Étapes : 1) le pipeline (dernière version enregistrée) et sa validation ; 2) la RÉDUCTION du graphe — seuls les
   nœuds désactivés (traversés par leur première issue, comme le moteur) et ceux qu'on n'atteint pas partent ;
   3) les REFUS, tous collectés ; 4) la génération (`export-code-js.js` pour `pipeline.js`, `export-chemins.js`
   pour les tests, `verificateurs.json` depuis les vérificateurs de ce poste) ; 5) la copie du kit.

   Le kit est lu par un chemin relatif à `__dirname` : `node scripts/move-module.js` ne le corrige pas — déplacer ce
   fichier, c'est aussi corriger `KIT`. */
const fs = require('node:fs');
const path = require('node:path');
const i18n = require('../../core/i18n');
const { zipper } = require('../../core/zip');
const catalogue = require('./catalogue');
const depots = require('./depots');
const modele = require('./modele');
const donnees = require('./donnees');
const valeurs = require('./valeurs');
const { genererPipelineJs, traduireGabarit, constantesDe, CAS_SORTIES, SORTIES_KIT, uneLigne, nombreSur } = require('./export-code-js');
const { genererChemins, fichierChemins } = require('./export-chemins');

const { t } = i18n;
const KIT = path.join(__dirname, '..', '..', '..', 'export-kit');
const FORGES = ['gitlab', 'github'];
const LANGUES = ['fr', 'en'];
const EXPORTES = new Set(['declencheur.manuel', 'codage', 'review', 'condition', 'merge_request', 'jira', 'sortie', 'verification', 'diagnostic', 'tests', 'approbation']);
// Lot 1 traversait les nœuds de validation par une seule issue ; le lot 2 les exporte : plus aucun type n'est traversé.
const TRAVERSES = {};
// Le fichier d'étape du kit, par type de nœud ; et les étapes qu'une étape importe.
const ETAPES = {
  codage: 'coder', review: 'relire', merge_request: 'merge-request', jira: 'jira', sortie: 'notifier',
  verification: 'verifier', diagnostic: 'diagnostic', tests: 'tests', approbation: 'approbation',
};
const DEPEND = { 'merge-request': ['coder'], diagnostic: ['coder'], tests: ['coder'] };
// Les essais d'un côté rouge, à défaut d'une vérification qui en dit plus (verificateurs.json, `essais`).
const ESSAIS = 2;
const SAUTABLES = /^(champ-|entree-|variable-|condition-|sans-mr$|sans-session$|diagnostic-sans-verification$|lit-un-noeud-desactive$|suite-sans-codage$)/;

/* Traduire dans la langue de l'export, sans changer celle du serveur. */
function tl(lang, cle, vars) {
  const avant = i18n.getLang();
  try { i18n.setLang(lang); return t(cle, vars); } finally { i18n.setLang(avant); }
}
const nomDossier = (nom) => String(nom || 'pipeline').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'pipeline';

/* ---------- 2. La réduction du graphe (§ 3.2) ---------- */

function reduire(definition) {
  const noeuds = (definition.noeuds || []).filter((n) => n && n.cle != null);
  const parCle = new Map(noeuds.map((n) => [n.cle, n]));
  const fleches = (definition.fleches || []).filter((f) => f && !f.inactive && parCle.has(f.de) && parCle.has(f.vers));
  // Un nœud désactivé est sauté par le moteur : ici aussi, par sa première issue.
  const suivie = (n) => (Object.prototype.hasOwnProperty.call(TRAVERSES, n.type) ? TRAVERSES[n.type] : (n.inactif ? catalogue.premiereIssue(n.type) : undefined));
  const traverse = (n) => suivie(n) !== undefined;
  const resoudre = (cle, vus = new Set()) => {
    const n = parCle.get(cle);
    if (!n || vus.has(cle)) return [];
    if (!traverse(n)) return [cle];
    vus.add(cle);
    const issue = suivie(n);
    if (!issue) return [];
    return fleches.filter((f) => f.de === cle && f.issue === issue).flatMap((f) => resoudre(f.vers, vus));
  };
  const nouvelles = [];
  for (const f of fleches) {
    if (traverse(parCle.get(f.de))) continue;
    const cibles = [...new Set(resoudre(f.vers))];
    cibles.forEach((c, i) => {
      const g = { id: cibles.length > 1 ? `${f.id}-${i + 1}` : f.id, de: f.de, issue: f.issue, vers: c };
      if (f.max != null) g.max = f.max;
      if (f.libelle) g.libelle = f.libelle;
      if (f.epuisee) { const e = resoudre(f.epuisee); if (e.length) g.epuisee = e[0]; }
      if (!nouvelles.some((x) => x.de === g.de && x.issue === g.issue && x.vers === g.vers)) nouvelles.push(g);
    });
  }
  const depart = noeuds.find((n) => (catalogue.declaration(n.type) || {}).famille === 'declencheur');
  const atteints = new Set(depart ? [depart.cle] : []);
  for (let change = true; change;) {
    change = false;
    for (const f of nouvelles) if (atteints.has(f.de) && !atteints.has(f.vers) && !traverse(parCle.get(f.vers))) { atteints.add(f.vers); change = true; }
  }
  const gardes = noeuds.filter((n) => atteints.has(n.cle) && !traverse(n));
  const garde = new Set(gardes.map((n) => n.cle));
  return {
    depart,
    noeuds: gardes,
    fleches: nouvelles.filter((f) => garde.has(f.de) && garde.has(f.vers)).map((f) => (f.epuisee && !garde.has(f.epuisee) ? { ...f, epuisee: undefined } : f)),
    retires: noeuds.filter((n) => !garde.has(n.cle)).map((n) => ({ cle: n.cle, nom: n.nom || n.cle, type: n.type, raison: traverse(n) ? 'traverse' : 'inatteignable', issue: traverse(n) ? suivie(n) : null })),
  };
}

/* L'amont d'un nœud dans le graphe réduit, sans les flèches de boucle. */
function amontDe(g, cle) {
  const vus = new Set();
  const pile = [cle];
  while (pile.length) {
    const c = pile.pop();
    for (const f of g.fleches) if (f.max == null && f.vers === c && !vus.has(f.de)) { vus.add(f.de); pile.push(f.de); }
  }
  return vus;
}
/* Le codage `nouvelle` le plus proche en amont : celui dont l'amont est le plus grand. */
function codageAmont(g, cle) {
  const amont = amontDe(g, cle);
  const c = g.noeuds.filter((n) => amont.has(n.cle) && n.type === 'codage' && ((n.params || {}).mode || 'nouvelle') === 'nouvelle');
  return c.sort((a, b) => amontDe(g, b.cle).size - amontDe(g, a.cle).size)[0] || null;
}

/* ---------- 3. Les refus (§ 6.1), tous à la fois ---------- */

function refuser(p, g) {
  const refus = [];
  const de = (n, raison) => refus.push({ cle: n ? n.cle : null, nom: n ? (n.nom || n.cle) : '', raison });
  const definition = p.definition || {};
  const garde = new Set(g.noeuds.map((n) => n.cle));
  const retire = new Set(g.retires.map((r) => r.cle));
  // Un brouillon ne s'exporte pas — sauf ce qui ne touche que des nœuds retirés, ou ce poste (dépôts, vérificateurs).
  const v = donnees.valider(definition, { nom: p.name });
  const flecheDe = new Map((definition.fleches || []).map((f) => [f.id, f]));
  for (const e of v.erreurs) {
    if (/^inconnu-/.test(e.code)) continue;
    const cle = e.cle != null ? e.cle : (e.fleche != null && flecheDe.get(e.fleche) ? flecheDe.get(e.fleche).de : null);
    // Une erreur de RÉGLAGE d'un nœud retiré ne compte pas ; une erreur de structure (clé ou flèche en double,
    // borne invalide, cycle…) compte toujours, même sur un nœud retiré.
    if (cle != null && retire.has(cle) && SAUTABLES.test(e.code)) continue;
    // Une vérification sans vérificateur nommé joue tous ceux de verificateurs.json (vide : elle échoue, « rien à vérifier »).
    if (e.code === 'champ-obligatoire' && e.champ === 'verificateurs' && ((g.noeuds.find((n) => n.cle === cle) || {}).type === 'verification')) continue;
    de(cle != null ? g.noeuds.find((n) => n.cle === cle) || { cle, nom: cle } : null, e.message);
  }
  if (!g.depart) de(null, t('pl.code.refus.declencheur'));
  else if (g.depart.type !== 'declencheur.manuel') de(g.depart, t('pl.code.refus.declencheur'));
  for (const c of definition.formulaire || []) {
    if (c && !['ticket', 'perimetre', 'texte'].includes(c.type)) de(g.depart, t('pl.code.refus.form-type', { champ: c.cle, type: c.type }));
  }
  for (const n of g.noeuds) {
    const prm = n.params || {};
    if ((catalogue.declaration(n.type) || {}).famille === 'declencheur') continue;
    if (!EXPORTES.has(n.type)) { de(n, t('pl.code.refus.type', { type: catalogue.nomType(n.type) })); continue; }
    if (n.type === 'codage') {
      if (String(prm.profil || '').trim()) de(n, t('pl.code.refus.profil'));
      if (Array.isArray(prm.contexte) && prm.contexte.length) de(n, t('pl.code.refus.contexte'));
      if (prm.plan_d_abord === true) de(n, t('pl.code.refus.plan'));
    }
    if (n.type === 'merge_request' && prm.variante === 'merger') de(n, t('pl.code.refus.merger'));
    if (n.type === 'diagnostic' && prm.methode === 'skill') de(n, t('pl.code.refus.skill'));
    if (n.type === 'verification') {
      for (const nom of prm.verificateurs || []) {
        const v = depots.verificateurExporte(nom);
        if (!v) de(n, t('pl.code.refus.verificateur-inconnu', { nom: uneLigne(nom) }));
        else if (!v.commandes.length) de(n, t('pl.code.refus.verificateur', { nom: v.nom }));
      }
    }
    if (n.type === 'sortie' && ['page', 'todo'].includes(prm.variante)) de(n, t('pl.code.refus.sortie-objet', { variante: prm.variante }));
    // Les entrées câblées sur un nœud retiré : recâblées sur le codage `nouvelle` le plus proche en amont.
    for (const [cleE, lien] of Object.entries(n.entrees || {})) {
      if (!lien || lien.de == null || garde.has(lien.de) || lien.de === 'depart') continue;
      if (retire.has(lien.de) && !codageAmont(g, n.cle)) de(n, t('pl.code.refus.entree', { entree: cleE }));
    }
  }
  // Variables de gabarit, conditions, flèches : ce que la génération saura écrire.
  for (const e of traduireGabarit.verifier(g, definition)) de(g.noeuds.find((n) => n.cle === e.cle), e.raison);
  if (!g.noeuds.some((n) => (catalogue.declaration(n.type) || {}).famille !== 'declencheur')) de(null, t('pl.code.refus.vide'));
  // Dédoublonnés, dans l'ordre du dessin.
  const vus = new Set();
  return refus.filter((r) => { const k = `${r.cle}|${r.raison}`; if (vus.has(k)) return false; vus.add(k); return true; });
}

/* Le graphe exporté (`pipeline.json`) : ce que le livrable lit, sans ce qui tient au poste (dépôts, profils, CLI). */
function grapheExporte(p, g) {
  const sansPoste = ({ depots, contexte, cli, profil, ...reste }) => reste; // eslint-disable-line no-unused-vars
  const entreesDe = (n) => {
    const out = {};
    for (const [k, l] of Object.entries(n.entrees || {})) {
      if (!l || l.de == null) continue;
      const amont = l.de === 'depart' || g.noeuds.some((x) => x.cle === l.de) ? l.de : (codageAmont(g, n.cle) || {}).cle;
      if (amont) out[k] = { de: amont, sortie: amont === l.de ? l.sortie : 'perimetre' };
    }
    return out;
  };
  return {
    nom: p.name,
    format: modele.FORMAT,
    formulaire: (p.definition.formulaire || []).filter((c) => c && c.cle).map((c) => ({ cle: c.cle, type: c.type, libelle: c.libelle || c.cle, obligatoire: !!c.obligatoire })),
    noeuds: g.noeuds.map((n) => ({ cle: n.cle, type: n.type, nom: n.nom || n.cle, col: n.col, lig: n.lig, params: sansPoste(n.params || {}), entrees: entreesDe(n) })),
    fleches: g.fleches.map((f) => Object.fromEntries(Object.entries(f).filter(([, x]) => x !== undefined))),
  };
}

/* ---------- 4. Les fichiers générés ---------- */

/* `verificateurs.json` : les vérificateurs que les vérifications nomment, avec leurs commandes de ce poste. Une
   vérification qui n'en nomme aucun joue tous ceux du fichier ; aucun nommé nulle part : le fichier est vide, et les
   vérifications échouent tant qu'on ne l'a pas rempli (README) — rien à vérifier n'est jamais un vert. `null` : le graphe n'a pas de vérification. */
function verificateursExportes(graphe) {
  const verifs = graphe.noeuds.filter((n) => n.type === 'verification');
  if (!verifs.length) return null;
  const noms = [...new Set(verifs.flatMap((n) => (n.params || {}).verificateurs || []).map(String))];
  const liste = noms.map((nom) => depots.verificateurExporte(nom)).filter(Boolean);
  const essais = Math.max(...verifs.map((n) => Number((n.params || {}).essais) || ESSAIS));
  return { verificateurs: liste, essais: Math.min(5, essais) };
}

const echapSvg = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function grapheSvg(graphe) {
  const W = 220; const H = 110; const BW = 170; const BH = 46;
  const pos = new Map(graphe.noeuds.map((n) => [n.cle, { x: 20 + n.col * W, y: 20 + n.lig * H }]));
  const largeur = Math.max(...[...pos.values()].map((p) => p.x)) + BW + 40;
  const hauteur = Math.max(...[...pos.values()].map((p) => p.y)) + BH + 40;
  const lignes = [`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${largeur} ${hauteur}" width="${largeur}" height="${hauteur}" font-family="system-ui, sans-serif">`,
    '<defs><marker id="pointe" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="currentColor"/></marker></defs>'];
  for (const f of graphe.fleches) {
    const a = pos.get(f.de); const b = pos.get(f.vers);
    if (!a || !b) continue;
    let pts;
    if (b.x > a.x) pts = [[a.x + BW, a.y + BH / 2], [(a.x + BW + b.x) / 2, a.y + BH / 2], [(a.x + BW + b.x) / 2, b.y + BH / 2], [b.x, b.y + BH / 2]];
    else if (b.x === a.x) pts = [[a.x + BW / 2, a.y + (b.y > a.y ? BH : 0)], [b.x + BW / 2, b.y + (b.y > a.y ? 0 : BH)]];
    else { const bas = Math.max(a.y, b.y) + BH + 18; pts = [[a.x + BW / 2, a.y + BH], [a.x + BW / 2, bas], [b.x + BW / 2, bas], [b.x + BW / 2, b.y + BH]]; }
    lignes.push(`<polyline class="f" points="${pts.map((p) => p.join(',')).join(' ')}" marker-end="url(#pointe)"/>`);
    const etiquette = [f.libelle || (f.issue !== 'fait' ? f.issue : ''), f.max != null ? `↺ ×${f.max}` : ''].filter(Boolean).join(' ');
    if (etiquette) { const m = pts[Math.floor((pts.length - 1) / 2)]; lignes.push(`<text class="fl" x="${m[0] + 4}" y="${m[1] - 5}">${echapSvg(etiquette)}</text>`); }
  }
  for (const n of graphe.noeuds) {
    const p = pos.get(n.cle);
    lignes.push(`<g id="n-${echapSvg(n.cle)}" class="a-venir"><rect x="${p.x}" y="${p.y}" width="${BW}" height="${BH}" rx="10"/><text x="${p.x + BW / 2}" y="${p.y + BH / 2 + 5}" text-anchor="middle">${echapSvg(String(n.nom).slice(0, 24))}</text></g>`);
  }
  lignes.push('</svg>');
  return `${lignes.join('\n')}\n`;
}

/* Les blocs de `gabarits/env.<langue>.txt`, par nom. */
function blocs(texte) {
  const out = {};
  let cur = null;
  for (const l of texte.split('\n')) {
    const m = l.match(/^#@bloc (\S+)/);
    if (m) { cur = m[1]; out[cur] = []; continue; }
    if (cur) out[cur].push(l);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.join('\n').replace(/\n+$/, '')]));
}
function besoinJira(graphe) { return graphe.noeuds.some((n) => n.type === 'jira') || graphe.formulaire.some((c) => c.type === 'ticket'); }
function envExemple(graphe, { forge, langue, nbDepots, constantes }) {
  const b = blocs(fs.readFileSync(path.join(KIT, 'gabarits', `env.${langue}.txt`), 'utf8'));
  const statut = (graphe.noeuds.find((n) => n.type === 'jira' && (n.params || {}).variante === 'statut') || { params: {} }).params.statut || '';
  const depots = [];
  for (let i = 1; i <= Math.max(1, nbDepots); i += 1) depots.push(`DEPOT_${i}_URL=`, `DEPOT_${i}_BRANCHE_BASE=`);
  // Chaque substitution par une fonction : un `$&` dans un nom n'est pas interprété ; le texte de l'utilisateur sur une ligne.
  const parts = [b.entete.replace('{{NOM}}', () => uneLigne(graphe.nom)), b[`forge-${forge}`], b.depots.replace('{{DEPOTS}}', () => depots.join('\n'))];
  if (besoinJira(graphe)) parts.push(b.jira.replace('{{JIRA_STATUT_FIN}}', () => uneLigne(statut)));
  parts.push(b.agent);
  if (graphe.noeuds.some((n) => n.type === 'review')) parts.push(b.review);
  parts.push(b.notification);
  if (constantes.length) parts.push(b.constantes.replace('{{CONSTANTES}}', () => constantes.map((c) => `# ${c.nom}=${nombreSur(c.valeur, { entier: c.entier })}`).join('\n')));
  return `${parts.join('\n\n')}\n`;
}

/* Ce que fait chaque étape, dans l'ordre du graphe (une ligne par nœud). */
function etapesReadme(graphe, langue, constantes) {
  const cst = (nom) => (constantes.find((c) => c.nom === nom) || {}).valeur;
  return graphe.noeuds.map((n) => {
    const prm = n.params || {};
    const type = n.type === 'codage' ? `codage.${prm.mode || 'nouvelle'}` : ['merge_request', 'jira', 'sortie'].includes(n.type) ? `${n.type}.${prm.variante}` : n.type;
    const suite = (graphe.noeuds.find((x) => x.cle === prm.suite_de) || {}).nom || prm.suite_de;
    const regle = n.type === 'condition' ? valeurs.libelleCondition(prm.regle || {}, { nomDe: (c) => (graphe.noeuds.find((x) => x.cle === c) || {}).nom || c, lang: langue }) : '';
    const boucle = graphe.fleches.find((f) => f.de === n.cle && f.max != null);
    const texte = tl(langue, `pl.code.readme.${type}`, { suite, regle, mr: prm.mr || 'non' });
    const tours = boucle ? ` ${tl(langue, 'pl.code.readme.boucle', { vers: (graphe.noeuds.find((x) => x.cle === boucle.vers) || {}).nom, max: cst(`${constantesDe.nomCle(n.cle)}_TOURS_MAX`) || boucle.max, constante: `${constantesDe.nomCle(n.cle)}_TOURS_MAX` })}` : '';
    return `1. **${uneLigne(n.nom)}** (\`${uneLigne(n.cle)}\`) — ${uneLigne(texte)}${tours}`;
  }).join('\n');
}

function listeVerificateurs(fichier, langue) {
  if (!fichier) return tl(langue, 'pl.code.readme.sans-verification');
  if (!fichier.verificateurs.length) return tl(langue, 'pl.code.readme.verificateurs-vide');
  return fichier.verificateurs.map((v) => `- **${uneLigne(v.nom)}** — ${v.commandes.map((c) => `\`${uneLigne(c).replace(/`/g, "'")}\``).join(', ')} (${tl(langue, 'pl.code.readme.verificateur-delai', { s: v.delai_s })}${v.rejouer_sur_base ? `, ${tl(langue, 'pl.code.readme.verificateur-base')}` : ''})`).join('\n');
}

function readme(graphe, { forge, langue, retires, nonProuves, constantes, verificateurs = null }) {
  const gabarit = fs.readFileSync(path.join(KIT, 'gabarits', `README.${langue}.md`), 'utf8');
  const listeRetires = retires.length
    ? retires.map((r) => `- **${uneLigne(r.nom)}** (\`${uneLigne(r.cle)}\`, ${catalogue.nomType(r.type)}) — ${tl(langue, `pl.code.retire.${r.raison}`, { issue: r.issue || '' })}`).join('\n')
    : tl(langue, 'pl.code.readme.aucun-retire');
  const listeNonProuves = nonProuves.length
    ? nonProuves.map((x) => `- **${uneLigne(x.nom || x.noeud)}** (\`${uneLigne(x.noeud)}\`), ${tl(langue, 'pl.code.readme.issue')} \`${x.issue}\` — ${x.raison}`).join('\n')
    : tl(langue, 'pl.code.readme.tout-prouve');
  return gabarit
    .replace(/\{\{NOM\}\}/g, () => uneLigne(graphe.nom))
    .replace('{{FORGE}}', () => (forge === 'gitlab' ? 'GitLab' : 'GitHub'))
    .replace('{{JIRA_PREREQUIS}}', () => (besoinJira(graphe) ? tl(langue, 'pl.code.readme.jira-prerequis') : ''))
    .replace('{{ETAPES}}', () => etapesReadme(graphe, langue, constantes))
    .replace('{{RETIRES}}', () => listeRetires)
    .replace('{{VERIFICATEURS}}', () => listeVerificateurs(verificateurs, langue))
    .replace('{{NON_PROUVES}}', () => listeNonProuves);
}

/* ---------- 5. La copie du kit ---------- */

const lireKit = (rel) => fs.readFileSync(path.join(KIT, rel));
const jsDe = (dossier) => fs.readdirSync(path.join(KIT, dossier)).filter((f) => f.endsWith('.js') || f.endsWith('.json')).sort();

function fichiersDuKit(graphe, { forge, langue }) {
  const out = [];
  const types = new Set(graphe.noeuds.map((n) => n.type));
  const etapes = new Set();
  const ajouterEtape = (e) => { if (etapes.has(e)) return; etapes.add(e); for (const d of DEPEND[e] || []) ajouterEtape(d); };
  for (const type of types) if (ETAPES[type]) ajouterEtape(ETAPES[type]);
  for (const e of [...etapes].sort()) out.push({ chemin: `etapes/${e}.js`, contenu: lireKit(`etapes/${e}.js`) });
  for (const f of jsDe('lib')) {
    if (/^forge-(gitlab|github)\.js$/.test(f) && f !== `forge-${forge}.js`) continue;
    if (f === 'forge.js') { out.push({ chemin: 'lib/forge.js', contenu: lireKit('lib/forge.js').toString().replace(/forge-gitlab/g, `forge-${forge}`) }); continue; }
    out.push({ chemin: `lib/${f}`, contenu: lireKit(`lib/${f}`) });
  }
  out.push({ chemin: 'lib/textes.json', contenu: lireKit(`textes/${langue}.json`) });
  for (const f of fs.readdirSync(path.join(KIT, 'regles', langue)).sort()) out.push({ chemin: `regles/${f}`, contenu: lireKit(`regles/${langue}/${f}`) });
  out.push({ chemin: 'ui/index.html', contenu: lireKit('ui/index.html') }, { chemin: 'ui/serveur.js', contenu: lireKit('ui/serveur.js') });
  for (const f of jsDe('test')) out.push({ chemin: `test/${f}`, contenu: lireKit(`test/${f}`) });
  const typesScenario = [...types].filter((x) => ETAPES[x]).sort();
  for (const x of typesScenario) out.push({ chemin: `test/scenarios/${x}.js`, contenu: lireKit(`test/scenarios/${x}.js`) });
  out.push({ chemin: 'lancer.sh', contenu: lireKit('gabarits/lancer.sh'), mode: 0o755 });
  // cmd.exe veut des fins de ligne CRLF ; le dépôt, lui, peut les normaliser en LF (.gitattributes) : posées ici.
  out.push({ chemin: 'lancer.cmd', contenu: lireKit('gabarits/lancer.cmd').toString().replace(/\r?\n/g, '\r\n') });
  out.push({ chemin: '.gitignore', contenu: lireKit('gabarits/gitignore.txt') });
  return out;
}
/* Ce que chaque type d'étape déclare pour les tests (`test/scenarios/<type>.js`), lu dans le kit. */
function scenariosDuKit() {
  const out = {};
  for (const type of Object.keys(ETAPES)) {
    const f = path.join(KIT, 'test', 'scenarios', `${type}.js`);
    // eslint-disable-next-line global-require, import/no-dynamic-require
    if (fs.existsSync(f)) { delete require.cache[require.resolve(f)]; out[type] = require(f); }
  }
  return out;
}

/* ---------- L'entrée ---------- */

function exiger(forge, langue) {
  if (!FORGES.includes(forge)) throw donnees.refus(t('pl.code.err.forge'));
  if (!LANGUES.includes(langue)) throw donnees.refus(t('pl.code.err.langue'));
}

/* Tout ce que l'export décide, sans rien écrire : le nom, les nœuds retirés, les refus, les chemins non prouvés. */
function preparer(uid, { forge, langue }) {
  exiger(forge, langue);
  const p = donnees.parUid(uid);
  if (!p) throw donnees.refus(t('pl.err.introuvable'), 404);
  const g = reduire(p.definition || {});
  const refus = refuser(p, g);
  const nom = nomDossier(p.name);
  const retires = g.retires;
  if (refus.length) return { p, g, nom, retires, refus, nonProuves: [] };
  const graphe = grapheExporte(p, g);
  const chemins = genererChemins(graphe, { scenarios: scenariosDuKit(), forge });
  return { p, g, nom, retires, refus, graphe, chemins, nonProuves: chemins.nonProuves };
}

/* L'aperçu que la modale appelle d'abord (`apercu=1`) : rien n'est généré, les refus y sont listés. */
function apercu(uid, opts) {
  const r = preparer(uid, opts);
  return {
    nom: r.nom,
    retires: r.retires.map((x) => ({ cle: x.cle, nom: x.nom, type: x.type, raison: t(`pl.code.retire.${x.raison}`, { issue: x.issue || '' }) })),
    non_prouvees: r.nonProuves.map((x) => ({ noeud: x.noeud, nom: x.nom, issue: x.issue, raison: x.raison })),
    // Les commandes qui partent dans verificateurs.json, telles quelles : à relire avant de les partager.
    verificateurs: r.graphe ? ((verificateursExportes(r.graphe) || {}).verificateurs || []).map((v) => ({ nom: v.nom, commandes: v.commandes })) : [],
    refus: r.refus,
  };
}

/** @returns {{ nom: string, fichiers: Array<{ chemin: string, contenu: Buffer|string, mode?: number }>, retires: string[] }} */
function exporterCode(uid, { forge, langue }) {
  const r = preparer(uid, { forge, langue });
  if (r.refus.length) throw donnees.refus(t('pl.code.err.refus', { n: r.refus.length, count: r.refus.length }), 400, { refus: r.refus });
  const { graphe } = r;
  const constantes = constantesDe(graphe);
  const nonProuves = r.nonProuves.map((x) => ({ ...x, raison: tl(langue, x.cleRaison, x.vars) }));
  const nbDepots = Math.max(1, ...graphe.noeuds.filter((n) => n.type === 'codage').map((n) => ((r.p.definition.noeuds.find((x) => x.cle === n.cle) || {}).params || {}).depots || []).map((d) => d.length));
  const verificateurs = verificateursExportes(graphe);
  const fichiers = [
    { chemin: 'README.md', contenu: readme(graphe, { forge, langue, retires: r.retires, nonProuves, constantes, verificateurs }) },
    ...(verificateurs ? [{ chemin: 'verificateurs.json', contenu: `${JSON.stringify(verificateurs, null, 2)}\n` }] : []),
    { chemin: '.env.example', contenu: envExemple(graphe, { forge, langue, nbDepots, constantes }) },
    { chemin: 'pipeline.js', contenu: genererPipelineJs(graphe) },
    { chemin: 'pipeline.json', contenu: `${JSON.stringify(graphe, null, 2)}\n` },
    { chemin: 'ui/graphe.svg', contenu: grapheSvg(graphe) },
    ...fichiersDuKit(graphe, { forge, langue }),
    { chemin: 'test/chemins.test.js', contenu: fichierChemins(r.chemins, graphe) },
    { chemin: 'test/non-prouve.json', contenu: `${JSON.stringify(nonProuves.map(({ noeud, issue, raison }) => ({ noeud, issue, raison })), null, 2)}\n` },
  ].sort((a, b) => a.chemin.localeCompare(b.chemin));
  return { nom: r.nom, fichiers, retires: r.retires.map((x) => x.cle) };
}

/* L'archive : un dossier racine `<nom>/`, `lancer.sh` en 0755. */
function archiver(uid, opts) {
  const e = exporterCode(uid, opts);
  const zip = zipper(e.fichiers.map((f) => ({ nom: `${e.nom}/${f.chemin}`, data: Buffer.isBuffer(f.contenu) ? f.contenu : Buffer.from(String(f.contenu)), mode: f.mode || 0o644 })));
  return { nom: e.nom, zip };
}

module.exports = {
  exporterCode, archiver, apercu, reduire, genererChemins, grapheSvg, nomDossier, KIT, ETAPES, TRAVERSES, EXPORTES, FORGES, LANGUES,
  CAS_SORTIES, SORTIES_KIT,
};
