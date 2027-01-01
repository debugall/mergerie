'use strict';
// L'export des commandes en CSV.

function exporter(commandes) {
  const lignes = commandes.map((c) => [c.id, c.date, c.total.toFixed(2), c.client].join(';'));
  return ['id;date;total;client', ...lignes].join('\n');
}

module.exports = { exporter };
