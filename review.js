'use strict';

// Local checks only. Keep export-blocking errors aligned with core.build().
((core) => {
  const lineBreak = /^(?:\r\n?|\n)$/;
  function visible(value) {
    const {text, tokens} = core.mask(value);
    return text.replace(/⟦T(\d+)⟧/g, (_, i) => lineBreak.test(tokens[i]) ? '\n' : ' ');
  }
  const size = text => text.match(/[\p{L}\p{N}]/gu)?.length || 0;
  const compact = text => text.replace(/\s+/g, ' ').trim();

  function english(text, minimum) {
    // Ignore short names and identifiers. Long all-caps commands are prose too.
    const runs = text.match(/[a-z]+(?:['’\-][a-z]+)*(?:[ \t,;:!?.“”"()]+[a-z]+(?:['’\-][a-z]+)*)*/gi) || [];
    return runs.some(run => {
      const words = run.match(/[a-z]+(?:['’\-][a-z]+)*/gi);
      if(words.length>=4 && words.every(w=>w===w.toUpperCase()))return true;
      return words.length >= minimum && words.filter(w => /^[a-z]/.test(w)).length >= (minimum === 2 ? 1 : 2);
    });
  }

  function scan(doc, termsArray = []) {
    const findings = [];
    const terms = termsArray.filter(t => t?.source?.trim() && t.target?.trim());
    doc.rows.forEach((row, index) => {
      if (row.locked) return;
      const {source, draft = ''} = row;
      const add = (level, message) => findings.push({index, level, message});
      if (!draft) {
        add('info', row.error ? '上次翻译失败，尚无译文，导出时保留原文。' : '尚未翻译，导出时保留原文。');
        return;
      }
      const issue = core.check(source, draft);
      if (issue) {
        add('error', issue);
        return;
      }
      if (row.error) add('warning', '上次翻译失败，仍在使用原有译稿，请确认。');
      const before = visible(source), after = visible(draft);
      const oldLines = before.trim().split('\n'), newLines = after.trim().split('\n');
      const a = size(before), b = size(after);
      if (a && !b) {
        add('warning', '译文没有正文，可能漏译。');
        return;
      }
      if (oldLines.length !== newLines.length) {
        add('warning', '换行有变化，原文 ' + oldLines.length + ' 行，译文 ' + newLines.length + ' 行。请核对是否漏译。');
      } else if (b && oldLines.some((v,i) => size(v) >= 8 && !size(newLines[i]))) {
        add('warning', '原文有正文的行只剩标记或空白，可能漏译。');
      }
      const same = compact(before) === compact(after);
      const nonChinese = (before.match(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu)||[]).length>=2 ||
        (a>=8 && /\p{Script=Cyrillic}/u.test(before));
      if (same && (english(before, 2) || nonChinese)) {
        add('warning', '译文与原文相同，请核对是否漏译。');
      } else if (english(after, 3)) {
        add('warning', '译文中有连续的英文词句，请核对是否需要翻译。');
      }
      const longEnglish = a >= 160 && (before.match(/[A-Za-z]/g)||[]).length >= a*0.8;
      if (a >= 60 && b < a * (longEnglish?0.22:0.15)) add('warning', '译文过短，可能存在漏译或截断。');
      if (a >= 8 && b > a * 3 && b > 80) add('warning', '译文过长，请核对是否有重复或额外说明。');

      const src = before.toLowerCase(), dst = after.toLowerCase();
      const missing = new Set();
      for (const t of terms) {
        if (core.termHit(src,t.source) && !core.termHit(dst,t.target)) {
          missing.add(t.source.trim() + ' → ' + t.target.trim());
        }
      }
      if (missing.size) add('warning', '未找到术语库译名，请核对用词：' + [...missing].join('、'));
    });
    return findings;
  }
  const api = {scan};
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.InkReview = api;
})(typeof module !== 'undefined' && module.exports ? require('./core.js') : Ink);
