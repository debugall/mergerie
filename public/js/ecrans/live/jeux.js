'use strict';
/* Live, le mini-jeu : une question sur les dépôts, leurs workflows, leurs fichiers.

   FAIT POUR UN ÉCRAN QUE PERSONNE NE TOUCHE. Chaque question a son compte à rebours, puis la
   réponse se révèle d'elle-même, avec ce qui la prouve (le fichier et la ligne, l'agent qui a
   cartographié, la carte des services). Cliquer une option est permis, jamais attendu : la série
   de bonnes réponses vit dans ce navigateur, et nulle part ailleurs.

   DEUX PLACES. En veille, la question prend la place d'« À l'affiche » le temps d'une manche,
   puis lui rend l'écran ; quand cette zone passe en direct, le jeu continue dans une carte de
   coin. Les questions viennent du serveur (`/api/live/jeux`) avec la veille : aucune n'est
   inventée ici, l'écran ne fait que les mettre en scène. */
const LIVE_JEU_QUESTION_S = 15;
const LIVE_JEU_REPONSE_S = 9;
const LIVE_JEU_ENTRE_S = 45;          // en veille, « À l'affiche » garde l'écran entre deux manches
const LIVE_JEU_SERIE = 'mergerie.live.serie';
const LIVE_JEU_LETTRES = ['A', 'B', 'C', 'D'];
// `q` : la question en cours, gardée telle quelle quand une nouvelle donne arrive en pleine manche.
const liveJeu = { questions: [], tour: 0, q: null, phase: 'repos', debut: 0, prochain: 0, choix: null, hote: null };

function liveJeuDonnees(d) {
  liveJeu.questions = (d && Array.isArray(d.questions)) ? d.questions : [];
  liveJeu.tour = 0;
  if (!liveJeu.prochain) liveJeu.prochain = liveEtat.tic + LIVE_JEU_ENTRE_S;
}

const liveJeuEnCoin = () => {
  const z = $('#liveVue .live-zone[data-zone="mrs"]');
  return !!z && z.dataset.etat === 'direct';
};
function liveJeuSerie(n) {
  try {
    if (n == null) return Number(localStorage.getItem(LIVE_JEU_SERIE)) || 0;
    localStorage.setItem(LIVE_JEU_SERIE, String(n));
  } catch { /* stockage refusé : la série ne se garde pas, le jeu continue */ }
  return n || 0;
}

/* Où le jeu s'affiche — `null` le range. En veille, il cache « À l'affiche » et prend son titre. */
function liveJeuMontrer(hote) {
  const veille = $('#liveJeuVeille'); const coin = $('#liveJeuCoin'); const affiche = $('#liveAffiche'); const titre = $('#liveAfficheTitre');
  if (!veille || !coin) return;
  veille.hidden = hote !== 'veille';
  coin.hidden = hote !== 'coin';
  affiche.hidden = hote === 'veille';
  titre.textContent = tr(hote === 'veille' ? 'live.game.title' : 'live.zone.featured');
}
const liveJeuBoite = () => (liveJeu.hote === 'coin' ? $('#liveJeuCoin') : $('#liveJeuVeille'));

function liveJeuLancer(tic, q = null) {
  const liste = liveJeu.questions;
  if (!q) {
    if (!liste.length) return false;
    q = liste[liveJeu.tour % liste.length];
    liveJeu.tour += 1;
  }
  Object.assign(liveJeu, { q, phase: 'question', debut: tic, choix: null });
  liveJeuMontrer(liveJeu.hote);
  liveJeuRendre();
  return true;
}
function liveJeuReveler() {
  liveJeu.phase = 'reponse';
  if (liveJeu.choix != null) liveJeuSerie(liveJeu.choix === liveJeu.q.bonne ? liveJeuSerie() + 1 : 0);
  liveJeuRendre();
}
function liveJeuRanger(tic) {
  Object.assign(liveJeu, { q: null, phase: 'repos', prochain: tic + LIVE_JEU_ENTRE_S, choix: null });
  liveJeuMontrer(null);
}

/* La seconde du jeu : où il se montre, quand une manche commence, se révèle, finit. */
function liveJeuSeconde(tic) {
  const hote = liveJeuEnCoin() ? 'coin' : 'veille';
  if (hote !== liveJeu.hote) {
    liveJeu.hote = hote;
    if (liveJeu.q) { liveJeuMontrer(hote); liveJeuRendre(); } else liveJeuMontrer(null);
  }
  if (liveJeu.phase === 'repos') {
    // En coin, on enchaîne ; en veille, « À l'affiche » a son tour d'abord.
    if (hote === 'coin' || tic >= liveJeu.prochain) liveJeuLancer(tic);
    return;
  }
  const t = tic - liveJeu.debut;
  if (liveJeu.phase === 'question' && t >= LIVE_JEU_QUESTION_S) liveJeuReveler();
  else if (liveJeu.phase === 'reponse' && t >= LIVE_JEU_QUESTION_S + LIVE_JEU_REPONSE_S) {
    liveJeuRanger(tic);
    if (hote === 'coin') liveJeuLancer(tic);
  } else liveJeuChrono(t);
}
function liveJeuChrono(t) {
  const boite = liveJeuBoite();
  const b = boite && boite.querySelector('.live-jeu-chrono');
  if (!b || liveJeu.phase !== 'question') return;
  const reste = Math.max(0, LIVE_JEU_QUESTION_S - t);
  b.querySelector('b').textContent = String(reste);
  b.style.setProperty('--p', String(Math.round((reste / LIVE_JEU_QUESTION_S) * 100)));
}

/* ---------- Ce que chaque famille montre ---------- */
const liveJeuFamille = (q) => tr(`live.game.kind.${q.type === 'depot' ? 'code' : q.type}`);
const liveJeuSource = (p) => (p ? `${p.projet ? `${p.projet} · ` : ''}${p.fichier}${p.ligne ? `:${p.ligne}` : ''}` : '');

function liveJeuQuestion(q) {
  switch (q.type) {
    case 'etape': return tr('live.game.q.etape', { w: q.workflow });
    case 'code': return tr('live.game.q.code');
    case 'depot': return tr('live.game.q.depot');
    case 'regle': return tr('live.game.q.regle');
    case 'ordre': return tr('live.game.q.ordre', { w: q.workflow });
    case 'brulant': return tr('live.game.q.brulant', { projet: q.projet, n: q.jours });
    case 'appel': return tr('live.game.q.appel');
    default: return '';
  }
}

function liveJeuCorps(q, revele) {
  if (q.type === 'etape') {
    const bonne = q.options[q.bonne];
    return `<div class="live-jeu-chemin">${q.chemin.map((t) => (t == null
      ? `<span class="live-jeu-etape is-trou${revele ? ' is-revele' : ''}">${esc(revele ? bonne : '?')}</span>`
      : `<span class="live-jeu-etape">${esc(t)}</span>`)).join('<span class="live-jeu-fleche" aria-hidden="true">→</span>')}</div>`;
  }
  if (q.type === 'code') {
    if (!q.extrait) return `<p class="live-jeu-symbole"><code>${esc(q.symbole)}</code></p>`;
    const cible = revele ? q.preuve.ligne : -1;
    return `<pre class="live-jeu-extrait">${q.extrait.map((l, i) => {
      const n = q.premiere + i;
      return `<span class="${n === cible ? 'is-cible' : ''}"><i>${n}</i>${esc(l)}</span>`;
    }).join('\n')}</pre>`;
  }
  if (q.type === 'depot') return `<p class="live-jeu-symbole"><code>${esc(q.fichier)}</code></p>`;
  if (q.type === 'regle') return `<blockquote class="live-jeu-regle">${esc(q.regle)}</blockquote>`;
  if (q.type === 'ordre') {
    // Révélé, chaque carte prend sa place (`order`) et son rang : l'œil suit le mouvement.
    const rang = new Map(q.ordre.map((idx, k) => [idx, k]));
    return `<ol class="live-jeu-cartes${revele ? ' is-revele' : ''}">${q.etapes.map((t, i) => `<li style="order:${revele ? rang.get(i) : i};--i:${revele ? rang.get(i) : i}">
      <b>${revele ? rang.get(i) + 1 : LIVE_JEU_LETTRES[i]}</b>${revele ? `<em>${LIVE_JEU_LETTRES[i]}</em>` : ''}<span>${esc(t)}</span></li>`).join('')}</ol>`;
  }
  if (q.type === 'appel') {
    return `<p class="live-jeu-appel"><span>${esc(q.de)}</span><svg class="ico"><use href="#i-right"/></svg><span>${esc(q.vers)}</span></p>`;
  }
  return '';
}

function liveJeuOptionTexte(q, o, i) {
  if (q.type === 'ordre') return o.map((idx) => LIVE_JEU_LETTRES[idx]).join(' → ');
  if (q.type === 'appel') return tr(`live.game.${o === 'vrai' ? 'true' : 'false'}`);
  if (q.type === 'brulant' && liveJeu.phase === 'reponse') return `${o} — ${tr('live.game.mrs', { n: q.compte[i] })}`;
  return o;
}

function liveJeuExplication(q) {
  switch (q.type) {
    case 'etape': return { texte: `« ${q.options[q.bonne]} » — ${q.explication || ''}`, source: liveJeuSource(q.preuve), par: tr('live.game.by-agent', { a: q.agent }) };
    case 'code': return { texte: tr('live.game.a.code', { e: q.etape, w: q.workflow }), source: liveJeuSource(q.preuve), par: tr('live.game.by-agent', { a: q.agent }) };
    case 'depot': return { texte: tr('live.game.a.depot', { n: q.mrs }), source: '', par: tr('live.game.by-mrs') };
    case 'regle': return { texte: tr('live.game.a.regle', { e: q.etape }), source: liveJeuSource(q.preuve), par: tr('live.game.by-agent', { a: q.agent }) };
    case 'ordre': return { texte: tr('live.game.a.ordre'), source: '', par: tr('live.game.by-agent', { a: q.agent }) };
    case 'brulant': return { texte: tr('live.game.a.brulant', { n: q.compte[q.bonne], j: q.jours }), source: '', par: tr('live.game.by-mrs') };
    case 'appel': {
      const moyen = (m) => (m ? ` (${m})` : '');
      const texte = q.bonne === 0 ? tr('live.game.a.appel-vrai', { de: q.de, vers: q.vers, m: moyen(q.moyen) })
        : (q.inverse ? tr('live.game.a.appel-inverse', { de: q.inverse.de, vers: q.inverse.vers, m: moyen(q.inverse.moyen) }) : tr('live.game.a.appel-aucun'));
      return { texte, source: '', par: tr('live.game.by-map') };
    }
    default: return { texte: '', source: '', par: '' };
  }
}

function liveJeuRendre() {
  const q = liveJeu.q; const boite = liveJeuBoite();
  if (!q || !boite) return;
  const revele = liveJeu.phase === 'reponse';
  const options = q.options.map((o, i) => {
    const etat = !revele ? '' : (i === q.bonne ? ' is-bonne' : (i === liveJeu.choix ? ' is-faux' : ' is-autre'));
    const choisi = liveJeu.choix === i ? ' is-choisi' : '';
    return `<button type="button" class="live-jeu-option${etat}${choisi}" data-jeu-option="${i}"${revele ? ' disabled' : ''}>
      <b>${q.type === 'appel' ? '' : LIVE_JEU_LETTRES[i]}</b><span>${esc(liveJeuOptionTexte(q, o, i))}</span></button>`;
  }).join('');
  let pied = '';
  if (revele) {
    const x = liveJeuExplication(q);
    const verdict = liveJeu.choix == null ? 'answer' : (liveJeu.choix === q.bonne ? 'right' : 'wrong');
    pied = `<div class="live-jeu-reponse is-${verdict}">
      <p class="live-jeu-verdict">${esc(tr(`live.game.${verdict}`))}</p>
      <p class="live-jeu-texte">${esc(x.texte)}</p>
      ${x.source ? `<p class="live-jeu-source"><svg class="ico"><use href="#i-doc"/></svg><code>${esc(x.source)}</code></p>` : ''}
      <p class="live-jeu-par">${esc(x.par)}</p>
    </div>`;
  }
  const serie = liveJeuSerie();
  boite.innerHTML = `<div class="live-jeu" data-type="${esc(q.type)}" data-phase="${liveJeu.phase}">
    <div class="live-jeu-tete">
      <span class="live-jeu-famille">${esc(liveJeuFamille(q))}</span>
      ${serie ? `<span class="live-jeu-serie">${esc(tr('live.game.streak', { n: serie }))}</span>` : ''}
      ${revele ? '' : `<span class="live-jeu-chrono" style="--p:100"><i></i><b>${LIVE_JEU_QUESTION_S}</b></span>`}
    </div>
    <p class="live-jeu-question">${esc(liveJeuQuestion(q))}</p>
    ${liveJeuCorps(q, revele)}
    <div class="live-jeu-options${q.type === 'appel' ? ' is-deux' : ''}">${options}</div>
    ${pied}
  </div>`;
  if (!revele) liveJeuChrono(liveEtat.tic - liveJeu.debut);
}

/* Un clic répond tout de suite : la réponse se révèle et reste affichée son temps entier. */
$('#liveVue').addEventListener('click', (e) => {
  const b = e.target.closest('[data-jeu-option]');
  if (!b || liveJeu.phase !== 'question') return;
  liveJeu.choix = Number(b.dataset.jeuOption);
  liveJeu.debut = liveEtat.tic - LIVE_JEU_QUESTION_S;
  liveJeuReveler();
});
