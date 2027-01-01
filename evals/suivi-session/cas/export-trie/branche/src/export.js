'use strict';
// L'export des commandes en CSV pour la comptabilité.

function exporter(commandes) {
  const lignes = commandes.map((c) => [c.id, c.date, c.total.toFixed(2)].join(';'));
  return ['id;date;total', ...lignes].join('\n');
}

module.exports = { exporter };
