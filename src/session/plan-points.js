'use strict';
/* LES POINTS D'UN PLAN DE TICKETS — valider, figer, lancer, traiter, rendre compte.
 *
 * Le plan propose un ordre et des tickets à créer ; le développeur le lit et valide point par point. Ce module tient
 * ce que l'agent ne décide pas :
 * - l'ÉTAT d'un point (`proposed` → `validated` → `done`, à la main, dans les deux sens) ;
 * - le GEL : valider garde le texte et les prérequis du point tels qu'ils sont dans la version courante ; toute
 *   version suivante les retrouve (`appliquerGel`), quoi que l'agent ait rendu ;
 * - ce qui s'y RATTACHE : les sessions lancées depuis lui, un résultat écrit ou déposé, et pour un ticket à créer le
 *   ticket Jira existant auquel on le relie après coup ;
 * - ce que l'agent REÇOIT au lancement, au suivi et à la relecture (`blocPourAgent`) : les points figés, et ce qui
 *   est sorti des points traités.
 *
 * VALIDER SUPPOSE SES PRÉREQUIS VALIDÉS : l'ensemble figé est ainsi fermé (rien de libre ne peut passer « avant » un
 * point figé), et dévalider un point dont dépend un point figé est refusé — on dévalide dans l'ordre inverse.
 * Ce module ne connaît pas `session/plan.js` (qui l'appelle) : il lit la version courante lui-même. */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const { t } = require('../core/i18n');
const { DATA_DIR, ensureDir } = require('../core/paths');
const identite = require('../core/identite');
const jiraplan = require('../integrations/jiraplan');
const { nonFiable } = require('../core/nonfiable');

const ETATS = ['proposed', 'validated', 'done'];
const FIGES = new Set(['validated', 'done']);
const MAX_RESULTAT = 20000;
const MAX_RESULTAT_AGENT = 8000;
const MAX_DIFF = 6000;
const MAX_RESULTATS = 20;

const now = () => new Date().toISOString();
const jsonOu = (s, def) => { try { const v = JSON.parse(s); return v == null ? def : v; } catch { return def; } };
function erreur(cle, p = {}, status = 400) {
  const e = new Error(t(cle, p));
  e.status = status;
  return e;
}
const refPropre = (ref) => String(ref || '').trim().toUpperCase();

const resultatCourant = (planId) => {
  const v = db.prepare('SELECT result_json FROM jira_plan_version WHERE plan_id = ? ORDER BY version DESC LIMIT 1').get(Number(planId));
  return v ? jsonOu(v.result_json, null) : null;
};
const lignes = (planId) => db.prepare('SELECT * FROM jira_plan_item WHERE plan_id = ?').all(Number(planId));
const ligne = (planId, ref) => db.prepare('SELECT * FROM jira_plan_item WHERE plan_id = ? AND ref = ?').get(Number(planId), ref) || null;
function assurer(planId, ref) {
  const l = ligne(planId, ref);
  if (l) return l;
  const d = now();
  db.prepare('INSERT INTO jira_plan_item (plan_id, ref, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(Number(planId), ref, 'proposed', d, d);
  return ligne(planId, ref);
}
/** Le point existe-t-il dans la version courante ? Sinon l'erreur (404) : on n'agit pas sur une référence inventée. */
function exiger(p, ref) {
  const r = refPropre(ref);
  const resultat = resultatCourant(p.id);
  if (!resultat) throw erreur('err.plan.no-result');
  if (!(resultat.ordre || []).some((o) => o.key === r)) throw erreur('err.plan.item.unknown', { ref: r }, 404);
  return { ref: r, resultat };
}

/* UN TICKET TERMINÉ DANS JIRA EST TRAITÉ : Jira dit un fait, on ne le fait pas confirmer. Un point de l'ordre dont le
   ticket est passé « terminé » (la photo du plan, tenue par la préparation et par « Relire Jira ») devient traité —
   donc figé — sans attendre ses prérequis, et ne se rouvre pas à la main tant que Jira le dit terminé. Rejouable :
   appelé avant chaque lecture des points. */
const termineDansJira = (planId) => {
  const p = db.prepare('SELECT tickets_json FROM jira_plan WHERE id = ?').get(Number(planId));
  return new Set(jsonOu(p && p.tickets_json, []).filter((x) => x && x.statusCategory === 'done').map((x) => x.key));
};
function alignerSurJira(planId) {
  const finis = termineDansJira(planId);
  if (!finis.size) return finis;
  const resultat = resultatCourant(planId);
  if (!resultat) return finis;
  for (const o of resultat.ordre || []) {
    if (o.nouveau || !finis.has(o.key)) continue;
    const l = assurer(planId, o.key);
    if (l.state === 'done') continue;
    db.prepare('UPDATE jira_plan_item SET state = ?, frozen_json = ?, state_by = ?, state_at = ?, updated_at = ? WHERE id = ?')
      .run('done', l.frozen_json || JSON.stringify(jiraplan.contenuFige(resultat, o.key)), 'Jira', now(), now(), l.id);
  }
  return finis;
}

/** Les points figés, tels que `jiraplan.fusionnerAvecFiges` et `blocFiges` les attendent. */
function figes(planId) {
  alignerSurJira(planId);
  return lignes(planId).filter((l) => FIGES.has(l.state))
    .map((l) => ({ ref: l.ref, state: l.state, frozen: jsonOu(l.frozen_json, {}), jira_key: l.jira_key || null }));
}

/* ---------- L'état ---------- */
function changerEtat(p, refBrut, etat) {
  if (!ETATS.includes(etat)) throw erreur('err.plan.item.state');
  const { ref, resultat } = exiger(p, refBrut);
  if (alignerSurJira(p.id).has(ref) && etat !== 'done') throw erreur('err.plan.item.jira-done', { ref });
  const l = assurer(p.id, ref);
  if (l.state === etat) return l;
  const etats = new Map(lignes(p.id).map((x) => [x.ref, x.state]));
  const fige = (k) => FIGES.has(etats.get(k) || 'proposed');
  if (FIGES.has(etat) && !FIGES.has(l.state)) {
    const o = resultat.ordre.find((x) => x.key === ref);
    const manquent = (o.apres || []).filter((k) => !fige(k));
    if (manquent.length) throw erreur('err.plan.item.prereq', { ref, keys: manquent.join(', ') });
  }
  if (etat === 'proposed') {
    const dependants = resultat.ordre.filter((o) => (o.apres || []).includes(ref) && fige(o.key)).map((o) => o.key);
    if (dependants.length) throw erreur('err.plan.item.dependents', { ref, keys: dependants.join(', ') });
  }
  // On fige en passant de « proposé » à un état figé ; entre validé et traité, ce qui est figé ne bouge pas.
  const frozen = etat === 'proposed' ? null : (FIGES.has(l.state) && l.frozen_json ? l.frozen_json : JSON.stringify(jiraplan.contenuFige(resultat, ref)));
  db.prepare('UPDATE jira_plan_item SET state = ?, frozen_json = ?, state_by = ?, state_at = ?, updated_at = ? WHERE id = ?')
    .run(etat, frozen, identite.nom() || null, now(), now(), l.id);
  return ligne(p.id, ref);
}

/* ---------- Le gel, appliqué à ce que l'agent rend ---------- */
function appliquerGel(p, resultat, onLog = () => {}) {
  const f = figes(p.id);
  if (!f.length) return resultat;
  const { resultat: corrige, ignores } = jiraplan.fusionnerAvecFiges(resultat, f);
  if (ignores.length) {
    const refs = [...new Set(ignores.map((x) => x.ref))];
    onLog(t('jira.plan.log.frozen-kept', { label: p.label, n: refs.length, refs: refs.join(', ') }));
  }
  return corrige;
}

/* ---------- Relier un ticket à créer à un ticket Jira existant ---------- */
function relier(p, refBrut, ticket) {
  const { ref } = exiger(p, refBrut);
  if (!/^NOUVEAU-\d+$/.test(ref)) throw erreur('err.plan.item.link-new-only');
  const l = assurer(p.id, ref);
  db.prepare('UPDATE jira_plan_item SET jira_key = ?, jira_summary = ?, jira_url = ?, updated_at = ? WHERE id = ?')
    .run(ticket ? ticket.key : null, ticket ? String(ticket.summary || '').slice(0, 500) : null, ticket ? ticket.url || null : null, now(), l.id);
  return ligne(p.id, ref);
}

/* ---------- Les sessions lancées depuis un point ---------- */
/** Depuis le formulaire de session (`plan_item: { plan_id, ref }`) : sans plan ni point connus, rien — la session existe quand même. */
function lierSession(planItem, kind, sessionId) {
  if (!planItem || typeof planItem !== 'object' || !['task', 'local_task'].includes(kind)) return false;
  const p = db.prepare('SELECT id FROM jira_plan WHERE id = ?').get(Number(planItem.plan_id));
  const ref = refPropre(planItem.ref);
  const resultat = p ? resultatCourant(p.id) : null;
  if (!p || !resultat || !(resultat.ordre || []).some((o) => o.key === ref)) return false;
  assurer(p.id, ref);
  db.prepare('INSERT OR IGNORE INTO jira_plan_item_session (plan_id, ref, kind, session_id, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(p.id, ref, kind, Number(sessionId), now());
  return true;
}
function sessionsDe(planId) {
  const par = new Map();
  for (const s of db.prepare('SELECT * FROM jira_plan_item_session WHERE plan_id = ? ORDER BY id').all(Number(planId))) {
    let vue = null;
    if (s.kind === 'task') {
      const tk = db.prepare('SELECT id, label, prompt, status, kind FROM task WHERE id = ?').get(s.session_id);
      if (tk) {
        const mrs = db.prepare(`SELECT tt.mr_url, tt.mr_iid, tt.mr_merged, tt.branch, r.project FROM task_target tt JOIN repo r ON r.id = tt.repo_id
          WHERE tt.task_id = ? ORDER BY tt.id`).all(tk.id);
        vue = { kind: 'task', id: tk.id, label: tk.label || String(tk.prompt || '').split('\n')[0].slice(0, 120), status: tk.status,
          mrs: mrs.filter((m) => m.mr_url).map((m) => ({ url: m.mr_url, iid: m.mr_iid, merged: !!m.mr_merged, project: m.project })) };
      }
    } else {
      const lt = db.prepare('SELECT id, label, prompt, status FROM local_task WHERE id = ?').get(s.session_id);
      if (lt) vue = { kind: 'local_task', id: lt.id, label: lt.label || String(lt.prompt || '').split('\n')[0].slice(0, 120), status: lt.status, mrs: [] };
    }
    if (!vue) continue;   // session supprimée : le lien ne montre plus rien
    if (!par.has(s.ref)) par.set(s.ref, []);
    par.get(s.ref).push(vue);
  }
  return par;
}
const lireFichier = (f) => { try { return f && fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; } catch { return ''; } };
const couper = (s, max) => (String(s || '').length > max ? `${String(s).slice(0, max)}\n…` : String(s || ''));
/** Ce qui est sorti de la DERNIÈRE session d'un point, pour l'agent : état, branches, MR, message de commit, début du diff. */
function resultatSession(planId, ref) {
  const s = db.prepare('SELECT * FROM jira_plan_item_session WHERE plan_id = ? AND ref = ? ORDER BY id DESC').all(Number(planId), ref)
    .find((x) => db.prepare(`SELECT 1 FROM ${x.kind === 'task' ? 'task' : 'local_task'} WHERE id = ?`).get(x.session_id));
  if (!s) return '';
  if (s.kind === 'local_task') {
    const lt = db.prepare('SELECT label, status FROM local_task WHERE id = ?').get(s.session_id);
    return t('jira.plan.item.session-result-local', { label: lt.label || `#${s.session_id}`, status: lt.status });
  }
  const tk = db.prepare('SELECT label, status, commit_message FROM task WHERE id = ?').get(s.session_id);
  const cibles = db.prepare(`SELECT tt.branch, tt.status, tt.commit_sha, tt.mr_url, tt.mr_merged, tt.diff_path, r.project FROM task_target tt
    JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id`).all(s.session_id);
  const morceaux = [t('jira.plan.item.session-result', { label: tk.label || `#${s.session_id}`, status: tk.status })];
  if (tk.commit_message) morceaux.push(String(tk.commit_message).slice(0, 500));
  let reste = MAX_DIFF;
  for (const c of cibles) {
    morceaux.push(`- ${c.project} · ${c.branch || '—'} · ${c.status || '—'}${c.mr_url ? ` · ${c.mr_url}${c.mr_merged ? ` (${t('jira.plan.item.merged')})` : ''}` : ''}`);
    const diff = reste > 0 ? lireFichier(c.diff_path) : '';
    if (diff) { morceaux.push(`\`\`\`diff\n${couper(diff, reste)}\n\`\`\``); reste -= Math.min(reste, diff.length); }
  }
  return morceaux.join('\n');
}

/* « LANCER » : le texte d'une session de codage pour ce point — ce que le plan en dit, pas une consigne inventée. Le
   développeur le relit dans la fenêtre de session, choisit dépôts et branches, et lance lui-même. */
function brief(p, refBrut, tickets = []) {
  const { ref, resultat } = exiger(p, refBrut);
  const o = resultat.ordre.find((x) => x.key === ref);
  const l = ligne(p.id, ref);
  const tk = (tickets || []).find((x) => x.key === ref);
  const nouveau = o.nouveau ? (resultat.nouveaux || []).find((n) => n.ref === ref) : null;
  const cle = o.nouveau ? (l && l.jira_key) || null : ref;
  const titre = tk ? tk.summary : (nouveau ? nouveau.titre : (l && l.jira_summary) || '');
  const nom = cle || ref;
  /* Le titre vient de Jira, le texte, le complément et la raison de l'IA du plan : des DONNÉES (`nonFiable`), jamais
     une consigne. Seules la phrase fixe et la clé validée restent dehors — comme la consigne née d'un ticket. */
  const donnee = [`${nom}${titre ? ` — ${titre}` : ''}`];
  if (nouveau && nouveau.markdown) donnee.push(nouveau.markdown);
  const complement = (resultat.complements || {})[ref];
  if (complement) donnee.push(`${t('jira.plan.item.brief-complement')}\n${complement}`);
  if (o.raison) donnee.push(`${t('jira.plan.item.brief-why')} ${o.raison}`);
  const morceaux = [t('jira.plan.item.brief-intro', { ref: nom }), nonFiable(t('jira.plan.item.brief-label', { ref: nom }), donnee.join('\n\n'))];
  const lien = tk && tk.url ? tk.url : (l && l.jira_url) || '';
  if (/^https?:\/\//.test(lien)) morceaux.push(lien);
  if ((o.apres || []).length) morceaux.push(t('jira.plan.item.brief-after', { keys: o.apres.join(', ') }));
  return { ref, prompt: morceaux.join('\n\n'), label: `${nom}${titre ? ` — ${titre}` : ''}`.slice(0, 120), jira_key: cle };
}

/* ---------- Un résultat joint à la main ---------- */
const dossierResultats = (p) => ensureDir(path.join(DATA_DIR, 'plans', p.uid, 'resultats'));
/** `fichier` : `{ ext, buf, nom, mime }` déjà décodé et contrôlé par la route (`decodePiece`). */
function ajouterResultat(p, refBrut, { body = '', fichier = null } = {}) {
  const { ref } = exiger(p, refBrut);
  const texte = String(body || '').trim().slice(0, MAX_RESULTAT);
  if (!texte && !fichier) throw erreur('err.plan.item.result-empty');
  if (db.prepare('SELECT COUNT(*) c FROM jira_plan_item_result WHERE plan_id = ? AND ref = ?').get(p.id, ref).c >= MAX_RESULTATS) {
    throw erreur('err.plan.item.result-max', { n: MAX_RESULTATS });
  }
  assurer(p.id, ref);
  let chemin = null;
  if (fichier) {
    // Le nom sur disque est le nôtre ; celui de l'utilisateur ne sert qu'à l'affichage.
    chemin = path.join(dossierResultats(p), `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${fichier.ext}`);
    fs.writeFileSync(chemin, fichier.buf);
  }
  const id = db.prepare(`INSERT INTO jira_plan_item_result (plan_id, ref, body, file_path, file_name, file_mime, author, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(p.id, ref, texte, chemin, fichier ? fichier.nom.slice(0, 200) : null, fichier ? fichier.mime : null, identite.nom() || null, now()).lastInsertRowid;
  return db.prepare('SELECT * FROM jira_plan_item_result WHERE id = ?').get(id);
}
function resultatParId(p, id) {
  return db.prepare('SELECT * FROM jira_plan_item_result WHERE id = ? AND plan_id = ?').get(Number(id), p.id) || null;
}
function retirerResultat(p, id) {
  const r = resultatParId(p, id);
  if (!r) throw erreur('err.plan.item.result-unknown', {}, 404);
  if (r.file_path) { try { fs.rmSync(r.file_path, { force: true }); } catch { /* déjà parti */ } }
  db.prepare('DELETE FROM jira_plan_item_result WHERE id = ?').run(r.id);
}
const resultatsDe = (planId) => {
  const par = new Map();
  for (const r of db.prepare('SELECT * FROM jira_plan_item_result WHERE plan_id = ? ORDER BY id').all(Number(planId))) {
    if (!par.has(r.ref)) par.set(r.ref, []);
    par.get(r.ref).push(r);
  }
  return par;
};
/** À la suppression du plan : les fichiers de résultats (les lignes partent en cascade). */
function oublier(p) {
  try { fs.rmSync(path.join(DATA_DIR, 'plans', p.uid, 'resultats'), { recursive: true, force: true }); } catch { /* rien à retirer */ }
}

/* ---------- Ce que l'agent reçoit ---------- */
const EXT_TEXTE = new Set(['md', 'txt', 'json', 'csv', 'log', 'yml', 'yaml', 'xml', 'html']);
function blocPourAgent(p) {
  const f = figes(p.id);
  if (!f.length) return '';
  const manuels = resultatsDe(p.id);
  const resultats = new Map();
  for (const x of f.filter((y) => y.state === 'done')) {
    const morceaux = [];
    const session = resultatSession(p.id, x.ref);
    if (session) morceaux.push(session);
    for (const r of manuels.get(x.ref) || []) {
      if (r.body) morceaux.push(r.body);
      if (r.file_path) {
        const ext = (String(r.file_name || '').split('.').pop() || '').toLowerCase();
        // Un fichier texte est lu ; un autre (image, PDF) est nommé : l'agent sait qu'il existe, pas ce qu'il contient.
        morceaux.push(EXT_TEXTE.has(ext) ? `${r.file_name} :\n${lireFichier(r.file_path)}` : t('jira.plan.item.result-file', { name: r.file_name }));
      }
    }
    if (morceaux.length) resultats.set(x.ref, couper(morceaux.join('\n\n'), MAX_RESULTAT_AGENT));
  }
  // Dans l'ordre du plan : l'agent lit les points figés comme le développeur les voit.
  const resultat = resultatCourant(p.id);
  const rang = new Map(((resultat && resultat.ordre) || []).map((o, i) => [o.key, i]));
  f.sort((a, b) => (rang.has(a.ref) ? rang.get(a.ref) : 1e9) - (rang.has(b.ref) ? rang.get(b.ref) : 1e9));
  return jiraplan.blocFiges(f, resultats);
}
/** Le texte donné à l'agent, suivi du bloc des points figés quand il y en a. */
const avecFiges = (p, texte) => {
  const bloc = blocPourAgent(p);
  return bloc ? `${texte}\n\n${bloc}` : texte;
};

/* ---------- Ce que l'écran montre ---------- */
function vue(p, resultat, tickets = []) {
  if (!resultat) return { items: [], levels: [], counts: { proposed: 0, validated: 0, done: 0 } };
  const finis = alignerSurJira(p.id);
  const parRef = new Map(lignes(p.id).map((l) => [l.ref, l]));
  const sessions = sessionsDe(p.id);
  const resultats = resultatsDe(p.id);
  const parCle = new Map((tickets || []).map((x) => [x.key, x]));
  const nv = jiraplan.niveaux(resultat.ordre) || [resultat.ordre.map((o) => o.key)];
  const niveauDe = new Map();
  nv.forEach((ks, i) => ks.forEach((k) => niveauDe.set(k, i)));
  const counts = { proposed: 0, validated: 0, done: 0 };
  const items = resultat.ordre.map((o) => {
    const l = parRef.get(o.key);
    const state = l ? l.state : 'proposed';
    counts[state] += 1;
    const tk = parCle.get(o.key);
    const nouveau = o.nouveau ? (resultat.nouveaux || []).find((n) => n.ref === o.key) : null;
    return {
      ref: o.key, new: !!o.nouveau, state, level: niveauDe.get(o.key) || 0, after: o.apres || [], why: o.raison || '',
      title: tk ? tk.summary || '' : (nouveau ? nouveau.titre : ''),
      status: tk ? tk.status || '' : '', status_category: tk ? tk.statusCategory || '' : '', url: tk ? tk.url || '' : '',
      markdown: nouveau ? nouveau.markdown || '' : '', complement: (resultat.complements || {})[o.key] || '',
      jira_done: !o.nouveau && finis.has(o.key),
      state_by: l ? l.state_by : null, state_at: l ? l.state_at : null,
      jira: l && l.jira_key ? { key: l.jira_key, summary: l.jira_summary || '', url: l.jira_url || '' } : null,
      sessions: sessions.get(o.key) || [],
      results: (resultats.get(o.key) || []).map((r) => ({ id: r.id, body: r.body, file_name: r.file_name || null, author: r.author, created_at: r.created_at })),
    };
  });
  /* LE GRAPHE EST COMPLET : les tickets du plan déjà TERMINÉS à la préparation ne sont pas dans l'ordre (l'IA n'a pas à
     les placer), mais ils font partie du lot. Ils viennent en tête, dans une colonne à eux, traités d'office et sans
     prérequis connu — on les voit, on n'y fait rien. */
  const places = new Set(resultat.ordre.map((o) => o.key));
  const avant = (tickets || []).filter((x) => x && x.statusCategory === 'done' && !places.has(x.key));
  for (const tk of avant) {
    counts.done += 1;
    items.push({
      ref: tk.key, new: false, outside: true, state: 'done', level: -1, after: [], why: '', title: tk.summary || '',
      status: tk.status || '', status_category: 'done', url: tk.url || '', markdown: '', complement: '', jira_done: true,
      state_by: 'Jira', state_at: null, jira: null, sessions: [], results: [],
    });
  }
  return { items, levels: nv, counts, before: avant.map((x) => x.key) };
}

module.exports = {
  ETATS, figes, changerEtat, appliquerGel, relier, lierSession, ajouterResultat, resultatParId, retirerResultat, oublier,
  blocPourAgent, avecFiges, vue, resultatSession, brief,
};
