'use strict';
// L'export des commandes en CSV, pour la comptabilité (séparateur « ; », attendu par leur tableur).

function exporter(commandes) {
  const lignes = ['id;date;total'];
  for (const c of commandes) lignes.push(`${c.id};${c.date};${c.total}`);
  return lignes.join('\n');
}

module.exports = { exporter };
