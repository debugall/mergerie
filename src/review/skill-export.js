'use strict';
/* EXPORTER LE REVIEWER EN SKILL AUTONOME.
 *
 * Ce que l'application fait d'une merge request — le gabarit de review de l'équipe, les règles de review
 * configurées, la note sur 10 — tient dans un prompt et un diff. Un skill Claude Code, UN SEUL FICHIER
 * `SKILL.md`, reproduit donc la même review sur la branche courante de n'importe quel dépôt cloné :
 * `/branch-review [cible]`. Aucun script, aucune dépendance : l'agent lance lui-même les deux commandes
 * git dont il a besoin (le diff `cible...courante`, les messages de commit qui tiennent lieu d'intention).
 *
 * Le skill est AUTONOME et ne nomme pas l'application : qui le reçoit n'a pas à savoir d'où il vient,
 * et son texte doit se lire seul. Il porte le prompt que `review/reviewer.js` enverrait (`prompt_review`
 * de la configuration, le chemin du diff rempli, `{source}`/`{target}`/`{project}` laissés à l'agent),
 * les règles actives avec leur condition et leur portée, la consigne de note et la consigne de sortie,
 * le contrôle des constats avant de noter et la passe sécurité quand leurs réglages les activent, l'explication en option. Rien de plus : pas de section sur ce qui manque — le skill dit ce qu'il fait.
 * L'archive porte un second skill, `branch-converge`, la boucle de convergence, qui applique le premier à chaque passe.
 * Pur : ce module lit la configuration et la base, n'écrit rien. */
const db = require('../db');
const { zipper } = require('../core/zip');
const { t } = require('../core/i18n');
const prompts = require('../core/prompts');

const NOM = 'branch-review';
const NOM_CONVERGE = 'branch-converge';
const DOSSIER = '.branch-review';
/* Le rapport est RANGÉ, pas jeté : un sous-dossier au nom de la branche relue, un fichier daté à la
   seconde — deux reviews de la même branche se succèdent sans s'écraser. Le diff, lui, est effacé à la fin.
   `<branche>` et `<date>` sont écrits tels quels : l'agent les remplace (nom de la branche courante, les
   `/` devenus `-` ; date au format AAAA-MM-JJ-HH-mm-ss). */
const FICHIERS = {
  diff: `${DOSSIER}/diff.patch`,
  brouillon: `${DOSSIER}/brouillon.md`,
  rapport: `${DOSSIER}/<branche>/<branche>-<date>.md`,
  explication: `${DOSSIER}/<branche>/<branche>-<date>-explication.md`,
  bilan: `${DOSSIER}/<branche>/<branche>-<date>-convergence.md`,
};

/* LES CHEMINS QUI RÈGLENT LES AGENTS, en motifs git écrits par le code — jamais recopiés à la main dans un texte, où ils
   divergeraient : à toute profondeur, sans casse (`:(top,icase,glob)`, valable lancé d'un sous-dossier), le dossier
   lui-même compris (lien symbolique, sous-module). Les fichiers d'instructions des CLI pris en charge, plus ceux que
   l'application tient pour sensibles (`data/configagent.js`, SENSIBLE — un test garde l'alignement). */
const CONFIG_DOSSIERS = ['.claude', '.agents', '.github', '.copilot', '.gemini', '.codex'];
const CONFIG_FICHIERS = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', 'AGENTS.override.md', 'GEMINI.md', '.mcp.json'];
const motifs = (dossiers, fichiers = []) => [
  ...dossiers.flatMap((d) => [`':(top,icase,glob)**/${d}'`, `':(top,icase,glob)**/${d}/**'`]),
  ...fichiers.map((f) => `':(top,icase,glob)**/${f}'`),
].join(' ');
const MOTIFS_CONFIG = motifs(CONFIG_DOSSIERS, CONFIG_FICHIERS);
/* Les dossiers où une commande du CLI se redéfinit : ceux de la passe sécurité de l'application, cherchés à la racine
   (liens et fichiers non suivis compris) ET à toute profondeur dans l'arbre suivi. */
const commandeRedefinissable = () => {
  const dossiers = require('./securite').DOSSIERS_REDEFINISSANTS;
  return `cd "$(git rev-parse --show-toplevel)" && { ls -d ${dossiers.join(' ')} 2>/dev/null; git ls-files -- ${motifs(dossiers)}; }`;
};

/* Une valeur du front matter, toujours entre guillemets doubles : un « : » ou un « # » nu dans la phrase
   est une erreur YAML, et le skill ne se charge pas. */
const yaml = (texte) => `"${String(texte || '').replace(/\s*\n\s*/g, ' ').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const remplir = (tpl, vars) => String(tpl || '').replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));

/* Le gabarit effectif : celui de la configuration, sinon le défaut livré dans la langue configurée. */
const gabarit = (cfg, champ) => prompts.gabarit(champ, cfg);

/* Les règles de review actives, avec leur condition et leur portée, telles que `reviewer.js` les
   applique : par fragment de branche OU par motif de chemin, limitées ou non à un dépôt ou un groupe. */
function regles() {
  return db.prepare(`SELECT r.id, r.label, r.branch_match, r.path_match, r.content, repo.project, g.name AS group_name
    FROM review_rule r LEFT JOIN repo ON repo.id = r.repo_id LEFT JOIN repo_group g ON g.id = r.group_id
    WHERE r.enabled = 1 ORDER BY r.id`).all();
}

function blocRegles(liste, lang) {
  if (!liste.length) return t('settings.skill.rules.none');
  const lignes = liste.map((r) => {
    const conditions = [];
    if (r.branch_match) conditions.push(t('settings.skill.rules.branch', { fragment: r.branch_match }));
    if (r.path_match) conditions.push(t('settings.skill.rules.path', { glob: r.path_match }));
    const portee = r.project ? t('settings.skill.rules.scope-repo', { project: r.project })
      : (r.group_name ? t('settings.skill.rules.scope-group', { name: r.group_name }) : t('settings.skill.rules.scope-all'));
    return `- ${conditions.join(` ${lang === 'fr' ? 'OU' : 'OR'} `)} · ${portee}\n  ${String(r.content).trim().replace(/\n/g, '\n  ')}`;
  });
  return `${t('settings.skill.rules.head')}\n\n${lignes.join('\n')}`;
}

/* Le prompt de review tel que l'application l'enverrait : le chemin du diff et celui du rapport remplis,
   les variables de branche et de projet laissées à l'agent (connues au moment de la review seulement),
   le titre et la description de merge request renvoyés à l'intention lue dans les commits. */
/* `brouillon` : avec le contrôle des constats, la review écrit d'abord un brouillon — le rapport final vient après. */
function promptReview(cfg, { brouillon = false } = {}) {
  const vars = {
    diff_file: FICHIERS.diff, lines_file: FICHIERS.diff, out_file: brouillon ? FICHIERS.brouillon : FICHIERS.rapport,
    title: t('settings.skill.var.title'), description: t('settings.skill.var.description'),
  };
  return remplir(gabarit(cfg, 'prompt_review'), vars);
}

/* LE CONTRÔLE DES CONSTATS AVANT DE NOTER (`review_check_findings`, comme `review/controle-constats.js`) : le premier
   rapport est un brouillon ; chaque constat est contrôlé, mécaniquement puis par un agent séparé qui le tient pour
   FAUX jusqu'à preuve dans le code — la consigne de l'application, mot pour mot —, et le rapport est réécrit, sa note
   refaite sur ce qui reste. Dans un skill, l'agent séparé est un sous-agent en lecture seule. */
function etapeControle(cfg) {
  const consigne = t('review.check.prompt', {
    list: t('settings.skill.check.list'), n: t('settings.skill.check.n'),
    diff: FICHIERS.diff, lines: FICHIERS.diff, draft: FICHIERS.brouillon, severites: require('./controle-constats').gravites(cfg.review_severity_notes),
    start: '<<<VERDICTS', end: 'VERDICTS>>>',
  })
    /* La consigne de l'application cite deux fichiers, le diff et sa version numérotée ; le skill n'a que le diff :
       « (numéroté dans <le même fichier>) » annoncerait des numéros qui n'y sont pas. */
    .replace(` (${t('settings.skill.check.numerote', { lines: FICHIERS.diff })})`, '');
  return [
    `## ${t('settings.skill.check.head')}`,
    '',
    t('settings.skill.check.body', { draft: FICHIERS.brouillon }),
    '',
    '```text',
    consigne,
    '```',
    '',
    t('settings.skill.check.final', { draft: FICHIERS.brouillon }),
    '',
    `- ${t('settings.skill.output', { file: FICHIERS.rapport, dossier: DOSSIER, diff: FICHIERS.diff })}`,
    '',
  ];
}

/* LA PASSE SÉCURITÉ (`review_security`, comme `review/securite.js`) : un second avis, indépendant, en lecture seule,
   qui ne cherche que des failles exploitables introduites par la branche. Sous Claude Code et Copilot, la commande
   `/security-review` du CLI — mais elle compare à la branche par défaut, pas à la cible : le périmètre est donc
   toujours imposé après elle, comme dans l'application. Ailleurs, la consigne de l'application, mot pour mot. Ses
   constats ne sont ni contrôlés ni notés : une section à la fin du rapport, que la convergence corrige avec le reste. */
function etapeSecurite(n) {
  const consigne = `${t('review.security.prompt')}\n\n${t('settings.skill.sec.scope', { diff: FICHIERS.diff })}\n\n${t('settings.skill.sec.format')}`;
  return [
    `## ${t('settings.skill.sec.head', { n })}`,
    '',
    t('settings.skill.sec.body', { diff: FICHIERS.diff, verif: commandeRedefinissable() }),
    '',
    '```text',
    consigne,
    '```',
    '',
    t('settings.skill.sec.final', { title: t('review.security.title'), prefix: t('review.security.prefix').trim(), none: t('review.security.none'), diff: FICHIERS.diff }),
    '',
  ];
}

function skillMd(cfg, { lang = 'fr' } = {}) {
  const liste = regles();
  const explication = cfg.review_explain !== '0';
  const controle = cfg.review_check_findings !== '0';
  const securite = cfg.review_security === '1';
  let etape = controle ? 4 : 3;   // la prochaine étape après la review et son contrôle
  const sections = [
    '---',
    `name: ${NOM}`,
    `description: ${yaml(t('settings.skill.desc'))}`,
    /* LA REVIEW TOURNE DANS UN SOUS-AGENT NEUF, quel que soit l'appelant : sous Claude Code, `context: fork` l'impose
       (sans la conversation de l'appelant), `background: false` fait attendre son rapport. C'est le verrou qui empêche
       la boucle de convergence de se noter elle-même. Copilot, Gemini et Codex ignorent ces champs : là, la
       délégation est la consigne de `branch-converge`, qui s'arrête plutôt que de relire elle-même. */
    'context: fork',
    'agent: general-purpose',
    'background: false',
    '---',
    '',
    `# ${t('settings.skill.title')}`,
    '',
    t('settings.skill.intro'),
    '',
    `## ${t('settings.skill.args.head')}`,
    '',
    t('settings.skill.args.body', { name: NOM }),
    '',
    `## ${t('settings.skill.step1.head')}`,
    '',
    t('settings.skill.step1.body', { diff: FICHIERS.diff, dossier: DOSSIER }),
    '',
    `## ${t('settings.skill.step2.head')}`,
    '',
    t('settings.skill.step2.body'),
    '',
    '```text',
    promptReview(cfg, { brouillon: controle }),
    '```',
    '',
    `### ${t('settings.skill.intent.head')}`,
    '',
    t('settings.skill.intent.body'),
    '',
    `### ${t('settings.skill.rules.title')}`,
    '',
    blocRegles(liste, lang),
    '',
    `### ${t('settings.skill.exec.head')}`,
    '',
    t('settings.skill.exec.intro'),
    '',
    `- ${t('settings.skill.lines')}`,
    `- ${t('settings.skill.note')}`,
    `- ${controle ? t('settings.skill.output.draft', { draft: FICHIERS.brouillon }) : t('settings.skill.output', { file: FICHIERS.rapport, dossier: DOSSIER, diff: FICHIERS.diff })}`,
    '',
  ];
  if (controle) sections.push(...etapeControle(cfg));
  if (securite) sections.push(...etapeSecurite(etape++));
  if (explication) {
    sections.push(
      `## ${t('settings.skill.step3.head', { n: etape })}`,
      '',
      t('settings.skill.step3.body', { file: FICHIERS.explication }),
      '',
      '```text',
      remplir(gabarit(cfg, 'prompt_explain'), { diff_file: FICHIERS.diff, lines_file: FICHIERS.diff, out_file: FICHIERS.explication }),
      '```',
      '',
    );
  }
  /* LE DIFF S'EFFACE À LA FIN, une fois, après la dernière étape qui le lit — pas à la sortie du rapport, que la
     passe sécurité et l'explication suivent : « supprime le diff » puis « lis le diff » se contredisaient. */
  sections.push(`## ${t('settings.skill.fin.head')}`, '', t('settings.skill.fin.body', { diff: FICHIERS.diff }), '');
  return sections.join('\n');
}

/* LA BOUCLE DE CONVERGENCE EN SKILL (`review/converge.js`) : review, correction, commit, re-review, jusqu'au seuil,
   à la régression ou au plafond — mêmes arrêts, même seuil et même plafond par défaut que l'application. Elle NE
   RECOPIE PAS la review : chaque passe applique le skill `branch-review`, livré dans la même archive, par un
   sous-agent neuf — celui qui corrige ne se note pas. La correction est le gabarit `prompt_fix` (« Faire corriger
   par l'IA »), le rapport renvoyé à son fichier. Seul écart voulu : rien n'est poussé — le skill prépare, l'humain
   valide. Les constats rejetés à la main et les décisions de chantier, propres à une MR de l'application, n'y sont pas. */
function convergeMd(cfg) {
  const { threshold, maxPasses } = require('./converge').convergeDefaults(cfg);
  /* La boucle ne parle que de ce que le skill de review porte : pas de « section Passe sécurité » ni
     d'« explication optionnelle » quand leurs réglages sont éteints — même lecture que `skillMd`. */
  const vars = {
    review: NOM, name: NOM_CONVERGE, threshold, max: maxPasses, dossier: DOSSIER, bilan: FICHIERS.bilan, motifs: MOTIFS_CONFIG,
    sansExplication: cfg.review_explain !== '0' ? t('settings.skill.conv.sans-explication') : '',
    avantSecurite: cfg.review_security === '1' ? t('settings.skill.conv.avant-securite', { title: t('review.security.title') }) : '',
  };
  const correction = remplir(gabarit(cfg, 'prompt_fix'), { report: t('settings.skill.conv.report') });
  return [
    '---',
    `name: ${NOM_CONVERGE}`,
    `description: ${yaml(t('settings.skill.conv.desc', vars))}`,
    '---',
    '',
    `# ${t('settings.skill.conv.title')}`,
    '',
    t('settings.skill.conv.intro', vars),
    '',
    `## ${t('settings.skill.conv.args.head')}`,
    '',
    t('settings.skill.conv.args.body', vars),
    '',
    `## ${t('settings.skill.conv.pre.head')}`,
    '',
    t('settings.skill.conv.pre.body', vars),
    '',
    `## ${t('settings.skill.conv.review.head')}`,
    '',
    t('settings.skill.conv.review.body', vars),
    '',
    `## ${t('settings.skill.conv.loop.head')}`,
    '',
    t('settings.skill.conv.loop.body', vars),
    '',
    '```text',
    correction,
    '```',
    '',
    t('settings.skill.conv.loop.after', vars),
    '',
    `## ${t('settings.skill.conv.end.head')}`,
    '',
    t('settings.skill.conv.end.body', vars),
    '',
  ].join('\n');
}

/* Les fichiers des skills, puis l'archive — deux dossiers, `branch-review/` et `branch-converge/`, à poser ensemble
   dans `.claude/skills/` : le second applique le premier. */
function fichiers(cfg, opts = {}) {
  return [
    { nom: `${NOM}/SKILL.md`, data: Buffer.from(skillMd(cfg, opts), 'utf8') },
    { nom: `${NOM_CONVERGE}/SKILL.md`, data: Buffer.from(convergeMd(cfg, opts), 'utf8') },
  ];
}
function construire(cfg, opts = {}) {
  const liste = fichiers(cfg, opts);
  return { nom: `${NOM}.zip`, buffer: zipper(liste), fichiers: liste.map((f) => f.nom) };
}

module.exports = { NOM, NOM_CONVERGE, DOSSIER, FICHIERS, MOTIFS_CONFIG, CONFIG_DOSSIERS, CONFIG_FICHIERS, fichiers, construire, skillMd, convergeMd, promptReview, regles };
