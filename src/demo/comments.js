'use strict';
/* Commentaires de MR en mode démo.

   Les routes de commentaires tapaient directement la forge : sans jeton, la démo affichait
   « commentaires indisponibles » et la moitié de l'écran de review restait morte. On sert
   donc un fil fictif, en mémoire — il n'a pas à survivre au redémarrage, la démo se resème.

   Le jeu contient volontairement UN commentaire de moi et UN d'un collègue : c'est ce qui
   rend visible la règle « on ne modifie que les siens ». */

const { L } = require('./langue');

const ME = 'moi';

const iso = (h) => new Date(Date.now() - h * 3600000).toISOString();

// mrId -> discussions (forme normalisée GitLab, celle que le serveur simplifie ensuite)
const store = new Map();
let seq = 5000;

/* `body` : un texte, ou une fonction pour les commentaires SEMÉS — ils suivent la langue de l'écran à chaque
   lecture (`list`), alors que ce qu'on a tapé ou modifié reste tel quel. */
function note(author, body, position, hoursAgo) {
  seq += 1;
  return {
    id: seq,
    body,
    system: false,
    created_at: iso(hoursAgo),
    resolved: false,
    author: { name: author, username: author },
    position: position || null,
  };
}

function seed(mrId) {
  const discs = [
    { id: `d-${mrId}-1`, notes: [note('lina', () => L('Peux-tu extraire ce calcul dans une fonction ? Il sert aussi dans le rapport mensuel.', 'Can you extract this computation into a function? It is also used in the monthly report.'), null, 30)] },
    { id: `d-${mrId}-2`, notes: [note(ME, () => L('Bien vu. Je le sors dans `src/pricing.js` et j’ajoute un test sur les arrondis.', 'Good catch. I’ll move it to `src/pricing.js` and add a test on rounding.'), null, 28)] },
    {
      id: `d-${mrId}-3`,
      notes: [note(ME, () => L('Attention : ici le total est recalculé à chaque rendu, alors qu’il ne dépend que du panier.', 'Careful: the total is recomputed on every render here, although it only depends on the cart.'),
        { new_path: 'src/checkout/cart.js', old_path: null, new_line: 44, old_line: null }, 26)],
    },
  ];
  store.set(mrId, discs);
  return discs;
}

const fils = (mrId) => store.get(mrId) || seed(mrId);
const lue = (n) => (typeof n.body === 'function' ? { ...n, body: n.body() } : n);
const list = (mrId) => fils(mrId).map((d) => ({ ...d, notes: d.notes.map(lue) }));

function reply(mrId, discussionId, body) {
  const d = fils(mrId).find((x) => String(x.id) === String(discussionId));
  if (!d) throw new Error(L('Discussion introuvable (démo).', 'Discussion not found (demo).'));
  const n = note(ME, body, d.notes[0] && d.notes[0].position, 0);
  d.notes.push(n);
  return n;
}

function post(mrId, body, position) {
  seq += 1;
  const d = { id: `d-${mrId}-${seq}`, notes: [note(ME, body, position, 0)] };
  fils(mrId).push(d);
  return d;
}

/* Modifie une note. On refuse celles des autres au lieu de laisser passer : en vrai c'est
   la forge qui refuse, et une démo qui autorise ce que la réalité interdit ment. */
function update(mrId, noteId, body) {
  for (const d of fils(mrId)) {
    const n = d.notes.find((x) => String(x.id) === String(noteId));
    if (!n) continue;
    if (n.author.username !== ME) throw new Error(L('On ne modifie que ses propres commentaires.', 'You can only edit your own comments.'));
    n.body = body;
    return n;
  }
  throw new Error(L('Commentaire introuvable (démo).', 'Comment not found (demo).'));
}

/* Résoudre un fil, approuver : en mémoire, comme le reste. Une démo qui refuse le geste que
   l'écran propose ment autant qu'une démo qui en autorise trop. */
function resolve(mrId, discussionId, resolved) {
  const d = fils(mrId).find((x) => String(x.id) === String(discussionId));
  if (!d) throw new Error(L('Discussion introuvable (démo).', 'Discussion not found (demo).'));
  for (const n of d.notes) n.resolved = !!resolved;
  return { ok: true, resolved: !!resolved };
}
const approbations = new Map();   // mrId -> Set(usernames)
function approve(mrId, unapprove) {
  const s = approbations.get(mrId) || new Set(['lina']);
  if (unapprove) s.delete(ME); else s.add(ME);
  approbations.set(mrId, s);
  return { ok: true };
}
function approvals(mrId) {
  const s = approbations.get(mrId) || new Set(['lina']);
  return { approvedBy: [...s], byMe: s.has(ME), required: 1, left: s.size ? 0 : 1 };
}
/* Les 👍 : semés depuis le compte que porte la ligne `mr` (la démo en sème déjà), attribués à
   des collègues fictifs — le mien n'y est pas au départ, pour que le geste ait un effet visible. */
const COLLEGUES = ['lina', 'karim', 'sofia', 'theo', 'ines'];
const pouces = new Map();   // mrId -> Set(usernames)
function pouceSet(mrId, initial) {
  if (!pouces.has(mrId)) pouces.set(mrId, new Set(COLLEGUES.slice(0, Math.max(0, Number(initial) || 0))));
  return pouces.get(mrId);
}
function thumbs(mrId, initial) {
  const s = pouceSet(mrId, initial);
  return { count: s.size, byMe: s.has(ME), myId: s.has(ME) ? `demo-${mrId}` : null, by: [...s] };
}
function thumb(mrId, initial, on) {
  const s = pouceSet(mrId, initial);
  if (on) s.add(ME); else s.delete(ME);
  return thumbs(mrId, initial);
}
module.exports = { ME, list, reply, post, update, resolve, approve, approvals, thumbs, thumb };
