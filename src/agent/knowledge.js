'use strict';
/* La CONNAISSANCE d'un agent de domaine (spec agents §8.8).
 *
 * « Où est-ce qu'on gère les notifications, chez nous ? » se demandait au senior, ou
 * s'explorait à neuf à chaque fois. Un agent de domaine porte la réponse : un document
 * Markdown écrit une fois par le cartographe, à structure imposée, VERSIONNÉ et daté par le
 * SHA de chaque dépôt au moment où il a été écrit.
 *
 * Ce SHA est le cœur du dispositif : il permet de dire, SANS IA et pour rien, que la carte a
 * vieilli — `git log <sha>..origin/<défaut> -- <chemins cités>` compte les commits qui ont
 * touché ce qu'elle décrit. Le reste (les écarts remontés par les runs, la mise à jour
 * validée) se greffe dessus.
 *
 * Deux garanties tenues par le CODE et non par le prompt, parce qu'un prompt s'oublie :
 *   — un chemin cité est VÉRIFIÉ sous le clone, sinon il est marqué « non vérifié » ;
 *   — la section « Notes de l'équipe » est recopiée d'une version à l'autre.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const store = require('../data/store');
const copilot = require('./copilot');
const git = require('../git/git');
const notes = require('../notes/notes');
const protocol = require('./protocol');
const glob = require('../core/glob');   // B7 : un chemin de carte peut porter une étoile
const workflows = require('./workflows');
const { getConfig } = require('../data/config');
const { agentsDir } = require('../core/paths');
const i18n = require('../core/i18n');
const { t } = i18n;

const MAX_INDEX = 4000;
// Combien de commits on détaille par dépôt derrière « N commits depuis la carte ».
const MAX_COMMITS = 50;
const jsonOu = (txt, repli) => { try { const v = JSON.parse(txt); return v == null ? repli : v; } catch { return repli; } };

/* ---------- Lecture ---------- */

const versionActive = (agentId) => db.prepare("SELECT * FROM agent_knowledge WHERE agent_id = ? AND status = 'active'").get(agentId);
const versionEnAttente = (agentId) => db.prepare("SELECT * FROM agent_knowledge WHERE agent_id = ? AND status = 'pending' ORDER BY version DESC").get(agentId);

const { lireFichier, tokensDe } = require('./knowledge-texte');
const modele = require('./profile/modele');
function contenuActif(agent) { return lireFichier(versionActive(agent.id)); }

function versions(agentId) {
  return db.prepare('SELECT * FROM agent_knowledge WHERE agent_id = ? ORDER BY version DESC').all(agentId)
    .map((v) => ({
      id: v.id,
      version: v.version,
      status: v.status,
      created_at: v.created_at,
      activated_at: v.activated_at,
      task_id: v.task_id,
      diff_summary: v.diff_summary,
      unverified: jsonOu(v.repos_json, []).reduce((n, r) => n + ((r.unverified || []).length), 0),
      gaps: jsonOu(v.gaps_json, []).length,
      tokens: tokensDe(v),
      repos: jsonOu(v.repos_json, []),
      workflows: (jsonOu(v.workflows_json, null) || { stats: null }).stats,
    }));
}

function versionDe(agentId, numero) {
  const v = db.prepare('SELECT * FROM agent_knowledge WHERE agent_id = ? AND version = ?').get(agentId, Number(numero));
  if (!v) return null;
  return { ...versions(agentId).find((x) => x.version === v.version), content: lireFichier(v), carte: workflows.relire(v.workflows_json) };
}

/* ---------- L'en-tête <<<AGENT>>> ---------- */

/* Le cartographe commence sa réponse par un bloc qui NOMME ce qu'il a trouvé. Sans lui, il
   faudrait déduire le périmètre en relisant le Markdown — et une phrase reformulée changerait
   silencieusement les dépôts de l'agent créé. */
function parseHeader(text, nonce) {
  const { block, rest } = protocol.extraire(text, 'AGENT', nonce);
  if (!block) return null;
  const out = { name: '', repos: [], paths: [], rest };
  for (const brut of String(block).split('\n')) {
    const l = brut.trim();
    if (!l) continue;
    const m = l.match(/^(name|repo|path)\s*:\s*(.*)$/i);
    if (!m) continue;
    const cle = m[1].toLowerCase();
    const val = m[2].trim();
    if (cle === 'name') { out.name = val.slice(0, 80); continue; }
    const champs = val.split('|').map((x) => x.trim());
    if (cle === 'repo' && champs[0]) out.repos.push({ project: champs[0], role: champs[1] || '' });
    if (cle === 'path' && champs[0] && champs[1]) out.paths.push({ project: champs[0], path: champs[1] });
  }
  return out;
}

/* ---------- Vérifier les chemins ---------- */

/* Un chemin « plausible » est le principal poison d'une carte : il fait perdre plus de temps
   qu'une carte absente, parce qu'on lui fait confiance. On les OUVRE donc, un par un, sous le
   clone — et jamais ailleurs : un `..` ou un chemin absolu sortiraient du dépôt, et ne sont
   pas des chemins du sujet mais des chemins de la machine. */
function verifierChemins(cfg, paths) {
  const verified = [];
  const unverified = [];
  const clones = new Map();
  for (const p of paths || []) {
    const brut = String((p && p.path) || '').trim();
    const projet = String((p && p.project) || '').trim();
    if (!brut || !projet) { if (brut) unverified.push({ project: projet, path: brut }); continue; }
    const norm = path.posix.normalize(brut.replace(/\\/g, '/'));
    if (norm.startsWith('/') || norm.split('/').includes('..')) { unverified.push({ project: projet, path: brut }); continue; }
    if (!clones.has(projet)) {
      const repo = db.prepare('SELECT * FROM repo WHERE project = ?').get(projet);
      let dir = null;
      try { dir = repo ? git.cloneDirFor(cfg, repo) : null; } catch { dir = null; }
      clones.set(projet, dir && fs.existsSync(dir) ? dir : null);
    }
    const dir = clones.get(projet);
    if (dir && fs.existsSync(path.join(dir, norm))) verified.push({ project: projet, path: norm });
    else unverified.push({ project: projet, path: norm });
  }
  return { verified, unverified };
}

/* Le Markdown affiché porte la marque : un chemin non vérifié est suivi de « (non vérifié) ».
   La marque est posée par le CODE, sur le texte de l'agent — c'est ce qui la rend fiable. */
function marquerNonVerifies(md, unverified) {
  let s = String(md || '');
  for (const u of unverified) {
    const p = u.path;
    if (!p) continue;
    const re = new RegExp(`(\`${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\`)(?! ?\\*\\()`, 'g');
    s = s.replace(re, `$1 ${t('agents.knowledge.unverified-mark')}`);
  }
  return s;
}

/* ---------- Sections ---------- */

const RE_NOTES = /^##\s+(Notes de l['’]équipe|Team notes)\s*$/im;

// Extrait une section de titre `## …` jusqu'au prochain `## `.
function section(md, re) {
  const s = String(md || '');
  const lignes = s.split('\n');
  const i = lignes.findIndex((l) => re.test(l));
  if (i === -1) return null;
  let j = i + 1;
  while (j < lignes.length && !/^##\s+/.test(lignes[j])) j += 1;
  return { debut: i, fin: j, texte: lignes.slice(i, j).join('\n') };
}

/* La section « Notes de l'équipe » survit aux mises à jour. Le prompt le demande ; le code le
   GARANTIT — un agent qui reformule ou oublie effacerait ce que l'équipe a écrit à la main,
   c'est-à-dire la seule partie du document qu'aucune cartographie ne saurait reproduire. */
function conserverNotes(nouveau, ancien) {
  const src = section(ancien, RE_NOTES);
  if (!src || !src.texte.trim()) return nouveau;
  const cible = section(nouveau, RE_NOTES);
  const lignes = String(nouveau || '').split('\n');
  if (!cible) return `${nouveau.trimEnd()}\n\n${src.texte.trim()}\n`;
  return [...lignes.slice(0, cible.debut), src.texte.trim(), ...lignes.slice(cible.fin)].join('\n');
}

/* ---------- Écrire une version ---------- */

function ecrireVersion(agentId, { contenu, reposJson, taskId, diffSummary, gapsJson, status, workflowsJson = null }) {
  const dernier = db.prepare('SELECT MAX(version) v FROM agent_knowledge WHERE agent_id = ?').get(agentId);
  const n = ((dernier && dernier.v) || 0) + 1;
  const mdPath = path.join(agentsDir(agentId), `knowledge-v${n}.md`);
  fs.writeFileSync(mdPath, contenu, 'utf8');
  const now = new Date().toISOString();
  /* MISE EN SERVICE = DEUX LIGNES QUI CHANGENT. La nouvelle version prend la main, l'ancienne
     est remplacée : les deux fichiers doivent partir, sinon le dépôt montrerait deux cartes
     « en service » pour le même agent — exactement ce que l'index unique interdit en base. */
  const remplacees = status === 'active'
    ? db.prepare("SELECT id FROM agent_knowledge WHERE agent_id = ? AND status = 'active'").all(agentId)
    : [];
  const ligne = store.ecrire('agent_knowledge', () => {
    if (status === 'active') {
      db.prepare("UPDATE agent_knowledge SET status = 'superseded' WHERE agent_id = ? AND status = 'active'").run(agentId);
    }
    const id = db.prepare(`INSERT INTO agent_knowledge (agent_id, version, md_path, repos_json, task_id, diff_summary, gaps_json, status, created_at, activated_at, tokens, workflows_json)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(agentId, n, mdPath, JSON.stringify(reposJson || []), taskId || null,
      diffSummary || null, JSON.stringify(gapsJson || []), status, now, status === 'active' ? now : null,
      copilot.countTokens(contenu), workflowsJson).lastInsertRowid;
    for (const r of remplacees) store.rafraichir('agent_knowledge', r.id);
    return id;
  });
  return ligne;
}

/* L'état de chaque dépôt au moment où la carte a été écrite : SHA + chemins cités. C'est CE
   SHA qui rend l'âge calculable plus tard, sans IA et pour rien. */
async function reposJsonDe(cfg, repos, verified, unverified) {
  const out = [];
  for (const r of repos) {
    const repo = db.prepare('SELECT * FROM repo WHERE project = ?').get(r.project);
    let sha = null;
    try {
      const dir = repo ? git.cloneDirFor(cfg, repo) : null;
      if (dir && fs.existsSync(dir)) sha = await git.headSha(dir);
    } catch { sha = null; }
    out.push({
      repo_id: repo ? repo.id : null,
      project: r.project,
      role: r.role || '',
      sha,
      paths: verified.filter((x) => x.project === r.project).map((x) => x.path),
      unverified: unverified.filter((x) => x.project === r.project).map((x) => x.path),
    });
  }
  return out;
}

/* ---------- Créer ou mettre à jour ---------- */

/* `ingest` est appelé après un run du cartographe. Deux cas, distingués par ce que porte la
   `task` : sans agent de domaine, c'est une CRÉATION ; avec, c'est une mise à jour, qui
   n'entre jamais en service sans un clic (décision 6). */
async function ingest(task, agentCarto, texte, onLog = () => {}) {
  const cfg = getConfig();
  const nonce = protocol.nonceAgentRun(agentCarto.id);
  /* La carte des workflows d'abord : son bloc sort du texte avant tout le reste, sinon son
     JSON finirait dans le document de connaissance — et dans le prompt de chaque run. */
  const blocWf = protocol.extraire(texte, 'WORKFLOWS', nonce);
  const tete = parseHeader(blocWf.rest, nonce);
  if (!tete || !tete.name) {
    onLog(t('agents.err.no-agent-header'));
    return null;
  }
  const majDe = task.agent_id && task.agent_id !== agentCarto.id ? modele.lire(task.agent_id) : enAttenteDe(task.agent_question);

  const connus = [];
  for (const r of tete.repos) {
    const repo = db.prepare('SELECT * FROM repo WHERE project = ?').get(r.project);
    if (!repo) { onLog(t('agents.log.unknown-project', { project: r.project })); continue; }
    connus.push({ ...r, repo_id: repo.id });
  }
  if (connus.length) onLog(t('agents.log.filing', { n: connus.length, count: connus.length }));
  /* On vérifie sur ce que l'agent a LU : les fichiers extraits par le run. Un `fetch` ici n'y changerait rien (il ne
     touche pas aux fichiers), et trente et un d'affilée, muets, ont figé un job fini. Seul un dépôt sans clone en demande un. */
  for (const r of connus) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(r.repo_id);
    let present = false;
    try { present = fs.existsSync(path.join(git.cloneDirFor(cfg, repo), '.git')); } catch { /* adresse illisible : la suite le dira */ }
    if (present) continue;
    try { await git.ensureRepo(cfg, repo, () => {}); } catch { /* dépôt injoignable : on vérifie sur ce qu'on a */ }
  }
  const { verified, unverified } = verifierChemins(cfg, tete.paths.filter((p) => connus.some((r) => r.project === p.project)));
  let contenu = marquerNonVerifies(tete.rest, unverified);
  const reposJson = await reposJsonDe(cfg, connus, verified, unverified);
  const carte = blocWf.block ? carteDe(cfg, blocWf.block, connus, onLog) : null;
  const workflowsJson = carte ? JSON.stringify(carte) : null;

  /* PREMIÈRE CARTE d'un agent créé sans : rien à remplacer, donc rien à valider. Son périmètre se resserre sur les
     dépôts concernés — sauf profil venu d'ailleurs et pas encore approuvé ici : `modifier` l'approuverait. */
  if (majDe && !versionActive(majDe.id)) {
    if (connus.length && require('../data/approbation').agentApprouve(majDe.id)) {
      modele.modifier(majDe.id, { scope_kind: 'repos', repos: perimetreCartographie(task, connus) });
    }
    const v = ecrireVersion(majDe.id, { contenu, reposJson, taskId: task.id, gapsJson: [], status: 'active', workflowsJson });
    viderCacheAge(majDe.id);
    onLog(t('agents.log.first-map', { name: majDe.name, version: v.version }));
    return { agent_id: majDe.id, version: v.version, status: 'active' };
  }
  if (majDe) {
    const ancien = contenuActif(majDe);
    contenu = conserverNotes(contenu, ancien);
    const v = ecrireVersion(majDe.id, {
      contenu,
      reposJson,
      taskId: task.id,
      diffSummary: [diffSummary(ancien, contenu, reposJson, jsonOu((versionActive(majDe.id) || {}).repos_json, [])),
        carte ? t('agents.diff.workflows', { n: carte.stats.workflows, count: carte.stats.workflows }) : ''].filter(Boolean).join('\n'),
      gapsJson: [],
      status: 'pending',
      workflowsJson,
    });
    onLog(t('agents.log.knowledge-pending', { name: majDe.name, version: v.version }));
    return { agent_id: majDe.id, version: v.version, status: 'pending' };
  }

  const nom = nomLibre(String(task.agent_domain_name || tete.name).trim());
  const cree = modele.creer({
    ...profilDomaine(nom, task.agent_question || nom),
    scope_kind: 'repos',
    repos: perimetreCartographie(task, connus),
  });
  const v = ecrireVersion(cree.id, { contenu, reposJson, taskId: task.id, gapsJson: [], status: 'active', workflowsJson });
  onLog(t('agents.log.agent-created', { name: cree.name, version: v.version }));
  return { agent_id: cree.id, version: v.version, status: 'active' };
}

/* UN AGENT CRÉÉ SANS CARTE ATTEND PEUT-ÊTRE CE SUJET : le cartographe lancé à part (sa carte, « Nouvel agent de
   domaine ») sur le même sujet remplit celui-là, au lieu d'en créer un second à côté. Jamais un agent déjà cartographié. */
function enAttenteDe(sujet) {
  const s = String(sujet || '').trim();
  if (!s) return null;
  const l = db.prepare(`SELECT id FROM agent a WHERE TRIM(knowledge_prompt) = ?
    AND NOT EXISTS (SELECT 1 FROM agent_knowledge k WHERE k.agent_id = a.id) ORDER BY id DESC LIMIT 1`).get(s);
  return l ? modele.lire(l.id) : null;
}

// LE SUJET, pas le prompt composé : c'est lui qu'on relancera à chaque mise à jour.
const profilDomaine = (nom, sujet) => ({
  name: nom, description: t('agents.knowledge.created-desc', { subject: '' }).trim() || '', kind: 'explore',
  system_prompt: '', prompt_template: '{question}', knowledge_prompt: sujet, max_turns: 60, output_kind: 'report',
});
// Les dépôts concernés, avec la branche cartographiée : les mises à jour reliront la même.
const perimetreCartographie = (task, connus) => connus.map((r) => ({
  repo_id: r.repo_id, role: 'readonly',
  branch: (db.prepare('SELECT branch FROM task_target WHERE task_id = ? AND repo_id = ?').get(task.id, r.repo_id) || {}).branch || '',
}));

/* CRÉER SANS CARTOGRAPHIER : l'agent existe tout de suite, avec son sujet et le périmètre à fouiller ; sa carte se
   demande plus tard depuis la liste (`refreshKnowledge`), et la première entre en service sans validation, comme à la
   création directe. Le choix « dessiner les workflows » est gardé dans `defaults_json` jusque-là. */
function creerSansCarte({ name = '', subject, repos = [], workflows = false }) {
  const premiere = String(subject).trim().split('\n')[0].trim();
  const existants = repos.filter((r) => db.prepare('SELECT 1 FROM repo WHERE id = ?').get(Number(r.repo_id) || 0));
  return modele.creer({
    ...profilDomaine(nomLibre(String(name).trim() || premiere.slice(0, 60)), subject),
    scope_kind: existants.length ? 'repos' : 'all_repos',
    repos: existants.map((r) => ({ repo_id: r.repo_id, branch: r.branch || '', role: 'readonly' })),
    defaults_json: workflows ? { workflows: true } : {},
  });
}

/* Le bloc `<<<WORKFLOWS>>>`, rendu à la forme qu'on range : chaque preuve rouverte sous le
   clone de son projet (les clones viennent d'être rafraîchis plus haut). Illisible = journalisé
   et ignoré : la connaissance, elle, est bonne, et ne doit pas se perdre avec la carte. */
function carteDe(cfg, bloc, connus, onLog) {
  const dirs = new Map();
  for (const r of connus) {
    const repo = db.prepare('SELECT * FROM repo WHERE id = ?').get(r.repo_id);
    try { const d = repo ? git.cloneDirFor(cfg, repo) : null; if (d && fs.existsSync(d)) dirs.set(r.project, d); } catch { /* non cloné */ }
  }
  const carte = workflows.construire(bloc, dirs);
  if (!carte || !carte.workflows.length) { onLog(t('agents.log.workflows-invalid')); return null; }
  onLog(t('agents.log.workflows', { n: carte.stats.workflows, count: carte.stats.workflows, ok: carte.stats.preuves_ok, total: carte.stats.preuves }));
  return carte;
}

function nomLibre(base) {
  let n = String(base || '').slice(0, 80) || 'Agent';
  if (!db.prepare('SELECT 1 FROM agent WHERE name = ?').get(n)) return n;
  for (let i = 2; i < 100; i += 1) {
    n = `${String(base).slice(0, 74)} (${i})`;
    if (!db.prepare('SELECT 1 FROM agent WHERE name = ?').get(n)) return n;
  }
  return `${String(base).slice(0, 70)} ${Date.now()}`;
}

/* ---------- Diff mécanique ---------- */

/* Un résumé CALCULÉ, pas raconté : dépôts entrés et sortis, chemins apparus et disparus. Le
   paragraphe que le cartographe écrit lui-même s'ajoute derrière ; il commente, il ne prouve. */
function diffSummary(ancienMd, nouveauMd, reposNouveaux, reposAnciens) {
  const projets = (l) => new Set((l || []).map((r) => r.project));
  const chemins = (l) => new Set((l || []).flatMap((r) => (r.paths || []).map((p) => `${r.project}/${p}`)));
  const av = projets(reposAnciens); const ap = projets(reposNouveaux);
  const cav = chemins(reposAnciens); const cap = chemins(reposNouveaux);
  const plus = [...ap].filter((x) => !av.has(x));
  const moins = [...av].filter((x) => !ap.has(x));
  const cplus = [...cap].filter((x) => !cav.has(x));
  const cmoins = [...cav].filter((x) => !cap.has(x));
  const lignes = [];
  if (plus.length) lignes.push(t('agents.diff.repos-added', { list: plus.join(', ') }));
  if (moins.length) lignes.push(t('agents.diff.repos-removed', { list: moins.join(', ') }));
  if (cplus.length) lignes.push(t('agents.diff.paths-added', { n: cplus.length, count: cplus.length }));
  if (cmoins.length) lignes.push(t('agents.diff.paths-removed', { n: cmoins.length, count: cmoins.length }));
  const ecrit = section(nouveauMd, /^##\s+(Ce qui a changé|What changed)\s*$/im);
  if (ecrit) lignes.push(ecrit.texte.split('\n').slice(1).join('\n').trim());
  if (!lignes.length) lignes.push(t('agents.diff.nothing'));
  return lignes.filter(Boolean).join('\n');
}

/* ---------- Activer, éditer, écarts ---------- */

function activer(agent, version) {
  const v = db.prepare('SELECT * FROM agent_knowledge WHERE agent_id = ? AND version = ?').get(agent.id, Number(version));
  if (!v) return { error: 'agents.err.version-not-found' };
  if (v.status !== 'pending') return { error: 'agents.err.not-pending' };
  const now = new Date().toISOString();
  const nouveauSujet = !!sujetPrecedent(agent);
  const remplacees = db.prepare("SELECT id FROM agent_knowledge WHERE agent_id = ? AND status = 'active'").all(agent.id);
  store.ecrire('agent_knowledge', () => {
    db.prepare("UPDATE agent_knowledge SET status = 'superseded' WHERE agent_id = ? AND status = 'active'").run(agent.id);
    db.prepare("UPDATE agent_knowledge SET status = 'active', activated_at = ? WHERE id = ?").run(now, v.id);
    for (const r of remplacees) store.rafraichir('agent_knowledge', r.id);
    return v.id;
  });
  /* LA CARTE D'UN NOUVEAU SUJET APPORTE SES DÉPÔTS : sans cela, la mise à jour suivante ne lirait que ceux de l'ancien. Seulement si
     c'est bien elle qui porte le sujet actuel, et si le profil est approuvé ici (`modifier` l'approuverait). */
  const gardes = jsonOu(v.repos_json, []).filter((r) => r.repo_id);
  if (nouveauSujet && !sujetPrecedent(agent) && gardes.length && agent.scope_kind === 'repos'
    && require('../data/approbation').agentApprouve(agent.id)) {
    modele.modifier(agent.id, { repos: perimetreCartographie({ id: v.task_id }, gardes) });
  }
  return { ok: true, version: v.version };
}

/* Une édition à la main entre en service TOUT DE SUITE (décision 6) : c'est un humain qui a
   écrit, il n'y a personne d'autre à qui la faire relire. `task_id` reste nul — cette version
   ne vient d'aucun run. */
function editer(agent, contenu) {
  const active = versionActive(agent.id);
  const v = ecrireVersion(agent.id, {
    contenu: String(contenu || ''),
    reposJson: jsonOu((active || {}).repos_json, []),
    taskId: null,
    gapsJson: jsonOu((active || {}).gaps_json, []),
    status: 'active',
    // Corriger le texte à la main ne redessine pas les workflows : ceux de la version en service suivent.
    workflowsJson: (active || {}).workflows_json || null,
  });
  return { version: v.version };
}

// Les écarts s'accumulent sur la version ACTIVE : c'est elle qu'ils décrivent.
function addGaps(agent, task, gaps) {
  const v = versionActive(agent.id);
  if (!v) return;
  const liste = jsonOu(v.gaps_json, []);
  const at = new Date().toISOString();
  for (const g of gaps) liste.push({ task_id: task.id, project: g.project, path: g.path, note: g.note, at });
  store.ecrire('agent_knowledge', () => {
    db.prepare('UPDATE agent_knowledge SET gaps_json = ? WHERE id = ?').run(JSON.stringify(liste.slice(-200)), v.id);
    return v.id;
  });
}

/* ---------- B7 : quelles cartes une merge request touche ---------- */

/* La carte d'un agent de domaine cite des CHEMINS, dépôt par dépôt ; une merge request stocke
   les chemins de son diff (`mr.changed_paths`, alimenté par la découverte). Les deux se
   croisent depuis toujours sans que personne ne fasse le produit — alors que c'est exactement
   la question qu'on se pose en ouvrant une merge request inconnue : « est-ce que ça touche un
   domaine dont on a une carte ? ».

   LE CROISEMENT SE FAIT PAR PRÉFIXE, pas par glob. Une carte cite `src/notifications/` ou
   `src/notify.js` — ce qu'on écrit quand on décrit un domaine — et non un motif d'extension ; traiter
   ces chemins comme des motifs ferait qu'un dossier ne matcherait aucun fichier dedans, c'est-
   à-dire rien. Un chemin qui contient une étoile est quand même passé au glob : quelqu'un
   finira par en écrire un, et l'ignorer silencieusement serait pire.

   L'INDEX EST CONSTRUIT UNE FOIS pour toute une liste de merge requests : une requête par
   carte × trente cartes de liste ferait quatre-vingt-dix lectures pour un badge. */
function indexCartes() {
  const out = [];
  for (const a of db.prepare(`SELECT a.id, a.name FROM agent a
      JOIN agent_knowledge k ON k.agent_id = a.id AND k.status = 'active' ORDER BY a.name`).all()) {
    const v = versionActive(a.id);
    for (const r of jsonOu((v || {}).repos_json, [])) {
      const chemins = (r.paths || []).map((x) => String(x || '').replace(/^\.?\//, '').replace(/\/+$/, '')).filter(Boolean);
      if (!chemins.length) continue;
      out.push({ agent_id: a.id, name: a.name, repo_id: r.repo_id || null, project: r.project || '', paths: chemins });
    }
  }
  return out;
}

function toucheCarte(carte, chemins) {
  return (chemins || []).some((brut) => {
    const p = String(brut || '').replace(/^\.?\//, '');
    return carte.paths.some((c) => (c.includes('*')
      ? glob.pathMatches(c, p)
      : (p === c || p.startsWith(`${c}/`))));
  });
}

/* Les cartes touchées par UNE merge request. `changed` est la colonne telle qu'elle est
   stockée (des chemins séparés par des retours à la ligne) ; `null` tant que la découverte
   n'a pas encore lu le diff — on ne dit alors rien, plutôt que « aucune carte ». */
function cartesTouchees(index, repoId, changed) {
  if (!changed) return [];
  const chemins = String(changed).split('\n').filter(Boolean);
  const vues = new Set();
  const out = [];
  for (const c of index) {
    if (c.repo_id && repoId && c.repo_id !== repoId) continue;
    if (vues.has(c.agent_id) || !toucheCarte(c, chemins)) continue;
    vues.add(c.agent_id);
    out.push({ agent_id: c.agent_id, name: c.name });
  }
  return out;
}

/* ---------- L'âge, sans IA ---------- */

const cacheAge = new Map();   // agent_id → { at, valeur }

/* Deux onglets, ou une liste rechargée pendant le calcul, demandent le même âge : un seul `git fetch`, partagé. */
const ageEnCours = new Map();   // agent_id → promesse
function age(agent) {
  const cache = cacheAge.get(agent.id);
  if (cache && Date.now() - cache.at < 3600000) return Promise.resolve(cache.valeur);
  if (!ageEnCours.has(agent.id)) {
    const p = calculerAge(agent).finally(() => { if (ageEnCours.get(agent.id) === p) ageEnCours.delete(agent.id); });
    ageEnCours.set(agent.id, p);
  }
  return ageEnCours.get(agent.id);
}
/* LA BRANCHE QUE L'AGENT SUIT dans ce dépôt, celle que la mise à jour relirait — pas la branche par défaut : une carte faite sur
   `dev` se disait à jour tant que rien n'était mergé dans `main`. Disparue de la forge : la branche par défaut. */
async function refSuivie(agent, repo, dir) {
  const l = db.prepare('SELECT branch FROM agent_repo WHERE agent_id = ? AND repo_id = ?').get(agent.id, repo.id);
  const branche = String((l && l.branch) || '').trim();
  if (branche && await git.refExists(dir, `refs/remotes/origin/${branche}`)) return `refs/remotes/origin/${branche}`;
  return `origin/${await git.defaultBranch(dir)}`;
}
async function calculerAge(agent) {
  const generation = agesVides.get(agent.id) || 0;
  const cfg = getConfig();
  const v = versionActive(agent.id);
  const out = [];
  for (const r of jsonOu((v || {}).repos_json, [])) {
    const repo = r.repo_id ? db.prepare('SELECT * FROM repo WHERE id = ?').get(r.repo_id) : null;
    // `sha` peut venir du dépôt de données partagé : un `--output=…` à sa place serait lu comme une option.
    if (!repo || !git.estSha(r.sha)) { out.push({ project: r.project, commits: null, last_at: null, list: [] }); continue; }
    try {
      const dir = await git.ensureRepo(cfg, repo, () => {});
      const ref = await refSuivie(agent, repo, dir);
      // Chemins vides = tout le dépôt : une carte qui ne cite aucun chemin vieillit quand même.
      const bornes = (r.paths || []).length ? ['--', ...r.paths] : [];
      /* LESQUELS, et pas seulement COMBIEN. « 12 commits depuis la carte » ne dit pas s'il
         s'agit de douze corrections de typo ou de la refonte du module : on rend la liste
         avec le même appel, et l'écran l'ouvre au clic. Plafonnée — une carte oubliée un an
         compte des milliers de commits, et personne n'en lit le millième. Le COMPTE, lui,
         reste exact : il vient d'un `rev-list --count`, pas de la longueur de la liste. */
      const compte = await git.run('git', ['rev-list', '--count', '--end-of-options', `${r.sha}..${ref}`, ...bornes], { cwd: dir });
      const n = Number(String((compte && compte.stdout) || compte || '').trim()) || 0;
      const sortie = await git.run('git', ['log', '-n', String(MAX_COMMITS), `--format=%H%x1f%cI%x1f%an%x1f%s`, '--end-of-options', `${r.sha}..${ref}`, ...bornes], { cwd: dir });
      const liste = String((sortie && sortie.stdout) || '').trim().split('\n').filter(Boolean)
        .map((l) => { const [sha, at, author, subject] = l.split('\x1f'); return { sha, at, author, subject }; });
      out.push({ project: r.project, commits: n, last_at: liste.length ? liste[0].at : null, list: liste });
    } catch { out.push({ project: r.project, commits: null, last_at: null, list: [] }); }
  }
  // Oublié pendant le calcul (la connaissance vient de changer) : ce résultat est déjà périmé, on ne le garde pas.
  if ((agesVides.get(agent.id) || 0) === generation) cacheAge.set(agent.id, { at: Date.now(), valeur: out });
  return out;
}
const agesVides = new Map();   // agent_id → nombre d'oublis
function viderCacheAge(agentId) {
  for (const id of agentId ? [agentId] : [...cacheAge.keys(), ...ageEnCours.keys()]) {
    cacheAge.delete(id); ageEnCours.delete(id);
    agesVides.set(id, (agesVides.get(id) || 0) + 1);
  }
}

/* ---------- Mise à jour ---------- */

/* Relancer le cartographe avec le MÊME sujet, plus tout ce qu'on a appris depuis : la carte
   précédente, les écarts constatés, et les commits qui ont touché ses chemins. « Regarde
   d'abord là » — c'est la différence entre vérifier et recommencer. */
/* LE SUJET A-T-IL CHANGÉ depuis la carte en service ? Rend l'ancien, ou null. Il se lit sur la session qui a produit la
   carte ; une version retouchée à la main n'en a pas, on remonte à la précédente. Session supprimée : on ne sait pas, null. */
function sujetPrecedent(agent) {
  const v = versionActive(agent.id);
  if (!v) return null;
  const l = db.prepare(`SELECT t.agent_question q FROM agent_knowledge k JOIN task t ON t.id = k.task_id
    WHERE k.agent_id = ? AND k.version <= ? AND k.status <> 'pending' ORDER BY k.version DESC LIMIT 1`).get(agent.id, v.version);
  const avant = String((l && l.q) || '').trim();
  return avant && avant !== String(agent.knowledge_prompt || '').trim() ? avant : null;
}
/* Cette session est-elle une CARTOGRAPHIE (et non une question posée à l'agent de domaine) ? Le cartographe seul reçoit la
   consigne `<<<AGENT>>>`, à son nonce. */
function estCartographie(task) {
  const carto = modele.parCle('cartographer');
  return !!carto && String((task && task.prompt) || '').includes(`<<<AGENT ${protocol.nonceAgentRun(carto.id)}`);
}

/* PRÉPARER une mise à jour de connaissance : ce qu'on savait, ce qu'on a vu de faux, les commits
   qui ont touché les chemins cités — gardé le temps que le cartographe parte (`profile/lancer.js`
   lance le run ; ce module ne lance rien, et n'importe donc pas le profil qui l'importe). */
async function preparerRefresh(agent) {
  const v = versionActive(agent.id);
  const avant = sujetPrecedent(agent);
  // Un autre sujet : ni les écarts ni les commits de l'ancienne carte ne disent où chercher.
  if (avant) { contexteRefresh.set(agent.id, { precedent: lireFichier(v), sujetAvant: avant }); return; }
  contexteRefresh.set(agent.id, {
    precedent: lireFichier(v),
    gaps: jsonOu((v || {}).gaps_json, []),
    commits: await commitsDepuis(agent),
  });
}

/* Le contexte d'une mise à jour, entre `refresh` (qui le calcule) et l'exécutant (qui écrit
   les fichiers, une fois les clones prêts). En mémoire : il ne survit pas à un redémarrage,
   et c'est très bien — un run interrompu se relance. */
const contexteRefresh = new Map();
/* CONSOMMÉ à la lecture : une mise à jour l'utilise une fois. Le garder ferait recevoir les
   fichiers de rafraîchissement à la question suivante posée au même agent, qui n'a rien
   demandé — et « regarde d'abord là » n'aurait plus de sens. */
function prendreContexteRefresh(agentId) {
  const c = contexteRefresh.get(agentId);
  if (c) contexteRefresh.delete(agentId);
  return c || null;
}

async function commitsDepuis(agent) {
  const cfg = getConfig();
  const v = versionActive(agent.id);
  const out = [];
  for (const r of jsonOu((v || {}).repos_json, [])) {
    const repo = r.repo_id ? db.prepare('SELECT * FROM repo WHERE id = ?').get(r.repo_id) : null;
    if (!repo || !git.estSha(r.sha)) continue;
    try {
      const dir = await git.ensureRepo(cfg, repo, () => {});
      const ref = await refSuivie(agent, repo, dir);
      const args = ['log', '--format=%h %s (%an, %cs)', '--end-of-options', `${r.sha}..${ref}`];
      if ((r.paths || []).length) args.push('--', ...r.paths);
      const sortie = await git.run('git', args, { cwd: dir });
      /* `git.run` résout TOUJOURS `{ stdout, stderr }`. Un repli `|| sortie` traînait ici : sur
         un dépôt SANS nouveau commit, `stdout` vide tombait sur l'objet lui-même, et
         `String(objet)` donne « [object Object] » — une ligne, donc un commit. Un dépôt à jour
         annonçait ainsi « 1 commit depuis la carte », et le cartographe recevait dans son
         contexte de mise à jour un commit nommé « [object Object] ». */
      const lignes = String((sortie && sortie.stdout) || '').trim().split('\n').filter(Boolean);
      if (lignes.length) out.push({ project: r.project, lines: lignes.slice(0, 200) });
    } catch { /* dépôt injoignable : la mise à jour se fera sans sa liste */ }
  }
  return out;
}

/* ---------- L'index dans le prompt système ---------- */

/* Le document complet part en fichier ; le prompt système n'en porte que l'INDEX — de quoi
   savoir où chercher sans relire quatre pages à chaque tour. Plafonné : au-delà, ce n'est plus
   un index, c'est le document, et le sujet était trop large (§7, décision 7). */
function indexFor(agent) {
  const md = contenuActif(agent);
  if (!md) return '';
  const lignes = [`# ${agent.name}`];
  const per = section(md, /^##\s+(Périmètre|Scope)\s*$/im);
  if (per) {
    const phrase = per.texte.split('\n').slice(1).map((x) => x.trim()).filter(Boolean)[0];
    if (phrase) lignes.push(phrase);
  }
  const v = versionActive(agent.id);
  for (const r of jsonOu((v || {}).repos_json, [])) {
    const cinq = (r.paths || []).slice(0, 5).map((p) => `\`${p}\``).join(', ');
    lignes.push(`- ${r.project}${r.role ? ` — ${r.role}` : ''}${cinq ? ` : ${cinq}` : ''}`);
  }
  const s = lignes.join('\n');
  return s.length > MAX_INDEX ? `${s.slice(0, MAX_INDEX - 2)} …` : s;
}

// La connaissance, copiée dans une page de notes — même règle que le documentaliste : créée
// une fois, mise à jour ensuite, jamais dupliquée.
function publierDansNotes(agent) {
  const msgs = { titreVide: t('err.notes.title-required'), inconnue: t('err.notes.unknown') };
  const titre = `${agent.name} — ${t('agents.knowledge.note-suffix')}`;
  const contenu = contenuActif(agent);
  const existante = notes.listerPages(titre).find((p) => p.title === titre);
  if (existante) { notes.majPage(existante.id, { content: contenu }, msgs, { parAgent: true }); return { page_id: existante.id }; }
  const cree = notes.creerPage({ title: titre, content: contenu }, msgs, { parAgent: true });
  return { page_id: cree.id };
}

module.exports = {
  creerSansCarte,
  ingest, parseHeader, verifierChemins, age, viderCacheAge, preparerRefresh, activer, editer, addGaps,
  indexCartes, cartesTouchees, toucheCarte,
  indexFor, diffSummary, publierDansNotes, contenuActif, versions, versionDe, versionActive, tokensDe,
  versionEnAttente, sujetPrecedent, estCartographie, conserverNotes, prendreContexteRefresh, marquerNonVerifies, section,
};
