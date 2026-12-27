'use strict';
/* CE QUI ARRIVE À MES MERGE REQUESTS PENDANT QUE JE NE REGARDE PAS, et ceux qui m'attendent.
 *
 * Le brief disait ce que je DOIS. Il ne disait pas ce qui m'est ARRIVÉ : une remarque d'un collègue, une approbation,
 * une CI qui casse, une merge request mergée par un autre — tout cela ne se lisait qu'en ouvrant chaque carte, ou
 * dans les mails de la forge. Ici, à chaque tour de découverte, on relève l'état de MES merge requests et on le
 * compare au relevé précédent : ce qui a changé devient une NOUVELLE, gardée jusqu'à ce que je l'aie vue.
 *
 * LE PREMIER RELEVÉ NE DIT RIEN. Il sert de point de départ : sans lui, installer la fonction annoncerait d'un coup
 * toutes les remarques jamais écrites. Seule exception, une merge request ouverte depuis moins d'un jour, relevée
 * pour la première fois après le tout premier tour : elle part de zéro, ses remarques sont bien nouvelles.
 *
 * LE COÛT EST BORNÉ. Remarques et approbations ne sont relues que si la forge dit que la merge request a bougé
 * (`updated_at` de la liste, déjà payée) ; la CI, qui ne fait pas bouger cette date, au plus toutes les cinq minutes ;
 * vingt merge requests par tour, les moins récemment relevées d'abord. Un appel qui échoue laisse la valeur connue.
 *
 * « MOI » est le compte du jeton de la forge de la merge request (`data/forge-identite.js`) : rien ici ne part dans
 * le dépôt partagé. */

const db = require('../db');
const forge = require('../forge');
const { forgeIdentite } = require('../data/forge-identite');
const { etat } = require('../data/localstate');

const MAX_PAR_TOUR = 20;
const PAUSE_MS = 5 * 60 * 1000;
const GARDE_MS = 14 * 24 * 3600 * 1000;
const NEUVE_MS = 24 * 3600 * 1000;
const JOUR_MS = 24 * 3600 * 1000;
const GENRES = ['remarque', 'approuvee', 'ci_rouge', 'ci_verte', 'mergee', 'fermee'];

const bas = (x) => String(x || '').trim().toLowerCase();
const liste = (x) => String(x || '').split(',').map((v) => v.trim()).filter(Boolean);

/* Mon rôle sur cette merge request : `auteur`, `relecteur` (demandé, sur une merge request qui n'est ni la mienne ni
   un brouillon), ou rien. L'IDENTIFIANT D'ABORD, comme `mrDeMoi` : un nom affiché se change en deux clics. */
function roleDe(mr, moi) {
  const noms = [moi && moi.username, moi && moi.name].map(bas).filter(Boolean);
  if (!noms.length) return null;
  const pseudo = bas(mr.author_username);
  const auteur = pseudo && moi.username ? pseudo === bas(moi.username) : noms.includes(bas(mr.author));
  if (auteur) return 'auteur';
  if (!mr.is_draft && liste(mr.reviewers).some((r) => noms.includes(bas(r)))) return 'relecteur';
  return null;
}
const estDeMoi = (auteur, moi) => {
  const a = auteur || {};
  if (a.username && moi.username) return bas(a.username) === bas(moi.username);
  return !!a.name && [moi.username, moi.name].map(bas).filter(Boolean).includes(bas(a.name));
};

/* Pose une nouvelle. UNE LIGNE PAR MERGE REQUEST ET PAR GENRE : trois remarques arrivées en trois tours se lisent
   « 3 remarques », pas trois lignes. Une CI réparée avant que j'aie vu qu'elle était rouge n'est plus une nouvelle :
   les deux s'annulent. Rend 1 si une ligne a été créée ou enrichie. */
function poser(mrId, nv, now) {
  const lire = db.prepare('SELECT id, qui, n FROM mr_nouvelle WHERE mr_id = ? AND genre = ?');
  const oter = db.prepare('DELETE FROM mr_nouvelle WHERE mr_id = ? AND genre = ?');
  if (nv.genre === 'ci_verte' && oter.run(mrId, 'ci_rouge').changes) return 0;
  if (nv.genre === 'ci_rouge') oter.run(mrId, 'ci_verte');
  if (nv.genre === 'mergee' || nv.genre === 'fermee') { oter.run(mrId, 'ci_rouge'); oter.run(mrId, 'ci_verte'); }
  const deja = lire.get(mrId, nv.genre);
  if (!deja) {
    db.prepare('INSERT INTO mr_nouvelle (mr_id, genre, qui, n, at) VALUES (?, ?, ?, ?, ?)')
      .run(mrId, nv.genre, liste(nv.qui).join(', '), Math.max(1, Number(nv.n) || 1), now);
    return 1;
  }
  const qui = [...new Set([...liste(deja.qui), ...liste(nv.qui)])];
  const n = nv.genre === 'remarque' ? deja.n + Math.max(1, Number(nv.n) || 1) : (nv.genre === 'approuvee' ? Math.max(1, qui.length) : deja.n);
  db.prepare('UPDATE mr_nouvelle SET qui = ?, n = ?, at = ? WHERE id = ?').run(qui.join(', '), n, now, deja.id);
  return nv.genre === 'remarque' || nv.genre === 'approuvee' ? 1 : 0;
}

/* Le relevé d'UNE merge request. Rend le nombre de nouvelles posées, ou `null` si rien n'était à relire ce tour-ci. */
async function relever(cfg, { mr, role, moi, avant }, { now, maintenant, forgeMaj, depuisZero }) {
  const client = forge.clientFor(mr);
  const recent = !!avant && (maintenant - Date.parse(avant.releve_le)) < PAUSE_MS;
  /* La forge dit quand la merge request a bougé ; quand elle ne le dit pas, on retombe sur la pause. Un changement
     de rôle (on vient de me demander en relecture) relit tout de suite. */
  const aBouge = !avant || avant.role !== role || (forgeMaj ? forgeMaj !== avant.forge_maj : !recent);
  const veutCi = role === 'auteur' && !recent;
  if (!aBouge && !veutCi) return null;

  // `base` : ce à quoi on compare. Absent, ce relevé est le point de départ et ne produit aucune nouvelle.
  const base = avant || (depuisZero ? { remarques: 0, approuve_par: '', ci: null } : null);
  const suite = {
    role,
    forge_maj: avant ? avant.forge_maj : null,
    remarques: avant ? avant.remarques : 0,
    approuve_par: avant ? avant.approuve_par : '',
    approuve_par_moi: avant ? avant.approuve_par_moi : 0,
    ci: avant ? avant.ci : null,
  };
  const nouvelles = [];

  if (aBouge) {
    let complet = true;
    try {
      const a = await client.approvalState(cfg, mr.project, mr.iid, moi.username);
      const par = ((a && a.approvedBy) || []).filter(Boolean);
      suite.approuve_par_moi = a && a.byMe ? 1 : 0;
      suite.approuve_par = par.join(',');
      if (role === 'auteur' && base) {
        const connus = new Set(liste(base.approuve_par).map(bas));
        const neufs = par.filter((u) => bas(u) !== bas(moi.username) && !connus.has(bas(u)));
        if (neufs.length) nouvelles.push({ genre: 'approuvee', qui: neufs.join(','), n: neufs.length });
      }
    } catch { complet = false; }
    if (role === 'auteur') {
      try {
        const fils = await client.listMrDiscussions(cfg, mr.project, mr.iid);
        const autres = (fils || []).flatMap((f) => (f && f.notes) || [])
          .filter((n) => n && !n.system && !estDeMoi(n.author, moi));
        suite.remarques = autres.length;
        if (base && autres.length > base.remarques) {
          const combien = autres.length - base.remarques;
          const dernieres = autres.slice().sort((x, y) => String(x.created_at || '').localeCompare(String(y.created_at || ''))).slice(-combien);
          const qui = [...new Set(dernieres.map((n) => (n.author && (n.author.name || n.author.username)) || '').filter(Boolean))];
          nouvelles.push({ genre: 'remarque', qui: qui.join(','), n: combien });
        }
      } catch { complet = false; }
    }
    // Une lecture incomplète ne fait pas avancer le repère : le tour suivant y revient.
    if (complet) suite.forge_maj = forgeMaj || null;
  }

  if (veutCi) {
    try {
      const p = await client.pipelineStatus(cfg, mr.project, mr.iid, mr.current_sha);
      const st = p && p.state;
      /* Seuls les VERDICTS comptent. En cours, en attente ou sans pipeline, l'état mémorisé reste : un pipeline
         relancé qui repasse par « en cours » ne doit pas faire annoncer deux fois le même rouge. */
      if (st === 'success' || st === 'failed') {
        if (base && st !== (base.ci || null)) {
          if (st === 'failed') nouvelles.push({ genre: 'ci_rouge' });
          else if (base.ci === 'failed') nouvelles.push({ genre: 'ci_verte' });
        }
        suite.ci = st;
      }
    } catch { /* la forge n'a pas répondu : l'état connu reste */ }
  }

  db.prepare(`INSERT INTO mr_releve (mr_id, role, forge_maj, remarques, approuve_par, approuve_par_moi, ci, releve_le)
    VALUES (@mr_id, @role, @forge_maj, @remarques, @approuve_par, @approuve_par_moi, @ci, @releve_le)
    ON CONFLICT(mr_id) DO UPDATE SET role = @role, forge_maj = @forge_maj, remarques = @remarques,
      approuve_par = @approuve_par, approuve_par_moi = @approuve_par_moi, ci = @ci, releve_le = @releve_le`)
    .run({ ...suite, mr_id: mr.id, releve_le: now });
  let posees = 0;
  for (const nv of nouvelles) posees += poser(mr.id, nv, now);
  return posees;
}

/* LE TOUR, appelé par la découverte après la liste des merge requests ouvertes. `maj` : pour chaque merge request
   vue ce tour-ci, la date à laquelle la forge dit qu'elle a bougé. Best-effort de bout en bout : une forge muette
   ne fait pas échouer la découverte. */
async function tour(cfg, { maj = new Map() } = {}) {
  const out = { releves: 0, nouvelles: 0, reste: 0 };
  const maintenant = Date.now();
  const now = new Date(maintenant).toISOString();
  db.prepare('DELETE FROM mr_nouvelle WHERE at < ?').run(new Date(maintenant - GARDE_MS).toISOString());
  db.prepare('DELETE FROM mr_releve WHERE mr_id IN (SELECT id FROM mr WHERE closed_seen = 1)').run();

  const ouvertes = db.prepare(`SELECT mr.id, mr.iid, mr.author, mr.author_username, mr.reviewers, mr.is_draft,
      mr.current_sha, mr.gitlab_created_at, repo.project, repo.forge
    FROM mr JOIN repo ON repo.id = mr.repo_id
    WHERE COALESCE(mr.closed_seen, 0) = 0 AND repo.enabled = 1 AND COALESCE(repo.fetch_mrs, 1) = 1`).all();
  const identites = new Map();
  const moiDe = async (nom) => {
    if (!identites.has(nom)) identites.set(nom, await forgeIdentite(nom));
    return identites.get(nom);
  };
  const lireReleve = db.prepare('SELECT * FROM mr_releve WHERE mr_id = ?');
  const oterReleve = db.prepare('DELETE FROM mr_releve WHERE mr_id = ?');
  const candidats = [];
  for (const mr of ouvertes) {
    const moi = await moiDe(forge.forgeOf(mr));
    const role = roleDe(mr, moi);
    const avant = lireReleve.get(mr.id) || null;
    // Ni auteur ni relecteur (on m'a retiré de la relecture, le jeton a changé) : le relevé n'a plus d'objet.
    // Identité ILLISIBLE (forge injoignable au démarrage, pas de cache) : on ne sait pas — le relevé reste.
    if (!role) { if (avant && moi) oterReleve.run(mr.id); continue; }
    candidats.push({ mr, role, moi, avant });
  }
  candidats.sort((a, b) => String((a.avant || {}).releve_le || '').localeCompare(String((b.avant || {}).releve_le || '')));

  const premierTour = etat.lire('nouvelles', 'poste', 'init') !== '1';
  for (const c of candidats) {
    if (out.releves >= MAX_PAR_TOUR) { out.reste += 1; continue; }
    const cree = Date.parse(c.mr.gitlab_created_at || '');
    const depuisZero = !premierTour && Number.isFinite(cree) && (maintenant - cree) < NEUVE_MS;
    try {
      const n = await relever(cfg, c, { now, maintenant, forgeMaj: maj.get(c.mr.id) || null, depuisZero });
      if (n == null) continue;
      out.releves += 1;
      out.nouvelles += n;
    } catch (e) { console.log(`[nouvelles] !${c.mr.iid} ${c.mr.project} : ${e.message}`); }
  }
  etat.ecrire('nouvelles', 'poste', 'init', '1');
  return out;
}

/* MA merge request vient d'être mergée, ou fermée, PAR UN AUTRE. `par` : l'identifiant de qui l'a fait, quand la
   forge le dit — si c'est moi, ce n'est pas une nouvelle. Un merge fait depuis Mergerie ne passe pas ici (la
   découverte ne le revoit pas). */
async function noterFin(mr, genre, par) {
  db.prepare('DELETE FROM mr_releve WHERE mr_id = ?').run(mr.id);
  const moi = await forgeIdentite(forge.forgeOf(mr));
  if (roleDe({ ...mr, reviewers: '' }, moi) !== 'auteur') return 0;
  if (par && moi.username && bas(par) === bas(moi.username)) return 0;
  return poser(mr.id, { genre: genre === 'merged' ? 'mergee' : 'fermee', qui: par || '', n: 1 }, new Date().toISOString());
}

/* Les nouvelles que je n'ai pas encore vues, les plus récentes d'abord, et leur nombre total. */
function lire(limite = 8) {
  const items = db.prepare(`SELECT n.id, n.genre, n.qui, n.n, n.at, mr.id AS mr_id, mr.iid, mr.title, mr.status,
      mr.web_url, COALESCE(mr.closed_seen, 0) AS closed, repo.project
    FROM mr_nouvelle n JOIN mr ON mr.id = n.mr_id JOIN repo ON repo.id = mr.repo_id
    ORDER BY n.at DESC, n.id DESC LIMIT ?`).all(limite)
    .map((x) => ({ ...x, closed: !!x.closed }));
  return { items, total: db.prepare('SELECT COUNT(*) c FROM mr_nouvelle').get().c };
}

/* Vu : une nouvelle, toutes celles d'une merge request, ou toutes. Une nouvelle vue est supprimée — elle n'a plus
   rien à dire, et le relevé garde de quoi ne pas la redire. */
function marquerVues({ id = null, mr_id: mrId = null, tout = false } = {}) {
  if (tout) return db.prepare('DELETE FROM mr_nouvelle').run().changes;
  if (mrId) return db.prepare('DELETE FROM mr_nouvelle WHERE mr_id = ?').run(Number(mrId)).changes;
  if (id) return db.prepare('DELETE FROM mr_nouvelle WHERE id = ?').run(Number(id)).changes;
  return 0;
}

/* « ON T'ATTEND » : les merge requests ouvertes où ma relecture est demandée et que je n'ai pas approuvées — les plus
   anciennes d'abord, c'est l'âge qui dit qui attend le plus. Lu de la base : la demande de relecture vient de la
   liste des merge requests, mon approbation du dernier relevé. `noms` : mes noms sur les forges, en vrac. */
function onMAttend(noms, maintenant = new Date()) {
  const moi = new Set((noms || []).map(bas).filter(Boolean));
  if (!moi.size) return [];
  return db.prepare(`SELECT mr.id, mr.iid, mr.title, mr.author, mr.author_username, mr.reviewers, mr.status,
      mr.gitlab_created_at, repo.project
    FROM mr JOIN repo ON repo.id = mr.repo_id LEFT JOIN mr_releve rl ON rl.mr_id = mr.id
    WHERE COALESCE(mr.closed_seen, 0) = 0 AND mr.status IN ('to_review', 'reviewed')
      AND COALESCE(mr.is_draft, 0) = 0 AND COALESCE(mr.reviewers, '') <> ''
      AND COALESCE(rl.approuve_par_moi, 0) = 0
    ORDER BY COALESCE(mr.gitlab_created_at, mr.updated_at) ASC`).all()
    .filter((m) => liste(m.reviewers).some((r) => moi.has(bas(r)))
      && !moi.has(bas(m.author_username)) && !moi.has(bas(m.author)))
    .map((m) => {
      const cree = Date.parse(m.gitlab_created_at || '');
      return {
        id: m.id, iid: m.iid, title: m.title || '', author: m.author || '', project: m.project, status: m.status,
        created_at: m.gitlab_created_at || null,
        days: Number.isFinite(cree) ? Math.max(0, Math.floor((maintenant.getTime() - cree) / JOUR_MS)) : null,
      };
    });
}

module.exports = { tour, noterFin, lire, marquerVues, onMAttend, roleDe, GENRES, MAX_PAR_TOUR };
