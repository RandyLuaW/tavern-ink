const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const read = name => fs.readFileSync(path.join(__dirname, name), 'utf8');

test('distribution includes the noncommercial terms and official download notice', () => {
  const license = read('LICENSE');
  const notice = read('NOTICE.txt');
  for (const phrase of ['免费向他人提供原版或修改版', '禁止任何商业使用', '商业软件', '其他商业项目', '复用本软件的代码']) {
    assert.ok(license.includes(phrase), phrase);
  }
  for (const phrase of ['完全免费', '申请退款', 'free of charge', 'https://github.com/RandyLuaW/tavern-ink']) {
    assert.ok(notice.includes(phrase), phrase);
  }
  assert.ok(read('THIRD-PARTY-NOTICES.txt').length > 0);
  assert.ok(read('CHANGELOG.md').includes('## ' + read('VERSION').trim() + ' '));
});

test('all relative Markdown links in the distribution resolve locally', () => {
  for (const page of ['README.md', 'CHANGELOG.md', 'CONTRIBUTING.md', 'docs/guide.md']) {
    for (const [,target] of read(page).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^(?:https?:|#|mailto:)/i.test(target)) continue;
      const file = path.resolve(__dirname, path.dirname(page), decodeURIComponent(target.split('#')[0]));
      assert.ok(!path.relative(__dirname, file).startsWith('..') && fs.existsSync(file), page + ' has a broken link');
    }
  }
});

test('the introductory lesson uses an ordered world book with an intact macro', () => {
  const { entries } = JSON.parse(read('examples/lantern-harbor.json'));
  assert.equal(Object.keys(entries).length, 2);
  assert.deepEqual(entries[0].key, ['Lantern Harbor']);
  assert.ok(entries[0].order > entries[1].order);
  assert.match(entries[1].content, /\{\{user\}\}/);
  assert.ok(read('README.md').includes(entries[1].comment));
});
