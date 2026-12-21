.PHONY: test

# Toute la suite (3 fichiers à la fois, plafond 5 min par test et par fichier — voir scripts/test.js).
# Quelques fichiers seulement : make test FILES="test/e2e-retouches.test.js test/unit-retouches.test.js"
test:
	npm test -- $(FILES)
