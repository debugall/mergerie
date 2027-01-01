'use strict';
/* « Équipe » ou « ce poste ». */
// @expose loadConfig
/* ---------- « ÉQUIPE » OU « CE POSTE » ----------
 *
 * Les réglages ne sont plus tous de même nature. Certains décrivent ce que L'ÉQUIPE a décidé —
 * les gabarits de prompt, les seuils, l'URL de la forge — et partiront dans le dépôt de données
 * partagé ; d'autres appartiennent à CETTE machine : les six jetons, le chemin des clones, la
 * langue. Un écran qui ne le dit pas laisse croire qu'on règle son outil
 * alors qu'on règle celui de six personnes, ou l'inverse.
 *
 * La destination vient du SERVEUR (`scopes`, produit par le registre) : recopiée ici, la liste
 * mentirait au premier réglage déplacé — et un badge qui ment sur un jeton est pire que pas de
 * badge du tout.
 *
 * Le badge se glisse après le premier <span> du label : sur un champ texte c'est juste après
 * l'intitulé, sur une case à cocher juste après son libellé. Idempotent — `loadConfig` repasse
 * à chaque ouverture de sous-onglet. */
function poserBadgesConfig(scopes) {
  const f = $('#configForm');
  if (!f || !scopes) return;
  /* Les champs de réglages sont éclatés sur six sous-onglets et rattachés au formulaire par
     `form="configForm"` : `f.elements` est la seule liste qui les voie tous. */
  for (const el of [...f.elements]) {
    const scope = el.name && scopes[el.name];
    if (!scope) continue;
    const label = el.closest('label');
    if (!label) continue;
    let badge = label.querySelector(':scope > .scope-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'scope-badge';
      const titre = label.querySelector(':scope > span');
      if (titre) titre.insertAdjacentElement('afterend', badge);
      else label.appendChild(badge);
    }
    badge.dataset.scope = scope;
    badge.textContent = tr(scope === 'poste' ? 'settings.scope.poste' : 'settings.scope.equipe');
    badge.title = tr(scope === 'poste' ? 'settings.scope.poste.tip' : 'settings.scope.equipe.tip');
  }
}

/* UN RÉGLAGE IMPOSÉ PAR LA POLITIQUE DE L'ORGANISATION se grise, et sa pastille le dit. Le serveur le
   refuserait de toute façon (403) : on ne laisse pas l'utilisateur le découvrir en enregistrant. Un
   champ libéré (politique retirée) se rouvre ; sa pastille redevient « équipe » / « ce poste » par
   `poserBadgesConfig`, appelée juste avant. */
function poserVerrousPolitique(policy) {
  const f = $('#configForm');
  if (!f) return;
  const imposes = (policy && policy.imposes) || {};
  for (const el of [...f.elements]) {
    if (!el.name) continue;
    const impose = Object.prototype.hasOwnProperty.call(imposes, el.name);
    if (!impose) {
      if (el.dataset.politique) { el.disabled = false; delete el.dataset.politique; }
      continue;
    }
    el.disabled = true;
    el.dataset.politique = '1';
    const label = el.closest('label');
    if (!label) continue;
    let badge = label.querySelector(':scope > .scope-badge');
    if (!badge) {
      badge = document.createElement('span');
      badge.className = 'scope-badge';
      const titre = label.querySelector(':scope > span');
      if (titre) titre.insertAdjacentElement('afterend', badge);
      else label.appendChild(badge);
    }
    badge.dataset.scope = 'politique';
    badge.textContent = tr('settings.policy.locked', { version: policy.version });
    badge.title = badge.textContent;
  }
  /* MODE SÉCURISÉ IMPOSÉ (P1) : « large » est un yolo déguisé, refusé par le serveur — l'option est grisée.
     Un confort, pas le contrôle. */
  const large = f.querySelector('select[name="agent_write_mode"] option[value="large"]');
  if (large) {
    const imposeLarge = !!(policy && policy.agents_securises);
    large.disabled = imposeLarge;
    large.title = imposeLarge ? tr('settings.policy.large-refused') : '';
  }
}

async function loadConfig() {
  const depart = Date.now();
  const c = await api('/config');
  poserBadgesConfig(c.scopes);   // avant les abandons ci-dessous : un badge ne touche à aucune valeur
  poserVerrousPolitique(c.policy);
  chargerDataSync();             // l'état de la synchro, indépendant des champs
  if (configFrappe >= depart) return;      // l'utilisateur a tapé pendant ce temps : on s'abstient
  /* ET S'IL A TAPÉ AVANT ? Chaque sous-onglet de Réglages rappelle `loadConfig` en s'ouvrant :
     une valeur modifiée puis non enregistrée était écrasée par le serveur au premier changement
     de sous-onglet, sans un mot. Tant que le formulaire est sale, ce qui est à l'écran gagne —
     et la mention « modifications non enregistrées » reste sur les boutons, dans TOUS les
     sous-onglets : c'est elle, l'avertissement au changement d'onglet. */
  if (configSale) return;
  const f = $('#configForm');
  for (const k of CONFIG_FIELDS) { if (f[k]) f[k].value = c[k] || ''; }
  poserDepotTests(c.test_repo);   // le combo : son libellé suit la valeur cachée
  f.auto_refresh_minutes.value = Number(c.auto_refresh_minutes) || 0; // 0 affiché explicitement
  // Idem : 0 signifie « sans limite », il doit s'écrire plutôt que rester vide.
  if (f.retention_days) f.retention_days.value = Number(c.retention_days) || 0;
  if (f.mr_retention_days) f.mr_retention_days.value = Number(c.mr_retention_days) || 0;
  if (f.review_explain) f.review_explain.checked = c.review_explain !== '0'; // défaut : activé
  if (f.review_check_findings) f.review_check_findings.checked = c.review_check_findings !== '0'; // défaut : activé
  if (f.review_session_context) f.review_session_context.checked = c.review_session_context !== '0'; // défaut : activé
  if (f.review_security) f.review_security.checked = c.review_security === '1'; // défaut : désactivé
  if (f.review_signature) f.review_signature.checked = c.review_signature === '1'; // défaut : désactivé
  // Publication automatique : défaut DÉSACTIVÉ — le test est donc `=== '1'`, pas `!== '0'`.
  if (f.auto_post_review) f.auto_post_review.checked = c.auto_post_review === '1';
  if (f.auto_post_blocking_only) f.auto_post_blocking_only.checked = c.auto_post_blocking_only === '1';
  if (f.auto_post_review_link) f.auto_post_review_link.checked = c.auto_post_review_link === '1';
  /* CE QUI PARTIRA SI ON NE TOUCHE À RIEN. Un champ vide avec une aide qui dit « laissez vide
     pour le message par défaut » oblige à publier une fois pour savoir de quoi il s'agit. */
  if (f.review_link_template) {
    f.review_link_template.placeholder = tr('mr.link.comment-note', {
      url: 'https://…/reviews/…/rapport.md', v: 2, note: '8,4',
    });
  }
  /* LES GABARITS DE PROMPT VIDES partent avec le texte livré : le champ le montre en grisé. */
  defautsPrompts = c.prompt_defaults || {};
  for (const [champ, texte] of Object.entries(defautsPrompts)) { if (f[champ]) f[champ].placeholder = texte; }
  majDefautsPrompts();
  // Le message de Jira qui partira si l'on ne touche à rien : montré tel quel, pas deviné.
  if (f.jira_notify_template) f.jira_notify_template.placeholder = tr('jira.notify.body', { iid: 214, project: 'groupe/projet', url: 'https://…/merge_requests/214' });
  if (f.jira_merge_template) f.jira_merge_template.placeholder = tr('jira.merged.body', { iid: 214, project: 'groupe/projet', url: 'https://…/merge_requests/214' });
  majApercuJira();
  /* La ligne « publier le lien » n'a de sens qu'avec un dépôt de données : on retient ici ce
     que le serveur vient de dire, `syncAutoPostBlocking` s'en sert à chaque changement. */
  depotDonneesConfigure = !!String(c.data_repo_url || '').trim();
  if (f.auto_review_new) f.auto_review_new.checked = c.auto_review_new === '1';
  if (f.auto_rereview_stale) f.auto_rereview_stale.checked = c.auto_rereview_stale === '1';
  /* L'exécutant des automatismes : une LISTE, remplie des exécutants connus, et cachée en
     mono-poste. Posé après les cases, car l'avertissement dépend d'elles. */
  poserExecutantAuto(c.auto_runner || '');
  poserApprobationAuto(c);
  // 0 = « sans limite » : il doit s'ÉCRIRE, une case vide se lirait comme « valeur par défaut ».
  if (f.review_auto_max) f.review_auto_max.value = Number(c.review_auto_max) || 0;
  // Atterrissage sur le brief : coché par défaut, comme côté serveur.
  if (f.brief_on_open) f.brief_on_open.checked = c.brief_on_open !== '0';
  // Coché par défaut, comme côté serveur : le test est donc `!== '0'`.
  if (f.todo_close_on_merge) f.todo_close_on_merge.checked = c.todo_close_on_merge !== '0';
  // A/Réglages 1 : décochés par défaut, donc `=== '1'` — poser le réglage ne change rien
  // tant qu'on n'y a pas touché.
  /* `String(...)` : ces colonnes-là sont des INTEGER, SQLite rend donc 1 et non '1'. Comparer
     strictement laissait la case décochée au rechargement — voir `defautsSession`. */
  for (const k of ['task_default_auto_push', 'task_default_ask_questions', 'task_default_notify_jira', 'task_default_converge', 'task_default_plan_first', 'verify_jira_comment', 'jira_notify_merge', 'clone_blobless', 'probe_enabled', 'probe_in_place_enabled']) {
    if (f[k]) f[k].checked = String(c[k]) === '1';
  }
  if (f.stale_mr_days) f.stale_mr_days.value = Number(c.stale_mr_days) || 5;
  // L'épreuve du vérificateur : 4 cassures par défaut, la valeur appliquée s'écrit.
  if (f.probe_max) f.probe_max.value = Number(c.probe_max) || 4;
  // Période : le seuil s'écrit (0 est une valeur, « jamais »), les deux cases sont cochées d'office.
  if (f.periode_banner_days) f.periode_banner_days.value = c.periode_banner_days == null || c.periode_banner_days === '' ? 3 : Number(c.periode_banner_days);
  if (f.periode_hide_bots) f.periode_hide_bots.checked = c.periode_hide_bots !== '0';
  if (f.periode_watch_protected) f.periode_watch_protected.checked = c.periode_watch_protected !== '0';
  // Partager sa dépense : DÉCOCHÉ par défaut, donc `=== '1'`, comme les autres réglages prudents.
  if (f.usage_share) f.usage_share.checked = c.usage_share === '1';
  // Les postes de l'équipe : le seuil de silence s'écrit (0 est une valeur).
  if (f.team_quiet_days) f.team_quiet_days.value = c.team_quiet_days == null || c.team_quiet_days === '' ? 2 : Number(c.team_quiet_days);
  /* C15 — LE DÉFAUT EFFECTIF S'ÉCRIT, il ne se devine pas dans un `placeholder`. Un champ vide
     avec « 5 » en gris se lit « rien n'est réglé », alors que 5 EST la valeur appliquée : on
     ne sait pas si l'on regarde un réglage ou une suggestion. `retention_days` et
     `stale_mr_days` le faisaient déjà ; le plafond de vérification automatique non. */
  if (f.verif_auto_max) f.verif_auto_max.value = Number(c.verif_auto_max) || 5;
  // Les croisements : l'interrupteur est coché d'office, le plafond s'écrit (0 est une valeur), le croisement entre cibles est décoché d'office.
  if (f.mr_files_enabled) f.mr_files_enabled.checked = String(c.mr_files_enabled) !== '0';
  if (f.mr_files_cross_targets) f.mr_files_cross_targets.checked = String(c.mr_files_cross_targets) === '1';
  if (f.mr_files_max) f.mr_files_max.value = c.mr_files_max == null || c.mr_files_max === '' ? 20 : Number(c.mr_files_max);
  // Les MR empilées : coché d'office, sous le même plafond que les fichiers.
  if (f.mr_commits_enabled) f.mr_commits_enabled.checked = String(c.mr_commits_enabled) !== '0';
  // Les retouches après merge : coché d'office, trois nombres qui s'écrivent (0 est une valeur pour le minimum et le plafond).
  if (f.fix_links_enabled) f.fix_links_enabled.checked = String(c.fix_links_enabled) !== '0';
  if (f.fix_window_days) f.fix_window_days.value = c.fix_window_days == null || c.fix_window_days === '' ? 30 : Number(c.fix_window_days);
  if (f.fix_min_lines) f.fix_min_lines.value = c.fix_min_lines == null || c.fix_min_lines === '' ? 3 : Number(c.fix_min_lines);
  if (f.fix_links_max) f.fix_links_max.value = c.fix_links_max == null || c.fix_links_max === '' ? 10 : Number(c.fix_links_max);
  // Les tests touchés : coché d'office, le seuil s'écrit, les motifs vides laissent les défauts livrés (montrés en invite).
  if (f.tests_touched_enabled) f.tests_touched_enabled.checked = String(c.tests_touched_enabled) !== '0';
  if (f.tests_touched_min_code) f.tests_touched_min_code.value = c.tests_touched_min_code == null || c.tests_touched_min_code === '' ? 3 : Number(c.tests_touched_min_code);
  if (f.test_patterns) f.test_patterns.value = c.test_patterns || '';
  if (f.neutral_patterns) f.neutral_patterns.value = c.neutral_patterns || '';
  if (f.manifest_patterns) f.manifest_patterns.value = c.manifest_patterns || '';
  /* Les dépendances : coché d'office, comme côté serveur. Sans cette ligne, la case se relisait décochée
     quelle que soit la valeur — et « Enregistrer » depuis n'importe quel sous-onglet écrivait '0'. */
  if (f.deps_enabled) f.deps_enabled.checked = String(c.deps_enabled) !== '0';
  // Le contrôle au registre : DÉCOCHÉ d'office (`=== '1'`), le seuil et le plafond s'écrivent (0 est une valeur), les motifs privés vides, les URL de ce poste.
  if (f.registry_enabled) f.registry_enabled.checked = String(c.registry_enabled) === '1';
  if (f.registry_recent_days) f.registry_recent_days.value = c.registry_recent_days == null || c.registry_recent_days === '' ? 30 : Number(c.registry_recent_days);
  if (f.registry_max) f.registry_max.value = c.registry_max == null || c.registry_max === '' ? 30 : Number(c.registry_max);
  if (f.private_patterns) f.private_patterns.value = c.private_patterns || '';
  if (f.registry_urls) f.registry_urls.value = c.registry_urls || '';
  // La carte des entités (sem) : DÉCOCHÉE d'office, le chemin du binaire de ce poste.
  if (f.sem_enabled) f.sem_enabled.checked = String(c.sem_enabled) === '1';
  if (f.sem_bin) f.sem_bin.value = c.sem_bin || '';
  majAvertSem();
  majMotifsTests();
  syncReviewAutoMax();
  syncAutoPostBlocking();
  convDefauts = { seuil: c.converge_threshold || '8', passes: c.converge_max_passes || '3' };
  configReference = corpsConfig(f);
  /* Ce qui vient du serveur n'est pas une modification : le rechargement qui suit un
     enregistrement effacerait sinon la mention qu'il vient tout juste de justifier. */
  marquerConfig(false);
  renderNotifSettings();
}
