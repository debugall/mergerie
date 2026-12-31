'use strict';
/* Découverte des skills et des sous-agents de fichier (spec agents §8.4).
 *
 * Un skill est un DOSSIER sur le disque (`<nom>/SKILL.md`), un sous-agent de fichier un
 * `agents/<nom>.md`, dans le dossier de chaque outil (`.claude`, `.copilot`, `.codex`, `.gemini`, `.agents`) : ni l'un ni l'autre n'a de place en base, parce que la vérité
 * est le disque et que la recopier ferait diverger les deux. Mergerie les LIT, les liste, et
 * ne les écrit jamais — écrire dans le `.claude/` d'un dépôt ou de l'utilisateur est un
 * interdit de la spécification (§18).
 *
 * Deux sources : les clones des dépôts (le skill d'équipe, versionné avec le code) et le home
 * de l'utilisateur (le sien). Un dépôt non cloné n'est pas une erreur : il est SIGNALÉ, parce
 * que sans ça la liste serait silencieusement incomplète et personne ne saurait pourquoi son
 * skill n'apparaît pas.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const git = require('../git/git');
const { t } = require('../core/i18n');

const TTL_MS = 5 * 60 * 1000;
let cache = null; // { cle, at, valeur }

/* Le home où chercher `.claude/`. `MERGERIE_CLAUDE_HOME` existe pour les tests : déplacer
   `HOME` lui-même casserait tout le reste de la machine de test (le cache des navigateurs
   Playwright y vit, entre autres), là où cette variable ne déplace que ce scan. */
function homeDir() {
  return process.env.MERGERIE_CLAUDE_HOME || os.homedir();
}

/* Frontmatter minimal : un bloc `---` en tête, des lignes `clé: valeur`. On ne dépend d'aucun
   parseur YAML — le format réellement utilisé par ces fichiers tient en ces deux règles, et un
   fichier plus exotique doit dégrader vers « pas de frontmatter » plutôt que faire échouer un
   scan qui liste vingt autres skills corrects. */
function lireFrontmatter(texte) {
  const s = String(texte || '').replace(/^\uFEFF/, '');      // un fichier enregistré sous Windows
  const m = s.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { data: {}, corps: s };
  const data = {};
  const lignes = m[1].split(/\r?\n/);
  for (let i = 0; i < lignes.length; i += 1) {
    const mm = lignes[i].match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!mm) continue;
    // `description: >-` puis des lignes en retrait : le texte est dessous.
    if (/^[>|][+-]?\d?$/.test(mm[2].trim())) {
      const suite = [];
      while (i + 1 < lignes.length && (/^\s+\S/.test(lignes[i + 1]) || !lignes[i + 1].trim())) { i += 1; suite.push(lignes[i].trim()); }
      data[mm[1]] = suite.filter(Boolean).join(' ');
      continue;
    }
    data[mm[1]] = mm[2].trim().replace(/^["']|["']$/g, '');
  }
  return { data, corps: s.slice(m[0].length) };
}

const premiereLigne = (corps) => (String(corps || '').split(/\r?\n/).find((l) => l.trim() && !/^#/.test(l.trim())) || '').trim();

// `allowed-tools: Read, Grep` ou `tools: [Read, Grep]` : virgules et espaces, crochets écartés.
function outilsDe(v) {
  if (v == null) return [];
  return String(v).replace(/^\[|\]$/g, '').split(/[,\s]+/).map((x) => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

/* Un sous-agent Codex est un TOML : ses clés simples du premier niveau (nom, description), rien d'autre. Lu LIGNE À
   LIGNE : une expression sur tout le texte devient quadratique sur un fichier fait pour ça, et bloque le serveur. */
function lireToml(texte) {
  const data = {};
  const lignes = String(texte || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (let i = 0; i < lignes.length; i += 1) {
    const ligne = lignes[i].trim();
    if (ligne.startsWith('[')) break;
    const egal = ligne.indexOf('=');
    if (egal < 0) continue;
    const cle = ligne.slice(0, egal).trim();
    let v = ligne.slice(egal + 1).trim();
    const triple = ['"""', "'''"].find((x) => v.startsWith(x));
    if (triple) {
      const morceaux = [];
      let reste = v.slice(3);
      while (!reste.includes(triple) && i + 1 < lignes.length) { morceaux.push(reste); i += 1; reste = lignes[i]; }
      v = [...morceaux, reste.split(triple)[0]].join(' ');
    } else if (v.startsWith('"')) v = (v.match(/^"((?:[^"\\]|\\.)*)"/) || [])[1];
    else if (v.startsWith("'")) v = v.slice(1).split("'")[0];
    else continue;                                    // nombre, tableau… : pas à nous
    if (v === undefined || !['name', 'description'].includes(cle)) continue;
    data[cle] = v.replace(/\\(["\\])/g, '$1').replace(/\s+/g, ' ').trim();
  }
  return { data, corps: '' };
}

/* LIRE EN VÉRIFIANT AU MOMENT DE LIRE : le chemin réel est résolu, contrôlé (dans le clone, quand il y en a un) et lu
   aussitôt — un skill listé tout à l'heure a pu devenir depuis un lien vers une clé. Au-delà de la taille, on ignore. */
const TAILLE_MAX = 256 * 1024;
function lireFichier(fichier, borne) {
  try {
    const vrai = fs.realpathSync(fichier);
    if (borne && !vrai.startsWith(fs.realpathSync(borne) + path.sep)) return null;
    const st = fs.statSync(vrai);
    return st.isFile() && st.size <= TAILLE_MAX ? fs.readFileSync(vrai, 'utf8') : null;
  } catch { return null; }
}

function lireUn(fichier, { nomDefaut, source, repoId, project, cheminAffiche, kind, cli, borne }) {
  const texte = lireFichier(fichier, borne);
  if (texte === null) return null;
  const { data, corps } = fichier.endsWith('.toml') ? lireToml(texte) : lireFrontmatter(texte);
  const item = {
    name: String(data.name || nomDefaut).trim(),
    description: String(data.description || premiereLigne(corps) || '').slice(0, 300),
    source,
    repo_id: repoId || null,
    project: project || null,
    path: cheminAffiche,
    kind,
    cli,
    clis: [cli],      // tous les outils qui en ont un de ce nom (`sansDoublon`)
    /* Deux drapeaux qui changent la façon dont on s'en sert : `user-invocable: false` interdit
       le `/nom` dans la demande (il faut alors le nommer en toutes lettres), et
       `disable-model-invocation: true` dit que l'agent ne le choisira jamais de lui-même. */
    userInvocable: String(data['user-invocable'] ?? '') !== 'false',
    modelInvocable: String(data['disable-model-invocation'] ?? '') !== 'true',
    tools: outilsDe(data['allowed-tools'] != null ? data['allowed-tools'] : data.tools),
  };
  // Le chemin réel et sa borne, pour en recopier le texte : non énumérables, ils ne partent jamais à l'écran.
  return Object.defineProperties(item, { fichier: { value: fichier }, borne: { value: borne || null } });
}

function listerDossier(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

/* OÙ CHAQUE OUTIL RANGE LES SIENS. Vérifié dans l'aide de Copilot CLI (`copilot skill --help`), le code de Gemini CLI et la
   documentation de Codex. `.agents/skills` est l'emplacement commun aux trois. `.codex/skills` est l'ancien de Codex.
   L'ORDRE COMPTE : un même nom à deux endroits n'est montré qu'une fois, le premier — `.claude` d'abord, le seul que
   Mergerie sait faire charger par son `/nom`. */
const LIEUX = [
  { cli: 'claude', depot: '.claude', home: '.claude', agents: /\.md$/ },
  { cli: 'commun', depot: '.agents', home: '.agents' },
  { cli: 'copilot', depot: '.github', home: '.copilot', env: 'COPILOT_HOME', agents: /(?:\.agent)?\.md$/ },
  { cli: 'codex', depot: '.codex', home: '.codex', env: 'CODEX_HOME', agents: /\.toml$/ },
  { cli: 'gemini', depot: '.gemini', home: '.gemini', env: 'GEMINI_CLI_HOME', sousEnv: '.gemini', agents: /\.md$/ },
];

/* UN LIEN SYMBOLIQUE COMPTE : partager un skill entre deux outils se fait souvent par un lien. Dans un DÉPÔT (`meta.borne`),
   il ne doit pas sortir du clone : le texte d'un skill part dans une demande, et un lien vers `~/.ssh` y mettrait une clé. */

// Les skills d'un dossier : `<dossier>/<nom>/SKILL.md`. `affiche` : ce dossier, tel qu'on le montre.
function skillsDans(dossier, affiche, meta) {
  const out = [];
  for (const e of listerDossier(dossier)) {
    const f = path.join(dossier, e.name, 'SKILL.md');
    const x = lireUn(f, { ...meta, nomDefaut: e.name, kind: 'skill', cheminAffiche: `${affiche}/${e.name}/SKILL.md` });
    if (x) out.push(x);
  }
  return out;
}

// Les sous-agents de fichier d'un dossier : `<dossier>/<nom>.md` (ou l'extension de l'outil).
function sousAgentsDans(dossier, affiche, meta, motif) {
  const out = [];
  for (const e of listerDossier(dossier)) {
    const f = path.join(dossier, e.name);
    if (!motif.test(e.name)) continue;
    const x = lireUn(f, { ...meta, nomDefaut: e.name.replace(motif, ''), kind: 'agent', cheminAffiche: `${affiche}/${e.name}` });
    if (x) out.push(x);
  }
  return out;
}

const jsonDe = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };

/* Ce que le HOME porte en plus : les dossiers ajoutés par `copilot skill add <dossier>`, les plugins de Copilot
   (`installed-plugins/<source>/<plugin>/skills`) et les extensions de Gemini (`extensions/<nom>/skills`). */
function enPlus(cli, racine, affiche, meta) {
  if (cli === 'gemini') {
    return listerDossier(path.join(racine, 'extensions'))
      .flatMap((e) => skillsDans(path.join(racine, 'extensions', e.name, 'skills'), `${affiche}/extensions/${e.name}/skills`, meta));
  }
  if (cli !== 'copilot') return [];
  const ajoutes = jsonDe(path.join(racine, 'settings.json')).skillDirectories;
  const home = homeDir();
  const out = (Array.isArray(ajoutes) ? ajoutes : []).filter((d) => typeof d === 'string' && d).flatMap((d) => {
    const abs = d.startsWith('~') ? path.join(home, d.slice(1)) : d;
    return path.isAbsolute(abs) ? skillsDans(abs, abs.startsWith(home + path.sep) ? `~${abs.slice(home.length)}` : abs, meta) : [];
  });
  const plugins = path.join(racine, 'installed-plugins');
  for (const a of listerDossier(plugins)) {
    for (const b of listerDossier(path.join(plugins, a.name))) {
      out.push(...skillsDans(path.join(plugins, a.name, b.name, 'skills'), `${affiche}/installed-plugins/${a.name}/${b.name}/skills`, meta));
    }
  }
  return out;
}

const sansDoublon = (items) => {
  const vus = new Map();
  return items.filter((x) => {
    const k = `${x.kind}|${x.name}`;
    const deja = vus.get(k);
    if (deja) { deja.clis.push(x.cli); return false; }
    vus.set(k, x);
    return true;
  });
};

// Tout ce qu'un dossier de dépôt porte, outil par outil.
const duDepot = (dir, meta) => sansDoublon(LIEUX.flatMap((l) => {
  const m = { ...meta, cli: l.cli, borne: dir };
  const [racine, affiche] = [path.join(dir, l.depot), `${meta.prefixe}/${l.depot}`];
  return [...skillsDans(path.join(racine, 'skills'), `${affiche}/skills`, m),
    ...(l.agents ? sousAgentsDans(path.join(racine, 'agents'), `${affiche}/agents`, m, l.agents) : [])];
}));

/* Tout ce que le home porte. Un outil dont le dossier est déplacé par sa variable (`COPILOT_HOME`…) est suivi, sauf en test. */
const duHome = (meta) => sansDoublon(LIEUX.flatMap((l) => {
  const m = { ...meta, cli: l.cli };
  const ailleurs = !process.env.MERGERIE_CLAUDE_HOME && l.env && process.env[l.env];
  const racine = ailleurs ? path.join(ailleurs, l.sousEnv || '') : path.join(homeDir(), l.home);
  const affiche = ailleurs ? `$${l.env}${l.sousEnv ? `/${l.sousEnv}` : ''}` : `~/${l.home}`;
  return [...skillsDans(path.join(racine, 'skills'), `${affiche}/skills`, m),
    ...(l.agents ? sousAgentsDans(path.join(racine, 'agents'), `${affiche}/agents`, m, l.agents) : []),
    ...enPlus(l.cli, racine, affiche, m)];
}));

/* Scan complet. `repos` : les dépôts à regarder (déjà filtrés par l'appelant). Rend aussi les
   projets NON CLONÉS : c'est la seule façon d'expliquer une liste courte. */
function scanBrut({ repos, cfg }) {
  const items = [];
  const uncloned = [];
  for (const repo of repos || []) {
    let dir = null;
    try { dir = git.cloneDirFor(cfg, repo); } catch { dir = null; }
    if (!dir || !fs.existsSync(dir)) { uncloned.push(repo.project); continue; }
    const meta = { source: 'repo', repoId: repo.id, project: repo.project, prefixe: repo.project };
    items.push(...duDepot(dir, meta));
  }
  // Le home de l'utilisateur. Chemins affichés relatifs au home : un chemin absolu n'apprend
  // rien de plus et met le nom du compte à l'écran.
  items.push(...duHome({ source: 'user', repoId: null, project: null }));
  return { items, uncloned };
}

/* Cache mémoire : un scan lit quelques dizaines de fichiers, et la modale de session le
   redemande à chaque changement de cibles. La clé porte les dépôts ET le home : deux appels
   sur des périmètres différents ne doivent pas se rendre la réponse de l'autre. */
function scan({ repos, cfg }) {
  const ids = (repos || []).map((r) => r.id).sort((a, b) => a - b);
  const cle = `${ids.join(',')}|${homeDir()}|${(cfg && cfg.clone_path) || ''}`;
  if (cache && cache.cle === cle && Date.now() - cache.at < TTL_MS) return cache.valeur;
  const valeur = scanBrut({ repos, cfg });
  cache = { cle, at: Date.now(), valeur };
  return valeur;
}

// Appelé par la route de rescan et par `git.ensureRepo` après un fetch : un skill ajouté
// dans le dépôt doit apparaître au prochain regard, pas cinq minutes plus tard.
function invalidate() { cache = null; }
// Un clone qui bouge peut apporter un skill : on s'abonne, git ne nous connaît pas.
git.surClone(invalidate);

/* La tête de la demande : les skills cochés (spec agents §8.6, point 1).
 *
 * Le client envoie ce qu'il a coché ; on le RÉSOUT contre le disque plutôt que de recopier
 * son texte — c'est la seule façon de savoir si un skill accepte le `/nom` (`user-invocable`),
 * et ça évite qu'un corps de requête fabriqué injecte n'importe quoi en tête du prompt.
 *
 * `/nom` ne marche que là où le CLI CHARGE le skill : Claude Code (`backend === 'claude'`), et
 * seulement s'il le trouve — le home de l'utilisateur, ou le dépôt où l'agent travaille
 * (`natifs` : les dépôts dont l'agent a la copie de travail pour dossier). Une session à deux
 * dépôts lançait le `/nom` d'un skill de A chez l'agent de B, et Claude Code ne lit ni `.copilot`
 * ni `.agents` : la demande commençait par une commande qui ne menait à rien.
 * Hors de ces cas, le skill est RECOPIÉ dans la demande, borné — c'est ce que fait déjà le
 * diagnostic de la chaîne, et ça vaut pour n'importe quel CLI et n'importe quel dossier.
 * Un skill qui refuse le `/nom` est nommé en toutes lettres quand il est chargé. */
function texteDuSkill(s) {
  const texte = lireFichier(s.fichier, s.borne);
  return texte === null ? null : lireFrontmatter(texte).corps.trim();
}

const estNatif = (s, { backend, natifs }) => backend === 'claude' && s.cli === 'claude'
  && (s.source === 'user' || (natifs || []).includes(s.repo_id));
const enTeteRecopie = (s) => t('agents.prompt.skill-inline', { name: s.name, path: s.path });
function blocRecopie(s) {
  // Une ligne `>>>` du skill fermerait le bloc avant sa fin : le reste passerait pour la demande de la personne.
  const corps = (texteDuSkill(s) || '').replace(/^[ \t]*(?:<{3,}|>{3,})[ \t]*\r?$/gm, '| $&');
  return corps ? [enTeteRecopie(s), '<<<', corps, '>>>'].join('\n') : t('agents.prompt.use-skill', { name: s.name });
}

/* LES `/nom` TAPÉS DANS LA DEMANDE. Celui que l'outil charge lui-même (`estNatif`) reste tel quel ; pour les autres, le
   texte du skill est ajouté à la FIN — la première ligne, qui sert de titre et de message de commit, ne bouge pas.
   Rejouable : un skill déjà recopié (coché, ou demande rouverte et réenregistrée) ne l'est pas deux fois, et un `/nom`
   écrit DANS un skill recopié n'en entraîne pas un autre. À n'appeler que sur ce qu'une personne a écrit : le texte d'un
   ticket ou d'une merge request ne doit pas pouvoir faire charger un skill. */
const TAPE = /(?:^|[\s(])\/[\w]/;
const echapper = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/* QUEL SKILL UN `/nom` DÉSIGNE, quand plusieurs portent ce nom. Celui que l'outil charge ; sinon ceux des dépôts de la
   session ; sinon celui du home. Une session SANS dépôt à elle (`horsDepot`) prend d'abord le home — un dépôt quelconque ne
   doit pas remplacer le skill de la personne —, et rien si deux dépôts se le disputent : il se coche. */
function skillsDesignes(memes, { backend, natifs, horsDepot }) {
  const natif = memes.find((s) => estNatif(s, { backend, natifs }));
  if (natif) return [natif];
  const home = memes.filter((s) => s.source === 'user').slice(0, 1);
  const depots = memes.filter((s) => s.source === 'repo');
  if (!horsDepot) return depots.length ? depots : home;
  return home.length ? home : (depots.length === 1 ? depots : []);
}
// Ce que `/` propose : les skills qu'un `/nom` désignera vraiment.
function proposables(items, ctx) {
  const skills = items.filter((s) => s.kind === 'skill' && s.userInvocable);
  return new Set(skills.filter((s) => skillsDesignes(skills.filter((x) => x.name === s.name), ctx).includes(s)));
}
function recopierTapes(texte, { repos, cfg, backend = null, natifs = [], horsDepot = false }) {
  const brut = String(texte || '');
  if (!TAPE.test(brut)) return brut;
  const saisi = brut.replace(/^<<<\n[\s\S]*?\n>>>$/gm, '');
  const parNom = new Map();
  for (const s of scan({ repos, cfg }).items) {
    if (s.kind === 'skill' && s.userInvocable) parNom.set(s.name, [...(parNom.get(s.name) || []), s]);
  }
  const blocs = [];
  for (const [nom, memes] of parNom) {
    if (!new RegExp(`(?:^|[\\s(])/${echapper(nom)}(?![\\w/-]|\\.\\w)`).test(saisi)) continue;
    for (const s of skillsDesignes(memes, { backend, natifs, horsDepot })) {
      if (!estNatif(s, { backend, natifs }) && !brut.includes(enTeteRecopie(s))) blocs.push(blocRecopie(s));
    }
  }
  return [brut, ...blocs].join('\n\n');
}

/* CE QU'ON ÉCRIT POUR DÉSIGNER UN SOUS-AGENT, selon l'outil de la session ; null quand il ne le connaît pas — un
   sous-agent ne se recopie pas, c'est l'outil qui le lance. Claude Code et Gemini ont leur `@` ; Copilot et Codex se
   le font dire en toutes lettres. Copilot lit aussi les `.claude/agents` d'un DÉPÔT, jamais ceux du home. */
function mentionSousAgent(s, backend) {
  if (s.kind !== 'agent') return null;
  const clis = s.clis || ['claude'];
  if (backend === 'claude') return clis.includes('claude') ? `@"${s.name} (agent)"` : null;
  if (backend === 'gemini') return clis.includes('gemini') && /^[\w-]+$/.test(s.name) ? `@${s.name}` : null;
  const connu = backend === 'copilot' ? clis.includes('copilot') || (clis.includes('claude') && s.source === 'repo')
    : backend === 'codex' && clis.includes('codex');
  return connu ? t('agents.prompt.agent-mention', { name: s.name }) : null;
}

function ligneSkills(choisis, { repos, cfg, backend = null, natifs = [] }) {
  if (!Array.isArray(choisis) || !choisis.length) return '';
  const { items } = scan({ repos, cfg });
  const charges = [];
  const recopies = [];
  for (const c of choisis) {
    const s = items.find((x) => x.name === (c && c.name)
      && x.source === (c && c.source)
      && (x.repo_id || null) === ((c && c.repo_id) || null)
      && x.kind === 'skill');
    if (!s) continue;
    if (estNatif(s, { backend, natifs })) { charges.push(s.userInvocable ? `/${s.name}` : t('agents.prompt.use-skill', { name: s.name })); continue; }
    recopies.push(blocRecopie(s));
  }
  return [charges.join(' '), ...recopies].filter(Boolean).join('\n\n');
}

/* Les skills d'UN dossier (un clone, une copie de travail) : nom, description, chemin du SKILL.md. L'étape
   tests de la chaîne de validation les liste à l'agent, qui lit lui-même ceux qui servent — jamais leur
   corps recopié. */
function skillsDuDossier(dir, project) {
  if (!dir) return [];
  return duDepot(dir, { source: 'repo', repoId: null, project, prefixe: dir }).filter((x) => x.kind === 'skill')
    .map((x) => ({ name: x.name, description: x.description, path: x.path, project }));
}

/* Le texte d'un skill d'un dépôt, par son nom — où que ce dépôt le range. */
function texteSkillDepot(dir, nom) {
  const s = dir ? duDepot(dir, { source: 'repo', repoId: null, project: null, prefixe: '' })
    .find((x) => x.kind === 'skill' && (x.name === nom || path.basename(path.dirname(x.fichier)) === nom)) : null;
  return s ? texteDuSkill(s) : null;
}

module.exports = { LIEUX, proposables, recopierTapes, mentionSousAgent, texteSkillDepot, scan, invalidate, lireFrontmatter, ligneSkills, skillsDuDossier };
