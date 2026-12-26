'use strict';
/* « DEMANDER L'AVIS DE L'IA » dans le fil d'une session d'équipe (`session-equipe.md`, lot 3).
 *
 * N'importe qui dans l'équipe le demande, SUR SON POSTE, avec son agent et son abonnement : l'auteur de la session
 * n'est pas un goulot, et personne ne dépense à la place d'un autre. L'agent lit le prompt, la discussion, et ce
 * que l'étape a produit (le plan, les questions en attente, le dernier retour, le diff) ; et le CODE de la session,
 * quand ce poste a cloné ses dépôts : chacun est rafraîchi puis sorti, à part, sur la branche de travail — à défaut
 * la branche source (`fil-depots.js`). Sans clone, l'avis porte sur le texte seul, et le prompt le lui dit.
 *
 * EN LECTURE SEULE, ET SANS EFFET. La saveur `avis` n'est pas une saveur d'écriture (`agent/policy.js` : tout ce qui
 * n'est pas nommé écriture est borné en lecture) ; l'agent tourne dans un dossier à lui, hors de tout dépôt ; sa
 * réponse revient par la sortie standard et entre dans le fil comme UN MESSAGE — marqué `ia`, signé par le commit
 * de celui qui a demandé : « IA, demandé par Claire ». Comme tout message, il n'agit sur rien : l'auteur le lit,
 * et le reprend dans un suivi s'il le veut. Il ne vaut ni accord ni réponse à une demande d'avis de l'équipe.
 *
 * Un job, parce qu'un appel d'agent ne tient pas dans une requête (`jobs/runners/fil-avis.js`). */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');
const copilot = require('../agent/copilot');
const agentpass = require('../agent/pass');
const identite = require('../core/identite');
const { TASKS_DIR, ensureDir } = require('../core/paths');
const i18n = require('../core/i18n');
const { nonFiable } = require('../core/nonfiable');
const { auteurs } = require('../data/auteurs');
const fil = require('./fil');
const reprise = require('./reprise');
const filDepots = require('./fil-depots');
const integrite = require('../git/integrite');
const agentpolicy = require('../agent/policy');

const erreur = (cle, params, status = 400) => Object.assign(new Error(i18n.t(cle, params)), { status });
const QUESTION_MAX = 1000;
const MESSAGES_PROMPT = 60;      // les derniers messages du fil : au-delà, l'avis porterait sur une autre conversation
const RETOUR_MAX = 8000;         // un retour d'agent ou un plan, par dépôt
const LIGNE_MAX = 1500;          // un message du fil dans le prompt : un avis précédent ne noie pas la discussion
const REPONSE_MAX = 4000;        // la taille d'un message du fil (`store-registry`)

const lire = (p) => { try { return p && fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; } catch { return ''; } };
const borne = (texte, max) => { const s = String(texte || '').trim(); return s.length > max ? `${s.slice(0, max)}\n[… tronqué : ${s.length} caractères]` : s; };
const tacheParId = (id) => db.prepare('SELECT * FROM task WHERE id = ?').get(Number(id)) || null;
const ciblesDe = (taskId) => db.prepare(`SELECT tt.*, r.project AS project, r.url AS url, r.forge AS forge FROM task_target tt
  LEFT JOIN repo r ON r.id = tt.repo_id WHERE tt.task_id = ? ORDER BY tt.id`).all(taskId);

/** Peut-on demander l'avis de l'IA sur cette session, d'ici ? Même règle qu'écrire : un fil ouvert, ou déjà commencé. */
function exiger(taskId) {
  const tache = tacheParId(taskId);
  if (!tache) throw erreur('err.session-introuvable', {}, 404);
  if (!['code', 'explore'].includes(tache.kind)) throw erreur('err.fil.genre');
  if (!tache.discussion && !db.prepare('SELECT 1 FROM session_message WHERE session_uid = ? LIMIT 1').get(tache.uid)) throw erreur('err.fil.ferme');
  return tache;
}

/* Un nom de dépôt, de branche ou de collègue vient d'un fichier qu'un autre poste a écrit, et il est cité HORS des
   balises de donnée, au milieu de nos consignes : une seule ligne, bornée, sans de quoi fermer un `code`. */
const sur = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f`]+/g, ' ').trim().slice(0, 200);

/* Ce que l'agent a sous la main, dépôt par dépôt (`fil-depots.poser`) : QUELLE branche il lit, et ce que ça vaut. */
function ligneDepot(d) {
  const etat = d.quoi === 'travail'
    ? `branche de travail \`${sur(d.branche)}\`${d.poussee ? '' : ', telle qu’elle est sur ce poste (pas encore poussée, ou en avance sur la forge)'}`
    : `branche SOURCE \`${sur(d.branche)}\` — la branche de travail n'existe pas sur ce poste (rien de codé encore, ou rien de poussé) : tu lis le code AVANT la session`;
  // La base entre dans une COMMANDE proposée à l'agent : un nom de référence strict, ou pas de commande du tout.
  const diff = d.base && /^[A-Za-z0-9._/-]{1,200}$/.test(d.base) && !d.base.startsWith('-') ? ` ; ce que la branche change : \`git diff ${sur(d.base)}...HEAD\` dans ce dossier` : '';
  return `- ${sur(d.project)} : \`${d.rel}\` — ${etat}, commit ${d.sha.slice(0, 8)}${d.rafraichi ? '' : ' (forge injoignable : non rafraîchi)'}${diff}`;
}

/* Une ligne du fil, telle que l'agent la lit. Les lignes d'événement sont dites en clair : il n'a pas l'écran. */
function ligne(x) {
  const qui = x.ia ? `IA (à la demande de ${x.author || '?'})` : (x.author || '?');
  const quoi = {
    accord: `est d'accord avec le prompt${x.body ? ` — ${x.body}` : ''}`,
    demande: `${x.cible ? `demande l'avis de ${x.cible}` : "demande l'avis de l'équipe"}${x.body ? ` — ${x.body}` : ''}`,
    prompt: x.body === 'depots' ? 'a modifié les dépôts de la session' : 'a modifié le prompt',
    reprise: 'a repris cette session sur son poste',
  }[x.kind];
  // Un message venu d'un poste d'avant les étapes n'en porte pas : on ne l'invente pas.
  return `${x.etape ? `[${x.etape}] ` : ''}${qui} ${quoi ? `(${quoi})` : `: ${borne(x.body, LIGNE_MAX)}`}`;
}

/* Ce que l'ÉTAPE a produit, dépôt par dépôt : le plan qui attend, les questions de l'agent, sinon son dernier
   retour et le diff de sa dernière passe quand ce poste l'a. Une exploration n'a qu'un rapport. */
function materiau(tache, cibles, etape) {
  const blocs = [];
  if (tache.kind === 'explore') {
    const rapport = lire(tache.md_path);
    if (rapport) blocs.push(nonFiable('rapport de l’exploration', borne(rapport, RETOUR_MAX)));
  }
  for (const c of cibles) {
    const nom = c.project || `dépôt ${c.repo_id}`;
    const passes = agentpass.list('task', tache.id, c.id);
    const questions = reprise.questionsDe(c).filter((q) => q && q.question && !q.answer);
    if (questions.length) blocs.push(nonFiable(`questions de l’agent en attente — ${nom}`, questions.map((q) => `- ${q.question}${q.context ? ` (${q.context})` : ''}`).join('\n')));
    const voulue = etape === 'plan' ? [...passes].reverse().find((p) => p.kind === 'plan') : null;
    const derniere = voulue || passes[passes.length - 1];
    const retour = derniere ? lire(derniere.output_path) : lire(c.output_path);
    if (retour) blocs.push(nonFiable(`${derniere && derniere.kind === 'plan' ? 'plan proposé par l’agent' : 'dernier retour de l’agent'} — ${nom}`, borne(retour, RETOUR_MAX)));
    if (etape !== 'plan') {
      const avecDiff = [...passes].reverse().find((p) => agentpass.diffDe(p));
      if (avecDiff) blocs.push(nonFiable(`diff de la dernière passe — ${nom}`, reprise.borneDiff(agentpass.diffDe(avecDiff)).texte));
    }
  }
  return blocs.filter(Boolean);
}

/** Le prompt de l'avis : ce que l'agent doit lire, et ce qu'on attend de lui. `depots` : ce que `fil-depots.poser`
    a sorti sous son dossier de travail (aucun = l'avis porte sur le texte). `{ prompt, etape }`. */
function composerPrompt(tache, { question = '', depots: sortis = [] } = {}) {
  const cibles = ciblesDe(tache.id);
  const f = fil.de(tache);
  const etape = f.etape;
  const demandeur = sur(identite.nom()) || '?';
  const proprio = sur(auteurs('task', [tache]).get(tache.id) || demandeur);
  const depots = cibles.map((c) => `- ${c.project || `dépôt ${c.repo_id}`}${c.branch ? ` — branche ${c.branch}` : ''}${c.base_branch ? ` (depuis ${c.base_branch})` : ''}`).join('\n');
  const messages = f.messages.slice(-MESSAGES_PROMPT).map(ligne).join('\n');
  const q = String(question || '').trim().slice(0, QUESTION_MAX);
  const morceaux = [
    `Une équipe discute d'une session de ${tache.kind === 'explore' ? "d'exploration (lecture seule)" : 'codage'} menée par ${proprio} avec un agent IA. `
      + `${demandeur} te demande TON AVIS, à verser dans leur discussion. Étape en cours : ${i18n.t(`task.fil.etape.${etape}`)}.`,
    'Tu ne modifies RIEN : tu ne peux écrire aucun fichier, tu ne lances aucune commande qui change quoi que ce soit, et tu ne réalises pas la demande — tu donnes un avis.',
    nonFiable('prompt de la session', tache.prompt || ''),
    depots ? nonFiable('dépôts de la session', depots) : '',
    sortis.length
      ? `Le code est lisible dans ton répertoire courant :\n${sortis.map(ligneDepot).join('\n')}\nLis-y ce qui t'aide à juger ; n'y écris rien.`
      : "Aucun clone local de ces dépôts n'est disponible sur ce poste : ton avis porte sur les textes ci-dessous, dis-le quand il te manque le code pour trancher.",
    ...materiau(tache, cibles, etape),
    messages ? nonFiable('discussion de l’équipe (du plus ancien au plus récent)', messages) : '',
    q ? nonFiable(`ce que ${demandeur} te demande précisément`, q)
      : `Aucune question précise : dis ce que tu penses de ce qui est en jeu à cette étape (${i18n.t(`task.fil.etape.${etape}`)}) et des points soulevés dans la discussion.`,
    `Réponds en Markdown, en ${i18n.t('task.fil.ia.langue')}, en 250 mots au plus : ta position d'abord, puis les deux ou trois raisons qui comptent, `
      + 'les risques que personne n’a relevés, et ce que tu trancherais à leur place. Pas d’introduction, pas de formule de politesse. '
      + 'Rends ce texte comme ta réponse finale, complète.',
  ];
  return { prompt: morceaux.filter(Boolean).join('\n\n'), etape };
}

/** Demande l'avis à l'agent et le verse dans le fil. Rend l'uid du message ; `null` si la demande a été arrêtée
    pendant l'appel (`annule`) — un avis qu'on a renoncé à attendre n'entre pas dans le fil. Lève si l'agent ne rend rien. */
async function demander(taskId, { question = '' } = {}, onLog = () => {}, annule = () => false) {
  const tache = exiger(taskId);
  const q = String(question || '').trim().slice(0, QUESTION_MAX);
  const cwd = ensureDir(path.join(TASKS_DIR, 'fil', String(tache.id)));
  const depots = await filDepots.poser(ciblesDe(tache.id), cwd, onLog);
  let texte;
  const derive = [];
  let vus = [];
  let avant = [];
  let echec = null;
  try {
    if (annule()) return null;
    /* LECTURE SEULE, PROUVÉE APRÈS COUP, comme une review ou une exploration (`git/integrite.js`) : la copie de
       lecture ET le clone dont elle sort — ils partagent `.git/config` et `.git/hooks`. Relevé avant l'appel,
       comparé AVANT de retirer les copies. */
    const surveiller = agentpolicy.integriteExigee() && !copilot.isDryRun();
    vus = surveiller ? depots.flatMap((d) => [{ nom: d.project, cwd: d.dir }, { nom: `${d.project} (clone)`, cwd: d.clone }]) : [];
    avant = await Promise.all(vus.map((v) => integrite.empreindre(v.cwd)));
    const { prompt } = composerPrompt(tache, { question: q, depots });
    onLog(i18n.t('log.fil.avis-run', { mode: copilot.isDryRun() ? 'dry-run' : i18n.t('log.mode.ai'), n: depots.length, count: depots.length }));
    texte = String(await copilot.runPrompt(prompt, cwd, { kind: 'avis', owner: { kind: 'task', id: tache.id } }, onLog) || '').trim();
  } catch (e) {
    echec = e;   // un agent sorti en erreur a pu écrire quand même : la comparaison passe d'abord
  } finally {
    for (let i = 0; i < avant.length; i += 1) {
      const c = integrite.comparer(avant[i], await integrite.empreindre(vus[i].cwd).catch(() => null));
      if (c) derive.push(`${vus[i].nom}: ${c.join(', ')}`);
    }
    await filDepots.retirer(depots, cwd);   // le code sorti pour l'avis ne reste pas : rien ne s'accumule
  }
  // Un agent qui a écrit là où il devait lire : son avis n'entre pas dans le fil, même si la demande a été arrêtée.
  if (derive.length) throw new Error(i18n.t('err.fil.ia-compromis', { detail: derive.join(' ; ') }));
  if (echec) throw echec;
  if (annule()) return null;
  if (!texte) throw new Error(i18n.t('err.fil.ia-vide'));
  return fil.inserer(tache.uid, { kind: 'message', body: borne(texte, REPONSE_MAX - 60), ia: true, question: q || null });
}

module.exports = { exiger, composerPrompt, demander, QUESTION_MAX };
