'use strict';
/* LE 👍 NORMALISÉ — la même forme `{ count, byMe, myId, by }` sur les deux forges.
 *
 * GitLab rend des award emoji (`name: 'thumbsup'`, `user.username`), GitHub des réactions
 * (`content: '+1'`, `user.login`). L'écran et la route ne connaissent que la forme commune : un
 * écart ici ferait dire « le mien y est » sur une forge et pas sur l'autre. */
const { test, before, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

describe('normaliserPouces : même forme sur GitLab et GitHub', () => {
  let forge;
  before(() => {
    process.env.MERGERIE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pouce-'));
    forge = require('../src/forge');
  });

  test('GitLab : ne compte que `thumbsup`, reconnaît le mien et rend son id', () => {
    const r = forge.gitlab.normaliserPouces([
      { id: 1, name: 'thumbsup', user: { username: 'lina' } },
      { id: 2, name: 'thumbsdown', user: { username: 'bob' } },
      { id: 3, name: 'thumbsup', user: { username: 'moi' } },
    ], 'moi');
    assert.deepEqual(r, { count: 2, byMe: true, myId: '3', by: ['lina', 'moi'] });
  });

  test('GitHub : ne compte que `+1`, reconnaît le mien et rend son id', () => {
    const r = forge.github.normaliserPouces([
      { id: 10, content: '+1', user: { login: 'dan' } },
      { id: 11, content: 'heart', user: { login: 'moi' } },
    ], 'moi');
    assert.deepEqual(r, { count: 1, byMe: false, myId: null, by: ['dan'] });
  });

  test('sans compte connu, ni réponse exploitable : rien n’est « le mien », rien ne casse', () => {
    for (const c of [forge.gitlab, forge.github]) {
      assert.deepEqual(c.normaliserPouces(null, ''), { count: 0, byMe: false, myId: null, by: [] });
    }
    assert.equal(forge.gitlab.normaliserPouces([{ id: 1, name: 'thumbsup', user: { username: 'moi' } }], '').byMe, false);
  });

  test('démo : semée depuis le compte de la carte, sans le mien, et le geste se lit en retour', () => {
    const demo = require('../src/demo/comments');
    assert.deepEqual(demo.thumbs(9001, 2), { count: 2, byMe: false, myId: null, by: ['lina', 'karim'] });
    const pose = demo.thumb(9001, 2, true);
    assert.equal(pose.count, 3);
    assert.equal(pose.byMe, true);
    assert.equal(demo.thumb(9001, 2, true).count, 3, 'demander « posé » deux fois ne double pas');
    assert.deepEqual(demo.thumb(9001, 2, false), { count: 2, byMe: false, myId: null, by: ['lina', 'karim'] });
  });

  test('les deux clients exposent les trois gestes', () => {
    for (const c of [forge.gitlab, forge.github]) {
      for (const f of ['mrThumbs', 'addMrThumb', 'removeMrThumb']) assert.equal(typeof c[f], 'function', f);
    }
  });
});
