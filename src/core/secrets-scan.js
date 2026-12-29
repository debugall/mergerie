'use strict';
/* LA DÉTECTION DE SECRETS (secu_action_plan.md, P5 ; partagée avec l'expurgation des journaux de P6).
 *
 * Deux familles, deux conduites :
 * - des MOTIFS PRÉCIS (jetons GitHub, GitLab, Atlassian, AWS, Slack, Google, clés privées, chaînes de connexion
 *   avec mot de passe) : un document qui en contient un est BLOQUÉ, jamais masqué — l'utilisateur voit pourquoi ;
 * - l'ENTROPIE : une longue chaîne aléatoire est SIGNALÉE, jamais bloquée. Un rapport de review est plein de SHA,
 *   d'UUID, de base64 et de code : la bloquer refuserait des rapports légitimes.
 * Plus les motifs de la politique (`partage.motifs` : numéros de client, IBAN…), qui bloquent, mais ne regardent
 * jamais les champs d'identité (auteur, mentions) : un motif « e-mail » bloquerait sinon presque tout.
 *
 * Ne dépend de rien : `core/`.
 */

/** @type {{ type: string, re: RegExp }[]} */
const MOTIFS = [
  { type: 'github', re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{60,255})\b/ },
  { type: 'gitlab', re: /\b(?:glpat|gldt|glrt|glptt|glsoat|glcbt|gloas)-[A-Za-z0-9_-]{20,}\b/ },
  { type: 'atlassian', re: /\bATATT3[A-Za-z0-9_\-=]{150,}\b/ },
  { type: 'aws', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { type: 'slack', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { type: 'google', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { type: 'cle-privee', re: /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY(?: BLOCK)?-----/ },
  /* `scheme://utilisateur:motdepasse@hôte` — sauf un mot de passe manifestement factice ou une variable. */
  { type: 'connexion', re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@'"`]{1,64}:(?!\*{3}|x{3}|<|\$\{|\$[A-Z_]|password\b|motdepasse\b|changeme\b|secret\b)[^\s@/'"`]{3,128}@[\w.-]+/i },
];

/* Les champs d'identité : jamais soumis aux motifs de données personnelles de la politique. */
const IDENTITE = /^(author|auteur|author_name|author_email|created_by|updated_by|owner|assignee|reviewer|mentions?|email|by|name_by|committer)$/i;

/** Un extrait sans le secret : son début, sa longueur. */
const masquer = (s) => `${String(s).slice(0, 4)}…(${String(s).length})`;

/** L'entropie de Shannon, en bits par caractère. */
function entropie(s) {
  const n = s.length;
  if (!n) return 0;
  const f = new Map();
  for (const c of s) f.set(c, (f.get(c) || 0) + 1);
  let h = 0;
  for (const k of f.values()) { const p = k / n; h -= p * Math.log2(p); }
  return h;
}

/** Les longues chaînes aléatoires, SHA et UUID exclus : à signaler, jamais à bloquer. */
function entropiques(texte) {
  const out = [];
  for (const m of String(texte || '').matchAll(/[A-Za-z0-9+/_=-]{32,}/g)) {
    const s = m[0];
    if (/^[0-9a-f]+$/i.test(s) || /^[0-9a-f-]{36}$/i.test(s)) continue;     // SHA, empreinte, UUID
    if (!/[0-9]/.test(s) || !/[a-z]/.test(s) || !/[A-Z]/.test(s)) continue;
    if (entropie(s) >= 4.5) out.push({ type: 'entropie', extrait: masquer(s) });
    if (out.length >= 5) break;
  }
  return out;
}

/** Compile les motifs de la politique (`{ nom: "regex" }`) ; un motif invalide est écarté. */
function motifsPolitique(objet) {
  const out = [];
  for (const [nom, source] of Object.entries(objet || {})) {
    try { out.push({ type: `motif:${nom}`, re: new RegExp(String(source)) }); } catch { /* refusé par le schéma */ }
  }
  return out;
}

/**
 * Les secrets d'un texte : `[{ type, extrait }]` (extrait masqué). `motifs` : les motifs de la politique,
 * appliqués seulement si `identite` est faux (le texte n'est pas un champ d'identité).
 * @param {string} texte @param {{ motifs?: {type: string, re: RegExp}[], identite?: boolean }} [o]
 */
function scanner(texte, o = {}) {
  const s = String(texte == null ? '' : texte);
  if (!s) return [];
  const out = [];
  const liste = [...MOTIFS, ...(o.identite ? [] : (o.motifs || []))];
  for (const { type, re } of liste) {
    const m = re.exec(s);
    if (m) out.push({ type, extrait: masquer(m[0]) });
  }
  return out;
}

/**
 * Parcourt un document (objet issu d'un fichier) : `{ bloquants, signales }`. Chaque trouvaille porte le chemin du
 * champ (`commands[2]`), pour que l'écran dise où.
 */
function scannerDocument(doc, o = {}) {
  const bloquants = [];
  const signales = [];
  const marcher = (v, chemin, identite) => {
    if (v == null) return;
    if (typeof v === 'string') {
      for (const x of scanner(v, { motifs: o.motifs, identite })) bloquants.push({ ...x, champ: chemin });
      if (o.entropie) for (const x of entropiques(v)) signales.push({ ...x, champ: chemin });
      return;
    }
    if (Array.isArray(v)) { v.forEach((x, i) => marcher(x, `${chemin}[${i}]`, identite)); return; }
    if (typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) marcher(x, chemin ? `${chemin}.${k}` : k, identite || IDENTITE.test(k));
    }
  };
  marcher(doc, '', false);
  return { bloquants, signales };
}

/** Remplace les secrets d'un texte par `[secret masqué]` : pour les journaux (P6), jamais pour le dépôt. */
function expurger(texte) {
  let s = String(texte == null ? '' : texte);
  for (const { re } of MOTIFS) s = s.replace(new RegExp(re.source, `${re.flags.replace('g', '')}g`), require('./i18n').t('log.masque.secret'));
  return s;
}

module.exports = { MOTIFS, IDENTITE, scanner, scannerDocument, entropiques, entropie, motifsPolitique, expurger };
