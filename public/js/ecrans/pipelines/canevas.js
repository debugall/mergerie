'use strict';
/* L'ÉDITEUR D'UN PIPELINE (pipeline.md, « Éditeur : un canevas, des flèches ») : `plEditeurMonter` pose dans
   un conteneur la palette, le canevas et le panneau, et rend l'objet par lequel l'écran hôte le pilote.

   Le canevas est une GRILLE : chaque nœud occupe une case (col, lig), les écarts sont calculés par le routage
   (`plRouter`) pour que les flèches y passent. Les boîtes sont du HTML positionné, les flèches un seul
   `<svg>` (fleches.js). Tout changement passe par `ed.changer` : un pas d'annulation (50 au plus), le rendu,
   la validation différée (`POST /api/pipelines/validate`, qui pose les pastilles), puis `surChange`.

   Trois modes : `edition` ; `ajustement` (comme l'édition, plus ce qui diffère de `reference` marqué
   « modifié pour ce lancement ») ; `lecture` (le canevas seul, chaque boîte teintée par son état, les flèches
   empruntées épaissies). Le zoom et la position sont gardés pour le poste, jamais dans le pipeline. */

let plEdPresse = null;          // le presse-papiers, partagé entre les éditeurs ouverts (copier d'un pipeline à l'autre)
let plEdRang = 0;
const PLED_VUE_CLE = 'mergerie_pl_vue';
// En dessous de ce zoom, le nom d'une boîte ne se lit plus : on ne cadre pas tout le dessin, on centre une boîte.
const PLED_ZOOM_LISIBLE = 0.6;
const PLED_PAS_MAX = 50;
const PLED_SEUIL_NOEUDS = 20;
const PLED_SEUIL_CROISEMENTS = 5;
const PLED_LARGEUR_BOITE = 184;

function plEdNormaliser(definition) {
  const d = plEdClone(definition || {});
  d.format = d.format || 1;
  d.formulaire = Array.isArray(d.formulaire) ? d.formulaire : [];
  d.noeuds = (Array.isArray(d.noeuds) ? d.noeuds : []).map((n) => ({ ...n, params: n.params || {} }));
  d.fleches = Array.isArray(d.fleches) ? d.fleches : [];
  return d;
}

/* Ce que la boîte dit sous son nom : la règle d'une Condition en clair, sinon le type et son réglage principal. */
function plEdResume(ed, n) {
  const d = plEdDecl(ed, n.type);
  if (!d) return String(n.type);
  const params = n.params || {};
  const regle = d.champs.find((c) => c.type === 'conditions');
  if (regle && params[regle.cle]) {
    const v = params[regle.cle], lignes = v.tous || v.un || [];
    const texte = lignes.map((l) => {
      const [cle, ...chemin] = String(l.gauche || '').split('.');
      const droite = (ed.cat.sans_droite || []).includes(l.op) ? '' : ` ${l.droite != null ? l.droite : ''}`;
      return `${plEdNom(ed, cle)}.${chemin.join('.')} ${plEdLib(`pl.op.${PLED_OPS[l.op] || l.op}`, l.op)}${droite}`;
    }).join(` ${plEdLib(v.un ? 'pl.op.ou' : 'pl.op.et', v.un ? '|' : '&')} `);
    if (texte) return texte;
  }
  const nomType = plEdNomType(n.type);
  const morceaux = [nomType !== n.nom ? nomType : plEdLib(`pled.famille-un.${d.famille}`, d.famille)];
  const choix = d.champs.find((c) => c.type === 'choix' && c.obligatoire) || d.champs.find((c) => c.type === 'choix');
  if (choix) { const v = params[choix.cle] != null ? params[choix.cle] : choix.defaut; if (v != null) morceaux.push(plEdLib(`pl.choix.${choix.cle}.${v}`, String(v))); }
  const verifs = d.champs.find((c) => c.type === 'verificateurs');
  if (verifs && Array.isArray(params[verifs.cle]) && params[verifs.cle].length) morceaux.push(params[verifs.cle].join(' · '));
  return morceaux.join(' · ');
}

function plEdBoiteHtml(ed, n, b) {
  const d = plEdDecl(ed, n.type);
  const vu = ed.lancement && ed.lancement.noeuds ? ed.lancement.noeuds[n.cle] : null;
  const etat = ed.lancement ? ((vu && vu.etat) || 'a_venir') : '';
  const msgs = ed.messagesDe({ genre: 'noeud', cle: n.cle });
  const gravite = msgs.erreurs.length ? 'erreur' : msgs.avertissements.length ? 'avertissement' : '';
  const liees = new Set(ed.doc.fleches.filter((f) => f.de === n.cle).map((f) => f.issue));
  const nom = n.nom || plEdNomType(n.type);
  const verrou = ed.verrouilles.has(n.cle);
  const issues = plEdIssuesNoeud(ed, n).map((i) => {
    const lib = plEdNomIssue(i.cle);
    const prise = vu && vu.issue === i.cle;
    return `<div class="pl-issue"${prise ? ' data-prise="1"' : ''}><span class="pl-issue-nom">${esc(lib)}</span>`
      + `<button type="button" class="pl-sortie" data-issue="${esc(i.cle)}" data-noeud="${esc(n.cle)}" data-liee="${liees.has(i.cle) ? 1 : 0}"`
      + ` ${ed.editable && !verrou ? '' : 'tabindex="-1"'} aria-label="${esc(tr(liees.has(i.cle) ? 'pled.sortie.liee' : 'pled.sortie.libre', { issue: lib, nom }))}"></button></div>`;
  }).join('');
  const entrees = Object.values(b.entrees).map((p) => `<span class="pl-entree" style="top:${p.y - b.y}px"></span>`).join('');
  const tour = vu && Number(vu.tour) > 1 ? ` · ${tr('pled.etat.tour', { n: vu.tour })}` : '';
  const marques = [
    etat ? `<span class="pl-noeud-etat">${esc(plEdLib(`pled.etat.${etat}`, etat))}${esc(tour)}</span>` : '',
    ed.ajustes.noeuds.has(n.cle) ? `<span class="pl-noeud-marque" title="${esc(tr('pled.ajust.marque'))}">${esc(tr('pled.ajust.marque-court'))}</span>` : '',
    n.inactif ? `<span class="pl-noeud-inactif">${esc(tr('pled.noeud.inactif-court'))}</span>` : '',
  ].join('');
  const pastille = gravite
    ? `<span class="pl-pastille" data-gravite="${gravite}" role="img" aria-label="${esc([...msgs.erreurs, ...msgs.avertissements].map((m) => m.message).join(' — '))}" title="${esc([...msgs.erreurs, ...msgs.avertissements].map((m) => m.message).join('\n'))}">!</span>` : '';
  const sel = ed.multi.has(n.cle) && ed.sel && ed.sel.genre === 'noeud';
  return `<div class="pl-noeud" data-cle="${esc(n.cle)}" data-type="${esc(n.type)}" data-etat="${esc(etat)}" data-teinte="${plEdTeinte(ed, n.type)}"`
    + `${sel ? ' data-sel="1"' : ''}${n.inactif ? ' data-inactif="1"' : ''}${gravite ? ` data-erreur="${gravite}"` : ''}${ed.ajustes.noeuds.has(n.cle) ? ' data-ajuste="1"' : ''}${verrou ? ' data-verrou="1"' : ''}${d ? '' : ' data-inconnu="1"'}`
    + ` role="button" tabindex="0" aria-pressed="${sel ? 'true' : 'false'}" aria-label="${esc(`${nom} — ${plEdNomType(n.type)}${etat ? ` — ${plEdLib(`pled.etat.${etat}`, etat)}` : ''}`)}"`
    + ` style="left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px">${entrees}<div class="pl-noeud-marques">${marques}</div>`
    + `<div class="pl-noeud-tete" style="height:${b.entete}px"><span class="pl-noeud-nom">${esc(nom)}</span>${verrou ? `<span class="pl-noeud-verrou" title="${esc(tr('pled.noeud.verrouille'))}">${svgIco('lock')}</span>` : ''}${pastille}`
    + `<span class="pl-noeud-sous">${esc(plEdResume(ed, n))}</span></div>${issues}</div>`;
}

function plEdSquelette(ed) {
  const outil = (action, texte, titre, extra = '') => `<button type="button" class="pl-outil" data-outil="${action}" title="${esc(titre)}" aria-label="${esc(titre)}" ${extra}>${esc(texte)}</button>`;
  const edition = ed.mode !== 'lecture';
  return `${edition ? '<aside class="pl-palette"></aside>' : ''}
    <div class="pl-zone" tabindex="0" role="application" aria-label="${esc(tr('pled.canevas'))}">
      <div class="pl-plan"><div class="pl-cible" hidden></div><svg class="pl-fleches" aria-hidden="true"></svg><div class="pl-boites"></div></div>
      <div class="pl-avis" role="status" hidden></div>
      <div class="pl-outils" role="toolbar" aria-label="${esc(tr('pled.outils'))}">
        ${outil('moins', '−', tr('pled.outil.moins'))}<span class="pl-zoom" data-zoom>100 %</span>${outil('plus', '+', tr('pled.outil.plus'))}
        ${outil('tout', tr('pled.outil.tout'), tr('pled.outil.tout-titre'))}
        ${ed.editable ? `${outil('ranger', tr('pled.outil.ranger'), tr('pled.outil.ranger-titre'))}<span class="pl-croisements" data-croisements="0" hidden></span>
        ${outil('annuler', '↶', tr('pled.outil.annuler'))}${outil('refaire', '↷', tr('pled.outil.refaire'))}` : '<span class="pl-croisements" data-croisements="0" hidden></span>'}
      </div>
    </div>
    ${edition ? `<div class="pl-panneau-poignee" role="separator" aria-orientation="vertical" tabindex="0" title="${esc(tr('pled.panneau.largeur'))}" aria-label="${esc(tr('pled.panneau.largeur'))}"></div><aside class="pl-panneau"></aside>` : ''}`;
}

/* LA LARGEUR DU PANNEAU D'UN NŒUD : 460 px par défaut — un prompt s'écrit mal sur 330 —, et la poignée à sa
   gauche la règle, de 300 px à 70 % de l'éditeur. Retenue pour le prochain nœud et la prochaine ouverture. */
const PL_PANNEAU_CLE = 'mergerie_pl_panneau_largeur';
const PL_PANNEAU_DEFAUT = 460;
function plEdPanneauLargeur(racine, l) {
  const max = Math.max(320, Math.round((racine.clientWidth || window.innerWidth) * 0.7));
  const v = Math.round(Math.min(max, Math.max(300, Number(l) || PL_PANNEAU_DEFAUT)));
  racine.style.setProperty('--pl-panneau-l', `${v}px`);
  return v;
}
function plEdPoigneeCabler(racine) {
  const poignee = racine.querySelector('.pl-panneau-poignee');
  if (!poignee) return;
  let memo = null;
  try { memo = Number(localStorage.getItem(PL_PANNEAU_CLE)) || null; } catch { /* stockage indisponible */ }
  plEdPanneauLargeur(racine, memo);
  const retenir = (v) => { try { localStorage.setItem(PL_PANNEAU_CLE, String(v)); } catch { /* stockage indisponible */ } };
  const actuelle = () => racine.querySelector('.pl-panneau').getBoundingClientRect().width;
  poignee.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    poignee.setPointerCapture(e.pointerId);
    const x0 = e.clientX, l0 = actuelle();
    racine.classList.add('pl-redim');
    const bouger = (ev) => plEdPanneauLargeur(racine, l0 + (x0 - ev.clientX));
    const finir = () => {
      poignee.removeEventListener('pointermove', bouger);
      racine.classList.remove('pl-redim');
      retenir(Math.round(actuelle()));
    };
    poignee.addEventListener('pointermove', bouger);
    poignee.addEventListener('pointerup', finir, { once: true });
    poignee.addEventListener('pointercancel', finir, { once: true });
  });
  // Au clavier : flèches gauche / droite, 20 px par appui.
  poignee.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    retenir(plEdPanneauLargeur(racine, actuelle() + (e.key === 'ArrowLeft' ? 20 : -20)));
  });
  // Double-clic : la largeur par défaut.
  poignee.addEventListener('dblclick', () => retenir(plEdPanneauLargeur(racine, PL_PANNEAU_DEFAUT)));
}

function plEditeurMonter(racine, options) {
  const o = options || {};
  const mode = ['edition', 'ajustement', 'lecture'].includes(o.mode) ? o.mode : 'edition';
  const cat = o.catalogue || { types: [] };
  const ed = {
    uid: `pled${plEdRang += 1}`, racine, o, mode, cat,
    types: new Map((cat.types || []).map((t) => [t.type, t])),
    doc: plEdNormaliser(o.definition || (o.lancement && o.lancement.definition)),
    reference: o.reference ? plEdNormaliser(o.reference) : null,
    lancement: o.lancement || null,
    verrouilles: new Set(o.verrouilles || []),
    editable: mode !== 'lecture' && !o.lectureSeule,
    sel: null, multi: new Set(), vue: { z: 1, x: 20, y: 20 }, vuePosee: false, vueManuelle: false, foyerPose: null,
    route: null, aRouter: [], val: { erreurs: [], avertissements: [] }, seqVal: 0,
    annuler: [], refaire: [], enregistre: '', auto: false, clesVues: new Set(), rangFleche: 0,
    ajustes: { noeuds: new Set(), fleches: new Set() }, question: null, geste: null, refs: {}, els: {}, detruit: false,
  };
  ed.auto = ed.editable && ed.doc.noeuds.length <= 1;
  ed.rev = 0;
  ed.enregistre = plEdStable(ed.doc);

  racine.classList.add('pl-editeur');
  racine.dataset.mode = mode;
  racine.dataset.modifiable = ed.editable ? '1' : '0';
  racine.dataset.rev = '0';
  racine.innerHTML = plEdSquelette(ed);
  ed.els = {
    palette: racine.querySelector('.pl-palette'), zone: racine.querySelector('.pl-zone'), plan: racine.querySelector('.pl-plan'),
    svg: racine.querySelector('.pl-fleches'), boites: racine.querySelector('.pl-boites'), panneau: racine.querySelector('.pl-panneau'),
    outils: racine.querySelector('.pl-outils'), avis: racine.querySelector('.pl-avis'), cible: racine.querySelector('.pl-cible'),
  };
  plEdPoigneeCabler(racine);

  ed.boite = (cle) => ed.els.boites.querySelector(`.pl-noeud[data-cle="${CSS.escape(String(cle))}"]`);
  ed.estVerrouille = (cle) => !ed.editable || ed.verrouilles.has(cle);
  ed.messagesDe = (sel) => {
    const garde = (m) => (sel.genre === 'noeud' ? m.cle === sel.cle : String(m.fleche) === String(sel.id));
    return { erreurs: ed.val.erreurs.filter(garde), avertissements: ed.val.avertissements.filter(garde) };
  };
  ed.versPlan = (clientX, clientY) => {
    const r = ed.els.zone.getBoundingClientRect();
    return { x: (clientX - r.left - ed.vue.x) / ed.vue.z, y: (clientY - r.top - ed.vue.y) / ed.vue.z };
  };

  /* ----- la vue : zoom et position, gardés pour le poste ----- */
  const cleVue = `${String(o.cleVue || 'defaut')}:${mode}`;
  const lireVues = () => { try { return JSON.parse(localStorage.getItem(PLED_VUE_CLE) || '{}') || {}; } catch { return {}; } };
  const garderVue = debounce(() => {
    try { const v = lireVues(); v[cleVue] = { z: ed.vue.z, x: Math.round(ed.vue.x), y: Math.round(ed.vue.y), w: ed.els.zone.clientWidth, h: ed.els.zone.clientHeight }; localStorage.setItem(PLED_VUE_CLE, JSON.stringify(v)); } catch { /* stockage indisponible */ }
  }, 300);
  ed.appliquerVue = (garder = true) => {
    ed.els.plan.style.transform = `translate(${ed.vue.x}px, ${ed.vue.y}px) scale(${ed.vue.z})`;
    ed.els.zone.style.backgroundPosition = `${ed.vue.x}px ${ed.vue.y}px`;
    ed.els.zone.style.backgroundSize = `${18 * ed.vue.z}px ${18 * ed.vue.z}px`;
    const z = ed.els.outils.querySelector('[data-zoom]');
    if (z) z.textContent = `${Math.round(ed.vue.z * 100)} %`;
    racine.dataset.zoom = String(Math.round(ed.vue.z * 100));
    if (garder) garderVue();
  };
  ed.zoomer = (z, cx, cy) => {
    const r = ed.els.zone.getBoundingClientRect();
    const px = cx == null ? r.width / 2 : cx - r.left, py = cy == null ? r.height / 2 : cy - r.top;
    const nz = Math.min(1.6, Math.max(0.3, Math.round(z * 100) / 100));
    ed.vue.x = px - ((px - ed.vue.x) / ed.vue.z) * nz;
    ed.vue.y = py - ((py - ed.vue.y) / ed.vue.z) * nz;
    ed.vue.z = nz;
    ed.appliquerVue();
  };
  ed.toutVoir = (garder = true) => {
    const W = ed.els.zone.clientWidth, H = ed.els.zone.clientHeight;
    if (!W || !H || !ed.route) return false;
    const z = Math.min(1, Math.max(0.3, Math.min((W - 32) / Math.max(ed.route.largeur, 1), (H - 90) / Math.max(ed.route.hauteur, 1))));
    ed.vue = { z: Math.round(z * 100) / 100, x: Math.max(16, (W - ed.route.largeur * z) / 2), y: Math.max(16, (H - 60 - ed.route.hauteur * z) / 2) };
    ed.appliquerVue(garder);
    return true;
  };
  /* Garder à l'écran ce qu'on vient de poser : rien à faire si la boîte (ou, sans boîte, tout le dessin) est
     visible ; sinon tout faire tenir quand c'est lisible, à défaut amener la boîte au centre. */
  ed.cadrer = (cle) => {
    const W = ed.els.zone.clientWidth, H = ed.els.zone.clientHeight, v = ed.vue;
    if (!W || !H || !ed.route) return;
    const visible = (b) => b.x * v.z + v.x >= 6 && (b.x + b.w) * v.z + v.x <= W - 6 && b.y * v.z + v.y >= 6 && (b.y + b.h) * v.z + v.y <= H - 50;
    const b = cle != null ? ed.route.boites[cle] : null;
    if (b ? visible(b) : Object.values(ed.route.boites).every(visible)) return;
    const tient = Math.min((W - 32) / Math.max(ed.route.largeur, 1), (H - 90) / Math.max(ed.route.hauteur, 1));
    if (!b || tient >= PLED_ZOOM_LISIBLE) { ed.toutVoir(); return; }
    v.x = W / 2 - (b.x + b.w / 2) * v.z; v.y = (H - 50) / 2 - (b.y + b.h / 2) * v.z;
    ed.appliquerVue();
  };
  /* UN LANCEMENT SE REGARDE LÀ OÙ IL EN EST. Tout cadrer réduit un pipeline d'une dizaine de nœuds à des
     boîtes dont on ne lit plus le nom : la vue se pose à 100 % sur le nœud qui attend quelqu'un, sinon sur
     celui qui tourne, sinon sur le nœud choisi — et ne cadre tout que si le dessin entier reste lisible.
     Elle suit le lancement d'un nœud à l'autre tant qu'on ne l'a pas déplacée ou zoomée soi-même. */
  ed.foyer = () => {
    const vus = (ed.lancement || {}).noeuds || {};
    const cles = ed.doc.noeuds.map((n) => n.cle);
    return cles.find((c) => (vus[c] || {}).etat === 'a_toi')
      || cles.find((c) => ['en_cours', 'en_file'].includes((vus[c] || {}).etat))
      || (o.foyer && cles.includes(o.foyer) ? o.foyer : null);
  };
  ed.centrer = (cle) => {
    const W = ed.els.zone.clientWidth, H = ed.els.zone.clientHeight;
    if (!W || !H || !ed.route) return false;
    const b = cle != null ? ed.route.boites[cle] : null;
    const tient = Math.min((W - 32) / Math.max(ed.route.largeur, 1), (H - 90) / Math.max(ed.route.hauteur, 1));
    ed.foyerPose = cle;
    if (!b || tient >= PLED_ZOOM_LISIBLE) return ed.toutVoir(false);
    ed.vue = { z: 1, x: W / 2 - (b.x + b.w / 2), y: (H - 50) / 2 - (b.y + b.h / 2) };
    ed.appliquerVue(false);
    return true;
  };
  const poserVue = () => {
    if (ed.vuePosee || !ed.els.zone.clientWidth) return;
    if (mode === 'lecture' && ed.lancement) { ed.vuePosee = ed.centrer(ed.foyer()); return; }
    const v = lireVues()[cleVue];
    // La position gardée ne vaut que pour une fenêtre de la même taille ; sinon le zoom seul est repris, le dessin recentré.
    const meme = v && Math.abs((v.w || 0) - ed.els.zone.clientWidth) < 60 && Math.abs((v.h || 0) - ed.els.zone.clientHeight) < 60;
    /* UNE VUE GARDÉE QUI NE MONTRE AUCUN NŒUD N'EST PAS REPRISE. La position est mémorisée pour le poste, tous
       pipelines confondus : un fond glissé trop loin (ou la vue d'un grand dessin, rouverte sur un petit) rouvrait
       chaque éditeur sur une grille vide — « je ne vois plus le schéma ». Dans ce cas on recadre tout. */
    const montre = (vue) => {
      const W = ed.els.zone.clientWidth, H = ed.els.zone.clientHeight, m = 40;
      return Object.values((ed.route || {}).boites || {}).some((b) => b.x * vue.z + vue.x < W - m && (b.x + b.w) * vue.z + vue.x > m && b.y * vue.z + vue.y < H - m && (b.y + b.h) * vue.z + vue.y > m);
    };
    const gardee = v && Number(v.z) > 0 && meme ? { z: Number(v.z), x: Number(v.x) || 0, y: Number(v.y) || 0 } : null;
    if (gardee && !montre(gardee)) ed.vuePosee = ed.toutVoir(false);
    else if (gardee) { ed.vue = gardee; ed.appliquerVue(false); ed.vuePosee = true; }
    else if (v && Number(v.z) > 0) {
      const W = ed.els.zone.clientWidth, H = ed.els.zone.clientHeight, z = Number(v.z);
      ed.vue = { z, x: Math.max(16, (W - ed.route.largeur * z) / 2), y: Math.max(16, (H - 60 - ed.route.hauteur * z) / 2) };
      ed.appliquerVue(false); ed.vuePosee = true;
    } else ed.vuePosee = ed.toutVoir(false);
  };

  /* ----- le rendu ----- */
  ed.rendre = () => {
    const actif = document.activeElement;
    const dansBoites = actif && ed.els.boites.contains(actif) ? (actif.closest('.pl-noeud') || {}).dataset : null;
    ed.aRouter = plEdFlechesARouter(ed);
    ed.route = plRouter(plEdPourRoutage(ed), ed.aRouter, { largeurBoite: PLED_LARGEUR_BOITE, etiquette: (f) => plEdEtiquette(ed, f) });
    ed.ajustes = { noeuds: new Set(), fleches: new Set() };
    if (mode === 'ajustement' && ed.reference) {
      for (const a of plEdAjustements(ed)) {
        if (a.genre === 'retrait') continue;
        if (a.cle != null) ed.ajustes.noeuds.add(a.cle); else if (a.id != null) ed.ajustes.fleches.add(String(a.id));
      }
    }
    ed.els.plan.style.width = `${ed.route.largeur}px`;
    ed.els.plan.style.height = `${ed.route.hauteur}px`;
    ed.els.svg.setAttribute('width', ed.route.largeur);
    ed.els.svg.setAttribute('height', ed.route.hauteur);
    ed.els.svg.innerHTML = plEdFlechesSvg(ed);
    ed.els.boites.innerHTML = ed.doc.noeuds.map((n) => (ed.route.boites[n.cle] ? plEdBoiteHtml(ed, n, ed.route.boites[n.cle]) : '')).join('');
    if (ed.survol) plEdSurvoler(ed, ed.survol.filter((id) => plEdFleche(ed, id)));
    ed.els.zone.classList.toggle('pl-sel-noeud', !!(ed.sel && ed.sel.genre === 'noeud'));
    ed.els.zone.classList.toggle('pl-sel-fleche', !!(ed.sel && ed.sel.genre === 'fleche'));
    const cr = ed.els.outils.querySelector('[data-croisements]');
    cr.dataset.croisements = String(ed.route.croisements);
    cr.hidden = ed.route.croisements <= PLED_SEUIL_CROISEMENTS;
    cr.textContent = tr('pled.outil.croisements', { n: ed.route.croisements });
    const bouton = (nom) => ed.els.outils.querySelector(`[data-outil="${nom}"]`);
    if (bouton('annuler')) { bouton('annuler').disabled = !ed.annuler.length; bouton('refaire').disabled = !ed.refaire.length; }
    const trop = ed.doc.noeuds.length > PLED_SEUIL_NOEUDS;
    ed.els.avis.hidden = !trop || !ed.editable;
    if (trop) ed.els.avis.textContent = tr('pled.avis.trop', { n: ed.doc.noeuds.length, seuil: PLED_SEUIL_NOEUDS });
    racine.dataset.noeuds = String(ed.doc.noeuds.length);
    racine.dataset.fleches = String(ed.doc.fleches.length);
    racine.dataset.croisements = String(ed.route.croisements);
    racine.dataset.modifie = plEdStable(ed.doc) !== ed.enregistre ? '1' : '0';
    if (dansBoites && dansBoites.cle) { const b = ed.boite(dansBoites.cle); (b || ed.els.zone).focus({ preventScroll: true }); }
    poserVue();
  };
  ed.panneau = () => { if (ed.els.panneau) plEdPanneauRendre(ed); };

  /* ----- la sélection ----- */
  ed.selectionner = (sel, { ajouter = false, silence = false } = {}) => {
    let s = sel && (sel.genre === 'noeud' ? plEdNoeud(ed, sel.cle) && { genre: 'noeud', cle: sel.cle } : plEdFleche(ed, sel.id) && { genre: 'fleche', id: plEdFleche(ed, sel.id).id });
    if (s && s.genre === 'noeud') {
      if (ajouter && ed.sel && ed.sel.genre === 'noeud') {
        if (ed.multi.has(s.cle) && ed.multi.size > 1) { ed.multi.delete(s.cle); s = { genre: 'noeud', cle: [...ed.multi][ed.multi.size - 1] }; } else ed.multi.add(s.cle);
      } else ed.multi = new Set([s.cle]);
    } else ed.multi = new Set();
    ed.sel = s || null;
    ed.rendre();
    ed.panneau();
    if (!silence && typeof o.surSelection === 'function') o.surSelection(ed.sel ? { ...ed.sel } : null);
  };

  /* ----- changer, annuler, rétablir ----- */
  const instantane = () => ({ doc: JSON.stringify(ed.doc), sel: ed.sel ? { ...ed.sel } : null, multi: [...ed.multi], auto: ed.auto });
  const reposer = (i) => {
    ed.doc = JSON.parse(i.doc); ed.auto = i.auto;
    ed.sel = i.sel && (i.sel.genre === 'noeud' ? plEdNoeud(ed, i.sel.cle) : plEdFleche(ed, i.sel.id)) ? i.sel : null;
    ed.multi = new Set(i.multi.filter((c) => plEdNoeud(ed, c)));
  };
  const apres = (opts) => {
    if (ed.sel && !(ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : plEdFleche(ed, ed.sel.id))) { ed.sel = null; ed.multi = new Set(); }
    ed.multi = new Set([...ed.multi].filter((c) => plEdNoeud(ed, c)));
    ed.rev += 1;
    racine.dataset.rev = String(ed.rev);
    ed.rendre();
    if (!opts || opts.panneau !== false) ed.panneau();
    ed.validerPlusTard();
    if (typeof o.surChange === 'function') o.surChange(plEdClone(ed.doc));
  };
  /* `fusion` : les frappes d'un même champ ne font qu'un pas d'annulation. `structure` : un nœud ou une flèche
     de plus ou de moins — tant que personne n'a déplacé de nœud à la main, le dessin est rangé tout seul. */
  ed.changer = (fn, opts = {}) => {
    if (!ed.editable) return;
    const maintenant = Date.now(), avant = instantane();
    fn(ed.doc);
    if (opts.structure && ed.auto) plEdRanger(ed);
    // Un geste qui ne change rien (une flèche du clavier contre le bord) n'est pas un pas d'annulation.
    if (JSON.stringify(ed.doc) === avant.doc) { ed.rendre(); if (opts.panneau !== false) ed.panneau(); return; }
    if (!(opts.fusion && ed.fusion === opts.fusion && maintenant - ed.fusionA < 1500)) {
      ed.annuler.push(avant);
      if (ed.annuler.length > PLED_PAS_MAX) ed.annuler.shift();
      ed.refaire = [];
    }
    ed.fusion = opts.fusion || null; ed.fusionA = maintenant;
    apres(opts);
    if (opts.structure && ed.auto) ed.cadrer(null);
  };
  ed.defaire = (versAvant) => {
    const de = versAvant ? ed.refaire : ed.annuler, vers = versAvant ? ed.annuler : ed.refaire;
    if (!de.length || !ed.editable) return;
    vers.push(instantane());
    reposer(de.pop());
    ed.fusion = null;
    apres();
    if (typeof o.surSelection === 'function') o.surSelection(ed.sel ? { ...ed.sel } : null);
  };

  /* ----- les gestes du document, partagés par la souris, le clavier, le panneau et la fiche d'aide ----- */
  ed.ajouter = (type, cible) => {
    if (!ed.editable || !plEdDecl(ed, type)) return null;
    const repere = ed.sel && ed.sel.genre === 'noeud' ? plEdNoeud(ed, ed.sel.cle) : null;
    let n = null;
    if (cible) ed.auto = false;
    ed.changer(() => { n = plEdAjouter(ed, type, cible, repere); }, { structure: true, panneau: false });
    ed.selectionner({ genre: 'noeud', cle: n.cle });
    ed.cadrer(n.cle);
    return n;
  };
  ed.insererSurFleche = (id, type) => {
    let n = null;
    ed.changer(() => { n = plEdInsererSurFleche(ed, id, type); }, { structure: true, panneau: false });
    if (n) { ed.selectionner({ genre: 'noeud', cle: n.cle }); ed.cadrer(n.cle); }
    return n;
  };
  ed.supprimerSelection = () => {
    if (!ed.editable || !ed.sel) return;
    if (ed.sel.genre === 'fleche') { const id = ed.sel.id; ed.changer(() => plEdSupprimerFleche(ed, id), { structure: true }); return; }
    const cles = [...ed.multi].filter((c) => !ed.verrouilles.has(c));
    if (cles.length) ed.changer(() => plEdSupprimerNoeuds(ed, cles), { structure: true });
  };
  ed.copier = () => { if (ed.sel && ed.sel.genre === 'noeud') plEdPresse = plEdCopier(ed, [...ed.multi]); return !!plEdPresse; };
  ed.coller = (presse) => {
    const p = presse || plEdPresse;
    if (!ed.editable || !p) return;
    let cles = [];
    ed.changer(() => { cles = plEdColler(ed, p); }, { panneau: false });
    if (!cles.length) { ed.panneau(); return; }
    ed.multi = new Set(cles);
    ed.sel = { genre: 'noeud', cle: cles[0] };
    ed.rendre(); ed.panneau();
    ed.cadrer(cles[0]);
    if (typeof o.surSelection === 'function') o.surSelection({ ...ed.sel });
  };
  ed.dupliquer = () => { if (ed.sel && ed.sel.genre === 'noeud') ed.coller(plEdCopier(ed, [...ed.multi])); };
  ed.ranger = () => { if (ed.editable) { ed.changer(() => plEdRanger(ed), {}); ed.cadrer(null); } };

  /* ----- la validation : différée, puis les pastilles ----- */
  const valider = async () => {
    if (ed.detruit || mode === 'lecture') return;
    const seq = ed.seqVal += 1, rev = ed.rev;
    let r;
    try { r = await api('/pipelines/validate', { method: 'POST', body: { definition: ed.doc } }); } catch { return; }
    // Le document a changé pendant l'appel : cette réponse parle d'un autre dessin, la suivante est déjà en route.
    if (seq !== ed.seqVal || rev !== ed.rev || ed.detruit) return;
    ed.val = { erreurs: r.erreurs || [], avertissements: r.avertissements || [] };
    ed.rendre();
    if (ed.els.panneau) plEdPanneauMessages(ed);
    racine.dataset.erreurs = String(ed.val.erreurs.length);
    racine.dataset.valide = String(rev);      // la révision validée : égale à `data-rev`, les pastilles sont à jour (les tests attendent ça, pas un délai)
  };
  ed.validerPlusTard = () => { clearTimeout(ed.minuterie); ed.minuterie = setTimeout(valider, 300); };

  /* ----- le lancement, en lecture : les états changent, le dessin reste ----- */
  const majEtats = () => {
    const l = ed.lancement || {};
    for (const b of $$('.pl-noeud', ed.els.boites)) {
      const vu = (l.noeuds || {})[b.dataset.cle] || null, etat = (vu && vu.etat) || 'a_venir';
      b.dataset.etat = etat;
      const badge = b.querySelector('.pl-noeud-etat');
      if (badge) badge.textContent = `${plEdLib(`pled.etat.${etat}`, etat)}${vu && Number(vu.tour) > 1 ? ` · ${tr('pled.etat.tour', { n: vu.tour })}` : ''}`;
      for (const i of $$('.pl-issue', b)) i.toggleAttribute('data-prise', !!vu && vu.issue === i.querySelector('.pl-sortie').dataset.issue);
    }
    for (const g of $$('.pl-fleche', ed.els.svg)) {
      const prise = plEdEmpruntee(ed, g.dataset.id);
      g.toggleAttribute('data-empruntee', prise);
      const genre = prise ? 'empruntee' : g.dataset.genre;
      g.querySelector('.pl-fl-trait').setAttribute('marker-end', `url(#${ed.uid}-m-${g.hasAttribute('data-sel') ? 'sel' : genre})`);
      const e = ed.els.svg.querySelector(`.pl-etiq[data-etiq="${CSS.escape(g.dataset.id)}"]`);
      const f = plEdFleche(ed, g.dataset.id);
      if (e && f) { e.toggleAttribute('data-empruntee', prise); e.querySelector('text').textContent = plEdEtiquette(ed, f); }
    }
  };

  /* ----- les écoutes ----- */
  plEdFlechesCabler(ed);
  plEdGestesCabler(ed);
  if (ed.els.palette) plEdPaletteRendre(ed);
  const tailles = typeof ResizeObserver === 'function' ? new ResizeObserver(() => poserVue()) : null;
  if (tailles) tailles.observe(ed.els.zone);

  ed.rendre();
  ed.panneau();
  ed.validerPlusTard();

  return {
    definition: () => plEdClone(ed.doc),
    charger: (definition) => {
      ed.doc = plEdNormaliser(definition);
      ed.sel = null; ed.multi = new Set(); ed.annuler = []; ed.refaire = []; ed.fusion = null;
      ed.enregistre = plEdStable(ed.doc);
      ed.rev += 1; racine.dataset.rev = String(ed.rev);
      ed.rendre(); ed.panneau(); ed.validerPlusTard();
    },
    modifie: () => plEdStable(ed.doc) !== ed.enregistre,
    marquerEnregistre: () => { ed.enregistre = plEdStable(ed.doc); racine.dataset.modifie = '0'; },
    validation: () => ({ erreurs: [...ed.val.erreurs], avertissements: [...ed.val.avertissements] }),
    ajustements: () => (mode === 'ajustement' ? plEdAjustements(ed) : []),
    retablir: (ajustement) => {
      if (mode !== 'ajustement' || !ed.reference) return;
      if (!ajustement) { ed.changer(() => { ed.doc = plEdNormaliser(ed.reference); }, {}); return; }
      ed.changer(() => plEdRetablir(ed, ajustement), {});
    },
    majLancement: (lancement) => {
      ed.lancement = lancement || null;
      const figee = lancement && lancement.definition ? plEdStable(plEdNormaliser(lancement.definition)) : null;
      if (mode === 'lecture' && figee && figee !== plEdStable(ed.doc)) { ed.doc = plEdNormaliser(lancement.definition); ed.rendre(); return; }
      if ($$('.pl-noeud-etat', ed.els.boites).length !== ed.doc.noeuds.length) { ed.rendre(); return; }
      majEtats();
      if (mode === 'lecture' && ed.vuePosee && !ed.vueManuelle) { const f = ed.foyer(); if (f && f !== ed.foyerPose) ed.centrer(f); }
    },
    selectionner: (sel) => ed.selectionner(sel || null, { silence: true }),
    toutVoir: () => ed.toutVoir(),
    detruire: () => {
      ed.detruit = true;
      clearTimeout(ed.minuterie);
      if (tailles) tailles.disconnect();
      plEdFermerQuestion(ed, null);
      plEdAideFermer(ed, false);
      plEdAideIssueFermer(ed);
      clearTimeout(ed.minuterieIssue);
      for (const m of $$('.pl-menu', racine)) m.dispatchEvent(new CustomEvent('pl-fermer'));
      if (ed.nettoyages) ed.nettoyages.forEach((fn) => fn());
      racine.classList.remove('pl-editeur');
      for (const k of ['mode', 'modifiable', 'zoom', 'noeuds', 'fleches', 'croisements', 'modifie', 'erreurs', 'valide', 'rev']) delete racine.dataset[k];
      racine.innerHTML = '';
    },
  };
}
