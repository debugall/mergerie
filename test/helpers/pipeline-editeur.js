'use strict';
/* L'ÉDITEUR DE PIPELINES À L'ÉCRAN — ce que partagent les trois fichiers de tests d'écran (éditeur, flèches, aide).
   Tout passe par le VRAI écran : Dev IA → Pipelines → « Nouveau pipeline » / « Modifier » ; le composant de dessin
   est celui que la fenêtre de l'éditeur a monté dans `#plEditeurCorps`.

   Règles de la maison : on attend l'EFFET (un attribut, `data-valide` qui rejoint `data-rev`, une valeur relue par
   l'API), jamais un délai ; une position ne se compare pas en pixels — la souris vise un élément, et l'effet se lit
   dans le document (`definition()`), dans le DOM (`data-…`) ou par l'API. */
const { attendreServeur } = require('./app');

const R = '#plEditeurCorps';
let rang = 0;

const N = (cle, type, col, lig, plus = {}) => ({ cle, type, nom: plus.nom || cle, col, lig, params: plus.params || {}, ...(plus.entrees ? { entrees: plus.entrees } : {}), ...(plus.inactif ? { inactif: true } : {}) });
const F = (id, de, issue, vers, plus = {}) => ({ id, de, issue, vers, ...plus });
const doc = (noeuds, fleches = [], formulaire = []) => ({ format: 1, formulaire, noeuds, fleches });
const DEPART = () => N('depart', 'declencheur.manuel', 0, 0, { nom: 'Départ' });

function ecran(app, page) {
  const api = (methode, chemin, corps) => app.api(methode, chemin, corps);
  const editeur = page.locator(R);

  async function ouvrirOnglet() {
    await page.goto(app.base);
    await page.locator('nav button[data-tab="task"]').click();
    await page.locator('#tab-task .subnav [data-vue="pipelines"]').click();
    await page.locator('#plListe [data-action="pl-nouveau"]').first().waitFor();
  }
  /* Fermer la fenêtre de l'éditeur, changements non enregistrés compris (la confirmation est acceptée). */
  async function fermer() {
    if (await page.locator('#plEditeurModal').isHidden()) return;
    await page.locator('#plEditeurModal [data-action="pl-ed-fermer"]').click();
    await page.waitForFunction(() => document.querySelector('#plEditeurModal').hidden || !document.querySelector('#confirmModal').hidden);
    if (await page.locator('#confirmModal').isVisible()) await page.locator('#confirmOk').click();
    await page.locator('#plEditeurModal').waitFor({ state: 'hidden' });
  }
  const monte = async () => {
    await page.locator(`${R}.pl-editeur .pl-zone`).waitFor();
    await page.locator(`${R} [data-outil="tout"]`).click();
  };
  async function nouveau() {
    await fermer();
    await page.locator('#plListe [data-action="pl-nouveau"]').first().click();
    await monte();
  }
  /* Créer un pipeline par l'API, puis l'ouvrir par son bouton « Modifier » de la liste. Rend son uid. */
  async function creer(definition, nom) {
    const r = await api('POST', '/api/pipelines', { name: nom || `Essai ${rang += 1} ${Date.now()}`, definition });
    if (r.status >= 400) throw new Error(`création refusée : ${JSON.stringify(r.body)}`);
    return r.body.uid;
  }
  async function modifier(uid) {
    await fermer();
    await page.evaluate(() => plCharger({ force: true }));
    await page.locator(`#plListe [data-action="pl-modifier"][data-uid="${uid}"]`).click();
    await monte();
  }
  async function ouvrir(definition, nom) {
    const uid = await creer(definition, nom);
    await modifier(uid);
    return uid;
  }
  const definition = () => page.evaluate(() => PL_FEN.editeur.definition());
  /* Enregistrer par le bouton de la fenêtre, et attendre que le SERVEUR tienne le document de l'écran. */
  async function enregistrer(nom) {
    if (nom) await page.locator('#plEditeurNom').fill(nom);
    const voulu = JSON.stringify(await definition());
    const nomLu = await page.locator('#plEditeurNom').inputValue();
    await page.locator('#plEditeurModal [data-action="pl-ed-enregistrer"]').click();
    let trouve = null;
    await attendreServeur(async () => {
      const liste = (await api('GET', '/api/pipelines')).body.pipelines || [];
      const p = liste.find((x) => x.name === nomLu);
      if (!p) return false;
      trouve = (await api('GET', `/api/pipelines/${p.uid}`)).body;
      return JSON.stringify(trouve.definition) === voulu;
    }, `le pipeline « ${nomLu} » enregistré tel qu'à l'écran`);
    await page.waitForFunction((sel) => document.querySelector(sel).dataset.modifie === '0', R);
    return trouve;
  }
  const noeud = async (cle) => (await definition()).noeuds.find((n) => n.cle === cle);
  const fleche = async (id) => (await definition()).fleches.find((f) => f.id === id);
  /* Les pastilles sont à jour : la validation reçue porte sur la révision affichée. */
  const valide = () => page.waitForFunction((sel) => { const r = document.querySelector(sel); return r && r.dataset.valide === r.dataset.rev; }, R);
  const validation = () => page.evaluate(() => PL_FEN.editeur.validation());

  const boite = (cle) => page.locator(`${R} .pl-noeud[data-cle="${cle}"]`);
  const fl = (id) => page.locator(`${R} .pl-fleche[data-id="${id}"]`);
  const sortie = (cle, issue) => page.locator(`${R} .pl-sortie[data-noeud="${cle}"][data-issue="${issue}"]`);
  const panneau = page.locator(`${R} .pl-panneau`);
  const palette = (type) => page.locator(`${R} .pl-palette-el[data-type="${type}"]`);
  const zone = page.locator(`${R} .pl-zone`);

  /* Le centre d'un élément À L'ÉCRAN. `boundingBox()` rend `null` sur un élément pas encore affiché, ou remplacé
     par un redessin entre la recherche et la mesure (quitter un survol redessine la zone) : on attend qu'il soit
     visible, et on remesure tant qu'un redessin passe. */
  const centre = async (locator) => {
    for (let i = 0; i < 50; i++) {
      await locator.first().waitFor({ state: 'visible' });
      const b = await locator.first().boundingBox();
      if (b) return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
    }
    throw new Error('élément jamais mesurable à l’écran');
  };
  async function glisser(de, vers) {
    await page.mouse.move(de.x, de.y);
    await page.mouse.down();
    await page.mouse.move((de.x + vers.x) / 2, (de.y + vers.y) / 2, { steps: 6 });
    await page.mouse.move(vers.x, vers.y, { steps: 6 });
    await page.mouse.up();
  }
  const nomDe = (cle) => boite(cle).locator('.pl-noeud-nom');
  /* Tirer une flèche à la souris, du point de sortie d'une issue jusqu'à un nœud. */
  const relier = async (de, issue, vers) => glisser(await centre(sortie(de, issue)), await centre(nomDe(vers)));
  const selectionner = async (cle) => { await nomDe(cle).click(); await page.locator(`${R} .pl-noeud[data-cle="${cle}"][data-sel]`).waitFor(); };
  /* Un point du TRACÉ d'une flèche, en coordonnées d'écran : le centre de sa boîte englobante n'est pas sur le trait. */
  const surFleche = (id, part = 0.4) => page.evaluate(({ sel, id: i, part: k }) => {
    const p = document.querySelector(`${sel} .pl-fleche[data-id="${i}"] .pl-fl-prise`), pt = p.getPointAtLength(p.getTotalLength() * k), m = p.getScreenCTM();
    return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
  }, { sel: R, id, part });
  async function cliquerFleche(id) {
    const pt = await surFleche(id);
    await page.mouse.click(pt.x, pt.y);
    await page.locator(`${R} .pl-fleche[data-id="${id}"][data-sel]`).waitFor();
  }
  /* Répondre à la question du nombre de passages (null : renoncer). */
  async function passages(n) {
    await page.locator(`${R} [data-pl-question]`).waitFor();
    if (n == null) await page.locator(`${R} [data-pl-annuler]`).click();
    else { await page.locator(`${R} [data-pl-passages]`).fill(String(n)); await page.locator(`${R} [data-pl-ok]`).click(); }
    await page.locator(`${R} [data-pl-question]`).waitFor({ state: 'detached' });
  }
  /* Choisir un type dans le menu « choisir un nœud ». */
  async function choisirType(type) {
    await page.locator(`.pl-menu [data-choix="${type}"]`).click();
    await page.locator('.pl-menu').waitFor({ state: 'detached' });
  }
  const touche = async (t) => { await zone.focus(); await page.keyboard.press(t); };

  return {
    R, api, editeur, panneau, zone, ouvrirOnglet, fermer, nouveau, creer, modifier, ouvrir, enregistrer, definition, noeud, fleche, valide, validation,
    boite, fl, sortie, palette, centre, glisser, relier, selectionner, surFleche, cliquerFleche, passages, choisirType, touche, nomDe,
  };
}

/* ---------- les garanties du routage, relues à l'écran (`data-points`) : les mêmes que test/pipeline-routage.test.js ---------- */

/* Ce que le dessin expose : les boîtes (rectangles dans le plan), les tracés, les étiquettes. Jamais un pixel d'écran. */
const lireDessin = (page) => page.evaluate((sel) => {
  const racine = document.querySelector(sel);
  const px = (v) => Number(String(v).replace('px', ''));
  return {
    boites: [...racine.querySelectorAll('.pl-noeud')].map((b) => ({ cle: b.dataset.cle, x: px(b.style.left), y: px(b.style.top), w: px(b.style.width), h: px(b.style.height) })),
    traces: [...racine.querySelectorAll('.pl-fleche')].map((g) => ({ id: g.dataset.id, de: g.dataset.de, issue: g.dataset.issue, vers: g.dataset.vers, max: g.dataset.max, points: JSON.parse(g.dataset.points) })),
    etiquettes: [...racine.querySelectorAll('.pl-etiq rect')].map((r) => ({ id: r.parentNode.dataset.etiq, x: Number(r.getAttribute('x')), y: Number(r.getAttribute('y')), w: Number(r.getAttribute('width')), h: Number(r.getAttribute('height')) })),
    derivations: racine.querySelectorAll('.pl-fl-derivation').length,
  };
}, R);

const troncons = (t) => t.points.slice(1).map((b, i) => {
  const a = t.points[i], hz = a[1] === b[1];
  return { t, a, b, hz, biais: a[0] !== b[0] && a[1] !== b[1], c: hz ? a[1] : a[0], lo: hz ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]), hi: hz ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]) };
});
/* Rend la liste des manquements (vide : les cinq garanties tiennent). */
function manquementsRoutage(d) {
  const out = [];
  const segs = d.traces.flatMap(troncons);
  const memeIssue = (a, b) => a.de === b.de && a.issue === b.issue;
  // 1. aucun tronçon ne traverse une boîte ; toute ligne est brisée à angles droits
  for (const s of segs) {
    if (s.biais) out.push(`tronçon en biais sur ${s.t.id}`);
    for (const b of d.boites) {
      const dedans = s.hz ? (s.c > b.y && s.c < b.y + b.h && s.hi > b.x && s.lo < b.x + b.w) : (s.c > b.x && s.c < b.x + b.w && s.hi > b.y && s.lo < b.y + b.h);
      if (dedans) out.push(`${s.t.id} passe sous ${b.cle}`);
    }
  }
  // 2. deux flèches ne partagent aucun tronçon (hors tronc commun d'une même issue)
  for (let i = 0; i < segs.length; i += 1) {
    for (let j = i + 1; j < segs.length; j += 1) {
      const a = segs[i], b = segs[j];
      if (a.t === b.t || a.hz !== b.hz || a.c !== b.c || memeIssue(a.t, b.t)) continue;
      if (Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) > 0) out.push(`${a.t.id} et ${b.t.id} se superposent`);
    }
  }
  // 3. tout croisement est à angle droit, hors coin et hors étiquette
  for (const h of segs.filter((s) => s.hz)) {
    for (const v of segs.filter((s) => !s.hz && !s.biais)) {
      if (v.t === h.t || memeIssue(v.t, h.t)) continue;
      const touche = v.c >= h.lo && v.c <= h.hi && h.c >= v.lo && h.c <= v.hi;
      if (!touche) continue;
      const franc = v.c > h.lo && v.c < h.hi && h.c > v.lo && h.c < v.hi;
      if (!franc) out.push(`${h.t.id} et ${v.t.id} se touchent dans un coin`);
      for (const e of d.etiquettes) if (v.c > e.x && v.c < e.x + e.w && h.c > e.y && h.c < e.y + e.h) out.push(`croisement ${h.t.id} × ${v.t.id} sur l'étiquette de ${e.id}`);
    }
  }
  // 4. deux flèches n'arrivent jamais au même point d'entrée
  const arrivees = new Map();
  for (const t of d.traces) {
    const p = t.points[t.points.length - 1].join(',');
    if (arrivees.has(p)) out.push(`${t.id} et ${arrivees.get(p)} entrent au même point`);
    arrivees.set(p, t.id);
  }
  // 5. deux étiquettes ne se recouvrent pas
  for (let i = 0; i < d.etiquettes.length; i += 1) {
    for (let j = i + 1; j < d.etiquettes.length; j += 1) {
      const a = d.etiquettes[i], b = d.etiquettes[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) out.push(`les étiquettes de ${a.id} et ${b.id} se recouvrent`);
    }
  }
  return out;
}

module.exports = { R, N, F, doc, DEPART, ecran, lireDessin, manquementsRoutage };
