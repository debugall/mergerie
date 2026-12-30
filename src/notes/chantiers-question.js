'use strict';
/* DEMANDER À L'IA SUR DES ÉLÉMENTS D'UN CHANTIER.
 *
 * On pioche dans la page d'un chantier des MR, des tickets, des pages Confluence et des plans, et on pose une question
 * libre dessus (« ce diagramme de séquence est-il couvert par ce qui a été implémenté ? »). Ce module fait
 * deux choses, et rien d'autre :
 *
 * - VALIDER la sélection : ne passe que ce qui appartient au chantier (une MR de sa composition, un ticket de
 *   ses critères ou de sa photo, une page de sa liste) — l'écran ne choisit pas ce que le serveur lit ;
 * - ASSEMBLER le contexte, UNE fois, à la première passe : ce que Mergerie a déjà en base pour une MR (son
 *   rapport et son diff de la dernière review, sans appel à la forge), la description des tickets (un appel
 *   Jira par tranche de cent) et les pages (un appel chacune, cinq au plus). Chaque élément est daté et
 *   encadré comme une donnée non fiable. Le texte est figé dans `contexte-chantier.md` : un suivi, une reprise
 *   ou une réponse aux questions de l'IA ne relisent rien.
 */

const fs = require('node:fs');
const db = require('../db');
const { t } = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const chantiers = require('./chantiers');
const confluence = require('../integrations/confluence');
const jira = require('../integrations/jira');

const MAX_MR = 10;
const MAX_TICKETS = 50;
const MAX_PLANS = 3;
const MAX_PLAN = 30000;
const MAX_DIFF = 30000;
const MAX_RAPPORT = 12000;

const lireJson = (j, d) => { try { const v = JSON.parse(j || ''); return v == null ? d : v; } catch { return d; } };
const couper = (s, max) => {
  const x = String(s || '');
  return x.length > max ? `${x.slice(0, max)}\n\n${t('chantier.question.tronque', { n: x.length - max })}` : x;
};
const lireFichier = (p) => { try { return p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; } catch { return ''; } };
const jour = (d) => String(d || '').slice(0, 10) || '—';

function erreur(cle, params) {
  const e = new Error(t(cle, params));
  e.status = 400;
  return e;
}

/**
 * La sélection, réduite à ce qui appartient au chantier : `{ workspace_uid, mrs, tickets, pages, plans }`, ou `null`
 * si rien n'est pioché (une question « sur le chantier » sans élément : seules ses décisions la suivent).
 */
function normaliser(sel) {
  if (!sel || typeof sel !== 'object' || !sel.workspace_uid) return null;
  const w = chantiers.exiger(sel.workspace_uid);
  const res = chantiers.resoudre(w);
  const sortis = new Set(chantiers.ticketsSortisDe(w).map((x) => x.ticket_key));
  const cles = new Set([...w.criteria.epics, ...w.criteria.tickets, ...chantiers.ticketsDe(w.uid).map((x) => x.ticket_key)].filter((k) => !sortis.has(k)));
  const urls = new Set((w.confluence || []).map((p) => p.url));
  const uniq = (a) => [...new Set(Array.isArray(a) ? a : [])];
  const mrs = uniq(sel.mrs).map(Number).filter((id) => res.mr.has(id));
  const tickets = uniq(sel.tickets).map((k) => String(k || '').toUpperCase()).filter((k) => cles.has(k));
  const pages = uniq(sel.pages).map(String).filter((u) => urls.has(u));
  const plans = uniq(sel.plans).map(Number).filter((id) => res.plan.has(id));
  if (mrs.length > MAX_MR) throw erreur('err.chantier.question-trop', { quoi: 'MR', n: MAX_MR });
  if (tickets.length > MAX_TICKETS) throw erreur('err.chantier.question-trop', { quoi: 'tickets', n: MAX_TICKETS });
  if (pages.length > confluence.MAX_PAGES) throw erreur('err.chantier.question-trop', { quoi: 'pages', n: confluence.MAX_PAGES });
  if (plans.length > MAX_PLANS) throw erreur('err.chantier.question-trop', { quoi: 'plans', n: MAX_PLANS });
  if (!mrs.length && !tickets.length && !pages.length && !plans.length) return null;
  return { workspace_uid: w.uid, mrs, tickets, pages, plans };
}

/** Ce que coûtera la lecture, dit AVANT : Jira par tranche de cent tickets, Confluence par page. Les MR : rien. */
const cout = (sel) => ({
  jira: sel && sel.tickets.length ? Math.ceil(sel.tickets.length / 100) : 0,
  pages: sel ? sel.pages.length : 0,
});

/* Un plan d'ordonnancement, dans sa version COURANTE telle qu'elle est en base : aucun appel. C'est la sortie d'un
   agent — une donnée non fiable comme le reste. Lu en SQL : ce module ne dépend pas de `session/plan.js`. */
function blocPlan(id) {
  const p = db.prepare('SELECT id, label, epic_key, status FROM jira_plan WHERE id = ?').get(id);
  if (!p) return '';
  const v = db.prepare('SELECT version, md_path, created_at FROM jira_plan_version WHERE plan_id = ? ORDER BY version DESC LIMIT 1').get(p.id);
  const nom = p.label || p.epic_key || `#${p.id}`;
  const md = v ? lireFichier(v.md_path) : '';
  if (!md) return t('chantier.question.plan-sans-resultat', { label: nom });
  return nonFiable(t('chantier.question.label-plan', { label: nom, version: v.version, date: jour(v.created_at) }), couper(md, MAX_PLAN));
}

function blocMr(id) {
  const m = db.prepare(`SELECT mr.*, repo.project, repo.forge, rv.md_path rv_md, rv.diff_path rv_diff, rv.note_value, rv.updated_at rv_at
    FROM mr JOIN repo ON repo.id = mr.repo_id LEFT JOIN review rv ON rv.mr_id = mr.id WHERE mr.id = ?`).get(id);
  if (!m) return '';
  const etat = t(`chantier.question.etat-${m.merged_at ? 'mergee' : (m.closed_at || m.closed_seen) ? 'fermee' : 'ouverte'}`);
  const tete = `${m.project} !${m.iid} — ${m.title || ''}\n${t('chantier.question.mr-meta', {
    source: m.source_branch || '—', cible: m.target_branch || '—', etat,
    note: m.note_value != null ? `${Math.round(m.note_value * 100) / 10}/10` : '—',
  })}`;
  const rapport = lireFichier(m.rv_md);
  const diff = lireFichier(m.rv_diff);
  if (!rapport && !diff) return `${tete}\n${t('chantier.question.mr-sans-review')}`;
  return [
    tete,
    rapport ? nonFiable(t('chantier.question.label-rapport', { mr: `!${m.iid}`, date: jour(m.rv_at) }), couper(rapport, MAX_RAPPORT)) : '',
    diff ? nonFiable(t('chantier.question.label-diff', { mr: `!${m.iid}`, date: jour(m.rv_at) }), couper(diff, MAX_DIFF)) : '',
  ].filter(Boolean).join('\n\n');
}

/**
 * Le contexte, assemblé une fois. `lireTickets(cles)` et `lirePages(urls)` remplacent les vrais lecteurs
 * (démo, tests) ; un lecteur qui échoue ne fait pas échouer la question : l'élément est dit « non lu ».
 */
async function assembler(sel, { cfg, lireTickets = null, lirePages = null, onLog = () => {} } = {}) {
  const w = chantiers.exiger(sel.workspace_uid);
  const morceaux = [t('chantier.question.entete', { name: w.name, goal: w.goal || '—' })];

  if (sel.mrs.length) {
    morceaux.push(`## ${t('chantier.question.titre-mrs')}`);
    for (const id of sel.mrs) morceaux.push(blocMr(id));
  }

  if (sel.tickets.length) {
    morceaux.push(`## ${t('chantier.question.titre-tickets')}`);
    const photo = new Map(chantiers.ticketsDe(w.uid).map((x) => [x.ticket_key, x]));
    let lus = new Map();
    try {
      const lecteur = lireTickets || ((ks) => jira.issuesByKeys(cfg, ks));
      onLog(t('log.chantier.question-jira', { n: sel.tickets.length, count: sel.tickets.length }));
      lus = new Map((await lecteur(sel.tickets)).map((x) => [x.key, x]));
    } catch (e) {
      morceaux.push(t('chantier.question.jira-non-lu', { error: String(e.message || e).split('\n')[0] }));
    }
    for (const k of sel.tickets) {
      const x = lus.get(k);
      const ph = photo.get(k) || {};
      const resume = (x && x.summary) || ph.summary || '';
      const statut = (x && x.status) || ph.status || '—';
      const desc = x && x.descriptionMd ? x.descriptionMd : t('chantier.question.sans-description');
      morceaux.push(nonFiable(t('chantier.question.label-ticket', { key: k, date: jour(x ? new Date().toISOString() : ph.fetched_at) }),
        `${k} — ${resume}\n${t('chantier.question.ticket-statut', { statut })}\n\n${desc}`));
    }
  }

  if (sel.pages.length) {
    morceaux.push(`## ${t('chantier.question.titre-pages')}`);
    onLog(t('log.chantier.question-pages', { n: sel.pages.length, count: sel.pages.length }));
    const pages = lirePages ? await lirePages(sel.pages) : await confluence.lirePages(cfg, sel.pages);
    for (const p of pages) {
      if (p.error) morceaux.push(t('jira.spec.prompt.page-unread', { url: p.url, error: p.error }));
      else {
        morceaux.push(nonFiable(t('chantier.question.label-page', { title: p.title || p.url, date: jour(p.fetched_at) }),
          `${p.title ? `# ${p.title}\n\n` : ''}${p.markdown}`));
      }
    }
    // Un diagramme n'arrive que par son texte source : une image ou un draw.io ne se lit pas. L'IA doit le savoir.
    morceaux.push(t('chantier.question.diagrammes'));
  }
  if ((sel.plans || []).length) {
    morceaux.push(`## ${t('chantier.question.titre-plans')}`);
    for (const id of sel.plans) morceaux.push(blocPlan(id));
  }
  morceaux.push(t('chantier.question.consigne'));
  return morceaux.join('\n\n');
}

/** La sélection d'une question, telle qu'enregistrée (ou `null`). */
const selectionDe = (q) => (q && q.chantier_selection_json ? lireJson(q.chantier_selection_json, null) : null);

module.exports = { normaliser, cout, assembler, selectionDe, MAX_MR, MAX_TICKETS, MAX_PLANS };
