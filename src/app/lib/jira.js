'use strict';
/* Ce que plusieurs écrans demandent à Jira : le champ sprint, les statuts par projet, les tickets surveillés et leur timer, le badge du menu, ce qui est engagé sur un ticket, et prévenir Jira d’une MR.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const db = require('../../db');
const { etat: etatLocal, pref: prefLocale } = require('../../data/localstate');
const configModule = require('../../data/config');
const { getConfig, updateConfig } = configModule;
const i18n = require('../../core/i18n');
const { t } = i18n;
const jira = require('../../integrations/jira');
const catalogue = require('../../integrations/jiracatalogue');
const notify = require('../../core/notify');
const notes = require('../../notes/notes');
const demoMode = require('../../demo/mode');
const demoJira = require('../../demo/jira');
const tasks = require('../../agent/tasks');
const { dernieresVerificationsParMr } = require('./verifications');

// Tickets assignés aux personnes cochées (`assignees` = accountIds séparés par des virgules ;
// vide = mes tickets). Filtre statut fait côté client.
/* Statuts par projet, mémorisés : un workflow ne change pas d'une minute à l'autre, et le
   filtre les redemanderait à chaque chargement de l'onglet. Vidé à l'enregistrement de la
   configuration, l'instance visée pouvant changer. */
const statutsParProjet = new Map();
/* Les personnes du filtre « Assignés », mémorisées trente minutes par sélection de projets : le
   balayage lit jusqu'à dix pages Jira, et l'onglet le redemanderait à chaque ouverture — qui a été
   actif sur six mois ne change pas d'une demi-heure à l'autre. Vidé à l'enregistrement de la
   configuration, comme les statuts. */
const assignesMemo = new Map();
const TTL_ASSIGNES_MS = 30 * 60 * 1000;
async function personnesAssignables(cfg, projects) {
  const cle = [...new Set(projects || [])].sort().join(',');
  const memo = assignesMemo.get(cle);
  if (memo && Date.now() - memo.at < TTL_ASSIGNES_MS) return memo.val;
  const val = await jira.listAssignees(cfg, { projects });
  assignesMemo.set(cle, { at: Date.now(), val });
  return val;
}
const oublierAssignes = () => assignesMemo.clear();
/* LE CATALOGUE DES FILTRES (Jira → Stats) : ce que Jira déclare — projets, priorités, labels, et par
   projet ses types, composants, versions, sprints et epics. Chaque morceau est mémorisé trente minutes,
   à part : ajouter un projet au filtre ne relit que lui. Un morceau qui échoue rend une liste vide et
   n'est PAS mémorisé — on retentera au prochain chargement. Vidé avec les assignés. */
const catalogueMemo = new Map();
async function morceau(cle, lire) {
  const m = catalogueMemo.get(cle);
  if (m && Date.now() - m.at < TTL_ASSIGNES_MS) return m.val;
  try {
    const val = await lire();
    catalogueMemo.set(cle, { at: Date.now(), val });
    return val;
  } catch { return []; }
}
const PARTS_CATALOGUE = ['project', 'priority', 'labels', 'epic', 'type', 'components', 'fixVersions', 'sprint'];
/* `parts` : les morceaux voulus (tous par défaut) — « Mes tickets » ne demande que sprints et projets. */
async function catalogueDe(cfg, cles, parts = PARTS_CATALOGUE) {
  const veut = new Set(parts.filter((x) => PARTS_CATALOGUE.includes(x)));
  const projetsVus = [...new Set((cles || []).map(String).filter(Boolean))].slice(0, 10);
  const union = (listes, tri = true) => {
    const par = new Map();
    for (const l of listes) for (const x of l || []) if (!par.has(x.v)) par.set(x.v, x);
    const out = [...par.values()];
    return tri ? out.sort((a, b) => a.l.localeCompare(b.l, undefined, { numeric: true })) : out;
  };
  const out = {};
  if (veut.has('project')) out.project = await morceau('projets', () => catalogue.projets(cfg));
  if (veut.has('priority')) out.priority = await morceau('priorites', () => catalogue.priorites(cfg));
  if (veut.has('labels')) out.labels = await morceau('labels', () => catalogue.labels(cfg));
  if (veut.has('epic')) out.epic = projetsVus.length ? await morceau(`epics:${[...projetsVus].sort().join(',')}`, () => catalogue.epics(cfg, projetsVus)) : [];
  const metas = []; const sprints = [];
  const veutMeta = ['type', 'components', 'fixVersions'].some((c) => veut.has(c));
  for (const p of projetsVus) {
    if (veutMeta) metas.push(await morceau(`meta:${p}`, () => catalogue.metaProjet(cfg, p)));
    if (veut.has('sprint')) sprints.push(await morceau(`sprints:${p}`, () => catalogue.sprintsProjet(cfg, p)));
  }
  for (const champ of ['type', 'components', 'fixVersions']) if (veut.has(champ)) out[champ] = union(metas.map((m) => (m && m[champ]) || []));
  if (veut.has('sprint')) out.sprint = union(sprints, false);
  return out;
}
const oublierCatalogue = () => catalogueMemo.clear();
/* Les statuts du workflow de plusieurs projets, dédoublonnés par nom, dans l'ordre où Jira les
   donne. Un projet inaccessible ne prive pas des statuts des autres, et l'échec n'est PAS
   mémorisé : une panne passagère aurait vidé le filtre jusqu'au redémarrage. */
async function statutsDesProjets(cfg, cles) {
  const par = new Map();
  for (const cle of [...new Set((cles || []).map(String).filter(Boolean))].slice(0, 20)) {
    if (!statutsParProjet.has(cle)) {
      try { statutsParProjet.set(cle, await jira.projectStatuses(cfg, cle)); }
      catch { /* on retentera au prochain chargement */ }
    }
    for (const st of statutsParProjet.get(cle) || []) if (!par.has(st.name)) par.set(st.name, st);
  }
  return [...par.values()];
}
/* Identifiants des champs « sprint » et « équipe », résolus en UN appel puis mémorisés : ils ne
   changent pas en cours de route, et les redemander à chaque chargement coûterait un appel Jira
   pour rien. Remis à zéro à l'enregistrement de la configuration (l'instance visée peut changer). */
let champSprint = null;   // null = pas encore cherché ; '' = cherché, absent
let champTeam = null;     // idem, pour le champ « équipe » — trouvé dans le MÊME appel /field
async function chercherChamps(cfg) {
  if (champSprint !== null) return;
  try {
    const tous = await jira.allFields(cfg);
    const sprint = jira.detectSprintField(tous); const team = jira.detectTeamField(tous);
    champSprint = sprint ? sprint.id : ''; champTeam = team ? team.id : '';
  } catch {
    /* Droits manquants ou panne : on s'en passe cette fois, sans casser l'onglet — mais sans le
       mémoriser, sinon une coupure de quelques secondes cachait le filtre Sprints jusqu'au
       prochain enregistrement des réglages. */
  }
}
async function sprintFieldId(cfg) { await chercherChamps(cfg); return champSprint || ''; }
async function teamFieldId(cfg) { await chercherChamps(cfg); return champTeam || ''; }
/* ---------- Tickets Jira surveillés ----------------------------------------
   Surveiller un ticket = mémoriser son état, et être prévenu quand il change. On stocke le
   DERNIER état connu au moment de l'ajout : sans ça, la première vérification comparerait
   à du vide et notifierait un changement qui n'a pas eu lieu.

   Une erreur (ticket supprimé, droits perdus, Jira injoignable) est rangée sur la ligne
   concernée et affichée ; elle n'interrompt jamais la vérification des autres. */

/* `checked_at` et `error` ont quitté la table : QUAND CE POSTE a regardé, et l'erreur réseau
   qu'il a rencontrée, ne disent rien à un collègue — chez lui, la réponse de Jira sera
   différente et son horloge aussi. Ce qu'on surveille est d'équipe ; le fait de l'avoir
   regardé est de poste. On les recolle donc à la lecture, en DEUX requêtes et non une par
   ligne : cette liste se redessine souvent. */
function watchRows() {
  const vus = etatLocal.carte('jira_watch', 'checked_at');
  const erreurs = etatLocal.carte('jira_watch', 'error');
  return db.prepare('SELECT * FROM jira_watch ORDER BY key').all().map((r) => ({
    ...r, checked_at: vus.get(r.key) || null, error: erreurs.get(r.key) || null,
  }));
}
const marquerVu = (key, erreur = null) => {
  etatLocal.ecrire('jira_watch', key, 'checked_at', new Date().toISOString());
  etatLocal.ecrire('jira_watch', key, 'error', erreur);
};
// Compteur du menu, en cache : le client l'interroge souvent, Jira ne doit pas l'être autant.
let jiraBadge = { inProgress: 0, at: null, error: null };
/* La note tient sur une ligne ou deux : c'est un rappel, pas un journal. On la borne plutôt
   que de laisser une colonne libre s'étaler dans une liste où chaque ticket doit rester lisible. */
const MAX_NOTE_WATCH = 500;
const lireNote = (v) => String(v == null ? '' : v).trim().slice(0, MAX_NOTE_WATCH);
/* Vérifie tous les tickets surveillés et notifie les changements d'état.
   Appelée par le timer ET par le bouton « Vérifier maintenant » — même code, donc ce que
   le bouton montre est exactement ce que le timer fait. */
/* Une seule vérification à la fois, TOUS APPELANTS CONFONDUS (timer, bouton « Vérifier
   maintenant », double clic). Deux passages simultanés liraient le même ancien état et
   notifieraient deux fois le même changement — exactement ce qu'on ne veut pas. Les appels
   concurrents partagent donc le résultat de celle qui tourne déjà. */
let checkEnCours = null;
function checkJiraWatch() {
  if (!checkEnCours) checkEnCours = faireCheckJiraWatch().finally(() => { checkEnCours = null; });
  return checkEnCours;
}
async function faireCheckJiraWatch() {
  const rows = watchRows();
  const now = new Date().toISOString();
  const resultat = { checked: rows.length, changed: 0, errors: 0 };
  if (!rows.length) return resultat;

  let etats = [];
  try {
    etats = demoMode.isDemo()
      ? rows.map((r) => { const d = demoJira.issue(r.key); return d && { key: r.key, summary: d.summary, status: d.status, statusCategory: d.statusCategory }; }).filter(Boolean)
      : await jira.statusOfKeys(getConfig(), rows.map((r) => r.key));
  } catch (e) {
    // Jira injoignable : on marque toutes les lignes, sans rien perdre de l'état connu.
    for (const r of rows) marquerVu(r.key, String(e.message).slice(0, 300));
    resultat.errors = rows.length;
    return resultat;
  }

  const parCle = new Map(etats.map((i) => [i.key, i]));
  const majSql = db.prepare(`UPDATE jira_watch SET summary = ?, status = ?, status_category = ?,
                             changed_at = ? WHERE key = ?`);
  const inchangeSql = db.prepare('UPDATE jira_watch SET summary = ? WHERE key = ?');
  const maj = (summary, statut, categorie, quand, cle) => { majSql.run(summary, statut, categorie, quand, cle); marquerVu(cle); };
  const inchange = (summary, cle) => { inchangeSql.run(summary, cle); marquerVu(cle); };
  const absent = (cle, erreur) => marquerVu(cle, erreur);
  for (const r of rows) {
    const cur = parCle.get(r.key);
    if (!cur) { absent(r.key, t('err.jira.watch-unreachable')); resultat.errors += 1; continue; }
    if ((cur.status || '') !== (r.status || '')) {
      maj(cur.summary || '', cur.status || '', cur.statusCategory || '', now, r.key);
      resultat.changed += 1;
      /* On ne notifie QUE si un état précédent était connu. Sans état de référence il n'y a pas
         de changement à annoncer, seulement une première observation — la signaler ferait sonner
         l'outil pour rien. Le nouvel état devient la référence : tant qu'il ne rebouge pas, plus
         aucune notification, quel que soit le nombre de vérifications. */
      if (r.status) {
        notify.push('jira_status', { key: r.key, summary: cur.summary || '', from: r.status, to: cur.status || '' });
        /* UN PIPELINE À DÉCLENCHEUR « TICKET » part quand le ticket entre dans le statut qu'il vise. Jamais
           bloquant : la surveillance ne casse pas pour un pipeline. */
        try { require('../../jobs/pipeline').declencheurs.ticketChange({ key: r.key, summary: cur.summary || '' }, { statut: cur.status || '' }); }
        catch { /* le déclencheur écrit son refus dans son propre journal */ }
        /* B5 — LA TODO QUI SURVIT À LA NOTIFICATION. Une notification bureau se ferme avec
           l'onglet ; une todo reste sous les yeux, dans Notes et dans le brief — c'est
           exactement ce que fait déjà une session arrêtée sur une question. Le MOTIF de
           surveillance devient la note : c'est lui qui dit quoi faire, trois semaines après
           l'avoir écrit. Opt-in, ticket par ticket. */
        if (r.todo_on_change) {
          try {
            notes.todoAuto('jira_watch', r.key,
              t('todo.jira-watch.title', { key: r.key, from: r.status, to: cur.status || '' }),
              [r.note || '', cur.summary || ''].filter(Boolean).join('\n'));
          } catch { /* best-effort : la surveillance ne doit pas casser pour une todo */ }
        }
      }
    } else {
      inchange(cur.summary || r.summary || '', r.key);
    }
  }
  return resultat;
}
/* ---------- « Dans Mergerie » : ce qui est déjà engagé sur un ticket ----------
   « Où en est PROJ-1408 ? » se répondait en ouvrant le ticket (rien), puis Reviews, puis en
   cherchant « 1408 », puis en revenant à Jira. Tout est en base : les merge requests portent
   la clé (relevée à la découverte, `ticket_jira_key`) ou l'ont dans leur branche ou leur
   titre, et les sessions de codage la portent dans le nom de branche qu'on leur a donné. */
function engagementsSurTicket(cle) {
  const k = String(cle || '').toUpperCase();
  if (!/^[A-Z][A-Z0-9]+-\d+$/.test(k)) return { mrs: [], tasks: [] };
  const motif = `%${k}%`;
  const mrs = db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.status, mr.closed_seen, mr.web_url, mr.merged_at,
      mr.tag_livraison, repo.project
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE UPPER(COALESCE(mr.ticket_jira_key, '')) = ?
       OR UPPER(mr.source_branch) LIKE ? OR UPPER(COALESCE(mr.title, '')) LIKE ?
    ORDER BY mr.id DESC LIMIT 20`).all(k, motif, motif);
  const notes = {};
  if (mrs.length) {
    const trous = mrs.map(() => '?').join(',');
    const ids = mrs.map((m) => m.id);
    for (const v of db.prepare(`SELECT mr_id, note_value FROM review_version rv WHERE mr_id IN (${trous})
      AND version = (SELECT MAX(v2.version) FROM review_version v2 WHERE v2.mr_id = rv.mr_id)`).all(...ids)) {
      notes[v.mr_id] = v.note_value;
    }
  }
  const verifs = dernieresVerificationsParMr();
  const tasks = db.prepare(`SELECT DISTINCT task.id, task.prompt, task.label, task.status, task.kind
    FROM task JOIN task_target tt ON tt.task_id = task.id
    WHERE UPPER(COALESCE(tt.branch, '')) LIKE ? OR UPPER(COALESCE(task.prompt, '')) LIKE ?
       OR UPPER(COALESCE(task.label, '')) LIKE ?
    ORDER BY task.id DESC LIMIT 10`).all(motif, motif, motif);
  return {
    mrs: mrs.map((m) => ({
      ...m, closed: !!m.closed_seen,
      note: notes[m.id] != null ? notes[m.id] : null,
      verdict: (verifs.get(m.id) || {}).verdict || null,
    })),
    tasks,
  };
}
async function refreshJiraBadge() {
  const cfg = getConfig();
  if (!jira.isConfigured(cfg)) { jiraBadge = { inProgress: 0, at: null, error: null }; return; }
  try { jiraBadge = { inProgress: await jira.countMineInProgress(cfg), at: new Date().toISOString(), error: null }; }
  catch (e) { jiraBadge = { ...jiraBadge, error: String(e.message).slice(0, 200) }; }
}
/* Timer de surveillance : même forme que le rafraîchissement auto des MR (0 = désactivé,
   pas de chevauchement). Il porte les deux besoins — l'état des tickets surveillés et le
   compteur du menu — parce qu'ils interrogent la même API et ont la même cadence utile. */
let jiraWatchTimer = null;
let jiraWatchBusy = false;
function restartJiraWatch() {
  if (jiraWatchTimer) { clearInterval(jiraWatchTimer); jiraWatchTimer = null; }
  const min = Number(getConfig().jira_watch_minutes) || 0;
  if (min <= 0) { console.log(`[jira-watch] ${i18n.t('log.planif.desactive')}`); return; }
  const tour = async () => {
    if (jiraWatchBusy) return;
    jiraWatchBusy = true;
    try {
      await refreshJiraBadge();
      const r = await checkJiraWatch();
      if (r.changed) console.log(`[jira-watch] ${i18n.t('log.jira-watch.changements', { n: r.changed, total: r.checked })}`);
    } catch (e) { console.error(`[jira-watch] ${i18n.t('log.planif.echec', { message: e.message })}`); }
    finally { jiraWatchBusy = false; }
  };
  jiraWatchTimer = setInterval(tour, min * 60 * 1000);
  tour();
  console.log(`[jira-watch] ${i18n.t('log.planif.active', { min })}`);
}
/* LES MÊMES BOUTONS, SUR UNE LIGNE DE PROJET DE SESSION. Elle a un dépôt et une branche : les
   deux valeurs dont `{env}` et `{branch}` ont besoin. `{mr_iid}` n'est résolu que si la
   session a déjà ouvert sa merge request — sinon le gabarit qui la cite reste « incomplet »,
   ce que l'écran dit déjà. */
/* ---------- B5 : prévenir Jira quand la session ouvre sa merge request ----------
   La session multi-dépôts ouvre cinq merge requests ; on passait dix minutes dans Jira à
   coller cinq liens et à bouger cinq tickets. Un commentaire, et la transition vers l'état
   « en revue » si elle existe — en un appel, DERRIÈRE CONFIRMATION côté écran.

   La transition n'est pas devinée : on lit celles que Jira propose pour CE ticket et on prend
   la première dont l'état d'arrivée est de catégorie « en cours » (`indeterminate`). Aucune ne
   correspond ? On commente quand même et on le dit — écrire chez les autres est déjà le
   principal, et inventer un état serait pire que de n'en changer aucun. */
/** LE TEXTE DU COMMENTAIRE. Le gabarit de l'équipe (`jira_notify_template`) ou, vide, le message livré ; les variables inconnues restent telles quelles. */
function texteJira(cfg, v) {
  const gabarit = String((cfg && cfg.jira_notify_template) || '').trim();
  if (!gabarit) return t('jira.notify.body', { iid: v.iid, project: v.project, url: v.url });
  const valeurs = { url: v.url, iid: v.iid, project: v.project, title: v.title || '', branch: v.branch || '', target: v.target || '', key: v.key || '' };
  return gabarit.replace(/\{(\w+)\}/g, (brut, cle) => (cle in valeurs ? String(valeurs[cle]) : brut));
}

async function prevenirJira(cible) {
  const cle = jira.ticketKey(cible.branch || '', cible.branch || '');
  if (!cle) throw new Error(t('err.jira.no-key-in-branch'));
  const iid = cible.mr_iid || cible.existing_mr_iid;
  if (!iid) throw new Error(t('err.jira.no-mr-yet'));
  const cfg = getConfig();
  const texte = texteJira(cfg, { iid, project: cible.project, url: cible.mr_url || '', title: cible.mr_title || '', branch: cible.branch || '', target: cible.mr_target || cible.base_branch || '', key: cle });
  if (demoMode.isDemo()) return { demo: true, key: cle, commented: true, transitioned: true };
  if (!jira.isConfigured(cfg)) throw new Error(t('err.jira.not-configured'));
  /* Le gabarit est lu comme du Markdown (son lien arrive cliquable), les valeurs y entrent en texte littéral. */
  const gabarit = String(cfg.jira_notify_template || '').trim() || t('jira.notify.body', { iid: '{iid}', project: '{project}', url: '{url}' });
  const blocs = jira.gabaritVersAdf(gabarit, { url: cible.mr_url || '', iid, project: cible.project, title: cible.mr_title || '', branch: cible.branch || '', target: cible.mr_target || cible.base_branch || '', key: cle });
  await jira.addComment(cfg, cle, texte, { adf: { type: 'doc', version: 1, content: blocs } });
  let transitioned = false;
  try {
    const dispo = await jira.transitions(cfg, cle);
    const vers = dispo.find((x) => x.to && x.to.statusCategory === 'indeterminate');
    if (vers) { await jira.transitionIssue(cfg, cle, vers.id); transitioned = true; }
  } catch { transitioned = false; }   // commenter a réussi : c'est l'essentiel, on le dit
  return { key: cle, commented: true, transitioned };
}

/* Le champ sprint se recherche sur l'instance Jira configurée : quand elle change, on oublie
   ce qu'on avait trouvé. Appelé par PUT /api/config. */
function oublierChampSprint() { champSprint = null; champTeam = null; }

/* Le compteur du menu est un état de module que `refreshJiraBadge` REMPLACE : un module qui
   l'importerait n'en verrait que la première valeur. On le lit donc par une fonction. */
function lireJiraBadge() { return jiraBadge; }

/* Arrêter la surveillance : appelé quand le serveur se ferme — un timer oublié garde le
   process en vie, et la suite de tests ne rendrait jamais la main. */
function arreterJiraWatch() { if (jiraWatchTimer) { clearInterval(jiraWatchTimer); jiraWatchTimer = null; } }

module.exports = {
  texteJira, catalogueDe, oublierCatalogue, statutsParProjet, statutsDesProjets, personnesAssignables, oublierAssignes, champSprint, sprintFieldId, teamFieldId, watchRows, marquerVu, jiraBadge, MAX_NOTE_WATCH, lireNote, checkEnCours, checkJiraWatch, faireCheckJiraWatch, engagementsSurTicket, refreshJiraBadge, jiraWatchTimer, jiraWatchBusy, restartJiraWatch, prevenirJira, oublierChampSprint, lireJiraBadge, arreterJiraWatch,
};
