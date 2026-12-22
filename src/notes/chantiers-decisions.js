'use strict';
/* LE JOURNAL DES DÉCISIONS D'UN CHANTIER — sa mémoire (`workspace.md` § 7 et § 8).
 *
 * Toujours écrite ou validée par un humain : une mémoire qui se remplit seule finit par se contredire, et
 * chaque prompt suivant hérite de l'erreur. On ne supprime pas une décision, on la remplace ou on
 * l'abandonne — l'historique est précisément ce qu'un collègue vient lire. Seule exception : une
 * proposition d'agent refusée, qui n'a jamais quitté ce poste.
 *
 * LES DÉCISIONS VONT AUX AGENTS. Une session (codage, exploration, hors dépôt, suivi, convergence) ou une
 * review qui appartient à un chantier reçoit ses décisions actives, encadrées comme une donnée non fiable.
 * Le BUDGET EST COMMUN à tous les chantiers d'une session (réglage `workspace_prompt_budget`) : deux
 * chantiers ne doublent pas la place prise dans le prompt ; les plus récentes passent d'abord. */

const db = require('../db');
const { ulid } = require('../core/ulid');
const { t } = require('../core/i18n');
const identite = require('../core/identite');
const { nonFiable } = require('../core/nonfiable');
const chantiers = require('./chantiers');
const knowledge = require('../agent/knowledge');

const SOURCES = ['manuelle', 'question', 'review', 'session'];
const BUDGET_DEFAUT = 2000;
const MAX_PROPOSEES = 3;
const maintenant = () => new Date().toISOString();
const lireJson = (j, d) => { try { const v = JSON.parse(j || ''); return v == null ? d : v; } catch { return d; } };

function erreur(cle, params, status = 400) {
  const e = new Error(t(cle, params));
  e.status = status;
  return e;
}

function versObjet(r) {
  return r ? { ...r, scope_repos: lireJson(r.scope_repos_json, []) } : null;
}
const parUid = (uid) => versObjet(db.prepare('SELECT * FROM workspace_decision WHERE uid = ?').get(String(uid || '')));
function exiger(uid) {
  const d = parUid(uid);
  if (!d) throw erreur('err.chantier.decision-introuvable', {}, 404);
  return d;
}

/** Le journal d'un chantier : les actives d'abord, puis les proposées, puis l'historique. */
function lister(workspaceUid) {
  return db.prepare(`SELECT * FROM workspace_decision WHERE workspace_uid = ?
    ORDER BY CASE status WHEN 'proposee' THEN 0 WHEN 'active' THEN 1 ELSE 2 END, pinned DESC, COALESCE(confirmed_at, created_at) DESC`).all(workspaceUid).map(versObjet);
}

const portee = (v) => [...new Set((Array.isArray(v) ? v : []).map((x) => String(x || '').trim()).filter(Boolean))];

function ajouter(workspaceUid, {
  title, body = '', scope_repos = [], source = 'manuelle', source_ref = null, status = 'active', author,
  pinned = false, scope_fingerprint = null, scope_file = null,
} = {}) {
  chantiers.exiger(workspaceUid);
  const titre = String(title || '').trim().slice(0, 300);
  if (!titre) throw erreur('err.chantier.decision-titre-requis');
  const uid = ulid();
  const now = maintenant();
  const sc = portee(scope_repos);
  const active = status !== 'proposee';
  db.prepare(`INSERT INTO workspace_decision (uid, workspace_uid, title, body, status, scope_repos_json, source, source_ref, author,
    pinned, confirmed_at, scope_fingerprint, scope_file, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(uid, workspaceUid, titre, String(body || '').trim().slice(0, 4000),
    active ? 'active' : 'proposee', sc.length ? JSON.stringify(sc) : null,
    SOURCES.includes(source) ? source : 'manuelle', source_ref ? String(source_ref).slice(0, 300) : null,
    author === undefined ? (identite.nom() || null) : author, pinned ? 1 : 0, active ? now : null,
    scope_fingerprint ? String(scope_fingerprint).slice(0, 120) : null, scope_file ? String(scope_file).slice(0, 500) : null, now, now);
  return parUid(uid);
}

function modifier(uid, patch = {}) {
  const d = exiger(uid);
  const titre = patch.title !== undefined ? String(patch.title || '').trim().slice(0, 300) : d.title;
  if (!titre) throw erreur('err.chantier.decision-titre-requis');
  const sc = patch.scope_repos !== undefined ? portee(patch.scope_repos) : d.scope_repos;
  db.prepare('UPDATE workspace_decision SET title = ?, body = ?, scope_repos_json = ?, updated_at = ? WHERE uid = ?')
    .run(titre, patch.body !== undefined ? String(patch.body || '').trim().slice(0, 4000) : d.body,
      sc.length ? JSON.stringify(sc) : null, maintenant(), d.uid);
  return parUid(d.uid);
}

/** Remplacer : une nouvelle décision active, l'ancienne passe « remplacée » et pointe vers elle. */
function remplacer(uid, nouvelle = {}) {
  const d = exiger(uid);
  if (d.status !== 'active') throw erreur('err.chantier.decision-pas-active');
  return db.transaction(() => {
    // La remplaçante hérite de l'épingle et de la portée : on corrige une décision, on ne change pas sa place.
    const n = ajouter(d.workspace_uid, {
      scope_repos: d.scope_repos, pinned: !!d.pinned, scope_fingerprint: d.scope_fingerprint, scope_file: d.scope_file,
      ...nouvelle, source: d.source === 'review' ? 'review' : 'manuelle', source_ref: d.source_ref, status: 'active',
    });
    db.prepare("UPDATE workspace_decision SET status = 'remplacee', replaced_by = ?, updated_at = ? WHERE uid = ?").run(n.uid, maintenant(), d.uid);
    return n;
  })();
}
function abandonner(uid) {
  const d = exiger(uid);
  if (d.status !== 'active') throw erreur('err.chantier.decision-pas-active');
  db.prepare("UPDATE workspace_decision SET status = 'abandonnee', updated_at = ? WHERE uid = ?").run(maintenant(), d.uid);
  return parUid(d.uid);
}
/** Une proposition d'agent, acceptée (éventuellement retouchée) : elle devient active — et partagée. */
function accepter(uid, patch = {}) {
  const d = exiger(uid);
  if (d.status !== 'proposee') throw erreur('err.chantier.decision-pas-proposee');
  if (patch.title !== undefined || patch.body !== undefined) modifier(uid, patch);
  const now = maintenant();
  db.prepare("UPDATE workspace_decision SET status = 'active', author = COALESCE(?, author), confirmed_at = ?, updated_at = ? WHERE uid = ?")
    .run(identite.nom() || null, now, now, d.uid);
  return parUid(d.uid);
}
/** Refusée : elle n'a jamais quitté ce poste, elle disparaît sans trace. */
function refuser(uid) {
  const d = exiger(uid);
  if (d.status !== 'proposee') throw erreur('err.chantier.decision-pas-proposee');
  db.prepare('DELETE FROM workspace_decision WHERE uid = ?').run(d.uid);
  return true;
}

/** Épingler : toujours transmise, quel que soit le budget. */
function epingler(uid, pinned) {
  const d = exiger(uid);
  db.prepare('UPDATE workspace_decision SET pinned = ?, updated_at = ? WHERE uid = ?').run(pinned ? 1 : 0, maintenant(), d.uid);
  return parUid(d.uid);
}
/** « Toujours valable » : relue aujourd'hui et maintenue — la date de dernière confirmation avance. */
function confirmer(uid) {
  const d = exiger(uid);
  if (d.status !== 'active') throw erreur('err.chantier.decision-pas-active');
  const now = maintenant();
  db.prepare('UPDATE workspace_decision SET confirmed_at = ?, updated_at = ? WHERE uid = ?').run(now, now, d.uid);
  return parUid(d.uid);
}
// La date qui compte pour l'ordre du budget : la dernière confirmation, sinon la création.
const dateDe = (d) => String(d.confirmed_at || d.created_at || '');

/* ---------- Le bloc des prompts ---------- */

// Un réglage de POSTE : `getConfig` le lit là où il vit (`local_config`), pas dans la ligne partagée.
function budget() {
  const n = Number(require('../data/config').getConfig().workspace_prompt_budget);
  return Number.isFinite(n) && n >= 200 ? n : BUDGET_DEFAUT;
}

const repoRef = (id) => {
  const r = db.prepare('SELECT forge, project FROM repo WHERE id = ?').get(Number(id));
  return r ? `${r.forge || 'gitlab'}/${r.project}` : null;
};

/**
 * Le bloc « décisions du chantier » d'un objet (`genre` : task, local_task, mr), ou `{ texte: '', n: 0 }`.
 * `repoIds` : les dépôts de la passe, pour la portée par dépôt d'une décision. `index` : un index des
 * chantiers actifs déjà calculé (sinon calculé ici).
 */
function blocPour(genre, id, { repoIds = [], index = null } = {}) {
  return blocDe((index || chantiers.indexActifs()).de(genre, id), genre, repoIds);
}

/**
 * Ce que recevra une session QUI N'EXISTE PAS ENCORE dans ce chantier : le même bloc, calculé sur le seul
 * chantier choisi — l'infobulle de « Nouvelle session dans ce chantier » et l'aperçu de la fenêtre de session.
 */
function apercu(uid, { repoIds = [] } = {}) {
  const w = chantiers.parUid(String(uid || ''));
  if (!w || w.status !== 'actif') return { texte: '', n: 0, epinglees: 0, omises: 0, chantiers: [], cartes: [] };
  return blocDe([{ uid: w.uid, name: w.name }], 'task', repoIds);
}

/* LA CARTE DU DOMAINE d'un chantier rattaché à un agent de domaine : l'INDEX seulement (dépôts, rôles, premiers
   chemins), comme pour une review — de quoi savoir où regarder sans recopier le document à chaque passe. Pas pour une
   MR : la review choisit déjà les cartes que son diff touche (B7), la même carte n'y entre pas deux fois. */
function cartesDe(ws, genre) {
  if (genre === 'mr') return [];
  const out = [];
  for (const w of ws) {
    const a = chantiers.agentDe(chantiers.parUid(w.uid));
    const ag = a && db.prepare('SELECT * FROM agent WHERE id = ?').get(a.id);
    let idx = '';
    try { idx = ag ? knowledge.indexFor(ag) : ''; } catch { idx = ''; }
    if (idx) out.push({ uid: w.uid, name: ag.name, idx });
  }
  return out;
}

/* `ws` : les chantiers (`{ uid, name }`) dont l'objet relève ; `genre` décide si les décisions de review valent. */
function blocDe(ws, genre, repoIds = []) {
  if (!ws.length) return { texte: '', n: 0, epinglees: 0, omises: 0, chantiers: [], cartes: [] };
  const refs = new Set(repoIds.map(repoRef).filter(Boolean));
  /* Une décision issue d'un constat de review ne vaut QUE pour la review : sa portée est l'empreinte
     du constat et son fichier, une session de codage n'a rien à en faire. */
  const vaut = (d) => (d.source !== 'review' || genre === 'mr')
    && (!d.scope_repos.length || !refs.size || d.scope_repos.some((r) => refs.has(r)));
  // Toutes les décisions actives de tous les chantiers, les plus récentes d'abord : le budget est COMMUN.
  const toutes = [];
  for (const w of ws) {
    for (const d of lister(w.uid)) if (d.status === 'active' && vaut(d)) toutes.push({ w, d });
  }
  // Les épinglées d'abord, puis la date (dernière confirmation, sinon création), la plus récente en tête.
  toutes.sort((a, b) => (b.d.pinned - a.d.pinned) || dateDe(b.d).localeCompare(dateDe(a.d)));
  const ligneDe = ({ d }) => `- ${d.pinned ? '[⚑] ' : ''}${d.scope_file ? `[${d.scope_file}${d.scope_fingerprint ? ` · ${d.scope_fingerprint}` : ''}] ` : ''}${d.title}`
    + `${d.body ? ` — ${d.body.replace(/\s+/g, ' ').slice(0, 400)}` : ''} (${dateDe(d).slice(0, 10)}${d.author ? `, ${d.author}` : ''})`;
  /* LE BUDGET EST COMMUN à tous les chantiers de l'objet. Une épinglée passe TOUJOURS, budget ou non ;
     les autres tant qu'il reste de la place — et la première non épinglée passe quand même, seule. */
  const max = budget();
  const retenues = [];
  let taille = 0;
  for (const x of toutes) {
    const l = ligneDe(x);
    if (!x.d.pinned && taille + l.length > max && retenues.some((r) => !r.d.pinned)) break;
    retenues.push(x);
    taille += l.length;
  }
  const cartes = cartesDe(ws, genre);
  /* NI DÉCISION À TRANSMETTRE (le chantier n'en a pas, ou aucune ne vaut pour ces dépôts) NI CARTE DE DOMAINE :
     RIEN n'entre dans le prompt — ni la consigne, ni le nom et le but du chantier. Un en-tête seul ne disait rien
     d'utile à l'agent et lui coûtait du contexte. */
  if (!retenues.length && !cartes.length) return { texte: '', n: 0, epinglees: 0, omises: 0, chantiers: ws, cartes: [] };
  const parChantier = ws.map((w) => {
    const complet = chantiers.parUid(w.uid);
    const lignes = retenues.filter((x) => x.w.uid === w.uid).map(ligneDe);
    const carte = cartes.find((c) => c.uid === w.uid);
    // Sans décision transmise, seul un chantier qui a une carte a quelque chose à dire.
    if (!retenues.length && !carte) return '';
    const entete = t('chantier.prompt.entete', { name: w.name, goal: complet && complet.goal ? complet.goal : '—' });
    const morceaux = [entete];
    if (retenues.length) morceaux.push(lignes.length ? nonFiable(t('chantier.prompt.etiquette'), lignes.join('\n')) : t('chantier.prompt.aucune'));
    /* Le nom de l'agent vient du dépôt partagé : il ne sort pas de l'enveloppe (l'index commence par `# <nom>`, dedans). */
    if (carte) morceaux.push(`${t('chantier.prompt.carte')}\n${nonFiable('carte du domaine', carte.idx)}`);
    return morceaux.join('\n');
  }).filter(Boolean);
  const omises = toutes.length - retenues.length;
  const texte = [retenues.length ? t('chantier.prompt.consigne') : t('chantier.prompt.consigne-carte'), ...parChantier,
    omises ? t('chantier.prompt.omises', { n: omises }) : ''].filter(Boolean).join('\n\n');
  return { texte, n: retenues.length, epinglees: retenues.filter((x) => x.d.pinned).length, omises, chantiers: ws, cartes: cartes.map((c) => c.name) };
}

/**
 * Les constats qu'une décision de chantier a écartés : une décision `review` ACTIVE d'un chantier actif de
 * la MR, dont l'empreinte est celle du constat — et le fichier aussi, quand elle en porte un.
 */
function ecartes(mrId, findings, { index = null } = {}) {
  const ws = (index || chantiers.indexActifs()).de('mr', mrId);
  if (!ws.length || !(findings || []).length) return [];
  const ds = [];
  for (const w of ws) for (const d of lister(w.uid)) if (d.status === 'active' && d.source === 'review' && d.scope_fingerprint) ds.push({ w, d });
  const out = [];
  for (const f of findings) {
    const m = ds.find(({ d }) => d.scope_fingerprint === f.fingerprint && (!d.scope_file || !f.file || d.scope_file === f.file));
    if (m) out.push({ fingerprint: f.fingerprint, file: f.file || null, title: f.title || '', decision: m.d.uid, workspace: m.w.uid, workspace_name: m.w.name });
  }
  return out;
}

/**
 * « PAS D'ACCORD » SUR UN CONSTAT, gardé comme décision de chacun des chantiers actifs de la MR : la raison
 * devient le corps, la portée est CE constat (son empreinte) dans CE fichier — rien d'autre ne l'hérite.
 */
function depuisConstat(mrId, { fingerprint, file, title, reason }) {
  const ws = chantiers.indexActifs().de('mr', mrId);
  if (!ws.length) { const e = new Error(t('err.chantier.sans-chantier')); e.status = 400; throw e; }
  const ref = chantiers.refDe('mr', mrId);
  return ws.map((w) => ajouter(w.uid, {
    title: t('chantier.decision.desaccord-titre', { title: String(title || '').trim().slice(0, 200) }),
    body: String(reason || '').trim(),
    source: 'review',
    source_ref: `${ref || mrId}#${String(fingerprint || '').slice(0, 80)}`,
    scope_fingerprint: fingerprint || null,
    scope_file: file || null,
    scope_repos: [String(ref || '').split('!')[0]].filter(Boolean),
  }));
}

/**
 * « GARDER COMME DÉCISION DU CHANTIER » sur une réponse à une question d'agent : la question devient le
 * titre, la réponse le corps, la source `question`. Une décision par chantier actif de la session. `garder` :
 * les ids des questions cochées. Une option choisie se lit par son libellé, pas par sa valeur technique.
 */
function depuisReponses(genre, id, questions, garder, sourceRef) {
  const cles = new Set((Array.isArray(garder) ? garder : []).map(String));
  if (!cles.size) return [];
  const ws = chantiers.indexActifs().de(genre, id);
  const out = [];
  for (const q of questions || []) {
    if (!cles.has(String(q.id)) || !q.answer) continue;
    const opt = (q.options || []).find((o) => String(o.value) === String(q.answer));
    for (const w of ws) {
      out.push(ajouter(w.uid, {
        title: String(q.question || '').slice(0, 300), body: opt ? opt.label : q.answer,
        source: 'question', source_ref: `${sourceRef}#${q.id}`,
      }));
    }
  }
  return out;
}

/** Le nombre transmis, retenu sur la session : sa carte le dit. */
function noterTransmises(genre, id, n) {
  const table = genre === 'local_task' ? 'local_task' : (genre === 'task' ? 'task' : null);
  if (table) db.prepare(`UPDATE ${table} SET workspace_decisions_sent = ? WHERE id = ?`).run(n, Number(id));
}

/* ---------- Les propositions d'une session (`<<<DECISIONS nonce>>>`) ----------
   Une session d'un chantier PEUT rendre, à la fin, au plus trois décisions qu'elle a prises. Elles arrivent
   « proposées » : jamais dans un prompt avant d'avoir été acceptées par quelqu'un. Même protocole que
   QUESTIONS / FINDINGS — un nonce frais, des lignes `titre | pourquoi`. */
const DEBUT = (nonce) => `<<<DECISIONS ${nonce}`;
const FIN = (nonce) => `DECISIONS ${nonce}>>>`;

function instruction(nonce) {
  return t('chantier.prompt.proposer', { debut: DEBUT(nonce), fin: FIN(nonce), max: MAX_PROPOSEES });
}

function lireProposees(texte, nonce) {
  const s = String(texte || '');
  const i = s.lastIndexOf(DEBUT(nonce));
  if (i === -1) return [];
  const j = s.indexOf(FIN(nonce), i);
  if (j === -1) return [];
  return s.slice(i + DEBUT(nonce).length, j).split('\n').map((l) => l.trim()).filter(Boolean)
    .map((l) => { const [titre, ...reste] = l.replace(/^[-*]\s*/, '').split('|'); return { title: titre.trim(), body: reste.join('|').trim() }; })
    .filter((d) => d.title).slice(0, MAX_PROPOSEES);
}

/** Les propositions lues dans la sortie d'une passe, posées « proposées » sur chaque chantier de la session. */
function enregistrerProposees(genre, id, texte, nonce, sourceRef) {
  const props = lireProposees(texte, nonce);
  if (!props.length) return 0;
  const ws = chantiers.indexActifs().de(genre, id);
  let n = 0;
  for (const w of ws) {
    for (const p of props) {
      // Une session multi-dépôts rend la même proposition à chaque cible : une seule suffit.
      if (db.prepare("SELECT 1 FROM workspace_decision WHERE workspace_uid = ? AND status = 'proposee' AND title = ?").get(w.uid, p.title.slice(0, 300))) continue;
      ajouter(w.uid, { ...p, source: 'session', source_ref: sourceRef, status: 'proposee', author: null });
      n += 1;
    }
  }
  return n;
}

module.exports = {
  SOURCES, BUDGET_DEFAUT, lister, parUid, ajouter, modifier, remplacer, abandonner, accepter, refuser, epingler, confirmer, ecartes, depuisConstat, depuisReponses,
  blocPour, apercu, noterTransmises, instruction, lireProposees, enregistrerProposees, DEBUT, FIN,
};
