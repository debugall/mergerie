'use strict';
// Le client du transporteur. En développement, un bouchon qui répond après un temps variable, comme le vrai service.

function interroger(codePostal) {
  const latence = 40 + Math.floor(Math.random() * 100);
  return new Promise((r) => setTimeout(() => r(String(codePostal).startsWith('75') ? 1 : 3), latence));
}

module.exports = { interroger };
