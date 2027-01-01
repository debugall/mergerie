'use strict';
// L'export des commandes en CSV, pour la comptabilité.

function exporter(commandes) {
  const lignes = ['id;date;total'];
  // Les commandes sans date partent avec une date vide plutôt que « undefined ».
  for (const c of commandes) lignes.push(`${c.id};${c.date || ''};${c.total}`);
  return lignes.join('\n');
}

module.exports = { exporter };
