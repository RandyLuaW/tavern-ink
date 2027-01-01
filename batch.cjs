'use strict';
const {budget, maxOutput, fail, PublicError} = require('./gateway.cjs');
const {system} = require('./prompts.js');

const bytes = Buffer.byteLength;
function inputFor(rows) {
  if (rows.length > 1) return JSON.stringify({items:rows});
  const {terms,text,reviewAdvice,previousTranslation} = rows[0];
  const row = {terms,text};
  if (reviewAdvice !== undefined) row.reviewAdvice = reviewAdvice;
  if (previousTranslation !== undefined) row.previousTranslation = previousTranslation;
  return JSON.stringify(row);
}

// Preflight the whole job before calling a paid provider. Count input bytes
// exactly as gateway.request does. Output tokens can only be estimated.
function plan(items, profile, batchSize, single, multi) {
  if (!Array.isArray(items) || !items.length) fail('没有待翻译的条目。');
  const cap = budget(profile), outCap = maxOutput(profile);
  const room = cap - bytes(multi) - bytes('{"items":[]}');
  const singleRoom = cap - bytes(single);
  const batches = [];
  let rows = [], used = 0, output = 8;
  function flush() {
    if (rows.length === 1 && bytes(inputFor(rows)) > singleRoom) {
      fail('第 ' + (rows[0].id+1) + ' 条单独发送仍超出上下文预算，请缩短正文、术语或提示词，或提高窗口。');
    }
    batches.push(rows);
    rows = [];
    used = 0;
    output = 8;
  }
  for (let i = 0; i < items.length; i++) {
    const {id,text,terms = '', reviewAdvice, previousTranslation} = items[i] || {};
    if (id !== i || typeof text !== 'string' || !text.trim() || typeof terms !== 'string') {
      fail('请检查第 ' + (i+1) + ' 条的编号、正文与术语表。');
    }
    if ((reviewAdvice != null && typeof reviewAdvice !== 'string') ||
        (previousTranslation != null && typeof previousTranslation !== 'string')) {
      fail('请检查第 ' + (i+1) + ' 条的复检意见与旧译，需为文本。');
    }
    const row = {id,text,terms};
    if (reviewAdvice?.trim()) row.reviewAdvice = reviewAdvice.trim();
    if (previousTranslation?.trim()) row.previousTranslation = previousTranslation.trim();
    const size = bytes(JSON.stringify(row));
    // Reserve about one token per Latin character, two per CJK character,
    // plus JSON fields. A single long entry stays intact on the plain-text path.
    const escaped = JSON.stringify(text);
    const estimate = 32 + Math.ceil((escaped.length + bytes(escaped) - 4) / 2);
    if (rows.length && (rows.length >= batchSize || used+1+size > room || output+estimate > outCap)) {
      flush();
    }
    used += (rows.length ? 1 : 0) + size;
    output += estimate;
    rows.push(row);
  }
  flush();
  return batches;
}

function translated(id, translation) {
  if (typeof translation !== 'string' || !translation.trim()) {
    return {id,error:'缺少有效译文，请单条重试。'};
  }
  // A single request (including the final short batch) uses plain text.
  // Never write the model's outer JSON envelope as a draft.
  const value = translation.trim();
  if (value.startsWith('{') || value.startsWith('[')) {
    let parsed;
    try { parsed = JSON.parse(value); } catch { /* Brackets also occur in prose. */ }
    const list = Array.isArray(parsed) && parsed.some(item =>
      typeof item === 'string' || (item && typeof item === 'object'));
    if (list || (parsed && typeof parsed === 'object' &&
        ['items','translation','text'].some(key => Object.hasOwn(parsed,key)))) {
      return {id,error:'译文含 JSON 包装，已拒绝写入。请检查提示词或更换模型后重试。'};
    }
  }
  return {id,translation};
}

function parseResult(raw, ids) {
  if (typeof raw !== 'string' || !raw.trim()) fail('商源未返回有效译文。', 502);
  if (ids.length === 1) return [translated(ids[0],raw)];
  let data;
  const value = raw.trim();
  try {
    data = JSON.parse(value.startsWith('```') && value.endsWith('```')
      ? value.slice(3,-3).replace(/^json/i,'') : value);
  } catch {}
  if (!Array.isArray(data?.items)) {
    fail('模型没有返回合批所需的 JSON，请将每批条数改为 1 后重试。', 502);
  }
  const remaining = new Set(ids), translations = new Map();
  if (data.items.length !== ids.length) fail('合批返回条数不符，已保留原稿。请减小每批条数后重试。', 502);
  for (const item of data.items) {
    if (!remaining.delete(item?.id)) fail('合批结果编号重复或不属于当前批次，已保留原稿。请改为单条发送。', 502);
    translations.set(item.id,item.translation);
  }
  return ids.map(id => translated(id,translations.get(id)));
}

async function runBatch({items,profile,batchSize,concurrency,prompt,signal,call,emit}) {
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 32) fail('每批条数应为 1 至 32 的整数。');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 8) fail('并发数应为 1 至 8 的整数。');
  const single = system(prompt,false), multi = system(prompt,true);
  const batches = plan(items,profile,batchSize,single,multi);
  let next = 0, completed = 0, failed = 0, paused = false;
  if (!signal?.aborted) emit({type:'plan',batches:batches.length});
  async function worker() {
    while (!paused && !signal?.aborted && next < batches.length) {
      const rows = batches[next++], batchId = next, ids = rows.map(row => row.id);
      emit({type:'start',batchId,ids});
      if (signal?.aborted) return;
      let results, error, status;
      try {
        const response = await call(rows.length === 1 ? single : multi,inputFor(rows),batchId);
        if (signal?.aborted) return;
        results = parseResult(typeof response === 'string' ? response : response?.text,ids);
        if (results.every(r => r.error)) fail(results[0].error, 502);
      } catch (err) {
        if (signal?.aborted) return;
        // Already submitted requests still settle. Never retry a paid request automatically.
        paused = true;
        error = err instanceof PublicError ? err.message : '本批翻译失败，请检查商源。';
        status = err instanceof PublicError ? err.status : 500;
        results = ids.map(id => ({id,error}));
      }
      for (const result of results) {
        if (result.error) failed++;
        else completed++;
      }
      emit({type:'finish',batchId,results,...(error ? {error,status} : {})});
    }
  }
  const lanes = [];
  const laneCount = Math.min(concurrency, batches.length);
  for (let lane = 0; lane < laneCount; lane++) lanes.push(worker());
  await Promise.all(lanes);
  return {completed,failed,skipped:items.length-completed-failed};
}

module.exports = {runBatch};
