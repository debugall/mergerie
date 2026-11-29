'use strict';
/* LA MESURE DU CONTRASTE (WCAG AA), partagée par les tests d'écran : `e2e-contraste` la passe sur tous les onglets,
   les tests des pipelines sur leurs écrans. `sonde(racine)` rend le texte à évaluer dans la page (`page.evaluate`) :
   `{ vus, sous: [{ txt, sel, px, r, seuil }] }` — `sous`, les textes visibles sous leur seuil. */

/* La sonde tourne DANS la page : elle a besoin des styles calculés, que seul le navigateur
   connaît. Rendue en chaîne parce qu'elle est passée à `page.evaluate`. */
const SONDE = `(() => {
  const lum = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  /* Chrome rend un \`color-mix()\` sous la forme \`color(srgb 0.07 0.5 0.29 / 0.14)\` — des
     FRACTIONS, là où \`rgb()\` donne des entiers 0-255. Lues telles quelles, ces trois valeurs
     valaient un noir presque opaque : le fond composé virait au gris, et la sonde accusait des
     couleurs qui n'existaient pas (le motif « teinte sur fond de la même teinte » est justement
     celui qui passe par \`color-mix\` partout dans l'application). */
  const parse = (s) => { const n = (s.match(/[\\d.]+/g) || []).map(Number); return /^color\\(/.test(s) ? n.map((v, i) => (i < 3 ? v * 255 : v)) : n; };
  const compose = (fg, bg) => { const a = fg[3] === undefined ? 1 : fg[3]; return [0, 1, 2].map((i) => fg[i] * a + bg[i] * (1 - a)); };
  const fondDe = (el) => {
    const pile = []; let e = el;
    while (e) { const p = parse(getComputedStyle(e).backgroundColor); if (p.length >= 3) pile.push(p); e = e.parentElement; }
    let bg = [255, 255, 255];
    for (const p of pile.reverse()) bg = compose(p, bg);
    return bg;
  };
  const out = [];
  let vus = 0;
  for (const el of document.querySelectorAll('body *')) {
    if (!el.offsetParent && el.tagName !== 'BODY') continue;
    const txt = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent.trim()).join('');
    if (!txt) continue;
    vus += 1;
    const cs = getComputedStyle(el);
    const px = parseFloat(cs.fontSize);
    // WCAG : 3:1 pour du « grand texte » (24px, ou 18.66px en gras), 4.5:1 sinon.
    const seuil = (px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700)) ? 3 : 4.5;
    const bg = fondDe(el);
    const fg = compose(parse(cs.color), bg);
    const a = lum(fg); const b = lum(bg);
    const r = Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100;
    if (r < seuil) out.push({ txt: txt.slice(0, 34), sel: String(el.className || el.tagName).slice(0, 40), px, r, seuil });
  }
  return { vus, sous: out };
})()`;

/* La même mesure, bornée à ce que contient `racine` (un sélecteur CSS). */
const sonde = (racine) => SONDE.replace("document.querySelectorAll('body *')", `document.querySelectorAll(${JSON.stringify(`${racine} *`)})`);

module.exports = { SONDE, sonde };
