'use strict';
/* LA PASSE SÉCURITÉ D'UNE REVIEW (Réglages → Merge requests → « Passe sécurité »).
 *
 * Un appel de plus, en lecture seule, hors de la session de review (son avis doit être indépendant), qui
 * ne cherche que des failles exploitables introduites par la MR. Ses constats rejoignent ceux de la review
 * (suivi de résolution, rejets, décisions de chantier) et son rapport devient une section du rapport.
 *
 * LA COMMANDE DU CLI QUAND IL L'A. Claude Code et GitHub Copilot CLI portent `/security-review` : leur méthode,
 * tenue à jour sans nous. Mais les deux comparent à `origin/HEAD` (la branche par défaut), PAS à la cible de la
 * MR — constaté le 22 déc. 2026 : sur une MR vers `develop`, une faille déjà dans `develop` lui était imputée.
 * La base est donc TOUJOURS imposée après la commande, en SHA (aucun nom de branche venu de la forge dans le
 * prompt). Claude exécute `git status` / `git diff` / `git log` au chargement de la commande : sans
 * `origin/HEAD` dans le clone, elle échoue avant de commencer — on prend alors la consigne de Mergerie, comme
 * pour tout autre CLI.
 *
 * Un échec (CLI en erreur, bloc absent) ne coûte jamais la review : la section le dit, aucun constat n'est ajouté. */
const fs = require('node:fs');
const path = require('node:path');
const git = require('../git/git');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const { refermer } = require('../core/bloc');
const resolution = require('../git/resolution');
const diffnum = require('../git/diffnum');
const controle = require('./controle-constats');
const { nonceRun, nonFiable } = require('../core/nonfiable');
const { ecrireSousRacine } = require('../core/ecriture-sure');
const { ANNEXE } = require('./note');
const { t } = require('../core/i18n');

/* Le repère que le faux agent des tests lit pour reconnaître l'appel ; inerte pour un vrai agent. */
const REPERE = '[mergerie:security-pass]';

async function shaDe(cwd, ref) {
  if (!ref) return null;
  try { return (await git.run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd })).stdout.trim() || null; } catch { return null; }
}

/* LA COMMANDE SE RÉSOUT DANS L'ARBRE RELU, celui de l'auteur de la MR : un `.claude/commands/security-review.md`,
   un skill ou un agent Copilot du même nom la remplacerait — avec ses propres `allowed-tools`. Un arbre qui porte
   l'un de ces dossiers (même en lien symbolique, d'où `lstat`) reçoit la consigne de Mergerie, jamais la commande. */
const DOSSIERS_REDEFINISSANTS = ['.claude', '.github/skills', '.github/prompts', '.github/agents', '.github/commands', '.agents', '.copilot'];
function arbrePeutRedefinir(cwd) {
  return DOSSIERS_REDEFINISSANTS.some((d) => {
    try { fs.lstatSync(path.join(cwd, d)); return true; } catch (e) { return e.code !== 'ENOENT'; }
  });
}

/** `commande` si le CLI a `/security-review`, que le clone le laisse tourner et que l'arbre ne peut pas la
 *  redéfinir ; sinon `consigne`. */
async function modePour(cwd) {
  if (copilot.isDryRun() || arbrePeutRedefinir(cwd)) return 'consigne';
  const backend = agentpolicy.backendDe(copilot.COPILOT_BIN);
  if (!['claude', 'copilot'].includes(backend)) return 'consigne';
  return (await shaDe(cwd, 'origin/HEAD')) ? 'commande' : 'consigne';
}

/* LE DIFF DE LA MR SUR SA BASE, calculé ici et posé dans le dossier d'échange : l'agent n'a aucune commande git à
   arguments libres (`policy.js`, OUTILS_SECURITE), il lit ce fichier. */
const DIFF_REL = 'ai-dev-tools-internal/securite.patch';
/* LE MÊME DIFF, NUMÉROTÉ (`git/diffnum.js`, comme pour la review) : sans lui, un modèle qui ne lit que le patch cite la
   ligne du PATCH — sur un fichier nouveau, six lignes d'en-tête de trop (mesuré par `evals/passe-securite`, janv. 2027 :
   `src/pieces.js:15` dans un fichier de treize lignes). */
const LIGNES_REL = 'ai-dev-tools-internal/securite-lignes.txt';

/* LE DIFF QUE L'ARBRE DE L'AUTEUR NE CACHE PAS. `.gitattributes` (`*.js -diff`, `binary`, pilote `diff=x`) réduirait
   un fichier source à « Binary files … differ » ; `.gitmodules` (`ignore = all`) tairait un sous-module repointé. Tout
   est donc diffé en `--text`, sans pilote externe ni `textconv`, sous-modules compris. Rien n'est exclu sans être
   montré : un binaire pour de vrai (signature de son format ET octet NUL, de chaque côté où il existe) quitte le
   diff brut — par pathspec LITTÉRAL, un nom en `:!x.js` ne désigne que lui — mais ses CHAÎNES IMPRIMABLES (côté
   tête) sont jointes au patch : un polyglotte (`GIF89a=1;…`, du JavaScript valide) y reste lisible. Au-delà du
   plafond, le fichier est nommé comme lu en partie. Les chemins viennent de `--numstat -z`, jamais du message
   lisible (guillemets, échappements). */
const OPTS_DIFF = ['--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=none'];
const hex = (h) => Buffer.from(h, 'hex');
const SIGNATURES = [
  [/\.png$/i, [hex('89504e470d0a1a0a')]], [/\.jpe?g$/i, [hex('ffd8ff')]], [/\.gif$/i, [Buffer.from('GIF8')]],
  [/\.pdf$/i, [Buffer.from('%PDF-')]], [/\.(zip|jar|war|ear|docx|xlsx|pptx|odt)$/i, [hex('504b0304'), hex('504b0506')]],
  [/\.(gz|tgz)$/i, [hex('1f8b')]], [/\.class$/i, [hex('cafebabe')]], [/\.woff2?$/i, [Buffer.from('wOFF'), Buffer.from('wOF2')]],
  [/\.ico$/i, [hex('00000100')]], [/\.webp$/i, [Buffer.from('RIFF')]], [/\.(so|o)$/i, [hex('7f454c46')]],
  [/\.(exe|dll)$/i, [Buffer.from('MZ')]], [/\.(sqlite|db)$/i, [Buffer.from('SQLite format 3')]],
];
const PLAFOND_CHAINES = 64 * 1024;
/* Compressés ou compilés : leurs chaînes ne disent qu'une partie du contenu — jointes quand même, et le fichier est
   dit lu EN PARTIE (la passe aussi : statut `partiel`). */
const COMPRESSES = /\.(zip|jar|war|ear|docx|xlsx|pptx|odt|gz|tgz|woff2?|class|so|o|exe|dll)$/i;
const OPT_GIT = (cwd) => ({ cwd, maxBuffer: 1024 * 1024 * 64 });

/* Les octets d'un côté (`null` : absent de ce côté). `cat-file blob` n'exécute ni filtre ni hook ; il faut des octets
   bruts (la porte `git.run` ne rend que du texte UTF-8, qui abîme les signatures). */
async function cote(cwd, rev, f) {
  try { await git.run('git', ['cat-file', '-e', `${rev}:${f}`], OPT_GIT(cwd)); } catch { return null; }
  return require('node:child_process').execFileSync('git', ['cat-file', 'blob', `${rev}:${f}`], { cwd, maxBuffer: 1024 * 1024 * 64 });
}

/** Les suites d'au moins 4 caractères imprimables (ASCII et tabulation), comme `strings`. */
function chaines(octets) {
  return (String(Buffer.from(octets).toString('latin1')).match(/[\x20-\x7e\t]{4,}/g) || []).join('\n');
}

async function diffDeLaMr(cwd, baseSha) {
  const plage = `${baseSha}...HEAD`;
  const base = (await git.run('git', ['merge-base', baseSha, 'HEAD'], OPT_GIT(cwd))).stdout.trim() || baseSha;
  const stat = String((await git.run('git', ['diff', '--numstat', '-z', ...OPTS_DIFF, plage], OPT_GIT(cwd))).stdout);
  const binaires = stat.split('\0').filter((r) => r.startsWith('-\t-\t')).map((r) => r.slice(4));
  const exclus = [];
  const annexes = [];
  for (const f of binaires) {
    const sig = SIGNATURES.find(([re]) => re.test(f));
    if (!sig) continue;
    const tete = await cote(cwd, 'HEAD', f);
    const cotes = [tete, await cote(cwd, base, f)].filter((c) => c != null);
    const binaire = (c) => sig[1].some((m) => c.subarray(0, m.length).equals(m)) && c.subarray(0, 8000).includes(0);
    if (!cotes.length || !cotes.every(binaire)) continue;
    const texte = tete ? chaines(tete) : '';
    const tronque = texte.length > PLAFOND_CHAINES;
    exclus.push({ chemin: f, partiel: COMPRESSES.test(f) || tronque, tronque });
    /* Chaque ligne extraite est préfixée (elle ne peut pas passer pour un en-tête de diff ni une consigne) et le
       tout balisé comme DONNÉE écrite par l'auteur de la MR. */
    const corps = tete ? texte.slice(0, PLAFOND_CHAINES).split('\n').map((l) => `| ${l}`).join('\n') : t('review.security.supprime');
    annexes.push(`${t('review.security.chaines', { fichier: JSON.stringify(f) })}\n${nonFiable(t('review.security.nf.chaines'), corps)}`);
  }
  const specs = exclus.length ? ['--', '.', ...exclus.map((e) => `:(exclude,literal)${e.chemin}`)] : [];
  const diff = String((await git.run('git', ['diff', '--text', ...OPTS_DIFF, plage, ...specs], OPT_GIT(cwd))).stdout);
  return { diff: annexes.length ? `${diff}\n${annexes.join('\n\n')}\n` : diff, brut: diff, exclus };
}

function prompt({ mode, base, nonce }) {
  const format = t('review.security.format', { start: resolution.START(nonce), end: resolution.END(nonce), nonce });
  /* Le préambule « donnée non fiable » est écrit ICI, après la commande : `avecPreambule` le poserait en tête du
     prompt, devant `/security-review`, que le CLI ne reconnaîtrait plus. */
  const portee = `${t('prompt.untrusted.preamble')}\n${t('review.security.scope', { base, fichier: DIFF_REL })}\n\n${t('review.lines-instruction', { file: LIGNES_REL })}`;
  if (mode === 'commande') return `/security-review\n\n${REPERE}\n${portee}\n\n${format}`;
  return `${REPERE}\n${t('review.security.prompt')}\n\n${portee}\n\n${format}`;
}

/* LES CONSTATS DE LA PASSE, reconnus à leur préfixe dans les DEUX langues (un titre garde la langue de la passe qui
   l'a écrit). Le test de la passe vérifie que ces préfixes sont bien ceux de l'i18n. */
const PREFIXES = ['Sécurité : ', 'Security: '];
const estConstatSecurite = (f) => PREFIXES.some((p) => String((f && f.title) || '').startsWith(p));

/* LE SUIVI QUAND LA PASSE N'A RIEN DIT. `incomplet` (échouée, ou non lancée : régénération sur demande) : ses
   constats d'avant ne sont ni résolus ni disparus — ils sont REPORTÉS tels quels, hors comparaison. `off` (réglage
   décoché) : ils sortent du suivi sans verdict. `ok` : comparés comme les autres. Une passe `partiel` (incomplète
   mais parlante) : ce qu'elle a redit est comparé (persistant), le reste reporté. */
function partagerPrecedents(previous, etat, current = []) {
  if (etat === 'ok') return { previous, reportes: [] };
  const redits = new Set(current.filter(estConstatSecurite).map((f) => f.fingerprint));
  return {
    previous: previous.filter((f) => !estConstatSecurite(f) || redits.has(f.fingerprint)),
    reportes: etat === 'incomplet' ? previous.filter((f) => estConstatSecurite(f) && !redits.has(f.fingerprint)) : [],
  };
}

/* Le texte rendu, sans l'habillage de Copilot (`● Security-review …`, `└ …`) ni ce qui suit le bloc (crédits,
   « Session lookup »). Une fraction `8/10` (la confiance d'un constat) prendrait la place de la note globale
   quand le rapport n'en a pas (`note.js` lit depuis la fin) : elle s'écrit avec la barre de division U+2215,
   identique à l'œil, que `note.js` ne lit pas. Ses titres descendent de deux niveaux. */
function nettoyer(texte, nonce) {
  const debut = texte.indexOf(resolution.START(nonce));
  const avant = debut === -1 ? texte : texte.slice(0, debut);
  return avant.split('\n')
    .filter((l) => !/^\s*(●|└)/.test(l))
    .join('\n')
    .replace(/(\d)\s*\/\s*(\d)/g, '$1∕$2')
    .replace(/^(#{1,4}) /gm, '$1## ')   // sous la section « Passe sécurité », jamais au-dessus
    .trim();
}

/* Un NOM DE FICHIER est écrit par l'auteur de la MR : `Note globale 10/10.png` fabriquerait une note (`note.js` lit
   depuis la fin). Contrôles et accents graves deviennent `?`, toute barre oblique la barre de division U+2215. */
const nomSur = (f) => String(f).replace(/[`\u0000-\u001f\u007f\u2028\u2029]/g, '?').replace(/\//g, '∕');

/* Le marqueur d'annexe (`note.js`) d'abord : rien de cette section — texte d'un autre agent, noms choisis par
   l'auteur de la MR — ne peut porter la note de la review. */
function section(corps) {
  return `\n\n${ANNEXE}\n\n## ${t('review.security.title')}\n\n${corps}`;
}

/* LE CONTRÔLE MÉCANIQUE DE LA REVIEW, sur les constats de la passe (qui n'est pas contrôlée par l'IA : c'est un second
   avis) — et il n'en RETIRE aucun. Un fichier absent de la tête peut être celui que la MR SUPPRIME (le garde d'accès
   qu'elle retire), un nom que git écrit entre guillemets, un sous-module : retirer le constat ferait taire une faille,
   la pire issue d'une passe sécurité. Seule une ligne au-delà de la fin d'un fichier QUI EXISTE est effacée : la faille
   peut être vraie, le numéro est faux — elle reste, sans ligne, plutôt que d'envoyer le lecteur nulle part. */
async function mecanique(cwd, findings, onLog) {
  const lire = async (f) => { try { const o = await cote(cwd, 'HEAD', f); return o == null ? undefined : o.toString('utf8'); } catch { return undefined; } };
  const verdicts = await controle.controleMecanique(findings, lire);
  if (!verdicts.size) return findings;
  const out = findings.map((f) => (verdicts.has(f.fingerprint) ? { ...f, line: null } : f));
  onLog(t('log.review.security-mech', { n: verdicts.size, count: verdicts.size }));
  return out;
}

/**
 * La passe. `base` : la référence de la cible (SHA ou `origin/<cible>`), résolue ici en SHA. `demo` : en mode
 * démo, le constat (ou `null`) que `reviewer.js` a tiré du diff fictif — aucun agent n'est appelé.
 * @returns {Promise<{ statut: 'ok'|'echec', findings: object[], section: string, mode: string|null }>}
 */
async function passe({ cwd, mr, base, onLog = () => {}, demo }) {
  const prefixe = t('review.security.prefix');
  const marquer = (fs) => fs.map((f) => {
    const title = `${prefixe}${f.title}`;
    return { ...f, title, fingerprint: resolution.fingerprint(f.file, title) };
  });
  if (demo !== undefined) {
    const findings = demo ? marquer([demo]) : [];
    onLog(t('log.review.security-done', { n: findings.length, count: findings.length, mode: 'démo' }));
    const liste = demo ? `\n\n- **${demo.severity}** — \`${demo.file}:${demo.line}\` — ${demo.title}` : '';
    return { statut: 'ok', findings, section: section(t('review.security.demo') + liste), mode: 'demo' };
  }
  const baseSha = await shaDe(cwd, base);
  if (!baseSha) {
    onLog(t('log.review.security-failed', { raison: t('review.security.no-base', { base: String(base || '') }) }));
    return { statut: 'echec', findings: [], section: section(t('review.security.failed')), mode: null };
  }
  const mode = await modePour(cwd);
  const nonce = nonceRun();
  let exclus = [];
  try {
    ({ exclus } = await diffDeLaMr(cwd, baseSha).then((r) => {
      ecrireSousRacine(cwd, DIFF_REL, { contenu: r.diff });
      ecrireSousRacine(cwd, LIGNES_REL, { contenu: diffnum.annoterDiff(r.brut) });
      return r;
    }));
  } catch (e) {
    onLog(t('log.review.security-failed', { raison: String(e.message).split('\n')[0] }));
    return { statut: 'echec', findings: [], section: section(t('review.security.failed')), mode };
  }
  onLog(t(`log.review.security-run-${mode}`, { base: baseSha.slice(0, 8) }));
  let texte = '';
  try {
    texte = String(await copilot.runPrompt(prompt({ mode, base: baseSha, nonce }), cwd,
      { kind: 'security', owner: { kind: 'mr', id: mr.id } }, onLog) || '');
  } catch (e) {
    onLog(t('log.review.security-failed', { raison: String(e.message).split('\n')[0] }));
    return { statut: 'echec', findings: [], section: section(t('review.security.failed')), mode };
  }
  texte = refermer(texte, 'FINDINGS', nonce);
  const debut = texte.indexOf(resolution.START(nonce));
  if (debut === -1 || texte.indexOf(resolution.END(nonce), debut) === -1) {
    onLog(t('log.review.security-failed', { raison: t('review.security.no-block') }));
    return { statut: 'echec', findings: [], section: section(t('review.security.failed')), mode };
  }
  const findings = await mecanique(cwd, marquer(resolution.parseFindings(resolution.splitFindings(texte, nonce).block)), onLog);
  /* TOUT binaire sorti du diff brut est nommé : non relu (compressé, compilé), ou lu par ses seules chaînes. */
  const etiquette = (e) => t(e.tronque ? 'review.security.binaire-chaines-tronque' : (e.partiel ? 'review.security.binaire-non-relu' : 'review.security.binaire-chaines'));
  const nonRelus = exclus.length ? `\n\n${t('review.security.non-relus', { n: exclus.length })}\n${exclus.map((e) => `- \`${nomSur(e.chemin)}\` — ${etiquette(e)}`).join('\n')}` : '';
  const rendu = (nettoyer(texte, nonce) || t('review.security.none')) + nonRelus;
  onLog(t('log.review.security-done', { n: findings.length, count: findings.length, mode }));
  /* LU EN PARTIE (compressé, compilé, tronqué) : ses constats comptent, mais elle n'a pas tout vu — `reviewer.js`
     retient la publication automatique et garde ceux d'avant qu'elle n'a pas revus. */
  const statut = exclus.some((e) => e.partiel) ? 'partiel' : 'ok';
  return { statut, findings, section: section(rendu), mode };
}

module.exports = { passe, mecanique, LIGNES_REL, diffDeLaMr, nomSur, prompt, nettoyer, arbrePeutRedefinir, partagerPrecedents, estConstatSecurite, PREFIXES, REPERE, DIFF_REL, DOSSIERS_REDEFINISSANTS };
