'use strict';
/* Le brief du jour, dans sa fenêtre (`#briefModal`). */
// @expose briefOuvert, loadBrief, ouvrirBrief, rafraichirBrief
let dernierBrief = null;
/* Redessine le brief avec les dernières données reçues : un plugin dont la section arrive après
   coup (une liste chargée en retard) l'appelle, sans refaire la requête. */
function rafraichirBrief() { if (dernierBrief && briefOuvert()) renderBrief(dernierBrief); }
/* LA FENÊTRE. Le brief n'a plus d'onglet : il s'ouvre par-dessus l'écran courant, depuis « À faire » (le ✓ de
   l'en-tête), la palette, un rappel, ou seul à la première ouverture du jour. */
function briefOuvert() { const m = $('#briefModal'); return !!m && !m.hidden; }
function ouvrirBrief() { $('#briefModal').hidden = false; return loadBrief(); }
function fermerBrief() { $('#briefModal').hidden = true; }
$('#briefClose').addEventListener('click', fermerBrief);
fermerAuFond('#briefModal', fermerBrief, { salissable: false });
/* Un geste qui MÈNE ailleurs (ouvrir une session, un rapport, un onglet) referme la fenêtre ; écarter une ligne,
   cocher ou reporter une todo, lancer une review, déplier une section, changer de filtre, copier le daily la
   laissent ouverte.
   En phase de capture : les gestes du brief se décident sur `document`, après. */
$('#briefBox').addEventListener('click', (e) => {
  if (e.target.closest('[data-brief-hide], [data-todo-check], .todo-snooze, [data-snooze], [data-brief-chip], [data-brief-tout], [data-brief-review], [data-brief-news-vu], [data-brief-team-vu], [data-brief-news-lien], #briefNewsAll, #briefRestore, #briefCopy, #briefAbsenceHide, summary, input, select, label')) return;
  if (e.target.closest('button, a, .brief-clickable')) fermerBrief();
}, true);
/* ---------- Le brief « Aujourd'hui » ---------- */

async function loadBrief() {
  const box = $('#briefBox');
  if (!box) return;
  /* Fenêtre fermée : personne ne lit le brief, seule la pastille « À faire » de l'en-tête doit se recaler — la
     lecture légère suffit. Tous ceux qui appelaient `loadBrief()` « si le brief est à l'écran » passent par ici. */
  if (!briefOuvert()) { chargerAFaire(); return; }
  patienter(box, 4, briefTout() ? 'tout' : 'moi');
  await notesIndex();
  let d;
  try { d = await api(`/brief${briefTout() ? '' : '?moi=1'}`); } catch (err) { box.innerHTML = `<p class="err">${esc(explainError(err.message))}</p>`; return; }
  /* L'ABSENCE : « tu n'as pas ouvert Mergerie depuis 12 jours ». Mesurée sur un geste, pas sur
     le poll (voir transverse/presence.js) ; sans réponse, pas de bannière — jamais une fausse. */
  try { d.absence = await api('/periode/absence'); } catch { d.absence = null; }
  /* Le seuil du filtre « prêtes à merger » de l'onglet Reviews vient d'ICI : le brief est la
     seule source de cette règle, et les deux écrans doivent compter la même chose. */
  if (d.ready_threshold) seuilPret = Number(d.ready_threshold) || 8;
  dernierBrief = d;
  renderBrief(d);
  // La pastille de l'en-tête se recale sur ce qu'on vient de lire, sans seconde requête.
  majAFaire(d);
}

/* A/Notes 3 — LE TEXTE DU DAILY. Composé à partir de ce que le brief affiche DÉJÀ : rien
   n'est recalculé, et ce qu'on colle est donc exactement ce qu'on vient de lire. Volontairement
   pauvre — trois lignes, pas un rapport : un daily se dit en trente secondes. */
function texteDuDaily(d) {
  const l = [];
  const a = d.activity;
  if (a && (a.merged || a.opened || a.verified)) {
    l.push(`${tr('notes.brief.sec.activity')} : ${[
      a.merged ? tr('notes.brief.activity.merged', { n: a.merged, count: a.merged }) : '',
      a.opened ? tr('notes.brief.activity.opened', { n: a.opened, count: a.opened }) : '',
      a.verified ? tr('notes.brief.activity.verified', { n: a.verified, count: a.verified }) : '',
    ].filter(Boolean).join(' · ')}`);
  }
  const fresh = (d.fresh_mrs || []).length;
  const stale = (d.stale_mrs || []).length;
  if (fresh) l.push(`${tr('notes.brief.sec.fresh')} : ${fresh}`);
  if (stale) l.push(`${tr('notes.brief.sec.stale')} : ${stale}`);
  if (d.ready_to_merge) l.push(`${tr('notes.brief.sec.ready')} : ${d.ready_to_merge}`);
  const enAttente = Object.values(d.pending_sessions || {}).reduce((t, n) => t + (Number(n) || 0), 0);
  if (enAttente) l.push(`${tr('notes.brief.sec.pending')} : ${enAttente}`);
  const verifs = (d.verifications || []).length;
  if (verifs) l.push(`${tr('notes.brief.sec.verifications')} : ${verifs}`);
  return l.length ? l.join('\n') : tr('notes.brief.empty.title');
}

/* Une section vide n'est pas rendue. Un écran qui affiche sept titres dont six sous-titrés
   « rien » apprend qu'il ne s'est rien passé — ce qui n'était pas la question posée. */
function briefSection(titre, corps, { icon = 'inbox', hint = '', key = '', n = null } = {}) {
  if (!corps) return '';
  return `<section class="brief-sec"${key ? ` data-brief-key="${esc(key)}"` : ''}${n != null ? ` data-n="${Number(n) || 0}"` : ''}>
    <h3><svg class="ico"><use href="#i-${icon}"/></svg>${esc(titre)}</h3>
    ${hint ? `<p class="muted brief-hint">${esc(hint)}</p>` : ''}
    ${corps}
  </section>`;
}

/* Écarter une ligne : une croix discrète, à droite, sur CHAQUE ligne du brief, pour toujours.
   Sans confirmation — rien n'est supprimé, et « Tout réafficher » est au pied du brief. */
const briefHideBtn = (kind, ref) => `<button type="button" class="btn btn-icon btn-sm brief-hide" data-brief-hide="${kind}:${ref}" title="${esc(tr('notes.brief.hide'))}" aria-label="${esc(tr('notes.brief.hide'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>`;

/* UNE LIGNE PAR GENRE DE CONSTAT. Chaque genre a son rendu, et le même rendu sert partout où la
   ligne paraît : dans « À faire maintenant », dans sa section, dans le panneau de l'en-tête. */
const joursDepuisBrief = (iso) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 86400000));
const BRIEF_LIGNES = {
  // Un chantier où quelque chose bloque : la pastille l'ouvre, sa page dit quoi.
  chantier: (w) => `<div class="brief-item">
      <div class="brief-item-main"><div class="brief-item-title">${chantierPastillesHtml([w])}</div>
        <div class="muted">${esc(tr('chantier.ui.blocages-n', { n: w.blocages, count: w.blocages }))}</div></div>
    </div>`,
  reminder: (t) => briefTodoRow(t, true),
  todo: (t) => briefTodoRow(t, false),
  /* Une ligne de « ce qui t'attend » (`jobs/attentes.js`) : ce qui l'arrête, et le geste qui la débloque. Un lancement
     de pipeline s'ouvre depuis Supervision ; le reste, sur sa carte. Pas d'« écarter » : elle compte partout tant
     qu'on n'y a pas répondu. */
  session: (s) => `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(String(s.prompt || '').slice(0, 120))}</div>
        <div class="meta">${s.demande && s.demande.pour_moi ? `<strong class="brief-demande">${esc(tr('task.ask.for-me', { who: s.demande.par || '?' }))}</strong>${s.demande.note ? ` — ${esc(s.demande.note)}` : ''} · ` : ''}${s.avis ? `<strong class="brief-demande">${esc(tr('task.fil.avis.pour-moi', { who: s.avis.par || '?', step: s.avis.etape ? tr(`task.fil.etape.${s.avis.etape}`) : '' }))}</strong>` : esc(tr(`notes.brief.attente.${s.genre || 'question'}`))}${s.kind && s.kind !== 'code' ? ` · ${esc(tr(`notes.brief.attente.source.${s.kind}`))}` : ''}${s.detail ? ` — ${esc(s.detail)}` : ''}</div>
      </div>
      ${s.kind === 'pipeline'
    ? `<button type="button" class="btn btn-primary" data-brief-supervision>${esc(tr('notes.brief.attente.open'))}</button>`
    : `<button type="button" class="btn btn-primary" data-brief-session="${s.task_id}" data-brief-kind="${esc(s.kind || 'code')}">${esc(tr(['question', 'plan', 'avis'].includes(s.genre) ? 'notes.brief.session.go' : 'notes.brief.attente.open'))}</button>`}
    </div>`,
  verification: (v) => `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(v.lot_name || v.verifier_name || '')}${v.failed_label ? ` — <code>${esc(v.failed_label)}</code>` : ''}</div>
        ${/* Une vérification de BRANCHE n'a pas de numéro de MR : sans ce repli, sa ligne
              n'affichait que « N tests cassés », sans dire OÙ. */''}
        <div class="meta">${esc(tr('notes.brief.verif.failed', { n: v.failed, count: v.failed }))}
          ${v.targets.map((c) => (c.iid
    ? ` · !${esc(c.iid)}`
    : ` · ${esc(c.project || '')}${c.branch ? ` · ${esc(c.branch)}` : ''}`)).join('')}</div>
      </div>
      ${/* LE BRIEF PORTE L'ACTION, PAS SEULEMENT LE LIEN. Une action par ligne — celle qui la
             ferme —, jamais deux. */''}
      <button type="button" class="btn btn-primary" data-brief-verif-fix="${v.verification_id}" title="${esc(tr('notes.brief.verif.fix-title'))}">${esc(tr('notes.brief.verif.fix'))}</button>
      <button type="button" class="btn" data-brief-verif="${v.verification_id}">${esc(tr('notes.brief.verif.go'))}</button>
      ${briefHideBtn('verification', v.verification_id)}
    </div>`,
  fresh: (m) => `<div class="brief-item brief-clickable" data-brief-mr="${m.id}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${m.iid} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)}${m.author ? ` · ${esc(m.author)}` : ''}</div>
      </div>
      <button type="button" class="btn btn-primary" data-brief-review="${m.id}" data-iid="${esc(m.iid)}">${esc(tr('mr.btn.review'))}</button>
      ${briefHideBtn('mr', m.id)}
    </div>`,
  /* ON T'ATTEND : une merge request où ma relecture est demandée. Clic : sa carte si elle est à relire, son
     rapport sinon. « Reviewer » seulement tant qu'elle n'a pas de rapport. */
  waiting: (m) => `<div class="brief-item brief-clickable" data-brief-attendue="${m.id}" data-status="${esc(m.status || '')}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${esc(m.iid)} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)}${m.author ? ` · <strong class="brief-demande">${esc(tr('notes.brief.waiting.who', { who: m.author }))}</strong>` : ''}${m.created_at ? ` · ${esc(tr('mr.croise.opened', { age: depuis(m.created_at) }))}` : ''}</div>
      </div>
      ${m.status === 'to_review' ? `<button type="button" class="btn btn-primary" data-brief-review="${m.id}" data-iid="${esc(m.iid)}">${esc(tr('mr.btn.review'))}</button>` : ''}
      ${briefHideBtn('mr', m.id)}
    </div>`,
  /* DU NOUVEAU SUR MES MERGE REQUESTS : ce qui est arrivé, puis sur laquelle. Ouvrir la ligne (ou la forge) marque
     comme vues toutes les nouvelles de cette merge request ; la croix, celle-ci seulement. Une merge request
     mergée ou fermée n'a plus de carte : il reste le lien vers la forge. */
  news: (x) => `<div class="brief-item${x.closed ? '' : ' brief-clickable'}" data-brief-news="${x.id}"${x.closed ? '' : ` data-brief-news-mr="${x.mr_id}" data-status="${esc(x.status || '')}"`}>
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(briefNouvelleTexte(x))}</div>
        <div class="meta">!${esc(x.iid)} — ${esc(String(x.title || '').slice(0, 80))} · ${esc(x.project)} · <span data-when="${esc(x.at || '')}">${esc(depuis(x.at))}</span></div>
      </div>
      ${x.web_url ? `<a class="btn btn-sm" href="${esc(safeUrl(x.web_url))}" target="_blank" rel="noopener noreferrer" data-brief-news-lien="${x.mr_id}">${svgIco('external')}<span>${esc(tr('notes.brief.news.forge'))}</span></a>` : ''}
      <button type="button" class="btn btn-icon btn-sm brief-hide" data-brief-news-vu="${x.id}" title="${esc(tr('notes.brief.news.seen'))}" aria-label="${esc(tr('notes.brief.news.seen'))}"><svg class="ico ico-sm"><use href="#i-check"/></svg></button>
    </div>`,
  /* UNE NOUVELLE D'ÉQUIPE (`notes/equipe.js`) : un collègue a repris ma session, y a répondu, a touché une règle, a
     relu ma merge request. Même ligne, même coche ; le clic mène à l'objet et marque la ligne comme vue. */
  team: (x) => `<div class="brief-item brief-clickable" data-brief-team="${esc(x.cle)}"${x.task_id ? ` data-team-task="${x.task_id}" data-team-kind="${esc(x.task_kind || 'code')}"` : ''}${x.mr_id ? ` data-team-mr="${x.mr_id}" data-status="${esc(x.status || '')}"` : ''}${x.rule_id ? ' data-team-regle="1"' : ''}>
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(briefEquipeTexte(x))}</div>
        <div class="meta">${x.iid ? `!${esc(x.iid)} — ` : ''}${esc(String(x.title || '').slice(0, 80))}${x.project ? ` · ${esc(x.project)}` : ''} · <span data-when="${esc(x.at || '')}">${esc(depuis(x.at))}</span></div>
      </div>
      <button type="button" class="btn btn-icon btn-sm brief-hide" data-brief-team-vu="${esc(x.cle)}" title="${esc(tr('notes.brief.news.seen'))}" aria-label="${esc(tr('notes.brief.news.seen'))}"><svg class="ico ico-sm"><use href="#i-check"/></svg></button>
    </div>`,
  /* CORRIGÉ AVANT LE MERGE : une merge request mergée cette semaine, et ce que la review y a fait corriger. Clic :
     son rapport, où les constats résolus se lisent un par un. */
  gain: (m) => `<div class="brief-item brief-clickable" data-brief-mr="${m.id}" data-brief-gain="${m.id}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${esc(m.iid)} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)} · <span class="tag brief-gain">${esc(briefGainTexte(m))}</span>${m.merged_at ? ` · ${esc(tr('notes.brief.gains.merged', { age: depuis(m.merged_at) }))}` : ''}</div>
      </div>
      ${briefHideBtn('mr', m.id)}
    </div>`,
  stale: (m) => `<div class="brief-item brief-clickable" data-brief-mr="${m.id}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${m.iid} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)} · ${esc(tr('notes.brief.stale.line', { n: m.days, count: m.days }))}</div>
      </div>
      ${briefHideBtn('mr', m.id)}
    </div>`,
  /* LES MR QUI SE CROISENT : une ligne par paire, les plus anciennes d'abord. Clic : Reviews
     filtré sur le dépôt, les deux merge requests en tête. On écarte une paire, pas un dépôt. */
  croise: (p) => `<div class="brief-item brief-clickable" data-brief-croise="${p.a_id},${p.b_id}" data-project="${esc(p.project)}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${esc(p.a_iid)} ↔ !${esc(p.b_iid)}</div>
        <div class="meta">${esc(p.project)} · ${esc(tr('mr.croise.files', { n: p.shared, count: p.shared }))}${p.since ? ` · ${esc(joursDepuisBrief(p.since) ? tr('notes.brief.overlaps.since', { n: joursDepuisBrief(p.since), count: joursDepuisBrief(p.since) }) : tr('notes.brief.overlaps.today'))}` : ''}</div>
      </div>
      ${briefHideBtn('croisement', p.key)}
    </div>`,
  /* LES MR SANS TEST : clic, la merge request dans Reviews ; écartée sur un SHA. */
  sansTest: (m) => `<div class="brief-item brief-clickable" data-brief-notest="${m.mr_id}" data-status="${esc(m.status || '')}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${esc(m.iid)} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)} · ${esc(tr('mr.size.files', { n: m.code, count: m.code }))} · <span class="tag tests alert">${esc(tr('mr.tests.none'))}</span>${m.created_at ? ` · ${esc(tr('mr.croise.opened', { age: depuis(m.created_at) }))}` : ''}</div>
      </div>
      ${briefHideBtn('sanstest', m.key)}
    </div>`,
  deps: (m) => `<div class="brief-item brief-clickable" data-brief-deps="${m.mr_id}" data-status="${esc(m.status || '')}">
      <div class="brief-item-main">
        <div class="brief-item-title">!${esc(m.iid)} — ${esc(m.title || '')}</div>
        <div class="meta">${esc(m.project)} · <span class="tag deps alert">${esc(tr('mr.deps.added', { n: m.added, count: m.added }))}${m.unknown ? ` · ${esc(tr('mr.deps.unknown', { n: m.unknown, count: m.unknown }))}` : ''}${m.recent ? ` · ${esc(tr('mr.deps.recent', { n: m.recent, count: m.recent }))}` : ''}${m.major ? ` · ${esc(tr('mr.deps.major', { n: m.major, count: m.major }))}` : ''}</span>${m.created_at ? ` · ${esc(tr('mr.croise.opened', { age: depuis(m.created_at) }))}` : ''}</div>
      </div>
      ${briefHideBtn('dependance', m.key)}
    </div>`,
  /* LES SESSIONS QUI ATTENDENT UN GESTE : lancer, pousser, créer la MR. Des nombres, pas des
     listes — le détail vit dans Dev IA. */
  sess: ({ cle, n }) => `<div class="brief-item brief-clickable" data-brief-sess="${cle}">
      <div class="brief-item-main"><div class="brief-item-title">${esc(tr(`notes.brief.sess.${cle.replace('_', '-')}`, { n, count: n }))}</div></div>
      <button type="button" class="btn btn-primary" data-brief-sess-go="${cle}">${esc(tr(`notes.brief.sess.${cle.replace('_', '-')}.action`))}</button>
      ${briefHideBtn('sess', cle)}
    </div>`,
  /* CE QUE LES AGENTS ONT PRODUIT PENDANT LA NUIT, et ce qui ATTEND — un run arrêté sur une
     question, une connaissance à valider. */
  agent: (a) => {
    const bouton = a.kind === 'note_page'
      ? `<button type="button" class="btn btn-primary" data-brief-agent-page="${a.page_id}">${esc(tr('agents.brief.open-page'))}</button>`
      : (a.kind === 'pending'
        ? `<button type="button" class="btn btn-primary" data-brief-agent-review="${a.agent_id}">${esc(tr('agents.btn.review'))}</button>`
        : `<button type="button" class="btn" data-brief-session="${a.task_id}">${esc(tr('notes.brief.session.go'))}</button>`);
    return `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(tr(`agents.brief.kind.${a.kind}`, { name: a.name || '', title: a.title || '' }))}</div>
        <div class="meta">${esc(a.name || '')}${a.at ? ` · ${esc(fmtDateTime(a.at))}` : ''}</div>
      </div>
      ${bouton}
      ${briefHideBtn('agent', a.hide)}
    </div>`;
  },
  /* B11 — CE QUE JE PEUX MERGER MAINTENANT : un nombre et une porte. Rien n'est mergé d'ici. */
  ready: ({ n, seuil }) => `<div class="brief-item">
      <div class="brief-item-main"><div class="brief-item-title">${esc(tr('notes.brief.ready', { n, count: n }))}</div>
        <div class="brief-item-meta muted">${esc(tr('notes.brief.ready.hint', { seuil }))}</div></div>
      <button type="button" class="btn btn-primary" data-brief-pretes>${esc(tr('notes.brief.ready.go'))}</button>
      ${briefHideBtn('section', 'ready')}
    </div>`,
  /* LES REMARQUES ÉCRITES ET JAMAIS ENVOYÉES — les plus anciennes d'abord ; le bouton ouvre le
     viewer, là où elles s'envoient. */
  draft: (b) => `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">!${b.iid} — ${esc(String(b.title || '').slice(0, 80))}</div>
        <div class="brief-item-meta muted">${esc(b.project)} · ${esc(tr('notes.brief.drafts.n', { n: b.n, count: b.n }))}
          · <span data-when="${esc(b.depuis || '')}">${esc(depuis(b.depuis))}</span></div>
      </div>
      <button type="button" class="btn btn-primary" data-brief-drafts="${b.mr_id}">${esc(tr('notes.brief.drafts.go'))}</button>
      ${briefHideBtn('brouillon', b.hide)}
    </div>`,
  /* LES SUIVIS ÉCRITS ET JAMAIS ENVOYÉS. Ceux qui partent tout seuls sont dits comme tels. */
  followup: (f) => `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(f.texte)}</div>
        <div class="brief-item-meta muted">${esc(f.label)}${f.auto ? ` · ${esc(tr('notes.brief.followups.auto'))}` : ''}</div>
      </div>
      <button type="button" class="btn btn-primary" data-brief-session="${f.id}" data-brief-kind="${esc(f.kind)}">${esc(tr('notes.brief.session.go'))}</button>
      ${briefHideBtn('suivi', f.hide)}
    </div>`,
  /* B14 — CE QUE GIT A LAISSÉ EN PLAN : un merge à moitié fait, une opération en échec. */
  git: (g) => (g.kind === 'merge' ? `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(g.source)} → ${esc(g.target)}</div>
        <div class="brief-item-meta muted">${esc(g.project)} · ${esc(tr(`git.merge.status.${g.status}`))}
          · <span data-when="${esc(g.at || '')}">${esc(depuis(g.at))}</span></div>
      </div>
      <button type="button" class="btn btn-primary" data-brief-merge="${g.merge_id}">${esc(tr('notes.brief.git.merge.go'))}</button>
      ${briefHideBtn('git', g.hide)}
    </div>` : `<div class="brief-item">
      <div class="brief-item-main">
        <div class="brief-item-title">${esc(tr('notes.brief.git.failed', { n: g.n, count: g.n }))} — <code>${esc(g.ref)}</code></div>
        <div class="brief-item-meta muted">${esc(g.project)}${g.error ? ` · ${esc(g.error)}` : ''}
          · <span data-when="${esc(g.at || '')}">${esc(depuis(g.at))}</span></div>
      </div>
      <button type="button" class="btn" data-brief-gitop="${esc(g.project)}">${esc(tr('notes.brief.git.op.go'))}</button>
      ${briefHideBtn('git', g.hide)}
    </div>`),
};

/* Ce qu'une nouvelle d'équipe dit, en une phrase. */
function briefEquipeTexte(x) {
  const who = x.qui || '';
  const n = Number(x.n) || 1;
  if (x.genre === 'reponse') return tr('notes.brief.team.reponse', { who, n, count: n });
  if (x.genre === 'review') return x.note == null ? tr('notes.brief.team.review', { who }) : tr('notes.brief.team.review.note', { who, note: Number(x.note).toLocaleString(I18Nrt.currentLocale(), { maximumFractionDigits: 1 }) });
  return tr(`notes.brief.team.${x.genre === 'regle_ajoutee' ? 'regle-ajoutee' : (x.genre === 'regle_modifiee' ? 'regle-modifiee' : 'reprise')}`, { who });
}

/* « 1 défaut bloquant, 1 défaut majeur » : ce que la review a fait corriger avant le merge (`review/gain.js`). */
function briefGainTexte(g) {
  return [
    g.blocker ? tr('review.gain.blocker', { n: g.blocker, count: g.blocker }) : '',
    g.major ? tr('review.gain.major', { n: g.major, count: g.major }) : '',
  ].filter(Boolean).join(', ');
}

/* Ce qu'une nouvelle dit, en une phrase. Le nom manque quand la forge ne l'a pas donné : la phrase s'en passe. */
function briefNouvelleTexte(x) {
  const qui = String(x.qui || '').trim();
  const n = Number(x.n) || 1;
  if (x.genre === 'remarque') return qui ? tr('notes.brief.news.remarque', { n, count: n, who: qui }) : tr('notes.brief.news.remarque.anonyme', { n, count: n });
  if (x.genre === 'approuvee') return tr('notes.brief.news.approuvee', { who: qui });
  if (x.genre === 'mergee' || x.genre === 'fermee') {
    const base = qui ? tr(`notes.brief.news.${x.genre}.par`, { who: qui }) : tr(`notes.brief.news.${x.genre}`);
    // Mergée : ce que la review y a fait corriger avant, quand il y a quelque chose à dire.
    return x.gain && briefGainTexte(x.gain) ? `${base} — ${tr('notes.brief.news.gain', { what: briefGainTexte(x.gain) })}` : base;
  }
  return tr(`notes.brief.news.${x.genre === 'ci_rouge' ? 'ci-rouge' : 'ci-verte'}`);
}

/* « À FAIRE MAINTENANT » : les cinq lignes choisies par le serveur (`notes/brief.js`), dans son
   ordre — ce que coûte l'oubli. Servi aussi au panneau de l'en-tête. */
function briefMaintenantHtml(d) {
  return (d.now || []).map((x) => (BRIEF_LIGNES[x.type] ? BRIEF_LIGNES[x.type](x.item) : '')).join('');
}

/* Les sections dépliées, retenues d'un jour à l'autre : celui qui lit toujours « MR dormantes »
   la retrouve ouverte. */
const BRIEF_OUVERTES_CLE = 'mergerie_brief_ouvertes';
function briefOuvertes() {
  try { return new Set(JSON.parse(localStorage.getItem(BRIEF_OUVERTES_CLE) || '[]')); } catch { return new Set(); }
}
function briefBasculer(cle) {
  const o = briefOuvertes();
  if (o.has(cle)) o.delete(cle); else o.add(cle);
  try { localStorage.setItem(BRIEF_OUVERTES_CLE, JSON.stringify([...o])); } catch { /* stockage indisponible */ }
  return o.has(cle);
}
/* « Les miennes » par défaut ; « toute l'équipe » se choisit et se retient. */
const BRIEF_TOUT_CLE = 'mergerie_brief_tout';
function briefTout() { try { return localStorage.getItem(BRIEF_TOUT_CLE) === '1'; } catch { return false; } }

/* L'extrait de « ce qui t'attend », et le lien vers la liste entière quand il en reste : Supervision. Une ligne déjà
   reprise en tête du brief n'est pas répétée, mais le lien compte tout. */
function briefAttentes(d, lignes) {
  const total = Number(d.attentes_total) || 0;
  const montrees = (d.sessions || []).length;
  if (!lignes && !(total > montrees)) return lignes;
  const tout = total > montrees ? `<div class="brief-item"><div class="brief-item-main muted">${esc(tr('notes.brief.attente.more', { n: total - montrees, count: total - montrees }))}</div>
      <button type="button" class="btn" data-brief-supervision>${esc(tr('notes.brief.attente.all', { n: total }))}</button></div>` : '';
  return lignes + tout;
}

function renderBrief(d) {
  const box = $('#briefBox');
  const jour = new Date(d.date).toLocaleDateString(I18Nrt.currentLocale(), {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  /* Une ligne reprise dans « À faire maintenant » (`in_now`) n'est pas répétée dans sa section. */
  // …ni une merge request fraîche déjà dite dans « On t'attend ».
  const restants = (xs) => (xs || []).filter((x) => !x.in_now && !x.in_waiting);
  const liste = (xs, f) => restants(xs).map(f).join('');
  const enTete = (type) => (d.now || []).filter((x) => x.type === type).map((x) => x.item);
  const ps = { ...(d.pending_sessions || {}) };
  for (const x of enTete('sess')) ps[x.cle] = 0;
  const pretes = enTete('ready').length ? 0 : d.ready_to_merge;
  const attentes = ['to_run', 'to_push', 'to_mr'].filter((k) => ps[k] > 0).map((cle) => BRIEF_LIGNES.sess({ cle, n: ps[cle] })).join('');

  /* B7 — LE BRIEF SIGNALE LE NETTOYAGE quand il y a vraiment de quoi. En dessous de dix, ce
     serait un rappel de plus pour trois branches : le bouton de l'onglet Git suffit. */
  const cachees = new Set(d.hidden_sections || []);
  const branches = (brMergees.total >= 10 && !cachees.has('cleanup')) ? `<div class="brief-item">
      <div class="brief-item-main"><div class="brief-item-title">${esc(tr('notes.brief.branches', { n: brMergees.total, count: brMergees.total }))}</div></div>
      <button type="button" class="btn btn-primary" data-brief-branches>${esc(tr('notes.brief.branches.go'))}</button>
      ${briefHideBtn('section', 'cleanup')}
    </div>` : '';

  const a = d.activity;
  const activite = a ? `<div class="brief-item"><p class="brief-activity brief-item-main">${[
    a.merged ? esc(tr('notes.brief.activity.merged', { n: a.merged, count: a.merged })) : '',
    a.opened ? esc(tr('notes.brief.activity.opened', { n: a.opened, count: a.opened })) : '',
    a.verified ? esc(tr('notes.brief.activity.verified', { n: a.verified, count: a.verified })) : '',
  ].filter(Boolean).join(' · ')}</p>${briefHideBtn('section', 'activity')}</div>` : '';

  /* LE RESTE : chaque section garde son contenu, mais se lit d'abord comme un COMPTEUR. Repliée
     par défaut — un clic sur son compteur la déplie, et elle le reste. Les sections des plugins
     suivent la même règle (repérées après coup, plus bas). */
  const n = (xs) => restants(xs).length;
  const reste = [
    briefSection(tr('notes.brief.sec.reminders'), liste(d.reminders, BRIEF_LIGNES.reminder), { icon: 'clock', key: 'reminders', n: n(d.reminders) }),
    briefSection(tr('notes.brief.sec.todos'), liste(d.todos, BRIEF_LIGNES.todo), { icon: 'check', key: 'todos', n: n(d.todos) }),
    briefSection(tr('notes.brief.sec.sessions'), briefAttentes(d, liste(d.sessions, BRIEF_LIGNES.session)), { icon: 'bot', key: 'sessions', n: Math.max(0, (Number(d.attentes_total) || 0) - (d.sessions || []).filter((x) => x.in_now).length) }),
    briefSection(tr('chantier.brief.titre'), liste(d.chantiers, BRIEF_LIGNES.chantier), { icon: 'target', hint: tr('chantier.brief.hint'), key: 'chantiers', n: n(d.chantiers) }),
    briefSection(tr('notes.brief.sec.verifications'), liste(d.verifications, BRIEF_LIGNES.verification), { icon: 'alert', key: 'verifications', n: n(d.verifications) }),
    briefSection(tr('notes.brief.sec.drafts'), liste(d.drafts, BRIEF_LIGNES.draft), { icon: 'doc', hint: tr('notes.brief.drafts.hint'), key: 'drafts', n: n(d.drafts) }),
    briefSection(tr('notes.brief.sec.followups'), liste(d.followups, BRIEF_LIGNES.followup), { icon: 'repeat', hint: tr('notes.brief.followups.hint'), key: 'followups', n: n(d.followups) }),
    briefSection(tr('notes.brief.sec.pending'), attentes, { icon: 'bot', hint: tr('notes.brief.pending.hint'), key: 'pending', n: ['to_run', 'to_push', 'to_mr'].reduce((t, k) => t + (ps[k] > 0 ? ps[k] : 0), 0) }),
    briefSection(tr('notes.brief.sec.git'), liste(d.git, BRIEF_LIGNES.git), { icon: 'branch', hint: tr('notes.brief.git.hint'), key: 'git', n: n(d.git) }),
    briefSection(tr('agents.brief.title'), liste(d.agents, BRIEF_LIGNES.agent), { icon: 'zap', hint: tr('agents.brief.hint'), key: 'agents', n: n(d.agents) }),
    briefSection(tr('notes.brief.sec.waiting'), liste(d.waiting, BRIEF_LIGNES.waiting), { icon: 'users', hint: tr('notes.brief.waiting.hint'), key: 'waiting', n: Math.max(0, (Number(d.waiting_total) || 0) - (d.waiting || []).filter((x) => x.in_now).length) }),
    briefSection(tr('notes.brief.sec.fresh'), liste(d.fresh_mrs, BRIEF_LIGNES.fresh), { icon: 'merge', hint: tr('notes.brief.fresh.hint'), key: 'fresh', n: n(d.fresh_mrs) }),
    briefSection(tr('notes.brief.sec.stale'), liste(d.stale_mrs, BRIEF_LIGNES.stale), { icon: 'clock', hint: tr('notes.brief.stale.hint', { n: d.stale_days }), key: 'stale', n: n(d.stale_mrs) }),
    briefSection(tr('notes.brief.sec.overlaps'), liste(d.overlaps, BRIEF_LIGNES.croise), { icon: 'branch', hint: tr('notes.brief.overlaps.hint'), key: 'overlaps', n: n(d.overlaps) }),
    briefSection(tr('notes.brief.sec.no-tests'), liste(d.no_tests, BRIEF_LIGNES.sansTest), { icon: 'check', hint: tr('notes.brief.no-tests.hint'), key: 'no-tests', n: n(d.no_tests) }),
    briefSection(tr('notes.brief.sec.new-deps'), liste(d.new_deps, BRIEF_LIGNES.deps), { icon: 'inbox', hint: tr('notes.brief.new-deps.hint'), key: 'new-deps', n: n(d.new_deps) }),
    briefSection(tr('notes.brief.sec.ready'), pretes ? BRIEF_LIGNES.ready({ n: pretes, seuil: d.ready_threshold }) : '', { icon: 'merge', key: 'ready', n: pretes }),
    briefSection(tr('notes.brief.sec.cleanup'), branches, { icon: 'branch', key: 'cleanup', n: branches ? brMergees.total : 0 }),
    briefSection(tr('notes.brief.sec.gains'), liste(d.gains, BRIEF_LIGNES.gain), { icon: 'check', hint: tr('notes.brief.gains.hint'), key: 'gains', n: n(d.gains) }),
    briefSection(tr('notes.brief.sec.activity'), activite, { icon: 'chart', key: 'activity' }),
    // Les sections des plugins, après celles du cœur.
    pluginsBriefSections(d, cachees),
  ].join('');

  /* DU NOUVEAU SUR MES MERGE REQUESTS, AVANT TOUT LE RESTE : c'est ce que j'ignore encore en ouvrant. Absent
     quand il n'y a rien — un bloc vide chaque matin apprendrait à ne plus le lire. */
  const nvx = d.news || [];
  const nvxEquipe = d.team_news || [];
  const nvxPlus = Math.max(0, (Number(d.news_total) || 0) - nvx.length);
  const blocNouvelles = (nvx.length || nvxEquipe.length) ? `<section class="brief-sec brief-news" data-brief-news-bloc>
      <h3><svg class="ico"><use href="#i-bell"/></svg>${esc(tr('notes.brief.news.title'))}<span class="spacer"></span>
        <button type="button" class="btn btn-sm" id="briefNewsAll">${esc(tr('notes.brief.news.seen-all'))}</button></h3>
      <p class="muted brief-hint">${esc(nvxPlus ? tr('notes.brief.news.more', { n: nvxPlus, count: nvxPlus }) : tr('notes.brief.news.hint'))}</p>
      ${nvx.map(BRIEF_LIGNES.news).join('')}
      ${nvxEquipe.map(BRIEF_LIGNES.team).join('')}
    </section>` : '';

  const maintenant = briefMaintenantHtml(d);
  const plus = Math.max(0, (d.now_total || 0) - (d.now || []).length);
  const blocMaintenant = maintenant ? `<section class="brief-sec brief-now" data-brief-now>
      <h3><svg class="ico"><use href="#i-zap"/></svg>${esc(tr('notes.brief.now.title'))}</h3>
      <p class="muted brief-hint">${esc(plus ? tr('notes.brief.now.more', { n: plus, count: plus }) : tr('notes.brief.now.hint'))}</p>
      ${maintenant}
    </section>` : (reste ? `<p class="brief-now-calme muted" data-brief-now-empty>${svgIco('check')} ${esc(tr('notes.brief.now.empty'))}</p>` : '');

  const absence = d.absence && d.absence.banner ? `<div class="notes-periode-banner">
      ${svgIco('clock')}<span class="notes-periode-banner-text">${esc(d.absence.explicit
    ? tr('notes.periode.banner.explicit', { n: d.absence.days, count: d.absence.days, date: fmtDate(d.absence.depart) })
    : tr('notes.periode.banner', { n: d.absence.days, count: d.absence.days }))}</span>
      <button type="button" class="btn btn-primary btn-sm" id="briefAbsenceGo">${esc(tr('notes.periode.banner.go'))}</button>
      <button type="button" class="btn btn-icon btn-sm brief-hide" id="briefAbsenceHide" title="${esc(tr('notes.brief.hide'))}" aria-label="${esc(tr('notes.brief.hide'))}"><svg class="ico ico-sm"><use href="#i-close"/></svg></button>
    </div>` : '';
  /* « LES MIENNES / TOUTE L'ÉQUIPE » — proposé seulement si l'identité sur la forge est connue. */
  const tout = briefTout();
  const filtre = d.mine_available ? `<div class="chips brief-filtre" role="group" aria-label="${esc(tr('notes.brief.mine.label'))}">
      <button type="button" class="chip${tout ? '' : ' active'}" aria-pressed="${tout ? 'false' : 'true'}" data-brief-tout="0" title="${esc(tr('notes.brief.mine.title'))}">${esc(tr('notes.brief.mine'))}</button>
      <button type="button" class="chip${tout ? ' active' : ''}" aria-pressed="${tout ? 'true' : 'false'}" data-brief-tout="1">${esc(tr('notes.brief.all'))}</button>
    </div>` : '';
  box.innerHTML = `${absence}<header class="brief-head">
      <div class="brief-hello">${esc(tr('notes.brief.hello'))}</div>
      <div class="brief-date">${esc(jour)}</div>
      <span class="spacer"></span>
      <div class="brief-head-actions">
      ${filtre}
      ${/* A/Notes 3 — LE DAILY : cinq lignes de texte brut, prêtes à coller. */''}
      <button type="button" class="btn btn-sm" id="briefCopy" title="${esc(tr('notes.brief.copy.title'))}">${svgIco('copy')}${esc(tr('notes.brief.copy'))}</button>
      </div>
    </header>
    ${blocNouvelles}
    ${maintenant || reste ? `${blocMaintenant}
    ${reste ? `<div class="brief-reste" role="group" aria-label="${esc(tr('notes.brief.rest'))}"><span class="brief-reste-titre muted">${esc(tr('notes.brief.rest'))}</span><span class="brief-reste-chips"></span></div>
    <div class="brief-reste-secs">${reste}</div>` : ''}`
    : (blocNouvelles ? '' : emptyState({ icon: 'check', title: esc(tr('notes.brief.empty.title')), text: esc(tr('notes.brief.empty.text')) }))}
    ${d.hidden_count ? `<p class="brief-hidden-foot muted">${esc(tr('notes.brief.hidden', { n: d.hidden_count, count: d.hidden_count }))}
      <button type="button" class="btn btn-sm" id="briefRestore">${esc(tr('notes.brief.restore'))}</button></p>` : ''}`;
  briefCompteurs(box);
  const btnAbsence = $('#briefAbsenceGo');
  if (btnAbsence) btnAbsence.addEventListener('click', () => ouvrirPeriodeDepuis(d.absence.last_seen, d.absence.last_periode));
  const btnAbsenceHide = $('#briefAbsenceHide');
  if (btnAbsenceHide) btnAbsenceHide.addEventListener('click', async () => {
    try { await api('/periode/absence/dismiss', { method: 'POST' }); loadBrief(); } catch (err) { toast(explainError(err.message), true); }
  });
  const btnCopie = $('#briefCopy');
  if (btnCopie) {
    btnCopie.addEventListener('click', () => {
      copyText(texteDuDaily(d), null);
      toast(tr('notes.brief.copied'));
    });
  }
}

/* Les compteurs du reste, lus sur les sections RENDUES — celles du cœur comme celles des plugins,
   dont le brief ne connaît que le HTML. Une section repliée est cachée, pas retirée : ses gestes
   restent à portée d'un clic. */
function briefCompteurs(box) {
  const chips = box.querySelector('.brief-reste-chips');
  if (!chips) return;
  const ouvertes = briefOuvertes();
  const secs = [...box.querySelectorAll('.brief-reste-secs > .brief-sec')];
  chips.innerHTML = secs.map((sec) => {
    if (!sec.dataset.briefKey && sec.dataset.pluginBrief) sec.dataset.briefKey = `plugin:${sec.dataset.pluginBrief}`;
    const cle = sec.dataset.briefKey || '';
    const ouverte = ouvertes.has(cle);
    sec.hidden = !ouverte;
    const titre = (sec.querySelector('h3') || {}).textContent || '';
    const n = sec.dataset.n != null && sec.dataset.n !== '' ? Number(sec.dataset.n) : sec.querySelectorAll('.brief-item').length;
    return `<button type="button" class="chip brief-chip${ouverte ? ' active' : ''}" data-brief-chip="${esc(cle)}" aria-expanded="${ouverte}">${esc(titre.trim())}${n ? ` <span class="brief-chip-n">${n}</span>` : ''}</button>`;
  }).join('');
}

// Une ligne de todo dans le brief : cochable et snoozable sur place — c'est tout l'intérêt
// d'un brief, agir sans changer d'écran.
function briefTodoRow(t, avecSnooze) {
  return `<div class="brief-item todo-row" data-todo="${t.id}">
    <input type="checkbox" class="todo-check" data-todo-check="${t.id}" aria-label="${esc(tr('notes.todo.done'))}" />
    <div class="brief-item-main">
      <div class="brief-item-title">${esc(t.title)}</div>
      <div class="meta">${todoPrioBadge(t.priority)}${todoDueHtml(t)}${todoLinkHtml(t)}${todoEtatMr(t)}${todoEtatTicket(t)}</div>
    </div>
    ${avecSnooze ? todoSnoozeHtml(t.id) : ''}
    ${briefHideBtn('todo', t.id)}
  </div>`;
}

/* Les deux pastilles du menu Notes, calculées depuis les todos ouvertes déjà en mémoire :
   ROUGE = ce qui presse, BLEU = le reste à faire. Leur somme est le nombre de todos à faire.

   « Presse » n'est pas seulement la priorité haute : une todo normale dont l'échéance est
   dépassée depuis trois jours réclame autant. Compter la seule priorité aurait laissé le
   retard invisible dans le menu — et le retard est précisément ce qu'on vient d'oublier.
   La bulle énumère la composition, pour qu'un chiffre qui ne correspond pas au nombre de
   pastilles « Haute » s'explique de lui-même. */
function majBadgeNotes() {
  const rouge = $('#navTodoUrgent');
  const bleu = $('#navCountNotes');
  if (!rouge || !bleu) return;
  const maintenant = Date.now();
  const ouvertes = NOTES.open || [];
  const enRetard = ouvertes.filter((t) => t.due_at && new Date(t.due_at).getTime() <= maintenant);
  const hautes = ouvertes.filter((t) => t.priority === 'high' && !enRetard.includes(t));
  const urgentes = enRetard.length + hautes.length;
  const reste = ouvertes.length - urgentes;

  const poser = (el, n, bulle) => {
    el.hidden = !n;
    el.textContent = String(n);
    el.dataset.tip = bulle;
    /* `title = ''` et non l'absence de title : sur un enfant, un title VIDE empêche le
       navigateur de remonter à celui du bouton parent — sans ça, survoler le chiffre
       afficherait « Notes, todos et rappels… » par-dessus notre bulle. */
    el.title = '';
    el.setAttribute('aria-label', bulle);
  };
  poser(rouge, urgentes, [
    enRetard.length ? tr('nav.todos.late', { n: enRetard.length, count: enRetard.length }) : '',
    hautes.length ? tr('nav.todos.high', { n: hautes.length, count: hautes.length }) : '',
  ].filter(Boolean).join(' · '));
  poser(bleu, reste, tr('nav.todos.rest', { n: reste, count: reste }));
}

document.addEventListener('click', async (e) => {
  // Un compteur du reste : déplie ou replie sa section, et s'en souvient.
  const chip = e.target.closest && e.target.closest('[data-brief-chip]');
  if (chip) {
    const cle = chip.dataset.briefChip;
    const ouverte = briefBasculer(cle);
    const sec = [...document.querySelectorAll('#briefBox .brief-reste-secs > .brief-sec')].find((x) => x.dataset.briefKey === cle);
    if (sec) sec.hidden = !ouverte;
    chip.classList.toggle('active', ouverte);
    chip.setAttribute('aria-expanded', String(ouverte));
    return;
  }
  const bt = e.target.closest && e.target.closest('[data-brief-tout]');
  if (bt) {
    try { localStorage.setItem(BRIEF_TOUT_CLE, bt.dataset.briefTout); } catch { /* stockage indisponible */ }
    loadBrief();
    return;
  }
  /* La croix EST dans une ligne cliquable (une MR ouvre son rapport) : elle se teste donc en
     premier, sinon écarter une ligne l'ouvrirait en même temps. */
  const h = e.target.closest && e.target.closest('[data-brief-hide]');
  if (h) {
    const [kind, ...reste] = h.dataset.briefHide.split(':');
    try {
      await busy(h, () => api('/brief/hidden', { method: 'POST', body: { kind, ref: reste.join(':') } }));
      toast(tr('toast.brief-ecarte')); loadBrief();
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  /* Les nouvelles de mes merge requests. La coche et « tout marquer comme vu » se testent AVANT la ligne, qui est
     cliquable ; le lien vers la forge s'ouvre tout seul, on marque seulement ce qu'il vient de montrer. */
  const nv = e.target.closest && e.target.closest('[data-brief-news-vu], #briefNewsAll, [data-brief-news-lien]');
  if (nv) {
    const body = nv.id === 'briefNewsAll' ? { all: true }
      : (nv.dataset.briefNewsLien ? { mr_id: Number(nv.dataset.briefNewsLien) } : { id: Number(nv.dataset.briefNewsVu) });
    try { await api('/brief/news/seen', { method: 'POST', body }); loadBrief(); } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  const tv = e.target.closest && e.target.closest('[data-brief-team-vu]');
  if (tv) {
    try { await api('/brief/news/seen', { method: 'POST', body: { cle: tv.dataset.briefTeamVu } }); loadBrief(); } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  const te = e.target.closest && e.target.closest('[data-brief-team]');
  if (te) {
    try { await api('/brief/news/seen', { method: 'POST', body: { cle: te.dataset.briefTeam } }); } catch { /* la ligne reviendra : on ouvre quand même */ }
    if (te.dataset.teamTask) ouvrirSession(te.dataset.teamTask, te.dataset.teamKind || 'code');
    else if (te.dataset.teamMr) allerALaMr(Number(te.dataset.teamMr), te.dataset.status);
    else if (te.dataset.teamRegle) { const o = $('nav button[data-tab="admin"]'); if (o) o.click(); showAdminSub('rules'); }
    return;
  }
  const nm = e.target.closest && e.target.closest('[data-brief-news-mr]');
  if (nm) {
    const id = Number(nm.dataset.briefNewsMr);
    try { await api('/brief/news/seen', { method: 'POST', body: { mr_id: id } }); } catch { /* la ligne reviendra : on ouvre quand même */ }
    allerALaMr(id, nm.dataset.status);
    return;
  }
  const r = e.target.closest && e.target.closest('#briefRestore');
  if (r) {
    try {
      await busy(r, () => api('/brief/hidden', { method: 'DELETE' }));
      toast(tr('toast.brief-restaure')); loadBrief();
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  /* Le brief mène À LA SESSION, pas à l'onglet : il nomme un objet précis, l'ouvrir sur une
     liste de douze cartes ferait recommencer la recherche qu'il vient d'épargner. */
  const s = e.target.closest && e.target.closest('[data-brief-session]');
  if (s) { ouvrirSession(s.dataset.briefSession, s.dataset.briefKind || 'code'); return; }
  if (e.target.closest && e.target.closest('[data-brief-supervision]')) {
    navTab('task');
    const sup = $('#tab-task .subnav [data-vue="cockpit"]');
    if (sup) sup.click();
    return;
  }
  /* TOP 1 — les remarques jamais envoyées : on ouvre le viewer, là où elles s'envoient. */
  const bd = e.target.closest && e.target.closest('[data-brief-drafts]');
  if (bd) {
    /* On ouvre le VIEWER, pas seulement le rapport : c'est là que vivent les commentaires
       inline et le bouton « Envoyer les commentaires ». Appelé directement plutôt que par un
       clic différé sur le bouton de l'écran — attendre un rendu au chronomètre est le genre de
       pari que ce projet refuse partout ailleurs. */
    const id = Number(bd.dataset.briefDrafts);
    navMrReport(id);
    await openSplit(id);
    return;
  }
  /* B14 — le merge laissé à moitié : on va dans l'écran où le dossier de travail attend. */
  const bm = e.target.closest && e.target.closest('[data-brief-merge]');
  if (bm) { navTab('git'); showGitSub('merge'); return; }
  /* …et l'opération en échec : l'historique, filtré sur le projet et sur les seuls échecs.
     On remplit les VRAIS champs de filtre et on rejoue le filtrage, plutôt que d'écrire un
     second chemin de recherche qui dériverait du premier. */
  const bo = e.target.closest && e.target.closest('[data-brief-gitop]');
  if (bo) {
    navTab('git'); showGitSub('history');
    const f = $('#gitHistFilter'); const err = $('#gitHistErrOnly');
    if (f) f.value = bo.dataset.briefGitop || '';
    if (err) err.checked = true;
    filtrerHistoriqueGit();
    return;
  }
  /* B7 — la carte du domaine touché : on l'ouvre, en lecture, là où elle vit. */
  const mc = e.target.closest && e.target.closest('[data-mr-card]');
  if (mc) {
    navTab('agents');
    showAgentsSub('list');
    await loadAgentList();
    const ag = agentDe(mc.dataset.mrCard);
    if (ag) await ouvrirConnaissance(ag);
    return;
  }
  /* B4 — une note qui cite cette merge request : on l'ouvre là où elle vit. */
  const cp = e.target.closest && e.target.closest('[data-cite-page]');
  if (cp) { navTab('notes'); showNotesSub('pages'); openNotePage(Number(cp.dataset.citePage)); return; }
  /* Une page écrite par un agent pendant la nuit : on l'ouvre là où elle vit. */
  const ap = e.target.closest && e.target.closest('[data-brief-agent-page]');
  if (ap) { navTab('notes'); showNotesSub('pages'); openNotePage(Number(ap.dataset.briefAgentPage)); return; }
  /* Une connaissance à valider : on ouvre SA modale, et on clique le VRAI bouton — une seule
     implémentation du geste, comme pour « Corriger » ci-dessous. */
  const ar = e.target.closest && e.target.closest('[data-brief-agent-review]');
  if (ar) {
    navTab('agents');
    showAgentsSub('list');
    await loadAgentList();
    const a = agentDe(ar.dataset.briefAgentReview);
    if (a) await ouvrirConnaissance(a, { pending: true });
    return;
  }
  /* CORRIGER, depuis le brief. Le rapport de vérification a déjà son bouton « Corriger » —
     on l'ouvre, et on clique le VRAI bouton : une seule implémentation du geste, et ce qui
     est impossible (verdict autre qu'un échec) reste impossible. */
  const vf = e.target.closest && e.target.closest('[data-brief-verif-fix]');
  if (vf) {
    e.stopPropagation();
    await openVerifyReport(Number(vf.dataset.briefVerifFix));
    const fix = $('#verifyFix');
    if (fix && !fix.hidden) fix.click();
    return;
  }
  // Reviewer une merge request fraîche, sans quitter le brief : c'est le geste qui la ferme.
  const rv = e.target.closest && e.target.closest('[data-brief-review]');
  if (rv) {
    e.stopPropagation();
    try {
      await busy(rv, () => api(`/mrs/${rv.dataset.briefReview}/review`, { method: 'POST' }));
      toast(tr('toast.review-de-lancee', { iid: rv.dataset.iid })); refreshStatus();
    } catch (err) { toast(explainError(err.message), true); }
    return;
  }
  /* Les trois attentes mènent à Dev IA sur la saveur « codage » — c'est là que vivent les
     sessions à lancer, à pousser, à transformer en merge request. */
  // Le nettoyage des branches mène à Git → Actions, où le lot se pré-remplit.
  const br = e.target.closest && e.target.closest('[data-brief-branches]');
  if (br) {
    e.stopPropagation();
    navTab('git');
    showGitSub('actions');
    const b2 = $('#gitMergedFill');
    if (b2) b2.click();
    return;
  }
  const sg = e.target.closest && e.target.closest('[data-brief-sess-go]');
  if (sg) {
    e.stopPropagation();
    navTab('task');
    const sous = $('#tab-task .subnav [data-kind="code"]');
    if (sous) sous.click();
    return;
  }
  const att = e.target.closest && e.target.closest('[data-brief-sess]');
  if (att) { navTab('task'); return; }
  const v = e.target.closest && e.target.closest('[data-brief-verif]');
  if (v) { openVerifyReport(Number(v.dataset.briefVerif)); return; }
  // Une merge request qui attend ma relecture : sa carte si elle est à relire, son rapport sinon.
  const at = e.target.closest && e.target.closest('[data-brief-attendue]');
  if (at) { allerALaMr(Number(at.dataset.briefAttendue), at.dataset.status); return; }
  const m = e.target.closest && e.target.closest('[data-brief-mr]');
  if (m) { navMrReport(Number(m.dataset.briefMr)); return; }
  // Une merge request sans test : sa carte si elle est à traiter, son rapport sinon.
  const nt = e.target.closest && e.target.closest('[data-brief-notest]');
  if (nt) { allerALaMr(Number(nt.dataset.briefNotest), nt.dataset.status); return; }
  const nd = e.target.closest && e.target.closest('[data-brief-deps]');
  if (nd) { allerALaMr(Number(nd.dataset.briefDeps), nd.dataset.status); return; }
  // Une paire qui se croise : Reviews filtré sur le dépôt, les deux merge requests en tête.
  const cr = e.target.closest && e.target.closest('[data-brief-croise]');
  if (cr) {
    epinglerMrs(cr.dataset.briefCroise.split(',').map(Number));
    $('#searchReview').value = cr.dataset.project || '';
    navReviews('to_review');
  }
});

