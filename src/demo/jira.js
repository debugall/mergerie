'use strict';
/* Données Jira FICTIVES du mode démo (npm run demo) : tickets « affectés », détail +
   commentaires. Séquence FIXE (pas de Date/random) pour rester déterministe. */
const { L } = require('./langue');

/* Les textes suivent la langue de l'écran, donc le jeu se construit À L'APPEL ; ce qu'une transition a posé
   (`applyTransition`) vit à part, dans `ETATS`, et se repose sur le ticket à chaque lecture. */
const ETATS = new Map();   // clé -> { status, statusCategory }
const avecEtat = (i) => (ETATS.has(i.key) ? { ...i, ...ETATS.get(i.key) } : i);

const ouverts = () => [
  {
    key: 'PROJ-1421', summary: L('Le panier perd les articles après reconnexion', 'The cart loses its items after logging back in'), type: 'Bug', typeIcon: '',
    team: { v: 'eq-tunnel', l: L('Équipe Tunnel de commande', 'Checkout team') },
    sprints: [{ v: '42', l: 'Sprint 42', d: '2026-07-20T08:00:00.000Z', etat: 'future' }],
    epic: { key: 'PROJ-1100', summary: L('Fiabiliser le tunnel de commande', 'Make the checkout flow reliable'), color: 'purple' },
    status: 'En cours', statusCategory: 'indeterminate', priority: L('Haute', 'High'),
    assignee: { accountId: 'me-001', name: L('Toi (démo)', 'You (demo)'), email: 'toi@demo', avatar: '' },
    reporter: { name: 'Support N2', email: 'support@demo', avatar: '' },
    project: 'PROJ — Boutique en ligne', labels: [L('panier', 'cart'), L('régression', 'regression')],
    created: '2026-07-18T09:12:00.000+0000', updated: '2026-07-24T16:40:00.000+0000',
    duedate: '2026-07-30', components: ['api', 'web'], fixVersions: ['2.4.0'],
    descriptionMd: L("## Contexte\nAprès une reconnexion, le panier est **vidé** alors qu'il devrait être restauré.\n\n### Étapes\n1. Ajouter 3 articles\n2. Se déconnecter puis se reconnecter\n3. Le panier est vide\n\n> Attendu : le panier persiste (cookie + table `cart`).", "## Context\nAfter logging back in, the cart is **emptied** when it should be restored.\n\n### Steps\n1. Add 3 items\n2. Log out, then log back in\n3. The cart is empty\n\n> Expected: the cart persists (cookie + `cart` table)."),
    attachments: [
      { id: '90001', filename: 'capture-panier-vide.png', size: 184320, mimeType: 'image/png', created: '2026-07-19T08:05:00.000+0000', author: 'Support N2' },
      { id: '90002', filename: 'logs-session.txt', size: 5120, mimeType: 'text/plain', created: '2026-07-19T08:06:00.000+0000', author: 'Support N2' },
    ],
    /* Les liens du ticket : c'est par eux qu'on voit ce qui BLOQUE la correction, et le décor
       en montre les trois formes — un lien entrant, un lien sortant, une sous-tâche. */
    related: [
      { key: 'PROJ-1390', relation: L('est bloqué par', 'is blocked by'), direction: 'inward' },
      { key: 'PROJ-1375', relation: L('duplique', 'duplicates'), direction: 'outward' },
      { key: 'PROJ-1402', relation: L('Sous-tâche', 'Sub-task'), direction: 'subtask' },
    ],
    comments: [
      { author: 'Support N2', created: '2026-07-19T08:00:00.000+0000', bodyMd: L('Reproduit sur la préprod, uniquement quand la session dépasse 30 min.', 'Reproduced on pre-production, only when the session lasts more than 30 min.') },
      { author: L('Toi (démo)', 'You (demo)'), created: '2026-07-24T16:40:00.000+0000', bodyMd: L("Le TTL du cookie de panier est plus court que la session. Voici la capture du problème :\n\n![capture-panier-vide.png](/api/jira/attachment/90001)\n\nFix en cours sur la branche `fix/PROJ-1421`.", "The cart cookie's TTL is shorter than the session. Here is a screenshot of the problem:\n\n![capture-panier-vide.png](/api/jira/attachment/90001)\n\nFix in progress on branch `fix/PROJ-1421`.") },
    ],
  },
  {
    key: 'PROJ-1408', summary: L('Ajouter le paiement en 3× sans frais', 'Add interest-free payment in 3 instalments'), type: 'Story', typeIcon: '',
    team: { v: 'eq-paiement', l: L('Équipe Paiement', 'Payment team') },
    sprints: [{ v: '42', l: 'Sprint 42', d: '2026-07-20T08:00:00.000Z', etat: 'future' }],
    epic: { key: 'PROJ-1100', summary: L('Fiabiliser le tunnel de commande', 'Make the checkout flow reliable'), color: 'purple' },
    /* « En revue » : c'est l'état qui fait remonter ses merge requests en tête de la file —
       la QA attend, et la carte le dit. Le décor doit montrer ce croisement. */
    status: 'En revue', statusCategory: 'indeterminate', priority: L('Moyenne', 'Medium'),
    assignee: { accountId: 'me-001', name: L('Toi (démo)', 'You (demo)'), email: 'toi@demo', avatar: '' },
    reporter: { name: 'Product Owner', email: 'po@demo', avatar: '' },
    project: 'PROJ — Boutique en ligne', labels: [L('paiement', 'payment')],
    created: '2026-07-10T10:00:00.000+0000', updated: '2026-07-22T11:20:00.000+0000',
    duedate: '', components: ['api'], fixVersions: ['2.5.0'],
    descriptionMd: L("En tant que **client**, je veux payer en **3× sans frais** pour les commandes > 100 €.\n\n- Intégrer le partenaire de paiement\n- Afficher l'échéancier avant validation", "As a **customer**, I want to pay in **3 interest-free instalments** for orders > €100.\n\n- Integrate the payment partner\n- Show the payment schedule before validation"),
    related: [{ key: 'PROJ-1421', relation: L('est lié à', 'relates to'), direction: 'outward' }],
    comments: [
      { author: 'Product Owner', created: '2026-07-22T11:20:00.000+0000', bodyMd: L('Priorité confirmée pour le sprint prochain.', 'Priority confirmed for the next sprint.') },
      /* Le commentaire « #tech » : repris dans le contexte de review, lui seul (Réglages → Jira). Il
         nomme les dépôts touchés (`&&dépôt`) et écrit la demande (`&&> …`) : « Faire coder l'IA » prépare la
         session sans qu'on choisisse ni tape rien. */
      { author: 'Alex Martin', created: '2026-07-23T09:10:00.000+0000', bodyMd: L("#tech L'échéancier se calcule côté `&&api-core` (endpoint `/installments/quote`), jamais dans le front `&&webapp-front` qui ne fait que l'afficher ; arrondi au centime sur la DERNIÈRE échéance ; le partenaire refuse les paniers > 3 000 €.\n\n&&> Ajouter le paiement en 3× sans frais au-delà de 100 € :\n&&> - l'endpoint `/installments/quote` côté api-core, arrondi sur la dernière échéance ;\n&&> - l'échéancier affiché avant validation du panier.", "#tech The schedule is computed in `&&api-core` (endpoint `/installments/quote`), never in the `&&webapp-front` front end, which only displays it; rounded to the cent on the LAST instalment; the partner refuses carts > €3,000.\n\n&&> Add interest-free payment in 3 instalments above €100:\n&&> - the `/installments/quote` endpoint in api-core, rounded on the last instalment;\n&&> - the schedule shown before the cart is validated.") },
    ],
  },
  {
    key: 'PROJ-1390', summary: L('Migrer les logs vers le nouveau format JSON', 'Migrate the logs to the new JSON format'), type: L('Tâche', 'Task'), typeIcon: '',
    team: { v: 'eq-plateforme', l: L('Équipe Plateforme', 'Platform team') },
    sprints: [{ v: '43', l: 'Sprint 43', d: '2026-07-06T08:00:00.000Z', etat: 'active' }],
    epic: { key: 'PROJ-1050', summary: L('Observabilité : logs et métriques', 'Observability: logs and metrics'), color: 'blue' },
    status: 'En revue', statusCategory: 'indeterminate', priority: L('Basse', 'Low'),
    assignee: { accountId: 'usr-002', name: 'Alex Martin', email: 'alex@demo', avatar: '' },
    reporter: { name: L('Toi (démo)', 'You (demo)'), email: 'toi@demo', avatar: '' },
    project: 'PROJ — Plateforme', labels: [L('observabilité', 'observability'), L('dette-technique', 'tech-debt')],
    created: '2026-07-02T14:00:00.000+0000', updated: '2026-07-20T09:00:00.000+0000',
    duedate: '', components: [], fixVersions: [],
    descriptionMd: L('Uniformiser tous les logs applicatifs au format JSON structuré (clé `level`, `msg`, `ts`).', 'Bring every application log to the structured JSON format (keys `level`, `msg`, `ts`).'),
    comments: [],
  },
  {
    key: 'PROJ-1402', summary: L('Ajouter les gabarits d’événement au journal structuré', 'Add the event templates to the structured log'), type: L('Tâche', 'Task'), typeIcon: '',
    sprints: [{ v: '43', l: 'Sprint 43', d: '2026-07-06T08:00:00.000Z', etat: 'active' }],
    epic: { key: 'PROJ-1050', summary: L('Observabilité : logs et métriques', 'Observability: logs and metrics'), color: 'blue' },
    status: 'À faire', statusCategory: 'new', priority: L('Moyenne', 'Medium'),
    assignee: { accountId: 'me-001', name: L('Toi (démo)', 'You (demo)'), email: 'toi@demo', avatar: '' },
    reporter: { name: 'Alex Martin', email: 'alex@demo', avatar: '' },
    project: 'PROJ — Plateforme', labels: [L('observabilité', 'observability')],
    created: '2026-07-18T09:00:00.000+0000', updated: '2026-07-24T16:10:00.000+0000',
    duedate: '', components: [], fixVersions: [],
    /* Une description dont la source Jira est un TABLEAU portant des blocs de code : c'est la
       mise en page courante d'un ticket technique — une étiquette, un gabarit à copier.
       Aplati en cellules, le JSON se retrouvait sur une seule ligne, indentations écrasées et
       incopiable ; ces tableaux sont désormais dépliés (voir `renderTable` dans src/jira.js),
       et c'est ce rendu-là que la démo montre. */
    descriptionMd: L("Ajouter les gabarits suivants dans l'émetteur d'événements.", 'Add the following templates to the event emitter.') + "\n\ncommande_expediee\n\n```json\n{\n    \"source\": \"orders-service\",\n    \"event\": { \"code\": \"COMMANDE_EXPEDIEE\", \"version\": 3 },\n    \"channels\": [\n        { \"media\": \"EMAIL\", \"to\": \"{{EMAIL}}\" }\n    ],\n    \"data\": { \"commande\": \"STRING\", \"prenom\": \"STRING\" }\n}\n```\n\n---\n\ncommande_annulee\n\n```json\n{\n    \"source\": \"orders-service\",\n    \"event\": { \"code\": \"COMMANDE_ANNULEE\", \"version\": 1 },\n    \"channels\": [\n        { \"media\": \"EMAIL\", \"to\": \"{{EMAIL}}\" }\n    ]\n}\n```",
    comments: [],
  },
].map(avecEtat);

const done = () => [
  {
    key: 'PROJ-1375', summary: L('Corriger le tri des commandes par date', 'Fix the sorting of orders by date'), type: 'Bug', typeIcon: '',
    status: 'Terminé', statusCategory: 'done', priority: L('Moyenne', 'Medium'),
    assignee: { accountId: 'usr-003', name: 'Sam Durand', email: 'sam@demo', avatar: '' },
    reporter: { name: 'QA', email: 'qa@demo', avatar: '' },
    project: 'PROJ — Boutique en ligne', labels: [L('commandes', 'orders')],
    created: '2026-06-20T09:00:00.000+0000', updated: '2026-07-01T15:30:00.000+0000',
    duedate: '', components: ['web'], fixVersions: ['2.3.1'],
    descriptionMd: L('Le tri par date utilisait le format texte au lieu de la date réelle.', 'Sorting by date used the text format instead of the actual date.'),
    comments: [{ author: 'QA', created: '2026-07-01T15:30:00.000+0000', bodyMd: L('Vérifié, tri correct. Je ferme.', 'Checked, the sorting is right. Closing.') }],
  },
].map(avecEtat);
const tousLesTickets = () => [...ouverts(), ...done()];

const meta = (i) => {
  const { descriptionMd, comments, attachments, related, ...m } = i; // la liste ne porte pas ces 4-là
  // L'epic porte SA propre URL, comme en réel : c'est ce qui le rend cliquable.
  const epic = m.epic ? { ...m.epic, url: `https://jira.demo/browse/${m.epic.key}` } : null;
  // Même forme qu'en réel : la CLÉ du projet à part, c'est elle qui sert de valeur de filtre.
  const projectKey = String(m.project || '').split(' ')[0];
  return { ...m, epic, projectKey, url: `https://jira.demo/browse/${i.key}` };
};

const moi = () => ({ accountId: 'me-001', name: L('Toi (démo)', 'You (demo)'), email: 'toi@demo', avatar: '' });
const personnes = () => [
  moi(),
  { accountId: 'usr-002', name: 'Alex Martin', email: 'alex@demo', avatar: '' },
  { accountId: 'usr-003', name: 'Sam Durand', email: 'sam@demo', avatar: '' },
];

/* Statuts du workflow de démo, par projet. Deux d'entre eux ne sont portés par AUCUN ticket
   semé — c'est tout l'intérêt : ils prouvent que la liste vient du workflow et pas seulement
   des tickets affichés. */
const STATUTS_PROJET = {
  PROJ: [
    { name: 'À faire', cat: 'new' },
    { name: 'En cours', cat: 'indeterminate' },
    { name: 'En revue', cat: 'indeterminate' },
    { name: 'Bloqué', cat: 'indeterminate' },
    { name: 'En attente de recette', cat: 'indeterminate' },
    { name: 'Terminé', cat: 'done' },
  ],
};
function projectStatuses(cles) {
  const par = new Map();
  for (const c of (cles && cles.length ? cles : Object.keys(STATUTS_PROJET))) {
    for (const st of (STATUTS_PROJET[c] || [])) if (!par.has(st.name)) par.set(st.name, { ...st });
  }
  return [...par.values()];
}

// Filtre par assigné : « moi » + les collègues (démo).
function assignees() { return { me: moi(), people: personnes() }; }

// Tickets des personnes cochées (accountIds) ; vide → mes tickets.
function tickets(accountIds, includeDone, projects = [], sprints = [], hideStatuses = []) {
  // Vide = aucune contrainte d'assigné (même règle qu'en réel), pas « mes tickets ».
  const set = (accountIds && accountIds.length) ? new Set(accountIds) : null;
  const tous = includeDone ? tousLesTickets() : ouverts();
  let list = set ? tous.filter((i) => i.assignee && set.has(i.assignee.accountId)) : tous;
  // Même règle qu'en réel : les projets choisis filtrent la requête, pas son résultat.
  if (projects && projects.length) {
    const cles = new Set(projects);
    list = list.filter((i) => cles.has(String(i.project || '').split(' ')[0]));
  }
  if (sprints && sprints.length) {
    const ids = new Set(sprints.map(String));
    list = list.filter((i) => (i.sprints || []).some((sp) => ids.has(String(sp.v))));
  }
  if (hideStatuses && hideStatuses.length) {
    const caches = new Set(hideStatuses);
    list = list.filter((i) => !caches.has(i.status));
  }
  return { issues: list.map(meta), total: list.length };
}

// Transitions (changements d'état) proposées en démo.
const DEMO_TRANSITIONS = [
  { id: '11', name: 'À faire', to: { name: 'À faire', statusCategory: 'new' } },
  { id: '21', name: 'En cours', to: { name: 'En cours', statusCategory: 'indeterminate' } },
  { id: '31', name: 'En revue', to: { name: 'En revue', statusCategory: 'indeterminate' } },
  { id: '41', name: 'Terminé', to: { name: 'Terminé', statusCategory: 'done' } },
];

/* Les tickets liés du détail : la relation est écrite dans le décor, le RESTE (résumé, statut,
   type) est relu sur le ticket cible — comme le fait Jira. Un lien vers un ticket inconnu du
   décor disparaît plutôt que d'afficher une ligne vide. */
function relatedDe(found) {
  return (found.related || []).map((l) => {
    const cible = tousLesTickets().find((i) => i.key === l.key);
    if (!cible) return null;
    return {
      key: cible.key, relation: l.relation, direction: l.direction,
      summary: cible.summary, status: cible.status, statusCategory: cible.statusCategory,
      type: cible.type, typeIcon: cible.typeIcon || '', priority: cible.priority,
      url: issueUrl(cible.key),
    };
  }).filter(Boolean);
}

function issue(key) {
  const found = tousLesTickets().find((i) => i.key === key) || ouverts()[0];
  return { ...meta(found), descriptionMd: found.descriptionMd, comments: found.comments, attachments: found.attachments || [], transitions: DEMO_TRANSITIONS, related: relatedDe(found) };
}

/* Appliquer une transition en démo : on modifie l'état EN MÉMOIRE. Sans ça, changer le statut
   d'un ticket ne tenait pas — la liste se rechargeait sur l'ancien état, et le compteur du menu
   ne bougeait jamais. Une démo qui accepte une action sans la refléter enseigne le contraire de
   ce que fait l'outil. L'effet dure le temps du processus, ce qui suffit à une démonstration. */
function applyTransition(key, transitionId) {
  const cible = DEMO_TRANSITIONS.find((tr) => String(tr.id) === String(transitionId));
  const found = tousLesTickets().find((i) => i.key === key);
  if (!cible || !found) return { ok: false };
  ETATS.set(found.key, { status: cible.to.name, statusCategory: cible.to.statusCategory });
  return { ok: true, status: cible.to.name };
}

// Contenu FICTIF d'une pièce jointe (démo) : le vrai viendrait de Jira via le proxy. Pour une
// image, on renvoie une SVG placeholder → l'aperçu inline s'affiche vraiment en démo.
function attachmentFile(id) {
  const meta = tousLesTickets().flatMap((i) => i.attachments || []).find((a) => String(a.id) === String(id));
  if (meta && /^image\//.test(meta.mimeType || '')) {
    const name = String(meta.filename || 'image').replace(/[<>&]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="100%" height="100%" fill="#cfe0f2"/><text x="50%" y="46%" font-family="sans-serif" font-size="18" fill="#3a5a80" text-anchor="middle">${name}</text><text x="50%" y="60%" font-family="sans-serif" font-size="13" fill="#6a86a8" text-anchor="middle">${L('(aperçu démo)', '(demo preview)')}</text></svg>`;
    return { filename: meta.filename, mimeType: 'image/svg+xml', buffer: Buffer.from(svg) };
  }
  return { filename: (meta && meta.filename) || `piece-jointe-demo-${id}.txt`, mimeType: 'text/plain', buffer: Buffer.from(L('(démo) contenu factice — en réel, le fichier est récupéré depuis Jira avec le token.', '(demo) placeholder content — for real, the file is fetched from Jira with the token.')) };
}

/* Compteur du menu en démo : les tickets qui me sont affectés ET en cours. Calculé sur le
   jeu fictif plutôt qu'écrit en dur, pour qu'il reste juste si on retouche les tickets. */
function inProgressMine() {
  return ouverts().filter((i) => i.statusCategory === 'indeterminate'
    && i.assignee && i.assignee.accountId === 'me-001').length;
}

/* Jira → Stats : les tickets de démo dans la FORME BRUTE de Jira (`{ key, fields }`), filtrés
   comme `tickets()` plus les filtres de champ de l'écran — les comptes eux-mêmes sont ceux du
   cœur (`integrations/jirastats.statsDe`), la démo ne recompte pas à sa façon. */
function statsIssues(c = {}, filtres = {}, plage = {}) {
  const { issues: brutes } = tickets(c.accountIds, c.includeDone, c.projects, c.sprints, c.hideStatuses);
  // La plage de mouvement : créé ou mis à jour dedans (jours entiers).
  const jour = (iso) => String(iso || '').slice(0, 10);
  const dedans = (iso) => (!plage.depuis || jour(iso) >= plage.depuis) && (!plage.jusqua || jour(iso) <= plage.jusqua);
  const issues = brutes.filter((m) => dedans(m.updated) || dedans(m.created));
  const ok = (vals, siennes) => !(vals || []).length || siennes.some((v) => vals.includes(v));
  const f = filtres || {};
  const gardes = issues.filter((m) => ok(f.type, [m.type]) && ok(f.priority, [m.priority])
    && ok(f.labels, m.labels || []) && ok(f.components, m.components || []) && ok(f.fixVersions, m.fixVersions || [])
    && ok(f.epic, m.epic ? [m.epic.key] : []) && ok(f.reporter, m.reporter ? [m.reporter.name] : []) && ok(f.team, m.team ? [m.team.v] : [])
    && ok(f.assignee, m.assignee ? [m.assignee.name] : []));
  const tous = tousLesTickets();
  const brutDe = (k) => { const x = tous.find((i) => i.key === k); return x ? { key: x.key, fields: { issuetype: { name: x.type } } } : null; };
  return gardes.map((m) => {
    const i = tous.find((x) => x.key === m.key);
    const liens = (i.related || []).map((l) => ({ ...l, autre: brutDe(l.key) })).filter((l) => l.autre);
    return {
      key: i.key,
      fields: {
        summary: i.summary,
        issuetype: { name: i.type },
        status: { name: i.status, statusCategory: { key: i.statusCategory } },
        assignee: i.assignee ? { accountId: i.assignee.accountId, displayName: i.assignee.name } : null,
        project: { key: String(i.project || '').split(' ')[0] },
        issuelinks: liens.filter((l) => l.direction !== 'subtask').map((l) => (l.direction === 'inward' ? { inwardIssue: l.autre } : { outwardIssue: l.autre })),
        subtasks: liens.filter((l) => l.direction === 'subtask').map((l) => l.autre),
      },
    };
  });
}

/* L'HISTORIQUE des transitions (`changelog`), pour le délai entre deux statuts : fixe, comme le reste.
   Le bug 1375 a mis neuf jours de « En cours » à « Terminé » ; 1421 est reparti en cours sans être
   terminé ; 1408 et 1390 sont en revue. */
const transition = (created, de, vers) => ({ created, items: [{ field: 'status', fromString: de, toString: vers }] });
const HISTORIQUES = {
  'PROJ-1375': [transition('2026-06-22T09:00:00.000+0000', 'À faire', 'En cours'), transition('2026-06-28T17:30:00.000+0000', 'En cours', 'En revue'), transition('2026-07-01T15:30:00.000+0000', 'En revue', 'Terminé')],
  'PROJ-1421': [transition('2026-07-19T09:00:00.000+0000', 'À faire', 'En cours')],
  'PROJ-1408': [transition('2026-07-10T09:00:00.000+0000', 'À faire', 'En cours'), transition('2026-07-22T11:00:00.000+0000', 'En cours', 'En revue')],
  'PROJ-1390': [transition('2026-07-02T09:00:00.000+0000', 'À faire', 'En cours'), transition('2026-07-15T11:00:00.000+0000', 'En cours', 'En revue')],
};
/* Les tickets ARRIVÉS dans `vers` (dans la plage, si elle est posée), avec leur historique — ce
   que la vraie requête `status CHANGED TO … DURING …` + `expand=changelog` rend. */
function delaiIssues(c = {}, filtres = {}, plage = {}, vers = '') {
  const jour = (iso) => String(iso || '').slice(0, 10);
  const dedans = (iso) => (!plage.depuis || jour(iso) >= plage.depuis) && (!plage.jusqua || jour(iso) <= plage.jusqua);
  const bas = (s) => String(s || '').trim().toLowerCase();
  return statsIssues({ ...c, includeDone: true, hideStatuses: [] }, filtres, {})
    .map((i) => ({ ...i, changelog: { histories: HISTORIQUES[i.key] || [] } }))
    .filter((i) => i.changelog.histories.some((h) => h.items.some((it) => bas(it.toString) === bas(vers)) && dedans(h.created)));
}

/* LE CATALOGUE DES FILTRES, comme le rendrait Jira : ce que portent les tickets du décor, PLUS ce
   qu'aucun ne porte — un sprint clos, un composant, une version, un label, une priorité —, pour que la
   démo montre ce que le vrai catalogue apporte : des valeurs cochables que l'échantillon ignorait. */
function catalogue(cles = []) {
  const tous = tousLesTickets().map(meta).filter((m) => !cles.length || cles.includes(m.projectKey));
  const nommes = (vals) => [...new Set(vals.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((v) => ({ v, l: v }));
  const sprints = new Map();
  for (const m of tous) for (const s of m.sprints || []) sprints.set(s.v, s);
  sprints.set('40', { v: '40', l: 'Sprint 40', d: '2026-06-22T08:00:00.000Z', etat: 'closed' });
  const epics = new Map(tous.filter((m) => m.epic).map((m) => [m.epic.key, { v: m.epic.key, l: `${m.epic.key} — ${m.epic.summary}` }]));
  return {
    project: [...new Map(tousLesTickets().map(meta).map((m) => [m.projectKey, { v: m.projectKey, l: m.project || m.projectKey }])).values()],
    priority: nommes([L('Bloquante', 'Blocker'), L('Haute', 'High'), L('Moyenne', 'Medium'), L('Basse', 'Low'), ...tous.map((m) => m.priority)]),
    labels: nommes([L('dette-technique', 'tech-debt'), ...tous.flatMap((m) => m.labels || [])]),
    type: nommes(['Epic', ...tous.map((m) => m.type)]),
    components: nommes(['mobile', ...tous.flatMap((m) => m.components || [])]),
    fixVersions: nommes(['2.5.0', ...tous.flatMap((m) => m.fixVersions || [])]),
    sprint: [...sprints.values()],
    epic: [...epics.values()],
  };
}

const issueUrl = (key) => `https://jira.demo/browse/${key}`;

module.exports = { assignees, catalogue, tickets, statsIssues, delaiIssues, issue, attachmentFile, inProgressMine, applyTransition, issueUrl, projectStatuses };
