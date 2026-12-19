'use strict';
/* Lire le corps des requêtes (JSON) et servir les fichiers statiques.
   Extrait de server.js (réorganisation de src/ par couches) : les corps sont ceux du serveur, au mot près. */
const { app } = require('../app');
const express = require('express');
const path = require('path');
const { assemblerPage } = require('../../core/page');

const PUBLIC = path.join(__dirname, '..', '..', '..', 'public');
const INDEX = path.join(PUBLIC, 'index.html');

app.use(express.json({ limit: '20mb' })); // marge pour les captures de ticket (base64)
/* Fichiers statiques. `no-cache` = le navigateur peut mettre en cache mais DOIT
   revalider avant chaque usage (requête conditionnelle → 304 si inchangé, contenu
   frais sinon). Évite le piège « je ne vois pas mes changements » sans forcer un
   rechargement complet à chaque fois : un simple refresh récupère la dernière version. */
/* LA PAGE EST ASSEMBLÉE PAR MORCEAUX (`src/core/page.js`) : `index.html` est une coquille et
   des marqueurs `<!--@include html/…-->`, résolus ici pour `/` et `/index.html` — la route est
   posée AVANT `express.static`, qui passe en `index: false` pour ne plus servir le gabarit brut.
   Mêmes en-têtes qu'un fichier statique (`no-cache`, la CSP posée par `entetes.js` avant), et
   un morceau modifié est servi sans redémarrage. */
app.get(['/', '/index.html'], async (req, res, next) => {
  try {
    res.setHeader('Cache-Control', 'no-cache');
    const plugins = require('../../plugins');
    /* Juste après un (re)démarrage, les plugins s'activent encore : on attend la fin (10 s au plus) plutôt que de servir une
       page sans leurs onglets, qu'il fallait recharger une seconde fois pour voir. */
    await plugins.pret();
    // Les plugins ACTIFS apportent leurs morceaux : relus à chaque requête, une bascule se voit au rechargement.
    res.type('html').send(assemblerPage(INDEX, { fragments: plugins.fragmentsDePage() }));
  } catch (e) { next(e); }
});
app.use(express.static(PUBLIC, {
  index: false,
  setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache'),
}));
