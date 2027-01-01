'use strict';
/* « Question libre » : poser une question à l'IA SANS dépôt ni dossier, et garder la trace.
 *
 * C'est l'exploration débarrassée du code : même forme (une question, une réponse Markdown,
 * une session d'agent reprenable, des suivis qui continuent la même session), mais aucune
 * cible à préparer — donc pas de clone, pas de checkout, pas de garantie de lecture seule à
 * tenir sur un dépôt.
 *
 * OÙ TOURNE L'AGENT. Dans un dossier à lui, sous `tasks/ask/<id>/`. Trois raisons, dans cet
 * ordre : un agent qui décide d'écrire un fichier ne doit pas le semer dans le dépôt de
 * l'outil ni dans le répertoire courant de l'utilisateur ; le `cwd` fait partie de l'identité
 * d'une session d'agent, donc il doit être STABLE d'une passe à l'autre pour que `--resume`
 * fonctionne ; et c'est là qu'on lui demande d'écrire sa réponse, plutôt que de la lire sur la
 * sortie standard où elle arrive tronquée ou mêlée aux traces de l'agent.
 */

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const localsession = require('../data/localsession');
const copilot = require('../agent/copilot');
const agentpolicy = require('../agent/policy');
const agentsession = require('../agent/session');
const agentpass = require('../agent/pass');
const pieces = require('../agent/pieces');
const { TASKS_DIR, ensureDir } = require('../core/paths');
const { t } = require('../core/i18n');
const { nonFiable, nonceRun } = require('../core/nonfiable');
const questionsIA = require('../agent/questions');
const { getConfig } = require('../data/config');
const chantierQuestion = require('../notes/chantiers-question');
const decisionsChantier = require('../notes/chantiers-decisions');
const localrepos = require('../git/localrepos');
const integrite = require('../git/integrite');
const jiraplan = require('../integrations/jiraplan');

const now = () => new Date().toISOString();

/* Le handle de session est recollé depuis `local_session` : il ne vaut que dans le `~/.claude`
   de cette machine, alors que la question et sa réponse, elles, se partagent. */
const questionById = (id) => localsession.resoudre('question',
  db.prepare('SELECT * FROM question WHERE id = ?').get(Number(id)));

const CHAMPS_SESSION = ['session_key', 'session_backend', 'session_cwd'];

function setQuestion(id, patch) {
  const session = {};
  const reste = {};
  for (const [k, v] of Object.entries(patch)) {
    if (CHAMPS_SESSION.includes(k)) session[k] = v; else reste[k] = v;
  }
  if (Object.keys(session).length) {
    const ligne = db.prepare('SELECT uid FROM question WHERE id = ?').get(id);
    if (ligne) localsession.ecrire('question', ligne.uid, { ...localsession.lire('question', ligne.uid), ...session });
  }
  const cols = Object.keys(reste).map((k) => `${k} = @${k}`).join(', ');
  if (!cols) return;
  db.prepare(`UPDATE question SET ${cols}, updated_at = @u WHERE id = @id`).run({ ...reste, u: now(), id });
}

// Le dossier de travail d'une question : son `cwd` d'agent et le fichier de sa réponse.
const questionDir = (id) => path.join(TASKS_DIR, 'ask', String(id));

const REPONSE_REL = 'reponse.md';
// Le contexte pioché dans un chantier, lu UNE fois (Jira, Confluence) puis figé pour les passes suivantes.
const CONTEXTE_REL = 'contexte-chantier.md';

/* La réponse est ÉCRITE PAR L'AGENT dans un fichier, pas lue sur la sortie standard : les
   agents y mêlent leurs traces d'outil, et une réponse longue y arrive tronquée. On garde
   quand même le repli sur la sortie — une réponse dans un format inattendu vaut mieux que
   « rien à afficher ». */
function construirePrompt(question, { suivi, precedente, reprise, piecesBloc = '', contexte = '', nonceQuestions = null, locauxBloc = '' }) {
  /* La réponse précédente n'est réinjectée que HORS session : quand l'agent s'en souvient,
     la redonner lui ferait relire son propre texte au lieu de son raisonnement. */
  const prev = (precedente && !reprise)
    ? `\n\n${t('ask.prompt.precedente')}\n${nonFiable(t('ask.prompt.nf.precedente'), precedente)}\n${t('ask.prompt.precedente-suite')}`
    : '';
  const entete = suivi
    ? `${t('ask.prompt.question-suivi')}${question}`
    : `${t('explore.prompt.question')}${question}`;
  /* Le contexte d'un chantier (éléments piochés, décisions) part HORS session reprise seulement, comme la
     réponse précédente : un agent qui reprend sa session l'a déjà lu. */
  const ctx = contexte && !reprise ? `\n\n${contexte}` : '';
  /* L'IA PEUT DEMANDER une précision au lieu de répondre à l'aveugle. Le bloc peut arriver sur la sortie OU
     dans le fichier de réponse (on lui demande d'y écrire) : les deux sont lus. */
  const qs = nonceQuestions
    ? `${questionsIA.questionsInstruction(nonceQuestions, { sansRepondre: true })}\n\n${t('ask.questions.ou')}\n\n`
    : '';
  return `${entete}${prev}${ctx}${piecesBloc}${locauxBloc}\n\n${qs}`
    /* « aucun fichier à lire » ne vaut plus dès qu'une pièce est jointe : on ne peut pas
       demander d'ouvrir un document et interdire de lire un fichier dans la même phrase. */
    + (locauxBloc ? `${t('ask.prompt.cadre-locaux')}\n\n` : piecesBloc || ctx
      ? `${t('ask.prompt.cadre-pieces')}\n\n`
      : `${t('ask.prompt.cadre')}\n\n`)
    + (agentpolicy.sortieSurStdout('ask', copilot.COPILOT_BIN)
      ? t('ask.prompt.sortie-stdout')
      : t('ask.prompt.sortie-fichier', { rel: REPONSE_REL }));
}

/* Exécute une question (première passe ou suivi). `opts.instruction` = question de suivi :
   elle reprend la session de l'agent, qui garde ainsi le fil de l'échange. */
async function runQuestion(id, onLog = () => {}, opts = {}) {
  const q = questionById(id);
  if (!q) throw new Error(t('err.question-introuvable'));

  const instruction = String((opts.instruction || '')).trim();
  /* APRÈS LES RÉPONSES aux questions de l'IA, ce n'est pas un suivi : c'est la première réponse qui se fait
     enfin. La question reste la question posée ; les réponses s'y ajoutent (une session reprise les a déjà). */
  const apresReponses = !!(opts.apresReponses && instruction);
  const suivi = apresReponses ? '' : instruction;
  let question = suivi || q.prompt;
  const titre = question;
  const cwd = questionDir(q.id);
  ensureDir(cwd);
  const outAbs = path.join(cwd, REPONSE_REL);
  const precedente = q.md_path && fs.existsSync(q.md_path) ? fs.readFileSync(q.md_path, 'utf8') : null;

  setQuestion(q.id, { status: 'running', last_error: null });

  /* Le `cwd` fait partie de l'identité d'une session : si celle qu'on a enregistrée vient
     d'ailleurs (session fournie à la main, dossier de données déplacé), on ne la reprend pas
     — l'agent répondrait « session inconnue » et on perdrait la passe. */
  const reprenable = !copilot.isDryRun() && agentsession.reprenable();
  let reprise = reprenable && !!q.session_key;
  if (reprise && q.session_cwd && path.resolve(q.session_cwd) !== path.resolve(cwd)) {
    onLog(t('log.ask.cwd-mismatch'));
    reprise = false;
  }
  if (apresReponses) question = reprise ? instruction : `${q.prompt}\n\n${instruction}`;

  /* Les pièces jointes vivent DÉJÀ dans le répertoire de travail de l'agent (`ask/<id>`) : on
     les référence par leur nom, sans rien copier. */
  const piecesBloc = pieces.blocPrompt('ask', q.id, { ids: opts.imageIds, dest: cwd, onLog });
  const contexte = await contexteChantier(q, cwd, onLog, opts);
  /* DES DÉPÔTS LOCAUX À LIRE (la question d'un plan de tickets sans dépôt cloné) : résolus à chaque passe, ouverts par
     `--add-dir`, annoncés par leur chemin. Un dossier disparu est dit et sauté. La saveur devient celle d'une
     exploration — lecture seule aussi, mais faite pour lire du code. */
  const locaux = [];
  let choisis = [];
  try { choisis = JSON.parse(q.local_dirs_json || '[]') || []; } catch { choisis = []; }
  for (const d of Array.isArray(choisis) ? choisis : []) {
    try { locaux.push({ name: d.name, path: localrepos.projectDir(d.root_id, d.name) }); }
    catch (e) { onLog(t('log.explore.local-absent', { name: String((d && d.name) || '?'), message: e.message })); }
  }
  if (choisis.length && !locaux.length) {
    const e = new Error(t('err.aucun-depot-n-a-pu'));
    setQuestion(q.id, { status: 'error', last_error: e.message, finished_at: now() });
    throw e;
  }
  const addDirs = locaux.map((d) => d.path);
  // Relevé AVANT le run : la configuration git et les hooks de ces dossiers ne doivent pas avoir bougé après.
  const empreintes = new Map();
  for (const d of locaux) empreintes.set(d.path, integrite.empreindreDossierVivant(d.path));
  /* Le relevé d'APRÈS : sur le chemin normal ET quand la passe échoue — une compromission prime sur l'erreur de l'agent. */
  const exigerLocauxIntacts = () => {
    if (!agentpolicy.integriteExigee()) return;
    const touches = locaux.map((d) => [d, integrite.comparerDossierVivant(empreintes.get(d.path), integrite.empreindreDossierVivant(d.path))])
      .filter(([, c]) => c).map(([d, c]) => `${d.name} (${c.join(', ')})`);
    if (!touches.length) return;
    const detail = touches.join(' ; ');
    onLog(t('log.explore.compromised', { detail }));
    const e = new Error(t('err.explore-compromised', { detail }));
    setQuestion(q.id, { status: 'error', last_error: e.message, finished_at: now() });
    throw e;
  };
  const saveur = locaux.length ? 'explore' : 'ask';
  const locauxBloc = locaux.length
    ? `\n\n${t('ask.prompt.locaux')}\n${locaux.map((d) => `- \`${d.path}\` → ${t('explore.prompt.depot-local', { name: d.name })}`).join('\n')}`
    : '';
  const plan = require('./plan').planDeQuestion(q.id);
  // Un nonce NEUF à chaque passe : le prompt porte la consigne à chaque fois, la reprise comprise.
  const nonceQuestions = q.ask_questions ? nonceRun() : null;
  const prompt = construirePrompt(question, { suivi: !!suivi, precedente, reprise, piecesBloc, contexte, nonceQuestions, locauxBloc });
  try { fs.rmSync(outAbs, { force: true }); } catch { /* pas de réponse précédente */ }

  onLog(t('log.ask.run', { mode: copilot.isDryRun() ? 'dry-run' : t('log.mode.ai') }));
  let stdout = '';
  try {
    if (reprenable) {
      const key = `ask-${q.id}`;
      let creee = !reprise;
      let r;
      try {
        r = await agentsession.runInSession({ key, handle: reprise ? q.session_key : null, prompt, cwd, resume: reprise, onLog, saveur, addDirs });
      } catch (e) {
        if (!reprise) throw e;
        // Même repli qu'ailleurs : la session est perdue, pas la question. On repart d'une
        // session neuve en réinjectant la réponse précédente, seul fil qui lui reste.
        onLog(t('log.task.resume-failed', { raison: String(e.message).split('\n')[0] }));
        r = await agentsession.runInSession({
          key, prompt: construirePrompt(question, { suivi: !!suivi, precedente, reprise: false, piecesBloc, contexte, nonceQuestions, locauxBloc }), cwd, resume: false, onLog, saveur, addDirs,
        });
        creee = true;
      }
      stdout = r.text || '';
      copilot.recordUsage('ask', prompt, stdout, null, { kind: 'ask', id: q.id });
      // À chaque passe : une reprise peut rendre un identifiant nouveau (cf. agentsession).
      setQuestion(q.id, { session_key: r.handle, session_backend: r.backend, session_cwd: cwd });
    } else if (copilot.isDryRun() && plan && (opts.apresReponses || precedente || !nonceQuestions)) {
      /* DRY-RUN + PLAN DE TICKETS : les blocs complets au nonce du plan, comme pour une exploration — la chaîne
         entière (job → extraction → version) sans IA. */
      onLog(t('log.dryrun.plan-tickets'));
      stdout = jiraplan.sortieDryRun(plan.nonce, require('./plan').clesAOrdonner(plan));
      fs.writeFileSync(outAbs, stdout, 'utf8');
      copilot.recordUsage('ask', prompt, stdout, null, { kind: 'ask', id: q.id });
    } else if (copilot.isDryRun() && nonceQuestions && !opts.apresReponses) {
      /* Dry-run, première passe : l'agent simule ses questions DANS LE FICHIER de réponse, comme le ferait un
         agent qui suit ce prompt — c'est ce qui exerce tout le trajet question → réponse → reprise sans IA. */
      onLog(`$ ${copilot.COPILOT_BIN} -p "${prompt.replace(/\s+/g, ' ').slice(0, 4000)}" (DRY-RUN — l’agent pose des questions)`);
      fs.writeFileSync(outAbs, questionsIA.dryrunQuestions(nonceQuestions), 'utf8');
      stdout = t('ask.dryrun.precisions');
    } else {
      stdout = await copilot.runPrompt(prompt, cwd, { kind: 'ask', owner: { kind: 'ask', id: q.id }, ...(addDirs.length ? { saveur, addDirs } : {}) }, onLog);
    }
  } catch (e) {
    exigerLocauxIntacts();
    setQuestion(q.id, { status: 'error', last_error: e.message, finished_at: now() });
    throw e;
  }

  /* LECTURE SEULE, PROUVÉE APRÈS COUP sur les dépôts locaux lus : rien n'y est remis à zéro (ce sont les dossiers de
     l'utilisateur), mais une configuration git ou un hook changé pendant le run met la passe en erreur, réponse écartée. */
  exigerLocauxIntacts();

  let contenu = '';
  if (fs.existsSync(outAbs)) contenu = fs.readFileSync(outAbs, 'utf8').trim();

  if (nonceQuestions) {
    const qs = questionsIA.parseQuestions(stdout, nonceQuestions) || questionsIA.parseQuestions(contenu, nonceQuestions);
    if (qs && qs.length) {
      setQuestion(q.id, { status: 'needs_input', questions_json: JSON.stringify(qs), last_error: null });
      onLog(t('log.task.questions', { n: qs.length, count: qs.length }));
      return { needsInput: true };
    }
  }
  if (contenu) {
    copilot.addOutputToLastUsage(contenu);
  } else {
    onLog(t('log.ask.stdout-fallback', { fichier: REPONSE_REL }));
    contenu = (stdout || '').trim() || t('ask.no-answer');
  }

  const mdPath = path.join(cwd, 'question.md');
  const entete = `# ${titre}\n\n> ${t('ask.md.header', { date: new Date().toLocaleString('fr-FR') })}\n\n---\n\n`;
  fs.writeFileSync(mdPath, entete + contenu, 'utf8');
  /* Chaque suivi ÉCRASE `question.md` : on archive donc la passe, sans quoi une étude menée
     en cinq questions ne garderait que la dernière réponse — c'est-à-dire perdrait ce qu'on
     lui demande justement de garder. `unit_id = 0` : une question n'a pas de sous-unité. */
  agentpass.record('ask', q.id, 0, { kind: suivi ? 'followup' : 'run', prompt: titre, text: contenu });
  setQuestion(q.id, { md_path: mdPath, status: 'done', last_error: null, finished_at: now() });
  onLog(t('log.ask.answer-saved'));
  return { mdPath };
}

/* Le contexte d'une question posée depuis un chantier : les éléments piochés (lus une fois, figés dans
   `contexte-chantier.md`) et les décisions du chantier. '' pour une question ordinaire. Une lecture qui
   échoue ne coûte jamais la question : elle part sans le morceau, et le journal le dit. */
async function contexteChantier(q, cwd, onLog, opts) {
  const morceaux = [];
  const sel = chantierQuestion.selectionDe(q);
  if (sel) {
    const fichier = path.join(cwd, CONTEXTE_REL);
    if (!fs.existsSync(fichier)) {
      try {
        const texte = await chantierQuestion.assembler(sel, { cfg: getConfig(), onLog, ...(opts.lecteursChantier || {}) });
        fs.writeFileSync(fichier, texte, 'utf8');
      } catch (e) { onLog(t('log.chantier.question-echec', { raison: String(e.message || e).split('\n')[0] })); }
    }
    if (fs.existsSync(fichier)) morceaux.push(fs.readFileSync(fichier, 'utf8'));
  }
  try {
    const b = decisionsChantier.blocPour('question', q.id);
    if (b.texte) {
      morceaux.push(b.texte);
      onLog(t('log.chantier.transmises', { n: b.n, count: b.n, chantiers: b.chantiers.map((w) => w.name).join(', ') }));
    }
  } catch { /* jamais au prix de la question */ }
  return morceaux.join('\n\n');
}

module.exports = { runQuestion, questionById, questionDir, setQuestion };
