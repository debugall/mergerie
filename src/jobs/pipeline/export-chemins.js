'use strict';
/* LES TESTS D'UN EXPORT EN CODE AUTONOME (export-pipeline.md § 8.3, `genererChemins`). Chaque issue de chaque nœud
   du graphe exporté doit être prise par au moins un test de bout en bout, joué avec le faux agent du kit. Ce module
   SIMULE le `pipeline.js` généré (mêmes règles que `export-code-js.js` : boucles, bornes testées avant le chemin
   droit qui mène à la flèche de retour, conditions fausses sur une sortie absente) et en tire :
   1. des chemins du départ à une fin, jusqu'à couvrir chaque paire (nœud, issue) ; une boucle en donne deux —
      sortie au deuxième tour, borne atteinte ;
   2. l'orientation des conditions : une valeur qui rend chaque ligne vraie, une qui la rend fausse, produite par
      l'étape en amont (`sorties` de `test/scenarios/<type>.js`) ;
   3. les échecs : un test par `cas` d'échec du type de chaque nœud, sur le plus court chemin qui l'atteint ;
   4. les transverses : reprise après arrêt, verrou, claude et copilot, questions, --ui, contrôles du .env…
   Une issue qu'aucune doublure ne sait provoquer n'empêche rien : elle part dans `nonProuves` (README,
   `test/non-prouve.json`, aperçu). Même graphe → mêmes tests, dans le même ordre.
   LOT 2. Un nœud qui a plusieurs issues traitées (une vérification vert / base cassée / branche cassée, des tests
   écrits ou couverts, une approbation) est un POINT DE CHOIX comme une condition : l'énumération prend chacune, et
   chaque issue est produite par le `cas` qui la provoque (le mode du faux agent, celui du faux vérificateur, la
   réponse à l'approbation). Une approbation arrête le lancement (`#fin a_toi`, code 3) : le chemin porte sa réponse. */
const { analyser, issuesGerees, defautDe, finitBien, SORTIES_KIT, COMMUNES, uneLigne } = require('./export-code-js');

const NOTE = [9, 5, 10, 8, 7, 6, 4, 3, 2, 1, 0, 8.5, 7.5, 6.5, 5.5, 4.5, 3.5, 2.5, 1.5, 0.5, 9.5];
const COMPTE = [0, 1, 2, 3, 5, 10, 4, 6, 7, 8, 9, 20];
const MAX_CHEMINS = 400;
const MAX_SIMULATIONS = 20000;
const MAX_PAS = 400;
// Les essais d'un côté rouge : ceux du `verificateurs.json` que le harnais écrit (test/harnais.js, ESSAIS).
const ESSAIS = 2;
// Le délai des commandes quand un cas en demande un court (une commande qui ne rend pas la main).
const GENRES = ['code', 'review', 'tests', 'diag'];

const estDecl = (n) => /^declencheur\./.test(n.type);
const agentDe = (n) => ({ codage: 'code', review: 'review', tests: 'tests', diagnostic: 'diag' }[n.type] || null);
const avecBase = (n) => ((n.params || {}).cotes || 'base_puis_branche') !== 'branche';
/* Un cas restreint par `quand` (les paramètres du nœud) ne vaut que pour les nœuds qui les ont. */
const vaut = (cas, n) => !cas.quand || Object.entries(cas.quand).every(([k, v]) => (n.params || {})[k] === v);

function tester(op, v, d) {
  switch (op) {
    case '>=': return v >= d;
    case '>': return v > d;
    case '<': return v < d;
    case '<=': return v <= d;
    case '=': return v === d;
    case '!=': return v !== d;
    default: return false;
  }
}

function genererChemins(graphe, { scenarios = {}, forge = 'gitlab' } = {}) {
  const parCle = new Map(graphe.noeuds.map((n) => [n.cle, n]));
  const depart = graphe.noeuds.find(estDecl);
  const { boucles } = analyser(graphe);
  const sortantes = (cle, issue) => graphe.fleches.filter((f) => f.de === cle && f.issue === issue);
  const boucleDeTete = new Map(boucles.map((b) => [b.tete, b]));
  const ticket = (graphe.formulaire || []).find((c) => c.type === 'ticket');
  const sortiesProvocables = (n) => (n && scenarios[n.type] && scenarios[n.type].sorties) || {};
  const casDe = (n) => ((scenarios[n.type] || {}).cas) || [];
  /* Un cas s'applique-t-il à ce nœud (sa variante, ce qu'il fait) ? */
  function applicable(cas, n) {
    const prm = n.params || {};
    if (!vaut(cas, n)) return false;
    if (cas.variantes && !cas.variantes.includes(prm.variante || (n.type === 'codage' ? (prm.mode || 'nouvelle') : ''))) return false;
    if (cas.si === 'questions' && !(prm.questions && (prm.mode || 'nouvelle') === 'nouvelle')) return false;
    if (cas.si === 'push' && !(prm.mode === 'suite' || prm.push !== false || (prm.mr || 'non') !== 'non')) return false;
    if (cas.si === 'nouvelle' && (prm.mode || 'nouvelle') !== 'nouvelle') return false;
    if (cas.si === 'mr' && !((prm.mode || 'nouvelle') === 'nouvelle' && ['brouillon', 'ouverte'].includes(prm.mr))) return false;
    if (cas.si === 'base' && !avecBase(n)) return false;
    return true;
  }
  /* Le cas qui provoque une issue sur ce nœud : le premier qui s'y applique. */
  const provocateur = (n, issue) => casDe(n).find((c) => c.issue === issue && !c.impossible && applicable(c, n)) || null;
  /* Les issues entre lesquelles l'énumération choisit : celles que le code traite, hors échec (les échecs ont leurs
     tests à part), provocables. Une seule : le nœud n'est pas un point de choix. */
  const options = (n) => (n.type === 'condition' ? ['oui', 'non']
    : issuesGerees(graphe, n).filter((i, k) => k === 0 || (i !== 'echec' && provocateur(n, i))));
  // Les vérificateurs que chaque vérification joue : ceux qu'elle nomme, sinon tous ceux du fichier du harnais.
  const nomsVerifs = [...new Set(graphe.noeuds.filter((n) => n.type === 'verification').flatMap((n) => (n.params || {}).verificateurs || []).map(String))];
  const nbVerifs = (n) => ((n.params || {}).verificateurs || []).length || Math.max(1, nomsVerifs.length);

  function toutDroit(cle, b) {
    for (let k = cle, i = 0; i < 50; i += 1) {
      const n = parCle.get(k);
      if (!n || n.type === 'condition' || issuesGerees(graphe, n).length > 1 || boucleDeTete.has(k)) return false;
      const f = sortantes(k, defautDe(n));
      if (f.length !== 1) return false;
      if (f[0] === b.fleche) return true;
      if (f[0].max != null || !b.membres.has(f[0].vers)) return false;
      k = f[0].vers;
    }
    return false;
  }

  /* La valeur d'une sortie d'une passe, sous ses contraintes : la première candidate qui les tient toutes. */
  function resoudre(contraintes, sortie) {
    const cands = sortie === 'note' ? NOTE : COMPTE;
    const cs = contraintes.filter((c) => c.sortie === sortie);
    return cands.find((v) => cs.every((c) => tester(c.op, v, c.droite) === c.veut));
  }

  /* UNE SIMULATION. `choix(i, options)` décide la i-ième condition : 'oui', 'non', ou null (défaut : ce que les
     valeurs actuelles donnent). `echec` : { cle, cas } — le premier passage de ce nœud échoue. */
  function simuler({ choix = () => null, echec = null, variante = {} } = {}) {
    const st = {
      trace: depart ? [`${depart.cle} fait`] : [], passes: [], derniere: new Map(), compteurs: new Map(), verifiees: new Set(),
      decisions: [], fin: null, bloque: null, ops: { push: 0, creer: 0, prete: 0, commentaire: 0, transition: 0, jcommentaire: 0, lecture: ticket ? 1 : 0 },
      mr: null, commits: 0, revues: new Set(), commentairesMr: new Set(), transitions: 0, jcommentaires: 0, notifs: 0, echecCas: null,
      appels: Object.fromEntries(GENRES.map((g) => [g, []])), verifs: { base: [], branche: [] }, verifDelai: null, approbations: [], avant: new Map(),
      boucleUnTour: new Set(), epuisee: new Set(), pas: 0, atteints: [],
    };
    const fin = (statut) => { st.fin = statut; };
    const valeur = (pi, sortie) => {
      const p = st.passes[pi];
      const v = resoudre(p.contraintes, sortie);
      return v;
    };
    function ligne(l, veut) {
      // → { fixe: bool } (sortie absente : faux) ou { pi, sortie } (provocable) ou { bloque }
      const [src, ...chemin] = String(l.gauche || '').split('.');
      const n = parCle.get(src);
      if (!n || estDecl(n)) return { bloque: 'depart' };
      if (!st.derniere.has(src)) return { fixe: false };
      const sortie = chemin[0];
      if (!sortiesProvocables(n)[sortie]) return { bloque: sortie };
      return { pi: st.derniere.get(src), sortie, op: l.op, droite: Number(String(l.droite).replace(',', '.')), veut };
    }
    function decider(n) {
      const r = (n.params || {}).regle || {};
      const ou = Array.isArray(r.un) && r.un.length;
      const lignes = (ou ? r.un : r.tous) || [];
      const infos = lignes.map((l) => ligne(l, null));
      const bloquee = infos.find((x) => x.bloque);
      if (bloquee) { st.bloque = { cle: n.cle, sortie: bloquee.bloque }; return null; }
      const vraie = (x) => (x.fixe !== undefined ? x.fixe : tester(x.op, valeur(x.pi, x.sortie), x.droite));
      const actuel = lignes.length ? (ou ? infos.some(vraie) : infos.every(vraie)) : false;
      const i = st.decisions.length;
      let voulu = choix(i, n, ['oui', 'non']);
      if (voulu == null) voulu = actuel ? 'oui' : 'non';
      const veut = voulu === 'oui';
      // Les lignes à fixer pour obtenir `veut`.
      const provoc = infos.filter((x) => x.pi !== undefined);
      let pose = [];
      if (ou ? veut : !veut) {
        // Au moins une ligne vraie (OU) / fausse (ET) : la première provocable, ou une fixe qui le donne déjà.
        if (infos.some((x) => x.fixe === veut)) pose = [];
        else if (provoc.length) pose = [{ ...provoc[0], veut }];
        else return null;
      } else {
        if (infos.some((x) => x.fixe !== undefined && x.fixe !== veut)) return null;
        pose = provoc.map((x) => ({ ...x, veut }));
      }
      for (const c of pose) {
        const p = st.passes[c.pi];
        p.contraintes.push({ sortie: c.sortie, op: c.op, droite: c.droite, veut: c.veut });
        if (resoudre(p.contraintes, c.sortie) === undefined) return null;
      }
      // Les autres lignes lues doivent garder la valeur qu'elles avaient : on les fige.
      for (const x of provoc) {
        if (pose.some((c) => c.pi === x.pi && c.sortie === x.sortie && c.op === x.op && c.droite === x.droite)) continue;
        const v = valeur(x.pi, x.sortie);
        st.passes[x.pi].contraintes.push({ sortie: x.sortie, op: '=', droite: v, veut: true });
      }
      st.decisions.push(voulu);
      return voulu;
    }
    function appelAgent(n, genre) {
      const pi = st.passes.length;
      st.passes.push({ cle: n.cle, genre, contraintes: [], mode: null });
      st.appels[genre].push(pi);
      st.derniere.set(n.cle, pi);
      return pi;
    }

    function pas(cle, ctx) {
      for (let cur = { cle, ctx }; cur && !st.fin && !st.bloque;) {
        st.pas += 1;
        if (st.pas > MAX_PAS) { st.bloque = { cle: cur.cle, sortie: 'boucle' }; return; }
        cur = noeud(cur.cle, cur.ctx);
      }
    }
    function noeud(cle, ctx) {
      const b = boucleDeTete.get(cle);
      let c = ctx;
      if (b && !ctx.boucles.includes(b)) { st.compteurs.set(b, 0); c = { ...ctx, boucles: [...ctx.boucles, b] }; }
      const n = parCle.get(cle);
      if (!st.avant.has(cle)) st.avant.set(cle, st.decisions.length);
      st.atteints.push(cle);
      if (n.type === 'condition') {
        const d = decider(n);
        if (d == null) { if (!st.bloque) st.bloque = { cle, sortie: 'infaisable', infaisable: true }; return null; }
        st.trace.push(`${cle} ${d}`);
        return saut(cle, d, c);
      }
      const prm = n.params || {};
      const genre = agentDe(n);
      const rate = echec && echec.cle === cle && !st.echecCas;
      // L'issue de ce passage, et le cas qui la produit (ses effets : mode du faux agent, du faux vérificateur…).
      let issue = defautDe(n);
      const opts = options(n);
      if (opts.length > 1) {
        let v = rate ? echec.cas.issue : choix(st.decisions.length, n, opts);
        if (v == null || !opts.includes(v)) v = opts[0];
        st.decisions.push(v);
        issue = v;
      }
      if (rate) issue = echec.cas.issue;
      const cas = rate ? echec.cas : provocateur(n, issue);
      // Sans verificateurs.json, une vérification échoue (rien à vérifier n'est jamais un vert).
      if (n.type === 'verification' && variante.sansVerifs) issue = 'echec';
      if (genre) {
        const pi = appelAgent(n, genre);
        if (cas && cas.agent) {
          if (rate && /\*$/.test(cas.agent)) {
            // Chaque passe de ce nœud : les tours de questions, puis l'échec au-delà de deux.
            st.passes[pi].mode = cas.agent.slice(0, -1);
            for (let k = 0; k < 2; k += 1) { const x = appelAgent(n, genre); st.passes[x].mode = cas.agent.slice(0, -1); }
          } else st.passes[pi].mode = cas.agent;
        }
        if (variante.cle === cle && variante.mode && !st.varianteFaite) { st.passes[pi].mode = variante.mode; st.varianteFaite = true; if (variante.passes) for (let k = 1; k < variante.passes; k += 1) { const x = appelAgent(n, genre); st.passes[x].mode = variante.suite || 'bien'; } }
      }
      if (n.type === 'verification' && !variante.sansVerifs) appelsVerif(n, cas);
      if (n.type === 'approbation') { st.trace.push('#fin a_toi'); st.approbations.push((cas && cas.reponse) || 'oui'); }
      // Les opérations sur la forge et Jira, comptées pour viser la n-ième.
      const pousse = (n.type === 'codage' && (prm.mode === 'suite' || prm.push !== false || (prm.mr || 'non') !== 'non'))
        || (n.type === 'tests' && issue === 'ecrits') || (n.type === 'diagnostic' && issue === 'corrige');
      let op = null;
      if (pousse) op = 'push';
      if (n.type === 'merge_request' && prm.variante === 'prete' && st.mr) op = 'prete';
      if (n.type === 'merge_request' && prm.variante === 'ouvrir') op = 'creer';
      if (n.type === 'merge_request' && prm.variante === 'commenter' && st.mr) op = 'commentaire';
      if (n.type === 'jira' && prm.variante === 'statut' && variante.statutVide !== true) op = 'transition';
      if (n.type === 'jira' && prm.variante === 'commenter') op = 'jcommentaire';
      if (n.type === 'jira' && prm.variante === 'lire') op = 'lecture';
      if (op) st.ops[op] += 1;
      if (rate) {
        const vise = cas.op;
        st.echecCas = { cas, occurrence: vise ? st.ops[vise] + (vise === op ? 0 : 1) : 0 };
        if (cas.agent && op === 'push') st.ops.push -= 1;
        if (cas.delai) st.verifDelai = cas.delai;
        st.trace.push(`${cle} ${issue}`);
        if (cas.apresPush) st.commits += 1;   // l'échec vient après le push : le commit est sur la forge
        if (sortantes(cle, issue).length) return saut(cle, issue, c);
        fin(finitBien(n, issue) ? 'fini' : 'erreur');
        return null;
      }
      // Les effets d'une étape réussie.
      if (n.type === 'codage') {
        if (pousse) st.commits += 1;
        if (prm.mode !== 'suite' && ['brouillon', 'ouverte'].includes(prm.mr)) {
          if (!st.mr) { st.mr = { brouillon: variante.mrExiste ? true : prm.mr === 'brouillon' }; if (!variante.mrExiste) st.ops.creer += 1; }
        }
      }
      if ((n.type === 'tests' || n.type === 'diagnostic') && pousse) st.commits += 1;
      if (n.type === 'review') {
        if (!st.mr) { st.trace.push(`${cle} echec`); fin('erreur'); st.bloque = { cle, sortie: 'sans-mr', infaisable: true }; return null; }
        st.revues.add(cle);
      }
      if (n.type === 'merge_request' && prm.variante === 'ouvrir' && !st.mr) st.mr = { brouillon: !!prm.brouillon };
      if (n.type === 'merge_request' && prm.variante === 'prete' && st.mr) st.mr.brouillon = false;
      if (n.type === 'merge_request' && prm.variante === 'commenter' && st.mr) st.commentairesMr.add(cle);
      if (n.type === 'jira' && prm.variante === 'statut' && variante.statutVide !== true) st.transitions += 1;
      if (n.type === 'jira' && prm.variante === 'commenter') st.jcommentaires += 1;
      if (n.type === 'sortie') st.notifs += 1;
      st.trace.push(`${cle} ${issue}`);
      if (issue === defautDe(n) || sortantes(cle, issue).length) return saut(cle, issue, c);
      fin(finitBien(n, issue) ? 'fini' : 'erreur');
      return null;
    }
    /* Les appels du faux vérificateur pour ce passage, côté par côté : vert partout, sauf le côté que le cas rend
       rouge (sur le premier vérificateur), essayé ESSAIS fois ; une commande qui supprime son dossier arrête tout. */
    function appelsVerif(n, cas) {
      const rouge = (cas && cas.verif) || {};
      const toutDerouler = !!(n.params || {}).tout_derouler;
      for (let k = 0; k < nbVerifs(n); k += 1) {
        const r = k === 0 ? rouge : {};
        let casse = false;
        for (const cote of avecBase(n) ? ['base', 'branche'] : ['branche']) {
          if (r[cote]) {
            for (let e = 0; e < (r[cote] === 'supprime' ? 1 : ESSAIS); e += 1) st.verifs[cote].push(r[cote]);
            if (r[cote] === 'supprime') return;
            casse = true;
            break;
          }
          st.verifs[cote].push('ok');
        }
        if (casse && !toutDerouler) return;
      }
    }
    function borne(b, c) {
      const k = st.compteurs.get(b) || 0;
      if (k >= b.fleche.max) {
        st.epuisee.add(b);
        if (b.fleche.epuisee && parCle.has(b.fleche.epuisee)) return { cle: b.fleche.epuisee, ctx: { ...c, boucles: c.boucles.filter((x) => x !== b) } };
        fin('seuil');
        return null;
      }
      st.compteurs.set(b, k + 1);
      if (k + 1 === 1) st.boucleUnTour.add(b);
      return false;
    }
    function saut(cle, issue, c) {
      const f = sortantes(cle, issue)[0];
      if (!f) { fin('fini'); return null; }
      if (f.max != null) {
        const b = boucles.find((x) => x.fleche === f);
        if (!c.verifiees.has(b)) { const r = borne(b, c); if (r !== false) return r; }
        return { cle: b.tete, ctx: { ...c, verifiees: new Set([...c.verifiees].filter((x) => x !== b)) } };
      }
      const quittees = c.boucles.filter((b) => !b.membres.has(f.vers));
      if (quittees.length) return { cle: f.vers, ctx: { ...c, boucles: c.boucles.filter((b) => !quittees.includes(b)) } };
      const b = c.boucles[c.boucles.length - 1];
      if (b && !c.verifiees.has(b) && toutDroit(f.vers, b)) {
        const r = borne(b, c);
        if (r !== false) return r;
        return { cle: f.vers, ctx: { ...c, verifiees: new Set([...c.verifiees, b]) } };
      }
      return { cle: f.vers, ctx: c };
    }

    if (!depart) { fin('fini'); return st; }
    const r = saut(depart.cle, 'fait', { boucles: [], verifiees: new Set() });
    if (r) pas(r.cle, r.ctx);
    if (st.fin) st.trace.push(`#fin ${st.fin}`);
    return st;
  }

  /* ---------- 1. Énumérer les chemins ---------- */
  // En largeur : les préfixes courts d'abord, pour qu'un graphe à beaucoup de choix couvre tout avant la borne.
  const chemins = [];
  const bloques = new Map();
  const file = [[]];
  let simulations = 0;
  while (file.length && chemins.length < MAX_CHEMINS && simulations < MAX_SIMULATIONS) {
    const prefixe = file.shift();
    simulations += 1;
    let bifurque = null;
    const st = simuler({
      choix: (i, n, opts) => {
        if (i < prefixe.length) return prefixe[i];
        if (bifurque) return null;
        bifurque = { i, n, opts };
        return opts[0];
      },
    });
    if (bifurque && st.decisions.length > bifurque.i && !st.bloque) {
      for (const o of bifurque.opts) file.push([...prefixe, o]);
      continue;
    }
    if (st.bloque && !st.bloque.infaisable) { if (!bloques.has(st.bloque.cle)) bloques.set(st.bloque.cle, st.bloque); continue; }
    if (st.bloque || !st.fin) continue;
    const cle = st.trace.join('|');
    if (!chemins.some((c) => c.trace.join('|') === cle)) chemins.push({ ...st, prefixe });
  }
  // Élagage : pas plus de deux tours d'une même boucle avant la borne — le reste ne couvre rien de plus.
  const utiles = chemins.filter((c) => boucles.every((b) => { const k = c.compteurs.get(b) || 0; return k <= 1 || c.epuisee.has(b); }));
  utiles.sort((a, b) => a.trace.length - b.trace.length || a.trace.join('|').localeCompare(b.trace.join('|')));

  /* ---------- 2. Choisir : le chemin heureux, puis ce qui couvre le reste ---------- */
  const heureux = (() => { const s = simuler(); return s.fin === 'fini' && !s.bloque ? s : (utiles.find((c) => c.fin === 'fini') || utiles[0] || null); })();
  const pris = [];
  const couvre = new Set();
  const ajouter = (c, nom) => { if (!c || pris.some((p) => p.c === c)) return; pris.push({ c, nom }); for (const l of c.trace) couvre.add(l); };
  if (heureux) ajouter(utiles.find((c) => c.trace.join('|') === heureux.trace.join('|')) || heureux, 'happy');
  for (const b of boucles) {
    ajouter(utiles.find((c) => c.boucleUnTour.has(b) && (c.compteurs.get(b) || 0) === 1 && !c.epuisee.has(b) && c.fin !== 'erreur'), 'loop');
    ajouter(utiles.find((c) => c.epuisee.has(b)), 'bound');
  }
  for (let change = true; change;) {
    change = false;
    let meilleur = null;
    let gain = 0;
    for (const c of utiles) {
      const g = c.trace.filter((l) => !couvre.has(l)).length;
      if (g > gain) { gain = g; meilleur = c; }
    }
    if (meilleur) { ajouter(meilleur, 'cover'); change = true; }
  }

  /* ---------- 3. Les tests ---------- */
  const tests = [];
  const ARGS = ticket ? ['PROJ-1'] : [];
  const entrees = (graphe.formulaire || []).filter((c) => c.type === 'texte' && c.obligatoire).flatMap((c) => ['--entree', `${c.cle}=exemple`]);
  const nomDe = (c) => c.trace.filter((l) => !l.startsWith('#') && !(depart && l === `${depart.cle} fait`)).map((l) => {
    const [k, issue] = l.split(' ');
    const n = parCle.get(k);
    return n && n.type === 'condition' ? `${k} ${issue}` : `${k} ${issue}`;
  }).join(' → ');
  function modes(st, genre) {
    return st.appels[genre].map((pi) => {
      const p = st.passes[pi];
      if (p.mode) return p.mode;
      if (genre !== 'review') return 'bien';
      const n = parCle.get(p.cle);
      const outs = Object.keys(sortiesProvocables(n));
      const parts = [];
      for (const o of outs) {
        if (!p.contraintes.some((x) => x.sortie === o)) continue;
        const v = resoudre(p.contraintes, o);
        parts.push(`${o}=${v}`);
      }
      if (!parts.length) return 'bien';
      if (!parts.some((x) => x.startsWith('note='))) parts.unshift('note=9');
      return parts.join('+');
    });
  }
  function attendu(st, { exit, extra = [], trace = null } = {}) {
    const code = { fini: 0, seuil: 2, erreur: 1, a_toi: 3 }[st.fin];
    const publie = st.fin === 'fini' || st.fin === 'seuil';
    return {
      exit: exit != null ? exit : code,
      trace: trace || st.trace,
      verifs: {
        'appels-code': st.appels.code.length,
        'appels-review': st.appels.review.length,
        'appels-tests': st.appels.tests.length,
        'appels-diag': st.appels.diag.length,
        'verifs-base': st.verifs.base.length,
        'verifs-branche': st.verifs.branche.length,
        mr: st.mr ? (st.mr.brouillon ? 'brouillon' : 'prete') : 'aucune',
        commits: st.commits,
        'commentaires-mr': st.mr ? new Set([...(publie ? st.revues : []), ...st.commentairesMr]).size : 0,
        'transitions-jira': st.transitions,
        'commentaires-jira': st.jcommentaires,
        webhooks: st.notifs + 1,
      },
      extra,
    };
  }
  const agentsDe = (st) => Object.fromEntries(GENRES.map((g) => [g, modes(st, g)]));
  // Avec la page, une approbation ne fait pas sortir le programme : pas de `#fin a_toi` dans la trace.
  const sansPause = (trace) => trace.filter((l, i) => l !== '#fin a_toi' || i === trace.length - 1);
  function test(nom, st, { pilote = 'simple', agent = null, forge: panneForge = '', jira: panneJira = '', env = {}, args = ARGS, exit, extra = [], trace, verifs = null, verificateur = null } = {}) {
    const a = attendu(st, { exit, extra, trace: trace || (pilote === 'ui' || pilote === 'reponses' ? sansPause(st.trace) : null) });
    if (verifs) a.verifs = verifs(a.verifs);
    if (!a.trace.length) a.verifs = {};          // refusé avant tout : rien n'a été touché, `extra` dit quoi vérifier
    const v = verificateur || { base: st.verifs.base, branche: st.verifs.branche, ...(st.verifDelai ? { delai: st.verifDelai } : {}) };
    tests.push({
      nom, pilote, args: [...args, ...entrees],
      agent: agent || agentsDe(st),
      ...(aVerifs ? { verificateur: v } : {}),
      ...(st.approbations.length ? { approbations: [...st.approbations] } : {}),
      forge: panneForge, jira: panneJira, env, attendu: a,
    });
  }
  const aVerifs = graphe.noeuds.some((n) => n.type === 'verification');
  for (const [k, { c, nom }] of pris.entries()) test(`${nom}: ${nomDe(c)}`, c, { extra: k === 0 && c.verifs.branche.length ? ['verifs-sans-jetons'] : [] });

  /* Les échecs, et les issues que l'énumération ne prend pas (un second cas qui provoque la même issue, une issue
     sans flèche qui arrête le lancement) : un test par cas, sur le plus court chemin qui atteint le nœud, la suite par
     défaut. */
  const statutFin = (graphe.noeuds.find((n) => n.type === 'jira' && (n.params || {}).variante === 'statut') || { params: {} }).params.statut || '';
  const impossibles = [];
  for (const n of graphe.noeuds) {
    const sc = scenarios[n.type];
    if (!sc || estDecl(n)) continue;
    for (const cas of sc.cas || []) {
      if (cas.impossible) { if (vaut(cas, n)) impossibles.push({ noeud: n.cle, issue: cas.issue, raison: cas.impossible }); continue; }
      if (cas.issue === defautDe(n) || !applicable(cas, n)) continue;
      if (options(n).includes(cas.issue) && provocateur(n, cas.issue) === cas) continue;   // pris par l'énumération
      const base = utiles.find((c) => c.atteints.includes(n.cle)) || null;
      if (!base) continue;
      const avant = base.avant.get(n.cle);
      const st = simuler({ choix: (i) => (i < avant ? base.decisions[i] : null), echec: { cle: n.cle, cas } });
      if (!st.fin || st.bloque) continue;
      const occ = st.echecCas ? st.echecCas.occurrence : 0;
      const panne = (x) => (x ? `${x}${occ ? `@${occ}` : ''}` : '');
      test(`${n.cle} ${cas.nom} → ${st.fin}`, st, {
        pilote: cas.pilote || 'simple', forge: panne(cas.forge), jira: panne(cas.jira), env: cas.env || {}, extra: cas.attendu || [],
      });
    }
  }
  const avecPause = pris.map((x) => x.c).find((c) => c.approbations.length) || null;

  // Les transverses, sur le chemin heureux.
  if (heureux) {
    const h = heureux;
    const agents = h.passes.map((p, i) => ({ ...p, i }));
    // Un arrêt pendant une passe qui vient après une approbation : le premier lancement s'arrête avant (code 3).
    const pauseAvant = (cle) => { const a = h.trace.indexOf('#fin a_toi'); return a >= 0 && a < h.trace.findIndex((l) => l.startsWith(`${cle} `)); };
    const premier = agents[0] && !pauseAvant(agents[0].cle) ? agents[0] : null;
    const second = agents.find((p) => premier && p.cle !== premier.cle && !pauseAvant(p.cle));
    if (second) {
      const rang = h.appels[second.genre].indexOf(second.i);
      const ag = agentsDe(h);
      ag[second.genre] = ag[second.genre].map((m, k) => (k === rang ? 'delai' : m));
      ag[second.genre].splice(rang + 1, 0, modes(h, second.genre)[rang]);
      test(`resume: stopped during ${second.cle}, then --reprendre`, h, {
        pilote: 'arret-reprise', agent: ag, extra: [`arret=${second.genre}:${rang + 1}`],
        verifs: (v) => ({ ...v, [`appels-${second.genre}`]: v[`appels-${second.genre}`] + 1 }),
      });
    }
    if (premier) {
      const ag = agentsDe(h);
      ag[premier.genre] = ['delai', ...ag[premier.genre]];
      test('lock: a second launch is refused', h, { pilote: 'verrou', agent: ag, extra: [`arret=${premier.genre}:1`], exit: 1, trace: [] });
    }
    test(`AGENT=claude: ${nomDe(h)}`, h, { env: { AGENT: 'claude' }, extra: ['argv=claude', 'env-sans-jetons'] });
    test(`AGENT=copilot: ${nomDe(h)}`, h, { env: { AGENT: 'copilot' }, extra: ['argv=copilot', 'env-sans-jetons'] });
    test('--ui: launch and answer from the page', h, { pilote: 'ui', extra: ['post-sans-jeton-refuse'] });
    for (const n of graphe.noeuds.filter((x) => x.type === 'codage' && (x.params || {}).questions && ((x.params || {}).mode || 'nouvelle') === 'nouvelle' && h.atteints.includes(x.cle))) {
      const rang = h.appels.code.indexOf(h.passes.findIndex((p) => p.cle === n.cle));
      const avec = (mode, suite = true) => { const m = modes(h, 'code'); m.splice(rang, 1, ...(suite ? [mode, m[rang]] : [mode])); return m; };
      test(`${n.cle} question then done, answered from the page`, h, { pilote: 'reponses', agent: { ...agentsDe(h), code: avec('question') }, extra: ['reponses-dans-le-prompt'], verifs: (v) => ({ ...v, 'appels-code': v['appels-code'] + 1 }) });
      const avantTrace = h.trace.slice(0, h.trace.findIndex((l) => l.startsWith(`${n.cle} `)));
      test(`${n.cle} question without terminal nor --ui: exit 3, then --reprendre`, h, {
        pilote: 'sans-terminal', agent: { ...agentsDe(h), code: avec('question') }, extra: ['questions-ecrites'],
        trace: [...avantTrace, '#fin a_toi', ...h.trace.slice(avantTrace.length)], verifs: (v) => ({ ...v, 'appels-code': v['appels-code'] + 1 }),
      });
      for (const m of ['json-invalide', 'mauvais-nonce']) test(`${n.cle} ${m}: no question, the output is a result`, h, { agent: { ...agentsDe(h), code: avec(m, false) } });
    }
    test('empty .env: every missing variable listed', h, { pilote: 'env-vide', exit: 1, trace: [], extra: ['variables-listees'] });
    test('invalid AGENT', h, { env: { AGENT: 'autre' }, exit: 1, trace: [], extra: ['message=AGENT'] });
    test('--verifier', h, { args: ['--verifier'], exit: 0, trace: [], extra: ['aucun-clone'], verifs: () => ({}) });
    test('forge 401 at start: stop before any clone', h, { forge: '401', exit: 1, trace: [], extra: ['aucun-clone', 'message=FORGE_TOKEN'], verifs: () => ({}) });
    if (ticket) test('Jira ticket-404: stop before any clone', h, { jira: 'ticket-404', exit: 1, trace: [], extra: ['aucun-clone'], verifs: () => ({}) });
    const revue = h.passes.find((p) => p.genre === 'review');
    if (revue) {
      const rang = h.appels.review.indexOf(h.passes.indexOf(revue));
      const m = modes(h, 'review');
      const spec = m[rang];
      const note = (String(spec).match(/note=([\d.]+)/) || [null, '9'])[1];
      if (!/bloquants|majeurs|mineurs/.test(spec)) {
        test(`${revue.cle} note-texte=${note}: the note of the text is taken`, h, { agent: { ...agentsDe(h), review: m.map((x, k) => (k === rang ? `note-texte=${note}` : x)) }, extra: ['journal=note-du-texte'] });
        if (spec === 'bien' || spec === 'note=9') test(`${revue.cle} derive: nothing written by the review leaves`, h, { agent: { ...agentsDe(h), review: m.map((x, k) => (k === rang ? 'derive' : x)) }, extra: ['derive-absente'] });
      }
    }
    const codageMr = graphe.noeuds.find((n) => n.type === 'codage' && ((n.params || {}).mode || 'nouvelle') === 'nouvelle' && ['brouillon', 'ouverte'].includes((n.params || {}).mr) && h.atteints.includes(n.cle));
    if (codageMr && graphe.noeuds.filter((n) => n.type === 'codage' && ((n.params || {}).mode || 'nouvelle') === 'nouvelle').indexOf(codageMr) === 0) {
      const s = simuler({ choix: (i) => h.decisions[i], variante: { mrExiste: true } });
      test('forge mr-existe: the open merge request is reused', s, { forge: 'mr-existe', extra: ['mr-unique'] });
    }
    if (graphe.noeuds.some((n) => n.type === 'jira' && (n.params || {}).variante === 'statut' && h.atteints.includes(n.cle))) {
      const s = simuler({ choix: (i) => h.decisions[i], variante: { statutVide: true } });
      test('empty JIRA_STATUT_FIN: step skipped', s, { env: { JIRA_STATUT_FIN: '' }, extra: ['journal=statut-saute'] });
    }
    // Un agent qui recopie les jetons dans sa sortie : masqués dans les fichiers, les commentaires, Jira, le webhook.
    test('leaking agent: the tokens it echoes are masked everywhere', h, {
      agent: Object.fromEntries(GENRES.map((g) => [g, modes(h, g).map((m) => `fuite+${m}`)])),
    });
    // Un agent qui plante un dépôt dans son dossier (hooks, filtre, fsmonitor, commit, ref) : aucun effet.
    test('planted .git in the work tree: no effect on the program', h, {
      agent: Object.fromEntries(GENRES.map((g) => [g, modes(h, g).map((m) => `plante+${m}`)])),
      extra: ['rien-de-plante'],
    });
    /* DEUX DÉPÔTS, LE PREMIER EN ÉCHEC : le second est quand même codé et poussé, l'étape finit `echec` avec lui pour
       périmètre. Le second dépôt est un clone du même projet (`DEPOT_2_URL=@DEPOT_1_URL`). Seulement quand la suite de
       l'échec ne lit pas de merge request et ne vérifie rien : la simulation, elle, ne connaît qu'un dépôt. */
    const premierCodage = graphe.noeuds.find((n) => n.type === 'codage' && ((n.params || {}).mode || 'nouvelle') === 'nouvelle' && h.atteints.includes(n.cle));
    if (premierCodage) {
      const prm = premierCodage.params || {};
      const s = simuler({ choix: (i) => (i < h.atteints.indexOf(premierCodage.cle) + 1 ? h.decisions[i] : null), echec: { cle: premierCodage.cle, cas: { nom: 'agent exit 1', issue: 'echec', agent: 'code-1' } } });
      const apres = s.atteints.slice(s.atteints.indexOf(premierCodage.cle) + 1).map((k) => (parCle.get(k) || {}).type);
      if (s.fin && !s.bloque && !apres.some((x) => ['review', 'merge_request', 'verification', 'tests', 'diagnostic'].includes(x))) {
        const code = modes(s, 'code');
        const rang = s.appels.code.findIndex((pi) => s.passes[pi].cle === premierCodage.cle);
        code.splice(rang + 1, 0, 'bien');
        const pousse = prm.push !== false || (prm.mr || 'non') !== 'non';
        const mr = ['brouillon', 'ouverte'].includes(prm.mr) ? (prm.mr === 'brouillon' ? 'brouillon' : 'prete') : null;
        test(`${premierCodage.cle} two repositories, the first fails: the second is coded and pushed → ${s.fin}`, s, {
          env: { DEPOT_2_URL: '@DEPOT_1_URL' }, agent: { ...agentsDe(s), code }, extra: ['journal=depot-echoue', 'message=DEPOT_1'],
          verifs: (v) => ({ ...v, 'appels-code': v['appels-code'] + 1, commits: v.commits + (pousse ? 1 : 0), ...(mr ? { mr } : {}) }),
        });
      }
    }
    test('webhook down: logged, same exit code', h, { jira: 'webhook-500', extra: ['journal=webhook'] });
    // Sans verificateurs.json, une vérification échoue (« rien à vérifier »), et le journal le dit.
    if (graphe.noeuds.some((n) => n.type === 'verification' && h.atteints.includes(n.cle))) {
      const s = simuler({ variante: { sansVerifs: true } });
      if (s.fin && !s.bloque) test(`no verificateurs.json: the verification fails, named → ${s.fin}`, s, { verificateur: { fichier: 'absent' }, extra: ['journal=verifs-absentes'] });
      // Des vérificateurs qui ne couvrent aucun dépôt du lancement : échec, jamais un « vert » sans rien avoir joué.
      if (s.fin && !s.bloque) test(`verifiers covering no repository of the run: the verification fails → ${s.fin}`, s, { verificateur: { depots: ['DEPOT_9'] }, extra: ['journal=verifs-hors-depots'] });
      // verificateurs.json changé entre un arrêt et la reprise : la reprise est refusée, rien ne tourne de plus.
      if (second) {
        const rang = h.appels[second.genre].indexOf(second.i);
        const ag = agentsDe(h);
        ag[second.genre] = ag[second.genre].map((m, k) => (k === rang ? 'delai' : m));
        test(`verificateurs.json changed before --reprendre: the resume is refused (stopped during ${second.cle})`, h, {
          pilote: 'verifs-changees', agent: ag, extra: [`arret=${second.genre}:${rang + 1}`], exit: 1, trace: [], verifs: () => ({}),
        });
      }
    }
    // Un agent qui réécrit verificateurs.json pendant le lancement : rien ne change, le fichier est figé au démarrage.
    // Sur un chemin sans approbation : une reprise après l'arrêt serait refusée, le fichier ayant changé (voulu).
    const cible = pris.map((x) => x.c).find((c) => !c.approbations.length && c.appels.code.length && c.trace.some((l) => (parCle.get(l.split(' ')[0]) || {}).type === 'verification'));
    if (cible) {
      test(`an agent rewriting verificateurs.json changes nothing: ${nomDe(cible)}`, cible, { agent: { ...agentsDe(cible), code: modes(cible, 'code').map((m) => `reecrit+${m}`) }, extra: ['verifs-figees'] });
    }
  }
  // Une approbation : répondue depuis la page (une réponse ni oui ni non y est refusée, 400), et une réponse invalide
  // déposée à la main fait s'arrêter le lancement de nouveau (code 3), avant la bonne.
  if (avecPause) {
    if (!heureux || avecPause.trace.join('|') !== heureux.trace.join('|')) test(`--ui: the approval answered from the page: ${nomDe(avecPause)}`, avecPause, { pilote: 'ui', extra: ['post-sans-jeton-refuse'] });
    if (avecPause.appels.code.length) {
      test(`an answer planted by the agent before the approval is ignored: ${nomDe(avecPause)}`, avecPause, { agent: { ...agentsDe(avecPause), code: modes(avecPause, 'code').map((m) => `repond+${m}`) }, extra: ['reponse-plantee'] });
    }
    const k = avecPause.trace.indexOf('#fin a_toi');
    test(`an approval answered neither yes nor no is asked again: ${nomDe(avecPause)}`, avecPause, {
      extra: ['approbation-invalide'], trace: [...avecPause.trace.slice(0, k), '#fin a_toi', ...avecPause.trace.slice(k)],
    });
  }

  /* ---------- 4. Ce qui reste non prouvé ---------- */
  const couvertes = new Set(tests.flatMap((x) => x.attendu.trace));
  const nonProuves = [];
  const nomNoeud = (cle) => (parCle.get(cle) || {}).nom || cle;
  for (const n of graphe.noeuds) {
    const issues = n.type === 'condition' ? ['oui', 'non'] : estDecl(n) ? ['fait']
      : scenarios[n.type] ? [...new Set((scenarios[n.type].cas || []).map((c) => c.issue))] : ['fait', 'echec'];
    for (const issue of issues) {
      if (couvertes.has(`${n.cle} ${issue}`)) continue;
      const imp = impossibles.find((x) => x.noeud === n.cle && x.issue === issue);
      if (imp) continue;                          // une exception du type, déclarée dans son scénario
      const b = bloques.get(n.cle);
      if (b) nonProuves.push({ noeud: n.cle, nom: nomNoeud(n.cle), issue, cleRaison: 'pl.code.nonprouve.sortie', vars: { sortie: b.sortie } });
      else if (issue === 'echec' && !scenarios[n.type]) nonProuves.push({ noeud: n.cle, nom: nomNoeud(n.cle), issue, cleRaison: 'pl.code.nonprouve.sans-scenario', vars: {} });
      else nonProuves.push({ noeud: n.cle, nom: nomNoeud(n.cle), issue, cleRaison: 'pl.code.nonprouve.inatteignable', vars: {} });
    }
  }
  const { t } = require('../../core/i18n'); // eslint-disable-line global-require
  return {
    tests,
    nonProuves: nonProuves.map((x) => ({ ...x, raison: t(x.cleRaison, x.vars) })),
    exceptions: impossibles,
    forge,
    statutFin,
  };
}

/* Le fichier `test/chemins.test.js` du livrable : les chemins en données, un `test()` par chemin. Requis par
   `couverture.test.js` (qui vérifie que les traces attendues couvrent chaque issue), il ne joue alors rien. */
function fichierChemins(chemins, graphe) {
  const donnees = JSON.stringify(chemins.tests, null, 2);
  return `'use strict';
// Generated at export from the graph of ${JSON.stringify(uneLigne(graphe.nom))}: one test per path. See README.md, "The tests".
// Each test plays the real program against the fakes of this folder and checks the outcome of every step.
const PATHS = ${donnees};
const STATUT_FIN = ${JSON.stringify(chemins.statutFin)};

module.exports = { PATHS };

if (require.main === module) {
  const os = require('node:os');
  const { describe, test } = require('node:test');
  const { runPath } = require(${JSON.stringify('./harnais')});
  describe('paths', { concurrency: Math.max(1, Math.min(4, os.availableParallelism() - 1)) }, () => {
    for (const p of PATHS) test(p.nom, { timeout: 180000 }, () => runPath(p, { statutFin: STATUT_FIN }));
  });
}
`;
}

module.exports = { genererChemins, fichierChemins, SORTIES_KIT, COMMUNES };
