'use strict';
/* LES CHANTIERS — un objectif d'équipe qui RELIE des objets existants (`workspace.md`).
 *
 * Une vue CALCULÉE, pas un classeur : un chantier se définit par des critères (epics, tickets, préfixes de
 * branche, périmètre de dépôts), et ce qui y correspond remonte tout seul. Les rattachements manuels
 * complètent (inclure ce qu'aucun critère n'attrape, exclure un faux positif). Tout se calcule en SQL sur ce
 * qui est déjà en base, sans IA et sans réseau — Jira ne se lit que sur demande (`rafraichirTickets`).
 *
 *   résultat = (correspondances ∪ inclusions) − exclusions
 *
 * Le périmètre de dépôts RESTREINT, il n'ajoute pas : un dépôt ne fait pas entrer toutes ses MR. Sans ça,
 * un chantier qui touche le monorepo aspirerait tout le monorepo. */

const db = require('../db');
const { ulid } = require('../core/ulid');
const { t } = require('../core/i18n');
const identite = require('../core/identite');
const jira = require('../integrations/jira');
const confluence = require('../integrations/confluence');
const { getConfig } = require('../data/config');

const STATUTS = ['actif', 'termine', 'archive'];
const GENRES_LIEN = ['task', 'local_task', 'question', 'note', 'todo', 'mr', 'plan'];
const CLE_TICKET = /^[A-Z][A-Z0-9]+-\d+$/;
const JOUR_MS = 24 * 3600 * 1000;
const maintenant = () => new Date().toISOString();
const lireJson = (j, d) => { try { const v = JSON.parse(j || ''); return v == null ? d : v; } catch { return d; } };

function erreur(cle, params, status = 400) {
  const e = new Error(t(cle, params));
  e.status = status;
  return e;
}

/* ---------- Le chantier lui-même ---------- */

const liste = (v) => (Array.isArray(v) ? v : String(v || '').split(/[\s,;]+/))
  .map((x) => String(x || '').trim()).filter(Boolean);

/** Des critères propres : clés en majuscules et valides, préfixes non vides, sans doublon. */
function normaliserCriteres(c) {
  const src = c && typeof c === 'object' ? c : {};
  const cles = (v) => [...new Set(liste(v).map((k) => k.toUpperCase()).filter((k) => CLE_TICKET.test(k)))];
  return {
    epics: cles(src.epics),
    tickets: cles(src.tickets),
    branches: [...new Set(liste(src.branches))],
    repos: [...new Set(liste(src.repos))],
    groups: [...new Set((Array.isArray(src.groups) ? src.groups : []).map((g) => String(g || '').trim()).filter(Boolean))],
  };
}

function versObjet(r) {
  if (!r) return null;
  return {
    uid: r.uid, name: r.name, goal: r.goal || '', status: r.status, owner: r.owner || null,
    criteria: normaliserCriteres(lireJson(r.criteria_json, {})), links: lireJson(r.links_json, []),
    created_at: r.created_at, updated_at: r.updated_at, closed_at: r.closed_at || null, shared: !!r.shared,
    accepted: lireJson(r.accepted_json, []), confluence: lireJson(r.confluence_json, []),
    agent_uid: r.agent_uid || null,
  };
}

/* L'AGENT DE DOMAINE du chantier : un agent qui porte un sujet (`knowledge_prompt`). Choisi par son uid ; '' le retire.
   Un uid déjà posé est gardé tel quel même s'il manque ici — un collègue l'a choisi, son agent n'est peut-être pas partagé. */
function agentDomaineChoisi(v, actuel = null) {
  const uid = String(v || '').trim();
  if (!uid) return null;
  if (uid === actuel) return uid;
  const a = db.prepare('SELECT uid FROM agent WHERE uid = ? AND knowledge_prompt IS NOT NULL').get(uid);
  if (!a) throw erreur('err.chantier.agent-inconnu');
  return a.uid;
}
/** L'agent de domaine tel que ce poste le connaît ({ id, uid, name }), ou null. */
function agentDe(w) {
  if (!w || !w.agent_uid) return null;
  return db.prepare('SELECT id, uid, name FROM agent WHERE uid = ? AND knowledge_prompt IS NOT NULL').get(w.agent_uid) || null;
}

const ligne = (uid) => db.prepare('SELECT * FROM workspace WHERE uid = ?').get(String(uid || ''));
const parUid = (uid) => versObjet(ligne(uid));
function exiger(uid) {
  const w = parUid(uid);
  if (!w) throw erreur('err.chantier.introuvable', {}, 404);
  return w;
}

function lister({ statut = null } = {}) {
  const rows = statut
    ? db.prepare('SELECT * FROM workspace WHERE status = ? ORDER BY updated_at DESC').all(statut)
    : db.prepare("SELECT * FROM workspace ORDER BY (status = 'actif') DESC, updated_at DESC").all();
  return rows.map(versObjet);
}

function nomLibre(nom, uid = null) {
  const r = db.prepare('SELECT uid FROM workspace WHERE name = ? COLLATE NOCASE').get(nom);
  return !r || r.uid === uid;
}
function exigerNom(name, uid = null) {
  const nom = String(name || '').trim().slice(0, 120);
  if (!nom) throw erreur('err.chantier.nom-requis');
  if (!nomLibre(nom, uid)) throw erreur('err.chantier.nom-pris', { name: nom }, 409);
  return nom;
}

function creer({ name, goal = '', owner, criteria = {}, status = 'actif', agent_uid = null } = {}) {
  const nom = exigerNom(name);
  const agent = agentDomaineChoisi(agent_uid);
  const uid = ulid();
  const now = maintenant();
  db.prepare(`INSERT INTO workspace (uid, name, goal, status, owner, criteria_json, links_json, created_at, updated_at, agent_uid)
    VALUES (?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`).run(uid, nom, String(goal || '').trim().slice(0, 2000),
    STATUTS.includes(status) ? status : 'actif', owner === undefined ? (identite.nom() || null) : (owner || null),
    JSON.stringify(normaliserCriteres(criteria)), now, now, agent);
  return parUid(uid);
}

function modifier(uid, patch = {}) {
  const w = exiger(uid);
  const nom = patch.name !== undefined ? exigerNom(patch.name, w.uid) : w.name;
  const status = patch.status !== undefined ? (STATUTS.includes(patch.status) ? patch.status : w.status) : w.status;
  const criteres = patch.criteria !== undefined ? normaliserCriteres(patch.criteria) : w.criteria;
  const ferme = status === 'actif' ? null : (w.closed_at || maintenant());
  const agent = patch.agent_uid !== undefined ? agentDomaineChoisi(patch.agent_uid, w.agent_uid) : w.agent_uid;
  db.prepare(`UPDATE workspace SET name = ?, goal = ?, status = ?, owner = ?, criteria_json = ?, updated_at = ?, closed_at = ?, agent_uid = ?
    WHERE uid = ?`).run(nom, patch.goal !== undefined ? String(patch.goal || '').trim().slice(0, 2000) : w.goal, status,
    patch.owner !== undefined ? (patch.owner || null) : w.owner, JSON.stringify(criteres), maintenant(), ferme, agent, w.uid);
  // Les epics ont changé : la photo des tickets d'une epic retirée n'a plus rien à faire là.
  const epics = new Set(criteres.epics);
  for (const r of db.prepare('SELECT DISTINCT epic_key FROM workspace_ticket WHERE workspace_uid = ? AND epic_key IS NOT NULL').all(w.uid)) {
    if (!epics.has(r.epic_key)) db.prepare('DELETE FROM workspace_ticket WHERE workspace_uid = ? AND epic_key = ?').run(w.uid, r.epic_key);
  }
  return parUid(w.uid);
}

/* « Partager avec l'équipe » / « Ne plus partager ». LES DÉCISIONS SUIVENT : elles n'ont pas de case à
   elles, mais leurs fichiers doivent apparaître (ou disparaître) avec le chantier. Rien ne les a touchées,
   donc rien ne les a mises dans la file : on les y met nous-mêmes. */
function partager(uid, shared) {
  const w = exiger(uid);
  const store = require('../data/store');
  store.ecrire('workspace', () => {
    db.prepare('UPDATE workspace SET shared = ?, updated_at = ? WHERE uid = ?').run(shared ? 1 : 0, maintenant(), w.uid);
    return db.prepare('SELECT rowid AS r FROM workspace WHERE uid = ?').get(w.uid).r;
  });
  db.prepare("INSERT INTO store_sale (tbl, rid) SELECT 'workspace_decision', rowid FROM workspace_decision WHERE workspace_uid = ?").run(w.uid);
  store.ecouler();
  return parUid(w.uid);
}

/** Supprimé pour de bon — ses décisions avec lui. Le geste ordinaire reste « Archiver » (statut). */
function supprimer(uid) {
  const w = exiger(uid);
  db.transaction(() => {
    db.prepare('DELETE FROM workspace_decision WHERE workspace_uid = ?').run(w.uid);
    db.prepare('DELETE FROM workspace_ticket WHERE workspace_uid = ?').run(w.uid);
    db.prepare('DELETE FROM workspace WHERE uid = ?').run(w.uid);
  })();
  return true;
}

/* ---------- Les rattachements ----------
   Une référence par clé NATURELLE, jamais un id entier : le chantier est partagé, et l'id 12 désigne autre
   chose chez le voisin. Une MR s'écrit `forge/projet!iid`, le reste par son uid. */
const TABLES_LIEN = { task: 'task', local_task: 'local_task', question: 'question', note: 'note_page', todo: 'todo', plan: 'jira_plan' };
function refDe(kind, id) {
  if (kind === 'mr') {
    const r = db.prepare('SELECT repo.forge, repo.project, mr.iid FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?').get(Number(id));
    return r ? `${r.forge || 'gitlab'}/${r.project}!${r.iid}` : null;
  }
  const table = TABLES_LIEN[kind];
  if (!table) return null;
  const r = db.prepare(`SELECT uid FROM ${table} WHERE id = ?`).get(Number(id));
  return r ? r.uid : null;
}
function idDe(kind, ref) {
  if (kind === 'mr') {
    const m = /^([^/]+)\/(.+)!(\d+)$/.exec(String(ref || ''));
    if (!m) return null;
    const r = db.prepare('SELECT mr.id FROM mr JOIN repo ON repo.id = mr.repo_id WHERE repo.forge = ? AND repo.project = ? AND mr.iid = ?').get(m[1], m[2], Number(m[3]));
    return r ? r.id : null;
  }
  const table = TABLES_LIEN[kind];
  if (!table) return null;
  const r = db.prepare(`SELECT id FROM ${table} WHERE uid = ?`).get(String(ref || ''));
  return r ? r.id : null;
}

function ecrireLiens(uid, liens) {
  db.prepare('UPDATE workspace SET links_json = ?, updated_at = ? WHERE uid = ?').run(JSON.stringify(liens), maintenant(), uid);
}
/** Inclure (ou exclure) un objet désigné par son id local. Un même objet n'a qu'un lien : le dernier geste gagne. */
function rattacher(uid, { kind, id, mode = 'include' }) {
  const w = exiger(uid);
  if (!GENRES_LIEN.includes(kind)) throw erreur('err.chantier.genre-inconnu');
  const ref = refDe(kind, id);
  if (!ref) throw erreur('err.chantier.objet-introuvable', {}, 404);
  const liens = (w.links || []).filter((l) => !(l.kind === kind && l.ref === ref));
  liens.push({ kind, ref, mode: mode === 'exclude' ? 'exclude' : 'include', added_by: identite.nom() || null, added_at: maintenant() });
  ecrireLiens(w.uid, liens);
  return parUid(w.uid);
}
function detacher(uid, { kind, id }) {
  const w = exiger(uid);
  const ref = refDe(kind, id);
  ecrireLiens(w.uid, (w.links || []).filter((l) => !(l.kind === kind && l.ref === ref)));
  return parUid(w.uid);
}

/** Le champ « Chantier » de la modale de session : un rattachement manuel, silencieux s'il est vide ou
 *  si le chantier a disparu entre l'ouverture de la modale et l'envoi. */
function rattacherDepuisFormulaire(workspaceUid, kind, id) {
  const uid = String(workspaceUid || '').trim();
  if (!uid || !ligne(uid)) return false;
  rattacher(uid, { kind, id });
  return true;
}

/* ---------- La résolution ---------- */

/** Ce qu'il faut savoir d'un chantier pour tester un objet : ses clés de ticket, ses préfixes, son périmètre. */
function contexte(w) {
  const c = w.criteria;
  const photo = db.prepare('SELECT ticket_key, epic_key FROM workspace_ticket WHERE workspace_uid = ?').all(w.uid);
  const T = new Map();   // clé → raison
  for (const k of c.epics) T.set(k, { critere: 'epic', valeur: k });
  for (const r of photo) if (!T.has(r.ticket_key)) T.set(r.ticket_key, { critere: 'epic', valeur: r.epic_key || r.ticket_key });
  for (const k of c.tickets) if (!T.has(k)) T.set(k, { critere: 'ticket', valeur: k });
  // Un ticket SORTI à la main n'est plus une clé du chantier : ses MR, sessions et précisions sortent avec lui.
  for (const k of ticketsSortis(w)) T.delete(k);
  let perimetre = null;
  if (c.repos.length || c.groups.length) {
    perimetre = new Set();
    for (const ref of c.repos) {
      const i = ref.indexOf('/');
      const r = i > 0 ? db.prepare('SELECT id FROM repo WHERE forge = ? AND project = ?').get(ref.slice(0, i), ref.slice(i + 1)) : null;
      if (r) perimetre.add(r.id);
    }
    for (const nom of c.groups) {
      for (const r of db.prepare('SELECT m.repo_id FROM repo_group_member m JOIN repo_group g ON g.id = m.group_id WHERE g.name = ? COLLATE NOCASE').all(nom)) perimetre.add(r.repo_id);
    }
  }
  return { T, prefixes: c.branches, perimetre };
}

const dansPerimetre = (ctx, repoId) => !ctx.perimetre || ctx.perimetre.has(Number(repoId));
/** La raison pour laquelle une branche (ou un titre) correspond, ou `null`. */
function raisonBranche(ctx, branche, titre = '') {
  const b = String(branche || '');
  if (b) for (const p of ctx.prefixes) if (b.startsWith(p)) return { critere: 'branche', valeur: p };
  const cle = jira.ticketKey(titre, b);
  return cle && ctx.T.has(cle) ? ctx.T.get(cle) : null;
}
const raisonCle = (ctx, cle) => (cle && ctx.T.has(String(cle).toUpperCase()) ? ctx.T.get(String(cle).toUpperCase()) : null);

/* Les MR : `ticket_jira_key` ∈ T, ou la branche source qui correspond — dans le périmètre. */
function mrsCorrespondantes(ctx) {
  const out = new Map();
  if (!ctx.T.size && !ctx.prefixes.length) return out;
  for (const m of db.prepare('SELECT id, repo_id, title, source_branch, ticket_jira_key FROM mr').all()) {
    if (!dansPerimetre(ctx, m.repo_id)) continue;
    const r = raisonCle(ctx, m.ticket_jira_key) || raisonBranche(ctx, m.source_branch, m.title);
    if (r) out.set(m.id, r);
  }
  return out;
}

/**
 * La composition d'un chantier, objet par objet : `{ genre: Map(id → raison) }`. Une raison dit pourquoi
 * l'objet est là — `{ critere: 'epic'|'ticket'|'branche'|'lien'|'mr', valeur }` — et l'écran l'affiche.
 * Fonction pure sur la base : rien n'est écrit.
 */
/* Un plan : l'une de ses epics, ou l'un de ses tickets, dans le chantier. Ajoute à `out` (Map id → raison). */
function plansParCriteres(ctx, out, plans = db.prepare('SELECT id, epic_key, epic_keys_json, ticket_keys_json FROM jira_plan').all()) {
  for (const p of plans) {
    if (out.has(p.id)) continue;
    const cles = [...lireJson(p.epic_keys_json, []), p.epic_key, ...lireJson(p.ticket_keys_json, [])];
    const r = cles.map((k) => raisonCle(ctx, k)).find(Boolean);
    if (r) out.set(p.id, r);
  }
  return out;
}
/* LES PLANS SEULS d'un chantier — la même règle que `resoudre(w).plan`, sans lire les MR, les sessions ni les
   cibles : ce qu'il faut pour savoir à qui appartient un plan, au démarrage et à la création d'un plan. */
function plansDe(w, plans) {
  const out = new Map();
  const exclus = new Set();
  for (const l of w.links || []) {
    if (l.kind !== 'plan') continue;
    const id = idDe('plan', l.ref);
    if (!id) continue;
    if (l.mode === 'exclude') exclus.add(id);
    else if (!out.has(id)) out.set(id, { critere: 'lien', valeur: l.added_by || '' });
  }
  plansParCriteres(contexte(w), out, plans);
  for (const id of exclus) out.delete(id);
  return out;
}

function resoudre(w) {
  const ctx = contexte(w);
  const res = { mr: mrsCorrespondantes(ctx), task: new Map(), local_task: new Map(), question: new Map(), note: new Map(), todo: new Map(), plan: new Map() };
  // Les inclusions d'abord : une MR rattachée à la main fait entrer ses sessions comme une MR de critère.
  const exclusions = new Map(GENRES_LIEN.map((k) => [k, new Set()]));
  for (const l of w.links || []) {
    const id = idDe(l.kind, l.ref);
    if (!id || !res[l.kind]) continue;
    if (l.mode === 'exclude') exclusions.get(l.kind).add(id);
    else if (!res[l.kind].has(id)) res[l.kind].set(id, { critere: 'lien', valeur: l.added_by || '' });
  }
  for (const id of exclusions.get('mr')) res.mr.delete(id);

  // Sessions sur dépôt : clé Jira de la session, branche d'une cible, ou MR d'une cible dans le chantier.
  const mrParCle = new Map(db.prepare('SELECT id, repo_id, iid FROM mr').all().map((m) => [`${m.repo_id}!${m.iid}`, m.id]));
  const cibles = new Map();
  for (const c of db.prepare('SELECT task_id, repo_id, branch, mr_iid FROM task_target').all()) {
    if (!cibles.has(c.task_id)) cibles.set(c.task_id, []);
    cibles.get(c.task_id).push(c);
  }
  for (const tk of db.prepare("SELECT id, kind, jira_key, label, prompt FROM task WHERE kind IN ('code', 'explore')").all()) {
    if (res.task.has(tk.id)) continue;
    const cs = (cibles.get(tk.id) || []).filter((c) => dansPerimetre(ctx, c.repo_id));
    if (!cs.length) continue;
    let r = raisonCle(ctx, tk.jira_key);
    for (const c of cs) {
      if (r) break;
      r = raisonBranche(ctx, c.branch);
      const mrId = c.mr_iid ? mrParCle.get(`${c.repo_id}!${c.mr_iid}`) : null;
      if (!r && mrId && res.mr.has(mrId)) r = { critere: 'mr', valeur: mrId };
    }
    if (r) res.task.set(tk.id, r);
  }
  // Hors dépôt : la branche de la session, quand elle en a une ; sinon le rattachement manuel seul.
  if (ctx.prefixes.length || ctx.T.size) {
    for (const lt of db.prepare("SELECT id, branch FROM local_task WHERE branch IS NOT NULL AND branch <> ''").all()) {
      if (res.local_task.has(lt.id)) continue;
      const r = raisonBranche(ctx, lt.branch);
      if (r) res.local_task.set(lt.id, r);
    }
  }
  // Une todo liée à une MR du chantier y entre seule.
  for (const td of db.prepare("SELECT id, link_kind, link_ref FROM todo WHERE archived_at IS NULL AND link_kind IN ('mr', 'ticket')").all()) {
    if (res.todo.has(td.id)) continue;
    if (td.link_kind === 'mr' && res.mr.has(Number(td.link_ref))) res.todo.set(td.id, { critere: 'mr', valeur: Number(td.link_ref) });
    else if (td.link_kind === 'ticket') { const r = raisonCle(ctx, td.link_ref); if (r) res.todo.set(td.id, r); }
  }
  plansParCriteres(ctx, res.plan);
  for (const [k, ids] of exclusions) for (const id of ids) if (res[k]) res[k].delete(id);

  // Le reste découle des MR et des sessions retenues.
  res.verification = new Map();
  res.lot = new Map();
  const lotsMr = new Map();
  for (const m of db.prepare("SELECT lot_id, ref_id FROM lot_member WHERE kind = 'mr'").all()) {
    if (res.mr.has(m.ref_id) && !res.lot.has(m.lot_id)) res.lot.set(m.lot_id, { critere: 'mr', valeur: m.ref_id });
    lotsMr.set(m.lot_id, true);
  }
  for (const v of db.prepare('SELECT id, lot_id, targets_json FROM verification ORDER BY id DESC LIMIT 2000').all()) {
    if (v.lot_id && res.lot.has(v.lot_id)) { res.verification.set(v.id, { critere: 'lot', valeur: v.lot_id }); continue; }
    const mrs = lireJson(v.targets_json, []).map((c) => c && c.mr_id).filter(Boolean);
    const m = mrs.find((id) => res.mr.has(id));
    if (m) res.verification.set(v.id, { critere: 'mr', valeur: m });
  }
  res.spec = new Map();
  for (const s of db.prepare('SELECT id, ticket_key FROM ticket_spec').all()) {
    const r = raisonCle(ctx, s.ticket_key);
    if (r) res.spec.set(s.id, r);
  }
  return res;
}

/* ---------- L'index des chantiers actifs ----------
   Les pastilles des cartes et les prompts demandent « de quels chantiers suis-je ? » objet par objet :
   on résout chaque chantier actif UNE fois par appel, et on répond par l'index. */
function indexActifs() {
  const idx = new Map();
  for (const w of lister({ statut: 'actif' })) {
    const res = resoudre(w);
    for (const [genre, ids] of Object.entries(res)) {
      for (const id of ids.keys()) {
        const k = `${genre}:${id}`;
        if (!idx.has(k)) idx.set(k, []);
        idx.get(k).push({ uid: w.uid, name: w.name });
      }
    }
  }
  return { de: (genre, id) => idx.get(`${genre}:${Number(id)}`) || [] };
}
/* LES LISTES se rechargent toutes les 1,5 s : elles lisent un index de 2 s au plus. Les prompts, eux,
   appellent `indexActifs()` — une décision ou un rattachement de la seconde doit y être. */
let memo = { at: 0, index: null };
function indexActifsListes() {
  if (!memo.index || Date.now() - memo.at > 2000) memo = { at: Date.now(), index: indexActifs() };
  return memo.index;
}

/* ---------- Les tickets (Jira, sur demande) ---------- */

/* LES TICKETS SORTIS À LA MAIN : un lien `{ kind: 'ticket', ref: <clé>, mode: 'exclude' }`. La photo les garde
   (un « Rafraîchir » ne les fait pas revenir, « Remettre » les ramène sans appel à Jira) ; tout le reste les ignore. */
const ticketsSortis = (w) => new Set((w.links || []).filter((l) => l.kind === 'ticket' && l.mode === 'exclude').map((l) => l.ref));
/** Les tickets du chantier ; `{ tous: true }` : la photo entière, tickets sortis compris. */
function ticketsDe(uid, { tous = false } = {}) {
  const lignes = db.prepare('SELECT * FROM workspace_ticket WHERE workspace_uid = ? ORDER BY ticket_key').all(uid);
  if (tous) return lignes;
  const w = parUid(uid);
  const sortis = w ? ticketsSortis(w) : new Set();
  return sortis.size ? lignes.filter((r) => !sortis.has(r.ticket_key)) : lignes;
}
/** Les tickets sortis, avec ce que la photo en sait (une clé sortie que la photo n'a plus reste listée). */
function ticketsSortisDe(w) {
  const photo = new Map(ticketsDe(w.uid, { tous: true }).map((r) => [r.ticket_key, r]));
  return (w.links || []).filter((l) => l.kind === 'ticket' && l.mode === 'exclude')
    .map((l) => ({ ...(photo.get(l.ref) || { ticket_key: l.ref }), sorti_par: l.added_by || null, sorti_le: l.added_at || null }));
}
function sortirTicket(uid, cle) {
  const w = exiger(uid);
  const k = String(cle || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(k)) throw erreur('err.chantier.ticket-invalide');
  if (w.criteria.epics.includes(k)) throw erreur('err.chantier.ticket-epic');
  const liens = (w.links || []).filter((l) => !(l.kind === 'ticket' && l.ref === k));
  liens.push({ kind: 'ticket', ref: k, mode: 'exclude', added_by: identite.nom() || null, added_at: maintenant() });
  ecrireLiens(w.uid, liens);
  return parUid(w.uid);
}
function remettreTicket(uid, cle) {
  const w = exiger(uid);
  const k = String(cle || '').trim().toUpperCase();
  ecrireLiens(w.uid, (w.links || []).filter((l) => !(l.kind === 'ticket' && l.ref === k)));
  return parUid(w.uid);
}
/** Le nombre d'appels qu'un rafraîchissement coûtera — annoncé AVANT de partir. */
const appelsRafraichir = (w) => w.criteria.epics.length + (w.criteria.tickets.length ? Math.ceil(w.criteria.tickets.length / 100) : 0);

/* `source` : qui lit Jira — le vrai client par défaut ; la démo passe le sien (tickets semés). */
async function rafraichirTickets(uid, cfg, source = null) {
  const w = exiger(uid);
  const lecteur = source || { epicChildren: (k) => jira.epicChildren(cfg, k), issuesByKeys: (ks) => jira.issuesByKeys(cfg, ks) };
  if (!source && !jira.isConfigured(cfg)) throw erreur('err.jira.not-configured');
  const lus = [];
  for (const epic of w.criteria.epics) {
    for (const i of await lecteur.epicChildren(epic)) lus.push({ ...i, epic });
  }
  const directs = [...new Set([...w.criteria.tickets, ...w.criteria.epics])];
  if (directs.length) for (const i of await lecteur.issuesByKeys(directs)) lus.push({ ...i, epic: w.criteria.epics.includes(i.key) ? i.key : null });
  const now = maintenant();
  const assigne = (a) => (a && (a.displayName || a.name)) || (typeof a === 'string' ? a : null);
  db.transaction(() => {
    db.prepare('DELETE FROM workspace_ticket WHERE workspace_uid = ?').run(w.uid);
    const ins = db.prepare(`INSERT OR REPLACE INTO workspace_ticket (workspace_uid, ticket_key, summary, status, status_category, assignee, epic_key, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const i of lus) ins.run(w.uid, i.key, i.summary || '', i.status || '', i.statusCategory || '', assigne(i.assignee), i.epic || null, now);
  })();
  // L'epic elle-même n'est pas un ticket du décompte (l'avancement ne la compte pas non plus).
  return { tickets: ticketsDe(w.uid).filter((x) => !w.criteria.epics.includes(x.ticket_key)).length, appels: appelsRafraichir(w) };
}

/** Une clé de ticket du chantier passe ailleurs dans Mergerie avec son statut : la photo suit, sans appel. */
function noterStatutTicket(cle, { status, statusCategory }) {
  if (!cle) return;
  db.prepare(`UPDATE workspace_ticket SET status = COALESCE(?, status), status_category = COALESCE(?, status_category)
    WHERE ticket_key = ?`).run(status || null, statusCategory || null, String(cle).toUpperCase());
}

/* ---------- La page : avancement, blocages, contenu ---------- */

/* OUVERTE = encore parmi les MR ouvertes de la forge. `closed_seen` est le marqueur fiable : la découverte le pose
   dès qu'une MR n'est plus listée ouverte (fermée sans merge comprise) ; `closed_at` n'est rempli que dans certains
   cas. Sans lui, une MR fermée restait « en conflit » dans « Ce qui bloque » et comptait parmi les ouvertes. */
const ouverte = (m) => !m.merged_at && !m.closed_at && !m.closed_seen;

/* ---------- Les pages Confluence du chantier ----------
   Une liste d'adresses, partagée avec le chantier, et RIEN de lu à l'ajout : une page ne coûte un appel que
   quand une question à l'IA la joint. Le titre vient du libellé tapé, sinon du bout lisible de l'adresse. */
const MAX_PAGES_CHANTIER = 20;
function titreDeUrl(url) {
  const m = /\/pages\/\d+\/([^/?#]+)/.exec(url);
  if (!m) return '';
  try { return decodeURIComponent(m[1]).replace(/\+/g, ' ').replace(/-/g, ' ').trim(); } catch { return ''; }
}
function ajouterPage(uid, { url, title } = {}, { verifierOrigine = true } = {}) {
  const w = exiger(uid);
  const u = String(url || '').trim();
  if (!/^https?:\/\//i.test(u)) throw erreur('err.chantier.page-url');
  if (verifierOrigine && !confluence.urlAdmise(getConfig(), u)) throw erreur('err.spec.page-host', { url: u });
  if (!confluence.pageIdDe(u)) throw erreur('err.chantier.page-url');
  const pages = (w.confluence || []).filter((p) => p.url !== u);
  if (pages.length >= MAX_PAGES_CHANTIER) throw erreur('err.chantier.pages-max', { n: MAX_PAGES_CHANTIER });
  pages.push({ url: u, title: String(title || '').trim().slice(0, 200) || titreDeUrl(u) || u, added_by: identite.nom() || null, added_at: maintenant() });
  db.prepare('UPDATE workspace SET confluence_json = ?, updated_at = ? WHERE uid = ?').run(JSON.stringify(pages), maintenant(), w.uid);
  return parUid(w.uid);
}
function retirerPage(uid, url) {
  const w = exiger(uid);
  const pages = (w.confluence || []).filter((p) => p.url !== String(url || ''));
  db.prepare('UPDATE workspace SET confluence_json = ?, updated_at = ? WHERE uid = ?').run(JSON.stringify(pages), maintenant(), w.uid);
  return parUid(w.uid);
}

/* ---------- Les blocages ACCEPTÉS ----------
   « Ce qui bloque » applique des seuils (une review sous 6/10, un ticket sans rien depuis 7 jours…) ; l'équipe
   peut décider qu'un cas précis ne bloque pas. L'acceptation vise CE blocage, par clé naturelle (le chantier
   est partagé : un id local ne dirait rien au voisin) : `type:genre:référence`. Pour une note, elle retient la
   note acceptée — une review PLUS BASSE ensuite fait revenir le blocage : on a accepté 5,5, pas n'importe quoi. */
function cleBlocage(b) {
  const ref = b.kind === 'ticket' ? b.id : refDe(b.kind, b.id);
  return ref ? `${b.type}:${b.kind}:${ref}` : null;
}
const etatBlocage = (b) => (b.type === 'note' ? b.note : null);
function acceptationDe(w, b) {
  const cle = cleBlocage(b);
  const a = cle && (w.accepted || []).find((x) => x.cle === cle);
  if (!a) return null;
  if (b.type === 'note' && a.etat != null && Number(b.note) < Number(a.etat)) return null;   // la situation s'est aggravée
  return a;
}
function ecrireAcceptes(uid, liste) {
  db.prepare('UPDATE workspace SET accepted_json = ?, updated_at = ? WHERE uid = ?').run(JSON.stringify(liste), maintenant(), uid);
}
/** Accepter un blocage présent : il ne compte plus (page, liste, brief), sans rien toucher à l'objet. */
function accepterBlocage(uid, { type, kind, id }, opts = {}) {
  const w = exiger(uid);
  const b = blocagesBruts(w, resoudre(w), opts).find((x) => x.type === type && x.kind === kind && String(x.id) === String(id));
  if (!b) throw erreur('err.chantier.blocage-introuvable', {}, 404);
  const cle = cleBlocage(b);
  if (!cle) throw erreur('err.chantier.objet-introuvable', {}, 404);
  const liste = (w.accepted || []).filter((x) => x.cle !== cle);
  liste.push({ cle, etat: etatBlocage(b), by: identite.nom() || null, at: maintenant() });
  ecrireAcceptes(w.uid, liste);
  return parUid(w.uid);
}
/** Rétablir : le blocage compte de nouveau s'il est toujours là. */
function retablirBlocage(uid, cle) {
  const w = exiger(uid);
  ecrireAcceptes(w.uid, (w.accepted || []).filter((x) => x.cle !== String(cle || '')));
  return parUid(w.uid);
}

/** Ce qui bloque, sans les blocages acceptés — ce que voient la page, la liste et le brief. */
function blocages(w, res, opts = {}) {
  return blocagesBruts(w, res, opts).filter((b) => !acceptationDe(w, b));
}
/** Les blocages acceptés ET toujours présents, avec qui et quand, pour les rétablir. */
function blocagesAcceptes(w, res, opts = {}) {
  const out = [];
  for (const b of blocagesBruts(w, res, opts)) {
    const a = acceptationDe(w, b);
    if (a) out.push({ ...b, cle: a.cle, accepte_par: a.by, accepte_le: a.at });
  }
  return out;
}

function blocagesBruts(w, res, { staleDays = 7, seuilNote = 6 } = {}) {
  const out = [];
  const ids = (m) => [...m.keys()];
  const enIn = (arr) => arr.map(() => '?').join(',');
  const tids = ids(res.task);
  if (tids.length) {
    for (const r of db.prepare(`SELECT t.id, t.label, t.prompt, SUM(tt.status = 'needs_input') q, SUM(tt.status = 'planned') p
      FROM task t JOIN task_target tt ON tt.task_id = t.id WHERE t.id IN (${enIn(tids)}) GROUP BY t.id HAVING q > 0 OR p > 0`).all(...tids)) {
      out.push({ type: r.q ? 'question' : 'plan', kind: 'task', id: r.id, titre: r.label || String(r.prompt || '').split('\n')[0].slice(0, 90) });
    }
    /* La chaîne ne bloque que tant qu'elle est sur la session : retirée (`verify_chain` vidé), son dernier état reste
       en base mais n'est plus qu'histoire — comme pour la frise et la liste « à toi ». */
    for (const c of db.prepare(`SELECT v.task_id FROM verif_chaine v JOIN task t ON t.id = v.task_id
      WHERE v.status = 'attention' AND t.verify_chain IS NOT NULL AND v.task_id IN (${enIn(tids)})`).all(...tids)) {
      const tk = db.prepare('SELECT label, prompt FROM task WHERE id = ?').get(c.task_id) || {};
      out.push({ type: 'chaine', kind: 'task', id: c.task_id, titre: tk.label || String(tk.prompt || '').split('\n')[0].slice(0, 90) });
    }
  }
  const lids = ids(res.local_task);
  if (lids.length) {
    for (const r of db.prepare(`SELECT l.id, l.label, l.prompt, SUM(d.status = 'needs_input') q, SUM(d.status = 'planned') p
      FROM local_task l JOIN local_task_dir d ON d.task_id = l.id WHERE l.id IN (${enIn(lids)}) GROUP BY l.id HAVING q > 0 OR p > 0`).all(...lids)) {
      out.push({ type: r.q ? 'question' : 'plan', kind: 'local_task', id: r.id, titre: r.label || String(r.prompt || '').split('\n')[0].slice(0, 90) });
    }
  }
  const mids = ids(res.mr);
  if (mids.length) {
    const mrs = db.prepare(`SELECT mr.*, repo.project, rv.note_value FROM mr JOIN repo ON repo.id = mr.repo_id
      LEFT JOIN review rv ON rv.mr_id = mr.id WHERE mr.id IN (${enIn(mids)})`).all(...mids).filter(ouverte);
    for (const m of mrs) {
      const quoi = `!${m.iid} — ${m.title || ''}`.slice(0, 100);
      const v = db.prepare(`SELECT id, verdict FROM verification WHERE targets_json LIKE ? AND status = 'done' ORDER BY id DESC LIMIT 1`).get(`%"mr_id":${m.id}%`);
      if (v && v.verdict === 'verified_fail') out.push({ type: 'verification', kind: 'mr', id: m.id, verification_id: v.id, titre: quoi, projet: m.project });
      if (m.has_conflicts) out.push({ type: 'conflit', kind: 'mr', id: m.id, titre: quoi, projet: m.project });
      else if (Number(m.behind_by) > 0) out.push({ type: 'retard', kind: 'mr', id: m.id, titre: quoi, projet: m.project, n: m.behind_by });
      if (m.note_value != null && m.note_value * 10 < seuilNote) out.push({ type: 'note', kind: 'mr', id: m.id, titre: quoi, projet: m.project, note: Math.round(m.note_value * 100) / 10 });
    }
  }
  // Un ticket ouvert du chantier que rien ne porte encore — ni MR ni session —, au-delà de N jours.
  if (Date.now() - new Date(w.created_at).getTime() > staleDays * JOUR_MS) {
    const portes = new Set();
    for (const m of mids.length ? db.prepare(`SELECT title, source_branch, ticket_jira_key FROM mr WHERE id IN (${enIn(mids)})`).all(...mids) : []) {
      const k = m.ticket_jira_key || jira.ticketKey(m.title, m.source_branch);
      if (k) portes.add(k);
    }
    for (const tk of tids.length ? db.prepare(`SELECT jira_key FROM task WHERE id IN (${enIn(tids)})`).all(...tids) : []) if (tk.jira_key) portes.add(tk.jira_key);
    for (const c of tids.length ? db.prepare(`SELECT branch FROM task_target WHERE task_id IN (${enIn(tids)})`).all(...tids) : []) {
      const k = jira.ticketKey('', c.branch);
      if (k) portes.add(k);
    }
    for (const tk of ticketsDe(w.uid)) {
      if (tk.status_category !== 'done' && !w.criteria.epics.includes(tk.ticket_key) && !portes.has(tk.ticket_key)) {
        out.push({ type: 'ticket', kind: 'ticket', id: tk.ticket_key, titre: `${tk.ticket_key} — ${tk.summary}`.slice(0, 100), jours: staleDays });
      }
    }
  }
  return out;
}

function avancement(w, res) {
  const tickets = ticketsDe(w.uid).filter((tk) => !w.criteria.epics.includes(tk.ticket_key));
  const parCat = { new: 0, indeterminate: 0, done: 0 };
  for (const tk of tickets) parCat[tk.status_category in parCat ? tk.status_category : 'new'] += 1;
  const mids = [...res.mr.keys()];
  const mrs = mids.length ? db.prepare(`SELECT merged_at, closed_at, closed_seen, status FROM mr WHERE id IN (${mids.map(() => '?').join(',')})`).all(...mids) : [];
  const tids = [...res.task.keys()];
  const enCours = tids.length ? db.prepare(`SELECT COUNT(*) c FROM task WHERE status = 'running' AND id IN (${tids.map(() => '?').join(',')})`).get(...tids).c : 0;
  const merged = mrs.filter((m) => m.merged_at).length;
  const ouvertes = mrs.filter(ouverte).length;
  const fetched = tickets.reduce((a, tk) => (tk.fetched_at > a ? tk.fetched_at : a), '');
  return {
    tickets: { total: tickets.length, ...parCat, fetched_at: fetched || null },
    mrs: { merged, ouvertes, total: mrs.length },
    sessions_en_cours: enCours,
    // Fin PROPOSÉE, jamais automatique : tous les tickets terminés et plus aucune MR ouverte.
    fin_proposee: w.status === 'actif' && tickets.length > 0 && parCat.done === tickets.length && ouvertes === 0,
  };
}

/** Le contenu, prêt à afficher : chaque ligne porte la raison de sa présence. */
function contenu(res) {
  const ids = (m) => [...m.keys()];
  const enIn = (arr) => arr.map(() => '?').join(',');
  const raison = (m, id) => m.get(id) || null;
  const q = (sql, arr) => (arr.length ? db.prepare(sql.replace('$IN', enIn(arr))).all(...arr) : []);
  return {
    mrs: q(`SELECT mr.id, mr.iid, mr.title, mr.status, mr.merged_at, mr.closed_at, mr.closed_seen, mr.source_branch, mr.target_branch, mr.web_url, repo.project, repo.forge, rv.note_value
      FROM mr JOIN repo ON repo.id = mr.repo_id LEFT JOIN review rv ON rv.mr_id = mr.id WHERE mr.id IN ($IN) ORDER BY mr.id DESC`, ids(res.mr))
      .map((m) => ({ ...m, ref: refDe('mr', m.id), raison: raison(res.mr, m.id) })),
    sessions: q("SELECT id, uid, kind, status, label, prompt, created_at FROM task WHERE id IN ($IN) ORDER BY id DESC", ids(res.task))
      .map((s) => ({ ...s, prompt: String(s.prompt || '').split('\n')[0].slice(0, 120), raison: raison(res.task, s.id) })),
    local_sessions: q('SELECT id, uid, status, label, prompt, branch, created_at FROM local_task WHERE id IN ($IN) ORDER BY id DESC', ids(res.local_task))
      .map((s) => ({ ...s, prompt: String(s.prompt || '').split('\n')[0].slice(0, 120), raison: raison(res.local_task, s.id) })),
    verifications: q('SELECT id, verifier_name, status, verdict, created_at FROM verification WHERE id IN ($IN) ORDER BY id DESC LIMIT 50', ids(res.verification))
      .map((v) => ({ ...v, raison: raison(res.verification, v.id) })),
    lots: q('SELECT id, name, kind FROM lot WHERE id IN ($IN)', ids(res.lot)).map((l) => ({ ...l, raison: raison(res.lot, l.id) })),
    specs: q('SELECT id, ticket_key, status FROM ticket_spec WHERE id IN ($IN)', ids(res.spec)).map((s) => ({ ...s, raison: raison(res.spec, s.id) })),
    plans: q('SELECT id, uid, label, epic_key, status FROM jira_plan WHERE id IN ($IN)', ids(res.plan)).map((p) => ({ ...p, raison: raison(res.plan, p.id) })),
    questions: q('SELECT id, uid, label, prompt, status FROM question WHERE id IN ($IN)', ids(res.question))
      .map((x) => ({ ...x, prompt: String(x.prompt || '').split('\n')[0].slice(0, 120), raison: raison(res.question, x.id) })),
    notes: q('SELECT id, uid, title FROM note_page WHERE id IN ($IN)', ids(res.note)).map((n) => ({ ...n, raison: raison(res.note, n.id) })),
    todos: q('SELECT id, uid, title, status FROM todo WHERE id IN ($IN)', ids(res.todo)).map((x) => ({ ...x, raison: raison(res.todo, x.id) })),
  };
}

/** La page complète d'un chantier. `opts` : seuils des blocages. */
/* LES DÉPÔTS DU CHANTIER : ceux de son périmètre (dépôts et groupes), puis ceux de ses MR et de ses sessions —
   ce parmi quoi une décision peut limiter sa portée. Une référence `forge/projet`, comme la portée elle-même. */
function depotsDe(w, res) {
  const ids = new Set();
  const ctx = contexte(w);
  if (ctx.perimetre) for (const id of ctx.perimetre) ids.add(id);
  const mids = [...res.mr.keys()];
  if (mids.length) for (const r of db.prepare(`SELECT DISTINCT repo_id FROM mr WHERE id IN (${mids.map(() => '?').join(',')})`).all(...mids)) ids.add(r.repo_id);
  const tids = [...res.task.keys()];
  if (tids.length) for (const r of db.prepare(`SELECT DISTINCT repo_id FROM task_target WHERE task_id IN (${tids.map(() => '?').join(',')})`).all(...tids)) ids.add(r.repo_id);
  const out = [];
  for (const id of ids) {
    const r = db.prepare('SELECT forge, project FROM repo WHERE id = ?').get(id);
    if (r) out.push({ ref: `${r.forge || 'gitlab'}/${r.project}`, project: r.project });
  }
  return out.sort((a, b) => a.project.localeCompare(b.project));
}

function page(uid, opts = {}) {
  const w = exiger(uid);
  const res = resoudre(w);
  const derniere = [];
  for (const [table, ids] of [['mr', res.mr], ['task', res.task], ['local_task', res.local_task]]) {
    const arr = [...ids.keys()];
    if (arr.length) derniere.push(db.prepare(`SELECT MAX(updated_at) m FROM ${table} WHERE id IN (${arr.map(() => '?').join(',')})`).get(...arr).m);
  }
  return {
    ...w,
    derniere_activite: derniere.filter(Boolean).sort().pop() || w.updated_at,
    avancement: avancement(w, res),
    blocages: blocages(w, res, opts),
    blocages_acceptes: blocagesAcceptes(w, res, opts),
    depots: depotsDe(w, res),
    contenu: contenu(res),
    tickets: ticketsDe(w.uid),
    tickets_sortis: ticketsSortisDe(w),
    appels_rafraichir: appelsRafraichir(w),
    agent: agentDe(w),
  };
}

/** La liste, avec de quoi la lire d'un coup d'œil : avancement et nombre de blocages. */
function resume(opts = {}) {
  return lister().map((w) => {
    const res = resoudre(w);
    return { ...w, avancement: avancement(w, res), blocages: w.status === 'actif' ? blocages(w, res, opts).length : 0 };
  });
}

/* ---------- Un plan appartient toujours à un chantier ----------
   Le plan ordonnance un lot de tickets ; le chantier tient ce lot, ses pages, ses dépôts et ses décisions. Un plan naît
   d'un chantier (la route le refuse sans). Ceux d'AVANT cette règle, créés dans l'ancien Jira → Plans, en reçoivent un
   au démarrage : léger, nommé d'après le plan, ses epics (ou ses tickets) pour critères, et lié explicitement pour
   qu'il y reste même sans clé. Un plan déjà retenu par un chantier, quel que soit son état (un chantier clos compte :
   on n'en recrée pas un à côté), n'est pas touché. */
function chantiersDuPlan(planId) {
  return lister().filter((w) => plansDe(w).has(Number(planId)));
}
function assurerChantierDuPlan(planId) {
  const p = db.prepare('SELECT id, label, epic_key, epic_keys_json, ticket_keys_json FROM jira_plan WHERE id = ?').get(Number(planId));
  if (!p || chantiersDuPlan(p.id).length) return null;
  return creerChantierDuPlan(p);
}
function creerChantierDuPlan(p) {
  const epics = [...new Set([...lireJson(p.epic_keys_json, []), p.epic_key].filter(Boolean))];
  const tickets = epics.length ? [] : lireJson(p.ticket_keys_json, []);
  const base = String(p.label || '').trim().slice(0, 110) || epics.join(', ') || t('jira.plan.untitled');
  let nom = base;
  for (let i = 2; !nomLibre(nom); i += 1) nom = `${base} (${i})`;
  const w = creer({ name: nom, criteria: { epics, tickets } });
  return rattacher(w.uid, { kind: 'plan', id: p.id });
}
/** Au démarrage : les plans d'avant cette règle reçoivent leur chantier. Rend le nombre de chantiers créés.
 *  Chaque chantier est résolu UNE fois (plans seuls), puis chaque chantier créé ajoute ce qu'il retient — ses
 *  critères d'epics peuvent capter d'autres orphelins, qui n'en reçoivent alors pas un second. */
function rattacherPlansOrphelins() {
  const plans = db.prepare('SELECT id, label, epic_key, epic_keys_json, ticket_keys_json FROM jira_plan ORDER BY id').all();
  if (!plans.length) return 0;
  const retenus = new Set();
  for (const w of lister()) for (const id of plansDe(w, plans).keys()) retenus.add(id);
  let n = 0;
  for (const p of plans) {
    if (retenus.has(p.id)) continue;
    const w = creerChantierDuPlan(p);
    n += 1;
    for (const id of plansDe(w, plans).keys()) retenus.add(id);
  }
  return n;
}

module.exports = {
  chantiersDuPlan, assurerChantierDuPlan, rattacherPlansOrphelins,
  STATUTS, GENRES_LIEN, normaliserCriteres, lister, parUid, exiger, creer, modifier, supprimer, rattacher, detacher,
  refDe, idDe, rattacherDepuisFormulaire, partager, resoudre, indexActifs, indexActifsListes, rafraichirTickets, noterStatutTicket, ticketsDe, ticketsSortisDe, sortirTicket, remettreTicket, ajouterPage, retirerPage, blocages, blocagesAcceptes, accepterBlocage, retablirBlocage, avancement, page, resume,
  appelsRafraichir, agentDe,
};
