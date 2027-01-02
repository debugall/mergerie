'use strict';
/* LA FIN D'UN BLOC DE PROTOCOLE, MAL ÉCRITE. Un petit modèle ferme parfois `<<<FINDINGS n` par `>>>FINDINGS n`, ou en
 * répétant l'ouverture, au lieu de `FINDINGS n>>>` : la réponse est complète, et on la jetait. Ces deux variantes sont
 * remises d'équerre, seules sur leur ligne et au nonce du run — qu'une donnée ne connaît pas. L'ouverture répétée ne
 * vaut fin qu'une fois, en DERNIÈRE ligne de la réponse : ailleurs, c'est un bloc recommencé. Une vraie fin présente,
 * rien n'est touché ; un bloc tronqué reste tronqué. */
function refermer(texte, nom, nonce) {
  const s = String(texte == null ? '' : texte);
  const ouverture = `<<<${nom} ${nonce}`;
  const fin = `${nom} ${nonce}>>>`;
  const debut = nonce ? s.indexOf(ouverture) : -1;
  if (debut === -1 || s.indexOf(fin, debut) !== -1) return s;
  const lignes = s.slice(debut).split('\n');
  const est = (l, attendu) => l.length <= 200 && l.trim() === attendu;
  let i = lignes.findIndex((l) => est(l, `>>>${nom} ${nonce}`));
  if (i === -1) {
    let bout = lignes.length - 1;
    while (bout > 0 && !lignes[bout].trim()) bout -= 1;
    if (bout > 0 && est(lignes[bout], ouverture) && lignes.filter((l) => l.includes(ouverture)).length === 2) i = bout;
  }
  if (i === -1) return s;
  lignes[i] = fin;
  return s.slice(0, debut) + lignes.join('\n');
}

module.exports = { refermer };
