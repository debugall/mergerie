'use strict';
/* LA COMMANDE COMMUNE d'une évaluation (`npm run eval -- <nom>`) : les options, les garde-fous (pas de mesure sous le
 * dry-run, cas complets, plafond d'appels annoncé avant, agent disponible), le dossier jetable effacé même sur un arrêt,
 * l'affichage cas par cas, le bilan, le seuil, le fichier `--json` et le code de sortie. Chaque évaluation ne donne que
 * ce qui lui est propre :
 *
 *   { nom, titre, seuils, repetitions, maxAppels, appelsParMesure, aideFaux,
 *     cas: { nomsDesCas, lireCas, erreursDuCas },
 *     ouvrir(o, agent) → ctx, evaluer(ctx, { cas, repetitions, onLigne }) → { mesures, agrege },
 *     ligne(m) → texte, bilan(agrege) → texte }
 */
const fs = require('node:fs');
const path = require('node:path');
const poste = require('./poste');
const { codeSortie } = require('./score');
const historique = require('./historique');

function aide(e) {
  return `usage : npm run eval -- ${e.nom} [options]
  --cas <nom>          un cas (répétable, ou « a,b ») ; tous sans cette option
  --repetitions <n>    rejouer chaque cas n fois (défaut ${e.repetitions})
  --seuil              comparer au seuil enregistré (seuils.json) et régler le code de sortie
  --json <fichier>     écrire le résultat complet dans ce fichier
  --etiquette <nom>    ajouter ce run à l'historique (evals/historique/, à commiter) sous ce nom ; sans elle, rien n'y est écrit
  --historique <dos.>  un autre dossier d'historique (essais, tests)
  --seuils <fichier>   un autre fichier des seuils que seuils.json (essais, tests)
  --agent-bin <bin>    un autre CLI que celui du poste
  --agent-args "<a>"   d'autres arguments (par exemple « --model … »)
  --agent-cli <nom>    un CLI déclaré dans Mergerie (Réglages → Agents) : binaire, arguments, environnement
  --donnees <dossier>  le dossier de données dont lire la configuration de l'agent
  --faux <scénario>    le faux agent des tests (${e.aideFaux}), gratuit
  --max-appels <n>     plafond d'appels à l'agent (défaut ${e.maxAppels})
codes de sortie : 0 au-dessus du seuil ou sans --seuil · 1 sous le seuil ou un verdict interdit · 2 non mesuré`;
}

/* CE QUE LE RUN A VRAIMENT DÉPENSÉ : la base est jetable, donc toute la table `usage` est à lui — faux agent compris.
   `cout_usd` : la somme des coûts ANNONCÉS par le backend (Claude les donne par passe, Copilot non) ; `annonces` dit
   sur combien d'appels, pour qu'un coût partiel ne se lise jamais comme complet. */
function usage(ctx) {
  try {
    const r = ctx.app.db.prepare('SELECT COUNT(*) appels, COALESCE(SUM(tokens_est), 0) tokens, SUM(cost_usd) cout, COUNT(cost_usd) annonces FROM usage').get();
    return { appels: r.appels, tokens_estimes: r.tokens, cout_usd: r.cout == null ? null : Math.round(r.cout * 10000) / 10000, annonces: r.annonces };
  } catch { return null; }
}

async function executer(e, argv, { sortie = process.stdout, erreur = process.stderr } = {}) {
  const dire = (s = '') => sortie.write(`${s}\n`);
  let o;
  try { o = poste.lireArgs(argv, { repetitions: e.repetitions, maxAppels: e.maxAppels, seuils: e.seuils }); } catch (x) {
    if (x instanceof poste.Usage) { erreur.write(`${x.message}\n${aide(e)}\n`); return 2; }
    throw x;
  }
  if (o.aide) { dire(aide(e)); return 0; }

  // Refus de mesurer du vide : sous le dry-run, aucun modèle ne répondrait.
  if (process.env.COPILOT_DRY_RUN === '1' && !o.faux) { erreur.write('COPILOT_DRY_RUN=1 : aucun modèle ne répondrait. Retire la variable, ou passe --faux <scénario>.\n'); return 2; }

  const tous = e.cas.nomsDesCas();
  const noms = o.cas.length ? o.cas : tous;
  const inconnus = noms.filter((n) => !tous.includes(n));
  if (inconnus.length) { erreur.write(`cas inconnu : ${inconnus.join(', ')}\n`); return 2; }
  const incomplets = noms.map((n) => [n, e.cas.erreursDuCas(n)]).filter(([, x]) => x.length);
  if (incomplets.length) { erreur.write(incomplets.map(([n, x]) => `cas ${n} incomplet :\n  - ${x.join('\n  - ')}`).join('\n') + '\n'); return 2; }
  const cas = noms.map((n) => e.cas.lireCas(n));

  const appels = cas.length * o.repetitions * e.appelsParMesure;
  if (appels > o.maxAppels) { erreur.write(`${appels} appels à l’agent prévus, au-delà du plafond (${o.maxAppels}) : --max-appels pour le relever.\n`); return 2; }

  // L'agent du poste, lu en lecture seule AVANT de démarrer quoi que ce soit (startApp repose MERGERIE_DATA_DIR).
  const agent = poste.agentAMesurer(o);
  const nettoyer = poste.proteger(process.env.MERGERIE_DATA_DIR);
  // eslint-disable-next-line global-require
  const banc = require('./banc');
  let ctx = null;
  try {
    ctx = await e.ouvrir(o, agent);
    const sensibles = noms.map((n) => [n, e.cas.erreursDuCas(n, { estSensible: ctx.configagent.estSensible })]).filter(([, x]) => x.length);
    if (sensibles.length) { erreur.write(sensibles.map(([n, x]) => `cas ${n} : ${x.join(' ; ')}`).join('\n') + '\n'); return 2; }
    const qui = banc.quelAgent(ctx);
    if (!qui.disponible) { erreur.write(`Agent introuvable : ${qui.bin}. Rien n’est mesuré.\n`); return 2; }

    dire(`${e.titre} — agent ${qui.agent}, modèle ${qui.modele} (${qui.bin}${qui.args.length ? ` ${qui.args.join(' ')}` : ''})`);
    dire(`${cas.length} cas × ${o.repetitions} répétition(s)${e.appelsParMesure > 1 ? ` × ~${e.appelsParMesure}` : ''} = ${appels} appel(s) à l’agent (plafond ${o.maxAppels}) · Mergerie ${poste.commitMergerie() || '?'}`);
    dire(`Données jetables : ${ctx.app.dataDir}`);
    dire();
    const { mesures, agrege } = await e.evaluer(ctx, { cas, repetitions: o.repetitions, onLigne: (m) => dire(e.ligne(m)) });
    dire();
    dire(e.bilan(agrege));

    const entree = poste.entreeSeuil(poste.lireSeuils(o.seuils), qui.agent, qui.modele);
    const issue = codeSortie(agrege, { seuilDemande: o.seuil, entree });
    dire(`Issue : ${issue.raison} → code ${issue.code}`);
    const resultat = {
      evaluation: e.nom, agent: qui.agent, modele: qui.modele, bin: qui.bin, args: qui.args,
      date: new Date().toISOString(), commit: poste.commitMergerie(), repetitions: o.repetitions, cas: noms,
      [e.cleMesures || 'mesures']: mesures, agrege, seuil: entree ? entree.seuil : null, code: issue.code,
      axes: e.axes || null, usage: usage(ctx),
    };
    if (o.json) {
      fs.writeFileSync(path.resolve(o.json), `${JSON.stringify(resultat, null, 2)}\n`);
      dire(`Résultat écrit : ${path.resolve(o.json)}`);
    }
    // L'historique seulement sur demande nommée : un essai sans étiquette ne laisse aucune trace à trier.
    if (o.etiquette) {
      const dossier = o.historique || historique.DOSSIER;
      historique.ajouter(historique.normaliser(resultat, { etiquette: o.etiquette, modifie: poste.arbreModifie() }), dossier);
      dire(`Ajouté à l’historique : ${path.join(dossier, `${e.nom}.jsonl`)} (étiquette « ${o.etiquette} »)`);
    }
    return issue.code;
  } catch (x) {
    erreur.write(`Le run n’a pas abouti : ${x && x.stack ? x.stack : x}\n`);
    return 2;
  } finally {
    try { await banc.fermer(ctx); } catch { /* le dossier est effacé quand même */ }
    nettoyer();
  }
}

module.exports = { executer, aide };
