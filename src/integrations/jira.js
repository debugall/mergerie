'use strict';
/* Client Jira Cloud minimal + convertisseur ADF → Markdown (ideas.md « Fetch Jira »).

   Auth : Basic base64(email:token). API REST v3.
   La description v3 est en ATLASSIAN DOCUMENT FORMAT — un arbre JSON, pas du texte.
   On le convertit en Markdown lisible : la cible est un PROMPT D'IA, pas un rendu
   pixel, donc « lisible et structuré » suffit. Tout nœud inconnu : on descend dans
   son contenu et on garde le texte (jamais de perte sèche). */

const https = require('https');
const http = require('http');
const { t } = require('../core/i18n');
const JETONSRT = require('../../public/runtime/jetons-runtime.js');

// Client HTTP autonome (Jira Cloud est en TLS public : pas d'agent CA self-signed).
/* LE QUOTA D'APPELS DE JIRA, RESPECTÉ PLUTÔT QUE DEVINÉ. Jira Cloud ne publie pas de budget : il
   répond 429 (ou 503) avec `Retry-After` quand on dépasse. On fait donc deux choses : au plus
   `PARALLELE_JIRA` requêtes en vol (deux écrans qui paginent en même temps ne font pas une rafale),
   et sur 429/503 on attend le délai demandé (borné) avant de rejouer, quelques fois ; au-delà, une
   erreur qui dit « Jira limite les appels », pas un « Jira 429 » muet. */
const PARALLELE_JIRA = 4;
const REJOUES_MAX = 3;
const ATTENTE_MAX_MS = 30000;
let enVol = 0; const fileAttente = [];
function prendreTour() {
  if (enVol < PARALLELE_JIRA) { enVol += 1; return Promise.resolve(); }
  return new Promise((ok) => fileAttente.push(ok));
}
function rendreTour() {
  const suivant = fileAttente.shift();
  if (suivant) suivant(); else enVol -= 1;
}
const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));
function delaiDemande(res, tentative) {
  const brut = String(res.headers && res.headers['retry-after'] || '').trim();
  const secondes = Number(brut);
  if (Number.isFinite(secondes) && secondes >= 0 && brut !== '') return Math.min(ATTENTE_MAX_MS, secondes * 1000);
  const date = Date.parse(brut);
  if (Number.isFinite(date)) return Math.min(ATTENTE_MAX_MS, Math.max(0, date - Date.now()));
  return Math.min(ATTENTE_MAX_MS, 1000 * 2 ** tentative);   // sans indication : 1 s, 2 s, 4 s
}
function requeteBrute(url, { method = 'GET', headers = {}, body = null } = {}) {
  const sortie = require('../core/sortie');
  return new Promise((resolve, reject) => {
    // P7 : l'hôte sous la politique ; P8 : un jeton refusé n'est pas réessayé en boucle.
    try { sortie.controler(url, 'jira'); sortie.avantRequete(url, headers); } catch (e) { reject(e); return; }
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      method, hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, headers,
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        sortie.apresRequete(url, headers, res.statusCode || 0);
        resolve({ status: res.statusCode, statusText: res.statusMessage || '', body: data, headers: res.headers || {} });
      });
    });
    req.on('error', reject);
    req.setTimeout(15000, () => { req.destroy(new Error('timeout Jira (15 s)')); });
    if (body != null) req.write(body);
    req.end();
  });
}
async function request(url, opts = {}) {
  await prendreTour();
  try {
    for (let tentative = 0; ; tentative += 1) {
      const res = await requeteBrute(url, opts);
      const limite = res.status === 429 || (res.status === 503 && res.headers['retry-after'] != null);
      if (!limite) return res;
      const delai = delaiDemande(res, tentative);
      if (tentative >= REJOUES_MAX) { const e = new Error(t('err.jira.rate-limited', { seconds: Math.ceil(delai / 1000) })); e.code = 'JIRA_RATE_LIMITED'; e.status = res.status; throw e; }
      await attendre(delai);
    }
  } finally { rendreTour(); }
}

function applyMarks(text, marks) {
  let s = text;
  for (const m of marks || []) {
    if (m.type === 'strong') s = `**${s}**`;
    else if (m.type === 'em') s = `_${s}_`;
    else if (m.type === 'code') s = `\`${s}\``;
    else if (m.type === 'strike') s = `~~${s}~~`;
    else if (m.type === 'link' && m.attrs && m.attrs.href) {
      // Défense en profondeur : le contenu Jira est EXTERNE. On ne propage qu'un
      // href http(s)/mailto ; toute autre URL (javascript:, data:…) est écartée et
      // le texte reste en clair. Le rendu (mdToHtml) est déjà sûr (échappe + n'émet
      // aucune ancre), mais ce texte est aussi stocké et injecté dans le prompt IA.
      s = /^(https?:|mailto:)/i.test(m.attrs.href) ? `[${s}](${m.attrs.href})` : s;
    }
  }
  return s;
}

// Concatène le rendu inline des enfants (texte + marks, sauts de ligne).
function inline(nodes) {
  return (nodes || []).map((n) => {
    if (n.type === 'text') return applyMarks(n.text || '', n.marks);
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return `@${(n.attrs && (n.attrs.text || n.attrs.displayName)) || ''}`.replace(/^@@/, '@');
    if (n.type === 'emoji') return (n.attrs && (n.attrs.text || n.attrs.shortName)) || '';
    if (n.type === 'inlineCard' && n.attrs && n.attrs.url) return n.attrs.url;
    // nœud inline inconnu : on tente son contenu, sinon rien.
    return n.content ? inline(n.content) : '';
  }).join('');
}

// Rend un bloc et ses enfants. `depth` sert à l'indentation des listes imbriquées.
function block(node, depth = 0) {
  if (!node) return '';
  const kids = node.content || [];
  switch (node.type) {
    case 'doc':
      return kids.map((k) => block(k, depth)).filter((s) => s !== '').join('\n\n');
    case 'paragraph':
      return inline(kids);
    case 'heading': {
      const lvl = Math.min(6, (node.attrs && node.attrs.level) || 1);
      return `${'#'.repeat(lvl)} ${inline(kids)}`;
    }
    case 'blockquote':
      return kids.map((k) => block(k, depth)).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
    case 'bulletList':
    case 'orderedList': {
      const ordered = node.type === 'orderedList';
      return kids.map((li, i) => {
        const marker = ordered ? `${i + 1}.` : '-';
        const inner = (li.content || []).map((k) => block(k, depth + 1)).join('\n');
        // 1re ligne préfixée par la puce, lignes suivantes indentées.
        const lines = inner.split('\n');
        const head = `${'  '.repeat(depth)}${marker} ${lines.shift() || ''}`;
        const rest = lines.map((l) => `${'  '.repeat(depth + 1)}${l}`);
        return [head, ...rest].join('\n');
      }).join('\n');
    }
    case 'listItem':
      return kids.map((k) => block(k, depth)).join('\n');
    case 'codeBlock': {
      const lang = (node.attrs && node.attrs.language) || '';
      return `\`\`\`${lang}\n${inline(kids)}\n\`\`\``;
    }
    case 'rule':
      return '---';
    case 'panel':
      // panneau (info/note/warning) : on garde le contenu, préfixé.
      return kids.map((k) => block(k, depth)).join('\n\n');
    case 'table':
      return renderTable(node);
    case 'mediaSingle':
    case 'mediaGroup':
      // Image embarquée : si son nom de fichier correspond à une pièce jointe connue, on émet
      // une image Markdown vers le proxy (rendu inline) ; sinon un placeholder nommé.
      return kids.map((m) => mediaMd(m)).filter(Boolean).join('\n\n') || t('jira.piece-jointe');
    default:
      // nœud bloc inconnu : on descend, on ne perd rien.
      return kids.length ? kids.map((k) => block(k, depth)).join('\n\n') : inline(kids);
  }
}

/* Un tableau Markdown tient sur UNE LIGNE par cellule. Jira, lui, autorise n'importe quel
   bloc dans une cellule — et s'en sert : la mise en page courante d'un ticket technique est
   une étiquette à gauche, un bloc de code à droite. Aplatir cela en cellules détruisait
   exactement ce qu'on venait lire : le JSON se retrouvait sur une seule ligne, indentations
   écrasées par le repli HTML, incopiable.

   Quand une cellule porte un tel bloc, on DÉPLIE le tableau : chaque ligne devient une suite
   de blocs rendus normalement, les lignes séparées par une règle. On perd la grille — qui
   n'était de toute façon qu'une mise en page — et on garde le contenu. */
const BLOC_HORS_CELLULE = new Set([
  'codeBlock', 'bulletList', 'orderedList', 'table', 'heading', 'blockquote',
  'mediaSingle', 'mediaGroup', 'rule', 'panel',
]);
const cellulesDe = (row) => (row.content || []).filter((c) => c.type === 'tableCell' || c.type === 'tableHeader');
const celluleRiche = (c) => {
  const kids = c.content || [];
  // Plusieurs paragraphes souffrent du même écrasement : ils se collaient bout à bout.
  return kids.some((k) => BLOC_HORS_CELLULE.has(k.type))
    || kids.filter((k) => k.type === 'paragraph').length > 1;
};

function renderTable(node) {
  const rows = (node.content || []).filter((r) => r.type === 'tableRow');
  if (!rows.length) return '';

  if (rows.some((r) => cellulesDe(r).some(celluleRiche))) {
    return rows
      .map((r) => cellulesDe(r)
        .map((c) => (c.content || []).map((k) => block(k)).filter((s) => s !== '').join('\n\n'))
        .filter((s) => s !== '').join('\n\n'))
      .filter((s) => s !== '').join('\n\n---\n\n');
  }

  /* Tableau ordinaire. Les cellules passent par `block()` et non par leur contenu aplati :
     descendre d'un niveau perdait le TYPE du bloc, donc ses marques. Un `|` est échappé —
     sans quoi il ouvrirait une colonne de plus et décalerait toute la ligne. */
  const texte = (c) => (c.content || [])
    .map((k) => block(k)).join(' ').replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim();
  /* Markdown n'a d'en-tête qu'en LIGNE. Un en-tête de colonne — la première cellule d'un
     tableau clé/valeur — n'a donc pas d'équivalent : on le met en gras, faute de quoi il se
     confondrait avec les données qu'il intitule. */
  const cells = (row, enTete) => cellulesDe(row)
    .map((c) => { const txt = texte(c); return (!enTete && c.type === 'tableHeader' && txt) ? `**${txt}**` : txt; });

  /* Une VRAIE ligne d'en-tête a TOUTES ses cellules en `tableHeader` : c'est ce que produit
     la case « ligne d'en-tête » de Jira. Promouvoir `rows[0]` sans vérifier déguisait en
     titre la première ligne de données d'un tableau qui n'en avait pas — et, sur un tableau
     clé/valeur (en-tête en première COLONNE, donc première ligne mixte), sacrifiait une paire
     entière. Faute de ligne d'en-tête, on en émet une VIDE : Markdown en exige une, et un
     en-tête vide ne ment sur rien — l'affichage la masque (cf. `md-table-nohead`). */
  const avecEnTete = cellulesDe(rows[0]).length > 0
    && cellulesDe(rows[0]).every((c) => c.type === 'tableHeader');
  const corps = avecEnTete ? rows.slice(1) : rows;
  const nbCol = Math.max(...rows.map((r) => cellulesDe(r).length));
  const head = avecEnTete ? cells(rows[0], true) : Array(nbCol).fill('');

  const out = [];
  out.push(`| ${head.join(' | ')} |`);
  out.push(`| ${head.map(() => '---').join(' | ')} |`);
  for (const r of corps) out.push(`| ${cells(r, false).join(' | ')} |`);
  return out.join('\n');
}

// Convertit une description ADF (ou une chaîne, ou null) en Markdown.
// Map { filename minuscule → id de pièce jointe } pour résoudre les images embarquées vers le
// proxy de téléchargement. Positionnée le temps d'une conversion (les fonctions block/inline
// sont module-scopées ; on évite de threader le contexte dans toute la récursion).
let _mediaMap = null;
function mediaMd(m) {
  const at = (m && m.attrs) || {};
  const name = at.alt || at.__fileName || at.title || '';
  const id = _mediaMap && name ? _mediaMap[String(name).toLowerCase()] : null;
  if (id) return `![${String(name).replace(/[[\]]/g, '')}](/api/jira/attachment/${id})`;
  return name ? `_${String(name).replace(/[_]/g, ' ')}_` : t('jira.piece-jointe');
}

function adfToMarkdown(adf, opts) {
  if (adf == null) return '';
  if (typeof adf === 'string') return adf.trim();          // v2 / renderedFields déjà texte
  _mediaMap = (opts && opts.attachments) || null;
  try { return block(adf).replace(/\n{3,}/g, '\n\n').trim(); }
  catch { return ''; }                                     // ADF biscornu : on n'échoue jamais
  finally { _mediaMap = null; }
}

/* ---------- Récupération d'un ticket ---------- */

// Déduit la clé de ticket (ex. PROJ-21977) : d'abord entre crochets dans le titre,
// sinon depuis la branche source. Partagé par discover et server.
/* UNE DATE OU UN HORODATAGE N'EST PAS UN NUMÉRO DE TICKET. `ci/fix-ci-2026-12-27` donnait le ticket « CI-2026 », affiché
   sur la session avec son lien Jira ; `fix-ci-1798412345` aurait donné « CI-1798412345 ». On écarte un nombre suivi
   de `-MM-JJ`, et tout nombre de plus de sept chiffres. La même règle vit dans `sessions/soumission.js`. */
const CLE_DE_BRANCHE = /(?<![A-Za-z0-9])([A-Za-z]+-(?!\d{4}-\d{2}-\d{2}(?!\d))\d{1,7})(?!\d)/;
function ticketKey(title, branch) {
  let m = /\[([A-Za-z]+-\d+)\]/.exec(title || '');
  if (m) return m[1].toUpperCase();
  m = CLE_DE_BRANCHE.exec(branch || '');
  return m ? m[1].toUpperCase() : null;
}

function isConfigured(cfg) {
  return !!(cfg && cfg.jira_url && cfg.jira_email && cfg.jira_token);
}

function authHeader(cfg) {
  const b64 = Buffer.from(`${cfg.jira_email}:${cfg.jira_token}`).toString('base64');
  return `Basic ${b64}`;
}

/* Récupère summary + description d'un ticket. Renvoie { summary, descriptionMd, key }.
   Lève une erreur claire sur 401/403/404 pour que l'appelant la stocke/affiche. */
async function fetchIssue(cfg, key) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const base = String(cfg.jira_url).trim().replace(/\/+$/, '');
  /* `comment` dans les champs : la première page des commentaires vient avec le ticket, SANS
     appel de plus — c'est là qu'on cherche le commentaire « #tech » (cf. `commentaireTech`). */
  const url = `${base}/rest/api/3/issue/${encodeURIComponent(key)}?fields=summary,description,status,attachment,issuetype,issuelinks,comment`;
  const res = await request(url, {
    headers: { Authorization: authHeader(cfg), Accept: 'application/json' },
  });
  if (res.status === 401 || res.status === 403) throw new Error(t('err.jira.denied', { status: res.status }));
  if (res.status === 404) throw new Error(`Jira 404 : ticket ${key} introuvable`);
  if (res.status < 200 || res.status >= 300) throw new Error(`Jira ${res.status} ${res.statusText}`);
  let data;
  try { data = JSON.parse(res.body); } catch { throw new Error(t('err.jira.not-json')); }
  const fields = data.fields || {};
  /* Les commentaires : ceux venus avec le ticket ; sinon (un serveur qui ne les joint pas) une
     lecture à part, best-effort — un ticket sans ses commentaires reste un ticket. */
  let commentaires = fields.comment && Array.isArray(fields.comment.comments) ? fields.comment.comments : null;
  if (!commentaires) {
    try {
      const c = await jiraGet(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?maxResults=100&orderBy=created`);
      commentaires = c.comments || [];
    } catch { commentaires = []; }
  }
  const marqueur = marqueurTech(cfg);
  /* Les images EMBARQUÉES d'un commentaire sont des pièces jointes du ticket : nom → id, pour les
     rendre en vignette par le proxy (`![nom](/api/jira/attachment/id)`). Le « #tech », lui, part
     dans le prompt : il garde le nom seul, une adresse de proxy ne dirait rien à l'agent. */
  const attMap = {};
  for (const a of fields.attachment || []) if (a && a.filename) attMap[String(a.filename).toLowerCase()] = String(a.id);
  return {
    key: data.key || key,
    summary: fields.summary || '',
    descriptionMd: adfToMarkdown(fields.description),
    techMd: commentaireTech(commentaires.map((cm) => adfToMarkdown(cm.body)), marqueur),
    techMarker: marqueur,
    /* Les commentaires lisibles, tous ceux de la page reçue (100 au plus, sans appel de plus) :
       « Lancer ma journée » montre le ticket entier pour choisir ses dépôts, et la modale de
       session les propose à cocher. */
    comments: commentaires.slice(-100).map((cm) => ({
      id: cm.id ? String(cm.id) : '',
      author: (cm.author && cm.author.displayName) || '', created: cm.created || '', bodyMd: adfToMarkdown(cm.body, { attachments: attMap }),
    })),
    /* LE STATUT ÉTAIT DANS LA RÉPONSE ET PARTAIT À LA POUBELLE. On le garde : c'est ce qui
       permet de dire « ticket en revue » sur une merge request SANS surveiller son ticket,
       et sans un seul appel de plus — la découverte lit déjà l'issue en entier. */
    status: (fields.status && fields.status.name) || '',
    statusCategory: (fields.status && fields.status.statusCategory && fields.status.statusCategory.key) || '',
    /* Les captures du ticket : « Faire coder l'IA » les propose en cases à cocher. Sans elles,
       la route les lisait ici et n'y trouvait jamais rien hors démo. */
    attachments: (fields.attachment || []).map((a) => ({ id: a.id, filename: a.filename, mimeType: a.mimeType })),
    /* Le type (Bug, Story…) et les clés des tickets liés : ce qui qualifie une retouche après merge
       — « le ticket de B est un Bug lié à celui de A » —, lus ici, écrits nulle part chez Jira. */
    type: (fields.issuetype && fields.issuetype.name) || '',
    links: (fields.issuelinks || []).map((l) => (l && l.outwardIssue && l.outwardIssue.key) || (l && l.inwardIssue && l.inwardIssue.key) || null).filter(Boolean),
  };
}

/* LE COMMENTAIRE « #tech » : la précision technique que l'équipe pose sur le ticket en
   commentaire — là où le PO n'écrit pas —, et qui compte autant que la description pour juger
   une merge request. Le PREMIER commentaire qui commence par le marqueur, lui seul : les autres
   commentaires (relances, « reproduit en préprod ») n'ont pas leur place dans un prompt.
   Le marqueur se compare sans la casse ni les espaces — l'éditeur de Jira fait d'un « #tech »
   tapé en début de ligne un titre « # tech » —, et il est retiré du texte retenu. */
const MARQUEUR_TECH_DEFAUT = '#tech';
const marqueurTech = (cfg) => String((cfg && cfg.jira_tech_marker) || '').trim() || MARQUEUR_TECH_DEFAUT;
function commentaireTech(corps, marqueur = MARQUEUR_TECH_DEFAUT) {
  const m = String(marqueur || MARQUEUR_TECH_DEFAUT).replace(/\s+/g, '');
  if (!m) return '';
  /* Frontière après le marqueur quand il finit par une lettre : « #technique » n'est pas « #tech ». */
  const fin = /[\p{L}\p{N}_]$/u.test(m) ? '(?![\\p{L}\\p{N}_])' : '';
  const re = new RegExp(`^\\s*${[...m].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*')}${fin}`, 'iu');
  for (const texte of corps || []) {
    const s = String(texte || '');
    if (!re.test(s)) continue;
    return s.replace(re, '').replace(/^[\s:—–-]+/, '').trim();
  }
  return '';
}

/* LES COMMENTAIRES À COCHER dans la modale de session. Même nettoyage que la description : les
   lignes `&&>` (la demande) et `&&?` (le scénario attendu) n'en sortent jamais. Le commentaire
   « #tech » est MARQUÉ — il est déjà dans le contexte, l'écran le montre coché et grisé —, le
   premier seulement, comme `commentaireTech`. Un commentaire vide après nettoyage disparaît. */
function commentairesSession(comments, marqueur = MARQUEUR_TECH_DEFAUT) {
  let techVu = false;
  return (comments || []).map((c, i) => {
    const brut = String(c.bodyMd || '');
    const tech = !techVu && !!commentaireTech([brut], marqueur);
    if (tech) techVu = true;
    return { id: String(c.id || `c${i}`), author: c.author || '', created: c.created || '', body: sansMarqueurs(brut).trim(), tech };
  }).filter((c) => c.body);
}

// Bloc de contexte prêt à stocker : titre + description + le commentaire « #tech » s'il existe.
/* Le contexte d'un ticket, tel que le lit un agent — session, review, convergence. Les lignes `&&>`
   (la demande, tirée à part) et `&&?` (le scénario attendu, réservé à l'étape scénario de la chaîne)
   n'y figurent jamais, quel que soit l'appelant. */
const sansMarqueurs = (texte) => JETONSRT.retirerAttendu(JETONSRT.retirerDemande(texte));
function issueToContext(issue) {
  const parts = [];
  const description = sansMarqueurs(issue.descriptionMd);
  const tech = sansMarqueurs(issue.techMd);
  if (issue.summary) parts.push(`# ${issue.summary}`);
  if (description) parts.push(description);
  if (tech) parts.push(`## ${t('jira.tech-comment.title', { marker: issue.techMarker || MARQUEUR_TECH_DEFAUT })}\n\n${tech}`);
  return parts.join('\n\n').trim();
}

/* LA DEMANDE ÉCRITE DANS LE TICKET (`&&> …`, cf. runtime/jetons-runtime.js), LE SCÉNARIO ATTENDU (`&&? …`)
   et le contexte qui reste sans eux — ce que « Faire coder l'IA » et « Récupérer » mettent dans la modale.
   Le commentaire « #tech » l'emporte, entier, sur la description, pour l'un comme pour l'autre : on ne
   coud pas deux consignes ensemble. Les deux marqueurs quittent le contexte des deux côtés. */
function demandeTicket(issue) {
  const demande = JETONSRT.demandeDe(issue.techMd) || JETONSRT.demandeDe(issue.descriptionMd);
  const attendu = JETONSRT.attenduDe(issue.techMd) || JETONSRT.attenduDe(issue.descriptionMd);
  return { demande, attendu, context: issueToContext(issue) };
}

/* ---------- Onglet Jira : tickets qui me sont affectés ---------- */

const jiraBase = (cfg) => String(cfg.jira_url).trim().replace(/\/+$/, '');
const issueUrl = (cfg, key) => `${jiraBase(cfg)}/browse/${encodeURIComponent(key)}`;

// GET JSON authentifié, erreurs Jira remontées en clair (401/403 = auth, autres = status).
/* Jira explique ses refus dans le CORPS de la réponse (`errorMessages`) : « The JQL query is
   unbounded », « Field 'sprint' does not exist »… On les jetait, et l'utilisateur ne lisait que
   « Jira 400 Bad Request » — de quoi ne rien pouvoir faire. */
function detailErreur(body) {
  try {
    const d = JSON.parse(body || '{}');
    const msgs = [...(d.errorMessages || []), ...Object.values(d.errors || {})].filter(Boolean);
    return msgs.length ? ` : ${msgs.join(' · ').slice(0, 300)}` : '';
  } catch { return body ? ` : ${String(body).slice(0, 200)}` : ''; }
}

async function jiraGet(cfg, pathAndQuery) {
  const res = await request(jiraBase(cfg) + pathAndQuery, {
    headers: { Authorization: authHeader(cfg), Accept: 'application/json' },
  });
  if (res.status === 401 || res.status === 403) throw new Error(t('err.jira.denied', { status: res.status }));
  if (res.status === 404) throw new Error('Jira 404 : ressource introuvable');
  if (res.status < 200 || res.status >= 300) throw new Error(`Jira ${res.status} ${res.statusText}${detailErreur(res.body)}`);
  try { return JSON.parse(res.body); } catch { throw new Error(t('err.jira.not-json')); }
}

// Le même appel en POST, corps JSON — pour les points d'entrée que Jira n'offre qu'ainsi.
async function jiraPost(cfg, pathAndQuery, body) {
  const res = await request(jiraBase(cfg) + pathAndQuery, {
    method: 'POST',
    headers: { Authorization: authHeader(cfg), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(body || {}),
  });
  if (res.status === 401 || res.status === 403) throw new Error(t('err.jira.denied', { status: res.status }));
  if (res.status === 404) throw new Error('Jira 404 : ressource introuvable');
  if (res.status < 200 || res.status >= 300) throw new Error(`Jira ${res.status} ${res.statusText}${detailErreur(res.body)}`);
  try { return JSON.parse(res.body); } catch { throw new Error(t('err.jira.not-json')); }
}

const personOf = (p) => (p ? {
  accountId: p.accountId || p.name || p.key || '', name: p.displayName || p.name || '',
  email: p.emailAddress || '', avatar: (p.avatarUrls && (p.avatarUrls['24x24'] || p.avatarUrls['32x32'])) || '',
} : null);

// Recherche JQL partagée : Jira Cloud a retiré `/search` (410) → on tente `/search/jql`
// (enhanced), repli sur `/search` si 404 (Server/DC). Max 100 (page Jira).
async function runSearch(cfg, jql, fields, max = 50) {
  const n = Math.min(Math.max(1, max), 100);
  const qs = `jql=${encodeURIComponent(jql)}&maxResults=${n}&fields=${encodeURIComponent(fields)}`;
  try { return await jiraGet(cfg, `/rest/api/3/search/jql?${qs}`); }
  catch (e) { if (/Jira 404/.test(e.message)) return jiraGet(cfg, `/rest/api/3/search?${qs}`); throw e; }
}

const PLAFOND_PAGES = 1000;           // tickets lus au plus par une recherche paginée : dix pages, quelques secondes
const PAGE = 100;                     // la page maximale de Jira
/* Toutes les pages d'une recherche, jusqu'au plafond. Jira Cloud pagine `/search/jql` par
   jeton (`nextPageToken`, pas de total) ; Server/DC pagine `/search` par `startAt` et donne
   `total`. Même boucle, deux curseurs.

   Sur Cloud, la DERNIÈRE page est celle que `isLast` désigne — et non « celle sans jeton » : Jira
   a été vu rendre un jeton avec `isLast: true`, et la boucle relisait alors une page vide jusqu'au
   plafond, d'où un « plafond atteint sur 1 000 » sur un Jira qui n'en compte pas tant. Quand le
   plafond est vraiment atteint, Cloud ne donnant pas de total, on le demande à part
   (`approximate-count`) — et s'il refuse, on dit « plafond atteint » sans chiffrer l'ensemble. */
async function searchAll(cfg, jql, fields, plafond = PLAFOND_PAGES, { expand = '' } = {}) {
  const issues = []; let total = null; let token = null; let startAt = 0; let enhanced = true; let encore = true;
  while (encore && issues.length < plafond) {
    const n = Math.min(PAGE, plafond - issues.length);
    // `expand=changelog` : l'historique des transitions arrive AVEC chaque ticket — même nombre d'appels.
    const base = `jql=${encodeURIComponent(jql)}&maxResults=${n}&fields=${encodeURIComponent(fields)}${expand ? `&expand=${encodeURIComponent(expand)}` : ''}`;
    let data;
    if (enhanced) {
      try { data = await jiraGet(cfg, `/rest/api/3/search/jql?${base}${token ? `&nextPageToken=${encodeURIComponent(token)}` : ''}`); }
      catch (e) { if (!/Jira 404/.test(e.message) || token) throw e; enhanced = false; }
    }
    if (!enhanced) data = await jiraGet(cfg, `/rest/api/3/search?${base}&startAt=${startAt}`);
    const page = data.issues || [];
    issues.push(...page);
    if (data.total != null) total = data.total;
    if (enhanced) {
      const suivant = data.isLast === true ? null : (data.nextPageToken || null);
      encore = !!suivant && suivant !== token && page.length > 0;
      token = suivant;
    } else { startAt += page.length; encore = page.length > 0 && (total == null || startAt < total); }
  }
  const tronque = encore && issues.length >= plafond;
  if (tronque && total == null) {
    try { const c = await jiraPost(cfg, '/rest/api/3/search/approximate-count', { jql }); if (Number.isFinite(Number(c && c.count))) total = Number(c.count); }
    catch { /* pas de total : on dira « plafond atteint » sans chiffrer */ }
  }
  return { issues, total: tronque ? total : (total != null ? total : issues.length), tronque };
}

// Métadonnées d'un ticket depuis l'objet issue (partagé liste + détail).
function issueMeta(data, champSprint = '', champTeam = '') {
  const f = data.fields || {};
  const person = personOf;
  return {
    key: data.key,
    summary: f.summary || '',
    status: f.status ? f.status.name : '',
    statusCategory: f.status && f.status.statusCategory ? f.status.statusCategory.key : '', // new | indeterminate | done
    priority: f.priority ? f.priority.name : '',
    type: f.issuetype ? f.issuetype.name : '',
    typeIcon: f.issuetype ? f.issuetype.iconUrl : '',
    assignee: person(f.assignee),
    reporter: person(f.reporter),
    labels: f.labels || [],
    project: f.project ? `${f.project.key}${f.project.name ? ` — ${f.project.name}` : ''}` : '',
    projectKey: f.project ? f.project.key : '',
    // Vide si le champ sprint n'est pas connu de l'instance ou pas demandé.
    sprints: champSprint ? sprintsDe(f[champSprint]) : [],
    team: champTeam ? teamDe(f[champTeam]) : null,   // idem : null si le champ n'existe pas ou n'est pas demandé
    created: f.created || '',
    updated: f.updated || '',
    duedate: f.duedate || '',
    components: (f.components || []).map((c) => c.name),
    fixVersions: (f.fixVersions || []).map((v) => v.name),
    epic: epicOf(f),
  };
}

/* Epic d'un ticket. Jira Cloud a unifié la hiérarchie : le lien vers l'epic passe par le champ
   `parent`, y compris pour les projets d'équipe. Mais `parent` sert AUSSI aux sous-tâches, dont
   le parent est une story — l'annoncer comme epic serait faux. On ne retient donc que les
   parents dont le type est bien un epic : `hierarchyLevel` quand Jira le donne (1 = epic),
   sinon le nom du type, seule information disponible sur les instances plus anciennes. */
/* Ajoute les URL Jira à un ticket : la sienne, et celle de son epic. Regroupé ici parce que
   `issueMeta` ne connaît pas la config — les trois appelants oubliaient sinon l'un ou l'autre. */
function withUrls(cfg, meta) {
  const out = { ...meta, url: issueUrl(cfg, meta.key) };
  if (out.epic) out.epic = { ...out.epic, url: issueUrl(cfg, out.epic.key) };
  return out;
}

function epicOf(f) {
  const p = f && f.parent;
  if (!p || !p.key) return null;
  const type = (p.fields && p.fields.issuetype) || {};
  // Le nom du type est LOCALISÉ (Epic, Épique, Épopée…) : on retire les accents avant de comparer,
  // sinon « Épique » ne correspond à rien et l'epic disparaît sur une instance en français.
  const sansAccent = String(type.name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const estEpic = type.hierarchyLevel != null ? Number(type.hierarchyLevel) >= 1 : /(epic|epique|epopee)/.test(sansAccent);
  if (!estEpic) return null;
  return {
    key: p.key,
    summary: (p.fields && p.fields.summary) || '',
    color: (p.fields && p.fields.color && p.fields.color.key) || '',
  };
}

const TICKET_FIELDS = 'summary,status,priority,issuetype,assignee,reporter,created,updated,labels,project,duedate,parent';

/* ---------- Sprint ----------------------------------------------------------
   Champ personnalisé, donc identifiant variable. On le repère par son MARQUEUR DE SCHÉMA,
   posé par Jira et indépendant de la langue — contrairement au nom, qui ne l'est pas. */
const MARQUEUR_SPRINT = 'gh-sprint';
const CHAMP_SPRINT = /^customfield_\d+$/;

// Tous les champs de l'instance, réduits à ce dont on a besoin ici.
async function allFields(cfg) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const data = await jiraGet(cfg, '/rest/api/3/field');
  return (Array.isArray(data) ? data : []).filter((f) => f && f.id).map((f) => ({
    id: f.id, name: f.name || f.id, custom: !!f.custom,
    marqueur: (f.schema && f.schema.custom) || '',
  }));
}

function detectSprintField(fields) {
  const par = (fields || []).filter((f) => CHAMP_SPRINT.test(f.id));
  const parMarqueur = par.find((f) => String(f.marqueur).includes(MARQUEUR_SPRINT));
  if (parMarqueur) return { id: parMarqueur.id, name: parMarqueur.name };
  // Repli sur le nom, pour une instance qui n'exposerait pas le schéma.
  const parNom = par.find((f) => String(f.name).trim().toLowerCase() === 'sprint');
  return parNom ? { id: parNom.id, name: parNom.name } : null;
}

/* LE CHAMP « ÉQUIPE » (Team) : un champ personnalisé lui aussi, posé par Atlassian (type
   `atlassian-team`, ou l'ancien `rm-teams-custom-field-team`), repéré par son schéma — et, à
   défaut, par son nom, « Team » ou « Équipe » selon la langue de l'instance. */
const MARQUEURS_TEAM = ['atlassian-team', 'teams-custom-field-team'];
const NOMS_TEAM = ['team', 'équipe', 'equipe'];
function detectTeamField(fields) {
  const par = (fields || []).filter((f) => CHAMP_SPRINT.test(f.id));
  const parMarqueur = par.find((f) => MARQUEURS_TEAM.some((m) => String(f.marqueur).includes(m)));
  if (parMarqueur) return { id: parMarqueur.id, name: parMarqueur.name };
  const parNom = par.find((f) => NOMS_TEAM.includes(String(f.name).trim().toLowerCase()));
  return parNom ? { id: parNom.id, name: parNom.name } : null;
}
/* La valeur du champ équipe d'un ticket, ramenée à { v: id, l: nom } : le type récent donne
   `{ id, name }`, l'ancien `{ id, title }`, et une instance peut n'y mettre qu'une chaîne. */
function teamDe(brut) {
  if (!brut) return null;
  if (typeof brut === 'string') return { v: brut, l: brut };
  const id = brut.id != null ? String(brut.id) : '';
  const nom = String(brut.name || brut.title || brut.value || id || '').trim();
  return (id || nom) ? { v: id || nom, l: nom || id } : null;
}

/* Valeurs de sprint d'un ticket, ramenées à { v: id, l: nom }. Jira renvoie soit des objets
   ({ id, name, state }), soit — sur de vieilles instances — des chaînes façon
   « …[id=42,name=Sprint 42,state=ACTIVE] ». On lit les deux plutôt que d'en supposer une. */
function sprintsDe(brut) {
  // `<null>` : ce que la forme sérialisée écrit pour une date absente.
  const date = (x) => (x && x !== '<null>' ? String(x) : '');
  const un = (x) => {
    if (!x) return null;
    if (typeof x === 'object') {
      if (x.id == null) return null;
      // On garde une DATE pour pouvoir trier : le début, sinon la fin.
      return {
        v: String(x.id), l: x.name || String(x.id),
        d: date(x.startDate) || date(x.endDate),
        // active | closed | future — sert à mettre le sprint EN COURS en tête.
        etat: String(x.state || '').toLowerCase(),
      };
    }
    const s = String(x);
    const id = /\bid=(\d+)/.exec(s);
    if (!id) return null;
    const nom = /\bname=([^,\]]+)/.exec(s);
    const deb = /\bstartDate=([^,\]]+)/.exec(s);
    const fin = /\bendDate=([^,\]]+)/.exec(s);
    const etat = /\bstate=([^,\]]+)/.exec(s);
    return {
      v: id[1],
      l: (nom && nom[1].trim()) || id[1],
      d: date(deb && deb[1].trim()) || date(fin && fin[1].trim()),
      etat: etat ? etat[1].trim().toLowerCase() : '',
    };
  };
  return (Array.isArray(brut) ? brut : [brut]).map(un).filter(Boolean);
}

/* Clé de projet Jira : lettres/chiffres, commence par une lettre. Elle part dans la JQL,
   donc tout ce qui n'a pas cette forme est refusé plutôt que quoté et espéré. */
const CLE_PROJET = /^[A-Za-z][A-Za-z0-9_]{0,30}$/;

/* Statuts d'un PROJET, tous types de tickets confondus.

   Pourquoi par projet et pas d'un coup : `/rest/api/3/status` omet les projets d'équipe
   (team-managed), et `/statuses/search` exige d'administrer Jira — droit que la plupart des
   comptes n'ont pas. Cette route-ci ne demande que le droit de parcourir le projet, et rend
   exactement les statuts qui concernent l'utilisateur. */
async function projectStatuses(cfg, projectKey) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  if (!CLE_PROJET.test(String(projectKey || ''))) return [];
  const data = await jiraGet(cfg, `/rest/api/3/project/${encodeURIComponent(projectKey)}/statuses`);
  const par = new Map();
  for (const type of (Array.isArray(data) ? data : [])) {
    for (const st of (type.statuses || [])) {
      // Deux types de tickets partagent souvent un statut : on déduplique par nom.
      if (st && st.name && !par.has(st.name)) {
        par.set(st.name, { name: st.name, cat: (st.statusCategory && st.statusCategory.key) || '' });
      }
    }
  }
  return [...par.values()];
}

// Identité de l'utilisateur courant (pour cocher « moi » par défaut dans le filtre par assigné).
async function myself(cfg) {
  const data = await jiraGet(cfg, '/rest/api/3/myself');
  return personOf(data) || { accountId: '', name: 'Moi', email: '', avatar: '' };
}

// Découvre les personnes ASSIGNÉES récemment (pour proposer les cases du filtre par assigné) :
// pool des tickets assignés les plus récemment mis à jour → assignés distincts, « moi » en tête.
/* LES PERSONNES DU FILTRE « ASSIGNÉS » : qui a eu un ticket assigné qui a BOUGÉ ces six derniers
   mois — un compte actif sur la période, pas un annuaire. Avant, la liste ne venait que des cent
   derniers tickets touchés : quelqu'un d'actif ailleurs manquait, et un compte parti y restait tant
   qu'un de ses vieux tickets bougeait. On balaie donc les tickets mis à jour sur la fenêtre (jusqu'à
   `MAX_TICKETS_ACTIVITE`, les plus récents d'abord), restreints aux projets du filtre s'il y en a ;
   un compte désactivé (`active: false`) ou une application (`accountType: app`) est écarté. */
const JOURS_ACTIVITE = 180;
const MAX_TICKETS_ACTIVITE = 1000;   // dix pages Jira au plus — et le résultat est mémorisé côté app
const compteActif = (u) => !!u && u.active !== false && (!u.accountType || u.accountType === 'atlassian');
async function listAssignees(cfg, { projects = [] } = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const me = await myself(cfg).catch(() => ({ accountId: '', name: 'Moi', email: '', avatar: '' }));
  const byId = new Map();
  const cles = [...new Set((projects || []).map(String).filter((k) => CLE_PROJET.test(k)))];
  const clauses = [`assignee IS NOT EMPTY`, `updated >= -${JOURS_ACTIVITE}d`];
  if (cles.length) clauses.push(`project IN (${cles.map((k) => `"${k}"`).join(', ')})`);
  try {
    const lu = await searchAll(cfg, `${clauses.join(' AND ')} ORDER BY updated DESC`, 'assignee', MAX_TICKETS_ACTIVITE);
    for (const i of lu.issues) {
      const f = i.fields || {};
      const p = compteActif(f.assignee) ? personOf(f.assignee) : null;
      if (p && p.accountId && !byId.has(p.accountId)) byId.set(p.accountId, p);
    }
  } catch { /* pas de découverte → au moins « moi » */ }
  if (me.accountId && !byId.has(me.accountId)) byId.set(me.accountId, me);
  const people = [...byId.values()].sort((a, b) => (a.accountId === me.accountId ? -1 : b.accountId === me.accountId ? 1 : a.name.localeCompare(b.name)));
  return { me, people };
}

/* LES CONTRAINTES D'UNE LISTE DE TICKETS, EN JQL. Partagées entre « Mes tickets » et les
   statistiques : ce que l'une filtre, l'autre compte, sinon les chiffres parleraient d'un autre
   ensemble que la liste. */
function jqlDe({ accountIds = [], includeDone = false, projects = [], sprints = [], hideStatuses = [] } = {}) {
  // accountId Jira : alphanumérique + `:._@|-`. On rejette le reste (anti-injection JQL) et on quote.
  const ids = (accountIds || []).map(String).filter((s) => /^[A-Za-z0-9:._@|-]{1,128}$/.test(s));
  /* Sélection VIDE = aucune contrainte d'assigné : on prend tout ce que le compte voit, même
     ce qui n'est affecté à personne ou à quelqu'un d'autre. Retomber sur `currentUser()`
     revenait à ignorer ce que l'utilisateur venait de demander en décochant tout le monde. */
  const clauses = [];
  if (ids.length) clauses.push(`assignee IN (${ids.map((id) => `"${id}"`).join(', ')})`);
  /* La sélection de projets est poussée DANS la requête, pas appliquée après coup : le résultat
     est plafonné à cent tickets triés par date de mise à jour, donc filtrer côté navigateur
     revient à filtrer un extrait — les tickets du projet voulu peuvent n'y être même pas. */
  const cles = [...new Set((projects || []).map(String).filter((k) => CLE_PROJET.test(k)))];
  if (cles.length) clauses.push(`project IN (${cles.map((k) => `"${k}"`).join(', ')})`);
  // Même règle pour le sprint : identifiants numériques, contrainte posée DANS la requête.
  const sprintIds = [...new Set((sprints || []).map(String).filter((x) => /^\d+$/.test(x)))];
  if (sprintIds.length) clauses.push(`sprint IN (${sprintIds.join(', ')})`);
  /* Statuts masqués : exclus PAR Jira. Un nom de statut est libre (workflow personnalisé),
     donc on n'accepte ni guillemet ni saut de ligne — le reste est quoté tel quel. */
  const exclus = valeursJql(hideStatuses);
  if (exclus.length) clauses.push(`status NOT IN (${exclus.map((x) => `"${x}"`).join(', ')})`);
  if (!includeDone) clauses.push('statusCategory != Done');
  return clauses;
}
/* Une valeur libre (statut, étiquette, composant…) admise dans une chaîne JQL : ni guillemet
   ni saut de ligne, longueur bornée, dédoublonnée. Ce qui ne passe pas est simplement ignoré. */
function valeursJql(liste) {
  return [...new Set((liste || []).map(String).filter((x) => x && x.length < 120 && !/["\r\n]/.test(x)))];
}
async function searchByAssignees(cfg, { accountIds = [], includeDone = false, max = PLAFOND_PAGES, projects = [], sprintField = '', teamField = '', sprints = [], hideStatuses = [] } = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const clauses = jqlDe({ accountIds, includeDone, projects, sprints, hideStatuses });
  /* Jira Cloud REFUSE une recherche sans aucune contrainte (« unbounded ») : personne de coché
     ET les terminés inclus donnerait un simple ORDER BY, rejeté en 400. On borne alors sur
     l'activité récente — sans effet visible, la liste étant de toute façon triée par date de
     mise à jour et plafonnée à cent résultats. */
  if (!clauses.length) clauses.push('updated >= -365d');
  const jql = `${clauses.join(' AND ')} ORDER BY updated DESC`;
  const champ = CHAMP_SPRINT.test(sprintField) ? sprintField : '';
  const equipe = CHAMP_SPRINT.test(teamField) ? teamField : '';
  /* TOUTES LES PAGES, pas la première : la liste s'arrêtait à cent tickets (une page Jira), et les
     filtres du navigateur — recherche, champs — ne triaient qu'un extrait. On pagine jusqu'au même
     plafond que les stats ; au-delà, `tronque` le dit et le compteur l'affiche. */
  const lu = await searchAll(cfg, jql, [TICKET_FIELDS, champ, equipe].filter(Boolean).join(','), max);
  const issues = lu.issues.map((i) => withUrls(cfg, issueMeta(i, champ, equipe)));
  return { issues, total: lu.total != null ? lu.total : issues.length, tronque: lu.tronque };
}

/* Clé de ticket Jira : PROJET-123. Tout ce qui n'a pas cette forme est refusé avant de
   toucher au JQL — une clé vient de l'utilisateur, elle ne doit jamais s'y injecter. */
const CLE_VALIDE = /^[A-Z][A-Z0-9]{0,20}-[1-9][0-9]{0,9}$/;
const cleValide = (k) => CLE_VALIDE.test(String(k || '').trim().toUpperCase());

/* État courant d'une liste de tickets, en UN appel. Sert à la surveillance : comparer
   l'état renvoyé au dernier état connu. Les clés introuvables sont simplement absentes
   du résultat — l'appelant en déduit ce qu'il veut (ticket supprimé, droits perdus). */
async function statusOfKeys(cfg, keys) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const propres = [...new Set((keys || []).map((k) => String(k).trim().toUpperCase()).filter(cleValide))];
  if (!propres.length) return [];
  const issues = [];
  // Par paquets : une JQL `key in (...)` de 300 clés serait refusée par Jira.
  for (let i = 0; i < propres.length; i += 50) {
    const lot = propres.slice(i, i + 50);
    const data = await runSearch(cfg, `key IN (${lot.join(', ')})`, TICKET_FIELDS, lot.length);
    for (const it of (data.issues || [])) issues.push(withUrls(cfg, issueMeta(it)));
  }
  return issues;
}

/* Combien de tickets me sont affectés ET en cours. « En cours » = catégorie de statut
   `indeterminate` côté Jira : c'est la seule définition qui traverse les workflows, les
   noms d'états étant libres d'un projet à l'autre. */
/* Une date ISO au format JQL `yyyy-MM-dd HH:mm`, dans un fuseau IANA donné (celui du compte
   Jira) ; sans fuseau, ou s'il est inconnu d'ici, dans celui du serveur. Pure. */
function dateJql(iso, tz = null) {
  const d = new Date(iso);
  if (tz) {
    try {
      const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(d);
      const v = (type) => (parts.find((x) => x.type === type) || {}).value;
      return `${v('year')}-${v('month')}-${v('day')} ${v('hour')}:${v('minute')}`;
    } catch { /* fuseau inconnu : celui du serveur */ }
  }
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/* LES TICKETS QUI ONT BOUGÉ SUR UNE FENÊTRE (Notes → Période) : ceux qui ont changé d'état, et
   ceux qui m'ont été affectés pendant. Bornés à ce qui me concerne — mes tickets, les
   surveillés, ceux des merge requests de la fenêtre — : « tout ce qui a changé d'état dans
   l'instance » serait des milliers de lignes. Les dates vont à Jira au format `yyyy-MM-dd HH:mm`,
   que Jira lit DANS LE FUSEAU DU COMPTE (`/myself` → `timeZone`) : on formate dans celui-là,
   et dans celui du serveur seulement si le compte n'en dit rien. */
async function changedDuring(cfg, { depuis, jusqua, keys = [], max = 100 } = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const tz = await jiraGet(cfg, '/rest/api/3/myself').then((me) => (me && me.timeZone) || null).catch(() => null);
  const d1 = dateJql(depuis, tz); const d2 = dateJql(jusqua, tz);
  const propres = [...new Set((keys || []).map((k) => String(k).trim().toUpperCase()).filter(cleValide))].slice(0, 50);
  const miens = propres.length ? `(assignee = currentUser() OR key IN (${propres.join(', ')}))` : 'assignee = currentUser()';
  const changes = await runSearch(cfg, `${miens} AND status CHANGED DURING ("${d1}", "${d2}") ORDER BY updated DESC`, TICKET_FIELDS, max);
  const affectes = await runSearch(cfg, `assignee CHANGED TO currentUser() DURING ("${d1}", "${d2}") ORDER BY updated DESC`, TICKET_FIELDS, max);
  const vers = (data) => (data.issues || []).map((i) => withUrls(cfg, issueMeta(i)));
  return { changed: vers(changes), assigned: vers(affectes) };
}

async function countMineInProgress(cfg) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const data = await runSearch(cfg, 'assignee = currentUser() AND statusCategory = "In Progress"', 'summary', 1);
  return data.total != null ? data.total : (data.issues || []).length;
}

// Détail complet d'un ticket : métadonnées + description (ADF→Markdown) + commentaires (idem)
// + pièces jointes (métadonnées seulement ; le CONTENU se télécharge à la demande via le proxy).
async function issueDetail(cfg, key) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const fields = 'summary,description,status,priority,issuetype,assignee,reporter,created,updated,labels,project,duedate,components,fixVersions,attachment,parent,issuelinks,subtasks';
  const data = await jiraGet(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${encodeURIComponent(fields)}`);
  const attachments = ((data.fields || {}).attachment || []).map((a) => ({
    id: String(a.id), filename: a.filename || `${t('jira.piece-nom')}-${a.id}`, size: a.size || 0,
    mimeType: a.mimeType || '', created: a.created || '', author: a.author ? (a.author.displayName || a.author.name || '') : '',
  }));
  // Map nom→id : sert à résoudre les images EMBARQUÉES (description ET commentaires) vers le proxy.
  const attMap = {};
  for (const a of attachments) attMap[a.filename.toLowerCase()] = a.id;
  const mdOpts = { attachments: attMap };
  let comments = [];
  try {
    const c = await jiraGet(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?maxResults=100&orderBy=created`);
    comments = (c.comments || []).map((cm) => ({
      id: cm.id == null ? null : String(cm.id),
      author: cm.author ? (cm.author.displayName || cm.author.name || '') : '',
      authorId: cm.author ? (cm.author.accountId || cm.author.name || '') : '',
      created: cm.created || '',
      bodyMd: adfToMarkdown(cm.body, mdOpts),
    }));
  } catch { comments = []; } // les commentaires ne doivent pas faire échouer le détail
  let trans = [];
  try { trans = await transitions(cfg, key); } catch { trans = []; } // droits insuffisants → pas de changement d'état proposé
  return {
    ...withUrls(cfg, issueMeta(data)),
    descriptionMd: adfToMarkdown((data.fields || {}).description, mdOpts),
    comments, attachments, transitions: trans, related: relatedOf(cfg, data.fields || {}),
  };
}

/* ---------- Les tickets LIÉS ----------------------------------------------
   « Bloque », « est bloqué par », « duplique » : ce sont les liens qui disent ce qu'on ne peut
   pas livrer seul, et le détail les ignorait — il fallait ouvrir Jira pour les voir.

   Jira donne le lien depuis LES DEUX BOUTS dans le même objet : `outwardIssue` va avec le
   libellé `type.outward`, `inwardIssue` avec `type.inward`. Prendre le mauvais des deux
   inverse le sens du lien — « bloque » au lieu de « est bloqué par » —, ce qui est pire que
   ne rien afficher. Ces deux libellés viennent de l'instance, donc DÉJÀ dans sa langue : on
   les reprend tels quels plutôt que d'inventer une traduction qui contredirait Jira.

   Les sous-tâches et le parent d'une sous-tâche voyagent dans d'autres champs (`subtasks`,
   `parent`) mais répondent à la même question, et arrivent donc dans la même liste. Le parent
   n'est repris que s'il n'est PAS un epic : celui-là a déjà sa ligne dans les détails. */
function ticketLie(cfg, brut, relation, sens) {
  if (!brut || !brut.key) return null;
  const f = brut.fields || {};
  return {
    key: brut.key,
    relation,
    direction: sens,
    summary: f.summary || '',
    status: (f.status && f.status.name) || '',
    statusCategory: (f.status && f.status.statusCategory && f.status.statusCategory.key) || '',
    type: (f.issuetype && f.issuetype.name) || '',
    typeIcon: (f.issuetype && f.issuetype.iconUrl) || '',
    priority: (f.priority && f.priority.name) || '',
    url: issueUrl(cfg, brut.key),
  };
}

function relatedOf(cfg, f) {
  const out = [];
  for (const l of (f.issuelinks || [])) {
    const ty = (l && l.type) || {};
    if (l && l.outwardIssue) out.push(ticketLie(cfg, l.outwardIssue, ty.outward || ty.name || '', 'outward'));
    else if (l && l.inwardIssue) out.push(ticketLie(cfg, l.inwardIssue, ty.inward || ty.name || '', 'inward'));
  }
  for (const st of (f.subtasks || [])) out.push(ticketLie(cfg, st, t('jira.rel.subtask'), 'subtask'));
  if (f.parent && f.parent.key && !epicOf(f)) out.push(ticketLie(cfg, f.parent, t('jira.rel.parent'), 'parent'));
  // Un même ticket peut être lié deux fois (lien manuel + sous-tâche) : une ligne par ticket.
  const vus = new Set();
  return out.filter((x) => x && !vus.has(`${x.key}|${x.relation}`) && vus.add(`${x.key}|${x.relation}`));
}

// Texte brut → ADF minimal (Jira v3 exige l'ADF pour créer un commentaire). Les lignes vides
// séparent des paragraphes ; les retours simples deviennent des sauts de ligne (hardBreak).
function textToAdf(text) {
  const paras = String(text).replace(/\r/g, '').split(/\n{2,}/).map((s) => s.replace(/^\n+|\n+$/g, '')).filter((s) => s.length);
  const content = (paras.length ? paras : ['']).map((blk) => {
    const nodes = [];
    blk.split('\n').forEach((line, i) => { if (i) nodes.push({ type: 'hardBreak' }); if (line) nodes.push({ type: 'text', text: line }); });
    return { type: 'paragraph', content: nodes };
  });
  return { type: 'doc', version: 1, content };
}

/* ---------- Markdown (sous-ensemble) → ADF ----------
   Une précision technique est rédigée en Markdown : titres `##`, listes `-`/`1.`, gras,
   code inline, liens. Jira v3 exige l'ADF, et `textToAdf` ne connaît que le paragraphe :
   un titre y arrivait en `## Dépôts concernés` littéral. Six nœuds, pas plus — ce qui n'est
   pas reconnu redevient un paragraphe, jamais une erreur. */
function inlineToAdf(ligne) {
  const nodes = [];
  /* Une adresse NUE devient un lien elle aussi : un commentaire reçu par l'API n'est cliquable que si le lien
     est déclaré dans le document — Jira ne devine rien dans un nœud de texte. */
  const re = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\((https?:[^)\s]+)\)|https?:\/\/[^\s<>"']+)/g;
  let i = 0; let m;
  const texte = String(ligne || '');
  while ((m = re.exec(texte))) {
    if (m.index > i) nodes.push({ type: 'text', text: texte.slice(i, m.index) });
    const tok = m[0];
    if (tok.startsWith('**')) nodes.push({ type: 'text', text: tok.slice(2, -2), marks: [{ type: 'strong' }] });
    else if (tok.startsWith('`')) nodes.push({ type: 'text', text: tok.slice(1, -1), marks: [{ type: 'code' }] });
    else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      nodes.push({ type: 'text', text: lm[1], marks: [{ type: 'link', attrs: { href: lm[2] } }] });
    } else {
      // La ponctuation qui ferme la phrase n'appartient pas à l'adresse.
      const url = tok.replace(/[.,;:!?)\]]+$/, '');
      nodes.push({ type: 'text', text: url, marks: [{ type: 'link', attrs: { href: url } }] });
      i = m.index + url.length; re.lastIndex = i;
      continue;
    }
    i = m.index + tok.length;
  }
  if (i < texte.length) nodes.push({ type: 'text', text: texte.slice(i) });
  return nodes.length ? nodes : [];
}
function mdToAdf(md) {
  const lignes = String(md || '').replace(/\r/g, '').split('\n');
  const content = [];
  let para = []; let liste = null;
  const fermerPara = () => {
    if (!para.length) return;
    const nodes = [];
    para.forEach((l, i) => { if (i) nodes.push({ type: 'hardBreak' }); nodes.push(...inlineToAdf(l)); });
    content.push({ type: 'paragraph', content: nodes.length ? nodes : [{ type: 'text', text: ' ' }] });
    para = [];
  };
  const fermerListe = () => { if (liste) { content.push(liste); liste = null; } };
  for (const brute of lignes) {
    const l = brute.replace(/\s+$/, '');
    const h = /^(#{1,6})\s+(.+)$/.exec(l);
    const li = /^\s*(?:[-*•]|\d+[.)])\s+(.+)$/.exec(l);
    if (!l.trim()) { fermerPara(); fermerListe(); continue; }
    if (h) {
      fermerPara(); fermerListe();
      content.push({ type: 'heading', attrs: { level: Math.min(6, Math.max(2, h[1].length + 1)) }, content: inlineToAdf(h[2]) });
      continue;
    }
    if (li) {
      fermerPara();
      const ordre = /^\s*\d/.test(l) ? 'orderedList' : 'bulletList';
      if (!liste || liste.type !== ordre) { fermerListe(); liste = { type: ordre, content: [] }; }
      liste.content.push({ type: 'listItem', content: [{ type: 'paragraph', content: inlineToAdf(li[1]) }] });
      continue;
    }
    fermerListe();
    para.push(l);
  }
  fermerPara(); fermerListe();
  return { type: 'doc', version: 1, content: content.length ? content : [{ type: 'paragraph', content: [] }] };
}

/* UN GABARIT DE COMMENTAIRE → ADF. Seul le GABARIT est lu comme du Markdown ; les valeurs des variables y entrent
   APRÈS, en texte littéral. Un titre de merge request — écrit par n'importe quel auteur — qui contiendrait
   `[clique ici](https://ailleurs)` reste donc ces caractères-là, jamais un lien signé par l'équipe sur le ticket.
   `{url}` est la seule variable qui FAIT un lien (seule, ou dans `[texte]({url})`) ; dans une adresse écrite par
   le gabarit lui-même, seules `{iid}` et `{key}` sont remplacées (elles ont une forme fermée). Une variable
   inconnue reste telle quelle. Rend les blocs du document. */
const SENTINELLE_URL = 'https://url.mergerie.invalid/u';
function gabaritVersAdf(gabarit, valeurs = {}) {
  const url = /^https?:\/\/\S+$/i.test(String(valeurs.url || '')) ? String(valeurs.url) : '';
  const remplacer = (s, cles) => s.replace(/\{(\w+)\}/g, (brut, cle) => (cles.includes(cle) && valeurs[cle] != null ? String(valeurs[cle]).replace(/\s+/g, ' ') : brut));
  const libres = Object.keys(valeurs).filter((c) => c !== 'url');
  const visiter = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.type === 'text') {
      const lien = (n.marks || []).find((m) => m.type === 'link');
      if (lien) {
        const nue = n.text === lien.attrs.href;   // une adresse écrite seule : son texte reste son adresse
        const href = remplacer(lien.attrs.href.split(SENTINELLE_URL).join(url), ['iid', 'key']);
        if (/^https?:\/\/[^\s/]/i.test(href)) lien.attrs.href = href;
        else n.marks = n.marks.filter((m) => m !== lien);
        if (!n.marks.length) delete n.marks;
        if (nue) { n.text = href || ' '; return; }
      }
      n.text = remplacer(n.text.split(SENTINELLE_URL).join(url), libres) || ' ';
    }
    (n.content || []).forEach(visiter);
  };
  const doc = mdToAdf(String(gabarit || '').replace(/\{url\}/g, SENTINELLE_URL));
  visiter(doc);
  return doc.content;
}

/* L'écriture d'un commentaire, création ou mise à jour : même en-tête, même lecture de la
   réponse. Le texte part en ADF — paragraphes seuls (`textToAdf`), ou Markdown (`mdToAdf`)
   quand l'appelant le demande. 401/403 et 404 sont distingués pour que l'écran dise la bonne
   chose : « refusé » n'appelle pas le même geste que « ce commentaire n'existe plus ». */
async function ecrireCommentaire(cfg, key, corps, { markdown = false, commentId = null, adf = null } = {}) {
  const suffixe = commentId ? `/${encodeURIComponent(String(commentId))}` : '';
  const res = await request(jiraBase(cfg) + `/rest/api/3/issue/${encodeURIComponent(key)}/comment${suffixe}`, {
    method: commentId ? 'PUT' : 'POST',
    headers: { Authorization: authHeader(cfg), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: adf || (markdown ? mdToAdf(corps) : textToAdf(corps)) }),   // `adf` : un document déjà construit (gabarit)
  });
  if (res.status === 401 || res.status === 403) {
    const e = new Error(t('err.jira.comment-denied', { status: res.status })); e.code = 'JIRA_DENIED'; e.status = res.status; throw e;
  }
  if (res.status === 404) {
    const e = new Error(t('err.jira.comment-gone')); e.code = 'JIRA_COMMENT_GONE'; e.status = 404; throw e;
  }
  if (res.status < 200 || res.status >= 300) throw new Error(`Jira ${res.status} ${res.statusText}${res.body ? ` : ${res.body.slice(0, 200)}` : ''}`);
  let data = {}; try { data = JSON.parse(res.body); } catch { /* corps vide */ }
  return {
    id: data.id == null ? (commentId == null ? null : String(commentId)) : String(data.id),
    author: data.author ? (data.author.displayName || data.author.name || '') : '',
    authorId: data.author ? (data.author.accountId || data.author.name || '') : '',
    created: data.created || new Date().toISOString(),
    bodyMd: adfToMarkdown(data.body) || corps,
  };
}
// Poste un commentaire (texte) sur un ticket. Renvoie le commentaire créé (mappé comme les autres).
async function addComment(cfg, key, text, opts = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const corps = String(text || '').trim();
  if (!corps) throw new Error(t('err.jira.empty-comment'));
  return ecrireCommentaire(cfg, key, corps, { markdown: !!opts.markdown, adf: opts.adf || null });
}
// Met à jour un commentaire EXISTANT (le sien) : même contrat que la création.
async function updateComment(cfg, key, commentId, text, opts = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const corps = String(text || '').trim();
  if (!corps) throw new Error(t('err.jira.empty-comment'));
  return ecrireCommentaire(cfg, key, corps, { markdown: !!opts.markdown, commentId, adf: opts.adf || null });
}

/* Les commentaires d'un ticket, les plus RÉCENTS d'abord, avec leur id et l'auteur : ce qu'il faut
   pour retrouver le sien quand l'id mémorisé manque. `issueDetail` lit les 100 plus anciens — sur
   un ticket très commenté, le commentaire cherché n'y est pas. */
async function listComments(cfg, key, { max = 100 } = {}) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const c = await jiraGet(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/comment?maxResults=${Math.min(Math.max(1, max), 100)}&orderBy=-created`);
  return (c.comments || []).map((cm) => ({
    id: cm.id == null ? null : String(cm.id),
    author: cm.author ? (cm.author.displayName || cm.author.name || '') : '',
    authorId: cm.author ? (cm.author.accountId || cm.author.name || '') : '',
    created: cm.created || '',
    bodyMd: adfToMarkdown(cm.body),
  })).reverse();
}

/* ---------- Les tickets d'une epic ----------
   Jira Cloud a unifié la hiérarchie : les enfants d'une epic sont ceux dont `parent` est
   l'epic. On rend les mêmes métadonnées que la liste, plus la description en Markdown — c'est
   elle qui sert de contexte quand on précise un ticket « à la lumière » des autres. Plafond
   cent (une page Jira) : au-delà, le lot est de toute façon trop gros pour être relu. */
async function epicChildren(cfg, epicKey) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const cle = String(epicKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(cle)) throw new Error(t('err.jira.invalid-key'));
  const data = await runSearch(cfg, `parent = "${cle}" ORDER BY rank ASC, created ASC`, `${TICKET_FIELDS},description,subtasks`, 100);
  return (data.issues || []).map((i) => ({
    ...withUrls(cfg, issueMeta(i)),
    descriptionMd: adfToMarkdown((i.fields || {}).description),
    isSubtask: !!(i.fields && i.fields.issuetype && i.fields.issuetype.subtask),
  }));
}

/* ---------- Plusieurs tickets, en une recherche ----------
   Le plan d'un lot de tickets (Jira → Plans) les lit TOUS : une recherche `key IN (…)` par
   tranche de cent — une page, un appel — plutôt qu'un détail par ticket. Description en
   Markdown, liens et sous-tâches (les dépendances que l'ordonnancement doit voir). Un ticket
   absent de la réponse (supprimé, pas le droit de le voir) n'est simplement pas rendu : c'est à
   l'appelant de le dire. */
async function issuesByKeys(cfg, keys) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const cles = [...new Set((keys || []).map((k) => String(k || '').trim().toUpperCase()).filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k)))];
  const out = [];
  for (let i = 0; i < cles.length; i += PAGE) {
    const tranche = cles.slice(i, i + PAGE);
    const data = await runSearch(cfg, `key IN (${tranche.join(', ')}) ORDER BY key ASC`, `${TICKET_FIELDS},description,issuelinks,subtasks`, PAGE);
    for (const issue of data.issues || []) {
      out.push({
        ...withUrls(cfg, issueMeta(issue)),
        descriptionMd: adfToMarkdown((issue.fields || {}).description),
        related: relatedOf(cfg, issue.fields || {}),
      });
    }
  }
  return out;
}

// Transitions POSSIBLES du ticket (= les changements d'état autorisés pour l'utilisateur) :
// chaque transition a un id, un nom (l'action) et l'état cible.
async function transitions(cfg, key) {
  const data = await jiraGet(cfg, `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`);
  return (data.transitions || []).map((tr) => ({
    id: String(tr.id),
    name: tr.name || '',
    to: tr.to ? { name: tr.to.name || '', statusCategory: tr.to.statusCategory ? tr.to.statusCategory.key : '' } : null,
  }));
}

// Applique une transition (change l'état du ticket). Renvoie 204 sans corps en cas de succès.
async function transitionIssue(cfg, key, transitionId) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  const id = String(transitionId || '');
  if (!/^\d+$/.test(id)) throw new Error('Transition invalide.');
  const res = await request(jiraBase(cfg) + `/rest/api/3/issue/${encodeURIComponent(key)}/transitions`, {
    method: 'POST',
    headers: { Authorization: authHeader(cfg), Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ transition: { id } }),
  });
  if (res.status === 401 || res.status === 403) throw new Error(t('err.jira.transition-denied', { status: res.status }));
  if (res.status < 200 || res.status >= 300) throw new Error(`Jira ${res.status} ${res.statusText}${res.body ? ` : ${res.body.slice(0, 200)}` : ''}`);
  return { ok: true };
}

/* Requête BINAIRE (pièce jointe) : suit les redirections (le endpoint de contenu Jira renvoie
   un 302 vers un média signé Atlassian) en RETIRANT l'auth sur un autre hôte (on ne fuite pas
   le token vers l'URL signée). Bufferisé, borné en taille (les pièces jointes sont modestes). */
function requestBinary(url, headers, { maxBytes = 25 * 1024 * 1024, redirects = 4 } = {}) {
  return new Promise((resolve, reject) => {
    try { require('../core/sortie').controler(url, 'jira'); } catch (e) { reject(e); return; }   // P7
    const u = new URL(url);
    const lib = u.protocol === 'http:' ? http : https;
    const req = lib.request({
      method: 'GET', hostname: u.hostname, port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search, headers,
    }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects > 0) {
        res.resume();
        const loc = new URL(res.headers.location, url);
        const nextHeaders = loc.hostname === u.hostname ? headers : { Accept: '*/*' }; // pas d'auth hors hôte Jira
        resolve(requestBinary(loc.toString(), nextHeaders, { maxBytes, redirects: redirects - 1 }));
        return;
      }
      if (res.statusCode < 200 || res.statusCode >= 300) { res.resume(); reject(new Error(`Jira ${res.statusCode} : téléchargement refusé`)); return; }
      const chunks = []; let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(); reject(new Error('Pièce jointe trop volumineuse (max 25 Mo)')); return; }
        chunks.push(c);
      });
      res.on('end', () => resolve({ contentType: res.headers['content-type'] || 'application/octet-stream', buffer: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('timeout Jira (30 s)')));
    req.end();
  });
}

// Télécharge UNE pièce jointe (à la demande). L'ID est numérique ; l'URL est construite sur la
// base Jira CONFIGURÉE (jamais fournie par le client) → pas de SSRF depuis l'écran.
async function downloadAttachment(cfg, id) {
  if (!isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  if (!/^\d+$/.test(String(id))) throw new Error('Identifiant de pièce jointe invalide.');
  const meta = await jiraGet(cfg, `/rest/api/3/attachment/${encodeURIComponent(id)}`);
  const url = `${jiraBase(cfg)}/rest/api/3/attachment/content/${encodeURIComponent(id)}`;
  const bin = await requestBinary(url, { Authorization: authHeader(cfg), Accept: '*/*' });
  return { filename: meta.filename || `piece-${id}`, mimeType: meta.mimeType || bin.contentType, buffer: bin.buffer };
}

module.exports = { gabaritVersAdf, issuesByKeys, isConfigured, request, commentaireTech, commentairesSession, marqueurTech, detectTeamField, teamDe, CHAMP_SPRINT, jiraGet, jiraPost, searchAll, PLAFOND_PAGES, jqlDe, valeursJql, changedDuring, dateJql, epicChildren, updateComment, listComments, mdToAdf, statusOfKeys, projectStatuses, allFields, detectSprintField, sprintsDe, countMineInProgress, cleValide, fetchIssue, issueToContext, demandeTicket, adfToMarkdown, ticketKey, listAssignees, searchByAssignees, myself, issueDetail, issueUrl, downloadAttachment, transitions, transitionIssue, addComment };
