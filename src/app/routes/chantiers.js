'use strict';
/* Les chantiers (onglet Chantiers, `workspace.md`) : leur liste, leur page, leurs critères et rattachements,
   leur journal de décisions. La résolution — ce qu'un chantier contient — vit dans `notes/chantiers.js`,
   le journal dans `notes/chantiers-decisions.js` : ici, du HTTP seulement. */
const { app } = require('../app');
const { getConfig } = require('../../data/config');
const { t } = require('../../core/i18n');
const demoMode = require('../../demo/mode');
const demoJira = require('../../demo/jira');
const chantiers = require('../../notes/chantiers');
const decisions = require('../../notes/chantiers-decisions');
const { wrap, ticketUrl } = require('../http');

// Un ticket sans rien depuis 7 jours, une review sous 6/10 : les seuils des blocages d'un chantier.
const seuils = () => ({ staleDays: 7, seuilNote: 6 });

/* LA DÉMO NE LIT PAS JIRA : les enfants d'une epic viennent des tickets semés, comme Jira → Précisions. */
const sourceDemo = (uid) => {
  const tous = demoJira.tickets([], true).issues;
  /* Une epic semée pour un chantier de démo n'existe pas dans le faux Jira : on relit sa photo plutôt que
     de la vider au premier « Rafraîchir les tickets ». */
  const photo = (cle) => chantiers.ticketsDe(uid, { tous: true }).filter((r) => r.epic_key === cle)
    .map((r) => ({ key: r.ticket_key, summary: r.summary, status: r.status, statusCategory: r.status_category, assignee: r.assignee }));
  return {
    epicChildren: async (cle) => {
      const vus = tous.filter((i) => i.epic && i.epic.key === cle);
      return vus.length ? vus : photo(cle);
    },
    issuesByKeys: async (cles) => tous.filter((i) => cles.includes(i.key)),
  };
};
async function rafraichir(uid) {
  return chantiers.rafraichirTickets(uid, getConfig(), demoMode.isDemo() ? sourceDemo(uid) : null);
}

app.get('/api/workspaces', wrap((req, res) => {
  res.json(chantiers.resume(seuils()));
}));
/* L'index léger : « de quels chantiers actifs suis-je ? » pour les pastilles et les filtres. */
app.get('/api/workspaces/actifs', wrap((req, res) => {
  res.json(chantiers.lister({ statut: 'actif' }).map((w) => ({ uid: w.uid, name: w.name })));
}));
app.get('/api/workspaces/:uid', wrap((req, res) => {
  const p = chantiers.page(req.params.uid, seuils());
  // Le lien de chaque ticket vers Jira (la démo a son faux Jira) ; aucun appel, l'URL se compose.
  const cfg = getConfig();
  const lien = (cle) => (demoMode.isDemo() ? `https://jira.demo/browse/${encodeURIComponent(cle)}` : ticketUrl(cfg, cle));
  const ap = decisions.apercu(p.uid);
  res.json({
    ...p, tickets: p.tickets.map((tk) => ({ ...tk, url: lien(tk.ticket_key) })),
    tickets_sortis: p.tickets_sortis.map((tk) => ({ ...tk, url: lien(tk.ticket_key) })), decisions: decisions.lister(p.uid),
    apercu_session: { n: ap.n, epinglees: ap.epinglees, omises: ap.omises },   // l'infobulle de « Nouvelle session »
  });
}));

/* Sortir un ticket du chantier (un ticket d'epic qui ne le concerne pas), ou le remettre. Aucun appel à Jira. */
app.post('/api/workspaces/:uid/tickets/exclude', wrap((req, res) => res.json(chantiers.sortirTicket(req.params.uid, (req.body || {}).key))));
app.post('/api/workspaces/:uid/tickets/restore', wrap((req, res) => res.json(chantiers.remettreTicket(req.params.uid, (req.body || {}).key))));

/* Les pages Confluence du chantier : ajoutées par adresse (aucune lecture), retirées. La démo n'a pas de
   Confluence : toute adresse y est acceptée, comme pour un plan. */
app.post('/api/workspaces/:uid/pages', wrap((req, res) => {
  const b = req.body || {};
  res.json(chantiers.ajouterPage(req.params.uid, { url: b.url, title: b.title }, { verifierOrigine: !demoMode.isDemo() }));
}));
app.delete('/api/workspaces/:uid/pages', wrap((req, res) => {
  res.json(chantiers.retirerPage(req.params.uid, (req.body || {}).url || req.query.url));
}));

/* « Ce qui bloque » : accepter un blocage (il ne compte plus), ou le rétablir. */
app.post('/api/workspaces/:uid/blocages/accept', wrap((req, res) => {
  const { type, kind, id } = req.body || {};
  chantiers.accepterBlocage(req.params.uid, { type, kind, id }, seuils());
  res.json(chantiers.page(req.params.uid, seuils()));
}));
app.post('/api/workspaces/:uid/blocages/restore', wrap((req, res) => {
  chantiers.retablirBlocage(req.params.uid, (req.body || {}).cle);
  res.json({ ok: true });
}));

/* L'aperçu de la fenêtre de session : le texte exact que le chantier ajoutera, pour les dépôts choisis. */
app.get('/api/workspaces/:uid/apercu-session', wrap((req, res) => {
  const repoIds = String(req.query.repos || '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const ap = decisions.apercu(req.params.uid, { repoIds });
  res.json({ texte: ap.texte, n: ap.n, epinglees: ap.epinglees, omises: ap.omises });
}));

/* Créer : depuis zéro ou depuis une epic (le corps porte alors `criteria.epics`). Les tickets d'epic sont
   lus TOUT DE SUITE — c'est le seul moment où l'on sait qu'on les veut —, et un Jira injoignable ne fait
   pas échouer la création : la page le dira, et « Rafraîchir les tickets » réessaiera. */
app.post('/api/workspaces', wrap(async (req, res) => {
  const b = req.body || {};
  const w = chantiers.creer({ name: b.name, goal: b.goal, criteria: b.criteria });
  let lecture = null;
  if (w.criteria.epics.length || w.criteria.tickets.length) {
    try { lecture = await rafraichir(w.uid); } catch (e) { lecture = { erreur: e.message }; }
  }
  res.json({ ...chantiers.parUid(w.uid), lecture });
}));
app.put('/api/workspaces/:uid', wrap(async (req, res) => {
  const avant = chantiers.exiger(req.params.uid);
  const w = chantiers.modifier(req.params.uid, req.body || {});
  // Les epics ou tickets ont changé : on relit — c'est le moment où l'on sait qu'on en a besoin.
  const cles = (x) => JSON.stringify([x.criteria.epics, x.criteria.tickets]);
  let lecture = null;
  if (cles(avant) !== cles(w) && (w.criteria.epics.length || w.criteria.tickets.length)) {
    try { lecture = await rafraichir(w.uid); } catch (e) { lecture = { erreur: e.message }; }
  }
  res.json({ ...chantiers.parUid(w.uid), lecture });
}));
app.delete('/api/workspaces/:uid', wrap((req, res) => {
  res.json({ ok: chantiers.supprimer(req.params.uid) });
}));
// « Partager avec l'équipe » : `{ shared }`. Les décisions suivent ; une proposition non acceptée reste ici.
app.post('/api/workspaces/:uid/share', wrap((req, res) => {
  res.json(chantiers.partager(req.params.uid, !!(req.body && req.body.shared)));
}));
app.post('/api/workspaces/:uid/refresh-tickets', wrap(async (req, res) => {
  res.json(await rafraichir(req.params.uid));
}));

/* Rattacher / exclure / retirer : `{ kind, id, mode }` — `mode` absent = inclure ; DELETE retire le lien. */
app.post('/api/workspaces/:uid/links', wrap((req, res) => {
  const b = req.body || {};
  res.json(chantiers.rattacher(req.params.uid, { kind: b.kind, id: Number(b.id), mode: b.mode }));
}));
app.delete('/api/workspaces/:uid/links/:kind/:id', wrap((req, res) => {
  res.json(chantiers.detacher(req.params.uid, { kind: req.params.kind, id: Number(req.params.id) }));
}));

/* ---------- Le journal des décisions ---------- */
app.post('/api/workspaces/:uid/decisions', wrap((req, res) => {
  const b = req.body || {};
  res.json(decisions.ajouter(req.params.uid, { title: b.title, body: b.body, scope_repos: b.scope_repos }));
}));
app.put('/api/workspace-decisions/:uid', wrap((req, res) => {
  res.json(decisions.modifier(req.params.uid, req.body || {}));
}));
app.post('/api/workspace-decisions/:uid/replace', wrap((req, res) => {
  const b = req.body || {};
  res.json(decisions.remplacer(req.params.uid, { title: b.title, body: b.body, scope_repos: b.scope_repos }));
}));
app.post('/api/workspace-decisions/:uid/abandon', wrap((req, res) => {
  res.json(decisions.abandonner(req.params.uid));
}));
app.post('/api/workspace-decisions/:uid/pin', wrap((req, res) => {
  res.json(decisions.epingler(req.params.uid, !!(req.body || {}).pinned));
}));
app.post('/api/workspace-decisions/:uid/confirm', wrap((req, res) => {
  res.json(decisions.confirmer(req.params.uid));
}));
app.post('/api/workspace-decisions/:uid/accept', wrap((req, res) => {
  res.json(decisions.accepter(req.params.uid, req.body || {}));
}));
app.post('/api/workspace-decisions/:uid/refuse', wrap((req, res) => {
  res.json({ ok: decisions.refuser(req.params.uid) });
}));

/* « PAS D'ACCORD — RETENIR POURQUOI » sur un constat de review d'une MR de chantier : la raison devient une
   décision de chaque chantier actif de la MR, et les reviews suivantes la reçoivent. */
app.post('/api/workspaces/disagree-finding', wrap((req, res) => {
  const b = req.body || {};
  const raison = String(b.reason || '').trim();
  if (!raison) throw new Error(t('err.chantier.raison-requise'));
  const mrId = Number(b.mr_id);
  const ws = chantiers.indexActifs().de('mr', mrId);
  if (!ws.length) throw new Error(t('err.chantier.sans-chantier'));
  const titre = String(b.title || '').trim();
  const out = ws.map((w) => decisions.ajouter(w.uid, {
    title: t('chantier.decision.desaccord-titre', { title: titre.slice(0, 200) }),
    body: raison,
    source: 'review',
    source_ref: `${chantiers.refDe('mr', mrId) || mrId}#${String(b.fingerprint || '').slice(0, 80)}`,
    // La portée : CE constat (son empreinte) dans CE fichier — rien d'autre ne l'hérite.
    scope_fingerprint: b.fingerprint || null,
    scope_file: b.file || null,
    scope_repos: [String(chantiers.refDe('mr', mrId) || '').split('!')[0]].filter(Boolean),
  }));
  res.json({ ok: true, decisions: out });
}));
