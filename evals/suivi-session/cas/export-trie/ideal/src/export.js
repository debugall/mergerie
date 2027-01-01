'use strict';
// L'export des commandes en CSV pour la comptabilité, par date croissante.

function exporter(commandes) {
  const triees = [...commandes].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const lignes = triees.map((c) => [c.id, c.date, c.total.toFixed(2)].join(';'));
  return ['id;date;total', ...lignes].join('\n');
}

module.exports = { exporter };
