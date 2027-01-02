'use strict';
/* LE REGISTRE DES TABLES — qui part dans le dépôt de données, qui reste ici.
 *
 * Mergerie devient partageable : le travail accumulé (reviews, règles, agents, notes…) vit dans
 * un dépôt git d'équipe, et SQLite redevient un cache local. La décision de fond n'est pas
 * technique, elle est de classement : CHAQUE TABLE APPARTIENT À UNE SEULE FAMILLE.
 *
 *   P — partagé  : le travail accumulé. Une ligne = un fichier du dépôt (ou une liste dans le
 *                  fichier de son parent). C'est ce qu'une équipe se dit.
 *   L — local    : secret (jetons) ou propre à un poste (chemins absolus, handles de session,
 *                  préférences d'affichage). N'entre JAMAIS dans le dépôt.
 *   C — cache    : relu de la forge, de Docker ou du disque. Se recrée tout seul,
 *                  donc ne se partage pas — le partager, ce serait partager du périmé.
 *
 * Ce fichier est PUR : aucun `require` vers la base. Il est lisible par `npm run check`, par les
 * tests unitaires et, plus tard, par la couche `store`. Une table de `src/db.js` absente d'ici
 * fait échouer `npm run check` : on ne veut pas qu'une table nouvelle parte dans le dépôt — ou
 * en soit exclue — par oubli, car dans un sens comme dans l'autre l'oubli est silencieux.
 *
 * DEUX TABLES SONT COUPÉES EN DEUX, et c'est assumé :
 *   `config` est P (les réglages d'équipe : gabarits de prompt, seuils, URLs) mais porte les
 *   jetons, qui sont L → `locales` les nomme un par un.
 *   `mr` est C (la forge fait foi de son titre, de sa branche, de son SHA) mais porte l'état du
 *   travail du relecteur, qui est P → `partagees` les nomme un par un.
 * Ces deux listes sont la seule exception à « une table, une famille », et elles sont explicites
 * plutôt que déduites : une liste noire implicite finit toujours par laisser passer un secret.
 *
 * `partageable(row, ctx)`, sur une table P, se lit « cette LIGNE-CI part-elle ? ». Le classement
 * reste par TABLE — c'est ce qui rend le partage tenable —, et la question ne se pose ligne par
 * ligne que là où l'on écrit SANS DESTINATAIRE : une page de notes, une session de codage ou
 * d'exploration, une question libre, une todo. Partout ailleurs la famille suffit, parce que
 * l'objet est un PRODUIT que l'équipe consomme.
 * Les enfants ne décident pas d'eux-mêmes : une passe d'agent et une pièce jointe suivent leur
 * session (`ctx.sessionPartagee`), sinon on publierait le retour de l'agent sans la demande.
 *
 * `locales` sur une table P se lit « ces colonnes ne sortent jamais dans le fichier » : un chemin
 * absolu (`/Users/amady/…`) ne désigne rien sur le poste d'en face, un handle de session d'agent
 * ne vaut que dans le `~/.claude` qui l'a créé, et `hidden` est un geste de rangement personnel.
 */

/* Les tables de travail des migrations : elles sont créées, remplies, renommées et n'existent
   plus après le démarrage. Les classer n'aurait aucun sens. */
// Un SHA de commit venu d'un autre poste : de l'hexadécimal ou rien (il finit en argument de git).
/* LE RELEVÉ D'INTENTION D'UNE MR, tel qu'il voyage : lignes datées et solde, relus champ par champ et fusionnés avec
   l'état local plutôt qu'écrasés (`data/retouches-etat.js`). */
const retouchesEtat = require('./retouches-etat');

const shaOuNull = (v) => (typeof v === 'string' && /^[0-9a-f]{7,40}$/i.test(v) ? v : null);
const uidDeRegle = (v) => typeof v === 'string' && /^[\w-]{1,64}$/.test(v);
const TRANSITOIRES = ['todo_v2', 'service_url_v2', 'verification_new'];

/* Ce qu'un nom de colonne ne doit jamais porter dans un fichier du dépôt. Le test unitaire du
   registre s'en sert pour relire chaque `locales` : une colonne qui ressemble à un secret ou à un
   chemin de poste et qui N'EST PAS déclarée locale est un échec. */
const INTERDITS = [/token/i, /_key$/i, /password/i, /secret/i, /^path$/i, /_path$/i, /^cwd$/i, /_cwd$/i,
  /* `env_json` portait les valeurs d'environnement d'un vérificateur — le lieu naturel d'un
     `DATABASE_URL` ou d'un `NPM_TOKEN` — et aucun motif ne l'attrapait. Il en faut un, pour que
     la prochaine colonne du même genre ne repasse jamais sans être déclarée. */
  /^env(_json)?$/i];

/* Colonnes dont le nom déclenche `INTERDITS` mais qui sont bel et bien d'équipe, avec la raison.
   Une exception se justifie ici, pas dans un coin du code. */
const EXCEPTIONS = {
  'jira_watch.key': 'la clé du ticket Jira (PROJ-1408), l’identité même de la ligne',
  'ticket_spec.ticket_key': 'la clé du ticket Jira précisé, l’identité même de la spec',
  'ticket_spec.epic_key': 'la clé de l’epic jointe en contexte, pas un secret',
  'ticket_spec_version.ticket_key': 'la clé du ticket, reprise pour nommer le dossier du fichier',
  'agent.builtin_key': 'le nom d’un profil livré avec l’outil, pas un secret',
  'note_page.agent_key': 'le titre réduit qu’un agent a donné à une sous-page, pour la retrouver renommée : pas un secret',
  'config.jira_test_key': 'la clé d’un ticket de test, saisie à la main',
  'config.review_skill': 'le nom d’une compétence (« git-review »)',
  'verifier.report_path': 'un chemin RELATIF dans le dépôt vérifié, le même partout',
  'todo.link_kind': 'le genre d’objet lié (mr, task…)',
  'lot_member.kind': 'le genre de membre',
  'verify_run_test.targets_key': 'l’empreinte des cibles d’un run, calculée, la même partout',
  'mr_comment_draft.old_path': 'un chemin DANS le diff, relatif au dépôt : le même partout',
  'mr_comment_draft.new_path': 'un chemin DANS le diff, relatif au dépôt : le même partout',
  'agent_knowledge.tokens': 'un NOMBRE de jetons de modèle — le coût de la connaissance, pas un secret',
  'agent_pass.tokens_est': 'un NOMBRE de jetons de modèle pour cette itération — le même compteur que `usage.tokens_est`, pas un secret',
};

/* L'extension d'un fichier joint, `.png` à défaut : le dépôt nomme l'image par l'uid de sa
   ligne, mais garde le type — un `.png` renommé `.jpg` ne s'afficherait nulle part. */
// Les types qu'un chantier accepte en dépôt (les mêmes que `app/lib/pieces`, que cette couche ne peut pas importer).
const EXTENSIONS_FICHIER_CHANTIER = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'txt', 'md', 'csv', 'tsv', 'json', 'yml', 'yaml', 'xml', 'html', 'log',
  'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'rtf']);
const extensionDe = (chemin) => {
  const m = /(\.[A-Za-z0-9]{1,5})$/.exec(String(chemin || ''));
  return m ? m[1].toLowerCase() : '.png';
};

/* OÙ EST LE RAPPORT DE LA REVIEW COURANTE. `review.md_path` désigne un fichier DU DISQUE LOCAL :
   `/Users/amady/…` ne veut rien dire chez le voisin, donc rien de tel ne voyage — on le recalcule
   à l'arrivée, à partir de la version la plus récente (l'ordre des uid EST l'ordre de création).

   APPELÉ PAR LES DEUX TABLES, et c'est le fond de l'affaire : une reprise ne tourne que pour les
   tables que la passe a touchées. Un collègue qui pousse une NOUVELLE passe de review ne modifie
   que les fichiers de `review_version` ; sans cette reprise-là, le pointeur resterait sur la
   passe précédente et l'écran montrerait un rapport périmé — ou rien, si c'est la première. */
/* LE DIFF DE LA REVIEW EST LOCAL LUI AUSSI, et il ne se recalcule pas d'un fichier : c'est ce
   que git a rendu au moment de la passe. On le GARDE tant que la version courante est celle à
   laquelle il appartient (`diff_version_uid`, posé par la passe) ; il ne tombe que si une
   version plus récente est arrivée — le diff d'avant ne correspondrait plus au rapport. Le
   mettre à zéro à chaque relecture — ce que faisait la première version de cette reprise —
   vidait le diff de TOUTES les reviews au démarrage suivant une montée de version : l'écran le
   recalculait depuis le clone quand il y en avait un, et en démo, sans clone, le diff et les
   remarques posées dessus disparaissaient. Les chemins ne peuvent pas servir de repère : celui
   d'une version est réécrit à chaque hydratation. */
function recalculerCheminsReview(db2) {
  const maj = db2.prepare('UPDATE review SET md_path = ?, explanation_path = ?, diff_path = ?, diff_version_uid = ? WHERE id = ?');
  for (const r of db2.prepare('SELECT id, mr_id, diff_path, diff_version_uid FROM review').all()) {
    const v = db2.prepare(
      'SELECT uid, md_path, explanation_path FROM review_version WHERE mr_id = ? ORDER BY uid DESC LIMIT 1',
    ).get(r.mr_id);
    if (!v) continue;
    const garde = !!(r.diff_version_uid && r.diff_version_uid === v.uid && r.diff_path);
    maj.run(v.md_path || '', v.explanation_path || null, garde ? r.diff_path : null, garde ? r.diff_version_uid : null, r.id);
  }
}

/* CE À QUOI UNE TODO EST ACCROCHÉE, dans les deux sens.
   Trois genres sur sept référencent une ligne par son id entier — et un id entier ne veut rien
   dire sur un autre poste. On les traduit en désignations lisibles. Les quatre autres
   (`ticket`, `build`, `container`, et la référence d'une todo automatique) portent déjà un
   texte qui a le même sens partout : on n'y touche pas. */
function refSortante(kind, ref, ctx) {
  if (!kind || ref === null || ref === undefined || ref === '') return null;
  if (kind === 'mr') return ctx.mrRef(Number(ref));
  if (kind === 'repo') return ctx.repoRef(Number(ref));
  if (kind === 'branch') {
    const i = String(ref).indexOf(':');
    if (i <= 0) return null;
    const r = ctx.repoRef(Number(String(ref).slice(0, i)));
    return r ? `${r}:${String(ref).slice(i + 1)}` : null;
  }
  if (kind === 'verification') return ctx.uid('verification', Number(ref));
  return String(ref);
}

function refEntrante(kind, ref, ctx) {
  if (!kind || !ref) return null;
  if (kind === 'mr') return numOuNull(ctx.mrId(ref));
  if (kind === 'repo') return numOuNull(ctx.repoId(ref));
  if (kind === 'branch') {
    const i = String(ref).lastIndexOf(':');
    if (i <= 0) return null;
    const id = ctx.repoId(String(ref).slice(0, i));
    return id ? `${id}:${String(ref).slice(i + 1)}` : null;
  }
  if (kind === 'verification') return numOuNull(ctx.id('verification', ref));
  return String(ref);
}

const numOuNull = (v) => (v ? String(v) : null);
/* L'état d'équipe d'une merge request : « traitée » (`done`) est une décision personnelle qui ne voyage pas ; elle
   recouvre « reviewée » quand la merge request a un SHA reviewé, « à traiter » sinon. */
const statutPartage = (r) => (r.status === 'done' ? (r.reviewed_sha ? 'reviewed' : 'to_review') : r.status);

/* CE QU'UNE LISTE FILLE NE SAIT PAS RATTACHER, PARCE QU'ELLE DÉSIGNE UN DÉPÔT QUE CE POSTE NE
 * SUIT PAS, N'EST PAS FAUX — IL EST HORS DE PORTÉE D'ICI. `verifier_repo`, `agent_repo` et
 * `mr_link` sautaient un tel membre à l'import (`signaler(...); continue`) et le fichier
 * repartait sans lui au prochain écrit de CE poste : la couverture d'un vérificateur ou le
 * périmètre d'un agent, posés par un collègue sur DEUX dépôts, revenaient amputés dès qu'un
 * poste qui n'en suit qu'un seul les modifiait — un périmètre amputé est plus dangereux qu'un
 * périmètre absent, l'agent tournerait sur le reste en ayant l'air complet.
 * On le garde donc tel quel — REPRIS SANS ÊTRE COMPRIS, ce poste n'a justement pas de quoi le
 * juger — sous le PARENT (`refParent` = son uid), et `ctx.margeInconnue` le relit à l'export
 * pour le remettre dans la liste. */
function garderHorsPerimetre(db2, table, refParent, items) {
  if (!refParent) return;
  if (!items.length) {
    db2.prepare("DELETE FROM local_state WHERE kind = 'store_hors_perimetre' AND ref = ? AND key = ?")
      .run(String(refParent), table);
    return;
  }
  db2.prepare(`INSERT INTO local_state (kind, ref, key, value, updated_at)
    VALUES ('store_hors_perimetre', ?, ?, ?, ?)
    ON CONFLICT (kind, ref, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`)
    .run(String(refParent), table, JSON.stringify(items), new Date().toISOString());
}

/* Une entrée par table. Pour une table P :
     cle      — ce qui nomme le fichier : 'uid' (ULID), ou la colonne naturelle qui fait identité
     chemin   — le gabarit du fichier dans le dépôt ({…} = champ de la ligne)
     parent   — pour une liste fille : la table du fichier qui l'héberge
     liste    — le nom de la liste dans le fichier du parent
     fusion   — 'append-only' (nommé par uid, deux postes ne touchent jamais le même fichier :
                aucun conflit possible), 'last-writer' (le plus récent gagne, l'autre est prévenu
                et récupère sa version d'un clic), 'parent' (la règle du parent s'applique)
     locales  — les colonnes qui ne sortent pas
     fichiers — les fichiers de contenu posés à côté, pour mémoire */
const REGISTRE = [
  /* ── Dépôts, merge requests, reviews ─────────────────────────────────────────────────── */
  /* `repo` EST LOCALE, ET C'EST UN REVIREMENT : elle partait, nommée par sa clé naturelle
     (`repos/{forge}/{project}.json`), avec ses projets liés (`repo_link`) dans le même fichier.
     Partagée, elle faisait apparaître chez tout le monde les dépôts ajoutés par un seul — et,
     avec eux, leur clonage et la découverte de leurs merge requests au démarrage suivant, sans
     case à cocher pour la refuser. Ce que chacun SUIT n'est pas un travail accumulé, c'est une
     décision de poste : quels dépôts CE compte de forge, avec CE jeton, doit synchroniser. Deux
     collègues sur le même projet GitLab suivent chacun leur propre ligne `repo`, chacun avec ses
     réglages (branches suivies, bascules), et chacun ne synchronise que ce qu'il a ajouté —
     exactement le même raisonnement que pour Docker, Git et Jira ci-dessous, dont `repo`
     rejoint la famille. `repo_link` (les projets liés par défaut d'un dépôt) la suit : une liste
     fille n'a pas de sort séparé de son parent. */
  { table: 'repo', famille: 'L', uidPropre: true, note: 'les dépôts que CE poste suit : à chacun les siens' },
  { table: 'repo_link', famille: 'L', uidPropre: true, note: 'les projets liés par défaut d’un dépôt suivi par CE poste' },
  /* LES ONGLETS QUI RESTENT À SOI : DOCKER, GIT ET LES DÉPÔTS SUIVIS (et les plugins, plus bas).
     Ils ne décrivent pas un travail accumulé mais une MACHINE et ses accès. Une palette de commandes git, le journal des refs qu'on a créées ou supprimées,
     les conteneurs qu'on sauvegarde, les dépôts qu'on a choisi de suivre : tout cela dit comment
     CE poste est branché, pas ce que l'équipe a produit — et le partager imposerait à chacun
     l'outillage du voisin. C'est le même raisonnement que pour l'onglet Liens. */
  /* `uidPropre` RESTE sur ces tables locales (`repo` et `repo_link` compris) : l'uid n'est pas
     réservé au partage, c'est une identité stable que SQLite ne recycle pas (voir `mr`, cache et
     pourtant uidPropre). Le retirer ferait surtout DIVERGER une base neuve d'une base existante
     — la colonne ne serait plus créée d'un côté et resterait de l'autre, ce qui est exactement
     le genre d'écart qui ne se voit que chez quelqu'un d'autre. */
  {
    /* `uidPropre` alors que le FICHIER est nommé par la clé naturelle : les deux ne servent pas
       à la même chose. Le fichier se nomme `forge/projet/iid`, qui désigne la même merge request
       partout. L'uid, lui, est une identité LOCALE stable : c'est lui qui rattache le handle de
       session de review dans `local_session`, et un `id` entier ne conviendrait pas — SQLite les
       recycle, et une MR supprimée puis redécouverte hériterait de la session d'une autre. */
    /* (dépôt, numéro) FAIT L'IDENTITÉ D'UNE MERGE REQUEST, pas l'uid : deux postes la découvrent
       chacun de leur côté chez la forge et lui donnent chacun le leur. Sans ça, la review du
       collègue n'arrivait jamais — la base refusait la ligne. */
    table: 'mr', famille: 'C', uidPropre: true, cleNaturelle: ['repo_id', 'iid'],
    chemin: 'mrs/{forge}/{project}/{iid}.json',
    fusion: 'last-writer',
    /* LE DÉPÔT EST DANS LE CHEMIN : le balayage s'en sert pour ne jamais juger un fichier dont il
       ne suit pas le dépôt — voir `depotDuFichier` dans le store. */
    porteeRepo: 'chemin',
    /* `web_url` et `gitlab_created_at` PARTENT AUSSI, et ce n'est pas une entorse au « la forge
       fait foi » : ce sont les deux seules choses d'une merge request qui NE CHANGENT JAMAIS.
       Un titre se réécrit, une branche se renomme, un SHA avance — les partager ferait voyager
       du périmé. L'adresse d'une MR et sa date d'ouverture, non. Sans elles, le poste qui
       rejoint affiche un en-tête SANS LIEN vers la forge tant qu'il n'a pas découvert lui-même
       (ce qui demande un jeton valide), et le délai de cycle n'a ni début ni fin — `merged_at`
       est du même bois : l'instant que la FORGE donne, le même pour toute l'équipe, là où la
       ligne du journal d'activité ne disait que « quand CE poste s'en est aperçu ». */
    partagees: ['status', 'status_at', 'reviewed_sha', 'ticket_text', 'ticket_image', 'squash',
      'remove_source_branch', 'closed_seen', 'web_url', 'gitlab_created_at', 'merged_at', 'closed_at',
      /* LES SHA DE MERGE, du même bois que `merged_at` : immuables une fois la MR mergée, et
         c'est avec eux qu'un poste relit une merge request dont la branche a disparu. */
      'head_sha', 'base_sha', 'merge_commit_sha', 'squash_commit_sha',
      /* CES QUATRE-LÀ SONT UN REPLI, PAS UNE VÉRITÉ — voir `toFile` : la découverte locale les
         réécrit depuis la forge, et le fichier ne sert qu'au poste qui n'a pas encore vu la MR
         (ou pas de jeton pour la voir). */
      'title', 'source_branch', 'target_branch', 'author',
      /* CE QU'UNE CORRECTION A RETIRÉ DE L'INTENTION et que la prochaine revue doit confronter au code
         (`review/retouches-intention.js`) : un collègue qui pousse la correction depuis son poste, et la revue tourne
         sur le mien. La revue qui le reçoit le solde, et le fichier suit. */
      'intent_edits_json'],
    fichiers: ['mrs/{forge}/{project}/{iid}.{ext} (image du ticket)'],
    note: 'la forge fait foi du reste : titre, branches, SHA, auteur, fichiers changés, Jira ; '
      + 'l’adresse et la date d’ouverture voyagent parce qu’elles ne changent jamais',
    commitMessage: (r, ctx) => `mr ${ctx ? ctx.mrRef(r.id) || r.iid : r.iid}`,
    /* « TRAITÉE » EST PERSONNEL. Chacun décide pour lui qu'une merge request est traitée, et la remet à traiter quand il
       veut : la marquer ici ne la fait plus disparaître de la file des autres. Le fichier ne porte donc jamais `done` —
       il porte l'état d'équipe que la traitée recouvre (`statutPartage` : reviewée si elle a un SHA reviewé, sinon à
       traiter) —, et un `done` qui arrive (un poste d'avant ce choix) est lu de même. Une merge request traitée ICI le
       reste quoi qu'il arrive d'ailleurs (`fusionner`). */
    /* LE FICHIER NE PORTE QUE LE TRAVAIL DU RELECTEUR. Titre, branches, SHA, auteur, fichiers
       changés : la forge fait foi, chaque poste les relit lui-même, et les écrire ici ferait
       voyager du périmé. Ce qui se partage, c'est ce qu'un humain a décidé — l'état de
       relecture, le contexte qu'il a saisi, les options de merge choisies. */
    toFile: (r, ctx) => {
      const m = ctx.mrChemin(r.id) || {};
      return {
        uid: r.uid,
        repo: ctx.repoRef(r.repo_id),
        iid: r.iid,
        forge: m.forge,
        project: m.project,
        status: statutPartage(r),
        status_at: r.status_at || null,
        web_url: r.web_url || null,
        gitlab_created_at: r.gitlab_created_at || null,
        merged_at: r.merged_at || null,
        closed_at: r.closed_at || null,
        head_sha: r.head_sha || null,
        base_sha: r.base_sha || null,
        merge_commit_sha: r.merge_commit_sha || null,
        squash_commit_sha: r.squash_commit_sha || null,
        /* TITRE, BRANCHES ET AUTEUR VOYAGENT, OUVERTE OU FERMÉE — et c'est un revirement.
           Ils ne partaient d'abord que pour une MR fermée, au motif qu'un titre se réécrit et
           qu'une branche se renomme : partager du mutable, c'est faire voyager du périmé, et
           deux postes risquent de s'écraser à tour de rôle.
           L'argument tombe devant ce qu'il produit. Le poste qui reçoit affiche la MR SANS
           TITRE dans « à relire » tant qu'il ne l'a pas découverte lui-même — et « Voir le
           diff » tente alors `origin/null...origin/null`. Or il n'y a pas de tour de rôle : les
           deux postes lisent la MÊME forge, donc ils convergent vers la même valeur ; le pire
           cas est un titre d'une minute en retard, que la découverte suivante corrige. Un titre
           légèrement en retard vaut infiniment mieux qu'une ligne vide, et le poste sans jeton
           de forge n'a que celui-là. La forge reste la source : la découverte locale réécrit
           ces colonnes à chaque passage. */
        title: r.title || null,
        source_branch: r.source_branch || null,
        target_branch: r.target_branch || null,
        author: r.author || null,
        reviewed_sha: r.reviewed_sha || null,
        ticket_text: r.ticket_text || null,
        squash: r.squash == null ? null : (r.squash ? 1 : 0),
        remove_source_branch: r.remove_source_branch == null ? null : (r.remove_source_branch ? 1 : 0),
        closed_seen: r.closed_seen ? 1 : 0,
        intent_edits: retouchesEtat.normaliser(r.intent_edits_json),
        /* `updated_at` NE PART PAS, ET C'EST TOUT SAUF UN DÉTAIL. La découverte réécrit CHAQUE
           merge request ouverte à chaque passage — mêmes valeurs, horodatage neuf. Exporté, il
           faisait changer le fichier de toutes les MR à chaque découverte : un commit « mr
           gitlab/acme/web!218 » par MR et par tour, et surtout un CONFLIT de rebase sur chaque
           fichier dès que deux postes découvraient entre deux synchros — sur des documents que
           personne n'avait touchés. C'était la promesse « les conflits sont rares par
           construction » retournée contre elle-même. Il n'est d'ailleurs pas dans `partagees` :
           c'est une observation LOCALE — « quand CE poste l'a vue bouger » —, du même bois que
           `current_sha`, et elle sert ici à trier et à dater l'activité. */
        links: (() => {
          const locaux = ctx.enfants('mr_link', 'mr_id', r.id)
            .map((l) => ({ repo: ctx.repoRef(l.repo_id), branch: l.branch || null }))
            .filter((l) => l.repo);
          /* CE QUE CE POSTE N'A PAS PU RATTACHER À L'IMPORT (dépôt inconnu ici) REPART TEL QUEL :
             sans ça, le premier poste qui ne suit pas tous les dépôts liés amputerait la liste
             pour toute l'équipe au prochain écrit. `locaux` en passager : la marge ne répète
             jamais un dépôt déjà résolu en ligne, seul cas où le doublon casserait l'import. */
          return [...locaux, ...ctx.margeInconnue('mr_link', r.uid, locaux)];
        })(),
        comment_log: ctx.enfants('comment_log', 'mr_id', r.id).map((c) => ({
          uid: c.uid, body: c.body, note_id: c.gitlab_note_id || null, sent_at: c.sent_at,
        })),
        /* LES CONSTATS REJETÉS À LA MAIN (« Rejeter », raison obligatoire) : un rejet vaut pour toute
           l'équipe — le faux positif écarté ici ne doit pas revenir dans la review du voisin. */
        finding_rejections: ctx.enfants('finding_rejection', 'mr_id', r.id).map((x) => ({
          uid: x.uid, fingerprint: x.fingerprint, file: x.file || '', title: x.title || '', reason: x.reason,
          author: x.author || null, created_at: x.created_at,
        })),
        /* LES RETOUCHES REQUALIFIÉES À LA MAIN — et elles seules. Le lien lui-même (lignes, délai,
           plages) se recalcule sur chaque poste depuis son clone ; ce qui ne se recalcule pas, c'est
           « Claire a dit : pas un correctif ». La MR qui retouche est désignée par son numéro, un
           commit direct par son SHA ; un signal par ligne, comme en base. */
        fix_links: (() => {
          const locaux = ctx.enfants('mr_fix_link', 'origin_mr_id', r.id)
            .filter((l) => l.status && l.status !== 'auto')
            .map((l) => {
              const b = l.fix_mr_id ? ctx.mrChemin(l.fix_mr_id) : null;
              if (l.fix_mr_id && !b) return null;
              return { fix_iid: b ? b.iid : null, fix_commit_sha: l.fix_commit_sha || '', kind: l.kind, status: l.status, status_by: l.status_by || null, status_at: l.status_at || null };
            }).filter(Boolean);
          return [...locaux, ...ctx.margeInconnue('mr_fix_link', r.uid, locaux)];
        })(),
      };
    },
    /* HYDRATER une MR ne CRÉE pas la ligne de cache : la découverte s'en charge, avec le titre et
       les branches que la forge donne. On n'écrit donc que les colonnes partagées — et si la MR
       n'existe pas encore ici, on la crée en `closed_seen` avec le minimum, pour que ses reviews
       restent lisibles même quand elle a été fermée depuis. */
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      repo_id: ctx.repoId(doc.repo),
      iid: doc.iid,
      status: statutPartage({ status: doc.status || 'to_review', reviewed_sha: doc.reviewed_sha }),
      status_at: doc.status_at || null,
      web_url: doc.web_url || null,
      gitlab_created_at: doc.gitlab_created_at || null,
      merged_at: doc.merged_at || null,
      closed_at: doc.closed_at || null,
      /* On ne pose ces colonnes QUE si le fichier les porte : les absentes ne doivent pas
         devenir des `null` qui effaceraient ce que la découverte sait déjà. */
      ...(doc.head_sha ? { head_sha: doc.head_sha } : {}),
      ...(doc.base_sha ? { base_sha: doc.base_sha } : {}),
      ...(doc.merge_commit_sha ? { merge_commit_sha: doc.merge_commit_sha } : {}),
      ...(doc.squash_commit_sha ? { squash_commit_sha: doc.squash_commit_sha } : {}),
      ...(doc.title ? { title: doc.title } : {}),
      ...(doc.source_branch ? { source_branch: doc.source_branch } : {}),
      ...(doc.target_branch ? { target_branch: doc.target_branch } : {}),
      ...(doc.author ? { author: doc.author } : {}),
      reviewed_sha: doc.reviewed_sha || null,
      ticket_text: doc.ticket_text || null,
      squash: doc.squash == null ? null : (doc.squash ? 1 : 0),
      remove_source_branch: doc.remove_source_branch == null ? null : (doc.remove_source_branch ? 1 : 0),
      closed_seen: doc.closed_seen ? 1 : 0,
      /* Seulement si le fichier porte le champ : un poste d'avant le relevé n'efface rien ; la fusion avec l'état local
         se fait dans `fusionner`. */
      ...('intent_edits' in doc ? { intent_edits_json: (() => { const r = retouchesEtat.normaliser(doc.intent_edits); return r ? JSON.stringify(r) : null; })() } : {}),
      /* Pas d'`updated_at` non plus au retour : le fichier n'en porte plus, et la valeur locale
         — la dernière fois que CE poste a vu la MR bouger — n'a pas à être écrasée. */
    }),
    /* LA DÉCISION LA PLUS RÉCENTE GAGNE — pas le fichier le plus récemment écrit. Le poste d'un
       collègue réécrit ce fichier pour des raisons sans décision (un titre, un auteur relus chez
       la forge) avec SON statut, encore « à traiter » : en conflit git, la version distante gagne
       en bloc, et une merge request reviewée ici retournait dans « À traiter ». On compare donc
       `status_at` : un statut daté d'avant celui qu'on tient — ou pas daté du tout, un poste qui
       n'a jamais décidé — ne l'écrase pas ; la ligne locale, réécrite, repart avec sa date, et
       l'autre poste s'aligne à son tour. Une décision plus récente venue d'ailleurs (« à relire »,
       « traitée ») passe, comme avant. */
    fusionner: (entrant, db2) => {
      if (entrant.repo_id == null) return entrant;
      /* LE RELEVÉ D'INTENTION NE S'ÉCRASE PAS : union avec l'état local, solde le plus récent — quel que soit le statut
         qui gagne plus bas. Un fichier sans lignes ni solde ne défait pas ce que ce poste attend. */
      const row = { ...entrant };
      if ('intent_edits_json' in row) {
        const local = db2.prepare('SELECT intent_edits_json FROM mr WHERE repo_id = ? AND iid = ?').get(row.repo_id, row.iid);
        const e = retouchesEtat.fusionnerEtats(local && local.intent_edits_json, row.intent_edits_json);
        row.intent_edits_json = e ? JSON.stringify(e) : null;
      }
      const locale = db2.prepare('SELECT status, status_at, reviewed_sha FROM mr WHERE repo_id = ? AND iid = ?').get(row.repo_id, row.iid);
      // Traitée ici : elle le reste. Le reste du fichier passe (titre, review, SHA reviewé), pas l'état.
      if (locale && locale.status === 'done') { const { status, status_at, ...reste } = row; return reste; }
      if (!locale || !locale.status_at) return row;
      if (row.status_at && row.status_at >= locale.status_at) return row;
      const { status, status_at, reviewed_sha, ...reste } = row;
      return reste;
    },
    referencesDifferees: ['repo_id'],
    refSource: { repo_id: 'repo' },
    listes: [
      {
        table: 'mr_link',
        liste: 'links',
        colonneParent: 'mr_id',
        remplace: (db2, parent, items, ctx, signaler) => {
          db2.prepare('DELETE FROM mr_link WHERE mr_id = ?').run(parent.id);
          const ins = db2.prepare('INSERT INTO mr_link (mr_id, repo_id, branch) VALUES (?,?,?)');
          const horsPerimetre = [];
          for (const l of items) {
            const id = ctx.repoId(l.repo);
            if (!id) {
              signaler(`projet lié « ${l.repo} », dépôt inconnu sur ce poste`);
              horsPerimetre.push(l);
              continue;
            }
            ins.run(parent.id, id, l.branch || '');
          }
          garderHorsPerimetre(db2, 'mr_link', parent.uid, horsPerimetre);
        },
      },
      {
        table: 'finding_rejection',
        liste: 'finding_rejections',
        colonneParent: 'mr_id',
        fromItem: (item, ctx, mr) => (item && item.uid && item.fingerprint && item.reason ? {
          uid: item.uid, mr_id: mr.id, fingerprint: item.fingerprint, file: item.file || '', title: item.title || '',
          reason: item.reason, author: item.author || null, created_at: item.created_at || new Date().toISOString(),
        } : null),
      },
      {
        table: 'comment_log',
        liste: 'comment_log',
        colonneParent: 'mr_id',
        fromItem: (item, ctx, mr) => (item && item.uid ? {
          uid: item.uid, mr_id: mr.id, body: item.body || '',
          gitlab_note_id: item.note_id || null, sent_at: item.sent_at,
        } : null),
      },
      {
        table: 'mr_fix_link',
        liste: 'fix_links',
        colonneParent: 'origin_mr_id',
        /* ON NE REMPLACE PAS, ON POSE L'ARBITRAGE : les liens `auto` de ce poste restent (ils sont
           à lui, recalculés d'ici), et chaque requalification reçue s'écrit sur la paire — créée
           avec le seul statut si le calcul local ne l'a pas encore vue, mise à jour sinon, sans
           jamais écraser une décision locale PLUS RÉCENTE. La MR qui retouche inconnue ici (pas
           encore découverte) reste en marge, réémise au prochain écrit. */
        remplace: (db2, parent, items, ctx, signaler) => {
          const horsPerimetre = [];
          const up = db2.prepare(`INSERT INTO mr_fix_link (origin_mr_id, fix_mr_id, fix_commit_sha, kind, lines, files, days, large, detail, bug, computed_at, head_sha_b, status, status_by, status_at)
            VALUES (?, ?, ?, ?, 0, 0, NULL, 0, '{}', '[]', NULL, NULL, ?, ?, ?)
            ON CONFLICT (origin_mr_id, fix_mr_id, fix_commit_sha, kind) DO UPDATE SET
              status = excluded.status, status_by = excluded.status_by, status_at = excluded.status_at
            WHERE mr_fix_link.status_at IS NULL OR excluded.status_at IS NULL OR excluded.status_at >= mr_fix_link.status_at`);
          for (const l of items) {
            if (!l || !l.kind || !l.status || l.status === 'auto') continue;
            let fixId = 0;
            if (l.fix_iid) {
              const b = db2.prepare('SELECT id FROM mr WHERE repo_id = ? AND iid = ?').get(parent.repo_id, Number(l.fix_iid));
              if (!b) { signaler(`retouche par !${l.fix_iid}, merge request inconnue sur ce poste`); horsPerimetre.push(l); continue; }
              fixId = b.id;
            } else if (!l.fix_commit_sha) continue;
            up.run(parent.id, fixId, String(l.fix_commit_sha || ''), String(l.kind), String(l.status), l.status_by || null, l.status_at || null);
          }
          garderHorsPerimetre(db2, 'mr_fix_link', parent.uid, horsPerimetre);
        },
      },
    ],
  },
  /* LE LIEN SE RECALCULE, L'ARBITRAGE VOYAGE. Lignes, fichiers, délai, plages : un fait de git que
     chaque poste relit sur son clone. `status`, `status_by`, `status_at` : ce qu'un humain a décidé,
     porté par le fichier de la merge request d'origine. */
  { table: 'mr_fix_link', famille: 'P', uidPropre: false /* pas de clé primaire propre : (origine, retouche, signal) la décrit entièrement */, parent: 'mr', liste: 'fix_links', fusion: 'parent' },
  { table: 'tag_vu', famille: 'L', note: 'les tags que CE poste a déjà vus sur ses dépôts, pour dire qu’un tag vient d’apparaître (`tag.created`)' },
  { table: 'verifier_probe', famille: 'L', note: 'les épreuves du vérificateur lancées sur CE poste : une information sur la merge request, jamais partagée dans cette version' },
  { table: 'verifier_probe_item', famille: 'L', note: 'les cassures d’une épreuve du vérificateur de ce poste' },
  { table: 'verifier_probe_dismissal', famille: 'L', note: 'les lignes qu’une personne de ce poste a écartées de l’épreuve du vérificateur, avec sa raison' },
  /* « CRITÈRES D'ABORD » : la liste validée, les verdicts de la lecture et les décisions restent sur CE poste dans cette
     version — comme l'épreuve, une information sur la merge request. Les partager demande un format dans le fichier de
     la session (versions, empreinte, décisions et têtes) : pas avant un besoin réel. */
  { table: 'criteria_set', famille: 'L', note: 'les versions des critères d’acceptation d’une session ou d’une merge request de ce poste : brouillon, validée (par qui, quand, empreinte), remplacée' },
  { table: 'criterion', famille: 'L', note: 'les critères d’une version : énoncé, origine, mode de preuve, vérificateur, dépôt' },
  { table: 'criteria_watermark', famille: 'L', note: 'un compteur de CE poste, avancé par déclencheurs à chaque écriture sur les vérifications et les épreuves : la clé du cache des verdicts de critères' },
  { table: 'criteria_check', famille: 'L', note: 'les lectures finales des critères lancées sur ce poste, avec les têtes lues' },
  { table: 'criterion_verdict', famille: 'L', note: 'le verdict du lecteur et le verdict retenu après contrôle, critère par critère' },
  { table: 'criterion_decision', famille: 'L', note: 'ce qu’une personne de ce poste a tranché sur un critère, avec sa raison et les têtes de ce moment' },
  { table: 'mr_releve', famille: 'L', note: 'le dernier état lu sur la forge pour MES merge requests (auteur ou relecteur) : « moi » est le compte du jeton de ce poste' },
  { table: 'mr_nouvelle', famille: 'L', note: 'ce qui est arrivé à mes merge requests et que je n’ai pas encore vu sur ce poste' },
  { table: 'mesure_geste', famille: 'L', note: 'où l’interface fait attendre et quels gestes se répètent, en totaux par jour sur CE poste : ce que quelqu’un fait dans l’outil ne se partage pas' },
  { table: 'mr_fix_scan', famille: 'L', note: 'ce que CE poste a déjà analysé pour les retouches : une MR mergée par son SHA, une branche par sa pointe' },
  { table: 'mr_link', famille: 'P', uidPropre: true, parent: 'mr', liste: 'links', fusion: 'parent' },
  /* UN BROUILLON NE PART JAMAIS. Ces remarques-là ne sont pas encore des commentaires : elles
     se modifient jusqu'à un envoi explicite. Partagées, deux relecteurs de la même merge request
     se voyaient mutuellement RÉDIGER, et le « dernier écrivain gagne » du fichier de la MR
     pouvait écraser les brouillons de l'un par ceux de l'autre. Ce qui est le produit, ce sont
     les commentaires POSTÉS : ils vivent dans `comment_log` et sur la forge. */
  { table: 'mr_comment_draft', famille: 'L', uidPropre: true, note: 'des remarques pas encore envoyées : elles restent à celui qui les écrit' },
  { table: 'comment_log', famille: 'P', uidPropre: true, parent: 'mr', liste: 'comment_log', fusion: 'parent' },
  { table: 'finding_rejection', famille: 'P', uidPropre: false /* tranche tardive (35) : son uid est posé à l'insertion par `review/rejets.js`, pas par la tranche 14 */, parent: 'mr', liste: 'finding_rejections', fusion: 'parent' },
  {
    /* UNE SEULE REVIEW COURANTE PAR MERGE REQUEST (`UNIQUE(mr_id)`) : c'est elle, l'identité.
       Deux postes qui reviewent la même MR en créent chacun une — c'est le même objet. */
    table: 'review', famille: 'P', uidPropre: true, cle: 'uid', cleNaturelle: ['mr_id'],
    chemin: 'reviews/{forge}/{project}/{iid}/review.json',
    fusion: 'last-writer', locales: ['md_path', 'explanation_path', 'diff_path', 'diff_version_uid'],
    porteeRepo: 'chemin',
    // Le fichier est nommé par sa merge request : c'est par elle qu'on retrouve la review retirée.
    ligneDuChemin: (db, v) => db.prepare(`SELECT review.rowid AS r, review.* FROM review
      JOIN mr ON mr.id = review.mr_id JOIN repo ON repo.id = mr.repo_id
      WHERE COALESCE(repo.forge, 'gitlab') = ? AND repo.project = ? AND mr.iid = ?`)
      .get(v.forge, v.project, Number(v.iid)),
    note: 'la review courante d’une MR : les chemins pointent les fichiers de la version, recalculés ici',
    commitMessage: (r, ctx) => `review ${ctx ? ctx.mrRef(r.mr_id) || '' : ''}`.trim(),
    toFile: (r, ctx) => {
      const m = ctx.mrChemin(r.mr_id) || {};
      return {
        uid: r.uid,
        mr: ctx.mrRef(r.mr_id),
        forge: m.forge,
        project: m.project,
        iid: m.iid,
        note_value: r.note_value,
        comment_posted_at: r.comment_posted_at || null,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    },
    /* Les trois chemins de fichiers sont RECALCULÉS à l'hydratation, à partir de la version la
       plus récente : ils désignent des fichiers du disque local, et `/Users/amady/…` ne veut
       rien dire chez le voisin. `apresHydratation` s'en charge, une fois les versions posées. */
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      mr_id: ctx.mrId(doc.mr),
      note_value: doc.note_value == null ? null : doc.note_value,
      comment_posted_at: doc.comment_posted_at || null,
      /* PAS de `md_path: ''` ici : sur une ligne déjà connue, ce vide écrasait le pointeur local
         avant même que `recalculerCheminsReview` ne le repose — et lui ôtait le moyen de savoir
         si la version courante est toujours celle du diff local. Une ligne nouvelle naît sans
         chemin ; la reprise les pose tous. */
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    }),
    referencesDifferees: ['mr_id'],
    refSource: { mr_id: 'mr' },
    apresHydratation: recalculerCheminsReview,
  },
  {
    table: 'review_version', famille: 'P', uidPropre: true, cle: 'uid',
    chemin: 'reviews/{forge}/{project}/{iid}/{uid}.md', fusion: 'append-only',
    porteeRepo: 'chemin',
    locales: ['md_path', 'explanation_path', 'version'],
    fichiers: ['{uid}.md', '{uid}.json (note, sha, constats)'],
    note: '`version` est DÉRIVÉE : le fichier porte l’uid et la date, l’hydratation numérote dans l’ordre. '
      + 'AJOUT SEUL — le fichier est nommé par un ULID, deux postes ne touchent jamais le même : '
      + 'deux reviews simultanées de la même MR donnent v2 et v3, jamais deux v2.',
    commitMessage: (r, ctx) => `review ${ctx ? ctx.mrRef(r.mr_id) || '' : ''} v${r.version}`.replace(/\s+/g, ' ').trim(),
    corps: 'content',
    toFile: (r, ctx) => {
      const m = ctx.mrChemin(r.mr_id) || {};
      return {
        uid: r.uid,
        mr: ctx.mrRef(r.mr_id),
        forge: m.forge,
        project: m.project,
        iid: m.iid,
        /* LE RAPPORT LUI-MÊME. C'est ce qui a de la valeur, et c'est du Markdown : il se relit
           tel quel dans la forge, dans un éditeur, dans un navigateur de dépôt. */
        content: ctx.lireDisque(r.md_path),
        explanation: r.explanation_path ? ctx.lireDisque(r.explanation_path) : null,
        note_value: r.note_value == null ? null : r.note_value,
        reviewed_sha: r.reviewed_sha || null,
        kind: r.kind,
        instruction: r.instruction || null,
        findings_check: r.findings_check || null,
        findings_check_detail: (() => { try { return r.findings_check_detail ? JSON.parse(r.findings_check_detail) : null; } catch { return null; } })(),
        n_new: r.n_new, n_persistent: r.n_persistent, n_resolved: r.n_resolved, n_disappeared: r.n_disappeared,
        created_at: r.created_at,
        duration_ms: r.duration_ms == null ? null : r.duration_ms,
        // Les règles reçues par la passe, par uid — absent sans règle : les fichiers d'avant ne changent pas.
        ...(r.rules_json ? { rules: (() => { try { return JSON.parse(r.rules_json); } catch { return []; } })() } : {}),
        /* LES CONSTATS vivent dans le fichier de LEUR passe : ils la décrivent, ne changent
           jamais après elle, et un conflit sur eux serait un conflit sur la passe. */
        findings: ctx.enfants('finding', 'mr_id', r.mr_id)
          .filter((f) => f.version === r.version)
          .map((f) => ({
            uid: f.uid, fingerprint: f.fingerprint, file: f.file, line: f.line,
            severity: f.severity, title: f.title, status: f.status, created_at: f.created_at,
            // Absent d'un constat non relu : les fichiers d'avant ne changent pas.
            ...(f.recheck ? { recheck: f.recheck, recheck_reason: f.recheck_reason || null } : {}),
            ...(f.rule_uid ? { rule: f.rule_uid } : {}),
          })),
      };
    },
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      mr_id: ctx.mrId(doc.mr),
      version: ctx.sequence(),        // provisoire ; renumérotée dans l'ordre des uid
      md_path: ctx.ecrireDisque(
        `reviews/${String(doc.project || 'inconnu').replace(/\//g, '__')}/${doc.iid || 0}`,
        `review-${doc.uid}.md`, doc.content || '',
      ),
      explanation_path: doc.explanation
        ? ctx.ecrireDisque(
          `reviews/${String(doc.project || 'inconnu').replace(/\//g, '__')}/${doc.iid || 0}`,
          `explain-${doc.uid}.md`, doc.explanation,
        ) : null,
      note_value: doc.note_value == null ? null : doc.note_value,
      reviewed_sha: doc.reviewed_sha || null,
      kind: doc.kind || 'review',
      instruction: doc.instruction || null,
      findings_check: doc.findings_check || null,
      duration_ms: Number.isFinite(Number(doc.duration_ms)) && doc.duration_ms != null ? Math.max(0, Math.round(Number(doc.duration_ms))) : null,
      rules_json: (() => { const l = (Array.isArray(doc.rules) ? doc.rules : []).filter(uidDeRegle).slice(0, 500); return l.length ? JSON.stringify(l) : null; })(),
      /* Un objet venu d'ailleurs : rangé tel quel en JSON, LU avec méfiance (`controle.statistiques`
         ne garde que les verdicts, sources et sévérités de ses listes). */
      findings_check_detail: (() => {
        const d = doc.findings_check_detail;
        if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
        const j = JSON.stringify(d);
        return j.length <= 200000 ? j : null;
      })(),
      n_new: doc.n_new == null ? null : doc.n_new,
      n_persistent: doc.n_persistent == null ? null : doc.n_persistent,
      n_resolved: doc.n_resolved == null ? null : doc.n_resolved,
      n_disappeared: doc.n_disappeared == null ? null : doc.n_disappeared,
      created_at: doc.created_at,
    }),
    referencesDifferees: ['mr_id'],
    refSource: { mr_id: 'mr' },
    listes: [{
      table: 'finding',
      liste: 'findings',
      colonneParent: 'mr_id',
      /* Les constats sont posés PAR LEUR PASSE : on les remplace pour cette version-là, sans
         toucher à ceux des autres passes de la même merge request. */
      remplace: (db2, parent, items) => {
        db2.prepare('DELETE FROM finding WHERE mr_id = ? AND version = ?').run(parent.mr_id, parent.version);
        const ins = db2.prepare(`INSERT INTO finding (uid, mr_id, version, fingerprint, file, line, severity, title, status, recheck, recheck_reason, rule_uid, created_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (uid) DO UPDATE SET version = excluded.version, status = excluded.status,
            recheck = excluded.recheck, recheck_reason = excluded.recheck_reason`);
        for (const f of items) {
          if (!f || !f.uid) continue;
          ins.run(f.uid, parent.mr_id, parent.version, f.fingerprint, f.file, f.line,
            f.severity, f.title, f.status, ['fixed', 'present', 'unsure'].includes(f.recheck) ? f.recheck : null,
            f.recheck && f.recheck_reason ? String(f.recheck_reason).replace(/\s+/g, ' ').slice(0, 400) : null, uidDeRegle(f.rule) ? f.rule : null, f.created_at);
        }
      },
    }],
    apresHydratation: (db2) => {
      /* `version` est un COMPTEUR PAR MERGE REQUEST : local par nature. On renumérote dans
         l'ordre des uid — l'ordre de création, le même partout —, en deux passes pour ne pas
         croiser l'unicité (mr, version) en cours de route. Les constats suivent. */
      for (const m of db2.prepare('SELECT DISTINCT mr_id FROM review_version WHERE mr_id IS NOT NULL').all()) {
        const lignes = db2.prepare('SELECT id, version FROM review_version WHERE mr_id = ? ORDER BY uid').all(m.mr_id);
        const majV = db2.prepare('UPDATE review_version SET version = ? WHERE id = ?');
        const majF = db2.prepare('UPDATE finding SET version = ? WHERE mr_id = ? AND version = ?');
        /* Le palier à -1 000 000 n'est pas décoratif : les versions provisoires posées par
           `ctx.sequence()` sont de petits négatifs (-1, -2…), et renuméroter directement dans
           cette plage écraserait une ligne qui n'a pas encore été traitée. */
        const PALIER = -1000000;
        lignes.forEach((l, i) => { majF.run(PALIER - i, m.mr_id, l.version); majV.run(PALIER - i, l.id); });
        lignes.forEach((l, i) => { majF.run(i + 1, m.mr_id, PALIER - i); majV.run(i + 1, l.id); });
      }
      /* ET LE POINTEUR DE LA REVIEW SUIT. Une passe qui n'apporte QUE de nouvelles versions —
         le cas ordinaire quand un collègue reviewe — ne touche pas la table `review`, donc sa
         reprise à elle ne tourne pas : sans cette ligne, le rapport affiché resterait celui de
         la passe d'avant, ou rien du tout si c'est la première qui arrive. */
      recalculerCheminsReview(db2);
    },
  },
  { table: 'finding', famille: 'P', uidPropre: true, parent: 'review_version', liste: 'findings', fusion: 'parent' },
  {
    table: 'convergence_run', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'convergences/{uid}.json',
    fusion: 'last-writer',
    /* LE FICHIER EST NOMMÉ PAR SON UID, PAS PAR SON DÉPÔT — mais sa référence de MR le porte :
       `gitlab/eq/api!12`, dont tout ce qui précède le `!` est la clé naturelle du dépôt. */
    porteeRepo: (doc) => (doc.mr ? String(doc.mr).split('!')[0] : undefined),
    commitMessage: (r, ctx) => `convergence ${ctx ? ctx.mrRef(r.mr_id) || '' : ''} ${r.status}`.replace(/\s+/g, ' ').trim(),
    toFile: (r, ctx) => ({
      uid: r.uid,
      mr: ctx.mrRef(r.mr_id),
      status: r.status,
      threshold: r.threshold,
      max_passes: r.max_passes,
      passes_done: r.passes_done,
      start_note: r.start_note == null ? null : r.start_note,
      best_note: r.best_note == null ? null : r.best_note,
      /* La meilleure version par son UID, pas par son numéro : les numéros se renumérotent. */
      best_version: r.best_version ? ctx.uid('review_version', r.best_version) : null,
      message: r.message || null,
      // L'étape en cours et les notes de chaque review : la frise du cockpit, chez un collègue aussi.
      phase: r.phase || null,
      notes: (() => { try { return r.notes_json ? JSON.parse(r.notes_json) : null; } catch { return null; } })(),
      started_at: r.started_at,
      finished_at: r.finished_at || null,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      mr_id: ctx.mrId(doc.mr),
      status: doc.status,
      threshold: doc.threshold,
      max_passes: doc.max_passes,
      passes_done: doc.passes_done || 0,
      start_note: doc.start_note == null ? null : doc.start_note,
      best_note: doc.best_note == null ? null : doc.best_note,
      best_version: doc.best_version ? ctx.id('review_version', doc.best_version) : null,
      message: doc.message || null,
      phase: doc.phase || null,
      notes_json: Array.isArray(doc.notes) ? JSON.stringify(doc.notes) : null,
      started_at: doc.started_at,
      finished_at: doc.finished_at || null,
    }),
    referencesDifferees: ['mr_id'],
    refSource: { mr_id: 'mr' },
  },
  /* ── Les groupes de dépôts ─────────────────────────────────────────────────────────────
     AVANT les règles et les vérificateurs, qui les désignent : l'ordre du registre est l'ordre
     d'hydratation. Le groupe est d'équipe (c'est son sens) ; ses membres sont désignés par leur
     clé naturelle, et un dépôt inconnu de ce poste est gardé en marge, jamais perdu. */
  {
    table: 'repo_group', famille: 'P', uidPropre: true, cle: 'uid', cleNaturelle: ['name'],
    chemin: 'groups/{uid}.json', fusion: 'last-writer',
    note: 'un ensemble de dépôts qui partagent règles, vérificateurs et gabarits : vingt micro-services, une configuration',
    commitMessage: (r) => `repo group ${String(r.name || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      name: r.name,
      description: r.description || null,
      prompt_review: r.prompt_review || null,
      prompt_fix: r.prompt_fix || null,
      ai_extra_instructions: r.ai_extra_instructions || null,
      // Les motifs de test et neutres du groupe (tests touchés) : d'équipe, comme ses gabarits.
      test_patterns: r.test_patterns || null,
      neutral_patterns: r.neutral_patterns || null,
      manifest_patterns: r.manifest_patterns || null,
      private_patterns: r.private_patterns || null,
      created_at: r.created_at,
      repos: (() => {
        const locaux = ctx.enfants('repo_group_member', 'group_id', r.id)
          .map((m) => ({ repo: ctx.repoRef(m.repo_id) })).filter((m) => m.repo);
        return [...locaux, ...ctx.margeInconnue('repo_group_member', r.uid, locaux)];
      })(),
    }),
    fromFile: (doc) => ({
      uid: doc.uid,
      name: doc.name,
      description: doc.description || '',
      prompt_review: doc.prompt_review || '',
      prompt_fix: doc.prompt_fix || '',
      ai_extra_instructions: doc.ai_extra_instructions || '',
      test_patterns: doc.test_patterns || '',
      neutral_patterns: doc.neutral_patterns || '',
      manifest_patterns: doc.manifest_patterns || '',
      private_patterns: doc.private_patterns || '',
      created_at: doc.created_at,
    }),
    listes: [
      {
        table: 'repo_group_member',
        liste: 'repos',
        colonneParent: 'group_id',
        remplace: (db2, parent, items, ctx, signaler) => {
          db2.prepare('DELETE FROM repo_group_member WHERE group_id = ?').run(parent.id);
          const ins = db2.prepare('INSERT OR IGNORE INTO repo_group_member (group_id, repo_id) VALUES (?, ?)');
          const horsPerimetre = [];
          for (const m of items) {
            const id = ctx.repoId(m.repo);
            if (!id) { signaler(`groupe : « ${m.repo} », dépôt inconnu sur ce poste`); horsPerimetre.push({ repo: m.repo }); continue; }
            ins.run(parent.id, id);
          }
          garderHorsPerimetre(db2, 'repo_group_member', parent.uid, horsPerimetre);
        },
      },
    ],
  },
  { table: 'repo_group_member', famille: 'P', uidPropre: false /* pas de clé primaire propre : (groupe, dépôt) la décrit entièrement */, parent: 'repo_group', liste: 'repos', fusion: 'parent' },
  {
    table: 'review_rule', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'rules/{uid}.json',
    fusion: 'last-writer',
    /* LE FICHIER EST NOMMÉ PAR SON UID, PAS PAR SON DÉPÔT : le balayage ne peut pas lire le dépôt
       dans le chemin, il relit le champ `repo` du contenu. Une règle GÉNÉRALE (`repo` absent) n'a
       pas de dépôt à juger : elle se balaie comme avant. */
    porteeRepo: (doc) => doc.repo,
    note: 'ce qu’une équipe a décidé de regarder dans ses reviews : l’exemple même de ce qui gagne à être commun',
    commitMessage: (r) => `review rule ${String(r.label || r.branch_match || r.path_match || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      label: r.label || null,
      branch_match: r.branch_match || null,
      path_match: r.path_match || null,
      content: r.content,
      enabled: r.enabled ? 1 : 0,
      /* Une règle peut être LIMITÉE à un dépôt : par sa clé naturelle, jamais par son id. */
      repo: r.repo_id ? ctx.repoRef(r.repo_id) : null,
      // …ou à un GROUPE de dépôts, par son uid — le groupe voyage avant elle (ordre du registre).
      group: r.group_id ? ctx.uid('repo_group', r.group_id) : null,
      created_at: r.created_at,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      label: doc.label || null,
      /* `branch_match` est NOT NULL en base et l'application y écrit '' quand la règle se
         déclenche sur un chemin seulement. L'export omet un champ vide : « || null » faisait
         donc échouer l'hydratation de TOUTE règle par chemin venue d'un collègue —
         « NOT NULL constraint failed » — et l'équipe ne recevait jamais ses règles. */
      branch_match: doc.branch_match || '',
      path_match: doc.path_match || null,
      content: doc.content || '',
      enabled: doc.enabled ? 1 : 0,
      repo_id: doc.repo ? ctx.repoId(doc.repo) : null,
      group_id: doc.group ? ctx.id('repo_group', doc.group) : null,
      created_at: doc.created_at,
    }),
    /* Une règle limitée à un dépôt que ce poste ne connaît pas devient une règle GÉNÉRALE si on
       laisse faire — elle s'appliquerait partout. On signale donc, et on la laisse désactivée
       de fait (sans dépôt, `repo_id` nul = générale)… ce qui serait faux. D'où le report : la
       seconde passe retente après que les dépôts sont hydratés. Même chose pour le groupe. */
    referencesDifferees: ['repo_id', 'group_id'],
    refSource: { repo_id: 'repo', group_id: 'group' },
  },

  /* ── Vérificateurs ───────────────────────────────────────────────────────────────────── */
  {
    /* Le nom est unique en base : deux postes qui définissent « Tests unitaires » parlent du
       même vérificateur. */
    table: 'verifier', famille: 'P', uidPropre: true, cle: 'uid', cleNaturelle: ['name'],
    chemin: 'verifiers/{uid}.json',
    fusion: 'last-writer',
    /* LES NOMS SONT D'ÉQUIPE, LES VALEURS NON. `env_json` portait des VALEURS — un
       `DATABASE_URL`, un `NPM_TOKEN` — et rien ne l'arrêtait : la liste noire ne regarde que le
       nom de colonne. Vidée et gelée (`src/db.js`), elle est remplacée dans le fichier par
       `env_keys`, les noms seuls ; les valeurs vivent dans `local_state` sur le poste. */
    locales: ['env_json'],
    commitMessage: (r) => `verifier ${String(r.name || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      name: r.name,
      kind: r.kind,
      command: r.command || null,
      timeout_s: r.timeout_s,
      run_base: r.run_base ? 1 : 0,
      comment_on_forge: r.comment_on_forge ? 1 : 0,
      auto_on_mr: r.auto_on_mr ? 1 : 0,
      auto_on_stale: r.auto_on_stale ? 1 : 0,
      comment_template: r.comment_template || null,
      mentions: r.mentions || null,
      /* LES NOMS SEULS : le collègue sait quoi renseigner, et aucune valeur ne voyage. */
      env_keys: (() => { try { return JSON.parse(r.env_keys || '[]'); } catch { return []; } })(),
      report_path: r.report_path || null,
      // Le dépôt de tests de ce vérificateur : une référence `forge/projet`, la même partout.
      test_repo: r.test_repo || null,
      parse_tap: r.parse_tap ? 1 : 0,
      isolated_home: r.isolated_home ? 1 : 0,
      created_at: r.created_at,
      /* L'ORDRE DES COMMANDES PORTE DU SENS : `npm ci` avant `npm test`. Le tableau le garde,
         et la sérialisation ne trie jamais un tableau. */
      /* Une ligne de dépôt reste une CHAÎNE (le format de toujours) ; une ligne GLOBALE est un
         objet `{ command, global: true, repo }`, le dépôt par sa clé naturelle. */
      commands: ctx.enfants('verifier_command', 'verifier_id', r.id)
        .sort((a, b) => a.position - b.position)
        /* « Ne pas rejouer si réussie » (`skip_if_passed`) fait d'une ligne de dépôt un objet `{ command, skip_if_passed }` :
           un poste plus ancien la lit encore comme une ligne de dépôt, sans l'option. */
        .map((c) => (c.scope === 'global'
          ? { command: c.command, global: true, repo: c.repo_id ? (ctx.repoRef(c.repo_id) || null) : null, ...(c.skip_if_passed ? { skip_if_passed: true } : {}) }
          : (c.skip_if_passed ? { command: c.command, skip_if_passed: true } : c.command))),
      /* La couverture : quels dépôts ce script sait tester, par clé naturelle. Un dépôt inconnu
         ici est SIGNALÉ et sa ligne sautée — déclarer une couverture sur un dépôt qu'on n'a pas
         ferait échouer la vérification au lancement, bien plus tard. */
      /* `workdir` et `checkout_allowed` NE VOYAGENT PLUS. Le premier est un dossier de CE poste ;
         le second est un CONSENTEMENT — « tu peux travailler dans mon dossier » — et un
         consentement donné chez un collègue ne vaut rien ici. Le laisser voyager, c'était
         permettre à un fichier poussé d'autoriser à sa place l'exécution dans son dossier. */
      repos: (() => {
        const locaux = ctx.enfants('verifier_repo', 'verifier_id', r.id).map((vr) => ({
          repo: ctx.repoRef(vr.repo_id),
          mode: vr.mode,
        })).filter((vr) => vr.repo);
        /* CE QUE CE POSTE N'A PAS PU RATTACHER (dépôt inconnu ici) REPART TEL QUEL : sinon le
           premier poste qui ne suit pas tous les dépôts couverts amputerait la couverture pour
           toute l'équipe — un périmètre amputé est plus dangereux qu'un périmètre absent.
           `locaux` en passager : la marge ne répète jamais un dépôt déjà résolu en ligne, seul
           cas où le doublon casserait l'import sur la clé primaire (verifier_id, repo_id). */
        return [...locaux, ...ctx.margeInconnue('verifier_repo', r.uid, locaux)];
      })(),
      /* La couverture PAR GROUPE, par l'uid du groupe : « teste tout le groupe backend ». */
      groups: (() => {
        const locaux = ctx.enfants('verifier_group', 'verifier_id', r.id)
          .map((vg) => ({ group: ctx.uid('repo_group', vg.group_id) })).filter((vg) => vg.group);
        return [...locaux, ...ctx.margeInconnue('verifier_group', r.uid, locaux)];
      })(),
    }),
    fromFile: (doc) => ({
      uid: doc.uid,
      name: doc.name,
      kind: doc.kind || 'commands',
      command: doc.command || '',       // `NOT NULL` : une commande absente est vide, pas nulle
      timeout_s: doc.timeout_s || null,
      run_base: doc.run_base ? 1 : 0,
      comment_on_forge: doc.comment_on_forge ? 1 : 0,
      auto_on_mr: doc.auto_on_mr ? 1 : 0,
      auto_on_stale: doc.auto_on_stale ? 1 : 0,
      comment_template: doc.comment_template || null,
      mentions: doc.mentions || null,
      env_keys: JSON.stringify(Array.isArray(doc.env_keys) ? doc.env_keys : []),
      report_path: doc.report_path || null,
      test_repo: doc.test_repo || null,
      parse_tap: doc.parse_tap ? 1 : 0,
      isolated_home: doc.isolated_home ? 1 : 0,
      created_at: doc.created_at,
    }),
    listes: [
      {
        table: 'verifier_command',
        liste: 'commands',
        colonneParent: 'verifier_id',
        /* Pas d'`uid` sur cette table : (vérificateur, position) la décrit entièrement. La liste
           est donc remplacée en bloc — voir `remplacerListe` dans le store. */
        remplace: (db2, parent, items, ctx, signaler) => {
          db2.prepare('DELETE FROM verifier_command WHERE verifier_id = ?').run(parent.id);
          const ins = db2.prepare('INSERT INTO verifier_command (verifier_id, position, command, scope, repo_id, skip_if_passed) VALUES (?,?,?,?,?,?)');
          items.forEach((item, i) => {
            if (typeof item === 'string' || !item) { ins.run(parent.id, i, String(item || ''), 'repo', null, 0); return; }
            const sauter = item.skip_if_passed === true ? 1 : 0;
            const globale = item.global === true || item.scope === 'global';
            let repoId = null;
            if (globale && item.repo) {
              repoId = ctx.repoId(item.repo) || null;
              /* Dépôt inconnu ici : la commande reste globale, sur le premier dépôt préparé — et
                 c'est dit, pour que le run qui tournerait au mauvais endroit se relise avec ça. */
              if (!repoId) signaler(`commande globale « ${String(item.command || '').slice(0, 60)} » : dépôt « ${item.repo} » inconnu sur ce poste, elle tournera dans le premier dépôt préparé`);
            }
            ins.run(parent.id, i, String(item.command || ''), globale ? 'global' : 'repo', repoId, sauter);
          });
        },
      },
      {
        table: 'verifier_repo',
        liste: 'repos',
        colonneParent: 'verifier_id',
        remplace: (db2, parent, items, ctx, signaler) => {
          /* CE QUI EST DE CE POSTE SURVIT AU REMPLACEMENT : le dossier de travail et le
             consentement sont relus AVANT d'effacer la liste, et reposés sur les mêmes dépôts.
             Un dépôt nouveau pour ce vérificateur arrive sans consentement — c'est ici qu'on
             le donnera, pas dans le fichier. */
          const locaux = new Map(db2.prepare('SELECT repo_id, workdir, checkout_allowed FROM verifier_repo WHERE verifier_id = ?')
            .all(parent.id).map((l) => [l.repo_id, l]));
          db2.prepare('DELETE FROM verifier_repo WHERE verifier_id = ?').run(parent.id);
          const ins = db2.prepare(`INSERT INTO verifier_repo (verifier_id, repo_id, mode, workdir, checkout_allowed)
                                   VALUES (?,?,?,?,?)`);
          const horsPerimetre = [];
          for (const vr of items) {
            const id = ctx.repoId(vr.repo);
            /* Dépôt inconnu ici : on SIGNALE et on saute — mais on le garde, voir
               `garderHorsPerimetre`. Déclarer la couverture sans le dépôt ferait échouer la
               vérification au lancement, beaucoup plus tard et loin d'ici. */
            if (!id) {
              signaler(`couverture sur « ${vr.repo} », dépôt inconnu sur ce poste`);
              horsPerimetre.push({ repo: vr.repo, mode: vr.mode });
              continue;
            }
            const local = locaux.get(id) || {};
            ins.run(parent.id, id, vr.mode || 'worktree', local.workdir || null, local.checkout_allowed ? 1 : 0);
          }
          garderHorsPerimetre(db2, 'verifier_repo', parent.uid, horsPerimetre);
        },
      },
      {
        table: 'verifier_group',
        liste: 'groups',
        colonneParent: 'verifier_id',
        remplace: (db2, parent, items, ctx, signaler) => {
          db2.prepare('DELETE FROM verifier_group WHERE verifier_id = ?').run(parent.id);
          const ins = db2.prepare('INSERT OR IGNORE INTO verifier_group (verifier_id, group_id) VALUES (?, ?)');
          const horsPerimetre = [];
          for (const vg of items) {
            const id = ctx.id('repo_group', vg.group);
            if (!id) { signaler(`couverture sur le groupe « ${vg.group} », inconnu sur ce poste`); horsPerimetre.push({ group: vg.group }); continue; }
            ins.run(parent.id, id);
          }
          garderHorsPerimetre(db2, 'verifier_group', parent.uid, horsPerimetre);
        },
      },
    ],
  },
  { table: 'verifier_command', famille: 'P', uidPropre: false /* pas de clé primaire propre : (vérificateur, position) la décrit entièrement */, parent: 'verifier', liste: 'commands', fusion: 'parent' },
  { table: 'verifier_group', famille: 'P', uidPropre: false /* pas de clé primaire propre : (vérificateur, groupe) la décrit entièrement */, parent: 'verifier', liste: 'groups', fusion: 'parent' },
  { table: 'verifier_repo', famille: 'P', uidPropre: false /* pas de clé primaire propre : (vérificateur, dépôt) la décrit entièrement */, parent: 'verifier', liste: 'repos', fusion: 'parent' },
  {
    table: 'verification', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'verifications/{uid}.json',
    /* APPEND-ONLY RÉELLEMENT APPLIQUÉ (plan_secure.md, lot C, S5), MAIS PAS PAR `corps` :
       ce champ suppose le format à deux fichiers (`.md` + jumeau JSON) — `verification` est un
       `.json` unique. La garde vit dans `verdictImmuable` (store.js), même principe (empreinte
       à la première vue, refusé si elle change) pour un document JSON entier. */
    fusion: 'append-only', verdictImmuable: ['verdict', 'targets_json', 'base_run_json', 'head_run_json', 'imputable_json'],
    /* `origine` (P4) fait partie du document — un run automatique ne se réécrit pas en manuel —, mais n'entre dans
       l'empreinte QUE s'il est présent : un fichier d'avant P4 garde l'empreinte déjà connue. */
    verdictImmuableSiPresent: ['origine', 'head_passed_json'],
    note: 'une archive : elle recopie déjà `verifier_name` et `lot_name`, donc elle survit à la '
      + 'suppression du vérificateur. Un VERDICT est ce qu’une équipe a le plus intérêt à ne pas '
      + 'recalculer six fois.',
    commitMessage: (r) => `verification ${r.verifier_name || ''} ${r.verdict || r.status}`.replace(/\s+/g, ' ').trim(),
    toFile: (r, ctx) => ({
      uid: r.uid,
      verifier: r.verifier_id ? ctx.uid('verifier', r.verifier_id) : null,
      verifier_name: r.verifier_name || null,
      lot: r.lot_id ? ctx.uid('lot', r.lot_id) : null,
      lot_name: r.lot_name || null,
      status: r.status,
      ...(r.origine ? { origine: r.origine } : {}),
      verdict: r.verdict || null,
      targets_json: r.targets_json || null,
      context_json: ctx.masquer(r.context_json) || null,
      base_run_json: r.base_run_json || null,
      head_run_json: r.head_run_json || null,
      /* Les noms des tests verts, sortis de `head_run_json` (migration 52) : ce qui prouve un critère chez un collègue.
         Présents seulement s'ils existent — un document d'avant garde son empreinte. */
      ...(r.head_passed_json ? { head_passed_json: r.head_passed_json } : {}),
      imputable_json: r.imputable_json || null,
      /* L'EXTRAIT DE JOURNAL, pas le journal. Le `.log` complet est ce qui fait grossir une base
         sans rien apprendre à qui n'a pas lancé la vérification : c'est le VERDICT qui voyage. */
      log_excerpt: ctx.masquer(r.log_excerpt) || null,
      restore_error: ctx.masquer(r.restore_error) || null,
      comment_posted_at: r.comment_posted_at || null,
      comment_targets: r.comment_targets || null,
      started_at: r.started_at,
      finished_at: r.finished_at || null,
      created_at: r.created_at,
      /* Les tests rouges d'un run : un test n'est « instable » qu'à partir de DEUX runs sur la
         même empreinte de cibles — et à plusieurs postes, ces deux runs viennent de personnes
         différentes. Seule la version partagée voit donc quelque chose. */
      tests: ctx.enfants('verify_run_test', 'verification_id', r.id).map((t2) => ({
        uid: t2.uid, targets_key: t2.targets_key, test: t2.test || null, created_at: t2.created_at,
      })),
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      verifier_id: doc.verifier ? ctx.id('verifier', doc.verifier) : null,
      verifier_name: doc.verifier_name || null,
      lot_id: doc.lot ? ctx.id('lot', doc.lot) : null,
      lot_name: doc.lot_name || null,
      status: doc.status,
      origine: ['manuel', 'automatique', 'pipeline', 'chaine'].includes(doc.origine) ? doc.origine : null,
      verdict: doc.verdict || null,
      targets_json: doc.targets_json || null,
      context_json: doc.context_json || null,
      base_run_json: doc.base_run_json || null,
      head_run_json: doc.head_run_json || null,
      head_passed_json: doc.head_passed_json || null,
      imputable_json: doc.imputable_json || null,
      log_excerpt: doc.log_excerpt || null,
      restore_error: doc.restore_error || null,
      comment_posted_at: doc.comment_posted_at || null,
      comment_targets: doc.comment_targets || null,
      started_at: doc.started_at,
      finished_at: doc.finished_at || null,
      created_at: doc.created_at,
    }),
    listes: [{
      table: 'verify_run_test',
      liste: 'tests',
      colonneParent: 'verification_id',
      fromItem: (item, ctx, v) => (item && item.uid ? {
        uid: item.uid, verification_id: v.id, verifier_id: v.verifier_id,
        targets_key: item.targets_key, test: item.test || null, created_at: item.created_at,
      } : null),
    }],
  },
  {
    table: 'verify_run_test', famille: 'P', uidPropre: true, parent: 'verification', liste: 'tests', fusion: 'parent',
    note: 'un test n’est « instable » qu’à partir de deux runs sur la même empreinte de cibles — '
      + 'à plusieurs postes ces runs viennent de personnes différentes, donc seule la version partagée voit quelque chose',
  },

  /* ── Agents ──────────────────────────────────────────────────────────────────────────── */
  {
    table: 'agent', famille: 'P', uidPropre: true, cle: 'slug', chemin: 'agents/{slug}/agent.json',
    fusion: 'last-writer', locales: ['schedule_fired_at'],
    note: 'le slug est figé à la création : renommer l’agent ne déplace pas son dossier',
    commitMessage: (r) => `agent ${String(r.slug || r.name || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      slug: r.slug,
      name: r.name,
      description: r.description || null,
      builtin_key: r.builtin_key || null,
      kind: r.kind,
      scope_kind: r.scope_kind,
      system_prompt: r.system_prompt || null,
      prompt_template: r.prompt_template || null,
      model: r.model || null,
      permission_mode: r.permission_mode || null,
      allowed_tools_json: r.allowed_tools_json,
      disallowed_tools_json: r.disallowed_tools_json,
      max_turns: r.max_turns,
      skills_json: r.skills_json,
      subagents_json: r.subagents_json,
      output_kind: r.output_kind,
      /* La sortie d'un agent peut viser une PAGE DE NOTES : par son slug, pas par son id. */
      output_ref: r.output_kind === 'note_page' && r.output_ref
        ? ctx.slug('note_page', Number(r.output_ref)) : (r.output_ref || null),
      knowledge_prompt: r.knowledge_prompt || null,
      schedule: r.schedule || null,
      /* `runner` : QUI, dans l'équipe, honore l'horaire. Sans lui, trois instances allumées
         lanceraient trois fois le même agent — chacune croyant être la seule. */
      runner: r.runner || null,
      defaults_json: r.defaults_json,
      created_at: r.created_at,
      updated_at: r.updated_at,
      repos: (() => {
        const locaux = ctx.enfants('agent_repo', 'agent_id', r.id).map((ar) => ({
          repo: ctx.repoRef(ar.repo_id), branch: ar.branch || null, role: ar.role,
        })).filter((ar) => ar.repo);
        /* CE QUE CE POSTE N'A PAS PU RATTACHER (dépôt inconnu ici) REPART TEL QUEL — un périmètre
           amputé au premier écrit d'un poste qui n'en suit qu'une partie serait plus dangereux
           qu'absent : l'agent tournerait sur le reste en ayant l'air complet. `locaux` en
           passager : la marge ne répète jamais un dépôt déjà résolu en ligne. */
        return [...locaux, ...ctx.margeInconnue('agent_repo', r.uid, locaux)];
      })(),
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      slug: doc.slug,
      name: doc.name,
      description: doc.description || '',
      builtin_key: doc.builtin_key || null,
      kind: doc.kind || 'explore',
      scope_kind: doc.scope_kind || 'all_repos',
      system_prompt: doc.system_prompt || '',
      prompt_template: doc.prompt_template || '',
      model: doc.model || '',
      permission_mode: doc.permission_mode || '',
      allowed_tools_json: doc.allowed_tools_json || '[]',
      disallowed_tools_json: doc.disallowed_tools_json || '[]',
      max_turns: doc.max_turns || null,
      skills_json: doc.skills_json || '[]',
      subagents_json: doc.subagents_json || '{}',
      output_kind: doc.output_kind || 'report',
      output_ref: doc.output_kind === 'note_page' && doc.output_ref
        ? numOuNull(ctx.idParSlug('note_page', doc.output_ref)) : (doc.output_ref || null),
      knowledge_prompt: doc.knowledge_prompt || null,
      schedule: doc.schedule || null,
      runner: doc.runner || null,
      defaults_json: doc.defaults_json || '{}',
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    }),
    listes: [{
      table: 'agent_repo',
      liste: 'repos',
      colonneParent: 'agent_id',
      remplace: (db2, parent, items, ctx, signaler) => {
        db2.prepare('DELETE FROM agent_repo WHERE agent_id = ?').run(parent.id);
        const ins = db2.prepare('INSERT OR IGNORE INTO agent_repo (agent_id, repo_id, branch, role) VALUES (?,?,?,?)');
        const horsPerimetre = [];
        for (const ar of items) {
          const id = ctx.repoId(ar.repo);
          /* Un périmètre AMPUTÉ est plus dangereux qu'un périmètre absent : l'agent tournerait
             sur les dépôts restants en ayant l'air complet. On le dit — et on le garde, voir
             `garderHorsPerimetre`. */
          if (!id) {
            signaler(`périmètre sur « ${ar.repo} », dépôt inconnu sur ce poste`);
            horsPerimetre.push({ repo: ar.repo, branch: ar.branch || null, role: ar.role });
            continue;
          }
          ins.run(parent.id, id, ar.branch || '', ar.role || 'readonly');
        }
        garderHorsPerimetre(db2, 'agent_repo', parent.uid, horsPerimetre);
      },
    }],
  },
  { table: 'agent_repo', famille: 'P', uidPropre: false /* pas de clé primaire propre : (agent, dépôt) la décrit entièrement */, parent: 'agent', liste: 'repos', fusion: 'parent' },
  {
    table: 'agent_knowledge', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'agents/{agent}/knowledge-{uid}.md',
    fusion: 'append-only', locales: ['md_path', 'version'],
    fichiers: ['agents/{agent}/knowledge-{uid}.json (repos, gaps, statut, workflows)'],
    note: 'la carte du code d’un agent de domaine : le document coûte des heures d’agent à '
      + 'produire, et c’est exactement ce qu’une équipe a intérêt à écrire une seule fois. '
      + '`version` est DÉRIVÉE — l’hydratation renumérote dans l’ordre des uid.',
    /* Le corps n'est pas une colonne : c'est un fichier sur le disque, que `md_path` désigne.
       Le store le lit à l'export et le réécrit à l'hydratation. */
    corps: 'content',
    commitMessage: (r, ctx) => `agent knowledge ${ctx ? ctx.slug('agent', r.agent_id) : ''} ${r.status}`.replace(/\s+/g, ' ').trim(),
    toFile: (r, ctx) => ({
      uid: r.uid,
      agent: ctx.slug('agent', r.agent_id),
      content: ctx.lireDisque(r.md_path),
      repos_json: r.repos_json,
      gaps_json: r.gaps_json,
      diff_summary: r.diff_summary || null,
      status: r.status,
      /* La session qui l'a produite, par son uid — nulle si c'est une édition à la main, ou si
         les sessions ne sont pas partagées sur ce dépôt. */
      task: r.task_id ? ctx.uid('task', r.task_id) : null,
      tokens: r.tokens,
      // La carte des workflows voyage avec sa version : elle aussi coûte un run à produire.
      workflows_json: r.workflows_json || null,
      created_at: r.created_at,
      activated_at: r.activated_at || null,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      agent_id: ctx.idParSlug('agent', doc.agent),
      version: ctx.sequence(),          // provisoire et unique ; renumérotée dans l'ordre des uid
      md_path: ctx.ecrireDisque(`agents/${doc.agent}`, `knowledge-${doc.uid}.md`, doc.content || ''),
      repos_json: doc.repos_json || '[]',
      gaps_json: doc.gaps_json || '[]',
      diff_summary: doc.diff_summary || null,
      status: doc.status || 'pending',
      task_id: doc.task ? ctx.id('task', doc.task) : null,
      tokens: doc.tokens || null,
      workflows_json: doc.workflows_json || null,
      created_at: doc.created_at,
      activated_at: doc.activated_at || null,
    }),
    referencesDifferees: ['agent_id'],
    refSource: { agent_id: 'agent' },
    /* `version` est un COMPTEUR PAR AGENT : local par nature. Après hydratation, on renumérote
       dans l'ordre des uid — qui est l'ordre de création, partout pareil. Deux postes qui
       produisent chacun une carte donnent v4 et v5, jamais deux v4. */
    apresHydratation: (db2) => {
      for (const a of db2.prepare('SELECT DISTINCT agent_id FROM agent_knowledge WHERE agent_id IS NOT NULL').all()) {
        const lignes = db2.prepare('SELECT id FROM agent_knowledge WHERE agent_id = ? ORDER BY uid').all(a.agent_id);
        const maj = db2.prepare('UPDATE agent_knowledge SET version = ? WHERE id = ?');
        /* Deux passes, avec un palier très bas : l'unicité (agent, version) refuserait un
           croisement en cours de route, et les versions provisoires posées par `ctx.sequence()`
           sont de petits négatifs — renuméroter dans cette plage écraserait une ligne qui
           n'a pas encore été traitée. */
        const PALIER = -1000000;
        lignes.forEach((l, i) => maj.run(PALIER - i, l.id));
        lignes.forEach((l, i) => maj.run(i + 1, l.id));
      }
    },
  },

  /* ── Sessions de codage, questions, passes ───────────────────────────────────────────── */
  {
    table: 'task', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'sessions/{uid}/session.json',
    /* LES BROUILLONS NE PARTENT JAMAIS, quelle que soit la case du parent : `followup_draft`
       est le texte d'une relance en cours de frappe, et `agent_draft_json` le profil qu'on
       ESSAIE — l'endroit même où l'on tente un prompt sans engager l'équipe. */
    /* `auto_push` NE VOYAGE PAS (plan_secure.md, lot C, S5) : une session reçue du dépôt
       partagé avec `auto_push: 1` poussait, lue brute à l'exécution. */
    fusion: 'last-writer', locales: ['md_path', 'diff_path', 'hidden', 'shared', 'followup_draft', 'agent_draft_json', 'auto_push', 'cli_id', 'recurrence_uid', 'jira_key', 'converge_after', 'workspace_decisions_sent'],
    /* LE FICHIER EST NOMMÉ PAR SON UID, PAS PAR SON DÉPÔT : comme `fromFile` ci-dessous, le
       balayage lit le dépôt de la PREMIÈRE cible — c'est elle qui décide si cette session
       s'hydrate ici. Une session sans cible connue n'a rien à juger. */
    porteeRepo: (doc) => (doc.targets || [])[0] && doc.targets[0].repo,
    /* PRIVÉE TANT QU'ON N'A PAS COCHÉ. `shared` ne part pas dans le fichier : un fichier qui est
       là EST partagé, et un `shared: 0` dans le dépôt ne voudrait rien dire. */
    partageable: (r) => Boolean(r.shared),
    note: 'une session de codage ou d’exploration. Son PROMPT et son RÉSULTAT se partagent ; les '
      + 'diffs et les handles d’agent, non — ils ne valent que sur la machine qui a cloné.',
    commitMessage: (r) => `session ${String(r.label || r.agent_question || r.prompt || '').replace(/\s+/g, ' ').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      flavour: 'task',
      kind: r.kind,
      prompt: r.prompt,
      agent_question: r.agent_question || null,
      agent_domain_name: r.agent_domain_name || null,
      label: r.label || null,
      commit_message: r.commit_message || null,
      ask_questions: r.ask_questions ? 1 : 0,
      plan_first: r.plan_first ? 1 : 0,
      commune: r.commune ? 1 : 0,
      notify_jira: r.notify_jira ? 1 : 0,
      review_after: r.review_after ? 1 : 0,
      status: r.status,
      /* La RÉPONSE d'une exploration est ce qui a de la valeur : elle part en texte, pas en
         chemin — `/Users/amady/…` ne désigne rien chez le voisin. */
      answer: r.md_path ? ctx.lireDisque(r.md_path) : null,
      last_error: ctx.masquer(r.last_error) || null,
      agent: r.agent_id ? ctx.slug('agent', r.agent_id) : null,
      agent_name: r.agent_name || null,
      knowledge_agent: r.knowledge_agent_uid || null,
      // Le binaire choisi, par son NOM : l'id est de poste, le collègue n'a pas ce profil.
      cli_name: r.cli_name || null,
      triggered_by: r.triggered_by || 'manual',
      verifier: r.verifier_id ? ctx.uid('verifier', r.verifier_id) : null,
      followup_auto: r.followup_auto ? 1 : 0,
      /* LA FILIATION D'UNE REPRISE : deux uid, pour que la carte d'origine, chez tout le monde,
         dise « reprise par … ». Rien d'autre ne part : ni handle, ni message assemblé (il se
         relit dans la première passe). */
      resumed_from: r.resumed_from_uid || null,
      resumed_target: r.resumed_target_uid || null,
      /* « DEMANDÉ À UN COLLÈGUE » (`session/demande.js`) : à qui, par qui, quand, et le mot — des noms git, ceux
         que l'historique du dépôt porte déjà. Absent tant que personne n'est désigné. */
      asked: r.asked_to ? { to: r.asked_to, by: r.asked_by || null, at: r.asked_at || null, note: r.asked_note || null } : null,
      /* LA SESSION D'ÉQUIPE (`session/fil.js`) : le fil est-il ouvert, qui y participe, depuis quand le prompt est
         dans son état actuel (un accord antérieur ne vaut plus), et à qui l'auteur a laissé la main. */
      discussion: r.discussion ? 1 : 0,
      participants: (() => { try { const v = JSON.parse(r.participants_json || '[]'); return Array.isArray(v) ? v : []; } catch { return []; } })(),
      prompt_changed_at: r.prompt_changed_at || null,
      // « Demander l'avis de l'équipe » : depuis quand, sur quelle étape, avec quel mot. Absent sans demande ouverte.
      opinion: r.avis_at ? { at: r.avis_at, step: r.avis_etape || null, note: r.avis_note || null } : null,
      handed_to: r.handed_to || null,
      created_at: r.created_at,
      updated_at: r.updated_at,
      finished_at: r.finished_at || null,
      targets: (() => {
        const locaux = ctx.enfants('task_target', 'task_id', r.id).map((tg) => ({
        uid: tg.uid,
        repo: ctx.repoRef(tg.repo_id),
        /* LE RETOUR D'UNE SESSION D'AVANT L'HISTORIQUE DES PASSES. Depuis, chaque itération est
           une ligne `agent_pass` dont le fichier emporte le texte, et `output_path` ne fait plus
           que pointer la plus récente — inutile de l'envoyer deux fois. Mais les sessions
           d'avant n'ont AUCUNE passe : leur retour n'existe que là, et sans ceci le poste qui
           rejoint ouvre une session de codage vide. */
        output: ctx.enfants('agent_pass', 'unit_id', tg.id).some((p) => p.scope === 'task')
          ? null : (tg.output_path ? ctx.lireDisque(tg.output_path) : null),
        branch: tg.branch,
        base_branch: tg.base_branch || null,
        status: tg.status,
        commit_sha: tg.commit_sha || null,
        // Le point de départ (un commit du remote) : partagé, un collègue peut rejouer la session.
        start_sha: tg.start_sha || null,
        start_ref: tg.start_ref || null,
        replay_sha: tg.replay_sha || null,
        push_command: tg.push_command || null,
        mr_iid: tg.mr_iid == null ? null : tg.mr_iid,
        mr_url: tg.mr_url || null,
        mr_target: tg.mr_target || null,
        mr_merged: tg.mr_merged ? 1 : 0,
        mr_conflicts: tg.mr_conflicts ? 1 : 0,
        force_push: tg.force_push ? 1 : 0,
        // Les MR mergées avant une « reprise après merge » : la trace voyage avec la session.
        mr_history: (() => { try { const h = JSON.parse(tg.mr_history || 'null'); return Array.isArray(h) && h.length ? h : null; } catch { return null; } })(),
        last_error: ctx.masquer(tg.last_error) || null,
        questions_json: tg.questions_json || null,
        updated_at: tg.updated_at,
        })).filter((tg) => tg.repo);
        /* UNE CIBLE SUR UN DÉPÔT QUE CE POSTE NE SUIT PAS REPART TELLE QUELLE (marge de la
           session) : une session multi-dépôts réécrite d'ici perdrait sinon branche, MR et sortie
           de l'agent pour ce dépôt, chez tous les collègues qui le suivent. */
        return [...locaux, ...ctx.margeInconnue('task_target', r.uid, locaux)];
      })(),
      /* Projets liés en LECTURE SEULE (contexte) : même forme que `mr_link` — pas d'état
         d'exécution à préserver ligne par ligne, donc pas d'`uid` dans le document, et un
         remplacement complet à l'hydratation plutôt qu'une fusion par item. */
      context_repos: ctx.enfants('task_context_repo', 'task_id', r.id)
        .map((l) => ({ repo: ctx.repoRef(l.repo_id), branch: l.branch || null }))
        .filter((l) => l.repo),
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      /* `repo_id` est `NOT NULL` sur `task` : c'est un vestige mono-projet, l'état réel vit sur
         les cibles. On y met le dépôt de la première cible connue — et si aucune ne se résout,
         la session n'est pas hydratable ici, ce que la seconde passe signale. */
      repo_id: ctx.repoId((doc.targets || [])[0] && doc.targets[0].repo),
      /* ELLE EST DANS LE DÉPÔT, DONC ELLE EST PARTAGÉE — sans quoi le premier écoulement chez
         celui qui la reçoit retirerait le fichier qu'on vient de lui envoyer. */
      shared: 1,
      kind: doc.kind || 'code',
      prompt: doc.prompt || '',
      agent_question: doc.agent_question || null,
      agent_domain_name: typeof doc.agent_domain_name === 'string' ? doc.agent_domain_name.slice(0, 120) : null,
      label: doc.label || null,
      branch: ((doc.targets || [])[0] || {}).branch || '',
      base_branch: ((doc.targets || [])[0] || {}).base_branch || null,
      commit_message: doc.commit_message || null,
      // `auto_push` reste toujours à 0 à l'import (locale, lot C, S5).
      auto_push: 0,
      ask_questions: doc.ask_questions ? 1 : 0,
      plan_first: doc.plan_first ? 1 : 0,
      commune: doc.commune ? 1 : 0,
      notify_jira: doc.notify_jira ? 1 : 0,
      review_after: doc.review_after ? 1 : 0,
      status: doc.status || 'new',
      md_path: doc.answer ? ctx.ecrireDisque(`tasks/${doc.uid}`, 'answer.md', doc.answer) : null,
      last_error: doc.last_error || null,
      agent_id: doc.agent ? ctx.idParSlug('agent', doc.agent) : null,
      agent_name: doc.agent_name || null,
      knowledge_agent_uid: typeof doc.knowledge_agent === 'string' && doc.knowledge_agent ? doc.knowledge_agent : null,
      cli_name: doc.cli_name || null,
      triggered_by: doc.triggered_by || 'manual',
      verifier_id: doc.verifier ? ctx.id('verifier', doc.verifier) : null,
      followup_auto: doc.followup_auto ? 1 : 0,
      resumed_from_uid: doc.resumed_from || null,
      resumed_target_uid: doc.resumed_target || null,
      asked_to: doc.asked && typeof doc.asked.to === 'string' ? doc.asked.to.slice(0, 120) : null,
      asked_by: doc.asked && typeof doc.asked.by === 'string' ? doc.asked.by.slice(0, 120) : null,
      asked_at: doc.asked && typeof doc.asked.at === 'string' ? doc.asked.at : null,
      asked_note: doc.asked && typeof doc.asked.note === 'string' ? doc.asked.note.slice(0, 500) : null,
      discussion: doc.discussion ? 1 : 0,
      participants_json: JSON.stringify((Array.isArray(doc.participants) ? doc.participants : []).filter((p) => typeof p === 'string').map((p) => p.slice(0, 120)).slice(0, 50)),
      prompt_changed_at: typeof doc.prompt_changed_at === 'string' ? doc.prompt_changed_at : null,
      handed_to: typeof doc.handed_to === 'string' ? doc.handed_to.slice(0, 120) : null,
      avis_at: doc.opinion && typeof doc.opinion.at === 'string' ? doc.opinion.at : null,
      avis_etape: doc.opinion && typeof doc.opinion.step === 'string' ? doc.opinion.step.slice(0, 40) : null,
      avis_note: doc.opinion && typeof doc.opinion.note === 'string' ? doc.opinion.note.slice(0, 500) : null,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      finished_at: doc.finished_at || null,
    }),
    referencesDifferees: ['repo_id'],
    refSource: { repo_id: 'targets' },
    listes: [{
      table: 'task_target',
      liste: 'targets',
      colonneParent: 'task_id',
      /* Une cible dont le dépôt est inconnu ici n'a pas de ligne, mais elle est gardée dans la
         marge de la session (`hydraterListes`) et reprise à l'export. */
      horsPerimetre: (item, ctx) => Boolean(item && item.uid && item.repo && !ctx.repoId(item.repo)),
      fromItem: (item, ctx, task) => {
        if (!item || !item.uid) return null;
        const repoId = ctx.repoId(item.repo);
        if (!repoId) return null;         // dépôt inconnu ici : la cible n'a pas de sens
        return {
          uid: item.uid, task_id: task.id, repo_id: repoId, branch: item.branch,
          /* Reposé sur le disque local : c'est le CONTENU qui a voyagé, jamais le chemin. Les
             cibles qui ont des passes, elles, reçoivent leur pointeur à la fin de l'hydratation
             des passes — il vise la plus récente, comme le fait le pipeline. */
          output_path: item.output ? ctx.ecrireDisque(`tasks/${task.uid}`, `target-${item.uid}.md`, item.output) : null,
          base_branch: item.base_branch || null, status: item.status || 'new',
          commit_sha: item.commit_sha || null, push_command: item.push_command || null,
          /* Deux SHA écrits par un AUTRE poste, qui finiront en argument de git (« Rejouer ») : ce qui n'est
             pas de l'hexadécimal reste dehors. */
          start_sha: shaOuNull(item.start_sha), start_ref: item.start_ref || null, replay_sha: shaOuNull(item.replay_sha),
          mr_iid: item.mr_iid == null ? null : item.mr_iid, mr_url: item.mr_url || null,
          mr_target: item.mr_target || null, mr_merged: item.mr_merged ? 1 : 0,
          mr_conflicts: item.mr_conflicts ? 1 : 0, force_push: item.force_push ? 1 : 0,
          mr_history: Array.isArray(item.mr_history) && item.mr_history.length ? JSON.stringify(item.mr_history) : null,
          last_error: item.last_error || null, questions_json: item.questions_json || null,
          updated_at: item.updated_at,
        };
      },
    }, {
      table: 'task_context_repo',
      liste: 'context_repos',
      colonneParent: 'task_id',
      remplace: (db2, parent, items, ctx, signaler) => {
        db2.prepare('DELETE FROM task_context_repo WHERE task_id = ?').run(parent.id);
        const ins = db2.prepare('INSERT INTO task_context_repo (task_id, repo_id, branch) VALUES (?,?,?)');
        for (const l of items) {
          const id = ctx.repoId(l.repo);
          if (!id) { signaler(`projet en lecture seule « ${l.repo} », dépôt inconnu sur ce poste`); continue; }
          ins.run(parent.id, id, l.branch || '');
        }
      },
    }],
  },
  {
    table: 'task_target', famille: 'P', uidPropre: true, parent: 'task', liste: 'targets', fusion: 'parent',
    locales: ['session_key', 'session_backend', 'session_cwd', 'diff_path', 'output_path', 'followup_draft', 'followup_auto', 'followup_failed', 'recreate_branch', 'retarget_mr', 'espace_nom', 'base_behind', 'base_behind_conflict', 'base_behind_at'],
    note: '`session_*` a déménagé dans `local_session` ; `diff_path` et `output_path` désignent '
      + 'des fichiers du clone local, que chaque poste refait lui-même',
  },
  { table: 'task_context_repo', famille: 'P', uidPropre: true, parent: 'task', liste: 'context_repos', fusion: 'parent' },
  {
    table: 'question', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'sessions/{uid}/question.json',
    fusion: 'last-writer',
    locales: ['md_path', 'session_key', 'session_backend', 'session_cwd', 'hidden', 'shared', 'followup_draft',
      'ask_questions', 'questions_json', 'chantier_selection_json'],
    note: 'une question libre et sa réponse — ni dépôt, ni dossier : rien à résoudre chez le voisin. '
      + 'PRIVÉE par défaut : « explique-moi ce code que je ne comprends pas » ne se publie pas.',
    partageable: (r) => Boolean(r.shared),
    commitMessage: (r) => `question ${String(r.label || r.prompt || '').replace(/\s+/g, ' ').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      flavour: 'ask',
      prompt: r.prompt,
      label: r.label || null,
      status: r.status,
      answer: r.md_path ? ctx.lireDisque(r.md_path) : null,
      last_error: ctx.masquer(r.last_error) || null,
      followup_auto: r.followup_auto ? 1 : 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
      finished_at: r.finished_at || null,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      shared: 1,                      // elle vient du dépôt : elle y est donc partagée
      prompt: doc.prompt || '',
      label: doc.label || null,
      status: doc.status || 'new',
      md_path: doc.answer ? ctx.ecrireDisque(`tasks/ask/${doc.uid}`, 'answer.md', doc.answer) : null,
      last_error: doc.last_error || null,
      followup_auto: doc.followup_auto ? 1 : 0,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      finished_at: doc.finished_at || null,
    }),
  },
  {
    table: 'local_task', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'sessions/{uid}/local.json',
    fusion: 'last-writer', locales: ['hidden', 'shared', 'followup_draft', 'cli_id', 'workspace_decisions_sent'],
    note: 'du codage hors dépôt : le dossier ne voyage pas, et la session ne part que si on l’a '
      + 'cochée — hors dépôt, c’est souvent un projet personnel',
    partageable: (r) => Boolean(r.shared),
    commitMessage: (r) => `local session ${String(r.label || r.prompt || '').replace(/\s+/g, ' ').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      flavour: 'local',
      prompt: r.prompt,
      label: r.label || null,
      status: r.status,
      ask_questions: r.ask_questions ? 1 : 0,
      plan_first: r.plan_first ? 1 : 0,
      commune: r.commune ? 1 : 0,
      branch: r.branch || null,
      commit_message: r.commit_message || null,
      auto_push: r.auto_push ? 1 : 0,
      create_mr: r.create_mr ? 1 : 0,
      converge_after: r.converge_after ? 1 : 0,
      cli_name: r.cli_name || null,
      origine: r.origine === 'assistant' ? 'assistant' : null,
      knowledge_agent: r.knowledge_agent_uid || null,
      last_error: ctx.masquer(r.last_error) || null,
      followup_auto: r.followup_auto ? 1 : 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
      finished_at: r.finished_at || null,
      /* LE DOSSIER NE VOYAGE PAS, SON NOM SI. `dir_hash` permet à un autre poste de RATTACHER
         son propre dossier au même objet ; `dir_label` et `owner` font que sa carte dit quelque
         chose plutôt que d'afficher une ligne vide. */
      dirs: ctx.enfants('local_task_dir', 'task_id', r.id).map((d) => ({
        uid: d.uid, dir_hash: d.dir_hash, dir_label: d.dir_label, owner: d.owner || null,
        status: d.status, last_error: ctx.masquer(d.last_error) || null,
        questions_json: d.questions_json || null, updated_at: d.updated_at,
      })),
    }),
    fromFile: (doc) => ({
      uid: doc.uid,
      shared: 1,                      // elle vient du dépôt : elle y est donc partagée
      prompt: doc.prompt || '',
      label: doc.label || null,
      status: doc.status || 'new',
      ask_questions: doc.ask_questions ? 1 : 0,
      plan_first: doc.plan_first ? 1 : 0,
      commune: doc.commune ? 1 : 0,
      branch: doc.branch || null,
      commit_message: doc.commit_message || null,
      auto_push: doc.auto_push ? 1 : 0,
      create_mr: doc.create_mr ? 1 : 0,
      converge_after: doc.converge_after ? 1 : 0,
      cli_name: doc.cli_name || null,
      origine: doc.origine === 'assistant' ? 'assistant' : null,
      knowledge_agent_uid: typeof doc.knowledge_agent === 'string' && doc.knowledge_agent ? doc.knowledge_agent : null,
      last_error: doc.last_error || null,
      followup_auto: doc.followup_auto ? 1 : 0,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
      finished_at: doc.finished_at || null,
    }),
    listes: [{
      table: 'local_task_dir',
      liste: 'dirs',
      colonneParent: 'task_id',
      fromItem: (item, ctx, lt) => (item && item.uid ? {
        uid: item.uid, task_id: lt.id, path: '', dir_hash: item.dir_hash,
        dir_label: item.dir_label || null, owner: item.owner || null,
        status: item.status || 'new', last_error: item.last_error || null,
        questions_json: item.questions_json || null, updated_at: item.updated_at,
      } : null),
    }],
  },
  {
    table: 'local_task_dir', famille: 'P', uidPropre: true, parent: 'local_task', liste: 'dirs', fusion: 'parent',
    locales: ['path', 'session_key', 'session_backend', 'session_cwd', 'output_path',
      'branch', 'base_branch', 'commit_sha', 'repo_id', 'mr_iid', 'mr_url', 'mr_merged', 'git_note', 'git_status', 'followup_failed', 'followup_draft', 'followup_auto', 'espace_nom',
      'branche_session', 'start_sha', 'replay_sha'],
    note: '`path` est vidé et gelé : le chemin vit dans `local_dir_map`, sur le poste qui le '
      + 'connaît. La ligne porte `dir_hash`, `dir_label` et `owner`, qui eux voyagent — chez le '
      + 'voisin la session se relit avec son libellé, et « Relancer » est refusé plutôt que de '
      + 'faire travailler l’agent dans un homonyme.',
  },
  {
    table: 'agent_pass', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'sessions/{session}/pass-{uid}.md',
    /* `cost_usd` EST LOCAL. La dépense est déjà opt-in par un total quotidien (`usage_share`) :
       laisser le coût de chaque passe voyager, c'était donner par session ce que la case refuse
       de donner par jour. */
    fusion: 'append-only', locales: ['output_path', 'diff_path', 'n', 'cost_usd'],
    /* LE DÉPÔT N'EST MÊME PAS DANS CE FICHIER : une passe de codage suit le dépôt de SA session
       (`sessions/{session}/session.json`), relu par `depotDuFichier` via `{ parent }`. Une passe
       hors dépôt, de question libre ou de review n'a rien à juger ici : `undefined`, comme avant. */
    porteeRepo: (doc) => (doc.scope === 'task' && doc.session ? { parent: `sessions/${doc.session}/session.json` } : undefined),
    /* UNE PASSE SUIT SA SESSION. Elle n'a pas de case à elle : publier le retour de l'agent sans
       la demande qui l'a produit n'aurait pas de sens, et une session « à moitié » partagée non
       plus. Les passes de review (`scope === 'review'`, une question posée sur un rapport) ne se
       partagent JAMAIS : le rapport est le produit d'équipe, pas la question qu'on lui pose ni sa
       réponse — voir `sessionPartagee`. */
    partageable: (r, ctx) => ctx.sessionPartagee(r.scope, r.task_id),
    fichiers: ['pass-{uid}.json (demande, genre, coût)'],
    note: '`favori`, `titre` et `approved_at` (le plan approuvé) sont PARTAGÉS — ranger une passe utile sert à toute l’équipe ; `n` est dérivé. '
      + 'AJOUT SEUL : le fichier est nommé par un ULID, deux postes ne touchent jamais le même.',
    commitMessage: (r) => `pass ${r.kind} #${r.n}`,
    corps: 'content',
    toFile: (r, ctx) => ({
      uid: r.uid,
      session: ctx.sessionUid(r.scope, r.task_id),
      scope: r.scope,
      /* L'unité (projet ou dossier) par son uid : son id entier ne veut rien dire ailleurs.
         `0` marque les scopes qui n'ont pas d'unité — une question, une review. */
      unit: r.unit_id
        ? (r.scope === 'task' ? ctx.uid('task_target', r.unit_id) : ctx.uid('local_task_dir', r.unit_id))
        : null,
      kind: r.kind,
      prompt: r.prompt,
      /* CE QUE L'AGENT A RÉPONDU — le contenu du `.md`. C'est ce qu'on relit trois semaines
         plus tard pour comprendre ce qui a été demandé et ce qui a été fait. */
      content: r.output_path ? ctx.lireDisque(r.output_path) : '',
      favori: r.favori ? 1 : 0,
      titre: r.titre || null,
      approved_at: r.approved_at || null,

      base_sha: r.base_sha || null,
      head_sha: r.head_sha || null,
      created_at: r.created_at,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      scope: doc.scope,
      task_id: ctx.sessionId(doc.scope, doc.session),
      unit_id: doc.unit
        ? (doc.scope === 'task' ? ctx.id('task_target', doc.unit) : ctx.id('local_task_dir', doc.unit)) || 0
        : 0,
      n: ctx.sequence(),               // provisoire ; renumérotée dans l'ordre des uid
      kind: doc.kind,
      prompt: doc.prompt || '',
      output_path: ctx.ecrireDisque(`tasks/passes/${doc.session || 'orphelines'}`, `pass-${doc.uid}.md`, doc.content || ''),
      favori: doc.favori ? 1 : 0,
      titre: doc.titre || null,
      approved_at: doc.approved_at || null,

      base_sha: doc.base_sha || null,
      head_sha: doc.head_sha || null,
      created_at: doc.created_at,
    }),
    referencesDifferees: ['task_id'],
    refSource: { task_id: 'session' },
    apresHydratation: (db2) => {
      /* `n` est un compteur PAR UNITÉ : local par nature. On renumérote dans l'ordre des uid —
         l'ordre de création, le même partout. Aucune contrainte d'unicité ici, donc une seule
         passe suffit. */
      const groupes = db2.prepare('SELECT DISTINCT scope, task_id, unit_id FROM agent_pass WHERE task_id IS NOT NULL').all();
      const maj = db2.prepare('UPDATE agent_pass SET n = ? WHERE id = ?');
      for (const g of groupes) {
        const lignes = db2.prepare(
          'SELECT id FROM agent_pass WHERE scope = ? AND task_id = ? AND unit_id = ? ORDER BY uid',
        ).all(g.scope, g.task_id, g.unit_id);
        lignes.forEach((l, i) => maj.run(i + 1, l.id));
      }
      /* ET LE POINTEUR DE LA CIBLE SUIT, comme celui de la review : `output_path` désigne la
         passe la plus récente — un fichier du disque local, donc recalculé ici. Sans lui, une
         session dont les passes arrivent dans un autre commit que la session elle-même
         afficherait « aucun retour » alors que le texte est là. */
      const majCible = db2.prepare('UPDATE task_target SET output_path = ? WHERE id = ?');
      for (const c of db2.prepare("SELECT DISTINCT unit_id FROM agent_pass WHERE scope = 'task' AND unit_id > 0").all()) {
        const derniere = db2.prepare(
          "SELECT output_path FROM agent_pass WHERE scope = 'task' AND unit_id = ? ORDER BY uid DESC LIMIT 1",
        ).get(c.unit_id);
        if (derniere && derniere.output_path) majCible.run(derniere.output_path, c.unit_id);
      }
    },
  },
  {
    table: 'piece_jointe', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'sessions/{session}/attachments/{uid}.json',
    /* Même garde que `verification`, même raison de ne pas utiliser `corps` (voir sa note) :
       un uid déjà vu ne doit pas revenir avec un AUTRE fichier binaire (`file`) sans que rien
       ne le remarque. */
    fusion: 'append-only', verdictImmuable: ['name', 'mime', 'file'], locales: ['path'],
    /* Comme les passes : la capture suit sa session. Une image collée montre volontiers autre
       chose que ce qu'on croit — un autre onglet, une fenêtre voisine. */
    partageable: (r, ctx) => ctx.sessionPartagee(r.scope, r.owner_id),
    /* COMME `agent_pass` : le dépôt est celui de la session, pas celui de la pièce jointe. */
    porteeRepo: (doc) => (doc.scope === 'task' && doc.session ? { parent: `sessions/${doc.session}/session.json` } : undefined),
    fichiers: ['sessions/{session}/attachments/{uid}.{ext}'],
    note: 'la capture ou le document joint à une demande : le binaire part tel quel, jamais en base64',
    commitMessage: (r) => `attachment ${String(r.name || '').slice(0, 40)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      session: ctx.sessionUid(r.scope, r.owner_id),
      scope: r.scope,
      name: r.name,
      mime: r.mime || null,
      file: `${r.uid}${extensionDe(r.path)}`,
      followup: r.followup ? 1 : 0,
      created_at: r.created_at,
    }),
    fromFile: (doc, ctx) => {
      const local = ctx.copierDepuisDepot(
        doc.file ? `sessions/${doc.session}/attachments/${doc.file}` : null,
        `tasks/pieces/${doc.session || 'orphelines'}`,
        `${doc.uid}${extensionDe(doc.file)}`,
      );
      return local ? {
        uid: doc.uid,
        scope: doc.scope,
        owner_id: ctx.sessionId(doc.scope, doc.session) || 0,
        path: local,
        name: doc.name,
        mime: doc.mime || null,
        followup: doc.followup ? 1 : 0,
        created_at: doc.created_at,
      } : null;
    },
    binaires: (r, ctx) => {
      const session = ctx.sessionUid(r.scope, r.owner_id);
      return session ? [{ chemin: `sessions/${session}/attachments/${r.uid}${extensionDe(r.path)}`, source: r.path }] : [];
    },
  },

  /* ── Notes, todos, liens, Jira ───────────────────────────────────────────────────────── */
  {
    table: 'note_page', famille: 'P', uidPropre: true, cle: 'slug', chemin: 'notes/{slug}.md', fusion: 'last-writer',
    fichiers: ['notes/{slug}.json (uid, parent, épinglage, clé d’agent, dates)', 'notes/{slug}/{uid}.png'],
    note: 'le corps du .md EST le contenu de la page ; PAGE PAR PAGE : `shared` décide, et vaut 0 par défaut',
    corps: 'content',
    /* LA SEULE TABLE QUI SE PARTAGE LIGNE PAR LIGNE. Ailleurs la famille suffit : une review,
       une règle, une carte du code sont des produits, et les produire pour soi seul n'aurait
       pas de sens. Une page de notes, si — c'est le brouillon de l'outil. On demande donc,
       page par page, et la réponse par défaut est non.
       `shared` ne part PAS dans le fichier : un fichier qui est là EST partagé, la colonne
       serait une seconde vérité, et un `shared: 0` dans le dépôt voudrait dire quoi ? */
    partageable: (r) => Boolean(r.shared),
    commitMessage: (r) => `note "${String(r.title || r.slug).slice(0, 50)}"`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      slug: r.slug,
      title: r.title,
      content: r.content || '',
      pinned: r.pinned ? 1 : 0,
      /* Le parent par son SLUG, jamais par son id : deux postes numérotent leurs pages
         différemment, et une sous-page rattachée au mauvais parent serait pire qu'orpheline. */
      parent: r.parent_id ? ctx.slug('note_page', r.parent_id) : null,
      // La clé posée par l'agent qui a écrit la sous-page : chez le collègue, son documentaliste la retrouve aussi.
      agent_key: r.agent_key || null,
      by_agent: r.by_agent ? 1 : 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
      /* Les captures vivent dans le fichier de LEUR PAGE : elles ne changent qu'avec elle, et un
         conflit sur une image est un conflit sur la page. Le binaire est copié à côté. */
      images: ctx.enfants('note_image', 'page_id', r.id).map((i) => ({
        uid: i.uid, file: `${r.slug}/${i.uid}${extensionDe(i.path)}`, created_at: i.created_at,
      })),
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      slug: doc.slug,
      title: doc.title,
      content: doc.content || '',
      pinned: doc.pinned ? 1 : 0,
      parent_id: doc.parent ? ctx.idParSlug('note_page', doc.parent) : null,
      agent_key: doc.agent_key || null,
      // Un fichier d'avant la colonne : la clé d'agent le dit encore pour une sous-page.
      by_agent: doc.by_agent || doc.agent_key ? 1 : 0,
      /* ELLE EST DANS LE DÉPÔT, DONC ELLE EST PARTAGÉE. Arriver avec `shared = 0` ferait
         retirer le fichier au premier écoulement : le poste qui reçoit effacerait chez tout le
         monde la page qu'on vient de lui envoyer. */
      shared: 1,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    }),
    binaires: (r, ctx) => ctx.enfants('note_image', 'page_id', r.id).map((i) => ({
      chemin: `notes/${r.slug}/${i.uid}${extensionDe(i.path)}`, source: i.path,
    })),
    /* Une sous-page peut arriver AVANT sa page parente : rien ne dit dans quel ordre git rend
       ses fichiers. On pose la ligne sans parent, et on repasse en fin de hydratation. */
    referencesDifferees: ['parent_id'],
    refSource: { parent_id: 'parent' },
    listes: [{
      table: 'note_image',
      liste: 'images',
      colonneParent: 'page_id',
      fromItem: (item, ctx, page) => {
        if (!item || !item.uid) return null;
        /* Le binaire sort du dépôt vers `data/notes/<id>/`, d'où l'application le sert. Absent
           — un dépôt cloné sans LFS, par exemple —, la ligne n'est pas créée : une vignette
           cassée apprendrait à se méfier de tout ce qu'on voit. */
        const local = ctx.copierDepuisDepot(
          item.file ? `notes/${item.file}` : null,
          `notes/${page.id}`,
          `${item.uid}${extensionDe(item.file)}`,
        );
        return local ? { uid: item.uid, page_id: page.id, path: local, created_at: item.created_at } : null;
      },
    }],
  },
  {
    table: 'note_image', famille: 'P', uidPropre: true, parent: 'note_page', liste: 'images', fusion: 'parent',
    locales: ['path'], fichiers: ['notes/{slug}/{uid}.png'],
    note: '`path` est le fichier SUR CE POSTE ; le dépôt porte le binaire sous le dossier de la page',
  },
  {
    table: 'todo', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'todos/{uid}.json', fusion: 'last-writer',
    /* UN RAPPEL EST PERSONNEL. `reminded_at` dit « cette machine a affiché la notification » :
       partagé, il éteindrait le rappel du collègue qui, lui, ne l'a jamais vu. La todo se
       partage ; le fait d'avoir été prévenu, non. */
    locales: ['reminded_at', 'shared'],
    /* PERSONNELLE PAR DÉFAUT, et JAMAIS pour une todo automatique : celles-là naissent de
       sources locales — la veille Jira, la question posée par un agent au milieu d'une session —
       et les partager remplissait la liste de tout le monde. Une todo d'équipe existe (« relire
       le lot X avant vendredi ») : c'est la case, pas le défaut. */
    partageable: (r) => Boolean(r.shared) && !r.auto_kind,
    commitMessage: (r) => `todo ${r.status === 'done' ? 'done' : (r.archived_at ? 'archived' : 'set')}: ${String(r.title || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      title: r.title,
      priority: r.priority,
      status: r.status,
      note: r.note || null,
      /* CE À QUOI LA TODO EST ACCROCHÉE. La référence est un id entier pour trois des sept
         genres — et un id entier ne survit pas au partage. On le traduit en désignation
         (`gitlab/acme/web!218`) ; à la relecture, une désignation que ce poste ne connaît pas
         fait perdre le LIEN, jamais la todo. Mieux vaut un bouton en moins qu'un bouton qui
         mène à la mauvaise merge request. */
      link_kind: r.link_kind || null,
      link_ref: refSortante(r.link_kind, r.link_ref, ctx),
      auto_kind: r.auto_kind || null,
      auto_ref: r.auto_ref || null,
      due_at: r.due_at,
      done_at: r.done_at,
      archived_at: r.archived_at,
      position: r.position,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
    fromFile: (doc, ctx) => {
      const ref = refEntrante(doc.link_kind, doc.link_ref, ctx);
      return {
        uid: doc.uid,
        shared: 1,                    // elle vient du dépôt : elle y est donc partagée
        title: doc.title,
        priority: doc.priority,
        status: doc.status,
        note: doc.note || null,
        link_kind: ref === null ? null : doc.link_kind || null,
        link_ref: ref,
        auto_kind: doc.auto_kind || null,
        auto_ref: doc.auto_ref || null,
        due_at: doc.due_at || null,
        done_at: doc.done_at || null,
        archived_at: doc.archived_at || null,
        position: doc.position || 0,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
      };
    },
  },
  /* LA VEILLE JIRA RESTE À SOI. Surveiller un ticket, c'est décider que SON travail en dépend :
     le motif écrit à côté (« attendre la validation du PO avant de merger ») parle à celui qui
     l'a écrit, et la todo créée au changement d'état atterrit dans SA liste. Partagée, la veille
     d'un collègue remplissait la liste de tout le monde. Comme Docker, Git et Liens :
     ça décrit une façon de travailler, pas un produit. */
  { table: 'jira_watch', famille: 'L', note: 'les tickets que CE poste surveille' },
  { table: 'jira_merge_comment', famille: 'L', note: 'l’id du commentaire « mergée » posé sur un ticket par CE poste, réécrit à chaque fusion suivante' },

  /* ── Précision technique d'un ticket Jira (spec) ───────────────────────────────────────── */
  {
    /* UNE SPEC PAR TICKET (`UNIQUE(ticket_key)`) : c'est la clé du ticket qui fait l'identité.
       Deux postes qui précisent le même ticket précisent le même objet — et le commentaire
       Jira posté par l'un est celui que l'autre mettra à jour. */
    table: 'ticket_spec', famille: 'P', uidPropre: true, cle: 'uid', cleNaturelle: ['ticket_key'],
    chemin: 'specs/{ticket_key}.json', fusion: 'last-writer',
    locales: ['batch_id', 'last_error', 'pending_instruction', 'hidden_at'],
    ligneDuChemin: (db, v) => db.prepare('SELECT ticket_spec.rowid AS r, ticket_spec.* FROM ticket_spec WHERE ticket_key = ?').get(v.ticket_key),
    note: 'la précision technique d’un ticket : ce qu’une équipe se dit sur le ticket, d’où le partage ; '
      + 'le lot d’epic et la dernière erreur sont des commodités de poste',
    commitMessage: (r) => `spec ${r.ticket_key}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      ticket_key: r.ticket_key,
      epic_key: r.epic_key || null,
      task: r.task_id ? ctx.uid('task', r.task_id) : null,
      // Les dépôts par leur clé naturelle : un id entier ne désigne rien chez le voisin.
      repos: (() => { try { return JSON.parse(r.repo_ids_json || '[]').map((id) => ctx.repoRef(id)).filter(Boolean); } catch { return []; } })(),
      // La branche lue pour chaque dépôt, par la même référence naturelle (un id entier ne désigne rien chez le voisin).
      branches: (() => { try { const b = JSON.parse(r.branches_json || '{}') || {}; return Object.entries(b).map(([id, branch]) => ({ repo: ctx.repoRef(Number(id)), branch })).filter((x) => x.repo && x.branch); } catch { return []; } })(),
      complement: r.complement || '',
      confluence: (() => { try { return JSON.parse(r.confluence_json || '[]'); } catch { return []; } })(),
      detail: r.detail || 'synthese',
      include_epic: r.include_epic ? 1 : 0,
      ask_questions: r.ask_questions ? 1 : 0,
      ticket_snapshot: r.ticket_snapshot || null,
      status: r.status || 'new',
      stale: r.stale ? 1 : 0,
      nonce: r.nonce || null,
      comment_id: r.comment_id || null,
      posted_version: r.posted_version == null ? null : r.posted_version,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      ticket_key: doc.ticket_key,
      epic_key: doc.epic_key || null,
      task_id: doc.task ? ctx.id('task', doc.task) : null,
      repo_ids_json: JSON.stringify((doc.repos || []).map((ref) => ctx.repoId(ref)).filter(Boolean)),
      branches_json: JSON.stringify(Object.fromEntries((doc.branches || []).map((x) => [ctx.repoId(x.repo), x.branch]).filter(([id, b]) => id && b))),
      complement: doc.complement || '',
      confluence_json: JSON.stringify(Array.isArray(doc.confluence) ? doc.confluence : []),
      detail: doc.detail || 'synthese',
      include_epic: doc.include_epic ? 1 : 0,
      ask_questions: doc.ask_questions ? 1 : 0,
      ticket_snapshot: doc.ticket_snapshot || null,
      status: doc.status || 'new',
      stale: doc.stale ? 1 : 0,
      nonce: doc.nonce || null,
      comment_id: doc.comment_id || null,
      posted_version: doc.posted_version == null ? null : doc.posted_version,
      created_at: doc.created_at,
      updated_at: doc.updated_at,
    }),
    referencesDifferees: ['task_id'],
    refSource: { task_id: 'task' },
  },
  {
    table: 'ticket_spec_version', famille: 'P', uidPropre: true, cle: 'uid',
    chemin: 'specs/{ticket_key}/{uid}.md', fusion: 'append-only',
    locales: ['md_path', 'version'],
    fichiers: ['{uid}.md', '{uid}.json (origine, instruction)'],
    note: '`version` est DÉRIVÉE : renumérotée dans l’ordre des uid à l’hydratation. AJOUT SEUL — '
      + 'deux postes qui relancent la même spec donnent v2 et v3, jamais deux v2.',
    commitMessage: (r) => `spec ${r.ticket_key} v${r.version}`,
    corps: 'content',
    toFile: (r, ctx) => ({
      uid: r.uid,
      ticket_key: r.ticket_key,
      spec: r.spec_id ? ctx.uid('ticket_spec', r.spec_id) : null,
      content: ctx.lireDisque(r.md_path),
      origin: r.origin,
      instruction: r.instruction || null,
      ready_score: r.ready_score == null ? null : r.ready_score,
      created_at: r.created_at,
    }),
    fromFile: (doc, ctx) => ({
      uid: doc.uid,
      ticket_key: doc.ticket_key,
      spec_id: doc.spec ? ctx.id('ticket_spec', doc.spec) : null,
      version: ctx.sequence(),        // provisoire ; renumérotée dans l'ordre des uid
      md_path: ctx.ecrireDisque(`specs/${String(doc.ticket_key || 'inconnu')}`, `spec-${doc.uid}.md`, doc.content || ''),
      origin: doc.origin || 'ai',
      instruction: doc.instruction || null,
      ready_score: doc.ready_score == null ? null : doc.ready_score,
      created_at: doc.created_at,
    }),
    referencesDifferees: ['spec_id'],
    refSource: { spec_id: 'ticket_spec' },
    apresHydratation: (db2) => {
      // `version` est un compteur PAR SPEC, local par nature : renuméroté dans l'ordre des uid.
      for (const s of db2.prepare('SELECT DISTINCT spec_id FROM ticket_spec_version WHERE spec_id IS NOT NULL').all()) {
        const lignes = db2.prepare('SELECT id, version FROM ticket_spec_version WHERE spec_id = ? ORDER BY uid').all(s.spec_id);
        const maj = db2.prepare('UPDATE ticket_spec_version SET version = ? WHERE id = ?');
        // Seules les lignes dont le numéro diffère sont écrites : une synchro ne réécrit pas tout le volume.
        lignes.forEach((l, i) => { if (l.version !== i + 1) maj.run(i + 1, l.id); });
      }
    },
  },
  { table: 'ticket_spec_batch', famille: 'L', note: 'un lot d’epic lancé depuis CE poste — les specs, elles, voyagent une par une' },

  /* ── Lots, environnements, services ──────────────────────────────────────────────────── */
  {
    table: 'lot', famille: 'P', uidPropre: true, cle: 'uid', chemin: 'lots/{uid}.json', fusion: 'last-writer',
    note: 'des merge requests qui ne valent qu’ENSEMBLE — exactement le genre de chose qu’on se dit à plusieurs',
    commitMessage: (r) => `lot ${String(r.name || '').slice(0, 50)}`,
    toFile: (r, ctx) => ({
      uid: r.uid,
      name: r.name,
      kind: r.kind,
      created_at: r.created_at,
      /* Les membres sont désignés par ce qu'ils SONT : une merge request par sa clé naturelle,
         un dépôt par la sienne. Un id entier désignerait autre chose chez le voisin. */
      members: ctx.enfants('lot_member', 'lot_id', r.id).map((m) => ({
        kind: m.kind,
        ref: m.kind === 'mr' ? ctx.mrRef(m.ref_id) : (m.kind === 'repo' ? ctx.repoRef(m.ref_id) : String(m.ref_id)),
      })).filter((m) => m.ref),
    }),
    fromFile: (doc) => ({
      uid: doc.uid, name: doc.name, kind: doc.kind, created_at: doc.created_at,
    }),
    listes: [{
      table: 'lot_member',
      liste: 'members',
      colonneParent: 'lot_id',
      remplace: (db2, parent, items, ctx, signaler) => {
        db2.prepare('DELETE FROM lot_member WHERE lot_id = ?').run(parent.id);
        const ins = db2.prepare('INSERT INTO lot_member (lot_id, kind, ref_id) VALUES (?,?,?)');
        for (const m of items) {
          const id = m.kind === 'mr' ? ctx.mrId(m.ref) : (m.kind === 'repo' ? ctx.repoId(m.ref) : Number(m.ref));
          if (!id) { signaler(`membre de lot « ${m.ref} » inconnu sur ce poste`); continue; }
          ins.run(parent.id, m.kind, id);
        }
      },
    }],
  },
  { table: 'lot_member', famille: 'P', uidPropre: false /* pas de clé primaire propre : (lot, genre, référence) la décrit entièrement */, parent: 'lot', liste: 'members', fusion: 'parent' },

  /* ── Git (et Docker, devenu plugin : ses sauvegardes sont `plugin_docker_backup`, classées L par lui) : des onglets qui décrivent CE POSTE ───────────────────────────────── */
  /* La palette de commandes git, le journal des refs créées ou supprimées, les conteneurs
     sauvegardés : ce sont des gestes d'outillage, faits depuis une machine, sur des clones et
     des démons qui n'existent que là. Les partager imposerait à chacun la palette du voisin et
     ferait voyager un journal d'actions que personne d'autre ne peut ni rejouer ni défaire.
     Comme l'onglet Liens : ça reste à soi. */
  /* ── Plugins ─────────────────────────────────────────────────────────────────────────── */
  /* L'ÉTAT, LES RÉGLAGES ET LES SECRETS DES PLUGINS SONT DE POSTE. Un plugin activé ici ne l'est
     pas forcément chez le voisin, ses réglages portent des adresses et des jetons, et ses
     migrations ont été jouées sur CETTE base. Les tables d'un plugin (`plugin_<nom>_*`) sont
     créées par lui, hors de ce schéma ; leur classement est déclaré par `ctx.db.classify`
     (L ou C en V1 : rien d'un plugin ne part dans le dépôt d'équipe). */
  { table: 'plugin_state', famille: 'L', note: 'quel plugin est activé sur CE poste, sa version, son erreur' },
  { table: 'plugin_setting', famille: 'L', note: 'les réglages des plugins de CE poste' },
  { table: 'plugin_secret', famille: 'L', note: 'les secrets des plugins de CE poste' },
  { table: 'coffre', famille: 'L', note: 'les jetons chiffrés par le mot de passe maître de CE poste (Réglages → Sécurité)' },
  { table: 'jira_plan', famille: 'L', note: 'le plan d’un lot de tickets Jira (Jira → Plans) : de poste, par choix — ni ses entrées ni son prompt ne partent' },
  { table: 'jira_plan_version', famille: 'L', note: 'les versions d’un plan de tickets — suivent leur plan, de poste' },
  { table: 'jira_plan_item', famille: 'L', note: 'l’état d’un point d’un plan de tickets (proposé, validé, traité) et ce qui en est figé — suit son plan, de poste' },
  { table: 'jira_plan_item_session', famille: 'L', note: 'les sessions lancées depuis un point d’un plan de tickets — de poste' },
  { table: 'jira_plan_item_result', famille: 'L', note: 'le résultat joint à la main à un point d’un plan de tickets — de poste' },
  { table: 'jira_plan_post', famille: 'L', note: 'les commentaires publiés par un plan de tickets, par ticket : l’id à mettre à jour au lieu d’en empiler un autre' },
  { table: 'recurrence', famille: 'L', note: 'les modèles de sessions récurrentes de CE poste : partagés, trois instances les lanceraient trois fois' },
  { table: 'plugin_migration', famille: 'L', note: 'les migrations de plugin jouées sur CETTE base' },
  { table: 'git_command', famille: 'L', uidPropre: true, note: 'la palette de commandes git de CE poste' },
  { table: 'git_op', famille: 'L', uidPropre: true, note: 'le journal des refs créées/supprimées depuis CE poste' },
  /* LE RATTRAPAGE D'UNE PÉRIODE RESTE À SOI. Une période est MON retour de congé, bornée par
     MES dates ; ses faits se recalculent depuis la forge et le clone ; et « vu » est personnel.
     Partagée, la période du voisin remplirait l'écran de tout le monde avec des lignes que lui
     seul a à vider. */
  { table: 'periode', famille: 'L', note: 'une fenêtre de dates rattrapée depuis CE poste' },
  { table: 'periode_item', famille: 'L', note: 'les lignes d’une période, et ce que CE poste a marqué vu' },
  { table: 'rule_trial', famille: 'L', note: 'le dernier essai à blanc d’une règle de review : il se refait d’un clic, la règle, elle, voyage' },
  { table: 'habitude_run', famille: 'L', note: 'la dernière recherche d’habitudes dans les constats : elle se refait d’un clic ; la règle qu’on en tire voyage' },
  { table: 'verif_plan', famille: 'L', note: 'les préparations de vérification (Git → Vérificateur) : personnelles, elles restent sur CE poste' },
  { table: 'verif_plan_run', famille: 'L', note: 'les lancements d’une préparation de CE poste ; les rapports de vérification, eux, voyagent' },
  { table: 'verif_chaine', famille: 'L', note: 'l’avancement de la chaîne de validation d’une session sur CE poste — c’est lui qui lance ses vérifications' },
  {
    table: 'pipeline', famille: 'P', cle: 'uid', chemin: 'pipelines/{uid}.json', fusion: 'last-writer',
    /* PIPELINE PAR PIPELINE, comme une page de notes : on dessine d'abord pour soi, la case « Partager avec
       l'équipe » de l'éditeur décide. Partagé, tout le monde le modifie ; « modifié ailleurs » protège
       l'enregistrement, et chacun garde son historique de versions.
       LE DESSIN SEUL VOYAGE. Le document est déjà portable : un dépôt s'y écrit `forge:projet`, un
       vérificateur et un profil par leur nom (`jobs/pipeline/depots.js`). Ne partent pas :
       `enabled` — un déclencheur armé partagé partirait sur chaque poste de l'équipe, il arrive donc
       DÉSARMÉ et chacun l'arme chez lui —, `trigger_json` (l'état du déclencheur sur CE poste : depuis
       quand, quelles têtes déjà vues) et `shared` (un fichier présent EST partagé). Un pipeline livré
       ne part jamais : chaque poste a le sien. */
    locales: ['enabled', 'trigger_json', 'shared'],
    note: 'le dessin d’un pipeline coché « partager » ; ses lancements restent sur le poste qui les fait',
    partageable: (r) => Boolean(r.shared) && !r.builtin,
    commitMessage: (r) => `pipeline "${String(r.name || '').slice(0, 50)}"`,
    toFile: (r) => {
      let definition = {};
      try { definition = JSON.parse(r.definition_json || '{}'); } catch { definition = {}; }
      return {
        uid: r.uid,
        name: r.name,
        definition,
        version: r.version,
        draft: r.draft ? 1 : 0,
        created_at: r.created_at,
        updated_at: r.updated_at,
      };
    },
    fromFile: (doc, ctx) => {
      if (!doc || !doc.uid || !doc.definition) return null;
      /* `pipeline.name` est UNIQUE : un pipeline de ce poste porte peut-être déjà ce nom. Le reçu prend
         alors le suffixe « (équipe) » plutôt que de faire échouer toute l'hydratation. */
      let name = String(doc.name || doc.uid);
      if (ctx.nomPris('pipeline', 'name', name, doc.uid)) {
        const base = `${name} (équipe)`;
        name = base;
        for (let i = 2; ctx.nomPris('pipeline', 'name', name, doc.uid); i += 1) name = `${base} ${i}`;
      }
      return {
        uid: doc.uid,
        name,
        definition_json: JSON.stringify(doc.definition),
        version: Number(doc.version) || 1,
        draft: doc.draft ? 1 : 0,
        // DANS LE DÉPÔT, DONC PARTAGÉ — sinon le poste qui reçoit retirerait le fichier au premier écoulement.
        shared: 1,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
      };
    },
  },
  /* ── Les chantiers (`workspace.md`) ────────────────────────────────────────────────────────
     CHANTIER PAR CHANTIER, comme un pipeline : on le monte d'abord pour soi, « Partager avec l'équipe »
     le pose dans le dépôt ; « Ne plus partager » l'en retire, décisions comprises. Critères et
     rattachements voyagent DANS le document, déjà par clé naturelle (`forge/projet`, `forge/projet!iid`,
     uid) : rien à traduire à l'aller ni au retour. `shared` ne sort pas : un fichier présent EST partagé. */
  {
    table: 'workspace', famille: 'P', cle: 'uid', chemin: 'workspaces/{uid}.json', fusion: 'last-writer',
    locales: ['shared'],
    partageable: (r) => Boolean(r.shared),
    note: 'un chantier coché « partager » : un objectif d’équipe, ses critères et ses rattachements ; sa composition se calcule à la lecture',
    commitMessage: (r) => `chantier "${String(r.name || '').slice(0, 50)}"`,
    toFile: (r) => {
      const lire = (j, d) => { try { return JSON.parse(j || ''); } catch { return d; } };
      return {
        uid: r.uid, name: r.name, goal: r.goal || '', status: r.status, owner: r.owner || null,
        criteria: lire(r.criteria_json, {}), links: lire(r.links_json, []), accepted: lire(r.accepted_json, []),
        confluence: lire(r.confluence_json, []), agent: r.agent_uid || null,
        created_at: r.created_at, updated_at: r.updated_at, closed_at: r.closed_at || null,
      };
    },
    fromFile: (doc, ctx) => {
      if (!doc || !doc.uid) return null;
      /* `workspace.name` est UNIQUE : un chantier de ce poste porte peut-être déjà ce nom. Le reçu prend le
         suffixe « (équipe) », comme un pipeline, plutôt que de faire échouer toute l'hydratation. */
      let name = String(doc.name || doc.uid);
      if (ctx.nomPris('workspace', 'name', name, doc.uid)) {
        const base = `${name} (équipe)`;
        name = base;
        for (let i = 2; ctx.nomPris('workspace', 'name', name, doc.uid); i += 1) name = `${base} ${i}`;
      }
      return {
        uid: doc.uid, name, goal: doc.goal || '',
        status: ['actif', 'termine', 'archive'].includes(doc.status) ? doc.status : 'actif',
        owner: doc.owner || null,
        criteria_json: JSON.stringify(doc.criteria && typeof doc.criteria === 'object' ? doc.criteria : {}),
        links_json: JSON.stringify(Array.isArray(doc.links) ? doc.links : []),
        accepted_json: JSON.stringify(Array.isArray(doc.accepted) ? doc.accepted : []),
        confluence_json: JSON.stringify(Array.isArray(doc.confluence) ? doc.confluence : []),
        // L'agent de domaine par son uid : absent de ce poste, la page le dit, rien ne casse.
        agent_uid: typeof doc.agent === 'string' && doc.agent ? doc.agent : null,
        created_at: doc.created_at, updated_at: doc.updated_at || doc.created_at, closed_at: doc.closed_at || null,
        // DANS LE DÉPÔT, DONC PARTAGÉ — sinon le poste qui reçoit retirerait le fichier au premier écoulement.
        shared: 1,
      };
    },
  },
  {
    table: 'workspace_decision', famille: 'P', cle: 'uid', chemin: 'workspace-decisions/{uid}.json', fusion: 'last-writer',
    /* Une décision suit son chantier ; PROPOSÉE par une session, elle n'a pas encore été lue par un humain :
       elle ne part pas. */
    partageable: (r, ctx) => r.status !== 'proposee' && ctx.chantierPartage(r.workspace_uid),
    note: 'le journal des décisions d’un chantier partagé, décision par décision ; une proposition d’agent pas encore acceptée reste sur le poste',
    commitMessage: (r) => `décision "${String(r.title || '').slice(0, 50)}"`,
    toFile: (r) => {
      let scope = null;
      try { scope = r.scope_repos_json ? JSON.parse(r.scope_repos_json) : null; } catch { scope = null; }
      return {
        uid: r.uid, workspace: r.workspace_uid, title: r.title, body: r.body || '', status: r.status,
        replaced_by: r.replaced_by || null, scope_repos: scope, source: r.source, source_ref: r.source_ref || null,
        pinned: !!r.pinned, confirmed_at: r.confirmed_at || null,
        scope_fingerprint: r.scope_fingerprint || null, scope_file: r.scope_file || null,
        author: r.author || null, created_at: r.created_at, updated_at: r.updated_at,
      };
    },
    fromFile: (doc) => {
      if (!doc || !doc.uid || !doc.workspace || !doc.title) return null;
      return {
        uid: doc.uid, workspace_uid: doc.workspace, title: String(doc.title), body: doc.body || '',
        status: ['active', 'remplacee', 'abandonnee'].includes(doc.status) ? doc.status : 'active',
        replaced_by: doc.replaced_by || null,
        scope_repos_json: Array.isArray(doc.scope_repos) && doc.scope_repos.length ? JSON.stringify(doc.scope_repos) : null,
        source: ['manuelle', 'question', 'review', 'session'].includes(doc.source) ? doc.source : 'manuelle',
        source_ref: doc.source_ref || null, author: doc.author || null,
        pinned: doc.pinned ? 1 : 0, confirmed_at: doc.confirmed_at || null,
        scope_fingerprint: doc.scope_fingerprint || null, scope_file: doc.scope_file || null,
        created_at: doc.created_at, updated_at: doc.updated_at || doc.created_at,
      };
    },
  },
  {
    table: 'workspace_file', famille: 'P', cle: 'uid', chemin: 'workspace-files/{workspace}/{uid}.json', fusion: 'last-writer',
    /* UN FICHIER DE CHANTIER A SA PROPRE CASE, et elle ne suffit pas : il ne part que si son chantier est partagé
       lui aussi — un document sans le chantier qui l'explique n'aurait pas de page où s'afficher. `path` est le
       binaire SUR CE POSTE ; `shared` ne sort pas : un fichier présent EST partagé. */
    locales: ['path', 'shared'],
    partageable: (r, ctx) => Boolean(r.shared) && ctx.chantierPartage(r.workspace_uid),
    fichiers: ['workspace-files/{workspace}/{uid}.{ext}'],
    note: 'un document déposé dans un chantier et coché « partager » : le binaire part tel quel, à côté de sa fiche',
    commitMessage: (r) => `fichier de chantier ${String(r.name || '').slice(0, 40)}`,
    toFile: (r) => ({
      uid: r.uid, workspace: r.workspace_uid, name: r.name, mime: r.mime || null, size: r.size || 0,
      file: `${r.uid}${extensionDe(r.path)}`, added_by: r.added_by || null, created_at: r.created_at, updated_at: r.updated_at,
    }),
    fromFile: (doc, ctx) => {
      if (!doc || !doc.uid || !doc.workspace || !doc.name) return null;
      // Les deux identifiants deviennent des noms de dossier et de fichier sur ce poste : rien d'autre qu'un identifiant.
      if (![doc.uid, doc.workspace].every((x) => /^[0-9A-Za-z_-]{1,64}$/.test(String(x)))) return null;
      // `file` n'est pas un chemin : c'est le binaire de CETTE fiche, d'un type qu'un chantier accepte — rien d'autre.
      const ext = /^[0-9A-Za-z_-]{1,64}\.([a-z0-9]{1,5})$/.exec(String(doc.file || ''));
      if (!ext || doc.file !== `${doc.uid}.${ext[1]}` || !EXTENSIONS_FICHIER_CHANTIER.has(ext[1])) return null;
      const local = ctx.copierDepuisDepot(
        doc.file ? `workspace-files/${doc.workspace}/${doc.file}` : null,
        `chantiers/${doc.workspace}`,
        `${doc.uid}${extensionDe(doc.file)}`,
      );
      return local ? {
        uid: String(doc.uid), workspace_uid: String(doc.workspace), path: local, name: String(doc.name).slice(0, 200),
        mime: typeof doc.mime === 'string' ? doc.mime.slice(0, 120) : null, size: Number(doc.size) || 0,
        added_by: typeof doc.added_by === 'string' ? doc.added_by.slice(0, 120) : null,
        created_at: doc.created_at, updated_at: doc.updated_at || doc.created_at,
        shared: 1,   // dans le dépôt, donc partagé — comme son chantier
      } : null;
    },
    binaires: (r) => [{ chemin: `workspace-files/${r.workspace_uid}/${r.uid}${extensionDe(r.path)}`, source: r.path }],
  },
  {
    table: 'session_message', famille: 'P', cle: 'uid', chemin: 'sessions/{session}/fil/{uid}.json', fusion: 'last-writer',
    /* L'AUTEUR D'UN MESSAGE EST CELUI QUI A COMMITÉ SON FICHIER — celui que son CONTENU désigne. Un document posé
       ailleurs (`fil/X.json` disant `uid: Y`, ou la session d'à côté) donnerait une ligne dont le fichier attendu
       n'existe pas : sans auteur connu, elle se lisait « de moi », accord compris. Refusé à l'import. */
    cheminExact: true,
    /* Un message suit sa session, comme une passe : il ne part que si elle est partagée. */
    partageable: (r, ctx) => ctx.sessionPartageeParUid(r.session_uid),
    note: 'le fil de discussion d’une session d’équipe, un fichier par message : son auteur est celui qui l’a commité',
    commitMessage: (r) => `message ${r.kind}`,
    toFile: (r) => ({ uid: r.uid, session: r.session_uid, kind: r.kind, body: r.body || '', to: r.cible || null, step: r.etape || null, ...(r.ia ? { ai: true, question: r.question || null } : {}), created_at: r.created_at, updated_at: r.updated_at }),
    fromFile: (doc) => {
      if (!doc || !doc.uid || !doc.session || !doc.created_at) return null;
      const kind = ['message', 'accord', 'demande', 'prompt', 'reprise'].includes(doc.kind) ? doc.kind : 'message';
      // `ai` ne vaut que sur un MESSAGE : un agent ne donne l'accord de personne, et ne demande l'avis de personne.
      const ia = doc.ai === true && kind === 'message';
      return {
        uid: String(doc.uid), session_uid: String(doc.session),
        kind,
        body: typeof doc.body === 'string' ? doc.body.slice(0, 4000) : '',
        cible: typeof doc.to === 'string' ? doc.to.slice(0, 120) : null,
        etape: typeof doc.step === 'string' ? doc.step.slice(0, 40) : null,
        ia: ia ? 1 : 0,
        question: ia && typeof doc.question === 'string' ? doc.question.slice(0, 1000) : null,
        created_at: doc.created_at, updated_at: doc.updated_at || doc.created_at,
      };
    },
  },
  { table: 'workspace_local_dir', famille: 'L', note: 'les dépôts locaux qu’un chantier propose à la création d’une session : des dossiers de CE poste' },
  { table: 'workspace_ticket', famille: 'L', note: 'la photo des tickets d’epic d’un chantier, lue par CE poste — Jira se relit sur demande, jamais à l’affichage' },
  { table: 'pipeline_version', famille: 'L', note: 'les 20 derniers enregistrements d’un pipeline SUR CE POSTE ; un dessin reçu du dépôt y entre à la première lecture de l’historique (`donnees.versions`)' },
  { table: 'pipeline_run', famille: 'L', note: 'les lancements d’un pipeline : c’est CE poste qui les fait avancer' },
  { table: 'pipeline_run_node', famille: 'L', note: 'les passages d’un lancement sur CE poste ; les sessions, rapports et vérifications qu’ils créent, eux, suivent leur propre règle' },
  { table: 'pipeline_run_log', famille: 'L', note: 'le journal de pipeline d’un lancement, et celui d’un déclencheur, sur CE poste' },

  /* ── Réglages ────────────────────────────────────────────────────────────────────────── */
  /* `config` est la seule table dont CHAQUE colonne est classée nommément, et dont les deux
     listes doivent couvrir le schéma exactement (test unitaire). Ailleurs, une colonne nouvelle
     est partagée par défaut et c'est le bon défaut — une colonne nouvelle de `todo` est une
     donnée de todo. Ici le défaut serait catastrophique : cette table est un fourre-tout où
     voisinent des gabarits de prompt et six jetons d'API. */
  {
    table: 'config', famille: 'P', uidPropre: false /* une seule ligne, qui EST le fichier settings.json : elle n'a pas d'identité à porter */, cle: 'id', chemin: 'settings.json', fusion: 'last-writer',
    locales: ['id',
      // Secrets. Un secret commité dans git est définitif : l'historique est immuable, chaque
      // clone le garde, la forge le garde. Il ne suffit pas de les retirer, il faut révoquer.
      'access_token', 'github_token', 'jira_email', 'jira_token', 'confluence_token',
      // Propre au poste : où sont les clones, dans quelle langue on lit.
      'clone_path', 'language', 'git_commands_seeded',
      // L'adresse par laquelle CE poste rejoint l'équipe. Vide = mono-poste.
      'data_repo_url', 'data_repo_branch', 'data_sync_seconds', 'usage_share',
      /* DES HABITUDES, PAS DES POLITIQUES. Ouvrir le brief au lancement est une habitude
         d'écran ; la cadence à laquelle CE poste interroge la forge ou Jira le regarde lui
         (et la veille Jira est elle-même locale) ; fermer ses todos à la fusion suit la todo,
         devenue personnelle ; et les cases cochées d'office d'une nouvelle session sont une
         façon de travailler, pas une décision d'équipe. Imposer la sienne à tout le monde,
         c'est rendre l'outil désagréable pour cinq personnes afin d'en arranger une. */
      'brief_on_open', 'auto_refresh_minutes', 'jira_watch_minutes', 'todo_close_on_merge',
      'task_default_auto_push', 'task_default_ask_questions', 'task_default_notify_jira',
      'task_default_converge', 'task_default_plan_first',
      // L'épreuve du vérificateur : elle joue des commandes sur CE poste, c'est lui qui l'autorise.
      'probe_enabled', 'probe_max', 'probe_in_place_enabled',
      // Le rattrapage d'une période : une bannière et un filtre d'affichage, à soi.
      'periode_banner_days', 'periode_hide_bots',
      // Les bornes d'un agent : le budget se dépense sur CE poste, et une borne d'équipe se
      // relâcherait chez tout le monde d'un seul push.
      'agent_max_turns', 'agent_daily_budget_usd',
      'agent_write_mode', 'agent_write_allow', 'agent_sandbox_network_domains',
      'agent_sandbox_verified', 'agent_sandbox_tested_at', 'agent_sandbox_detail',
      'agent_read_unrestricted',
      // L'agent de CE poste : un chemin de binaire n'a de sens que sur la machine qui le porte.
      'agent_bin', 'agent_args', 'agent_timeout_ms', 'agent_backend', 'agent_mode', 'agent_env', 'agent_name', 'clone_blobless',
      // Les URL des registres publics (contrôle au registre) : un miroir ou un proxy d'entreprise ne se partage pas.
      'registry_urls',
      // La carte des entités : le binaire sem est installé (ou non) sur CETTE machine.
      'sem_enabled', 'sem_bin',
      // Les pipelines : la colonne que la politique recouvre, toujours « 1 » côté poste.
      'pipelines_enabled'],
    partagees: [
      // Où est la forge, Jira : une équipe en a UNE. Le jeton, lui, reste de poste.
      'gitlab_url', 'github_url', 'jira_url', 'confluence_url',
      // La précision technique d'un ticket : la ligne repère et les consignes se décident à plusieurs.
      'spec_marker', 'spec_team_instructions',
      // La place des décisions de chantier dans un prompt : les chantiers sont d'équipe, ce qu'en reçoivent les agents aussi.
      'workspace_prompt_budget',
      // Ce qu'on demande à l'IA. D'équipe, et c'est le point : deux reviews de la même MR
      // faites avec des consignes différentes ne sont pas comparables.
      'prompt_review', 'prompt_explain', 'prompt_fix', 'review_skill',
      // Colonne inerte (le gabarit de modification n'était lu nulle part, retiré des réglages) : classée pour la règle « toute colonne a une famille ».
      'prompt_modify',
      'ai_extra_instructions',
      // Politiques : ce qui part tout seul, à quelle cadence, jusqu'où, et ce qu'on garde.
      'auto_review_new', 'auto_rereview_stale', 'auto_post_review', 'auto_post_blocking_only',
      'auto_post_review_link',
      // Le gabarit du commentaire qui porte le lien : écrit une fois, posté par tout le monde.
      'review_link_template',
      // Le gabarit du commentaire posté sur le ticket Jira : une convention d'équipe, comme celui du lien de review.
      'jira_notify_template',
      // Prévenir Jira à la fusion : écrire sur le ticket est une politique d'équipe, et son gabarit une convention.
      'jira_notify_merge', 'jira_merge_template',
      /* L'EXÉCUTANT EST D'ÉQUIPE : c'est une décision collective (« c'est Claire qui fait
         tourner les reviews automatiques »), pas une préférence de poste. */
      'auto_runner',
      'review_auto_max', 'verif_auto_max', 'verif_auto_authors', 'agent_auto_max',
      // Le dépôt de tests de la chaîne de validation : une référence `forge/projet`, la même partout.
      'test_repo',
      /* `retention_days` RESTE D'ÉQUIPE, et c'est délibéré : une purge passe par le store, donc
         elle retire les fichiers du dépôt POUR TOUT LE MONDE. Une seule valeur évite qu'un poste
         réglé à sept jours efface l'historique des autres. */
      'retention_days', 'mr_retention_days', 'review_explain', 'review_check_findings', 'review_severity_notes', 'review_session_context', 'review_security', 'review_signature', 'review_signature_text', 'verify_jira_comment',
      'converge_threshold', 'converge_max_passes', 'stale_mr_days', 'jira_test_key',
      // Ce qu'on appelle « entré sans relecture » : la branche par défaut, et les protégées ou non.
      'periode_watch_protected',
      // Jira → Stats : ce qui compte comme « bug » et comme « US » — une convention d'équipe.
      'jira_stats_bug_types', 'jira_stats_us_types', 'jira_tech_marker',
      // Les croisements de MR : relever les fichiers, le plafond d'appels, croiser entre cibles — l'outil, pas la machine.
      'mr_files_enabled', 'mr_files_max', 'mr_files_cross_targets',
      // Les tests touchés : l'interrupteur, le seuil, et les motifs de test / neutres — un faux positif corrigé par l'un l'est pour tous.
      'tests_touched_enabled', 'tests_touched_min_code', 'test_patterns', 'neutral_patterns',
      // Les dépendances ajoutées : l'interrupteur et les motifs de manifestes — d'équipe aussi.
      'deps_enabled', 'manifest_patterns',
      // Les MR empilées : relever les commits des MR ouvertes — l'outil, pas la machine.
      'mr_commits_enabled',
      // Les retouches après merge : l'interrupteur, la fenêtre, le minimum de lignes, le plafond — le chiffre qui calibre le seuil est d'équipe.
      'fix_links_enabled', 'fix_window_days', 'fix_min_lines', 'fix_links_max',
      // Le contrôle au registre : l'interrupteur, le seuil « récent », le plafond par tour, les motifs de paquets privés — d'équipe ; les URL, elles, sont de poste.
      'registry_enabled', 'registry_recent_days', 'registry_max', 'private_patterns',
      // Les postes de l'équipe : quand un poste est dit silencieux — une lecture commune.
      'team_quiet_days'],
    commitMessage: () => 'settings',
    /* UNE SEULE LIGNE, UN SEUL FICHIER. On n'énumère pas les colonnes ici : c'est `partagees`
       qui fait foi, et la dupliquer serait la garantie qu'un jour les deux divergent — et que
       le jour où elles divergent, c'est un jeton qui passe du mauvais côté. */
    toFile: (r, ctx) => {
      const doc = { uid: 'settings' };
      for (const champ of ctx.champsPartages('config')) {
        if (r[champ] !== null && r[champ] !== undefined && r[champ] !== '') doc[champ] = r[champ];
      }
      return doc;
    },
    fromFile: (doc, ctx) => {
      const row = { id: 1 };
      for (const champ of ctx.champsPartages('config')) {
        row[champ] = doc[champ] === undefined ? null : doc[champ];
      }
      return row;
    },
  },

  /* ── Famille L : secret, ou propre à ce poste ────────────────────────────────────────── */
  /* L'onglet Liens est le plugin `links` : ses tables (`plugin_links_*`) sont classées L par lui, et il garde la décision de leur partage — celle de l'auteur, 14 septembre 2026 : ce sont des signets et des adresses de recette qui n'ont de sens que pour celui qui les a rangés ainsi. */
  { table: 'agent_cli', famille: 'L', note: 'les autres binaires d’agent de CE poste (chemins, secrets) ; le défaut est dans `local_config`' },
  {
    table: 'local_config', famille: 'L',
    note: 'les réglages de CE poste : les six jetons, le chemin des clones, la langue. '
      + 'Jumelle de `config`, dont elle reçoit les colonnes `locales` — qui y sont '
      + 'ensuite vidées et gelées, avec une assertion au démarrage.',
  },
  {
    table: 'local_state', famille: 'L',
    note: 'de l’état DÉRIVÉ propre à ce poste : quand cet agent planifié a tourné ICI, quand ce '
      + 'ticket Jira a été relu ICI et avec quelle erreur réseau. Effaçable sans rien perdre.',
  },
  {
    table: 'local_pref', famille: 'L',
    note: 'une PRÉFÉRENCE d’affichage propre à ce poste : une session rangée l’est chez soi. '
      + 'La supprimer, en revanche, la supprimerait pour tout le monde.',
  },
  {
    table: 'local_dir_map', famille: 'L',
    note: 'où se trouve, SUR CETTE MACHINE, le dossier qu’une session hors dépôt désigne. La '
      + 'ligne partagée ne porte que l’empreinte du chemin, son libellé et son propriétaire.',
  },
  {
    table: 'local_session', famille: 'L',
    note: 'le handle d’une session d’agent — il ne vaut que dans le `~/.claude` du poste qui l’a '
      + 'créé. Un handle venu d’un collègue ne désigne rien ici : le repli « session neuve avec '
      + 'le contexte réinjecté » devient simplement le cas normal entre deux postes.',
  },
  {
    table: 'store_sale', famille: 'L',
    note: 'les lignes partagées touchées et pas encore écrites dans le dépôt. Remplie par des '
      + 'déclencheurs, DANS la transaction de l’écriture : c’est ce qui rend l’ensemble sûr à la '
      + 'coupure — rien ne se perd, tout au plus se retarde.',
  },
  {
    table: 'store_menage', famille: 'L',
    note: 'les tables où quelque chose a été supprimé. Une suppression ne peut pas dire QUEL '
      + 'fichier retirer (le chemin se calcule en JavaScript) : on balaie, en comparant le '
      + 'dossier aux lignes restantes.',
  },
  { table: 'local_root', famille: 'L', note: 'les racines de clone de CE poste' },
  { table: 'brief_hidden', famille: 'L', note: 'ce que ce poste a écarté de son brief du matin' },
  { table: 'usage', famille: 'L', note: 'la dépense d’un abonnement personnel (§ 9.4 : export agrégé optionnel)' },
  { table: 'launcher_usage', famille: 'L', note: 'l’ordre du lanceur, appris des gestes de ce poste' },

  /* ── Famille C : se recrée tout seul ─────────────────────────────────────────────────── */
  { table: 'commit_activity', famille: 'C', note: 'relu de la forge' },
  { table: 'feed', famille: 'C', note: 'relu de la forge' },
  { table: 'mr_files', famille: 'C', note: 'les fichiers modifiés par chaque MR ouverte, relus de la forge (croisements)' },
  { table: 'mr_file_fetch', famille: 'C', note: 'sur quel SHA et quand la liste de fichiers d’une MR a été relevée' },
  { table: 'mr_manifest_diff', famille: 'C', note: 'le diff des seuls manifestes de chaque MR ouverte, gardé au relevé (dépendances)' },
  { table: 'mr_commits', famille: 'C', note: 'les SHA des commits de chaque MR ouverte, relus de la forge ou du clone (MR empilées)' },
  { table: 'registry_lookup', famille: 'C', note: 'ce que le registre public sait d’un paquet ajouté (contrôle au registre) : relu du réseau, et jamais partagé — un cache partagé ferait voyager la liste des paquets de l’équipe' },
  { table: 'mr_commit_fetch', famille: 'C', note: 'sur quel SHA et quelle cible la liste de commits d’une MR a été relevée' },
  { table: 'mr_contained_history', famille: 'C', note: '« contenait !214 » pendant sept jours après la merge de la contenue' },
  { table: 'job', famille: 'C', note: 'la file de CE poste' },
  { table: 'job_log', famille: 'C', note: 'la console des jobs de ce poste — 58 % du poids de la base' },
  { table: 'conn_test', famille: 'C', note: 'le dernier test de connexion de ce poste' },
  { table: 'git_merge', famille: 'C', note: 'un worktree en cours sur CE poste ; git fait foi du reste' },
];

const PAR_TABLE = new Map(REGISTRE.map((e) => [e.table, e]));

/* COMMENT RECONNAÎTRE LE MÊME OBJET D'UN POSTE À L'AUTRE, quand ce n'est pas l'uid.
 *
 * L'uid fait l'identité — sauf qu'il est tiré LOCALEMENT, à la création. Deux postes qui
 * découvrent la même merge request chez la forge, qui installent le même agent livré, qui
 * définissent le même vérificateur, produisent deux uid pour un seul objet. À l'arrivée, la
 * base refuse la seconde ligne (`UNIQUE(repo_id, iid)`, `UNIQUE(slug)`, `UNIQUE(name)`) et le
 * document ne s'hydrate jamais : la review du collègue n'arrive pas.
 *
 * On déclare donc, table par table, CE QUI FAIT QU'UNE LIGNE EST LA MÊME. Le fichier fait foi :
 * la ligne locale adopte son uid, plutôt que de lutter contre l'unicité. Par défaut c'est la
 * clé naturelle qui nomme déjà le fichier (`slug`, `project`) ; `cleNaturelle` la remplace
 * quand il en faut plusieurs. */
function cleNaturelle(table) {
  const e = PAR_TABLE.get(table);
  if (!e) return null;
  if (e.cleNaturelle) return e.cleNaturelle;
  /* `cle` dit déjà ce qui nomme la ligne — un slug, un projet, une clé de ticket. Les tables
     SANS uid propre (une veille Jira, nommée `PROJ-1408` partout) s'en servent par une autre
     voie : le `ON CONFLICT` de l'insertion. Le rapprochement est le même, dit deux fois. */
  if (e.cle && e.cle !== 'uid' && e.cle !== 'id') return [e.cle];
  return null;
}

/* Les contraintes d'unicité qui n'ont PAS besoin d'une clé naturelle, avec la raison. Le test
   unitaire relit toutes les unicités de la base : une qui n'est ni couverte ni justifiée ici
   est un « UNIQUE constraint failed » qui attend son équipe. */
const UNIQUES_SANS_CLE = {
  'agent.name': 'le slug est dérivé du nom : même nom, même slug, donc déjà rapproché',
  'workspace.name': 'deux chantiers de même nom sur deux postes sont deux objectifs : le reçu prend le suffixe « (équipe) » (`fromFile`, `ctx.nomPris`)',
  'pipeline.name': 'deux pipelines de même nom sur deux postes sont deux dessins : le reçu prend le suffixe « (équipe) » (`fromFile`, `ctx.nomPris`)',
  'verifier_command.verifier_id+position': 'liste fille remplacée en bloc avec son vérificateur',
  'verifier_repo.verifier_id+repo_id': 'liste fille remplacée en bloc avec son vérificateur',
  'verifier_group.verifier_id+group_id': 'liste fille remplacée en bloc avec son vérificateur',
  'repo_group_member.group_id+repo_id': 'liste fille remplacée en bloc avec son groupe',
  'agent_repo.agent_id+repo_id': 'liste fille remplacée en bloc avec son agent',
  'lot_member.lot_id+kind+ref_id': 'liste fille remplacée en bloc avec son lot',
  'mr_fix_link.origin_mr_id+fix_mr_id+fix_commit_sha+kind': 'liste fille posée par upsert sur la paire (origine, retouche, signal) : le fichier ne porte que l’arbitrage, écrit sur la ligne qui existe ou créée avec lui',
  'agent_knowledge.agent_id': 'partielle (status = active) : `apresHydratation` renumérote et une seule version reste active',
  'agent_knowledge.agent_id+version': '`version` est posée en négatif provisoire puis renumérotée : jamais deux égales en vol',
};

/** L'entrée du registre pour une table, ou `undefined`. */
const pour = (table) => PAR_TABLE.get(table);

/** Les tables d'une famille. */
const famille = (f) => REGISTRE.filter((e) => e.famille === f).map((e) => e.table);

/** Une table dont les lignes partent dans le dépôt (P, ou C avec des colonnes partagées). */
const partage = (table) => {
  const e = PAR_TABLE.get(table);
  return !!e && (e.famille === 'P' || (e.partagees || []).length > 0);
};

/** Les colonnes de `table` qui ne sortent jamais dans un fichier du dépôt. */
const localesDe = (table) => (PAR_TABLE.get(table) || {}).locales || [];

/** Résout un gabarit `chemin` avec les champs d'une ligne. */
const cheminDe = (table, champs) => {
  const e = PAR_TABLE.get(table);
  if (!e || !e.chemin) return null;
  return e.chemin.replace(/\{(\w+)\}/g, (_, k) => {
    if (champs[k] === undefined || champs[k] === null || champs[k] === '') {
      throw new Error(`store-registry: champ « ${k} » manquant pour le chemin de ${table}`);
    }
    return String(champs[k]);
  });
};

module.exports = {
  cleNaturelle,
  UNIQUES_SANS_CLE,
  REGISTRE, TRANSITOIRES, INTERDITS, EXCEPTIONS,
  pour, famille, partage, localesDe, cheminDe,
};
