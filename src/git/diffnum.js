'use strict';
/* NUMÉROTER UN DIFF — pour que l'IA cite des numéros de ligne JUSTES.
 *
 * La review ne reçoit que le patch. Or un patch ne porte les numéros que dans ses en-têtes
 * `@@ -a,b +c,d @@` : pour dire « ligne 137 », un modèle doit compter les lignes depuis
 * l'en-tête, à la main, sur des dizaines de hunks. Il y arrive souvent, pas toujours — d'où
 * des rapports dont les numéros tombent à côté du code affiché à droite, et un lecteur qui
 * doute du rapport entier pour une ligne fausse.
 *
 * On lui donne donc le travail déjà fait : chaque ligne du diff préfixée de son numéro RÉEL
 * dans la version finale du fichier. Une ligne supprimée n'existe pas dans cette version : sa
 * colonne reste vide (son numéro dans l'ANCIENNE version n'aiderait qu'à se tromper).
 *
 * Pur : ni disque ni réseau, donc testable sans dépôt.
 */

const MAX_LIGNES = 20000;   // borne de sécurité : un diff géant ne doit pas gonfler le prompt

/* LE NOM QUE GIT MET ENTRE GUILLEMETS (accents, guillemets, caractères de contrôle, espaces en fin) : `"b/\303\251.js"`,
   échappements à la C, octets en octal. Décodé en UTF-8 ; illisible → `null`. */
function decoderNom(brut) {
  if (!brut.startsWith('"')) return brut;
  if (!/^"(?:[^"\\]|\\.)*"$/.test(brut)) return null;
  const octets = [];
  const corps = brut.slice(1, -1);
  const SIMPLES = { n: 10, t: 9, r: 13, a: 7, b: 8, f: 12, v: 11, '"': 34, '\\': 92 };
  for (let i = 0; i < corps.length; i += 1) {
    const c = corps[i];
    if (c !== '\\') { octets.push(...Buffer.from(c, 'utf8')); continue; }
    const o = /^[0-7]{3}/.exec(corps.slice(i + 1));
    if (o) { octets.push(parseInt(o[0], 8)); i += 3; continue; }
    const s = SIMPLES[corps[i + 1]];
    if (s === undefined) return null;
    octets.push(s); i += 1;
  }
  return Buffer.from(octets).toString('utf8');
}

/* L'EN-TÊTE `+++` D'UN FICHIER, et lui seul. Un en-tête n'existe qu'entre `diff --git` (ou le début du texte) et le
   premier `@@` du fichier : DANS un hunk, une ligne ajoutée dont le texte commence par `++ b/x` s'écrit `+++ b/x`, et la
   prendre pour un en-tête ouvrirait un faux fichier — une MR renumérotait ainsi ce que lit l'IA. Rend `undefined`
   (pas un en-tête), `null` (fichier supprimé, ou nom illisible) ou le chemin. */
function fichierDEntete(l) {
  const m = /^\+\+\+ (.+?)\t?$/.exec(l);
  if (!m) return undefined;
  if (m[1] === '/dev/null') return null;
  const nom = decoderNom(m[1]);
  return nom && nom.startsWith('b/') ? nom.slice(2) : null;
}

/* Rend une vue numérotée du diff unifié. Format volontairement proche du patch — mêmes
   marqueurs `+`/`-`/espace — pour que l'IA reconnaisse ce qu'elle lit, avec le numéro devant. */
/* Le nom tel que l'en-tête l'imprime : décodé, il peut porter un saut de ligne ou un caractère de contrôle (git l'a cité
   pour ça) — imprimé tel quel, il ouvrirait une fausse ligne `=== autre.js ===` dans ce que lit l'IA. Sur une seule ligne,
   échappé ; la clé des lignes ancrables (`lignesAncrables`) garde le nom exact. */
const nomAffiche = (nom) => (/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/.test(nom)
  ? JSON.stringify(nom).replace(/[\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
  : nom);

function annoterDiff(diff) {
  const lignes = String(diff || '').split('\n');
  const out = [];
  let fichier = null;
  let n = 0;                 // prochaine ligne de la version finale
  let tronque = false;

  let entete = true;         // entre `diff --git` et le premier `@@` : seuls endroits où `+++`/`---` sont des en-têtes
  for (const l of lignes) {
    if (out.length >= MAX_LIGNES) { tronque = true; break; }
    if (l.startsWith('diff --git ')) { fichier = null; entete = true; continue; }
    if (entete) {
      const f = fichierDEntete(l);
      if (f !== undefined) { fichier = f; if (fichier) out.push(`=== ${nomAffiche(fichier)} ===`); continue; }
    }
    const mh = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (mh) { n = Number(mh[1]); entete = false; out.push(`     … ${l}`); continue; }
    if (entete || !fichier) continue;             // en-têtes `index`, `--- a/…`, `new file mode`…
    if (l.startsWith('+')) { out.push(`${String(n).padStart(6)} ${l}`); n += 1; continue; }
    if (l.startsWith('-')) { out.push(`       ${l}`); continue; }   // absente de la version finale
    if (l.startsWith('\\')) { out.push(`       ${l}`); continue; }  // « \ No newline at end of file »
    // Ligne de contexte (préfixe espace) — et tolérance à un contexte sans préfixe.
    out.push(`${String(n).padStart(6)} ${l.startsWith(' ') ? l : ` ${l}`}`);
    n += 1;
  }
  if (tronque) out.push(`     ${require('../core/i18n').t('review.diffnum.tronque', { max: MAX_LIGNES })}`);
  return out.join('\n');
}

/* A7 — OÙ UN COMMENTAIRE PEUT S'ACCROCHER, et où il ne peut pas.
 *
 * Un constat cite une ligne de la VERSION FINALE du fichier (c'est ce que `annoterDiff` donne
 * à l'IA). Mais un commentaire inline ne s'accroche pas n'importe où : la forge n'accepte
 * qu'une ligne présente dans le diff. Trois cas, et ils ne s'écrivent pas pareil :
 *
 *   ligne AJOUTÉE   → `new_line` seul ;
 *   ligne de CONTEXTE (inchangée, mais dans un hunk) → `new_line` ET `old_line`, sinon GitLab
 *     refuse la position ;
 *   ligne HORS DU DIFF → aucun ancrage possible. L'IA a parfaitement le droit de parler d'une
 *     ligne qu'elle n'a pas vue changer (« cette fonction est maintenant appelée avec null ») ;
 *     ce qui n'est pas permis, c'est d'en faire un commentaire posé sur une ligne que personne
 *     n'a touchée.
 *
 * Rend `Map<fichier, Map<ligne finale, { old_line }>>`. `old_line` vaut `null` sur une ligne
 * ajoutée — c'est exactement ce que la position attend.
 */
function lignesAncrables(diff) {
  const out = new Map();
  let fichier = null;
  let n = 0;   // ligne courante dans la version finale
  let o = 0;   // ligne courante dans l'ancienne version
  let entete = true;   // comme `annoterDiff` : `+++`/`---` ne sont des en-têtes qu'avant le premier `@@` du fichier
  for (const l of String(diff || '').split('\n')) {
    if (l.startsWith('diff --git ')) { fichier = null; entete = true; continue; }
    if (entete) {
      const f = fichierDEntete(l);
      if (f !== undefined) { fichier = f; if (fichier && !out.has(fichier)) out.set(fichier, new Map()); continue; }
    }
    const mh = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
    if (mh) { o = Number(mh[1]); n = Number(mh[2]); entete = false; continue; }
    /* Les en-têtes (`--- a/x`, `index`, `new file mode`…) ne sont pas des lignes : avant le premier `@@`, rien ne compte. */
    if (entete || !fichier) continue;
    if (l.startsWith('\\')) continue;                       // « \ No newline at end of file »
    if (l.startsWith('+')) { out.get(fichier).set(n, { old_line: null }); n += 1; continue; }
    if (l.startsWith('-')) { o += 1; continue; }            // absente de la version finale
    out.get(fichier).set(n, { old_line: o });               // contexte : les DEUX numéros
    n += 1; o += 1;
  }
  return out;
}

module.exports = { annoterDiff, lignesAncrables, decoderNom, MAX_LIGNES };
