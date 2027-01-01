'use strict';
// L'export CSV des lignes de facture (une ligne par ligne de facture, séparateur point-virgule).
function exportCsv(lignes) {
  return lignes.map((l) => [l.libelle, l.ht, l.tva, l.ttc].join(';')).join('\n');
}

module.exports = { exportCsv };
