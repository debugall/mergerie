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
const resolution = require('../git/resolution');
const { nonceRun } = require('../core/nonfiable');
const { ecrireSousRacine } = require('../core/ecriture-sure');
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

/* LE DIFF QUE `.gitattributes` NE CACHE PAS. L'arbre relu est celui de l'auteur : `*.js -diff` (ou `binary`, ou un
   pilote `diff=x`) réduirait un fichier source à « Binary files … differ », et la faille passerait sans être lue.
   Pas de pilote externe ni de `textconv` ; un fichier déclaré binaire mais SANS octet NUL dans ses 8 000 premiers
   (l'heuristique de git lui-même) est rediffé en `--text`. Les vrais binaires restent résumés. */
const OPTS_DIFF = ['--no-ext-diff', '--no-textconv'];
async function diffDeLaMr(cwd, baseSha) {
  const plage = `${baseSha}...HEAD`;
  const brut = (await git.run('git', ['diff', ...OPTS_DIFF, plage], { cwd, maxBuffer: 1024 * 1024 * 64 })).stdout;
  const binaires = [...String(brut).matchAll(/^Binary files (?:a\/(.+?)|\/dev\/null) and (?:b\/(.+?)|\/dev\/null) differ$/gm)]
    .map((m) => m[2] || m[1]).filter(Boolean);
  const caches = [];
  for (const f of binaires) {
    let contenu = null;
    try { contenu = String((await git.run('git', ['cat-file', 'blob', `HEAD:${f}`], { cwd, maxBuffer: 1024 * 1024 * 64 })).stdout); } catch { /* supprimé */ }
    if (contenu && !contenu.slice(0, 8000).includes('\u0000')) caches.push(f);   // un octet NUL survit au décodage
  }
  if (!caches.length) return brut;
  const texte = (await git.run('git', ['diff', '--text', ...OPTS_DIFF, plage, '--', ...caches], { cwd, maxBuffer: 1024 * 1024 * 64 })).stdout;
  return `${brut}\n${texte}`;
}

function prompt({ mode, base, nonce }) {
  const format = t('review.security.format', { start: resolution.START(nonce), end: resolution.END(nonce), nonce });
  const portee = t('review.security.scope', { base, fichier: DIFF_REL });
  if (mode === 'commande') return `/security-review\n\n${REPERE}\n${portee}\n\n${format}`;
  return `${REPERE}\n${t('review.security.prompt')}\n\n${portee}\n\n${format}`;
}

/* LES CONSTATS DE LA PASSE, reconnus à leur préfixe dans les DEUX langues (un titre garde la langue de la passe qui
   l'a écrit). Le test de la passe vérifie que ces préfixes sont bien ceux de l'i18n. */
const PREFIXES = ['Sécurité : ', 'Security: '];
const estConstatSecurite = (f) => PREFIXES.some((p) => String((f && f.title) || '').startsWith(p));

/* LE SUIVI QUAND LA PASSE N'A RIEN DIT. `incomplet` (échouée, ou non lancée : régénération sur demande) : ses
   constats d'avant ne sont ni résolus ni disparus — ils sont REPORTÉS tels quels, hors comparaison. `off` (réglage
   décoché) : ils sortent du suivi sans verdict. `ok` : comparés comme les autres. */
function partagerPrecedents(previous, etat) {
  if (etat === 'ok') return { previous, reportes: [] };
  return {
    previous: previous.filter((f) => !estConstatSecurite(f)),
    reportes: etat === 'incomplet' ? previous.filter(estConstatSecurite) : [],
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

function section(corps) {
  return `\n\n## ${t('review.security.title')}\n\n${corps}`;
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
  try {
    ecrireSousRacine(cwd, DIFF_REL, { contenu: await diffDeLaMr(cwd, baseSha) });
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
  const debut = texte.indexOf(resolution.START(nonce));
  if (debut === -1 || texte.indexOf(resolution.END(nonce), debut) === -1) {
    onLog(t('log.review.security-failed', { raison: t('review.security.no-block') }));
    return { statut: 'echec', findings: [], section: section(t('review.security.failed')), mode };
  }
  const findings = marquer(resolution.parseFindings(resolution.splitFindings(texte, nonce).block));
  const rendu = nettoyer(texte, nonce) || t('review.security.none');
  onLog(t('log.review.security-done', { n: findings.length, count: findings.length, mode }));
  return { statut: 'ok', findings, section: section(rendu), mode };
}

module.exports = { passe, diffDeLaMr, prompt, nettoyer, arbrePeutRedefinir, partagerPrecedents, estConstatSecurite, PREFIXES, REPERE, DIFF_REL };
