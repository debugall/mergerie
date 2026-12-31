'use strict';
/* LE CHANTIER, VUE D'ÉQUIPE — qui tient quoi, qui débloque quoi, et la prochaine étape.
 *
 * L'aperçu d'un chantier disait combien : tant de tickets, tant de MR, tant de blocages. Il ne disait ni QUI ni
 * QUOI FAIRE — un blocage sans porteur est un blocage que tout le monde regarde. Trois lectures, toutes calculées
 * de ce que le poste sait déjà (aucun appel réseau) :
 *
 *   — `porteur` sur chaque blocage : l'auteur de la session (celui qui a commité son fichier partagé — ou moi),
 *     l'auteur de la MR. Une session DEMANDÉE à un collègue (`session/demande.js`) est portée
 *     par lui : c'est lui qui débloque ;
 *   — `qui` : une ligne par personne — ses sessions ouvertes, ses MR ouvertes, ses tickets non terminés, ce qui
 *     bloque chez elle. Les noms viennent de trois mondes (git, la forge, Jira) qui n'écrivent pas pareil :
 *     « Claire » et « Claire Martin » sont réunis quand le prénom n'est porté que par une seule personne ;
 *   — `prochaine` : UNE étape, choisie par un ordre fixe — ce qui attend un humain d'abord (question, plan), puis
 *     ce qui empêche de merger (conflit, vérification, note), puis ce qui peut avancer (merger, reviewer), enfin
 *     ce qui manque (tickets jamais lus, ticket que personne ne porte). Déterministe : la même page, relue, dit la
 *     même chose. */
const db = require('../db');
const identite = require('../core/identite');
const jira = require('../integrations/jira');
const { auteurs } = require('../data/auteurs');

const enIn = (arr) => arr.map(() => '?').join(',');
const propre = (nom) => String(nom || '').trim().replace(/\s+/g, ' ');
const cle = (nom) => propre(nom).toLowerCase();
const SESSIONS_OUVERTES = ['new', 'running', 'needs_input', 'planned', 'criteria', 'committed', 'error'];
// L'ordre des blocages pour « la prochaine étape » : ce qui attend une personne passe avant ce qui attend du code.
const ORDRE_BLOCAGE = ['question', 'plan', 'conflit', 'verification', 'chaine', 'note'];

/** Réunit les graphies d'une même personne : « claire » rejoint « Claire Martin » si elle est seule à porter ce prénom. */
function annuaire(noms) {
  const entiers = [...new Set(noms.map(propre).filter(Boolean))];
  const canon = new Map();
  for (const n of entiers) {
    if (n.includes(' ')) { canon.set(cle(n), n); continue; }
    const longs = entiers.filter((x) => x.includes(' ') && cle(x).split(' ')[0] === cle(n));
    canon.set(cle(n), longs.length === 1 ? longs[0] : n);
  }
  return (nom) => (propre(nom) ? canon.get(cle(nom)) || propre(nom) : null);
}

/**
 * @param {object} w le chantier
 * @param {object} res ce que `resoudre()` a retenu
 * @param {{ blocages: object[], tickets: object[], avancement: object, seuilPret?: number }} vu
 */
function vue(w, res, { blocages = [], tickets = [], avancement = null, seuilPret = 8 } = {}) {
  const moi = identite.nom() || null;
  const tids = [...res.task.keys()];
  const mids = [...res.mr.keys()];
  const sessions = tids.length ? db.prepare(`SELECT id, uid, kind, status, label, prompt, jira_key, shared, asked_to, asked_by FROM task WHERE id IN (${enIn(tids)})`).all(...tids) : [];
  const parQui = auteurs('task', sessions);
  const auteurSession = (s) => parQui.get(s.id) || moi;
  const mrs = (mids.length ? db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.author, mr.is_draft, mr.has_conflicts, mr.merged_at, mr.closed_at, mr.closed_seen, mr.source_branch,
      mr.ticket_jira_key, repo.project, rv.note_value, rv.id review_id
    FROM mr JOIN repo ON repo.id = mr.repo_id LEFT JOIN review rv ON rv.mr_id = mr.id WHERE mr.id IN (${enIn(mids)}) ORDER BY mr.id`).all(...mids) : [])
    .filter((m) => !m.merged_at && !m.closed_at && !m.closed_seen);
  const ouverts = tickets.filter((tk) => tk.status_category !== 'done' && !w.criteria.epics.includes(tk.ticket_key));

  const nom = annuaire([moi, ...sessions.map(auteurSession), ...sessions.map((s) => s.asked_to), ...mrs.map((m) => m.author), ...ouverts.map((tk) => tk.assignee)]);
  const sessionParId = new Map(sessions.map((s) => [s.id, s]));
  const mrParId = new Map(mrs.map((m) => [m.id, m]));

  // 1. Qui porte chaque blocage.
  const porteurDe = (b) => {
    if (b.kind === 'task') {
      const s = sessionParId.get(b.id);
      if (!s) return { porteur: null };
      // Demandée à un collègue : c'est lui qui débloque — sauf s'il l'a déjà reprise sur son poste, la main revient alors à l'auteur.
      const reprise = s.asked_to && s.uid && db.prepare('SELECT 1 FROM task WHERE resumed_from_uid = ? LIMIT 1').get(s.uid);
      const attend = ['question', 'plan'].includes(b.type) && s.asked_to && !reprise ? nom(s.asked_to) : null;
      return attend ? { porteur: attend, demande_par: nom(s.asked_by) || nom(auteurSession(s)) } : { porteur: nom(auteurSession(s)) };
    }
    if (b.kind === 'local_task') return { porteur: nom(moi) };
    if (b.kind === 'mr') return { porteur: nom((mrParId.get(b.id) || {}).author) };
    return { porteur: null };
  };
  const portes = blocages.map((b) => ({ ...b, ...porteurDe(b) }));

  // 2. Qui tient quoi.
  const gens = new Map();
  const de = (n) => {
    const k = n || '';
    if (!gens.has(k)) gens.set(k, { nom: n || null, moi: !!n && !!moi && n === nom(moi), sessions: 0, attente: 0, mrs: 0, tickets: 0, blocages: 0 });
    return gens.get(k);
  };
  for (const s of sessions) {
    if (!SESSIONS_OUVERTES.includes(s.status)) continue;
    const g = de(nom(auteurSession(s)));
    g.sessions += 1;
    if (['needs_input', 'planned', 'criteria'].includes(s.status)) g.attente += 1;
  }
  for (const m of mrs) de(nom(m.author)).mrs += 1;
  for (const tk of ouverts) de(nom(tk.assignee)).tickets += 1;
  for (const b of portes) de(b.porteur).blocages += 1;
  const qui = [...gens.values()].filter((g) => g.sessions || g.mrs || g.tickets || g.blocages)
    .sort((a, b) => (a.nom === null) - (b.nom === null) || b.blocages - a.blocages || (b.sessions + b.mrs + b.tickets) - (a.sessions + a.mrs + a.tickets)
      || String(a.nom).localeCompare(String(b.nom)));

  return { blocages: portes, qui, prochaine: prochaine(w, { portes, mrs, sessions, ouverts, avancement, seuilPret, nom }) };
}

/** UNE étape, par ordre fixe. `null` quand le chantier n'attend rien de personne. */
function prochaine(w, { portes, mrs, sessions, ouverts, avancement, seuilPret, nom }) {
  if (w.status !== 'actif') return null;
  if (avancement && avancement.fin_proposee) return { type: 'terminer' };
  const etape = (type, b, plus = {}) => ({ type, kind: b.kind, id: b.id, titre: b.titre, qui: b.porteur || null, ...plus });
  for (const type of ORDRE_BLOCAGE) {
    const b = portes.find((x) => x.type === type);
    if (b) return etape(type, b, { demande_par: b.demande_par || null, note: b.note || null });
  }
  const bloquees = new Set(portes.filter((b) => b.kind === 'mr' && b.type !== 'retard').map((b) => b.id));
  const libres = mrs.filter((m) => !bloquees.has(m.id) && !m.is_draft);
  const titreMr = (m) => `${m.project} !${m.iid} — ${m.title || ''}`.slice(0, 110);
  const prete = libres.filter((m) => m.note_value != null && m.note_value * 10 >= seuilPret).sort((a, b) => b.note_value - a.note_value)[0];
  if (prete) return { type: 'merger', kind: 'mr', id: prete.id, titre: titreMr(prete), qui: nom(prete.author), note: Math.round(prete.note_value * 100) / 10 };
  const aRelire = libres.find((m) => m.review_id == null);
  if (aRelire) return { type: 'reviewer', kind: 'mr', id: aRelire.id, titre: titreMr(aRelire), qui: nom(aRelire.author) };
  const retard = portes.find((b) => b.type === 'retard');
  if (retard) return etape('retard', retard, { n: retard.n || 0 });
  // Des critères Jira et aucune photo : l'avancement n'est pas « 0 % », il est inconnu.
  const jiraVoulu = w.criteria.epics.length + w.criteria.tickets.length > 0;
  if (jiraVoulu && avancement && !avancement.tickets.fetched_at) return { type: 'lire-tickets' };
  // Un ticket ouvert que rien ne porte — ni MR ni session : pas un blocage, une étape à ouvrir.
  const portesParCle = new Set();
  for (const m of mrs) { const k = m.ticket_jira_key || jira.ticketKey(m.title, m.source_branch); if (k) portesParCle.add(k); }
  const tids = sessions.map((s) => s.id);
  for (const s of sessions) if (s.jira_key) portesParCle.add(s.jira_key);
  for (const c of tids.length ? db.prepare(`SELECT branch FROM task_target WHERE task_id IN (${enIn(tids)})`).all(...tids) : []) {
    const k = jira.ticketKey('', c.branch);
    if (k) portesParCle.add(k);
  }
  const orphelin = ouverts.find((tk) => !portesParCle.has(tk.ticket_key));
  if (orphelin) return { type: 'ouvrir-session', kind: 'ticket', id: orphelin.ticket_key, titre: `${orphelin.ticket_key} — ${orphelin.summary}`.slice(0, 110), qui: nom(orphelin.assignee) };
  if (sessions.some((s) => s.status === 'running')) return { type: 'attendre' };
  return null;
}

module.exports = { vue, annuaire };
