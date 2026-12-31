'use strict';
/* LA CONNAISSANCE D'UN AGENT DE DOMAINE, EN SKILL — pour qui n'a pas l'application. Un dossier à poser dans
 * `.claude/skills/` : un `SKILL.md` court (quand s'en servir, quels dépôts, comment savoir que la carte a vieilli) et,
 * à côté, la connaissance entière et les workflows, que l'outil n'ouvre qu'au besoin.
 *
 * C'EST UNE COPIE QUI SORT : les notes de l'équipe n'y vont que si on le demande, et tout ce qui ressemble à un secret
 * est signalé, fichier et ligne, avant le téléchargement. */
const db = require('../db');
const knowledge = require('./knowledge');
const { slugifier } = require('../notes/notes');
const { zipper } = require('../core/zip');
const scan = require('../core/secrets-scan');
const { t } = require('../core/i18n');

const MAX_NOM = 64;            // limites du format : nom et description d'un skill
const MAX_DESCRIPTION = 1024;
const MAX_CHEMINS = 20;        // au-delà, la commande git devient illisible : on regarde le dépôt entier

const uneLigne = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
// `slugifier` retombe sur « note » quand rien n'est lisible : ici, ce cas doit se dire à l'écran.
const nomSkill = (s) => (/[a-z0-9]/i.test(String(s || '').normalize('NFD')) ? slugifier(s).slice(0, MAX_NOM).replace(/-+$/, '') : '');
// Ni chevrons (refusés dans une description de skill) ni saut de ligne (il casserait l'en-tête).
const descriptionSkill = (s) => uneLigne(String(s || '').replace(/[<>]/g, ' ')).slice(0, MAX_DESCRIPTION);

/* ---------- Les notes de l'équipe ---------- */

const RE_NOTES = /^ {0,3}(?:(#{1,6})\s+.*(?:notes de l['’]équipe|team notes)|[*_]*(?:notes de l['’]équipe|team notes)[*_\s:]*$)/i;
const lignesDe = (md) => String(md || '').split(/\r\n?|\n/);      // un `\r` resté en bout de ligne cacherait les clôtures
/* Les clôtures de code, comme CommonMark : trois espaces au plus devant, aucun accent grave dans l'étiquette, et une
   fermeture ne porte pas d'étiquette. Ouverte derrière une puce ou un `>`, elle se ferme avec le retrait de son contenu.
   Rend l'état après la ligne (`null` : hors code). */
function clotureApres(etat, l) {
  if (etat) {
    const c = l.match(etat.imbriquee ? /^[\s>]*(`{3,}|~{3,})\s*$/ : /^ {0,3}(`{3,}|~{3,})\s*$/);
    return c && c[1][0] === etat.marque[0] && c[1].length >= etat.marque.length ? null : etat;
  }
  const c = l.match(/^ {0,3}((?:(?:[-*+>]|\d+[.)])\s*)*)(`{3,}|~{3,})(.*)$/);
  if (!c || (c[2][0] === '`' && c[3].includes('`'))) return null;
  return { marque: c[2], imbriquee: Boolean(c[1]) };
}
/* Le texte sans ses sections de notes, et s'il y en avait. Plus large que `knowledge.section` : un titre retouché,
   d'un autre niveau, en gras, doit partir aussi. DANS LE DOUTE ON RETIRE : le titre des notes compte même dans un bloc de
   code (une clôture jamais fermée les laisserait sortir), alors que seul un titre
   collé à la marge, hors code, termine la section. */
function separerNotes(md) {
  const garde = []; const notes = [];
  let niveau = 0; let cloture = null;
  for (const l of lignesDe(md)) {
    const n = l.match(RE_NOTES);
    const titre = !cloture && l.match(/^(#{1,6})\s/);
    if (n && !niveau) { niveau = n[1] ? n[1].length : 2; cloture = null; }
    else if (niveau && titre && titre[1].length <= niveau) niveau = n ? titre[1].length : 0;
    cloture = clotureApres(cloture, l);
    (niveau ? notes : garde).push(l);
  }
  return { sans: garde.join('\n'), aDesNotes: notes.some((l) => l.trim() && !RE_NOTES.test(l)) };
}

/* ---------- Le nom de l'application ---------- */

/* LE SKILL NE NOMME PAS L'APPLICATION : son lecteur ne l'a pas. L'en-tête d'exploration tombe (SKILL.md donne déjà les
   dépôts et leurs commits), le nom devient une tournure neutre. Le CODE cité reste tel quel — un chemin réécrit serait faux —
   et si l'application est elle-même un dépôt du sujet, son nom est le sujet : `mentions` dit alors à l'écran ce qui reste. */
const APP = /mergerie/i;
const RE_ENTETE = /^> Exploration du \d[^\n]*\n+(?:---\n+)?/m;
const neutre = (s) => String(s == null ? '' : s)
  .replace(/[\w.-]+(?:\/[\w.-]+)*\/mergerie(?![\w/-])/gi, () => t('agents.skill.md.other-repo'))
  .replace(/(?<![\w./-])mergerie(?![\w/-]|\.\w)/gi, (_, pos, tout) => {
    const mot = t('agents.skill.md.the-app');
    // Majuscule en tête de phrase, de ligne ou de puce.
    return /(?:^|[.!?]\s+|^\s*(?:[-*>]|\d+\.)\s+)$/.test(tout.slice(0, pos)) ? mot[0].toUpperCase() + mot.slice(1) : mot;
  });
function sansApp(md) {
  let cloture = null;
  return lignesDe(lignesDe(md).join('\n').replace(RE_ENTETE, '')).map((l) => {
    const avant = cloture;
    cloture = clotureApres(cloture, l);
    if (avant || cloture || !APP.test(l)) return l;
    // Les morceaux impairs sont du code en ligne.
    return l.split(/(`[^`]*`)/).map((x, i) => (i % 2 ? x : neutre(x))).join('');
  }).join('\n');
}
const CODE_WF = new Set(['id', 'de', 'vers', 'etape', 'composant', 'preuves', 'type', 'nature']);
const wfNeutre = (v) => (Array.isArray(v) ? v.map(wfNeutre) : v && typeof v === 'object'
  ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, CODE_WF.has(k) ? x : wfNeutre(x)]))
  : typeof v === 'string' ? neutre(v) : v);

/* ---------- Les fichiers ---------- */

const apostrophes = (p) => `'${String(p).replace(/[\r\n]/g, '').replace(/'/g, "'\\''")}'`;
/* `!` suivi d'un accent grave, dans un SKILL.md, fait EXÉCUTER la commande au chargement. Le rôle, le sujet ou un chemin
   viennent d'un agent qui a lu des dépôts : aucune de ces formes ne doit sortir, d'où qu'elle vienne. */
function sansCommande(md) {
  let avant; let s = String(md);
  // Jusqu'à stabilité : retirer un `!` peut recoller des accents graves et recréer une forme interdite.
  do {
    avant = s;
    s = s.replace(/!+(?=`)/g, '').replace(/(`{3,}|~{3,})(?:[ \t]*!)+/g, '$1');
  } while (s !== avant);
  return s;
}
const cellule = (s) => uneLigne(s).replace(/\|/g, '\\|');

/* Ce qui a bougé depuis : la commande, dépôt par dépôt. Sans commit connu, on le dit plutôt que d'en inventer un. */
function fraicheur(repos) {
  return repos.map((r) => {
    const sha = /^[0-9a-f]{7,64}$/i.test(String(r.sha || '')) ? r.sha : null;
    if (!sha) return `- **${uneLigne(r.project)}** — ${t('agents.skill.md.no-sha')}`;
    const chemins = (r.paths || []).filter((p) => p && !/[`\r\n]/.test(p));
    const cible = chemins.length && chemins.length <= MAX_CHEMINS ? ` -- ${chemins.map(apostrophes).join(' ')}` : '';
    return `- **${uneLigne(r.project)}** — ${t('agents.skill.md.written-at', { sha: sha.slice(0, 10) })}\n\n  \`\`\`bash\n  git log --oneline ${sha}..HEAD${cible}\n  \`\`\``;
  }).join('\n');
}

function skillMd({ nom, description, agent, repos, avecWorkflows, nonVerifies }) {
  return sansCommande([
    '---', `name: ${nom}`,
    `description: ${JSON.stringify(description)}`,      // une chaîne JSON est une chaîne YAML valide, « : » compris
    '---', '',
    `# ${uneLigne(agent.name)}`, '',
    String(agent.knowledge_prompt || '').trim().split('\n').map((l) => `> ${l}`).join('\n'), '',
    `## ${t('agents.skill.md.use-head')}`, '',
    `1. ${t('agents.skill.md.use-read')}`,
    ...(avecWorkflows ? [`2. ${t('agents.skill.md.use-workflows')}`] : []),
    `${avecWorkflows ? 3 : 2}. ${t('agents.skill.md.use-check')}`, '',
    ...(repos.length ? [`## ${t('agents.skill.md.repos-head')}`, '',
      `| ${t('agents.skill.md.col-repo')} | ${t('agents.skill.md.col-role')} |`, '|---|---|',
      ...repos.map((r) => `| ${cellule(r.project)} | ${cellule(r.role) || '—'} |`), ''] : []),
    // Aucune date : le skill est un fichier versionné, et le commit d'origine dit mieux ce qui a changé.
    ...(repos.length ? [`## ${t('agents.skill.md.age-head')}`, '', t('agents.skill.md.age'), '', fraicheur(repos), ''] : []),
    ...(nonVerifies ? [t('agents.skill.md.unverified', { n: nonVerifies, count: nonVerifies }), ''] : []),
  ].join('\n'));
}

// Un libellé Mermaid entre guillemets : ce qui le fermerait ou serait lu comme du HTML est remplacé.
const libelle = (s) => uneLigne(s).replace(/"/g, "'").replace(/</g, '‹').replace(/>/g, '›').replace(/[;`]/g, ',');
function workflowMd(w) {
  const ids = new Map(w.etapes.map((e, i) => [e.id, `n${i + 1}`]));
  const forme = (e) => (e.type === 'decision' ? ['{"', '"}'] : e.type === 'fin' ? ['(["', '"])'] : ['["', '"]']);
  const preuve = (p) => `\`${uneLigne([p.projet, p.fichier].filter(Boolean).join('/')).replace(/`/g, "'")}${p.ligne ? `:${p.ligne}` : ''}\`${p.ok ? '' : ` ${t('agents.knowledge.unverified-mark')}`}`;
  return [
    `## ${uneLigne(w.nom)}`, '',
    ...(w.but ? [w.but, ''] : []),
    ...(w.declencheur ? [`- **${t('agents.skill.md.trigger')}** : ${w.declencheur}`] : []),
    ...(w.resultat ? [`- **${t('agents.skill.md.result')}** : ${w.resultat}`] : []), '',
    '```mermaid', 'flowchart TD',
    ...w.etapes.map((e) => { const [a, b] = forme(e); return `  ${ids.get(e.id)}${a}${libelle(e.titre)}${b}`; }),
    ...w.transitions.filter((x) => ids.has(x.de) && ids.has(x.vers))
      .map((x) => `  ${ids.get(x.de)} ${x.async ? '-.->' : '-->'}${x.libelle ? `|"${libelle(x.libelle)}"|` : ''} ${ids.get(x.vers)}`),
    '```', '',
    ...w.etapes.flatMap((e, i) => [
      `${i + 1}. **${uneLigne(e.titre)}**${e.explication ? ` — ${uneLigne(e.explication)}` : ''}`,
      ...(e.regles || []).map((r) => `   - ${uneLigne(r)}`),
      ...(e.preuves && e.preuves.length ? [`   - ${e.preuves.map(preuve).join(', ')}`] : []),
    ]),
    ...((w.attention || []).length ? ['', ...w.attention.map((a) => `> ⚠ ${uneLigne(a)}`)] : []), '',
  ].join('\n');
}

/* Ce que les runs ont constaté de faux dans la carte et que personne n'a encore corrigé : le lecteur doit le savoir. */
function ecartsMd(agentId, numero) {
  let l = [];
  try { l = JSON.parse(db.prepare('SELECT gaps_json FROM agent_knowledge WHERE agent_id = ? AND version = ?').get(agentId, numero).gaps_json) || []; } catch { l = []; }
  if (!l.length) return '';
  return `\n\n## ${t('agents.skill.md.gaps-head')}\n\n${l.map((g) => `- ${[g.project, g.path].filter(Boolean).map((x) => `\`${uneLigne(x)}\``).join(' ')} ${uneLigne(g.note)}`.trimEnd()).join('\n')}\n`;
}

const defautDescription = (agent, repos) => {
  const sujet = uneLigne(agent.knowledge_prompt || agent.name).slice(0, 500).replace(/[.\s]+$/, '');
  const noms = repos.slice(0, 8).map((r) => r.project).join(', ');
  return descriptionSkill(t(noms ? 'agents.skill.description' : 'agents.skill.description-no-repo', { name: agent.name, subject: sujet, repos: noms }));
};

/* Les secrets, ligne à ligne : l'écran dit où aller les retirer. */
const alertesDe = (fichiers) => fichiers.flatMap((f) => f.texte.split('\n')
  .flatMap((l, i) => scan.scanner(l).map((x) => ({ fichier: f.nom, ligne: i + 1, type: x.type, extrait: x.extrait })))).slice(0, 20);

const mentionsDe = (fichiers) => fichiers.flatMap((f) => f.texte.split('\n')
  .flatMap((l, i) => (APP.test(l) ? [{ fichier: f.nom, ligne: i + 1 }] : [])));

/** Ce que contiendra l'archive. `nom` et `description` absents : ceux qu'on propose. */
function preparer(source, numero, { nom, description, notes = false, workflows = true } = {}) {
  const v = knowledge.versionDe(source.id, numero);
  if (!v) throw new Error(t('agents.err.version-not-found'));
  if (v.status === 'pending') throw new Error(t('agents.skill.err.pending'));
  if (!String(v.content || '').trim()) throw new Error(t('agents.skill.err.empty'));
  const estLeSujet = (v.repos || []).some((r) => APP.test(r.project));
  const dire = estLeSujet ? (s) => s : neutre;
  const agent = { ...source, name: dire(source.name), knowledge_prompt: dire(source.knowledge_prompt) };
  const repos = (v.repos || []).map((r) => ({ ...r, role: dire(r.role) }));
  const n = nomSkill(nom == null ? agent.name : nom) || (nom == null ? `agent-${agent.id}` : '');
  if (!n) throw new Error(t('agents.skill.err.name'));
  const d = description == null ? defautDescription(agent, repos) : descriptionSkill(description);
  if (!d) throw new Error(t('agents.skill.err.description'));
  const { sans, aDesNotes } = separerNotes(v.content);
  const wfs = v.carte ? (estLeSujet ? v.carte.workflows : wfNeutre(v.carte.workflows)) : [];
  const avecWorkflows = Boolean(workflows && wfs.length);
  const connaissance = (md) => (estLeSujet ? md.replace(RE_ENTETE, '') : sansApp(md));
  const fichiers = [
    { nom: `${n}/SKILL.md`, texte: skillMd({ nom: n, description: d, agent, repos, avecWorkflows, nonVerifies: v.unverified }) },
    { nom: `${n}/references/knowledge.md`, texte: connaissance(`${(notes ? v.content : sans).trim()}\n${ecartsMd(agent.id, v.version)}`) },
    ...(avecWorkflows ? [{ nom: `${n}/references/workflows.md`, texte: `# ${t('agents.skill.md.workflows-head')}\n\n${wfs.map(workflowMd).join('\n')}` }] : []),
  ];
  return { nom: n, description: d, notes: aDesNotes, workflows: wfs.length, fichiers, alertes: alertesDe(fichiers), mentions: mentionsDe(fichiers) };
}

function construire(agent, numero, opts) {
  const p = preparer(agent, numero, opts);
  return { nom: `${p.nom}.zip`, buffer: zipper(p.fichiers.map((f) => ({ nom: f.nom, data: Buffer.from(f.texte, 'utf8') }))) };
}

module.exports = { preparer, construire, separerNotes, nomSkill, sansApp, sansCommande };
