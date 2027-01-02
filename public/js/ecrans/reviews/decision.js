'use strict';
/* Reviews — L'EN-TÊTE « DÉCISION » D'UNE MERGE REQUEST.
 *
 * Le verdict, puis jusqu'à trois lignes (une ligne sans contenu n'est pas écrite), entre le titre et les actions : peut-on fusionner, qu'est-ce qui
 * bloque, quel impact hors du diff, que reste-t-il à décider. Pour le savoir il fallait lire la note, cinq
 * badges et descendre jusqu'aux constats.
 *
 * L'ÉCRAN NE DÉCIDE RIEN. Le verdict et ses raisons viennent du serveur (`src/review/decision.js`), qui les
 * calcule une fois pour la liste, son filtre, le brief du matin et ce bloc : ici on traduit des codes en
 * phrases. La note n'est pas touchée — elle évalue le code, le verdict répond à une autre question.
 *
 * LE BLOC N'AJOUTE AUCUN GESTE : chaque lien mène à ce qui existe déjà dans le rapport (le badge de
 * vérification, la liste des constats, « Relancer (delta) »). Un lien dont la cible n'est pas à l'écran
 * redevient du texte. */

// Clés écrites en toutes lettres pour rester greppables (`npm run i18n:check`).
const DECISION_VERDICT = {
  ready: { cls: 'ok', ico: 'check', key: 'report.decision.verdict.ready', pourquoi: 'report.decision.why.ready' },
  blocked: { cls: 'ko', ico: 'lock', key: 'report.decision.verdict.blocked', pourquoi: 'report.decision.why.blocked' },
  undecided: { cls: 'warn', ico: 'question', key: 'report.decision.verdict.undecided', pourquoi: 'report.decision.why.undecided' },
  unknown: { cls: 'muted', ico: 'clock', key: 'report.decision.verdict.unknown', pourquoi: 'report.decision.why.unknown' },
};
const DECISION_ETAT = {
  rejected: { cls: 'muted', key: 'report.decision.etat.rejected', tip: 'report.decision.etat.rejected.tip' },
  confirmed: { cls: 'ok', key: 'report.decision.etat.confirmed', tip: 'report.decision.etat.confirmed.tip' },
  fixed: { cls: 'ok', key: 'report.decision.etat.fixed', tip: 'report.decision.etat.fixed.tip' },
  refuted: { cls: 'muted', key: 'report.decision.etat.refuted', tip: 'report.decision.etat.refuted.tip' },
  disappeared: { cls: 'warn', key: 'report.decision.etat.disappeared', tip: 'report.decision.etat.disappeared.tip' },
  uncertain: { cls: 'warn', key: 'report.decision.etat.uncertain', tip: 'report.decision.etat.uncertain.tip' },
  open: { cls: 'new', key: 'report.decision.etat.open', tip: 'report.decision.etat.open.tip' },
};
const ORDRE_ETATS = ['open', 'uncertain', 'disappeared', 'fixed', 'confirmed', 'rejected', 'refuted'];

/* Où mène chaque lien : un élément DÉJÀ présent dans le rapport, cliqué (`clic`) ou rejoint (`vers`). */
const DECISION_CIBLES = {
  verif: { clic: '#reportDetail .meta [data-vreport]' },
  // Une raison qui nomme SA vérification l'ouvre, elle — la pastille, elle, ne montre que la plus grave.
  verifid: { ouvrir: (b) => openVerifyReport(Number(b.dataset.verification)) },
  conflict: { clic: '#reportDetail [data-mr-conflit]' },
  stale: { clic: '#aStaleRe' },
  verify: { clic: '#aVerify' },
  findings: { vers: '#findingsList' },
  report: { vers: '#mdView' },
  converge: { vers: '#reportDetail .converge-box' },
  drafts: { clic: '#reportDetail [data-drafts-slot] button' },
  croise: { clic: '#reportDetail .meta [data-croise]' },
  stack: { clic: '#reportDetail .meta [data-stack]' },
  deps: { clic: '#reportDetail .meta [data-deps]' },
  tests: { clic: '#reportDetail .meta [data-tests]' },
  probe: { ouvrir: (b) => ouvrirDetailEpreuve(b.dataset.probe) },
  // Les critères d'acceptation (de la session d'origine, ou de la MR) : leur fenêtre, par le geste du menu ⋯.
  criteres: { clic: '#aCriteres' },
};

const rdNombre = (n) => ({ n, count: n });

/** La phrase d'une raison (blocage, inconnue, décision, information) et où elle mène. */
function phraseDecision(x) {
  const p = phraseBrute(x);
  // Une raison de vérification qui porte son identifiant mène à elle, plus à la pastille.
  return p.go === 'verif' && x.verification ? { ...p, go: 'verifid', verification: x.verification } : p;
}
function phraseBrute(x) {
  switch (x.code) {
    case 'conflict': return { texte: tr('report.decision.b.conflict'), go: 'conflict' };
    case 'verifier-red': return {
      texte: x.n ? tr('report.decision.b.verifier-red', { verifier: x.verifier, ...rdNombre(x.n) }) : tr('report.decision.b.verifier-red-0', { verifier: x.verifier }), go: 'verif',
    };
    case 'broken-base': return { texte: tr('report.decision.b.broken-base', { verifier: x.verifier }), go: 'verif' };
    case 'blocker-open': return { texte: tr('report.decision.b.blocker-open', rdNombre(x.n)), go: 'findings' };
    case 'note-low': return { texte: tr('report.decision.b.note-low', { note: fmtNote10(x.note), seuil: x.seuil }), go: 'report' };
    case 'ticket': return { texte: tr('report.decision.b.ticket', { key: x.key, status: x.status || x.category }) };
    case 'no-review': return { texte: tr('report.decision.u.no-review') };
    case 'no-note': return { texte: tr('report.decision.u.no-note'), go: 'report' };
    case 'review-stale': return { texte: tr('report.decision.u.review-stale'), go: 'stale' };
    case 'compromised': return { texte: tr('report.decision.u.compromised') };
    case 'no-verifier': return { texte: tr('report.decision.u.no-verifier') };
    case 'no-verification': return { texte: tr('report.decision.u.no-verification'), go: 'verify' };
    case 'verification-stale': return { texte: x.verifier ? tr('report.decision.u.verification-stale-v', { verifier: x.verifier }) : tr('report.decision.u.verification-stale'), go: 'verif' };
    case 'verify-error': return { texte: x.verifier ? tr('report.decision.u.verify-error-v', { verifier: x.verifier }) : tr('report.decision.u.verify-error'), go: 'verif' };
    // Les mots du rapport : « bloquant », « majeur » — chacun avec son nombre.
    case 'uncertain': return { texte: [x.blocker ? tr('report.decision.t.uncertain-blocker', rdNombre(x.blocker)) : '', x.major ? tr('report.decision.t.uncertain-major', rdNombre(x.major)) : ''].filter(Boolean).join(' · '), go: 'findings' };
    case 'disappeared': return { texte: [x.blocker ? tr('report.decision.t.disappeared-blocker', rdNombre(x.blocker)) : '', x.major ? tr('report.decision.t.disappeared-major', rdNombre(x.major)) : ''].filter(Boolean).join(' · '), go: 'findings' };
    case 'check-unverified': return { texte: tr('report.decision.t.check-unverified'), go: 'findings' };
    case 'converge-input': return { texte: tr('report.decision.t.converge-input'), go: 'converge' };
    // Comme le badge de vérification : deux mots, une croix rouge et une coche verte ; la phrase entière reste en infobulle.
    case 'base-red-branch-green': return {
      texte: tr('report.decision.i.base-red-branch-green', { verifier: x.verifier }), go: 'verif',
      html: `${esc(tr('verify.badge.base'))} <span class="vb-ko" aria-hidden="true">✗</span> · ${esc(tr('verify.badge.branch'))} <span class="vb-ok" aria-hidden="true">✓</span>`,
    };
    // L'épreuve du vérificateur : une information qui mène à son détail, sans couleur de verdict.
    case 'probe': return { texte: tr('report.decision.i.probe', { n: x.detected, detected: x.detected, total: x.total, verifier: x.verifier }), go: 'probe', probe: x.probe };
    /* LES CRITÈRES D'ACCEPTATION (de la session d'origine, ou de la MR) : « prouvé » (une exécution) et « éprouvé » (une cassure vue)
       se disent à part de ce qui n'est que tenu. */
    case 'criteria-unchecked': return { texte: tr('report.decision.u.criteria-unchecked', rdNombre(x.total)), go: 'criteres', task: x.task_id };
    case 'criteria-stale': return { texte: tr('report.decision.u.criteria-stale', rdNombre(x.total)), go: 'criteres', task: x.task_id };
    case 'criteria-open': return { texte: tr('report.decision.t.criteria-open', { ...rdNombre(x.n), total: x.total }), go: 'criteres', task: x.task_id };
    case 'criteria': return {
      texte: [tr('report.decision.i.criteria', { held: x.held, total: x.total, count: x.total }),
        x.proven ? tr('report.decision.i.criteria-proven', rdNombre(x.proven)) : '',
        x.probed ? tr('report.decision.i.criteria-probed', rdNombre(x.probed)) : '',
        x.dropped ? tr('report.decision.i.criteria-dropped', rdNombre(x.dropped)) : ''].filter(Boolean).join(' · '),
      go: 'criteres', task: x.task_id,
    };
    case 'drafts': return { texte: tr('report.decision.i.drafts', rdNombre(x.n)), go: 'drafts' };
    case 'minor-uncertain': return { texte: tr('report.decision.i.minor-uncertain', rdNombre(x.n)), go: 'findings' };
    case 'minor-disappeared': return { texte: tr('report.decision.i.minor-disappeared', rdNombre(x.n)), go: 'findings' };
    default: return { texte: x.code };
  }
}
const itemDecision = (x, cls = '') => {
  const p = phraseDecision(x);
  const verif = p.verification ? ` data-verification="${Number(p.verification)}"` : '';
  if (p.html) return `<button type="button" class="rd-item rd-lien" data-decision-go="${p.go}" data-decision-code="${esc(x.code)}"${verif} title="${esc(p.texte)}">${p.html}</button>`;
  return p.go
    ? `<button type="button" class="rd-item rd-lien ${cls}" data-decision-go="${p.go}" data-decision-code="${esc(x.code)}"${p.probe ? ` data-probe="${Number(p.probe)}"` : ''}${p.task ? ` data-task="${Number(p.task)}"` : ''}${verif}>${esc(p.texte)}</button>`
    : `<span class="rd-item ${cls}" data-decision-code="${esc(x.code)}">${esc(p.texte)}</span>`;
};

/* L'IMPACT HORS DU DIFF : rien de calculé ici — les faits que les badges de l'en-tête portent déjà, en une phrase. */
function impactDecision(d, dec) {
  const bouts = [];
  const lien = (go, texte) => bouts.push(`<button type="button" class="rd-item rd-lien" data-decision-go="${go}">${esc(texte)}</button>`);
  const n = (d.overlaps || []).length;
  if (n) lien('croise', tr('report.decision.impact.croise', rdNombre(n)));
  else if (!d.files_fetch) bouts.push(`<span class="rd-item muted">${esc(tr('report.decision.impact.croise-inconnu'))}</span>`);
  const pile = d.stack ? texteStack(d.stack) : '';
  if (pile) lien('stack', pile);
  const dp = d.deps;
  if (dp && dp.added) lien('deps', tr('report.decision.impact.deps-added', rdNombre(dp.added)));
  else if (dp && dp.changed + dp.removed) lien('deps', tr('report.decision.impact.deps-changed', rdNombre(dp.changed + dp.removed)));
  const te = d.tests;
  if (te && te.tests) lien('tests', tr('report.decision.impact.tests', rdNombre(te.tests)));
  else if (te && te.alert) lien('tests', tr('report.decision.impact.tests-none'));
  const lies = new Set([...(d.links || []), ...(d.repo_links || [])].map((l) => l.repo_id)).size;
  if (lies) bouts.push(`<span class="rd-item">${esc(tr('report.decision.impact.links', rdNombre(lies)))}</span>`);
  const cartes = (d.cards || []).length;
  if (cartes) bouts.push(`<span class="rd-item">${esc(tr('report.decision.impact.cards', rdNombre(cartes)))}</span>`);
  if (dec.outside) bouts.push(`<span class="rd-item">${esc(tr('report.decision.impact.outside', rdNombre(dec.outside)))}</span>`);
  return bouts.join('');
}

/* LE « i » : comment le verdict est calculé. Un verdict qu'on ne sait pas expliquer ne vaut pas mieux qu'une
   note d'IA — la règle est donc écrite là où on la lit, seuil compris. */
function aideDecision(dec) {
  const li = (k, p) => `<li>${esc(tr(k, p))}</li>`;
  return `<details class="rd-aide">
    <summary title="${esc(tr('report.decision.help.title'))}" aria-label="${esc(tr('report.decision.help.title'))}">${svgIco('info')}</summary>
    <div class="rd-aide-corps" id="decisionAide">
      <strong>${esc(tr('report.decision.help.title'))}</strong>
      <p>${esc(tr('report.decision.help.intro'))}</p>
      <ol>
        ${li('report.decision.help.blocked', { seuil: dec.threshold })}
        ${li('report.decision.help.unknown')}
        ${li('report.decision.help.undecided')}
        ${li('report.decision.help.ready')}
      </ol>
      <p>${esc(tr('report.decision.help.note'))}</p>
      <p>${esc(tr('report.decision.help.exit'))}</p>
      <p class="muted">${esc(tr('report.decision.help.scope'))}</p>
    </div>
  </details>`;
}

/** Le titre numéroté d'une zone du rapport ; sans `cleSous`, la place d'un décompte rempli quand les constats arrivent. */
function zoneTitreHtml(n, id, cle, cleSous) {
  const sous = cleSous ? `<span class="rz-sous muted">${esc(tr(cleSous))}</span>` : '<span class="rz-sous muted" id="zoneConstatsCompte"></span>';
  return `<h3 class="rz-titre" id="${id}"><span class="rz-num" aria-hidden="true">${n}</span>${esc(tr(cle))}${sous}</h3>`;
}

/** Le bloc, pour le détail d'une merge request (`d` : la réponse de `GET /api/mrs/:id`). '' sans décision. */
function decisionHtml(d) {
  const dec = d && d.decision;
  if (!dec) return '';
  /* UNE LIGNE VIDE N'EST PAS ÉCRITE. « Hors du diff : rien », « À décider : rien » : trois lignes pour dire qu'il n'y a
     rien à lire, sur le premier bloc qu'on regarde. Le verdict et sa phrase suffisent ; une ligne présente a un contenu.
     LA CONVERGENCE N'EST PAS REDITE ICI : son bandeau, juste dessous, la raconte — seule une convergence qui ATTEND
     une réponse (`converge-input`) est une décision, et elle vient du serveur. */
  const ligne = (cle, corps, nom) => (corps
    ? `<div class="rd-ligne" data-decision-ligne="${nom}"><span class="rd-quoi">${esc(tr(cle))}</span><span class="rd-corps">${corps}</span></div>` : '');
  const aDecider = [...dec.todo.map((x) => itemDecision(x)), ...dec.info.map((x) => itemDecision(x, 'muted'))].join('');
  if (!dec.verdict) {
    return `<section class="report-decision rd-clos" id="reportDecision" data-verdict="closed" aria-label="${esc(tr('report.decision.title'))}">
      <div class="rd-tete"><span class="rd-titre">${esc(tr('report.decision.title'))}</span>
        <span class="rd-verdict muted">${esc(tr(dec.closed === 'merged' ? 'report.decision.closed.merged' : 'report.decision.closed.closed'))}</span>
        <span class="rd-pourquoi muted">${esc(tr('report.decision.closed.why'))}</span>${aideDecision(dec)}</div>
      ${ligne('report.decision.l.impact', impactDecision(d, dec), 'impact')}
      ${ligne('report.decision.l.todo', aDecider, 'todo')}
    </section>`;
  }
  const v = DECISION_VERDICT[dec.verdict];
  const bloque = dec.blockers.map((x) => itemDecision(x, 'ko')).join('');
  const manque = dec.unknowns.length
    ? `<span class="rd-sous">${esc(tr('report.decision.l.unknown'))}</span>${dec.unknowns.map((x) => itemDecision(x)).join('')}` : '';
  return `<section class="report-decision rd-${v.cls}" id="reportDecision" data-verdict="${dec.verdict}" aria-label="${esc(tr('report.decision.title'))}">
    <div class="rd-tete"><span class="rd-titre">${esc(tr('report.decision.title'))}</span>
      <span class="rd-verdict ${v.cls}">${svgIco(v.ico)} ${esc(tr(v.key))}</span>
      <span class="rd-pourquoi">${esc(tr(v.pourquoi))}</span>${aideDecision(dec)}</div>
    ${ligne('report.decision.l.blockers', bloque + manque, 'blockers')}
    ${ligne('report.decision.l.impact', impactDecision(d, dec), 'impact')}
    ${ligne('report.decision.l.todo', aDecider, 'todo')}
  </section>`;
}

/* Après le rendu : un lien dont la cible n'existe pas à l'écran redevient du texte — un bouton qui ne mène
   nulle part apprend seulement à ne plus cliquer. Rappelé quand la liste des constats arrive. */
function cablerDecision() {
  $$('#reportDecision [data-decision-go]').forEach((b) => {
    const c = DECISION_CIBLES[b.dataset.decisionGo];
    const cible = c && (c.ouvrir || $(c.clic || c.vers));
    b.disabled = !cible;
    b.classList.toggle('rd-lien', !!cible);
  });
}
document.addEventListener('click', (e) => {
  const b = e.target.closest && e.target.closest('#reportDecision [data-decision-go]');
  if (!b) return;
  const c = DECISION_CIBLES[b.dataset.decisionGo];
  if (c && c.ouvrir) { c.ouvrir(b); return; }
  const cible = c && $(c.clic || c.vers);
  if (!cible) return;
  if (c.clic) { cible.click(); return; }
  cible.scrollIntoView({ block: 'center', behavior: 'smooth' });
  cible.classList.add('rd-flash');
  setTimeout(() => cible.classList.remove('rd-flash'), 1200);
});

/** Sur la carte de la liste : « prête » ou « bloquée », rien pour les deux autres verdicts — les cartes sont
 *  déjà chargées, et « inconnue » sur la moitié de la file n'apprendrait rien. */
function pastilleDecision(m) {
  const dec = m && m.decision;
  if (!dec || (dec.verdict !== 'ready' && dec.verdict !== 'blocked')) return '';
  const v = DECISION_VERDICT[dec.verdict];
  const titre = dec.verdict === 'ready' ? tr('report.decision.why.ready') : dec.blockers.map((x) => phraseDecision(x).texte).join(' · ');
  return `<span class="tag rd-pastille ${v.cls}" data-decision="${dec.verdict}" title="${esc(titre)}">${svgIco(v.ico)} ${esc(tr(v.key))}</span>`;
}

/** La règle de review que l'IA a citée pour ce constat ; rien quand elle n'en a cité aucune. */
function constatRegleHtml(r) {
  if (!r) return '';
  if (r.gone) return `<span class="tag f-regle" title="${esc(tr('review.rule.gone-title'))}">${esc(tr('review.rule.gone'))}</span>`;
  const nom = r.label || (r.content.length > 40 ? `${r.content.slice(0, 40)}…` : r.content);
  return `<span class="tag f-regle" title="${esc(tr('review.rule.chip-title', { content: r.content }))}">${esc(tr('review.rule.chip', { name: nom }))}</span>`;
}

/** L'état d'un constat, en toutes lettres. */
function etatConstatHtml(f) {
  const e = DECISION_ETAT[f.etat];
  if (!e) return '';
  /* LA RELECTURE D'UN ANCIEN CONSTAT (`review/anciens.js`) : ce que le contrôleur en a lu, quand l'état seul ne le dit pas. */
  const cle = f.etat === 'open' && f.recheck === 'present' ? 'report.decision.relu.present'
    : f.etat === 'disappeared' && f.recheck === 'fixed' ? 'report.decision.relu.fixed'
      : f.recheck === 'unsure' ? 'report.decision.relu.unsure' : '';
  const dit = (f.etat === 'refuted' || f.recheck) && f.raison ? ` — ${f.raison}` : '';
  const tip = `${tr(e.tip)}${cle ? ` ${tr(cle)}` : ''}${dit}`;
  return `<span class="tag f-etat ${e.cls}" data-f-etat="${f.etat}" title="${esc(tip)}">${esc(tr(e.key))}</span>`;
}
