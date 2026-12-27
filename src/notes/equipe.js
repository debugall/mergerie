'use strict';
/* CE QUI FAIT D'UN OUTIL PERSONNEL UN OUTIL D'ÉQUIPE — quatre petites choses, rangées ensemble parce qu'elles lisent
 * les mêmes données partagées :
 *
 *  - L'INVITATION. Une ligne à coller (`mergerie-equipe:<adresse du dépôt de données>`) que le champ de démarrage et
 *    Réglages → Données partagées reconnaissent, et le message qui la porte. Depuis un rapport de review, le message
 *    dit d'abord ce que la review a trouvé sur la merge request du collègue : on n'invite pas à « essayer un outil »,
 *    on montre un défaut dans son code. L'adresse part SANS identifiants : un jeton collé dans l'adresse du dépôt
 *    ne doit jamais se retrouver dans un message.
 *
 *  - LES NOUVELLES D'ÉQUIPE du brief : un collègue a repris ma session, y a répondu, a ajouté ou modifié une règle,
 *    a relu ma merge request. Calculées à la lecture, sans table : une date « vu » par ligne suffit
 *    (`local_state`). La première lecture ne dit rien — elle pose le point de départ, comme pour la forge.
 *
 *  - LE BILAN : ce que l'équipe a gagné et accumulé (défauts corrigés avant le merge, règles, connaissance des
 *    agents), et où ça attend — PAR DÉPÔT, JAMAIS PAR PERSONNE. Un compteur par personne ferait de l'outil un
 *    instrument de contrôle.
 *
 * Rien ici n'écrit dans le dépôt partagé. */

const db = require('../db');
const datasync = require('../data/datasync');
const store = require('../data/store');
const { auteurs } = require('../data/auteurs');
const { etat } = require('../data/localstate');
const identite = require('../core/identite');
const { t } = require('../core/i18n');
const fil = require('../session/fil');
const gainReview = require('../review/gain');

const PREFIXE = 'mergerie-equipe:';
const JOUR_MS = 24 * 3600 * 1000;
const GARDE_JOURS = 14;
const MAX_FICHIERS = 300;
const bas = (x) => String(x || '').trim().toLowerCase();

/* ---------- L'invitation ---------- */

/* L'adresse telle qu'on peut la donner : sans `utilisateur:jeton@` devant l'hôte. Une adresse ssh (`git@hôte:…`)
   ne porte pas de secret et reste telle quelle. */
function sansIdentifiants(url) {
  const s = String(url || '').trim();
  // Pas de schéma : `git@hôte:chemin` ou un chemin de ce poste — rien à retirer.
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return s;
  /* TOUT schéma (`https`, `ssh`, `git+ssh`…) : le mot de passe part toujours, la requête et le fragment aussi
     (un jeton s'y loge parfois : `?private_token=`). L'utilisateur part en http(s), où il EST un identifiant ; en
     ssh c'est le compte `git`, sans lequel l'adresse ne marche plus. Illisible : pas d'invitation du tout. */
  try {
    const u = new URL(s);
    u.password = '';
    if (/^https?:$/i.test(u.protocol)) u.username = '';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch { return ''; }
}

/** L'adresse que porte une ligne d'invitation, ou `null` si ce n'en est pas une. */
function adresseInvitee(texte) {
  const s = String(texte || '').trim();
  if (!s.toLowerCase().startsWith(PREFIXE)) return null;
  return s.slice(PREFIXE.length).trim() || null;
}

/** La ligne à coller et le message qui la porte ; `ligne: null` sans dépôt de données. */
function invitation(cfg) {
  const url = datasync.estConfigure() ? sansIdentifiants(cfg.data_repo_url) : '';
  if (!url) return { configured: false, ligne: null, texte: null };
  const ligne = PREFIXE + url;
  return { configured: true, ligne, texte: t('datasync.invite.texte', { ligne }) };
}

const SEV = ['blocker', 'major', 'minor', 'info'];

/* LE MESSAGE POUR L'AUTEUR D'UNE MERGE REQUEST : ce que la dernière review y a trouvé (trois constats ouverts au
   plus, les plus graves d'abord, sans ceux qu'on a rejetés), l'adresse du rapport si le dépôt de données a une page
   web, puis comment l'ouvrir chez soi. Rien n'est envoyé : l'écran le copie, c'est la personne qui l'envoie. */
function messageRapport(mrId, cfg) {
  const mr = db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.author, repo.project
    FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(Number(mrId));
  if (!mr) return null;
  const version = db.prepare("SELECT * FROM review_version WHERE mr_id = ? AND kind = 'review' ORDER BY version DESC LIMIT 1").get(mr.id);
  if (!version) return null;
  const rejetes = new Set(db.prepare('SELECT fingerprint FROM finding_rejection WHERE mr_id = ?').all(mr.id).map((r) => r.fingerprint));
  const ouverts = db.prepare(`SELECT fingerprint, file, line, severity, title FROM finding
    WHERE mr_id = ? AND version = ? AND status IN ('new', 'persistent')`).all(mr.id, version.version)
    .filter((f) => !rejetes.has(f.fingerprint))
    .sort((a, b) => SEV.indexOf(a.severity) - SEV.indexOf(b.severity));
  const compte = (s) => ouverts.filter((f) => f.severity === s).length;
  const note = version.note_value == null ? null : String(Math.round(version.note_value * 100) / 10).replace('.', ',');
  const lignes = [t('report.invite.tete', { iid: mr.iid, title: mr.title || '', project: mr.project })];
  const resume = [
    note == null ? '' : t('report.invite.note', { note }),
    compte('blocker') ? t('review.gain.blocker', { n: compte('blocker'), count: compte('blocker') }) : '',
    compte('major') ? t('review.gain.major', { n: compte('major'), count: compte('major') }) : '',
  ].filter(Boolean).join(', ');
  if (resume) lignes.push(resume);
  for (const f of ouverts.slice(0, 3)) {
    lignes.push(`- [${t(`sev.${f.severity}`)}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} — ` : ''}${f.title || ''}`);
  }
  if (ouverts.length > 3) lignes.push(t('report.invite.plus', { n: ouverts.length - 3, count: ouverts.length - 3 }));
  let lien = null;
  try { const chemin = store.cheminSur('review_version', version); lien = chemin ? datasync.lienFichier(chemin) : null; } catch { lien = null; }
  if (lien) lignes.push('', t('report.invite.lien', { url: lien }));
  const inv = invitation(cfg);
  lignes.push('', inv.ligne ? t('report.invite.rejoindre', { ligne: inv.ligne }) : t('report.invite.essayer'));
  return { texte: lignes.join('\n'), author: mr.author || '', findings: ouverts.length };
}

/* ---------- Les nouvelles d'équipe ---------- */

const VU = 'equipe-vu';
const lireInit = () => etat.lire('equipe', 'poste', 'init');

/* Les fichiers que la synchro a fait entrer depuis `depuis`, par table : `[{ table, row, at }]`. C'est l'ARRIVÉE
   qui date la nouvelle, sur mon horloge — pas la date écrite par le poste du collègue. */
function arrives(depuis, tables) {
  const out = [];
  let lus = 0;
  for (const { at, files } of datasync.hydratesDepuis(depuis)) {
    for (const relatif of files) {
      if (lus >= MAX_FICHIERS) return out;
      const table = store.tablePour(relatif);
      if (!tables.includes(table) || !/\.json$/.test(relatif)) continue;
      lus += 1;
      let doc = null;
      try { doc = store.lireDocument(table, relatif); } catch { doc = null; }
      if (!doc || !doc.uid) continue;
      const row = db.prepare(`SELECT * FROM ${table} WHERE uid = ?`).get(doc.uid);
      if (row) out.push({ table, row, at, relatif });
    }
  }
  return out;
}

/* Tout ce qu'il y a à dire, vu ou non. Une ligne par (objet, genre) ; `at` est la date de son dernier fait. */
function toutes({ noms = [], maintenant = new Date() } = {}) {
  const init = lireInit();
  if (!init) return [];
  const plancher = new Date(maintenant.getTime() - GARDE_JOURS * JOUR_MS).toISOString();
  const depuis = init > plancher ? init : plancher;
  const moi = identite.nom() || null;
  const items = [];

  /* MES SESSIONS : qui les a reprises, qui y a répondu. Le fil voyage avec la session ; l'auteur d'un message est
     celui qui a commité son fichier. */
  const uids = db.prepare('SELECT DISTINCT session_uid FROM session_message WHERE created_at > ?').all(depuis).map((r) => r.session_uid);
  if (uids.length) {
    const taches = db.prepare(`SELECT * FROM task WHERE uid IN (${uids.map(() => '?').join(',')})`).all(...uids);
    const proprio = auteurs('task', taches);
    const miennes = taches.filter((x) => { const a = proprio.get(x.id); return !a || a === moi; });
    const msgs = fil.messagesDe(miennes.map((x) => x.uid));
    for (const x of miennes) {
      const recus = (msgs.get(x.uid) || []).filter((m) => !m.mine && !m.ia && m.created_at > depuis);
      const poser = (genre, liste) => {
        if (!liste.length) return;
        items.push({
          cle: `${genre}:${x.uid}`, genre, at: liste[liste.length - 1].created_at, n: liste.length,
          qui: [...new Set(liste.map((m) => m.author).filter(Boolean))].join(', '),
          title: x.label || String(x.prompt || '').slice(0, 120), task_id: x.id, task_kind: x.kind || 'code',
          dates: liste.map((m) => m.created_at),
        });
      };
      poser('reprise', recus.filter((m) => m.kind === 'reprise'));
      poser('reponse', recus.filter((m) => ['message', 'accord'].includes(m.kind)));
    }
  }

  /* CE QUE LA SYNCHRO A APPORTÉ : une règle d'un collègue (elle change mes prochaines reviews), sa review de MA
     merge request. */
  if (datasync.estConfigure()) {
    const mesNoms = new Set((noms || []).map(bas).filter(Boolean));
    const vus = new Set();
    for (const { table, row, at, relatif } of arrives(depuis, ['review_rule', 'review_version'])) {
      const auteur = datasync.auteursDe([relatif]).get(relatif) || null;
      if (!auteur || auteur === moi) continue;
      if (table === 'review_rule') {
        const cle = `regle:${row.uid}`;
        if (vus.has(cle)) continue;
        vus.add(cle);
        items.push({
          cle, genre: row.created_at && row.created_at > depuis ? 'regle_ajoutee' : 'regle_modifiee', at, n: 1, qui: auteur,
          title: row.label || String(row.content || '').split('\n')[0].slice(0, 120), rule_id: row.id,
        });
      } else if (row.kind === 'review') {
        const mr = db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.author, mr.author_username, mr.status, repo.project
          FROM mr JOIN repo ON repo.id = mr.repo_id WHERE mr.id = ?`).get(row.mr_id);
        if (!mr || !(mesNoms.has(bas(mr.author_username)) || mesNoms.has(bas(mr.author)))) continue;
        const cle = `review:${mr.id}`;
        if (vus.has(cle)) continue;
        vus.add(cle);
        items.push({
          cle, genre: 'review', at, n: 1, qui: auteur, title: mr.title || '', mr_id: mr.id, iid: mr.iid, project: mr.project,
          status: mr.status, note: row.note_value == null ? null : Math.round(row.note_value * 100) / 10,
        });
      }
    }
  }
  return items.sort((a, b) => String(b.at).localeCompare(String(a.at)));
}

/* Celles que je n'ai pas vues. Pour les réponses, seules comptent celles arrivées après la dernière vue. La toute
   première lecture pose le point de départ et ne rend rien. */
function nouvelles(opts = {}) {
  if (!lireInit()) { etat.ecrire('equipe', 'poste', 'init', (opts.maintenant || new Date()).toISOString()); return []; }
  const vu = etat.carte(VU, 'at');
  const out = [];
  for (const x of toutes(opts)) {
    const borne = vu.get(x.cle) || '';
    if (x.at <= borne) continue;
    const { dates, ...reste } = x;
    out.push(dates ? { ...reste, n: dates.filter((d) => d > borne).length || 1 } : reste);
  }
  return out;
}

/* Vu : une ligne (`cle`) ou toutes. On retient la date du dernier fait de la ligne, pas l'heure du clic : un fait
   plus récent la fera revenir, quelle que soit l'horloge du collègue. */
function marquerVues({ cle = null, tout = false } = {}, opts = {}) {
  let n = 0;
  for (const x of toutes(opts)) {
    if (!tout && x.cle !== cle) continue;
    etat.ecrire(VU, x.cle, 'at', x.at);
    n += 1;
  }
  return n;
}

/* ---------- Le bilan ---------- */

function bilan({ jours = 7, staleDays = 5, maintenant = new Date() } = {}) {
  const j = Math.min(90, Math.max(1, Number(jours) || 7));
  const depuis = new Date(maintenant.getTime() - j * JOUR_MS).toISOString();
  const mois = new Date(maintenant.getTime() - 30 * JOUR_MS).toISOString();
  const gains = gainReview.recents(depuis, 500);
  const gain = { mrs: gains.length, blocker: gains.reduce((n, g) => n + g.blocker, 0), major: gains.reduce((n, g) => n + g.major, 0) };
  const c = (sql, ...a) => db.prepare(sql).get(...a).c;
  const regles = {
    total: c('SELECT COUNT(*) c FROM review_rule WHERE COALESCE(enabled, 1) = 1'),
    mois: c('SELECT COUNT(*) c FROM review_rule WHERE COALESCE(enabled, 1) = 1 AND created_at >= ?', mois),
  };
  let connaissances = 0;
  try { connaissances = c('SELECT COUNT(*) c FROM agent_knowledge'); } catch { connaissances = 0; }
  /* Les merge requests qui attendent une première relecture depuis plus de `staleDays` jours, par dépôt. */
  const seuil = Math.max(1, Number(staleDays) || 5);
  const limite = new Date(maintenant.getTime() - seuil * JOUR_MS).toISOString();
  const attente = db.prepare(`SELECT repo.project, COUNT(*) n, MIN(mr.gitlab_created_at) plus_vieille
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE COALESCE(mr.closed_seen, 0) = 0 AND mr.status = 'to_review' AND COALESCE(mr.is_draft, 0) = 0
      AND mr.gitlab_created_at IS NOT NULL AND mr.gitlab_created_at < ?
    GROUP BY repo.project ORDER BY n DESC, repo.project LIMIT 20`).all(limite)
    .map((r) => ({ project: r.project, n: r.n, days: Math.max(0, Math.floor((maintenant.getTime() - Date.parse(r.plus_vieille)) / JOUR_MS)) }));
  /* Les sessions qui ont bougé sur la période et dont la merge request n'est pas mergée, par dépôt. */
  const sessions = db.prepare(`SELECT repo.project, COUNT(DISTINCT task.id) n
    FROM task JOIN task_target tt ON tt.task_id = task.id JOIN repo ON repo.id = tt.repo_id
    WHERE task.kind = 'code' AND COALESCE(task.updated_at, task.created_at) >= ? AND COALESCE(tt.mr_merged, 0) = 0
    GROUP BY repo.project ORDER BY n DESC, repo.project LIMIT 20`).all(depuis);
  const out = { jours: j, depuis, stale_days: seuil, gain, regles, connaissances, attente, sessions, partage: datasync.estConfigure() };
  out.texte = texteBilan(out);
  return out;
}

/* Le même bilan en texte, à coller dans un compte rendu. */
function texteBilan(b) {
  const l = [t('stats.team.texte.titre', { n: b.jours, count: b.jours })];
  const quoi = [
    b.gain.blocker ? t('review.gain.blocker', { n: b.gain.blocker, count: b.gain.blocker }) : '',
    b.gain.major ? t('review.gain.major', { n: b.gain.major, count: b.gain.major }) : '',
  ].filter(Boolean).join(', ');
  l.push(`- ${quoi ? t('stats.team.gain', { what: quoi, n: b.gain.mrs, count: b.gain.mrs }) : t('stats.team.gain.zero')}`);
  l.push(`- ${t('stats.team.regles', { n: b.regles.total, count: b.regles.total })}${b.regles.mois ? ` ${t('stats.team.regles.mois', { n: b.regles.mois, count: b.regles.mois })}` : ''}`);
  if (b.connaissances) l.push(`- ${t('stats.team.connaissances', { n: b.connaissances, count: b.connaissances })}`);
  if (b.attente.length) {
    l.push(`- ${t('stats.team.attente', { days: b.stale_days })}`);
    for (const a of b.attente) l.push(`  - ${a.project} : ${t('stats.team.attente.ligne', { n: a.n, count: a.n, days: a.days })}`);
  }
  if (b.sessions.length) {
    l.push(`- ${t('stats.team.sessions')}`);
    for (const s of b.sessions) l.push(`  - ${s.project} : ${s.n}`);
  }
  return l.join('\n');
}

module.exports = { PREFIXE, sansIdentifiants, adresseInvitee, invitation, messageRapport, nouvelles, marquerVues, bilan };
