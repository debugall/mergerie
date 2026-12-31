'use strict';
/* Notes, todos et rappels — les post-it du poste de travail.
 *
 * Ce module ne contient QUE de la logique et des requêtes : pas de route, pas de rendu.
 * Trois choses y méritent une explication, parce qu'elles ont été tranchées et ne doivent
 * pas se rediscuter à chaque relecture.
 *
 * 1. UN RAPPEL EST UNE PROPRIÉTÉ DE LA TODO, pas une entité. `due_at` est à la fois
 *    l'échéance affichée et l'instant du rappel. Une table `reminder` séparée aurait
 *    autorisé deux vérités (une échéance sans rappel, un rappel sans échéance) qu'il aurait
 *    fallu réconcilier à l'affichage — pour un besoin qui n'existe pas : on veut être
 *    prévenu QUAND c'est dû.
 *
 * 2. `reminded_at` EMPÊCHE LA RE-NOTIFICATION, et TOUT changement de `due_at` le remet à
 *    NULL — snooze compris. Sans ce reset, snoozer un rappel déjà notifié le rendrait
 *    définitivement muet : on repousserait à demain 9 h une alarme qui ne sonnerait plus.
 *
 * 3. LES FAITES NE SONT JAMAIS SUPPRIMÉES. Elles restent barrées 7 jours (on veut voir ce
 *    qu'on a fait cette semaine), puis `archived_at` les sort des listes par défaut. Une
 *    todo cochée par erreur reste donc récupérable, et le filtre « Archivées » garde
 *    l'historique complet.
 */

const db = require('../db');
const { slugLibre } = require('../core/ulid');
const store = require('../data/store');
// La MÊME définition de « citer » que le rendu des notes (cf. `citations`).
const NOTESRT = require('../../public/runtime/notes-runtime.js');
const { t } = require('../core/i18n');

const JOUR_MS = 24 * 60 * 60 * 1000;

/* Bornes. Une note de poste de travail n'est pas une base de connaissances : le titre tient
   sur une ligne de liste, la note d'une todo sur deux lignes de carte. La page est large
   (200 ko = un très long document) mais pas illimitée — le contenu vit en base et repart
   dans chaque autosauvegarde. */
const MAX_TITLE = 200;
const MAX_NOTE = 2000;
const MAX_PAGE = 200 * 1024;

const PRIORITES = ['high', 'normal', 'low'];
/* Les genres d'objet que le CŒUR sait ouvrir : une MR, un ticket, un dépôt, une branche
   (`<dépôt>:<branche>`), une vérification. La table ne les contraint plus (cf.
   `db/schema/18-plugins.js`) : un plugin déclare les siens (`ctx.ui.registerLinkKind`, par exemple
   le build de CI `<job>#<numéro>`, ou le conteneur `container` du plugin Docker) et la route les passe en `genresExtra` tant qu'il est actif. */
const LINK_KINDS = ['mr', 'ticket', 'repo', 'branch', 'verification'];
// Combien de temps une todo faite reste visible, barrée, avant de s'archiver.
const JOURS_AVANT_ARCHIVE = 7;

const nowIso = () => new Date().toISOString();

function erreur(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/* Un titre vide n'est pas une todo : c'est une ligne qu'on ne saura plus lire demain.
   On refuse plutôt que d'enregistrer un blanc — la capture rapide coûte deux secondes,
   la recommencer aussi. */
function lireTitre(v, msgVide) {
  const s = String(v == null ? '' : v).trim().slice(0, MAX_TITLE);
  if (!s) throw erreur(msgVide);
  return s;
}
const lireNote = (v) => {
  const s = String(v == null ? '' : v).trim().slice(0, MAX_NOTE);
  return s || null;
};
const lireContenu = (v) => String(v == null ? '' : v).slice(0, MAX_PAGE);

/* Une date d'échéance vient d'un `<input type="datetime-local">` : c'est une heure LOCALE
   sans fuseau (`2026-08-07T09:00`). `new Date()` l'interprète alors en local, ce qui est
   exactement ce qu'on veut — « demain 9 h » veut dire 9 h ici. On normalise en ISO pour
   que la comparaison SQL soit une comparaison de chaînes cohérente. */
function lireDate(v, msgInvalide) {
  if (v == null || v === '') return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw erreur(msgInvalide);
  return d.toISOString();
}

function lirePriorite(v, msgInvalide) {
  const s = String(v == null ? '' : v).trim() || 'normal';
  if (!PRIORITES.includes(s)) throw erreur(msgInvalide);
  return s;
}

/* Le lien est optionnel, mais il va par PAIRE : un `link_kind` sans `link_ref` donnerait une
   todo « liée à une MR » sans MR, donc un bouton qui ne mène nulle part. On efface les deux
   dès que l'un manque. */
function lireLien(kind, ref, msgInvalide, genresExtra = []) {
  const k = String(kind == null ? '' : kind).trim();
  const r = String(ref == null ? '' : ref).trim();
  if (!k && !r) return { link_kind: null, link_ref: null };
  if (!LINK_KINDS.includes(k) && !genresExtra.includes(k)) throw erreur(msgInvalide);
  if (!r) return { link_kind: null, link_ref: null };
  return { link_kind: k, link_ref: r.slice(0, MAX_TITLE) };
}

/* ---------------------------------------------------------------- pages ---- */

const PAGE_COLS = 'id, title, pinned, shared, parent_id, agent_key, by_agent, created_at, updated_at';

/* `from_agent` : L'ONGLET OÙ LA PAGE SE RANGE. Une sous-page suit sa page générale, quel que soit son auteur : la
   séparer la couperait de ce dont elle est le détail. La page qu'un agent a pour sortie compte aussi, même créée à la
   main : c'est lui qui la réécrit à chaque passage. */
const sortiesDAgents = () => new Set(db.prepare("SELECT output_ref FROM agent WHERE output_kind = 'note_page' AND output_ref IS NOT NULL")
  .all().map((r) => Number(r.output_ref)));
function avecOrigine(pages, toutes = null) {
  const sorties = sortiesDAgents();
  const lireOrigine = db.prepare('SELECT id, by_agent FROM note_page WHERE id = ?');
  const parId = new Map((toutes || []).map((p) => [p.id, p]));
  return pages.map((p) => {
    const racine = p.parent_id ? (parId.get(p.parent_id) || lireOrigine.get(p.parent_id) || p) : p;
    return { ...p, from_agent: Boolean(racine.by_agent) || sorties.has(racine.id) };
  });
}

/* La liste ne rend PAS le contenu : vingt pages de plusieurs dizaines de kilo-octets à
   chaque affichage de colonne, pour n'en lire qu'une. La recherche, elle, porte bien sur
   le contenu — c'est souvent le seul endroit où le mot cherché se trouve. */
function listerPages(q = '') {
  const s = String(q || '').trim();
  const ordre = 'ORDER BY pinned DESC, updated_at DESC';
  if (!s) {
    const toutes = db.prepare(`SELECT ${PAGE_COLS} FROM note_page ${ordre}`).all();
    return avecOrigine(toutes, toutes);
  }
  const like = `%${s.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
  const trouvees = db.prepare(`SELECT ${PAGE_COLS} FROM note_page
    WHERE title LIKE ? ESCAPE '\\' OR content LIKE ? ESCAPE '\\' ${ordre}`).all(like, like);
  /* UNE SOUS-PAGE TROUVÉE RAMÈNE SON PARENT, même si le parent ne correspond pas. Sans lui,
     la colonne montrerait un enfant orphelin, décalé sous rien — et le mot cherché se trouve
     souvent dans le détail, jamais dans le texte général qui l'annonce. Le parent ainsi
     ramené ne compte pas comme un résultat : il est le rayon, pas le livre. */
  const ids = new Set(trouvees.map((p) => p.id));
  const parents = [];
  for (const p of trouvees) {
    if (!p.parent_id || ids.has(p.parent_id)) continue;
    const pere = db.prepare(`SELECT ${PAGE_COLS} FROM note_page WHERE id = ?`).get(p.parent_id);
    if (pere && !ids.has(pere.id)) { ids.add(pere.id); parents.push({ ...pere, contexte: 1 }); }
  }
  return avecOrigine([...trouvees, ...parents]);
}

// Les sous-pages d'une page, dans l'ordre où on les lit : par titre, pas par date de frappe.
const sousPages = (id) => db.prepare(`SELECT ${PAGE_COLS} FROM note_page
  WHERE parent_id = ? ORDER BY title COLLATE NOCASE`).all(Number(id) || 0);

const lirePage = (id) => {
  const p = db.prepare('SELECT * FROM note_page WHERE id = ?').get(Number(id) || 0);
  return p && avecOrigine([p])[0];
};

/* Le parent d'une page, validé : il doit exister, et ne pas être lui-même une sous-page.
   UN SEUL NIVEAU — « le détail du détail » veut dire qu'il fallait une page de plus, pas un
   étage de plus, et une arborescence profonde ne se navigue pas dans une colonne étroite. */
function lireParent(v, { inconnue, tropProfond }) {
  if (v === null || v === undefined || v === '' || Number(v) === 0) return null;
  const pere = lirePage(v);
  if (!pere) throw erreur(inconnue, 404);
  if (pere.parent_id) throw erreur(tropProfond);
  return pere.id;
}

// `parAgent` est à part des champs : ceux-ci viennent tels quels de la requête, l'origine jamais.
function creerPage({ title, content, parent_id: parent, agent_key: cle } = {}, msgs, { parAgent = false } = {}) {
  const now = nowIso();
  const titre = lireTitre(title, msgs.titreVide);
  /* Le slug nomme le fichier de la page dans le dépôt partagé (`notes/deploiement-prod.md`) et
     est FIGÉ ICI : renommer la page ne déplace pas son fichier, donc son historique git reste
     celui de la même page. */
  const slug = slugLibre(titre, (x) => !!db.prepare('SELECT 1 FROM note_page WHERE slug = ?').get(x));
  /* PAR LE `store` : le fichier du dépôt de données est écrit dans la MÊME transaction que la
     ligne. Si l'écriture du fichier échoue, la base revient en arrière — « enregistré » ne peut
     jamais vouloir dire « enregistré ici seulement ». */
  const page = store.ecrire('note_page', () => db.prepare(
    `INSERT INTO note_page (title, content, pinned, parent_id, slug, agent_key, by_agent, created_at, updated_at)
     VALUES (?,?,0,?,?,?,?,?,?)`,
  ).run(titre, lireContenu(content), lireParent(parent, msgs), slug, String(cle || '').trim() || null, parAgent ? 1 : 0, now, now).lastInsertRowid);
  return lirePage(page.id);
}

/* Mise à jour PARTIELLE : l'autosauvegarde n'envoie que le contenu, le bouton épingler que
   `pinned`. Envoyer l'objet entier à chaque frappe obligerait le client à garder une copie
   fidèle du reste — et à l'écraser dès qu'elle serait périmée. */
function majPage(id, patch = {}, msgs, { parAgent = false } = {}) {
  const page = lirePage(id);
  if (!page) throw erreur(msgs.inconnue, 404);
  const champs = [];
  const vals = [];
  if (patch.title !== undefined) { champs.push('title = ?'); vals.push(lireTitre(patch.title, msgs.titreVide)); }
  if (patch.content !== undefined) { champs.push('content = ?'); vals.push(lireContenu(patch.content)); }
  if (patch.pinned !== undefined) { champs.push('pinned = ?'); vals.push(patch.pinned ? 1 : 0); }
  // Posée par l'agent qui range la page (jamais par l'écran) : une page d'avant la clé la reçoit au passage qui la retrouve.
  if (patch.agent_key !== undefined) { champs.push('agent_key = ?'); vals.push(String(patch.agent_key || '').trim() || null); }
  if (parAgent && !page.by_agent) champs.push('by_agent = 1');
  const partage = patch.shared === undefined ? null : (patch.shared ? 1 : 0);
  if (partage !== null) { champs.push('shared = ?'); vals.push(partage); }
  /* DÉPLACER une page sous une autre. Deux refus : se ranger sous soi-même, et ranger sous
     soi une page qui a déjà des enfants — les petits-enfants se retrouveraient au troisième
     étage, que le reste du code ne sait pas afficher. */
  if (patch.parent_id !== undefined) {
    const pere = lireParent(patch.parent_id, msgs);
    if (pere === page.id) throw erreur(msgs.soiMeme);
    if (pere && sousPages(page.id).length) throw erreur(msgs.tropProfond);
    champs.push('parent_id = ?'); vals.push(pere);
  }
  if (champs.length) {
    champs.push('updated_at = ?'); vals.push(nowIso());
    store.ecrire('note_page', () => {
      db.prepare(`UPDATE note_page SET ${champs.join(', ')} WHERE id = ?`).run(...vals, page.id);
      return page.id;
    });
  }
  return { ...lirePage(page.id), ...(partage === null ? {} : { entraine: propagerPartage(page, partage) }) };
}

/* AJOUTER À LA FIN D'UNE PAGE, côté serveur et d'un seul geste : lire la page à l'écran, y coller puis tout renvoyer
   écraserait ce qu'un collègue ou l'éditeur ouvert a écrit entre-temps. Trop long, on REFUSE plutôt que de laisser
   `lireContenu` couper la fin en silence — c'est justement ce qu'on vient d'ajouter qui disparaîtrait. */
function ajouterAPage(id, texte, msgs) {
  const page = lirePage(id);
  if (!page) throw erreur(msgs.inconnue, 404);
  const ajout = String(texte == null ? '' : texte).trim();
  if (!ajout) return page;
  const avant = String(page.content || '').replace(/\s+$/, '');
  const contenu = avant ? `${avant}\n\n---\n\n${ajout}\n` : `${ajout}\n`;
  if (contenu.length > MAX_PAGE) throw erreur(msgs.tropLongue);
  store.ecrire('note_page', () => {
    db.prepare('UPDATE note_page SET content = ?, updated_at = ? WHERE id = ?').run(contenu, nowIso(), page.id);
    return page.id;
  });
  return lirePage(page.id);
}

/* UNE SOUS-PAGE PARTAGÉE SANS SA MÈRE EST ORPHELINE. Le fichier d'une sous-page désigne sa
   parente par son slug ; chez le collègue, ce slug ne correspond à rien, l'hydratation refuse
   de poser une ligne amputée, et la page arrive… nulle part. On tient donc l'invariant dans les
   deux sens, plutôt que de le contrôler et de refuser :
   — partager le détail emporte le chapitre : sans lui, le détail ne veut rien dire ;
   — cesser de partager le chapitre retire le détail, sinon le dépôt garderait des sous-pages
     dont la mère a disparu, et le collègue verrait un enfant décalé sous rien.
   On rend ce qui a suivi, pour que l'écran le DISE : une case qui en coche une autre en
   silence est une case à laquelle on n'a pas envie de toucher. */
function propagerPartage(page, partage) {
  const suivis = [];
  if (partage && page.parent_id) {
    const mere = lirePage(page.parent_id);
    if (mere && !mere.shared) { poserPartage(mere.id, 1); suivis.push(mere.title); }
  }
  if (!partage && !page.parent_id) {
    for (const enfant of sousPages(page.id)) {
      if (!enfant.shared) continue;
      poserPartage(enfant.id, 0); suivis.push(enfant.title);
    }
  }
  return suivis;
}

const poserPartage = (id, v) => store.ecrire('note_page', () => {
  db.prepare('UPDATE note_page SET shared = ? WHERE id = ?').run(v, Number(id));
  return Number(id);
});

/* Supprimer une page EMPORTE ses sous-pages (cascade SQL). On rend leur nombre : c'est ce
   que la confirmation doit dire avant, et ce que le journal doit dire après — « supprimée »
   pour une page qui en emportait six est une phrase incomplète. */
function supprimerPage(id, { inconnue }) {
  const page = lirePage(id);
  if (!page) throw erreur(inconnue, 404);
  const petits = sousPages(page.id);
  /* Les sous-pages partent en cascade SQL — mais leurs FICHIERS, eux, ne se suppriment pas tout
     seuls. On les retire un par un AVANT le parent, sans quoi le dépôt garderait des pages que
     la base ne connaît plus, et la prochaine hydratation les ferait revenir. */
  for (const enfant of petits) store.supprimer('note_page', enfant.id);
  store.supprimer('note_page', page.id);
  return { ok: true, children: petits.length };
}

/* Nom de fichier d'export. Slugifié depuis le titre : un titre porte des espaces, des
   accents, parfois un `/` — et `Content-Disposition` n'est pas l'endroit où découvrir
   qu'un nom de page contenait une traversée de chemin. On retombe sur `note` quand il ne
   reste rien de lisible (un titre entièrement en emoji, par exemple). */
function slugifier(titre) {
  const s = String(titre || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')   // « migration » et non « migrátion »
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return s || 'note';
}

/* ---------------------------------------------------------------- todos ---- */

/* Tri : priorité d'abord, échéance ensuite. Une todo SANS échéance passe après celles qui
   en ont une à priorité égale (`due_at IS NULL` en dernier) — sinon les sans-date, plus
   nombreuses, repousseraient en bas de liste ce qui est dû aujourd'hui. */
const ORDRE_TODO = `ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
  CASE WHEN due_at IS NULL THEN 1 ELSE 0 END, due_at, id DESC`;

/* LA PRIORITÉ D'ABORD, L'ORDRE CHOISI ENSUITE. Deux questions différentes, et chacune garde
   sa réponse : la priorité dit ce qui presse, l'ordre manuel dit dans quel ordre je m'y prends
   à l'intérieur de ce qui presse. Les mélanger — trier tout à la main — laisserait une haute
   au fond de la liste ; l'inverse — tout automatique — empêchait de s'organiser.

   Conséquence à assumer : réordonner ne déplace une todo QUE dans son groupe de priorité. La
   sortir de son groupe demanderait de changer sa priorité, ce qui est un autre geste, et
   l'écran ne propose donc pas de l'y emmener.

   Une todo SANS position est neuve : elle se range en tête de SON groupe, là où on vient de la
   taper. L'échéance ne trie plus rien ici — elle reste affichée, et c'est elle qui pilote le
   brief et les rappels. */
const ORDRE_MANUEL = `ORDER BY CASE priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
  (position IS NULL) DESC, position, id DESC`;

/* Trois vues, et une seule règle à retenir : les archivées ne se mélangent JAMAIS aux
   autres. « open » et « done » sont des états de travail, « archived » est un tiroir.
   Seule « à faire » se réordonne : on n'arrange pas son tiroir. */
function listerTodos(statut = 'open') {
  const s = String(statut || 'open');
  if (s === 'archived') return db.prepare(`SELECT * FROM todo WHERE archived_at IS NOT NULL ${ORDRE_TODO}`).all();
  if (s === 'done') return db.prepare(`SELECT * FROM todo WHERE status = 'done' AND archived_at IS NULL ${ORDRE_TODO}`).all();
  if (s === 'all') return db.prepare(`SELECT * FROM todo WHERE archived_at IS NULL ${ORDRE_MANUEL}`).all();
  return db.prepare(`SELECT * FROM todo WHERE status = 'open' AND archived_at IS NULL ${ORDRE_MANUEL}`).all();
}

/* UNE TODO POSÉE PAR L'OUTIL, et refermée par lui. Idempotent : la même session qui repose une
   question ne crée pas une deuxième ligne — on rouvre celle qui existe (elle a pu être cochée à
   la main entre-temps). Priorité haute : une session arrêtée bloque une file et ne repartira
   pas toute seule.

   Elle reste une todo ORDINAIRE : on peut la cocher, l'éditer, la supprimer. L'outil ne
   reprend pas la main sur ce qu'on en a fait — il ne fait que la poser et la refermer. */
function todoAuto(kind, ref, titre, note) {
  const cle = String(ref);
  const now = nowIso();
  const existante = db.prepare('SELECT * FROM todo WHERE auto_kind = ? AND auto_ref = ? AND archived_at IS NULL')
    .get(kind, cle);
  if (existante) {
    return store.ecrire('todo', () => {
      db.prepare("UPDATE todo SET status = 'open', done_at = NULL, title = ?, note = ?, updated_at = ? WHERE id = ?")
        .run(lireTitre(titre, 'titre'), lireNote(note), now, existante.id);
      return existante.id;
    });
  }
  return store.ecrire('todo', () => db.prepare(`INSERT INTO todo
    (title, priority, status, note, due_at, created_at, updated_at, auto_kind, auto_ref)
    VALUES (?, 'high', 'open', ?, NULL, ?, ?, ?, ?)`)
    .run(lireTitre(titre, 'titre'), lireNote(note), now, now, kind, cle).lastInsertRowid);
}

/* La refermer : cochée, pas supprimée. Ce qu'on a fait de sa journée se relit dans « Faites » —
   une todo qui disparaît sans laisser de trace donne l'impression de n'avoir rien fait. */
function fermerTodoAuto(kind, ref) {
  const now = nowIso();
  /* Un UPDATE de MASSE : on relève d'abord qui il touche, pour pouvoir réécrire ces fichiers-là
     et eux seuls. Réexporter toutes les todos à chaque fermeture produirait un diff de bruit à
     chaque question d'agent. */
  const touchees = db.prepare(
    "SELECT id FROM todo WHERE auto_kind = ? AND auto_ref = ? AND status = 'open'",
  ).all(kind, String(ref));
  const n = db.prepare("UPDATE todo SET status = 'done', done_at = ?, updated_at = ? WHERE auto_kind = ? AND auto_ref = ? AND status = 'open'")
    .run(now, now, kind, String(ref)).changes;
  for (const r of touchees) store.rafraichir('todo', r.id);
  return n;
}

/* CINQ GENRES DE TODO AUTOMATIQUE NE SONT PLUS POSÉS (déc. 2026) : la question d'une session, d'une session hors
   dépôt ou d'une question libre, la chaîne de validation arrêtée, la vérification rouge partie sans toi. Chacune
   redisait une attente que l'application montre déjà (pastille de Dev IA, Supervision, « À faire », section
   « Vérifications en échec » du brief) — deux lignes pour la même session. Restent posées par l'outil : la
   restauration échouée (`restore_error`), visible nulle part ailleurs, et le ticket Jira surveillé (`jira_watch`),
   qu'on demande ticket par ticket.
   Celles qu'une version précédente a laissées OUVERTES ne seraient plus jamais refermées par personne : on les coche
   au démarrage. Cochées, pas supprimées, comme toute todo de l'outil ; sans effet dès le second démarrage. */
const TODOS_AUTO_RETIREES = ['session_question', 'local_question', 'ask_question', 'chaine_verif', 'verify_fail'];
function fermerTodosAutoRetirees() {
  const ouvertes = db.prepare(`SELECT DISTINCT auto_kind, auto_ref FROM todo
    WHERE status = 'open' AND auto_kind IN (${TODOS_AUTO_RETIREES.map(() => '?').join(',')})`).all(...TODOS_AUTO_RETIREES);
  return ouvertes.reduce((n, t) => n + fermerTodoAuto(t.auto_kind, t.auto_ref), 0);
}

/* ---------- B1 : une todo liée à une merge request se ferme avec elle ----------
   « Suivre !201 » restait en rappel échu des jours après le merge : on ouvrait Reviews pour
   vérifier, puis on revenait cocher. Quand la découverte voit une merge request mergée ou
   fermée, la todo qui LUI est liée (`link_kind = 'mr'`) se coche, avec la mention de ce qui
   l'a fermée. Rien n'est supprimé : la todo barrée reste sept jours comme les autres, et on
   peut la rouvrir. Distinct de `fermerTodoAuto`, qui ne concerne que les todos POSÉES par
   l'outil (`auto_kind`) — celle-ci a été écrite à la main, et c'est justement pour ça qu'on
   ne la supprime pas.

   Opt-in : coché par défaut (`todo_close_on_merge`), débrayable dans Réglages → Général. */
function fermerTodosDeMr(mrId, mention) {
  const now = nowIso();
  /* ON NE FERME QUE LES SIENNES. Une todo partagée est celle de quelqu'un : la cocher « faite »
     parce que SA merge request a fusionné chez moi la clôturerait chez tout le monde, y compris
     chez celui qui la suivait pour une autre raison. Les todos locales, elles, sont à moi. */
  const rows = db.prepare(`SELECT id, note FROM todo
    WHERE link_kind = 'mr' AND link_ref = ? AND status = 'open' AND (shared = 0 OR shared IS NULL)`)
    .all(String(mrId));
  const maj = db.prepare(`UPDATE todo SET status = 'done', done_at = ?, updated_at = ?, note = ?
    WHERE id = ?`);
  for (const todo of rows) {
    // La mention s'AJOUTE à la note : ce qui y était écrit reste, c'est le travail de quelqu'un.
    const note = [String(todo.note || '').trim(), mention].filter(Boolean).join('\n');
    store.ecrire('todo', () => { maj.run(now, now, note.slice(0, MAX_NOTE), todo.id); return todo.id; });
  }
  return rows.length;
}

/* Réordonner : l'écran envoie l'ordre COMPLET de ce qu'il affiche, on numérote 1..n. Envoyer
   « telle todo passe avant telle autre » obligerait à recalculer les voisines côté serveur et
   à gérer les égalités ; la liste entière est courte, non ambiguë, et rejouable telle quelle.
   Une todo inconnue ou archivée est ignorée plutôt que de faire échouer le tout. */
function reordonnerTodos(ids) {
  const liste = (Array.isArray(ids) ? ids : []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  const maj = db.prepare('UPDATE todo SET position = ? WHERE id = ? AND archived_at IS NULL');
  /* L'ordre est une donnée comme une autre : il part dans le dépôt. On réécrit les fichiers
     DANS la transaction, pour que la base ne puisse pas être en avance sur eux. */
  db.transaction((l) => {
    l.forEach((id, i) => maj.run(i + 1, id));
    for (const id of l) store.rafraichir('todo', id);
  })(liste);
  return liste.length;
}

const lireTodo = (id) => db.prepare('SELECT * FROM todo WHERE id = ?').get(Number(id) || 0);

function creerTodo(body = {}, msgs, genresExtra = []) {
  const now = nowIso();
  const lien = lireLien(body.link_kind, body.link_ref, msgs.lienInvalide, genresExtra);
  return store.ecrire('todo', () => db.prepare(`INSERT INTO todo
    (title, priority, status, note, link_kind, link_ref, due_at, shared, created_at, updated_at)
    VALUES (?,?,'open',?,?,?,?,?,?,?)`).run(
    lireTitre(body.title, msgs.titreVide),
    lirePriorite(body.priority, msgs.prioriteInvalide),
    lireNote(body.note),
    lien.link_kind, lien.link_ref,
    lireDate(body.due_at, msgs.dateInvalide),
    body.shared ? 1 : 0,            // décochée par défaut : une liste de todos est à soi
    now, now,
  ).lastInsertRowid);
}

/* Cocher/décocher, éditer, snoozer : une seule route, parce que ce sont les mêmes colonnes.
   Deux effets de bord non évidents, tous deux voulus :
     — passer à « fait » pose `done_at` (c'est lui qui fait courir les 7 jours) et
       décocher l'efface, sinon une todo rouverte s'archiverait toute seule ;
     — toucher `due_at` remet `reminded_at` à NULL : c'est ce qui fait qu'un snooze
       re-sonne (cf. l'en-tête du module). */
function majTodo(id, patch = {}, msgs, genresExtra = []) {
  const todo = lireTodo(id);
  if (!todo) throw erreur(msgs.inconnue, 404);
  const champs = [];
  const vals = [];
  const set = (col, val) => { champs.push(`${col} = ?`); vals.push(val); };

  if (patch.title !== undefined) set('title', lireTitre(patch.title, msgs.titreVide));
  if (patch.priority !== undefined) set('priority', lirePriorite(patch.priority, msgs.prioriteInvalide));
  /* PARTAGER CETTE TODO-LÀ. Une liste de todos est personnelle par nature — c'est déjà ce que
     disait `reminded_at`, local. Une todo d'équipe existe, mais c'est la case, pas le défaut ;
     et une todo AUTOMATIQUE ne part jamais, quoi qu'on coche (registre). */
  if (patch.shared !== undefined) set('shared', patch.shared ? 1 : 0);
  if (patch.note !== undefined) set('note', lireNote(patch.note));
  if (patch.link_kind !== undefined || patch.link_ref !== undefined) {
    const lien = lireLien(
      patch.link_kind === undefined ? todo.link_kind : patch.link_kind,
      patch.link_ref === undefined ? todo.link_ref : patch.link_ref,
      msgs.lienInvalide,
      genresExtra,
    );
    set('link_kind', lien.link_kind); set('link_ref', lien.link_ref);
  }
  if (patch.due_at !== undefined) {
    set('due_at', lireDate(patch.due_at, msgs.dateInvalide));
    set('reminded_at', null);      // toute nouvelle échéance re-sonne
  }
  if (patch.status !== undefined) {
    const st = String(patch.status);
    if (st !== 'open' && st !== 'done') throw erreur(msgs.statutInvalide);
    set('status', st);
    set('done_at', st === 'done' ? nowIso() : null);
    // Rouvrir une todo la sort du tiroir : sinon elle resterait invisible dans les listes.
    if (st === 'open') set('archived_at', null);
  }
  if (champs.length) {
    set('updated_at', nowIso());
    store.ecrire('todo', () => {
      db.prepare(`UPDATE todo SET ${champs.join(', ')} WHERE id = ?`).run(...vals, todo.id);
      return todo.id;
    });
  }
  return lireTodo(todo.id);
}

function supprimerTodo(id, { inconnue }) {
  const todo = lireTodo(id);
  if (!todo) throw erreur(inconnue, 404);
  store.supprimer('todo', todo.id);
  return { ok: true };
}

/* Les deux snoozes proposés, et pourquoi ceux-là. « +1 h » sert quand on est en train de
   faire autre chose ; « demain 9 h » quand la journée est finie. Un sélecteur de date
   complet existe déjà dans l'édition — les boutons sont là pour le cas où l'on ne veut
   justement pas ouvrir un formulaire. */
function calculerSnooze(mode, maintenant = new Date()) {
  if (mode === 'hour') return new Date(maintenant.getTime() + 3600 * 1000).toISOString();
  if (mode === 'tomorrow') {
    /* Prochain jour CALENDAIRE à 09:00 locale. On construit la date par ses composants
       plutôt qu'en ajoutant 24 h : un changement d'heure ferait sinon dériver le rendez-vous
       d'une heure, et « demain 9 h » veut dire 9 h au cadran. */
    const d = new Date(maintenant.getTime());
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    return d.toISOString();
  }
  return null;
}

/* ------------------------------------------------------------- rappels ---- */

/* Ce qui est dû et pas encore annoncé. `archived_at IS NULL` exclut le tiroir : une todo
   archivée avec une échéance passée n'a plus rien à réclamer. */
function rappelsDus(maintenant = new Date()) {
  return db.prepare(`SELECT * FROM todo
    WHERE status = 'open' AND archived_at IS NULL
      AND due_at IS NOT NULL AND due_at <= ? AND reminded_at IS NULL
    ORDER BY due_at`).all(maintenant.toISOString());
}

/* Le marquage est fait par le CLIENT, après affichage, et non au moment où le serveur
   répond. Marquer à la lecture perdrait le rappel quand la notification échoue (permission
   refusée, onglet fermé entre deux) : on aurait consommé l'unique occasion de prévenir. */
function marquerNotifie(id, { inconnue }) {
  const todo = lireTodo(id);
  if (!todo) throw erreur(inconnue, 404);
  db.prepare('UPDATE todo SET reminded_at = ? WHERE id = ?').run(nowIso(), todo.id);
  return lireTodo(todo.id);
}

/* ------------------------------------------------------------ archivage ---- */

function archiver(maintenant = new Date(), jours = JOURS_AVANT_ARCHIVE) {
  const limite = new Date(maintenant.getTime() - jours * JOUR_MS).toISOString();
  const cibles = db.prepare(`SELECT id FROM todo
    WHERE status = 'done' AND archived_at IS NULL AND done_at IS NOT NULL AND done_at < ?`).all(limite);
  const n = db.prepare(`UPDATE todo SET archived_at = ?
    WHERE status = 'done' AND archived_at IS NULL AND done_at IS NOT NULL AND done_at < ?`)
    .run(maintenant.toISOString(), limite).changes;
  // Archiver n'est pas supprimer : la todo reste dans le dépôt, son fichier dit simplement
  // qu'elle est rangée. On ne réécrit que les lignes touchées.
  for (const r of cibles) store.rafraichir('todo', r.id);
  return n;
}

/* Au démarrage puis une fois par jour — comme la rétention. `unref()` pour qu'un minuteur
   de ménage n'empêche jamais le processus de s'arrêter. */
function demarrerArchivage(onLog = () => {}) {
  const passe = () => {
    try {
      const n = archiver();
      if (n) onLog(t('log.notes.archived', { n, count: n, j: JOURS_AVANT_ARCHIVE }));
    } catch (e) { onLog(`archivage des todos : ${e.message}`); }
  };
  passe();
  const minuteur = setInterval(passe, JOUR_MS);
  if (minuteur.unref) minuteur.unref();
  return minuteur;
}

/* ------------------------------------------------------------- autolink ---- */

/* L'index dont le RENDU a besoin pour transformer `!214` en lien. Il est calculé côté
   serveur parce que lui seul sait quelles MR existent — et il est volontairement maigre
   (iid → dépôts), pas la liste des MR : c'est une table de résolution, pas des données.
   Un même iid peut exister sur plusieurs dépôts ; on rend donc TOUS les candidats et le
   client décide quoi en faire (lien direct ou recherche pré-remplie). */
// Au-delà, une merge request fermée n'est plus une référence qu'on écrit dans une note.
const JOURS_AUTOLINK = 180;

/* B4 — QUI CITE CECI. L'autolien est à sens unique : une note qui parle de `!217` mène à la
   merge request, et la merge request ignore qu'on a écrit trois paragraphes sur elle la
   semaine dernière. C'est pourtant le sens le plus utile des deux — devant un rapport de
   review, « on en avait parlé, où ? » est une question fréquente, et la réponse est une
   recherche plein texte qu'on refait à la main.

   DEUX ÉTAPES, et la seconde n'est pas un luxe : le `LIKE` est le FILTRE (il laisse SQLite
   écarter l'immense majorité des pages), la regex de l'autolien est la RÈGLE. Sans elle,
   `a!=217` et `PROJ-7200` compteraient comme des citations — et une liste de liens entrants
   qui contient des faux est pire que pas de liste, parce qu'on la vérifie à la main.

   La MÊME regex que le rendu, importée du même module : deux définitions de « citer »
   finiraient par désigner des ensembles différents, et l'écran dirait « 2 notes citent !217 »
   en menant à des pages où le lien n'est pas posé. */
const MAX_CITATIONS = 20;

function citations({ mr = null, ticket = null } = {}) {
  const aiguille = mr ? `!${Number(mr)}` : String(ticket || '').trim().toUpperCase();
  if (!aiguille || (mr && !Number.isFinite(Number(mr)))) return [];
  if (ticket && !/^[A-Z][A-Z0-9]+-\d+$/.test(aiguille)) return [];
  const motif = `%${aiguille.replace(/[%_]/g, '')}%`;
  const out = [];
  for (const p of db.prepare(`SELECT id, title, content, updated_at FROM note_page
    WHERE content LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?`).all(motif, MAX_CITATIONS * 3)) {
    const re = mr ? new RegExp(NOTESRT.MR_RE.source, 'g') : new RegExp(NOTESRT.TICKET_RE.source, 'g');
    let vraie = false; let m;
    while ((m = re.exec(p.content)) !== null) {
      const trouve = mr ? `!${m[2]}` : m[2];
      if (trouve === aiguille) { vraie = true; break; }
    }
    if (!vraie) continue;
    // L'EXTRAIT AUTOUR DE LA CITATION, pas le début de la page : ce qu'on veut savoir, c'est
    // ce qui a été dit DE cet objet — le titre de la page ne le dit presque jamais.
    const i = p.content.indexOf(aiguille);
    /* Coupé sur des MOTS, pas sur des caractères : « t être prévenue dès la revue » se lit
       comme une coquille de l'outil, là où « …doit être prévenue… » se lit comme un extrait. */
    const brut = p.content.slice(Math.max(0, i - 70), i + 110).replace(/\s+/g, ' ');
    const gauche = i > 70 ? brut.replace(/^\S*\s/, '…') : brut;
    const extrait = (i + 110 < p.content.length ? gauche.replace(/\s\S*$/, ' …') : gauche).trim();
    out.push({ id: p.id, title: p.title, excerpt: extrait, updated_at: p.updated_at });
    if (out.length >= MAX_CITATIONS) break;
  }
  return out;
}

function indexAutolink({ maintenant = Date.now() } = {}) {
  const mrs = {};
  /* BORNÉ, et il faut qu'il le soit : sans clause, la requête sérialisait la table `mr`
     ENTIÈRE à chaque ouverture de l'onglet — celui sur lequel l'application atterrit chaque
     matin — pour résoudre trois `!214` dans une note. Sur une instance qui tourne depuis des
     années avec vingt dépôts, cela fait des milliers de lignes recopiées dans le navigateur ;
     et la rétention ne borne pas la table (elle ne purge que jobs et journaux, et `0` vaut
     « sans limite »).
     Ce qu'on garde : tout ce qui est encore OUVERT, plus ce qui a bougé dans les six derniers
     mois. Une merge request fermée il y a deux ans reste écrite en clair dans la note plutôt
     que liée — un lien de moins, jamais un lien faux. */
  const depuis = new Date(maintenant - JOURS_AUTOLINK * JOUR_MS).toISOString();
  const rows = db.prepare(`SELECT m.id, m.iid, r.project FROM mr m
    JOIN repo r ON r.id = m.repo_id
    WHERE COALESCE(m.closed_seen, 0) = 0 OR COALESCE(m.updated_at, '') >= ?
    ORDER BY m.iid, m.id`).all(depuis);
  for (const r of rows) {
    (mrs[r.iid] = mrs[r.iid] || []).push({ id: r.id, project: r.project });
  }
  return mrs;
}

module.exports = {
  sousPages,
  reordonnerTodos, todoAuto, fermerTodoAuto, fermerTodosAutoRetirees, fermerTodosDeMr,
  MAX_TITLE, MAX_NOTE, MAX_PAGE, PRIORITES, LINK_KINDS, JOURS_AVANT_ARCHIVE, JOURS_AUTOLINK,
  listerPages, lirePage, creerPage, majPage, ajouterAPage, supprimerPage, slugifier,
  listerTodos, lireTodo, creerTodo, majTodo, supprimerTodo, calculerSnooze,
  rappelsDus, marquerNotifie, archiver, demarrerArchivage, indexAutolink, citations,
};
