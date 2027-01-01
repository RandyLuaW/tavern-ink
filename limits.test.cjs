'use strict';
// Regression tests for automatic (empty) context/output limits. All data is
// synthetic and stays local; no real provider or saved profile is touched.
const test = require('node:test');
const assert = require('node:assert/strict');
const { budget, maxOutput, request } = require('./gateway.cjs');
const { runBatch } = require('./batch.cjs');
const { runGlossary } = require('./glossary.cjs');

const base = {
  model: 'demo', protocol: 'chat', effort: 'auto',
  endpoint: 'http://127.0.0.1:1/v1/chat/completions', key: '',
};

test('窗口与最大输出留空不设本地预算、不向上游传限制，显式填写仍生效', () => {
  assert.equal(budget({}), Infinity);
  assert.equal(budget({context: '', output: ''}), Infinity);
  assert.equal(budget({output: 1024}), Infinity);
  assert.equal(budget({context: 8192}), 8192 - 128);
  assert.equal(budget({context: 8192, output: 1024}), 8192 - 1024 - 128);
  assert.equal(maxOutput({output: ''}), Infinity);
  assert.equal(maxOutput({output: 1024}), 1024);

  const chat = request(base, '系统', '输入');
  assert.deepEqual(Object.keys(chat).sort(), ['messages', 'model', 'stream']);
  assert.ok(!('max_tokens' in chat) && !('max_completion_tokens' in chat));
  const responses = request({ ...base, protocol: 'responses' }, '系统', '输入');
  assert.ok(!('max_output_tokens' in responses));

  assert.equal(request({ ...base, output: 2048 }, '系统', '输入').max_tokens, 2048);
  assert.equal(request({ ...base, output: 2048, effort: 'high' }, '系统', '输入').max_completion_tokens, 2048);
  assert.equal(request({ ...base, protocol: 'responses', output: 2048 }, '系统', '输入').max_output_tokens, 2048);

  assert.throws(() => request({ ...base, context: 400 }, '系'.repeat(200), '{"text":"x"}'), /超出上下文预算/);
  assert.doesNotThrow(() => request(base, '系'.repeat(5000), 'x'.repeat(5000)));
  assert.doesNotThrow(() => request({ ...base, context: '', output: 2048 }, '系'.repeat(5000), 'x'.repeat(5000)));
});

test('合批规划留空时不套用旧默认数值，用户填写的限制仍约束分批', async () => {
  const prompt = '简体中文。';
  const rows = n => Array.from({ length: n }, (_, id) => ({ id, text: 'hello ⟦T0⟧ ' + id, terms: 'word=' + id }));
  const reply = input => {
    const { items, text } = JSON.parse(input);
    return items ? JSON.stringify({ items: items.map(({ id }) => ({ id, translation: '译' + id })).reverse() })
      : '译' + text.slice(-1);
  };
  function run(profile, items, batchSize = 8) {
    const requests = [];
    const result = runBatch({
      items, profile, batchSize, concurrency: 1, prompt, emit: () => {},
      call: (system, input, id) => { requests.push({ system, input, id }); return reply(input); },
    });
    return { requests, result };
  }

  const blank = run({ context: '', output: '' }, rows(40), 32);
  assert.deepEqual(await blank.result, { completed: 40, failed: 0, skipped: 0 });
  assert.equal(blank.requests.length, 2);

  const huge = run({}, [{ id: 0, text: '长'.repeat(20000), terms: '' }]);
  assert.deepEqual(await huge.result, { completed: 1, failed: 0, skipped: 0 });
  assert.equal(huge.requests.length, 1);

  const longRows = rows(2).map(r => ({ ...r, text: 'a'.repeat(64) + 'Y' }));
  const blankTwo = run({ context: '', output: '' }, longRows);
  assert.equal(blankTwo.requests.length, 1);
  const outLimited = run({ context: '', output: 120 }, longRows);
  assert.deepEqual(await outLimited.result, { completed: 2, failed: 0, skipped: 0 });
  assert.equal(outLimited.requests.length, 2);

  const tight = run({ context: 3000, output: '' }, [{ id: 0, text: '词'.repeat(2000), terms: '' }]);
  await assert.rejects(tight.result, /超出上下文预算/);
});

test('术语任务留空时按条数上限分批，不出现旧默认值或无效分批', async () => {
  const signal = new AbortController().signal;
  const common = { signal, progress: () => {}, profile: { context: '', output: '' } };

  const aliasCalls = [];
  const aliasItems = Array.from({ length: 40 }, (_, index) => ({ index, source: 'Mira' + index }));
  const aliases = await runGlossary({ task: 'aliases', items: aliasItems }, {
    ...common,
    call: async (_, input) => {
      const body = JSON.parse(input);
      aliasCalls.push(body.items.length);
      return JSON.stringify({ items: body.items.map(({ index }) => ({ index, target: '米拉' })) });
    },
  });
  assert.deepEqual(aliasCalls, [32, 8]);
  assert.equal(aliases.items.length, 40);
  assert.ok(aliases.items.every(item => item.target === '米拉'));

  const refineCalls = [];
  const terms = Array.from({ length: 20 }, (_, i) => ({
    source: 'Word' + i, target: '词' + i, note: '', category: '专名',
  }));
  const refined = await runGlossary({ task: 'refine', terms, segments: ['context'], summary: '摘要' }, {
    ...common,
    call: async (_, input) => {
      const body = JSON.parse(input);
      refineCalls.push(body.items.length);
      return JSON.stringify({ terms: body.items.map(({ term }) => ({
        source: term.source, target: term.target, note: term.note || '音译',
      })) });
    },
  });
  assert.deepEqual(refineCalls, [16, 4]);
  assert.equal(refined.terms.length, 20);

  const seen = [];
  const part = 'Mira ' + '渡'.repeat(650);
  const analysis = await runGlossary({ task: 'analysis', segments: [part, part] }, {
    ...common,
    progress: message => seen.push(message),
    call: async () => JSON.stringify({ summary: '小镇', terms: [] }),
  });
  assert.deepEqual(seen, ['整卡阅读 1 / 1']);
  assert.equal(analysis.summary, '小镇');
});
