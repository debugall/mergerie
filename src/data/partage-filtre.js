'use strict';
/* CE QUI PEUT ENTRER DANS LE DÉPÔT PARTAGÉ, ET EN SORTIR (secu_action_plan.md, P5).
 *
 * Le store demande ici, fichier par fichier :
 * - `exclue(table)` : la catégorie est-elle fermée par la politique ? Alors ni écrite, ni lue, ni retirée ;
 * - `exporter(table, fichiers)` : un secret, un motif de la politique, une pierre tombale ? Alors rien n'est écrit,
 *   la ligne reste ici, et l'écran dit pourquoi ;
 * - `importer(table, relatif, doc)` : même contrôle à l'arrivée. Un document refusé n'entre pas, et la ligne déjà en
 *   base n'en sort pas — refuser n'est pas effacer ;
 * - `echu(relatif)` / `tombe(relatif)` : la rétention (lot 2).
 * Sans les clés de la politique, chaque réponse est celle d'avant : tout passe.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const politique = require('../core/politique');
const scan = require('../core/secrets-scan');
const { SHARED_DIR } = require('../core/paths');
const categories = require('./categories');
const { etat } = require('./localstate');
const i18n = require('../core/i18n');

const BLOQUE = 'partage_bloque';
const ECHU = 'partage_echu';
const TOMBES = 'tombes';

const exclue = (table) => categories.exclue(table);

/** Le mode de détection : `null` (rien), `'signaler'` ou `'bloquer'`. Des motifs seuls bloquent sur eux seuls. */
function reglage() {
  const mode = politique.parametre('partage', 'secrets') || null;
  const motifs = scan.motifsPolitique(politique.parametre('partage', 'motifs'));
  return { mode, motifs, actif: !!(mode || motifs.length) };
}

/** Le document d'un fichier tel qu'on l'écrit : JSON relu, Markdown en `{ corps }`. */
const docDe = (f) => {
  if (!f.chemin.endsWith('.json')) return { corps: f.contenu };
  try { return JSON.parse(f.contenu); } catch { return { corps: f.contenu }; }
};

/** Les trouvailles qui bloquent un document, selon le réglage. */
function trouvailles(doc, r) {
  const { bloquants, signales } = scan.scannerDocument(doc, { motifs: r.motifs, entropie: !!r.mode });
  const bloque = bloquants.filter((b) => r.mode === 'bloquer' || b.type.startsWith('motif:'));
  const signale = [...bloquants.filter((b) => !bloque.includes(b)), ...signales];
  return { bloque, signale };
}

const dits = new Set();
function noter(relatif, sens, bloque, signale) {
  const cle = `${sens}:${relatif}`;
  if (!bloque.length && !signale.length) {
    if (etat.lire(BLOQUE, cle, 'raison')) etat.ecrire(BLOQUE, cle, 'raison', null);
    return;
  }
  const valeur = JSON.stringify({ sens, bloque, signale, chemin: relatif });
  if (etat.lire(BLOQUE, cle, 'raison') === valeur) return;
  etat.ecrire(BLOQUE, cle, 'raison', valeur);
  // Dit une fois par fichier et par contenu, pas à chaque synchronisation.
  const d = `${cle}:${valeur}`;
  if (dits.has(d)) return;
  dits.add(d);
  if (bloque.length) {
    console.log(`[partage] ${relatif} ${i18n.t(sens === 'export' ? 'log.partage.non-envoye' : 'log.partage.non-importe')} : ${bloque.map((b) => `${b.type} (${b.champ || 'corps'})`).join(', ')}`);
    politique.signalerRefus('partage-secret', { sens, chemin: relatif, types: [...new Set(bloque.map((b) => b.type))] });
  }
}

/** La pierre tombale d'un chemin, posée par l'outil d'administration ou une purge. */
const cheminTombe = (relatif) => `${TOMBES}/${crypto.createHash('sha256').update(String(relatif)).digest('hex')}.json`;
const tombe = (relatif) => fs.existsSync(path.join(SHARED_DIR, cheminTombe(relatif)));
/** Un fichier échu ICI par la rétention locale : il reste dans le dépôt, et ne revient pas. */
const echu = (relatif) => !!etat.lire(ECHU, relatif, 'le');
const marquerEchu = (relatif) => etat.ecrire(ECHU, relatif, 'le', new Date().toISOString());

/**
 * Ces fichiers peuvent-ils partir ? `false` : rien n'est écrit ni retiré, la ligne reste ici.
 * @param {string} table @param {{ chemin: string, contenu: string }[]} fichiers
 */
function exporter(table, fichiers, binaires = []) {
  if (fichiers.some((f) => tombe(f.chemin))) return false;
  const r = reglage();
  if (!r.actif) return true;
  let ok = true;
  for (const f of fichiers) {
    const { bloque, signale } = trouvailles(docDe(f), r);
    noter(f.chemin, 'export', bloque, signale);
    if (bloque.length) ok = false;
  }
  // Les pièces jointes aussi : un `.env` ou une clé collés en pièce jointe bloquent tout l'élément.
  for (const b of binaires) if (!binaireAdmis(b.chemin, b.source, 'export', r)) ok = false;
  return ok;
}

/* Le contenu d'un binaire, lu comme du texte, EN ENTIER, par morceaux qui se chevauchent (un motif à cheval sur
   deux morceaux est vu) : sous la politique, ce qu'on ne peut pas inspecter ne passe pas. */
const MORCEAU = 1024 * 1024;
const CHEVAUCHEMENT = 8 * 1024;
/** Une pièce jointe peut-elle passer (à l'envoi ou à la réception) ? Illisible : refusée. */
function binaireAdmis(relatif, source, sens = 'import', r = reglage()) {
  if (!r.actif) return true;
  const bloque = [];
  const signale = [];
  let fd = null;
  try {
    fd = fs.openSync(source, 'r');
    const buf = Buffer.alloc(MORCEAU);
    let queue = '';   // la fin du morceau précédent, rescannée avec le suivant
    for (let n = fs.readSync(fd, buf, 0, MORCEAU, null); n > 0; n = fs.readSync(fd, buf, 0, MORCEAU, null)) {
      const texte = queue + buf.toString('latin1', 0, n);
      const vu = trouvailles({ corps: texte }, r);
      for (const x of vu.bloque) if (!bloque.some((y) => y.type === x.type)) bloque.push(x);
      for (const x of vu.signale) if (x.type !== 'entropie' && !signale.some((y) => y.type === x.type)) signale.push(x);
      queue = texte.slice(-CHEVAUCHEMENT);
    }
  } catch {
    bloque.push({ type: 'illisible', champ: i18n.t('log.partage.champ-piece') });
  } finally {
    if (fd !== null) try { fs.closeSync(fd); } catch { /* déjà fermé */ }
  }
  noter(relatif, sens, bloque, signale);
  return !bloque.length;
}

/** Ce document peut-il entrer ? Rend la raison du refus, ou `null`. */
function importer(table, relatif, doc) {
  const r = reglage();
  if (!r.actif) return null;
  const { bloque, signale } = trouvailles(doc, r);
  noter(relatif, 'import', bloque, signale);
  return bloque.length ? i18n.t('err.partage.bloque', { types: [...new Set(bloque.map((b) => b.type))].join(', ') }) : null;
}

/** Ce qui est retenu ou signalé, pour l'écran : `[{ chemin, sens, bloque, signale, at }]`. */
function liste() {
  return db.prepare('SELECT ref, value, updated_at FROM local_state WHERE kind = ? ORDER BY updated_at DESC LIMIT 500')
    .all(BLOQUE)
    .map((l) => { try { return { ...JSON.parse(l.value), at: l.updated_at }; } catch { return null; } })
    .filter(Boolean);
}

/* Une pierre tombale est-elle AUTHENTIFIÉE ? Sous `partage.signature`, chaque commit intégré l'est (par une clé de
   la politique) ; sans elle, une pierre tombale reste soumise au garde-fou des disparitions massives. */
const tombesAuthentifiees = () => !!politique.parametre('partage', 'signature');

module.exports = { tombesAuthentifiees, binaireAdmis, exclue, exporter, importer, liste, tombe, cheminTombe, echu, marquerEchu, TOMBES, reglage };
