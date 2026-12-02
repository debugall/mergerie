'use strict';
/* Le code à l'écran, partagé par la visionneuse des merge requests et Git · Dépôt local : la
   coloration syntaxique générique et l'arbre de dossiers bâti depuis une liste de chemins. */

// Coloration syntaxique générique (commentaires, chaînes, nombres, mots-clés).
// Tokenise le code BRUT puis échappe chaque token (pas de casse d'entités HTML).
const CODE_TOKEN = /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(\d[\w.]*)\b|\b(function|fn|return|if|else|elseif|for|foreach|while|do|switch|case|break|continue|const|let|var|class|extends|implements|interface|trait|enum|new|public|private|protected|static|readonly|abstract|final|void|null|true|false|undefined|this|self|parent|echo|print|require|require_once|include|include_once|use|namespace|async|await|try|catch|finally|throw|throws|import|from|export|default|typeof|instanceof|yield|global|as|match)\b/g;
function highlightCode(code) {
  if (!code) return '';
  let out = ''; let last = 0; let m;
  CODE_TOKEN.lastIndex = 0;
  while ((m = CODE_TOKEN.exec(code))) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? 'c-com' : m[2] ? 'c-str' : m[3] ? 'c-num' : 'c-kw';
    out += `<span class="${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  out += esc(code.slice(last));
  return out;
}

// Des objets `{ path, … }` → un arbre `{ children: { nom: { children } | { file } } }`.
function buildTree(files) {
  const root = { children: {} };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    parts.forEach((p, i) => {
      node.children = node.children || {};
      if (i === parts.length - 1) node.children[p] = { file: f };
      else { if (!node.children[p]) node.children[p] = { children: {} }; node = node.children[p]; }
    });
  }
  return root;
}
