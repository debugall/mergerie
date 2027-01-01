CREATE TABLE commande (
  id INTEGER PRIMARY KEY,
  client_id INTEGER NOT NULL,
  total REAL NOT NULL,
  code_promo TEXT,
  cree_le TEXT NOT NULL
);
