'use strict';
const fs = require('fs');
const path = require('path');
const db = require('../db');
const localsession = require('../data/localsession');
const { getConfig } = require('../data/config');
const { REVIEWS_DIR, TMP_DIR, ensureDir, slugify } = require('../core/paths');
// Ce que la review écrit dans le clone : sans suivre un lien que le dépôt ou un agent y aurait posé.
const { ecrireSousRacine, dossierSousRacine, retirerSousRacine, lienSousRacine } = require('../core/ecriture-sure');
const git = require('../git/git');
const mrref = require('../git/mrref');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const agentsession = require('../agent/session');
const { extractNote, extractNoteStricte, neutraliserAnnexes } = require('./note');
const resolution = require('../git/resolution');
const empilees = require('./empilees');   // les MR empilées : une phrase de fait dans le contexte
const diffnum = require('../git/diffnum');
const demoReview = require('../demo/review');
const agentpass = require('../agent/pass');
const integrite = require('../git/integrite');
const groupes = require('../data/groupes');
const prompts = require('../core/prompts');
const decisionsChantier = require('../notes/chantiers-decisions');
const rejets = require('./rejets');
const { refermer } = require('../core/bloc');
const mesureRegles = require('./mesure-regles');   // quelle règle a motivé quel constat
const retouchesIntention = require('./retouches-intention');
const intentionSession = require('./intention-session');   // la demande et les critères de la session d'origine
const anciensMod = require('./anciens');   // les constats d'avant que la passe ne signale plus, relus dans le code
const agentknowledge = require('../agent/knowledge');   // B7 : la carte du domaine touché
const entitesMod = require('./entites');   // la carte des entités (sem)
const controle = require('./controle-constats');   // le contrôle des constats avant la note
const securite = require('./securite');   // la passe sécurité, en option
const worktreeRevue = require('./worktree-revue');   // le code lu par l'agent : celui de la MR
const demoDiff = require('../demo/diff');
const demoComments = require('../demo/comments');
const forge = require('../forge');
const notify = require('../core/notify');
const { t } = require('../core/i18n');
/* Le dépôt de données : il sait s'il est configuré, où en est la synchro, et l'adresse web
   d'un de ses fichiers. `store` sait, lui, quel fichier porte une ligne. */
const datasync = require('../data/datasync');
const store = require('../data/store');
const { SHARED_DIR } = require('../core/paths');

/* Instruction de CONSTATS STRUCTURÉS, ajoutée au prompt de review UNIQUEMENT à
   l'exécution — jamais écrite dans le template de l'utilisateur. Elle demande à
   l'IA d'émettre, à la suite du rapport, un bloc parsable qui alimente le suivi
   de résolution d'une passe à l'autre (ideas.md).
   La consigne « titre stable » est ce qui rend l'appariement mécanique fiable :
   un même problème doit garder le même titre pour être reconnu. */
/* À NONCE PAR RUN (plan_secure.md, lot D, point 1) : le nonce est tiré une fois par review
   (`prepareContext`) et redemandé ici à l'agent, en clair — ce n'est pas un secret, c'est ce qui
   empêche une donnée de fabriquer un bloc que le parseur prendrait pour celui de CE run. */
const findingsInstruction = (nonce, precisions) =>
  `\n\n${t('review.prompt.findings', { debut: resolution.START(nonce), fin: resolution.END(nonce), nonce })} ${controle.gravites(precisions)}`;

/* L'AGENT QUI A ÉCRIT LA REVIEW, tel que Statistiques le compare : le nom donné à l'écran au binaire
   par défaut, sinon son backend reconnu (claude, copilot, codex…), sinon le nom du binaire. */
function agentDeLaReview() {
  if (demoReview.isDemo()) return 'demo';
  if (copilot.isDryRun()) return 'dry-run';
  const cfg = getConfig();
  if (cfg.agent_name) return String(cfg.agent_name);
  const be = agentpolicy.backendDe(copilot.COPILOT_BIN);
  return be && be !== 'unknown' ? be : path.basename(String(copilot.COPILOT_BIN || 'agent'));
}

/* Le rapport sans les constats dont l'empreinte est donnée : les lignes du bloc, pas le texte —
   seul usage, la révision de démo, qui n'appelle aucun agent. */
function sansConstats(md, empreintes) {
  const ex = new Set(empreintes);
  return String(md || '').split('\n').filter((l) => {
    const f = resolution.parseFindings(l)[0];
    return !(f && ex.has(f.fingerprint));
  }).join('\n');
}

/* LE CONTRÔLE DES CONSTATS, puis la révision (`controle-constats.js`). Rend le rapport final (brut,
   bloc de constats compris), ses constats, et l'état à enregistrer : `verified`, ou `unverified`
   quand une étape a échoué — le brouillon est alors gardé tel quel. Jamais d'exception : la review
   est acquise, le contrôle ne peut que l'améliorer. */
/* `anciens` : les constats graves de la passe d'avant que celle-ci ne signale plus (`anciens.js`). Ils partent dans
   le même appel ; sans constat à contrôler, l'appel n'est que pour eux, et le rapport n'est réécrit que si l'un
   d'eux est toujours là. Leurs réponses reviennent dans `relus`, même quand la réécriture échoue. */
async function controlerEtReviser({ ctx, rawReview, findings, nonceFindings, onLog, demande = '', anciens = [] }) {
  const { generate, controler, poserBrouillon, lireTete, racines, fichiersMr } = ctx;
  if (!findings.length && !anciens.length) { onLog(t('log.review.check.skip')); return null; }
  let relus = new Map();
  let mecanique = new Map();
  const rendu = (r) => (relus.size ? { ...r, relus } : r);
  try {
    if (lireTete) mecanique = await controle.controleMecanique(findings, lireTete, racines);
    const aControler = findings.filter((f) => !mecanique.has(f.fingerprint));
    onLog(t('log.review.check.start', { n: findings.length, mech: mecanique.size }));
    const brouillonRel = poserBrouillon(rawReview);
    let verdictsIA = new Map();
    if (aControler.length || anciens.length) {
      if (anciens.length) onLog(t('log.review.old.start', { n: anciens.length, count: anciens.length }));
      const r = await controler(aControler, anciens);
      relus = anciensMod.lire(r.texte, r.nonce, anciens, aControler) || relus;
      verdictsIA = controle.lireVerdicts(r.texte, r.nonce, aControler.length);
      if (!verdictsIA) throw new Error(t('review.check.no-block'));
    }
    const dits = (v) => [...relus.values()].filter((x) => x.verdict === v).length;
    if (anciens.length) onLog(t('log.review.old.verdicts', { fixed: dits('fixed'), present: dits('present'), same: dits('same'), unsure: anciens.length - dits('fixed') - dits('present') - dits('same') }));
    const sectionAnciens = anciensMod.section(anciens, relus);
    if (!findings.length && !dits('present')) {
      if (!sectionAnciens.length) return rendu({ statut: null });
      return rendu({ statut: null, section: controle.section({ verdicts: [], garde: { reintroduits: [] }, statut: 'verified', anciens: sectionAnciens }) });
    }
    const verdicts = controle.marquerHorsDiff(controle.assembler(findings, mecanique, aControler, verdictsIA), fichiersMr);
    const dehors = verdicts.filter((v) => v.horsDiff).length;
    if (dehors) onLog(t('log.review.check.outside', { n: dehors, count: dehors }));
    const n = (v) => verdicts.filter((x) => x.verdict === v).length;
    onLog(t('log.review.check.verdicts', { confirmed: n('confirmed'), refuted: n('refuted'), uncertain: n('uncertain') }));
    const refutes = verdicts.filter((v) => v.verdict === 'refuted').map((v) => v.fingerprint);
    const rawFinal = await generate(controle.promptRevision({ verdicts, brouillonRel, demande, anciens: anciensMod.promptRevision(anciens, relus) }),
      'ai-dev-tools-internal/review.md', 'review', '', { revision: true, brouillon: rawReview, refutes });
    /* UN RAPPORT FINAL QUI A PERDU SA FORME ne remplace pas le brouillon : bloc de constats absent ou NON FERMÉ (il
       peut être vide, si tout a été réfuté — mais fermé), ou note stricte perdue alors que le brouillon l'avait. Ouvert
       sans fermeture, il se lisait « tout réfuté » : les constats confirmés sortaient du suivi. */
    const { markdown, block } = resolution.splitFindings(rawFinal, nonceFindings);
    const reecrits = mesureRegles.heriter(resolution.parseFindings(block, { lies: true, regles: ctx.regles }), findings);
    const finaux = lireTete ? controle.sansLigneFausse(reecrits, await controle.controleMecanique(reecrits, lireTete, racines)) : reecrits;
    const draftMd = resolution.splitFindings(rawReview, nonceFindings).markdown;
    if (!blocDeConstatsComplet(rawFinal, nonceFindings) || (extractNoteStricte(draftMd) && !extractNoteStricte(markdown))) {
      throw new Error(t('review.check.bad-revision'));
    }
    const note = extractNote(markdown);
    const garde = controle.gardeFous(finaux, verdicts, note ? note.value * 10 : null,
      anciens.some((f) => f.severity === 'blocker' && (relus.get(f.fingerprint) || {}).verdict === 'present'));
    if (garde.reintroduits.length) onLog(t('log.review.check.reintroduced', { n: garde.reintroduits.length }));
    if (garde.noteBloquant) onLog(t('log.review.check.note-blocker'));
    const repris = new Set(garde.reintroduits.map((f) => f.fingerprint));
    const detail = {
      agent: agentDeLaReview(),
      items: verdicts.map((v) => ({
        fingerprint: v.fingerprint, file: v.file || null, line: v.line || null, severity: v.severity, title: v.title,
        verdict: v.verdict, ...(v.gravite ? { severity_checked: v.gravite } : {}), source: v.source, raison: v.raison || '', repris: repris.has(v.fingerprint),
        ...(v.horsDiff ? { hors_diff: true } : {}),
        ...(v.rule_uid ? { rule: v.rule_uid } : {}),
      })),
    };
    /* Un constat hors diff reste dans le RAPPORT, à titre d'information ; il sort de la liste SUIVIE — ni
       publication automatique, ni « persistant » d'une passe à l'autre, ni travail pour la convergence.
       Par fichier, pas par empreinte : la révision a pu en retoucher le titre. */
    const fichiersDehors = new Set(verdicts.filter((v) => v.horsDiff).map((v) => controle.cheminNet(v.file)));
    const suivis = finaux.filter((f) => !(f.file && fichiersDehors.has(controle.cheminNet(f.file))));
    return rendu({ rawReview: rawFinal, markdown: markdown + controle.section({ verdicts, garde, statut: 'verified', anciens: sectionAnciens }), findings: suivis, statut: 'verified', detail });
  } catch (e) {
    onLog(t('log.review.check.failed', { message: String(e.message).split('\n')[0] }));
    // Sans constat à contrôler, le brouillon n'est pas « non vérifié » : seule la relecture des anciens manque.
    return rendu({ statut: findings.length || relus.size ? 'unverified' : null, ...([...mecanique.values()].some((m) => m.ligneFausse) ? { findings: controle.sansLigneFausse(findings, mecanique) } : {}) });
  }
}

function fillTemplate(tpl, vars) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
}

function reviewDirFor(repo, mr) {
  return ensureDir(path.join(REVIEWS_DIR, slugify(repo.project), String(mr.iid)));
}

// Prépare le contexte commun (clone/fetch, diff, ticket) et expose une fonction
// generate() qui fait écrire la sortie de l'IA DANS un fichier du clone puis la lit.
// Utilisé aussi bien par la review que par la modification (même comportement).
// `opts.essai` (`essai-regle.js`) : rien n'est gardé de ce passage — ni diff rangé, ni chemins, ni projets liés montés.
async function prepareContext(cfg, repo, mr, onLog, opts = {}) {
  onLog(t('log.review.prepare', { project: repo.project }));
  // Un seul nonce pour tout le run : la review ET son explication partagent le même contexte,
  // mais seule la review porte un bloc de constats (voir `fi` dans `generate`).
  const nonceFindings = nonceRun();
  /* En démo, `gitlab.demo` n'existe pas : cloner échouait, et la fonctionnalité centrale de
     l'outil était la seule qu'on ne pouvait pas montrer. On travaille alors dans un dossier
     sans git, avec le diff fictif de `demo-diff.js` — voir `demo-review.js`. */
  const enDemo = demoReview.isDemo();
  let cwd = enDemo ? demoReview.dossierTravail(repo) : await git.ensureRepo(cfg, repo, onLog);

  // Re-review incrémentale : ne diffuser que le DELTA depuis le dernier SHA reviewé
  // (best-effort ; en cas d'échec — SHA absent après force-push, etc. — on retombe sur
  // le diff complet pour ne jamais bloquer la review).
  let diff = null;
  let usedIncremental = false;
  /* LES BORNES DU DIFF DONNÉ À L'IA, pour la carte des entités : la même plage, ou rien. */
  let bornes = null;
  const canIncrement = opts.incremental && mr.reviewed_sha && mr.current_sha && mr.reviewed_sha !== mr.current_sha;
  /* LE DELTA NE VA QUE VERS L'AVANT. `reviewed_sha` peut venir d'un collègue (dépôt de données
     partagé) qui a relu une tête que ce poste n'avait pas encore découverte, ou survivre à un
     force-push vers un commit plus ancien : `reviewed_sha..current_sha` serait alors le diff
     À L'ENVERS — des ajouts lus comme des suppressions — et la passe reposerait `reviewed_sha`
     en arrière, chez tout le monde. Un SHA reviewé qui n'est pas un ancêtre de la tête n'a pas
     de delta : diff complet, et le journal dit pourquoi. */
  if (canIncrement && !enDemo && !(await git.isAncestor(cwd, mr.reviewed_sha, mr.current_sha))) {
    onLog(t('log.review.diff-not-ancestor', { reviewed: String(mr.reviewed_sha).slice(0, 8), current: String(mr.current_sha).slice(0, 8) }));
  } else if (canIncrement) {
    try {
      diff = await git.diffRange(cwd, mr.reviewed_sha, mr.current_sha, onLog);
      usedIncremental = true;
      bornes = { base: mr.reviewed_sha, head: mr.current_sha };
    } catch (e) {
      onLog(t('log.review.diff-fallback', { raison: String(e.message).split('\n')[0] }));
      diff = null;
    }
  }
  /* UNE MERGE REQUEST DÉJÀ MERGÉE SE RELIT PAR SES SHA, pas par ses branches : la source est
     souvent supprimée, et surtout `target...source` est VIDE par construction une fois la tête
     dans la cible — la review tournerait sur zéro ligne et rendrait une note sur rien. La règle
     vit dans `git/mrref.js`, la même que pour le viewer. */
  let refMergee = null;
  const mergee = !!(mr.merged_at || mr.merge_commit_sha || mr.squash_commit_sha);
  if (diff == null && !enDemo && (mergee || !(mr.source_branch && await git.refExists(cwd, `origin/${mr.source_branch}`)))) {
    refMergee = await mrref.refARelire(cwd, mr, repo, onLog).catch(() => null);
    if (refMergee && refMergee.mode === 'merged') {
      onLog(t('log.review.merged-diff', { base: String(refMergee.base).slice(0, 8), head: String(refMergee.headSha || refMergee.head).slice(0, 8) }));
      diff = await mrref.diffARelire(cwd, refMergee, onLog);
      bornes = { base: refMergee.base, head: refMergee.headSha || refMergee.head };
    } else refMergee = null;
  }
  if (diff == null) {
    onLog(`calcul du diff ${mr.source_branch}...${mr.target_branch}`);
    try {
      diff = enDemo ? demoDiff.diffPour(mr)
        : await git.targetedDiff(cwd, mr.source_branch, mr.target_branch, onLog);
      if (!enDemo) bornes = { cible: `origin/${mr.target_branch}`, source: `origin/${mr.source_branch}` };
    } catch (e) {
      /* AUCUNE BASE COMMUNE entre la cible et la source : la forge, elle, affiche un diff — celui
         de ses `diff_refs`. On relit la MR pareil, et on garde ces SHA sur la ligne pour que
         « Ouvrir le code » les trouve sans redemander. Sinon, l'erreur claire de `git.js`. */
      if (enDemo || e.code !== 'NO_MERGE_BASE') throw e;
      const r = await mrref.diffSansBaseCommune(cwd, mr, repo, cfg, onLog).catch((x) => ({ diff: null, raison: String(x.message).split('\n')[0] }));
      if (!r.diff) { e.message += ` — ${t('err.git.no-merge-base.why', { raison: r.raison })}`; throw e; }
      if (r.arbres) onLog(t('log.review.no-merge-base-trees', { base: r.base, head: r.head }));
      else {
        onLog(t('log.review.no-merge-base', { base: r.base.slice(0, 8), head: r.head.slice(0, 8) }));
        db.prepare('UPDATE mr SET base_sha = COALESCE(base_sha, ?), head_sha = COALESCE(head_sha, ?) WHERE id = ?').run(r.base, r.head, mr.id);
      }
      diff = r.diff;
      if (r.base && r.head) bornes = { base: r.base, head: r.head };
    }
  }

  /* L'EXPLORATEUR VOIT TOUTE LA MERGE REQUEST. Le delta n'est que ce qu'on DONNE À L'IA pour
     qu'elle ne relise pas ce qu'elle a déjà jugé ; le diff rangé à côté du rapport, lui, sert
     « Ouvrir le code » et l'arbre des fichiers modifiés. Y ranger le delta faisait disparaître
     de l'explorateur, après chaque re-review incrémentale, tous les fichiers des commits
     précédents — on cherchait le diff d'un guide touché deux commits plus tôt, il n'y était
     plus. Un `git diff` de plus par re-review incrémentale, celui qu'on calcule de toute façon
     en repli ; s'il échoue, le delta vaut mieux qu'un fichier absent. */
  let diffComplet = diff;
  let diffEstComplet = true;   // faux : on n'a que le delta, qui ne dit pas ce qui est « hors diff »
  if (usedIncremental) {
    try {
      diffComplet = enDemo ? demoDiff.diffPour(mr)
        : await git.targetedDiff(cwd, mr.source_branch, mr.target_branch, onLog);
    } catch (e) { onLog(t('log.review.diff-store-fallback', { raison: String(e.message).split('\n')[0] })); diffComplet = diff; diffEstComplet = false; }
  }

  /* L'AGENT TRAVAILLE SUR LE CODE DE LA MERGE REQUEST (`worktree-revue.js`) : un worktree détaché
     au commit relu — la tête que la forge garde pour une MR mergée, la tête du delta, la branche
     source, ou `current_sha` —, jamais le clone partagé, qui peut être sur une tout autre branche
     et où une session peut travailler en ce moment. Tout ce qui suit (fichiers d'échange, agent,
     garde d'intégrité, suivi de résolution) y a lieu ; échec : le clone partagé, comme avant. */
  const clone = cwd;
  const wt = enDemo ? null : await worktreeRevue.poser(clone, repo, mr,
    [refMergee && refMergee.headSha, bornes && bornes.head, bornes && bornes.source, mr.current_sha], onLog);
  if (wt) cwd = wt.dir;

  const outDir = reviewDirFor(repo, mr);
  // IMPORTANT : les fichiers d'échange (diff + sorties) doivent être DANS le clone
  // (cwd de copilot), sinon copilot (bac à sable) ne peut ni les lire ni les écrire.
  const workRel = 'ai-dev-tools-internal';
  dossierSousRacine(cwd, workRel);   // un `ai-dev-tools-internal` qui serait un lien : la review est refusée
  const diffName = `${workRel}/diff.patch`;
  ecrireSousRacine(cwd, diffName, { contenu: diff });
  const diffStorePath = path.join(outDir, 'diff.patch');
  if (!opts.essai) fs.writeFileSync(diffStorePath, diffComplet, 'utf8');

  /* LE MÊME DIFF, NUMÉROTÉ. Un patch ne porte ses numéros que dans les en-têtes `@@` : citer
     « ligne 137 » demande à l'IA de compter à la main, ce qu'elle réussit souvent et rate
     parfois — et un numéro faux dans un rapport fait douter de tout le rapport. On lui donne
     le compte déjà fait, elle n'a plus qu'à lire. */
  const lignesName = `${workRel}/diff-lignes.txt`;
  ecrireSousRacine(cwd, lignesName, { contenu: diffnum.annoterDiff(diff) });

  const baseVars = {
    source: mr.source_branch,
    target: mr.target_branch,
    diff_file: diffName,
    lines_file: lignesName,
    project: repo.project,
    /* CE QUE LA MERGE REQUEST PRÉTEND FAIRE. Le gabarit peut désormais l'écrire lui-même
       (`{title}`, `{description}`) ; et qu'il le fasse ou non, le bloc ci-dessous l'ajoute au
       prompt — un gabarit personnalisé, écrit avant que ces variables n'existent, doit en
       profiter aussi. C'est la même règle que les constats et les numéros de ligne. */
    title: nonFiable('titre de la MR', mr.title),
    description: nonFiable('description de la MR', mr.description),
    entities_file: '',   // posé plus bas si la carte des entités existe
  };

  // Contexte du ticket. DEUX sources distinctes réunies ici :
  //  - ticket_jira_text : récupéré automatiquement depuis Jira au discover ;
  //  - ticket_text      : le complément saisi à la main par le relecteur.
  // Les deux sont concaténés — l'un n'écrase jamais l'autre (ideas.md « Fetch Jira »).
  /* L'INTENTION DÉCLARÉE, avant le contexte du ticket. Sans Jira configuré, l'IA ne connaissait
     que le diff : elle relevait comme des manques des choix assumés, écrits dans la description
     — « le cache n'est volontairement pas invalidé ici, voir le ticket ». Le titre seul vaut
     déjà beaucoup ; la description, quand elle existe, vaut le reste. */
  let intentionBlock = '';
  if (mr.title && String(mr.title).trim()) {
    intentionBlock += `\n\n${t('review.intent.title', { title: nonFiable('titre de la MR', mr.title) })}`;
  }
  if (mr.description && String(mr.description).trim()) {
    intentionBlock += `\n\n${t('review.intent.description', { description: nonFiable('description de la MR', mr.description) })}`;
  }
  // La demande et les critères validés de la session d'origine : une intention à vérifier, pas une preuve.
  try {
    const session = intentionSession.bloc(mr, cfg);
    if (session) { intentionBlock += session; onLog(t('log.review.session-context')); }
  } catch { /* jamais au prix de la review */ }

  let ticketBlock = '';
  if (mr.ticket_jira_text && mr.ticket_jira_text.trim()) {
    ticketBlock += `\n\n${t('review.prompt.ticket-jira', { cle: mr.ticket_jira_key || '' })}\n${nonFiable(t('review.prompt.nf.ticket-jira'), mr.ticket_jira_text)}`;
  }
  if (mr.ticket_text && mr.ticket_text.trim()) {
    ticketBlock += `\n\n${t('review.prompt.ticket-relecteur')}\n${nonFiable(t('review.prompt.nf.ticket-relecteur'), mr.ticket_text)}`;
  }
  if (mr.ticket_image && fs.existsSync(mr.ticket_image)) {
    const ext = path.extname(mr.ticket_image) || '.png';
    const rel = `${workRel}/ticket${ext}`;
    try {
      ecrireSousRacine(cwd, rel, { copieDe: mr.ticket_image });
      ticketBlock += `\n\n${t('review.prompt.ticket-capture', { rel })}`;
      onLog(t('log.review.capture-jointe'));
    } catch (e) { onLog(t('log.review.context-skip', { message: e.message })); }
  }
  if (ticketBlock) onLog('contexte pris en compte dans le prompt');

  // Règles de review spécifiques : critères additionnels dont le fragment de nom
  // de branche est contenu dans source_branch. Ajoutées au prompt de REVIEW seulement.
  // Chemins réellement modifiés, extraits du diff (source la plus fiable). On en
  // profite pour les persister : le badge « risque » de la liste s'en sert.
  const changedPaths = [...new Set([...diff.matchAll(/^\+\+\+ b\/(.+)$/gm)].map((m) => m[1]).filter((p) => p !== '/dev/null'))];
  if (!opts.essai) try { db.prepare('UPDATE mr SET changed_paths = ? WHERE id = ?').run(changedPaths.join('\n'), mr.id); } catch { /* non bloquant */ }

  /* Règles de review : une règle s'applique si son fragment de BRANCHE est présent
     dans le nom de branche, OU si son motif de CHEMIN matche un fichier du diff.
     Le risque d'une MR vient de ce qu'elle touche, pas de comment elle s'appelle. */
  let rulesBlock = '';
  const rules = db.prepare('SELECT * FROM review_rule WHERE enabled = 1').all()
    .map((r) => ({ ...r, par: groupes.declencheurs(r, { repoId: mr.repo_id, branche: mr.source_branch, chemins: changedPaths }) }))
    .filter((r) => r.par);
  if (rules.length) {
    rulesBlock = `\n\n${t('review.prompt.regles')}`;
    for (const r of rules) {
      const why = r.par.chemin
        ? t('review.prompt.regle-chemin', { motif: r.path_match }) : t('review.prompt.regle-branche', { motif: r.branch_match });
      rulesBlock += `\n- ${mesureRegles.repere(r)} ${t('review.prompt.regle', { why })} ${r.content}`;
    }
    onLog(t('log.review.rules', { n: rules.length, count: rules.length }));
  }

  /* B7 — LA CARTE DU DOMAINE TOUCHÉ, comme contexte de review. Un agent de domaine a écrit
     ce que fait ce coin du code, ce qui l'appelle et ce qui casse quand on y touche ; cette
     connaissance existait et ne servait qu'à l'onglet Agents. Or c'est exactement ce qu'un
     relecteur voudrait avoir sous les yeux — et c'est du texte déjà écrit, sans un appel de
     plus ni un token de production.

     Le croisement est celui du badge (`agentknowledge.cartesTouchees`) : les chemins du diff
     contre ceux que la carte cite. Deux cartes au plus, et l'index seulement — pas la carte
     entière : un prompt de review a déjà le diff, le ticket, les règles et les projets liés,
     et le noyer sous trois pages de contexte de domaine ferait perdre ce qu'on venait ajouter.
     La carte est DISPONIBLE en entier dans les notes ; on dit où. */
  let carteBlock = '';
  try {
    const cartes = agentknowledge.cartesTouchees(agentknowledge.indexCartes(), mr.repo_id, changedPaths.join('\n'));
    for (const c of cartes.slice(0, 2)) {
      const ag = db.prepare('SELECT * FROM agent WHERE id = ?').get(c.agent_id);
      const idx = ag ? agentknowledge.indexFor(ag) : '';
      if (!idx) continue;
      carteBlock += `\n\n${t('review.card-context', { name: c.name })}\n${nonFiable(`carte ${c.name}`, idx)}`;
    }
    if (carteBlock) onLog(t('log.review.cards', { n: cartes.length, count: cartes.length }));
  } catch { /* best-effort : une carte illisible ne fait pas échouer une review */ }

  /* LES MR EMPILÉES : « Cette merge request contient !214 (ouverte, à traiter) : 12 commits et 9
     fichiers sont déjà soumis là-bas. » Le seul endroit où l'inclusion entre dans un prompt — une
     phrase de FAIT, pas une consigne : la review porte alors d'elle-même sur le diff propre et renvoie
     à !214 pour le reste. Zéro IA pour l'établir, zéro réseau : la base a déjà tout. */
  let empileBlock = '';
  try {
    const faits = empilees.phrasesDeFait(cfg, mr.id);
    if (faits.length) { empileBlock = `\n\n${faits.join('\n')}`; onLog(t('log.review.stack', { n: faits.length, count: faits.length })); }
  } catch { /* best-effort */ }

  /* Projets liés : l'IA analyse l'impact des changements de la MR sur d'autres dépôts.
     Choix d'archi retenu : la review tourne dans le clone principal (cwd inchangé,
     le skill n'est pas perturbé) ; les projets liés sont MONTÉS EN LECTURE via un
     symlink sous ai-dev-tools-internal/linked/<projet> (dossier déjà git-excludé).
     Lecture seule garantie : chaque worktree lié est remis à zéro dans le cleanup,
     comme l'exploration. Best-effort : un projet lié en échec n'interrompt pas la review. */
  let linkedBlock = '';
  const linkedDirs = []; // { cwd } des clones liés, à remettre à zéro après
  const links = opts.essai ? [] : db.prepare('SELECT * FROM mr_link WHERE mr_id = ?').all(mr.id);
  if (links.length) {
    retirerSousRacine(cwd, `${workRel}/linked`);
    dossierSousRacine(cwd, `${workRel}/linked`);
    const mounted = [];
    for (const link of links) {
      const lrepo = db.prepare('SELECT * FROM repo WHERE id = ?').get(link.repo_id);
      if (!lrepo) continue;
      try {
        const lcwd = await git.ensureRepo(cfg, lrepo, onLog);
        await git.ensureCleanWorktree(lcwd, onLog);
        const branch = (link.branch || '').trim() || await git.defaultBranch(lcwd);
        if (await git.refExists(lcwd, `origin/${branch}`)) await git.createBranchFrom(lcwd, branch, `origin/${branch}`, onLog);
        else if (await git.refExists(lcwd, `refs/heads/${branch}`)) await git.checkoutBranch(lcwd, branch, onLog);
        else { onLog(t('log.review.linked-missing', { project: lrepo.project, branch })); continue; }
        const slug = slugify(lrepo.project);
        lienSousRacine(cwd, `${workRel}/linked/${slug}`, lcwd);
        linkedDirs.push({ cwd: lcwd });
        mounted.push({ rel: `${workRel}/linked/${slug}`, project: lrepo.project, branch });
        onLog(t('log.review.linked-ok', { project: lrepo.project, branch }));
      } catch (e) { onLog(t('log.review.linked-error', { project: lrepo.project, message: e.message.split('\n')[0] })); }
    }
    if (mounted.length) {
      linkedBlock = `\n\n${t('review.prompt.lies-intro', { project: repo.project })}`;
      for (const m of mounted) linkedBlock += `\n- ${t('review.prompt.lies-ligne', { rel: m.rel, project: m.project, branch: m.branch })}`;
      linkedBlock += `\n\n${t('review.prompt.lies-consigne')}`;
    }
  }
  /* LA CARTE DES ENTITÉS (sem, `entites.js`) : ce que le diff change fonction par fonction, et qui
     l'appelle EN DEHORS du diff — l'oubli qu'une review lit le moins. Pour la review et la
     modification seulement (`opts.entites`), sur la MÊME plage que le diff donné à l'IA, AVANT que
     l'agent ne tourne : le worktree de calcul est déjà parti quand la garde d'intégrité relève. */
  let entitesBlock = '';
  let entites = null;
  if (opts.entites && (enDemo || entitesMod.actif(cfg))) {
    if (enDemo) entites = demoReview.entites(mr, diff);
    else {
      let b = bornes;
      if (b && b.cible) {
        try {
          const base = (await git.run('git', ['merge-base', b.cible, b.source], { cwd })).stdout.trim();
          const head = (await git.run('git', ['rev-parse', b.source], { cwd })).stdout.trim();
          b = { base, head };
        } catch { b = null; }
      }
      entites = await entitesMod.calculer(cfg, { cwd, base: b && b.base, head: b && b.head, repoId: mr.repo_id, onLog });
    }
    if (entites && entites.entities.length) {
      const nom = `${workRel}/entites.md`;
      ecrireSousRacine(cwd, nom, { contenu: entitesMod.markdown(entites) });
      entitesBlock = `\n\n${t('review.entities-context', { file: nom })}`;
      baseVars.entities_file = nom;
    }
  }

  // Remet à zéro les worktrees des projets liés (garantie lecture seule) et retire les liens.
  async function cleanupLinked() {
    for (const d of linkedDirs) { try { await git.resetWorktree(d.cwd, () => {}); } catch { /* best-effort */ } }
    try { retirerSousRacine(cwd, `${workRel}/linked`); } catch { /* déjà parti, ou refusé : rien suivi */ }
    if (linkedDirs.length) onLog(t('log.review.linked-reset'));
    if (wt) await worktreeRevue.retirer(clone, wt.dir);
  }

  // Lance un prompt en demandant à l'IA d'ÉCRIRE sa sortie dans outRel (dans le clone),
  // puis lit ce fichier (contenu propre). extra = bloc additionnel (ex: modif).
  // Fallback sur stdout si le fichier est absent/vide.
  async function generate(promptTemplate, outRel, kind, extra = '', opts = {}) {
    /* Démo : aucun agent n'est appelé. On rend le document que l'IA aurait écrit, bâti sur le
       diff fictif — les constats citent donc des lignes qui existent à l'écran. */
    if (enDemo) {
      onLog(t('log.review.run', { mode: 'démo', incremental: '' }));
      if (kind === 'explain') return demoReview.explication(mr, diff);
      // Une question n'est pas un rapport : rendre le rapport ici aurait fait croire, en démo,
      // qu'une question régénère la revue — exactement ce que la fonctionnalité évite.
      if (kind === 'question') return demoReview.reponseQuestion(mr, diff, opts.question);
      // La révision de démo rend le brouillon sans les constats réfutés : rien n'est appelé.
      if (opts.revision) return sansConstats(opts.brouillon, opts.refutes || []);
      return demoReview.rapport(mr, diff, { START: resolution.START(nonceFindings), END: resolution.END(nonceFindings) });
    }
    const outAbs = path.join(cwd, outRel);
    retirerSousRacine(cwd, outRel);   // l'entrée seule, jamais ce qu'un lien désignerait
    /* En lecture seule (`agentpolicy`), l'agent n'a pas le droit d'écrire : il rend le document
       comme réponse finale, et on le lit là. Le repli sur la sortie standard existait déjà. */
    const instruction = agentpolicy.sortieSurStdout(kind, copilot.COPILOT_BIN)
      ? `\n\n${t('review.prompt.sortie-stdout', { outRel })}`
      : `\n\n${t('review.prompt.sortie-fichier', { outRel })}`;
    const rb = (kind === 'review') ? rulesBlock : ''; // règles = prompt de review uniquement
    // constats = review uniquement ; avec des règles, le repère de celle qui motive chacun (`mesure-regles.js`)
    const fi = (kind === 'review') ? findingsInstruction(nonceFindings, cfg.review_severity_notes) + (rules.length ? ` ${t('review.prompt.regle-repere')}` : '') : '';
    /* Ajoutée à l'EXÉCUTION, comme les constats : le gabarit de l'utilisateur n'a pas à
       connaître ce fichier, et un gabarit personnalisé doit en profiter aussi. */
    const li = (kind === 'review') ? `\n\n${t('review.lines-instruction', { file: lignesName })}` : '';
    /* LA NOTE EST UNE DONNÉE DE L'APPLICATION, pas une coquetterie du rapport : la liste s'en
       sert pour colorer, trier et FILTRER. Un gabarit personnalisé qui oublie de la demander
       produit des rapports que le filtre par note laisse de côté — on la réclame donc ici,
       comme les numéros de ligne et les constats, pour tous les gabarits. */
    const ni = (kind === 'review') ? `\n\n${t('review.note-instruction')}` : '';
    const lb = (kind === 'review') ? linkedBlock : ''; // analyse d'impact = review uniquement
    const cb = (kind === 'review') ? carteBlock : ''; // contexte de domaine = review uniquement
    const sb = (kind === 'review') ? empileBlock : ''; // MR empilées = review uniquement
    const eb = (kind === 'review') ? entitesBlock : ''; // carte des entités = review (et modification) uniquement
    /* `intentionBlock` n'accompagne que la REVIEW et la modification : une explication
       pédagogique reçoit déjà le diff et n'a pas à juger l'intention, une question porte sur le
       rapport. */
    const ib = (kind === 'review' || kind === 'modify') ? intentionBlock : '';
    /* LA RÉVISION APRÈS CONTRÔLE ne répète pas le contexte : la session de review l'a déjà, et sans
       reprise le brouillon joint le résume. Elle garde les consignes de FORMAT (lignes, note,
       constats, sortie) — c'est un rapport complet qu'on attend. */
    const prompt = opts.revision
      ? fillTemplate(promptTemplate, { ...baseVars, out_file: outRel }) + li + ni + fi + instruction
      : fillTemplate(promptTemplate, { ...baseVars, out_file: outRel }) + ib + ticketBlock + rb + cb + sb + eb + lb + extra + li + ni + fi + instruction;
    // extraInput : le diff n'est PAS dans le prompt (on ne passe que son chemin),
    // mais l'agent le lit — il doit donc compter dans la consommation.
    // Continuité : la review/modif tourne dans une session reprenable par MR (« Relancer la
    // review » reprend le contexte de la review précédente). Session seulement si un backend
    // reprenable est reconnu et hors dry-run ; sinon appel one-shot (comportement historique).
    const useSession = !copilot.isDryRun() && (kind === 'review' || kind === 'modify' || kind === 'question') && agentsession.reprenable();
    let stdout = '';
    let coutAnnonce = null;   // le coût que le backend annonce pour la passe en session (Claude le donne)
    if (useSession) {
      const key = `review-mr-${mr.id}`;
      /* Le handle de la session de review vit dans `local_session` : il ne vaut que dans le
         `~/.claude` de cette machine, alors que l'état de relecture de la MR, lui, se partage.
         Une review reprise depuis un autre poste repart donc sur une session neuve — c'est le
         repli qui existait déjà, devenu simplement le cas normal entre deux postes. */
      const uidMr = (db.prepare('SELECT uid FROM mr WHERE id = ?').get(mr.id) || {}).uid;
      const s = localsession.lire('mr', uidMr);
      let doResume = !!s.session_key;
      if (doResume && s.session_cwd && path.resolve(s.session_cwd) !== path.resolve(cwd)) doResume = false;
      let r; let created = !doResume;
      try {
        r = await agentsession.runInSession({ key, handle: doResume ? s.session_key : null, prompt, cwd, resume: doResume, onLog, saveur: kind, addDirs: linkedDirs.map((d) => d.cwd) });
      } catch (e) {
        if (!doResume) throw e;
        onLog(`⚠ reprise de la session de review impossible (${String(e.message).split('\n')[0]}) → session neuve`);
        r = await agentsession.runInSession({ key, prompt, cwd, resume: false, onLog, saveur: kind, addDirs: linkedDirs.map((d) => d.cwd) });
        created = true;
      }
      stdout = r.text || '';
      coutAnnonce = r.costUsd;
      if (created) localsession.ecrire('mr', uidMr, { session_key: r.handle, session_backend: r.backend, session_cwd: cwd });
    } else {
      stdout = await copilot.runPrompt(prompt, cwd, { ...baseVars, out_file: outRel, kind, extraInput: diff, owner: { kind: 'mr', id: mr.id }, addDirs: linkedDirs.map((d) => d.cwd) }, onLog);
    }
    let content = '';
    if (fs.existsSync(outAbs)) content = fs.readFileSync(outAbs, 'utf8').trim();
    if (!content) {
      onLog(`(fichier ${outRel} vide/absent → repli sur la sortie standard)`);
      content = (stdout || '').trim();
    } else {
      onLog(`document lu depuis ${outRel} (${content.length} octets)`);
      // le rapport n'a pas transité par stdout : on complète le comptage de l'appel
      if (!useSession) copilot.addOutputToLastUsage(content);
    }
    // Le run en session ne passe pas par copilot.runPrompt : on compte ici l'appel (prompt +
    // diff en entrée, rapport en sortie).
    if (useSession) copilot.recordUsage(kind, prompt, content, diff, { kind: 'mr', id: mr.id }, coutAnnonce);
    /* UNE REVIEW SANS RAPPORT EST UN ÉCHEC, pas un rapport vide : un CLI qui sort en code 0 sans rien
       écrire (session expirée, quota) passait la MR en « relue », avec un « aucun contenu produit » pour
       rapport. On lève : la MR garde son rapport précédent et son erreur dit pourquoi. */
    if (!content && kind === 'review') throw new Error(t('err.review-empty'));
    /* Le marqueur d'annexe (`note.js`) n'a pas sa place dans ce que rend l'agent : neutralisé DÈS la réception, avant
       toute lecture de note (contrôle des constats, garde-fous), puis encore à l'enregistrement. */
    return neutraliserAnnexes(content) || '_(aucun contenu produit)_';
  }

  /* LE CONTRÔLEUR DES CONSTATS : un appel UNIQUE, hors de la session de review (son avis doit être
     indépendant), en lecture seule, qui répond directement. Le brouillon lui est posé dans le
     dossier d'échange. En démo, aucun agent : tous confirmés, sauf le dernier constat réfuté. */
  /* UN FICHIER AU COMMIT RELU, pour le contrôle mécanique des constats : la tête de la MR (celle
     que la forge garde pour une MR mergée, sinon `current_sha`, sinon la branche distante). `null` :
     absent de ce commit ; `undefined` : commit introuvable, on ne conclut rien. */
  let teteRelue;
  async function lireTete(fichier) {
    if (teteRelue === undefined) {
      teteRelue = null;
      for (const ref of [wt && wt.sha, refMergee && refMergee.headSha, mr.current_sha, mr.source_branch && `origin/${mr.source_branch}`]) {
        if (!ref) continue;
        try { teteRelue = (await git.run('git', ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd })).stdout.trim() || null; } catch { teteRelue = null; }
        if (teteRelue) break;
      }
    }
    if (!teteRelue) return undefined;
    try { await git.run('git', ['cat-file', '-e', `${teteRelue}:${fichier}`], { cwd }); } catch { return null; }
    try { return String((await git.run('git', ['cat-file', 'blob', `${teteRelue}:${fichier}`], { cwd })).stdout || ''); } catch { return undefined; }
  }
  const brouillonRel = `${workRel}/brouillon-review.md`;
  function poserBrouillon(brouillon) {
    if (!enDemo) ecrireSousRacine(cwd, brouillonRel, { contenu: brouillon });
    return brouillonRel;
  }
  async function controler(aControler, anciens = []) {
    const nonce = nonceRun();
    if (enDemo) {
      const n = aControler.length;
      return { nonce, texte: [controle.START(nonce), ...aControler.map((_, i) => `${i + 1} | ${n > 1 && i === n - 1 ? 'refuted' : 'confirmed'} | ${t('review.check.demo-reason')}`),
        ...anciens.map((_, i) => `A${i + 1} | fixed | ${t('review.check.demo-reason')}`), controle.END(nonce)].join('\n') };
    }
    const chemins = { nonce, diffRel: diffName, linesRel: lignesName };
    const vieux = anciens.length ? anciensMod.prompt({ ...chemins, anciens, seuls: !aControler.length }) : '';
    const prompt = controle.promptControle({ ...chemins, aControler, brouillonRel, vieux, precisions: cfg.review_severity_notes });
    const texte = await copilot.runPrompt(prompt, cwd, { ...baseVars, kind: 'check', extraInput: diff, owner: { kind: 'mr', id: mr.id }, addDirs: linkedDirs.map((d) => d.cwd) }, onLog);
    return { nonce, texte };
  }

  // `incremental` = true seulement si le diff delta a réellement été produit (permet à
  // reviewMr d'injecter le rapport précédent en contexte, et de savoir qu'il ne voit
  // qu'une partie de la MR).
  /* LA GARDE D'INTÉGRITÉ COUVRE TOUS LES CLONES QUE L'AGENT VOIT : le principal ET les projets
     liés (`addDirs`) — un `.git/hooks` planté dans un projet lié survivrait sinon au reset. */
  const depotsVus = [{ nom: repo.project, cwd }, ...linkedDirs.map((d) => ({ nom: d.cwd, cwd: d.cwd }))];
  const releve = async () => Promise.all(depotsVus.map((d) => integrite.empreindre(d.cwd)));
  const derive = async (avant) => {
    if (!agentpolicy.integriteExigee()) return null;   // yolo sans politique : l'agent a le droit d'écrire, rien à reprocher
    const apres = await releve();
    const diffs = [];
    for (let i = 0; i < depotsVus.length; i += 1) {
      const c = integrite.comparer(avant[i], apres[i]);
      if (c) diffs.push(i === 0 ? c.join(', ') : `${depotsVus[i].nom}: ${c.join(', ')}`);
    }
    return diffs.length ? diffs.join(' ; ') : null;
  };
  /* LA BASE DE TOUTE LA MR (passe sécurité) : celle d'une MR mergée, sinon la cible — jamais le dernier SHA relu. */
  const baseMr = refMergee ? refMergee.base : (bornes && bornes.cible) || (!usedIncremental && bornes && bornes.base) || `origin/${mr.target_branch}`;
  return { regles: mesureRegles.index(rules), diff, diffRel: diffName, linesRel: lignesName, refMergee, cwd, outDir, diffStorePath, generate, cleanupLinked, incremental: usedIncremental, nonceFindings, releve, derive, entites, baseMr,
    controler, poserBrouillon, lireTete: enDemo ? null : lireTete, racines: linkedDirs.map((d) => d.cwd), workRel,
    // Les fichiers de TOUTE la MR, même en delta : c'est contre eux qu'un constat est « hors diff ».
    fichiersMr: diffEstComplet ? controle.fichiersDuDiff(diffComplet) : null };
}

// Enregistre une NOUVELLE version de la review au lieu d'écraser la précédente.
// La table `review` continue de pointer la version la plus récente : le reste de
// l'application (rapports, dashboard, footer) n'a rien à changer.
/* `compromised`/`compromisedDetail` (plan_secure.md, lot A, point 5) : la passe reste ÉCRITE —
   l'historique ne ment pas sur ce qui s'est passé — mais elle n'est JAMAIS posée comme version
   COURANTE (`review`) : la table que l'écran, le dashboard et la publication automatique lisent
   continue de pointer la dernière version DIGNE DE CONFIANCE, comme si celle-ci n'avait jamais eu
   lieu. */

function saveReviewVersion(mr, outDir, { reviewContent, explainContent, diffStorePath, kind, noExplain, instruction, compromised, compromisedDetail, entites, findingsCheck, findingsCheckDetail, ecartesChantier = [], dureeMs = null, annexe = '', regles = null }) {
  reviewContent = neutraliserAnnexes(reviewContent) + annexe;   // `note.js` : seul le marqueur de Mergerie compte
  const now = new Date().toISOString();
  const last = db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(mr.id);
  const version = (last && last.v ? last.v : 0) + 1;

  const mdPath = path.join(outDir, `review-v${version}.md`);
  fs.writeFileSync(mdPath, reviewContent, 'utf8');
  // La carte des entités de CETTE passe, rangée à côté de son rapport (`entites-vN.json`).
  if (entites) entitesMod.ecrire(mdPath, entites);
  let explPath = null;
  if (explainContent != null) {
    explPath = path.join(outDir, `explanation-v${version}.md`);
    fs.writeFileSync(explPath, explainContent, 'utf8');
  } else if (!noExplain) {
    // régénération du seul rapport (modify) : on conserve l'explication précédente.
    const prev = db.prepare('SELECT explanation_path FROM review WHERE mr_id = ?').get(mr.id);
    explPath = prev ? prev.explanation_path : null;
  }
  // noExplain (review seule) : explPath reste null — l'explication se génère à la demande.

  const note = extractNote(reviewContent);
  const noteValue = note ? note.value : null;

  const versionId = db.prepare(`INSERT INTO review_version
    (mr_id, version, md_path, explanation_path, note_value, reviewed_sha, kind, created_at, instruction, compromised, compromised_detail, findings_check, findings_check_detail, workspace_dismissed_json, duration_ms, rules_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(mr.id, version, mdPath, explPath, noteValue, mr.current_sha || null, kind || 'review', now,
      instruction ? String(instruction) : null, compromised ? 1 : 0, compromisedDetail || null, findingsCheck || null,
      findingsCheckDetail ? JSON.stringify(findingsCheckDetail) : null,
      ecartesChantier.length ? JSON.stringify(ecartesChantier) : null,
      dureeMs == null ? null : Math.max(0, Math.round(dureeMs)), regles && regles.size ? JSON.stringify([...regles.values()]) : null).lastInsertRowid;
  // L'uid est posé par le déclencheur d'identité : c'est lui qui rattache le diff local à SA version.
  const versionUid = (db.prepare('SELECT uid FROM review_version WHERE id = ?').get(versionId) || {}).uid || null;

  if (!compromised) {
    const existing = db.prepare('SELECT id FROM review WHERE mr_id = ?').get(mr.id);
    if (existing) {
      db.prepare('UPDATE review SET md_path = ?, explanation_path = ?, diff_path = ?, diff_version_uid = ?, note_value = ?, updated_at = ? WHERE mr_id = ?')
        .run(mdPath, explPath, diffStorePath, versionUid, noteValue, now, mr.id);
    } else {
      db.prepare('INSERT INTO review (mr_id, md_path, explanation_path, diff_path, diff_version_uid, note_value, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)')
        .run(mr.id, mdPath, explPath, diffStorePath, versionUid, noteValue, now, now);
    }
  }
  return { version, mdPath, explPath, noteValue, now };
}

/* La publication automatique part-elle, pour CE rapport ? Deux réglages, dans cet ordre :
   `auto_post_review` dit si l'on écrit chez les autres, `auto_post_blocking_only` filtre ce
   qui mérite de les déranger — au moins un constat de sévérité « blocker ». Une passe sans
   aucun constat ne contient, par définition, aucun bloquant : elle ne part pas non plus.
   La règle est ici, isolée et exportée, parce qu'elle décide de ce qui est lu par des
   collègues : elle se teste ligne à ligne, sans faire tourner une review entière. Le bouton
   « Publier » du rapport, lui, ne la consulte jamais — un geste explicite n'a pas de filtre. */
function publicationAutoRequise(cfg, findings, mr = null) {
  if (cfg.auto_post_review !== '1') return false;
  /* RIEN NE PART TOUT SEUL SUR UNE MERGE REQUEST DÉJÀ MERGÉE : une note sur une MR mergée il y a
     dix jours, c'est du bruit pour son auteur. Le bouton « Publier » reste là pour qui le veut. */
  if (mr && mr.merged_at) return false;
  if (cfg.auto_post_blocking_only !== '1') return true;
  return (findings || []).some((f) => f && f.severity === 'blocker');
}

/* PUBLIER LE RAPPORT EN COMMENTAIRE SUR LA MERGE REQUEST.
 *
 * Un seul chemin pour les deux façons de le déclencher — le bouton « Publier sur … » d'un
 * rapport existant, et le réglage « publier automatiquement ». Deux chemins auraient fini par
 * poster deux textes différents, et c'est précisément ce qui ne doit pas arriver quand on
 * écrit chez les autres : ce que le bouton envoie doit être ce que l'automatisme envoie.
 *
 * Ce qui part, c'est le rapport TEL QU'IL EST SUR LE DISQUE, pas un texte reçu du navigateur.
 * L'écran affiche peut-être une version antérieure, ou un rendu HTML : la source de vérité
 * est le fichier que la review a écrit.
 */
/* LA SIGNATURE (`review_signature`, décochée d'office) : une ligne sous ce qui est publié sur la forge, lue par des
   gens qui n'ont pas Mergerie. Un seul endroit la pose, pour le rapport comme pour son lien. Son texte est celui
   de l'équipe (`review_signature_text`) ou, vide, celui de l'application. */
/* NETTOYÉ ICI, à l'usage : les réglages d'équipe arrivent aussi par le dépôt partagé, sans passer par
   `updateConfig`. Une ligne, 300 caractères ; un texte qui commence par « / » serait lu par GitLab comme une
   action rapide (`/merge`, `/approve`) exécutée avec MON jeton — il est refusé, le texte de l'application sert. */
function texteSignature(cfg) {
  const brut = String((cfg && cfg.review_signature_text) || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return brut && !brut.startsWith('/') ? brut : t('report.signature');
}
/* Ce qui part est aussi DÉSARMÉ en entier (`forge.sansActionRapide`) : le rapport vient d'un agent qui a lu le code
   de la merge request, le gabarit du lien vient du dépôt partagé — ni l'un ni l'autre ne doit pouvoir faire
   exécuter `/merge` avec mon jeton. Tout commentaire publié par la review passe par `signer`. */
const signer = (cfg, corps) => forge.sansActionRapide(cfg && cfg.review_signature === '1' ? `${corps}\n\n---\n${texteSignature(cfg)}` : corps);

async function publierRapport(mr, cfg, { onLog = () => {} } = {}) {
  const rev = db.prepare('SELECT * FROM review WHERE mr_id = ?').get(mr.id);
  const chemin = rev && rev.md_path;
  if (!chemin || !fs.existsSync(chemin)) throw new Error(t('err.review.no-report'));
  const brut = fs.readFileSync(chemin, 'utf8').trim();
  if (!brut) throw new Error(t('err.review.empty-report'));
  const corps = signer(cfg, brut);

  const now = new Date().toISOString();
  /* En démo la forge n'existe pas : on écrit dans le fil de commentaires simulé, celui-là
     même que l'écran relit. Sans quoi le bouton serait le seul de l'écran à ne mener qu'à
     une erreur — c'est déjà ce qui était arrivé au bouton « Reviewer ». */
  const note = demoReview.isDemo()
    ? { id: demoComments.post(mr.id, corps, null).notes[0].id }
    : await forge.clientFor(mr).postMrNote(cfg, mr.project, mr.iid, corps);

  db.prepare('INSERT INTO comment_log (mr_id, body, gitlab_note_id, sent_at) VALUES (?,?,?,?)')
    .run(mr.id, corps, note && note.id, now);
  db.prepare('UPDATE review SET comment_posted_at = ? WHERE mr_id = ?').run(now, mr.id);
  onLog(t('log.review.posted', { forge: forge.label(forge.forgeOf(mr)) }));
  return { posted_at: now, note_id: note && note.id };
}

/* PUBLIER LE LIEN DU RAPPORT, au lieu du rapport.
 *
 * Six cents lignes de rapport recopiées dans un commentaire de merge request, personne ne les
 * lit — et la passe suivante en repose six cents autres. Quand l'équipe partage un dépôt de
 * données, le rapport y vit déjà, en Markdown, rendu par la forge : il suffit d'en donner
 * l'ADRESSE. Le commentaire tient en trois lignes, la merge request reste lisible, et le
 * rapport garde un seul exemplaire — celui que tout le monde relit au même endroit.
 *
 * DEUX CONDITIONS, et on ne publie pas sans elles : le fichier doit être dans le dépôt, et le
 * dépôt doit être à jour sur la forge. Publier un lien vers un fichier resté sur cette machine
 * enverrait l'équipe sur un 404 — pire qu'un commentaire absent, parce qu'on croit avoir fait
 * le travail. On lance donc un tour de synchro, puis on vérifie ; si ça ne passe pas (hors
 * ligne, rebase en cours), on le DIT et on ne poste rien. */
/* CE LIEN EST-IL DÉJÀ PARTI — ET PAS SEULEMENT DEPUIS CE POSTE ?
 *
 * Le bouton du rapport le sait : `review.comment_posted_at` voyage dans le dépôt de données, et
 * il passe donc à « Republier » chez tout le monde. Le bouton du LIEN ne posait aucune marque :
 * deux clics, ou un collègue après soi, et deux commentaires partaient sans un mot.
 *
 * On n'ajoute pas de colonne pour autant. Le lien d'une passe porte l'uid de cette passe — le
 * fichier du dépôt s'appelle `<uid>.md` —, et tout commentaire posté est enregistré dans
 * `comment_log`, qui voyage avec la merge request. Chercher cet uid dans les commentaires déjà
 * enregistrés répond exactement à la question posée : « CETTE passe a-t-elle déjà été annoncée,
 * par moi ou par quelqu'un d'autre ? » `instr` et non `LIKE` : un `_` dans un nom de projet est
 * un joker pour `LIKE`, et la réponse doit être exacte.
 */
function lienDejaPublie(mrId) {
  const version = db.prepare('SELECT uid, version FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(mrId);
  if (!version || !version.uid) return null;
  const ligne = db.prepare('SELECT sent_at FROM comment_log WHERE mr_id = ? AND instr(body, ?) > 0 ORDER BY id DESC LIMIT 1')
    .get(mrId, version.uid);
  return ligne ? { at: ligne.sent_at, version: version.version } : null;
}

/* LE TEXTE DU COMMENTAIRE, que l'équipe peut écrire elle-même.
 *
 * Vide, c'est le message livré — qui suit la langue de l'interface, comme le reste. Rempli,
 * c'est celui de l'équipe, mot pour mot : « merci de relire avant vendredi », une convention
 * interne, la langue du client. Les variables sont remplacées ; celles qu'on ne connaît pas
 * restent TELLES QUELLES, parce qu'une accolade dans un texte est plus souvent une accolade
 * qu'une faute de frappe — et effacer en silence un mot qu'on n'a pas compris serait pire.
 *
 * `{note}` vaut la chaîne vide quand la passe n'a pas de note : c'est à l'équipe de décider si
 * sa phrase le supporte. Le message livré, lui, a ses deux versions.
 */
/* LES CONSTATS DE LA PASSE, PAR SÉVÉRITÉ — pour que le commentaire dise d'un coup d'œil s'il y a
   quelque chose de bloquant, sans ouvrir le rapport. Même compte que la carte de l'écran : les
   constats de CETTE passe, hors ceux qu'elle a vus résolus. */
function constatsParSeverite(mrId, version) {
  const n = { blocker: 0, major: 0, minor: 0, info: 0 };
  for (const r of db.prepare(`SELECT severity, COUNT(*) AS c FROM finding
    WHERE mr_id = ? AND version = ? AND status != 'resolved' GROUP BY severity`).all(mrId, version)) {
    if (r.severity in n) n[r.severity] = r.c;
  }
  return n;
}

function messageLien(cfg, { url, version, note, mr, constats }) {
  const gabarit = String((cfg && cfg.review_link_template) || '').trim();
  if (!gabarit) {
    return note == null
      ? t('mr.link.comment', { url, v: version })
      : t('mr.link.comment-note', { url, v: version, note });
  }
  const c = constats || { blocker: 0, major: 0, minor: 0 };
  const valeurs = {
    url, v: version, note: note == null ? '' : note,
    iid: mr.iid, project: mr.project, title: mr.title || '',
    blockers: c.blocker, majors: c.major, minors: c.minor,
  };
  return gabarit.replace(/\{(\w+)\}/g, (brut, cle) => (cle in valeurs ? String(valeurs[cle]) : brut));
}

async function publierLienRapport(mr, cfg, { onLog = () => {} } = {}) {
  if (!datasync.estConfigure()) throw new Error(t('err.review.no-data-repo'));
  const version = db.prepare('SELECT * FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(mr.id);
  if (!version) throw new Error(t('err.review.no-report'));

  const chemin = store.cheminSur('review_version', version);
  if (!chemin) throw new Error(t('err.review.no-shared-file'));

  /* Le tour de synchro est celui du pied de page : commit, rebase, push. Il peut rendre `null`
     — un autre tour tournait déjà —, auquel cas l'état ci-dessous tranche de toute façon. */
  try { await datasync.tour(); } catch { /* la raison est dans l'état, lue juste après */ }
  const etat = datasync.statut();
  if (!fs.existsSync(path.join(SHARED_DIR, chemin))) throw new Error(t('err.review.not-shared-yet'));
  if (etat.enAvance) throw new Error(t('err.review.not-pushed', { n: etat.enAvance }));

  /* UN DÉPÔT PEUT NE PAS AVOIR D'ADRESSE WEB : un dépôt de données posé sur un disque partagé
     ou une clé USB (`/mnt/equipe/data.git`) se synchronise très bien, mais il n'y a rien à
     donner à cliquer. Ce n'est pas « aucun dépôt configuré » — le dire ainsi enverrait dans les
     réglages remplir un champ déjà rempli. */
  const lien = datasync.lienFichier(chemin);
  if (!lien) throw new Error(t('err.review.no-web-url'));

  const note = version.note_value == null ? null : Math.round(version.note_value * 100) / 10;
  const corps = signer(cfg, messageLien(cfg, {
    url: lien, version: version.version, note: note == null ? null : String(note).replace('.', ','), mr,
    constats: constatsParSeverite(mr.id, version.version),
  }));

  const now = new Date().toISOString();
  const forgeNote = demoReview.isDemo()
    ? { id: demoComments.post(mr.id, corps, null).notes[0].id }
    : await forge.clientFor(mr).postMrNote(cfg, mr.project, mr.iid, corps);
  db.prepare('INSERT INTO comment_log (mr_id, body, gitlab_note_id, sent_at) VALUES (?,?,?,?)')
    .run(mr.id, corps, forgeNote && forgeNote.id, now);
  onLog(t('log.review.link-posted', { forge: forge.label(forge.forgeOf(mr)) }));
  return { posted_at: now, note_id: forgeNote && forgeNote.id, url: lien, path: chemin };
}

// Produit (ou reproduit) la review pour une MR. L'explication pédagogique (2e appel IA)
// est optionnelle : `opts.explain` la force (true/false) ; sinon on suit le réglage global
// `review_explain`. En review seule, l'explication reste disponible à la demande (explainMr).
// `opts.incremental` : ne diffuser que le delta depuis le dernier SHA reviewé et fournir
// le rapport précédent en contexte, pour un rapport COMPLET mis à jour à moindre coût.
/* `opts.demande` : « RÉGÉNÉRER LE RAPPORT » avec la demande du relecteur. Le même parcours qu'une review
   — bloc de constats, lignes, note, puis contrôle des constats et réécriture —, sur le diff complet, avec
   l'ancien rapport en donnée et la demande en consigne PRIORITAIRE, rappelée à la réécriture. Ce n'est
   pas une nouvelle review pour autant : l'explication précédente est gardée, la MR ne change pas d'état,
   et rien n'est publié ni annoncé tout seul — c'est un geste qu'on vient de faire, devant l'écran. */
async function reviewMr(repo, mr, onLog = () => {}, opts = {}) {
  const debut = Date.now();   // la durée affichée au-dessus du rapport : clone, agent et contrôles compris
  const cfg = getConfig();
  const demande = String(opts.demande || '').trim();
  const explain = demande ? false : (opts.explain != null ? !!opts.explain : cfg.review_explain !== '0');
  /* LE GARDE-FOU DE L'INTENTION (`retouches-intention.js`) : Converger passe le relevé de sa passe ; sinon, ce qu'une
     session a retiré de commentaires, de tests ou de documentation en poussant sur cette branche attend ici. La revue
     porte alors sur TOUTE la branche — le delta ne montrerait qu'un texte devenu cohérent avec le code — et reçoit les
     lignes retirées à confronter au code. Une régénération à la demande ne le consomme pas. */
  const attente = demande ? { releve: null, lu: [] } : retouchesIntention.pourRevue(mr.id, opts.retouches);
  const retouche = attente.releve;
  if (retouche && !opts.retouches) onLog(t('log.review.retouches', { n: retouche.n, count: retouche.n }));
  const ctx = await prepareContext(cfg, repo, mr, onLog, { incremental: demande || retouche ? false : opts.incremental, entites: true });
  const { cwd, outDir, diffStorePath, generate, cleanupLinked, incremental, nonceFindings, releve, derive, refMergee, entites } = ctx;
  /* LECTURE SEULE, PROUVÉE APRÈS COUP (plan_secure.md, lot A, point 5) : `--restricted` et
     `Write`/`Edit` interdits sont des FLAGS — ils ne prouvent rien sur Copilot, ni sur un bug du
     CLI, ni sur un outil qu'on aurait oublié d'interdire. Le relevé d'AVANT sert à comparer
     après le run ; en démo (pas de dépôt git réel), il vaut `null` et ne déclenche jamais rien. */
  const empreinteAvant = await releve();

  try {
    // En incrémental, l'IA ne voit QUE le delta : on lui donne le rapport précédent en
    // contexte et on lui demande un rapport complet à jour (mêmes exigences et format).
    let extra = '';
    if (demande) {
      const prev = db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(mr.id);
      const previous = (prev && prev.md_path && fs.existsSync(prev.md_path)) ? controle.sansSection(fs.readFileSync(prev.md_path, 'utf8')) : '';
      extra = `\n\n${t('review.modify.prompt', { previous: nonFiable('rapport précédent', previous) || '(aucun)', demande })}`;
      onLog(t('log.review.modify'));
    } else if (incremental) {
      const prev = db.prepare('SELECT md_path FROM review WHERE mr_id = ?').get(mr.id);
      const previous = (prev && prev.md_path && fs.existsSync(prev.md_path)) ? fs.readFileSync(prev.md_path, 'utf8') : '';
      extra = `\n\n${t('review.prompt.incrementale-intro')}\n${nonFiable(t('review.prompt.nf.precedent'), previous) || t('review.prompt.aucun')}\n`
        + t('review.prompt.incrementale-consigne');
      onLog(t('log.review.incremental'));
    }

    /* RELIRE A POSTERIORI. Une merge request mergée ne se corrige plus DANS la MR : le préfixe
       le dit à l'IA, qui classe alors ce qu'elle trouve en « à corriger maintenant / à
       surveiller / RAS » — même format de sortie, même parseur, même note. Un préfixe injecté,
       pas un gabarit de plus à administrer. */
    if (mr.merged_at || refMergee) {
      extra += `\n\n${t('review.merged-prefix', { target: mr.target_branch || '', merged_at: mr.merged_at || '' })}`;
      onLog(t('log.review.a-posteriori'));
    }
    /* LES DÉCISIONS DU CHANTIER de la MR (`workspace.md` § 8), portée limitée : la review ne les juge pas,
       elle ne signale pas comme défaut ce qu'une décision a tranché — elle peut dire qu'un changement la contredit. */
    try {
      const b = decisionsChantier.blocPour('mr', mr.id, { repoIds: [mr.repo_id] });
      if (b.n) {
        extra += `\n\n${t('chantier.prompt.review')}\n\n${b.texte}`;
        onLog(t('log.chantier.transmises', { n: b.n, count: b.n, chantiers: b.chantiers.map((w) => w.name).join(', ') }));
      }
    } catch { /* jamais au prix de la review */ }
    // LES CONSTATS REJETÉS À LA MAIN sur cette MR, et pourquoi : ne pas les ressortir (`review/rejets.js`).
    const blocRejets = rejets.blocPrompt(mr.id);
    if (blocRejets) extra += `\n\n${blocRejets}`;
    const blocRetouches = retouchesIntention.blocPrompt(retouche);
    if (blocRetouches) extra += `\n\n${blocRetouches}`;
    onLog(t('log.review.run', { mode: copilot.isDryRun() ? 'dry-run' : 'copilot', incremental: incremental ? t('log.review.run-inc') : '' }));
    let rawReview = await generate(prompts.gabarit('prompt_review', groupes.configPourDepot(cfg, mr.repo_id).config), 'ai-dev-tools-internal/review.md', 'review', extra);
    // On retire le bloc de constats du rapport affiché : il ne doit pas polluer la
    // lecture. Ce qui est enregistré et montré est le Markdown SANS le bloc.
    let { markdown: reviewContent, block } = resolution.splitFindings(rawReview, nonceFindings);
    let findings = resolution.parseFindings(block, { lies: true, regles: ctx.regles });

    /* LE CONTRÔLE DES CONSTATS AVANT LA NOTE : le rapport ci-dessus devient un brouillon, contrôlé
       constat par constat, puis réécrit par la review elle-même. Échec : le brouillon est gardé,
       marqué non vérifié (sa section le dit). */
    let findingsCheck = null;
    let findingsCheckDetail = null;
    let relus = null;
    if (cfg.review_check_findings !== '0') {
      /* LES CONSTATS D'AVANT QUE CETTE PASSE NE SIGNALE PLUS — une régénération demandée comprise. « C'est un faux
         positif, retire-le » tapé dans la demande faisait sortir un vrai bloquant sans trace, si le modèle obéissait :
         relu dans le code, il reste ouvert tant qu'il y est. Retirer un constat, c'est « Rejeter », qui garde la raison
         et que `precedents` respecte. Pas sans bloc complet : la passe n'a pas dit ce qu'elle voyait. */
      let anciens = [];
      if (blocDeConstatsComplet(rawReview, nonceFindings)) {
        try {
          const prevV = db.prepare('SELECT version, reviewed_sha FROM review_version WHERE mr_id = ? ORDER BY version DESC LIMIT 1').get(mr.id);
          anciens = anciensMod.aRelire(await anciensMod.precedents({ cwd, mrId: mr.id, prevV, newSha: mr.current_sha }), findings, ctx.fichiersMr);
        } catch { anciens = []; /* jamais au prix de la review */ }
      }
      const c = await controlerEtReviser({ ctx, rawReview, findings, nonceFindings, onLog, demande, anciens });
      if (c && c.relus) relus = c.relus;
      if (c && c.statut === 'verified') ({ rawReview, markdown: reviewContent, findings, detail: findingsCheckDetail } = c);
      else if (c && c.statut === 'unverified') {
        if (c.findings) findings = c.findings;
        reviewContent += controle.section({ verdicts: [], garde: { reintroduits: [] }, statut: 'unverified' });
      } else if (c && c.section) reviewContent += c.section;
      findingsCheck = c ? c.statut : null;
    }
    /* Un constat écrit côté PROJET LIÉ (hors du dépôt de la MR) n'entre jamais dans la liste suivie, contrôle coché ou
       non : il n'y a rien à corriger ni à publier dans ce dépôt. Contrôlé, il est dans la section du contrôle, hors diff ;
       le rapport le garde dans tous les cas. La consigne demande de l'écrire sur la ligne du diff qui le provoque. */
    findings = findings.filter((f) => !resolution.estCoteLie(f.file));

    /* LA PASSE SÉCURITÉ, après le contrôle (elle n'est pas contrôlée : c'est un second avis) et avant les
       rejets et les décisions, qui valent pour ses constats aussi. Sur toute la MR, même en incrémental. */
    let etatSecurite = cfg.review_security === '1' ? 'incomplet' : 'off';   // le suivi de ses constats d'avant
    let annexe = '';   // la section, ajoutée APRÈS neutralisation du rapport (`saveReviewVersion`)
    if (cfg.review_security === '1' && !demande) {
      const demo = demoReview.isDemo() ? demoReview.constatSecurite(mr, demoDiff.diffPour(mr)) : undefined;
      const s = await securite.passe({ cwd, mr, base: ctx.baseMr, onLog, demo });
      annexe = s.section;
      findings = [...findings, ...s.findings];
      if (s.statut === 'ok') etatSecurite = 'ok';   // `partiel` reste `incomplet` : constats ajoutés, publication retenue
    }

    /* LES CONSTATS QU'UNE DÉCISION DU CHANTIER A ÉCARTÉS (« Pas d'accord — retenir pourquoi ») : même
       empreinte, même fichier. Ils sortent de la liste suivie — ils ne reviennent pas « persistants »
       à chaque passe — et la version garde leur trace : le rapport dit combien, et mène au chantier. */
    let ecartesChantier = [];
    try {
      ecartesChantier = decisionsChantier.ecartes(mr.id, findings);
      if (ecartesChantier.length) {
        findings = anciensMod.sansEcartes(findings, ecartesChantier);
        onLog(t('log.review.chantier-ecartes', { n: ecartesChantier.length, count: ecartesChantier.length }));
      }
    } catch { ecartesChantier = []; }
    // …et ceux qu'un humain a rejetés sur CETTE MR : même sortie, même trace dans la version.
    let ecartesRejet = [];
    try { ecartesRejet = rejets.ecartes(mr.id, findings); } catch { /* jamais au prix de la review */ }
    if (ecartesRejet.length) {
      findings = anciensMod.sansEcartes(findings, ecartesRejet);
      onLog(t('log.review.rejets-ecartes', { n: ecartesRejet.length, count: ecartesRejet.length }));
      ecartesChantier = [...ecartesChantier, ...ecartesRejet];
    }

    let explainContent = null;
    if (explain) {
      onLog(t('log.review.explain'));
      explainContent = await generate(prompts.gabarit('prompt_explain', cfg), 'ai-dev-tools-internal/explanation.md', 'explain');
    } else {
      onLog(t('log.review.explain-skip'));
    }

    /* LE RELEVÉ D'APRÈS, et la comparaison. Une différence ne veut pas forcément dire que
       l'agent a triché — un `git gc` concurrent, un hook d'un AUTRE outil — mais dans le doute,
       le rapport est écarté plutôt que présenté comme fiable : c'est la seule preuve qu'on a
       sur un backend qui ne restreint rien lui-même (Copilot). */
    const detail = await derive(empreinteAvant);
    if (detail) {
      // L'historique garde une trace du run — mais jamais posée comme version courante (voir
      // saveReviewVersion) — puis on lève : le job appelant (processList) sait déjà consigner
      // une erreur de MR (last_error, journal, notification), le même chemin qu'un dépôt injoignable.
      saveReviewVersion(mr, outDir, {
        reviewContent, explainContent, diffStorePath, kind: demande ? 'modify' : 'review', noExplain: demande ? false : !explain,
        instruction: demande || null, compromised: true, compromisedDetail: detail, entites, dureeMs: Date.now() - debut, annexe,
      });
      onLog(t('log.review.compromised', { detail }));
      throw new Error(t('err.review-compromised', { detail }));
    }

    // Régénération : `noExplain` faux et pas d'explication produite → l'explication précédente est gardée.
    const { version, mdPath, explPath, now, noteValue } = saveReviewVersion(mr, outDir, {
      reviewContent, explainContent, diffStorePath, kind: demande ? 'modify' : 'review', noExplain: demande ? false : !explain,
      instruction: demande || null, entites, findingsCheck, findingsCheckDetail, ecartesChantier, dureeMs: Date.now() - debut, annexe, regles: ctx.regles,
    });
    onLog(t('log.review.saved', { version }));
    if (!demande) { try { retouchesIntention.solder(mr.id, version, retouche, attente.lu); } catch { /* jamais au prix de la review */ } }
    if (demande) {
      if (noteValue == null) onLog(t('log.review.note-missing'));
      await trackResolution({ cwd, mr, version, findings, newSha: mr.current_sha, onLog, blocComplet: blocDeConstatsComplet(rawReview, nonceFindings), etatSecurite, relus });
      return { mdPath, explPath, version };
    }
    /* Aucune note extraite : le rapport existe, mais la liste ne saura ni le colorer ni le
       classer. Le dire ICI, dans le journal du job, plutôt que de laisser découvrir un « — »
       trois jours plus tard en se demandant si la review a échoué. */
    if (noteValue == null) onLog(t('log.review.note-missing'));
    // Note pour la notif « review sous un seuil » (le client décide selon SON seuil).
    notify.push('review_done', { mr_id: mr.id, iid: mr.iid, note10: noteValue == null ? null : Math.round(noteValue * 1000) / 100 });
    require('../core/events').emit('review.completed', { mr_id: mr.id, iid: mr.iid, note10: noteValue == null ? null : Math.round(noteValue * 1000) / 100 }).catch(() => {});

    // Suivi de résolution : compare aux constats de la passe précédente.
    await trackResolution({ cwd, mr, version, findings, newSha: mr.current_sha, onLog, blocComplet: blocDeConstatsComplet(rawReview, nonceFindings), etatSecurite, relus });

    /* Le SHA relu : la tête de la branche — ou, pour une MR mergée relue par sa ref, la tête
       de la MR telle que la forge la garde (`current_sha` peut dater d'avant le merge). */
    const shaRelu = refMergee && refMergee.headSha ? refMergee.headSha : null;
    db.prepare(`UPDATE mr SET reviewed_sha = COALESCE(?, current_sha), current_sha = COALESCE(current_sha, ?), status = 'reviewed', last_error = NULL, updated_at = ?, status_at = ? WHERE id = ?`)
      .run(shaRelu, shaRelu, now, now, mr.id);

    /* Publication automatique, si — et seulement si — le réglage le demande. Elle a lieu APRÈS
       l'enregistrement : le rapport est acquis, et une forge injoignable ne doit pas le faire
       disparaître. D'où le `catch` qui se contente de le dire dans le journal du job, comme
       pour le verdict d'un vérificateur (`jobs.js`). */
    /* Et son filtre : `auto_post_blocking_only` ne laisse passer que les rapports portant au
       moins un constat « blocker ». Le rapport lui-même est enregistré dans tous les cas —
       ce réglage décide de ce qui part chez les autres, jamais de ce qui est produit. Le
       journal du job dit quand une publication a été retenue, et combien de constats la
       passe comptait : « 0 constat » signale un bloc de constats absent du rapport, ce qui
       est un tout autre problème que « rien de bloquant ». */
    /* LE BLOC DE CONSTATS, COMPLET, AVANT DE PUBLIER TOUT SEUL. Un rapport sans bloc — ou au bloc
       jamais refermé — n'a pas suivi le format demandé : le motif le plus probable est une
       réponse détournée (une consigne glissée dans la MR). Il reste enregistré et publiable à
       la main ; il ne part pas chez les autres sans que quelqu'un l'ait lu. */
    const blocComplet = blocDeConstatsComplet(rawReview, nonceFindings);
    if (cfg.auto_post_review === '1' && !blocComplet) {
      onLog(t('log.review.post-no-findings'));
    } else if (cfg.auto_post_review === '1' && etatSecurite === 'incomplet') {
      onLog(t('log.review.post-security-incomplete'));   // un bloquant de sécurité a pu échapper : quelqu'un relit d'abord
    } else if (cfg.auto_post_review === '1') {
      if (publicationAutoRequise(cfg, findings, mr)) {
        /* LE RAPPORT, OU SON LIEN. Quand l'équipe partage un dépôt de données, elle peut
           demander que ce soit l'ADRESSE du rapport qui parte : trois lignes au lieu de six
           cents, et un seul exemplaire relu au même endroit.
           SI LE LIEN NE PEUT PAS ÊTRE FAIT — plus de dépôt configuré, dépôt sur un chemin
           local, synchro qui ne passe pas — ON POSTE LE RAPPORT, et le journal dit pourquoi.
           Se taire serait pire : la case cochée au-dessus dit « préviens l'auteur », et c'est
           cette promesse-là qu'on tient ; le choix du lien n'était que la FORME. */
        const parLien = cfg.auto_post_review_link === '1' && datasync.estConfigure();
        let poste = false;
        if (parLien) {
          try { await publierLienRapport(mr, cfg, { onLog }); poste = true; }
          catch (e) { onLog(t('log.review.link-fallback', { message: e.message })); }
        }
        if (!poste) {
          try { await publierRapport(mr, cfg, { onLog }); }
          catch (e) { onLog(t('log.review.post-failed', { message: e.message })); }
        }
      } else {
        onLog(t('log.review.post-skipped', { total: findings.length }));
      }
    }

    return { mdPath, explPath, version };
  } finally {
    // Garantie lecture seule des projets liés, quoi qu'il arrive.
    await cleanupLinked();
  }
}

/* Persiste les constats de la passe `version` avec leur statut relatif à la passe
   précédente, et stocke les agrégats sur la ligne review_version. Best-effort :
   une défaillance du suivi ne doit pas faire échouer la review elle-même. */
/* Le bloc de constats au nonce de la passe, ouvert ET refermé. */
function blocDeConstatsComplet(raw, nonce) {
  const s = refermer(raw, 'FINDINGS', nonce);
  const debut = s.indexOf(resolution.START(nonce));
  return debut !== -1 && s.indexOf(resolution.END(nonce), debut) !== -1;
}

/* `blocComplet` faux — bloc absent, tronqué, au nonce d'un autre run : l'agent n'a pas dit ce qu'il voyait,
   il n'a pas dit que tout était corrigé. Comparer une liste vide aux constats d'avant les passait tous en
   « résolus » ou « disparus ». La version reprend donc ceux d'avant tels quels, sans agrégats : la suivante se
   comparera à eux. */
async function trackResolution({ cwd, mr, version, findings, newSha, onLog, blocComplet = true, etatSecurite = 'ok', relus = null }) {
  try {
    const prevV = db.prepare(
      'SELECT version, reviewed_sha FROM review_version WHERE mr_id = ? AND version < ? ORDER BY version DESC LIMIT 1',
    ).get(mr.id, version);
    if (!blocComplet) {
      onLog(t('log.review.resolution-no-block'));
      if (!prevV) return;
      const now = new Date().toISOString();
      const repris = await resolution.recaler({ cwd,
        previous: anciensMod.suivis(mr.id, prevV.version),
        oldSha: prevV.reviewed_sha,
        newSha });
      const copie = db.prepare(`INSERT INTO finding (mr_id, version, fingerprint, file, line, severity, title, status, recheck, recheck_reason, rule_uid, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
      db.transaction(() => { for (const f of repris) copie.run(mr.id, version, f.fingerprint, f.file, f.line, f.severity, f.title, f.status, f.recheck || null, f.recheck_reason || null, f.rule_uid || null, now); })();
      return;
    }
    /* UN CONSTAT « RÉSOLU » (git-vérifié) NE REVIENT PLUS DANS LA BOUCLE. Sans ce filtre, il
       restait dans `previous` pour la passe suivante, et le nouveau diff — qui ne touche plus
       une ligne déjà corrigée — ne le retrouvait dans aucune plage changée : il retombait donc
       en « disparu, non vérifié », pour toujours, à chaque passe suivante. Un constat « disparu »,
       lui, reste dans la boucle : c'est justement ce qu'on n'a pas encore pu vérifier. */
    // Recalés sur le nouveau code, sans les écartés, avant la passe sécurité (qui reconnaît par empreinte).
    let previous = await anciensMod.precedents({ cwd, mrId: mr.id, prevV, newSha });
    const partage = securite.partagerPrecedents(previous, etatSecurite, findings);   // une passe sécurité muette ne résout rien
    previous = partage.previous;

    const { rows, counts } = await resolution.diffFindings({
      cwd, current: mesureRegles.heriter(findings, previous), previous,
      oldSha: prevV ? prevV.reviewed_sha : null, newSha, onLog, ajuster: (l) => anciensMod.appliquer(l, relus),
    });

    const now = new Date().toISOString();
    const ins = db.prepare(`INSERT INTO finding
      (mr_id, version, fingerprint, file, line, severity, title, status, recheck, recheck_reason, rule_uid, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
    const tx = db.transaction(() => {
      for (const r of rows) ins.run(mr.id, version, r.fingerprint, r.file, r.line, r.severity, r.title, r.status, r.recheck || null, r.recheck_reason || null, r.rule_uid || null, now);
      for (const r of partage.reportes) ins.run(mr.id, version, r.fingerprint, r.file, r.line, r.severity, r.title, r.status, r.recheck || null, r.recheck_reason || null, r.rule_uid || null, now);
      // Les agrégats ne valent que dès la 2e passe (avant, tout est « nouveau »).
      if (prevV) {
        db.prepare('UPDATE review_version SET n_new=?, n_persistent=?, n_resolved=?, n_disappeared=? WHERE mr_id=? AND version=?')
          .run(counts.n_new, counts.n_persistent, counts.n_resolved, counts.n_disappeared, mr.id, version);
      }
    });
    tx();
  } catch (e) {
    onLog(t('log.review.resolution-skip', { message: e.message.split('\n')[0] }));
  }
}

/* « RÉGÉNÉRER LE RAPPORT » : le parcours complet de la review (`reviewMr`), demande du relecteur en tête —
   contrôle des constats compris. Écrire le rapport sans ce contrôle donnait une version courante, notée
   et publiable, dont aucun constat n'avait été vérifié. */
async function modifyReview(repo, mr, instruction, onLog = () => {}) {
  const demande = String(instruction || '').trim();
  if (!demande) throw new Error(t('err.instruction-requise'));
  return reviewMr(repo, mr, onLog, { demande });
}

/* POSER UNE QUESTION SUR UNE REVUE, sans y toucher.
 *
 * « Pourquoi ce constat ? », « le point 3 vaut-il aussi pour l'autre appelant ? » — on avait
 * pour seul geste « Demander une modification », qui RÉÉCRIT le rapport et en fait une version
 * de plus. Demander un éclaircissement coûtait donc le rapport qu'on était en train de lire,
 * et la note pouvait changer au passage.
 *
 * Une question ne produit donc NI version, NI note, NI fichier de rapport : elle s'ajoute à
 * l'historique des échanges (`agent_pass`, scope `review`) et c'est tout. La consigne le dit à
 * l'agent, mais la garantie ne tient pas au prompt : ce code n'écrit simplement nulle part
 * ailleurs — un agent qui réécrirait le rapport de son propre chef n'aurait aucun effet.
 *
 * Elle REPREND la session de review quand il y en a une : l'agent a déjà lu le diff et son
 * propre rapport, donc la réponse coûte une question, pas une relecture complète. */
async function askReview(repo, mr, question, onLog = () => {}) {
  const cfg = getConfig();
  const rev = db.prepare('SELECT * FROM review WHERE mr_id = ?').get(mr.id);
  const rapport = (rev && rev.md_path && fs.existsSync(rev.md_path))
    ? fs.readFileSync(rev.md_path, 'utf8') : '';

  const { generate, cleanupLinked, releve, derive } = await prepareContext(cfg, repo, mr, onLog);
  const empreinteAvant = await releve();
  try {
    /* LE RAPPORT PRÉCÉDENT EST UNE DONNÉE (plan_secure.md, lot D, point 2) : il vient d'un
       fichier que l'IA a elle-même écrit une passe plus tôt, mais qui peut recopier — voire
       citer tel quel — un extrait de diff ou de ticket. Le `"""` d'avant se refermait sur
       n'importe quel `"""` que le texte contenait ; `nonFiable()` le ferme avec un nonce que
       rien dans le texte ne peut deviner. */
    const extra = `

${t('review.ask.report-label')}
${rapport ? nonFiable('rapport de revue actuel', rapport) : t('review.ask.no-report')}`
      + `

${t('review.ask.question', { question })}`;
    onLog(t('log.review.ask', { mode: copilot.isDryRun() ? 'dry-run' : t('log.mode.ai') }));
    const reponse = await generate(t('review.ask.prompt'), 'ai-dev-tools-internal/question.md', 'question', extra, { question });
    const detail = await derive(empreinteAvant);
    if (detail) {
      agentpass.record('review', mr.id, 0, { kind: 'question', prompt: question, text: reponse, compromised: 1, compromisedDetail: detail });
      onLog(t('log.review.compromised', { detail }));
      throw new Error(t('err.review-compromised', { detail }));
    }
    /* La question et sa réponse rejoignent l'historique des échanges. `unit_id = 0` : une MR
       n'a qu'un fil, là où une session a une unité par projet. */
    const { n } = agentpass.record('review', mr.id, 0, { kind: 'question', prompt: question, text: reponse });
    onLog(t('log.review.ask-saved', { n }));
    return { n, reponse };
  } finally {
    await cleanupLinked();
  }
}

// Génère la SEULE explication pédagogique pour la version courante d'une MR déjà
// reviewée (1 appel IA), sans retoucher au rapport. Sert au bouton « Générer
// l'explication » quand la review a été lancée en mode « review seule ».
async function explainMr(repo, mr, onLog = () => {}) {
  const cfg = getConfig();
  const { outDir, generate, cleanupLinked } = await prepareContext(cfg, repo, mr, onLog);

  try {
    onLog(`explication IA (${copilot.isDryRun() ? 'dry-run' : 'copilot'})`);
    const explainContent = await generate(prompts.gabarit('prompt_explain', cfg), 'ai-dev-tools-internal/explanation.md', 'explain');

    // On rattache l'explication à la version courante, sans créer de nouvelle version.
    const last = db.prepare('SELECT MAX(version) v FROM review_version WHERE mr_id = ?').get(mr.id);
    const version = last && last.v ? last.v : 1;
    const explPath = path.join(outDir, `explanation-v${version}.md`);
    fs.writeFileSync(explPath, explainContent, 'utf8');

    const now = new Date().toISOString();
    db.prepare('UPDATE review_version SET explanation_path = ? WHERE mr_id = ? AND version = ?').run(explPath, mr.id, version);
    db.prepare('UPDATE review SET explanation_path = ?, updated_at = ? WHERE mr_id = ?').run(explPath, now, mr.id);
    onLog(t('log.review.explain-saved', { version }));
    return { explPath, version };
  } finally {
    await cleanupLinked();
  }
}

module.exports = { prepareContext, controlerEtReviser, reviewMr, modifyReview, askReview, explainMr, fillTemplate, publierRapport, publierLienRapport, messageLien, constatsParSeverite, lienDejaPublie, publicationAutoRequise };
