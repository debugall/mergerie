'use strict';
/* LES MODIFICATIONS GROUPÉES PAR DOSSIER, en arbre, comme « Group by Directory » de PhpStorm. Cocher un dossier coche
   tous ses fichiers, sous-dossiers compris ; sa case dit « en partie » quand seule une partie l'est. Un dossier qui ne
   contient qu'un sous-dossier se fond avec lui (`src/app/routes`) : pas trois étages pour un seul fichier. Le filtre
   masque comme ailleurs, sans rien décocher, et un dossier sans fichier visible disparaît avec ses fichiers.
   Ici, les natures ne font plus de sections : la lettre de chaque ligne la dit (U, M, A, R, D, ?). */

const atlParDossier = () => !!atlMemo().parDossier;

function atlArbreDossiers(fichiers) {
  const racine = { dossiers: new Map(), fichiers: [] };
  for (const f of fichiers) {
    const parties = f.path.split('/');
    let n = racine;
    for (const p of parties.slice(0, -1)) {
      if (!n.dossiers.has(p)) n.dossiers.set(p, { dossiers: new Map(), fichiers: [] });
      n = n.dossiers.get(p);
    }
    n.fichiers.push(f);
  }
  return racine;
}

function atlDossiersHtml(fichiers) {
  const lignes = [];
  const parNom = (a, b) => a.localeCompare(b);
  const descendre = (n, chemin, prof) => {
    for (const nom of [...n.dossiers.keys()].sort(parNom)) {
      let sous = n.dossiers.get(nom);
      let libelle = nom;
      // Un seul sous-dossier et aucun fichier : on fond les deux étages en un.
      while (!sous.fichiers.length && sous.dossiers.size === 1) {
        const [suite, enfant] = [...sous.dossiers.entries()][0];
        libelle += `/${suite}`;
        sous = enfant;
      }
      const plein = chemin ? `${chemin}/${libelle}` : libelle;
      lignes.push(`<li class="atl-dossier" data-dossier="${esc(plein)}" style="--atl-prof:${prof}">
        <input type="checkbox" class="atl-coche-dossier" aria-label="${esc(tr('git.atelier.folder-check', { dossier: plein }))}" />
        <span class="atl-dossier-nom" title="${esc(plein)}">${svgIco('folder')}<code>${esc(libelle)}</code></span>
        <span class="muted atl-dossier-n"></span>
      </li>`);
      descendre(sous, plein, prof + 1);
    }
    for (const f of [...n.fichiers].sort((a, b) => parNom(a.path, b.path))) lignes.push(atlLigneHtml(f, { prof }));
  };
  descendre(atlArbreDossiers(fichiers), '', 0);
  return `<section class="atl-groupe atl-par-dossier"><ul class="atl-fichiers">${lignes.join('')}</ul></section>`;
}

// Les cases de fichier d'un dossier (descendants compris) — les visibles seulement, comme « Tout cocher ».
const atlCochesDuDossier = (dossier) => $$('#atlGrille .atl-fichier:not([hidden])')
  .filter((li) => li.dataset.path.startsWith(`${dossier}/`))
  .map((li) => li.querySelector('.atl-coche'));

// Après le filtre : un dossier sans fichier visible se masque, et chacun dit combien il en montre.
function atlFiltrerDossiers() {
  for (const li of $$('#atlGrille .atl-dossier')) {
    const n = atlCochesDuDossier(li.dataset.dossier).length;
    li.hidden = n === 0;
    const compte = li.querySelector('.atl-dossier-n');
    if (compte) compte.textContent = n ? String(n) : '';
  }
}

// La case d'un dossier suit celles de ses fichiers : cochée, vide, ou « en partie ».
function atlMajDossiers() {
  for (const li of $$('#atlGrille .atl-dossier')) {
    const coches = atlCochesDuDossier(li.dataset.dossier);
    const n = coches.filter((c) => c.checked).length;
    const caseD = li.querySelector('.atl-coche-dossier');
    caseD.checked = coches.length > 0 && n === coches.length;
    caseD.indeterminate = n > 0 && n < coches.length;
  }
}

function atlCocherDossier(caseD) {
  const dossier = caseD.closest('.atl-dossier').dataset.dossier;
  for (const c of atlCochesDuDossier(dossier)) {
    c.checked = caseD.checked;
    if (c.checked) ATL.choisis.add(c.value); else ATL.choisis.delete(c.value);
  }
}
