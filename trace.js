'use strict';

(() => {
  // Limits apply to the entire page, including requests from earlier projects.
  const limit = 120, maxCalls = 12, maxChars = 4 * 1024 * 1024;
  const clip = (value, size) => {
    const text = String(value ?? '');
    return text.length > size ? text.slice(0, size) + '…（已截断）' : text;
  };
  const secretKey = /^(?:authorization|proxy-authorization|x-api-key|api[_-]?key|access_token|refresh_token|id_token|client_secret|secret|password|sealed|token|credential|key)$/i;
  // Redact credential-like tokens in strings without touching ordinary prose such as "key: value" or "Bearer bonds".
  const redact = value => String(value)
    .replace(/(\bBearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1（已隐藏）')
    .replace(/([?&](?:api[_-]?key|key|token|access_token|secret)=)[^&\s#]+/gi, '$1（已隐藏）');
  function endpoint(value) {
    const raw = String(value ?? '');
    try {
      const url = new URL(raw);
      if (['http:', 'https:'].includes(url.protocol)) return clip(url.origin + url.pathname, 1024);
    } catch { /* A local route may be a relative path. */ }
    return /^\/(?!\/)/.test(raw) ? clip(raw.split(/[?#]/)[0], 1024) : '';
  }
  function snapshot(body) {
    if (body == null) return {reason:'此请求没有 JSON 正文。'};
    try {
      const json = JSON.stringify(body, (key, value) => {
        if (secretKey.test(key)) return '（已隐藏）';
        return typeof value === 'string' ? redact(value) : value;
      }, 2);
      if (json.length > maxChars) return {reason:'请求正文过大，仅保留请求信息。'};
      return {json};
    } catch {
      return {reason:'无法读取请求正文。'};
    }
  }

  function createLog(changed = () => {}, now = Date.now) {
    const entries = [];
    let sequence = 0, sentOrder = 0;
    function add(fields) {
      const entry = {id: ++sequence, start:now(), calls:[], ...fields};
      if (entries.length >= limit) {
        const i = entries.findLastIndex(e => e.state !== 'pending');
        entries.splice(i < 0 ? entries.length - 1 : i, 1);
      }
      entries.unshift(entry);
      changed();
      return entry.id;
    }
    function start(options) {
      const {label, model, count} = options || {};
      return add({state:'pending', label:clip(label || '接口请求', 160), model:clip(model, 256),
        count:Number.isSafeInteger(count) && count > 0 ? count : 0});
    }
    function note(message) {
      add({state:'note', label:'运行提示', message:clip(redact(message ?? ''), 4096)});
    }
    function request(id, options) {
      const {method, url, body, timeoutMs} = options || {};
      const entry = entries.find(e => e.id === id && e.state === 'pending');
      if (!entry) return;
      const calls = entry.calls;
      const call = {number:(calls.at(-1)?.number || 0) + 1, order:++sentOrder, sent:now(), method:clip(method || 'POST', 12),
        url:endpoint(url), timeout:Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 0, ...snapshot(body)};
      if (calls.length >= maxCalls) calls.shift();
      calls.push(call);
      // Preserve the newest complete bodies, never present a partial JSON as copyable.
      // Space freed by dropping a larger request stays available for smaller older ones.
      let remaining = maxChars;
      const all = entries.flatMap(e => e.calls).filter(c => c.json).sort((a,b) => b.order - a.order);
      for (const c of all) {
        if (c.json.length <= remaining) { remaining -= c.json.length; continue; }
        delete c.json;
        c.reason = '已达到本页日志容量，旧请求正文已释放。';
      }
      changed();
    }
    function http(id, value) {
      if (value == null || value === '') return;
      const entry = entries.find(e => e.id === id && e.state === 'pending');
      if (!entry) return;
      entry.status = clip(value, 80);
      const call = entry.calls.at(-1);
      if (call) call.http = entry.status;
      changed();
    }
    function end(id, outcome) {
      const {error, status} = outcome || {};
      const entry = entries.find(e => e.id === id && e.state === 'pending');
      if (!entry) return;
      entry.end = now();
      const rawError = error instanceof Error || error && typeof error === 'object' && typeof error.message === 'string'
        ? error.message : error;
      entry.error = rawError ? clip(redact(rawError), 4096) : '';
      entry.status = clip(status == null || status === '' ? entry.status ?? '' : status, 80);
      const code = /^\d{3}$/.test(entry.status) ? Number(entry.status) : 0;
      if (entry.error || code >= 400 || /^(?:error|failed|failure|timeout|timedout|异常|超时)$/i.test(entry.status)) entry.state = 'error';
      else if (code === 499 || /^(?:已停止|stopped|aborted|cancelled)$/i.test(entry.status)) entry.state = 'stopped';
      else entry.state = 'done';
      changed();
    }
    function clear() {
      entries.length = 0;
      changed();
    }
    return {entries, start, request, end, http, note, clear};
  }

  const seconds = ms => (Math.max(0, ms) / 1000).toFixed(1) + ' 秒';
  function timing(entry, now) {
    if (entry.state === 'note') return '';
    const call = entry.calls.at(-1);
    const elapsed = seconds((entry.end ?? now) - entry.start);
    if (entry.state !== 'pending') return '用时 ' + elapsed;
    if (!call) return '已等待 ' + elapsed;
    const waiting = now - call.sent;
    const overdue = call.timeout && waiting >= call.timeout;
    return (overdue ? '已达超时设置，仍在等待结果 · ' : '请求已等待 ') + seconds(waiting);
  }
  if (typeof module !== 'undefined' && module.exports) module.exports = {createLog, timing};
  if (typeof window === 'undefined') return;

  const log = createLog(render);
  const states = {pending:'进行中', done:'完成', error:'异常', note:'提示', stopped:'已停止'};
  const rows = new Map();
  let dialog, list, detail, timer, current, selectedCall, filter = '';
  const reminder = '仅在本页保留最多 ' + limit + ' 条，刷新后清除。请求含原文和提示词，请谨慎分享。';
  const activeCall = () => current?.calls.find(c => c.number === selectedCall) || current?.calls.at(-1);
  const get = name => dialog.querySelector('.trace-' + name);
  const timeOf = t => new Date(t).toTimeString().slice(0, 8);
  const summary = e => [e.model, e.count && e.count + ' 条'].filter(Boolean).join(' · ');
  const httpCode = e => e && /^\d{3}$/.test(e.status) ? Number(e.status) : 0;
  // HTTP 200 with item-level failures is still listed under 异常, but labelled 部分异常 to explain HTTP 200.
  const badgeOf = e => e.state === 'error' && httpCode(e) > 0 && httpCode(e) < 400 ? '部分异常' : states[e.state];

  function mount() {
    dialog = document.createElement('dialog');
    dialog.id = 'inkTrace';
    dialog.setAttribute('aria-labelledby', 'inkTraceTitle');
    // Only fixed markup here. All event data is inserted as text.
    dialog.innerHTML = `
      <div class="trace-head">
        <h2 id="inkTraceTitle">运行日志</h2>
        <button type="button" class="trace-clear bare" title="仅清空记录，不中断任务">清空日志</button>
        <button type="button" class="trace-close" autofocus>关闭</button>
      </div>
      <div class="trace-main">
        <div class="trace-side">
          <div class="trace-filters" role="group" aria-label="筛选日志">
            <button type="button" data-state=""></button>
            <button type="button" data-state="pending"></button>
            <button type="button" data-state="error"></button>
          </div>
          <div class="trace-list"></div>
          <p class="trace-empty"></p>
        </div>
        <div class="trace-detail">
          <strong class="trace-title"></strong>
          <div class="trace-meta"></div>
          <div class="trace-message" tabindex="0"></div>
          <div class="trace-toolbar">
            <strong>API 请求</strong>
            <select class="trace-calls" aria-label="选择请求"></select>
            <button type="button" class="trace-copy">复制 JSON</button>
          </div>
          <div class="trace-url"></div>
          <pre class="trace-body" tabindex="0" aria-label="请求正文"></pre>
        </div>
      </div>
      <div class="trace-foot" role="status"></div>`;
    document.body.append(dialog);
    list = get('list');
    detail = get('detail');
    get('close').onclick = () => dialog.close();
    get('clear').onclick = () => {
      filter = '';
      log.clear();
      get('foot').textContent = '日志已清空，正在运行的任务不受影响。';
    };
    for (const button of get('filters').children) {
      button.onclick = () => {
        filter = button.dataset.state;
        current = null;
        list.scrollTop = 0;
        render();
      };
    }
    get('calls').onchange = event => {
      selectedCall = Number(event.target.value);
      get('foot').textContent = reminder;
      showDetail();
    };
    get('copy').onclick = copy;
    dialog.onclose = () => {
      if (dialog.open) return;
      clearInterval(timer);
      timer = null;
      rows.clear();
      list.replaceChildren();
      current = null;
      selectedCall = null;
      showDetail();
    };
  }

  async function copy() {
    const call = activeCall();
    if (!call?.json) return;
    try {
      await navigator.clipboard.writeText(call.json);
      if (call === activeCall()) get('foot').textContent = '请求 JSON 已复制，请留意其中的原文和提示词。';
    } catch {
      if (call !== activeCall() || !call.json) return;
      get('body').focus();
      window.getSelection().selectAllChildren(get('body'));
      get('foot').textContent = '浏览器未允许自动复制，已选中请求正文，请按 Ctrl+C 或长按复制。';
    }
  }

  function makeRow(e) {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<span><b></b><time></time><span></span></span><strong></strong><small></small>';
    const [line, title, sub] = button.children;
    line.children[1].textContent = timeOf(e.start);
    title.textContent = '#' + e.id + ' · ' + (e.message || e.label);
    sub.textContent = summary(e);
    sub.hidden = !sub.textContent;
    button.onclick = () => {
      current = e;
      selectedCall = e.calls.at(-1)?.number ?? null;
      get('foot').textContent = reminder;
      detail.scrollTop = 0;
      render();
    };
    rows.set(e, button);
    list.prepend(button);
  }

  function showDetail() {
    const e = current;
    const calls = e?.calls || [];
    const call = activeCall();
    if (call) selectedCall = call.number;
    detail.hidden = !e;
    get('title').textContent = e ? '#' + e.id + ' · ' + e.label : '';
    get('message').textContent = e?.error || e?.message || '';
    get('message').hidden = !get('message').textContent;
    detail.dataset.state = e?.state || '';
    get('toolbar').hidden = !call;
    const options = get('calls');
    options.hidden = calls.length < 2;
    const callsKey = calls.map(c => c.number + '=' + (c.http || '')).join(',');
    if (options.dataset.calls !== callsKey) {
      options.dataset.calls = callsKey;
      options.replaceChildren(...calls.map(c => new Option('第 ' + c.number + ' 次' + (c.http ? ' · HTTP ' + c.http : ''), c.number)));
    }
    if (call) options.value = call.number;
    get('copy').disabled = !call?.json;
    get('url').hidden = !call;
    const callHttp = call ? (call.http ? 'HTTP ' + call.http : e?.state === 'pending' ? '等待响应' : '') : '';
    get('url').textContent = call ? [call.method + ' ' + call.url, callHttp, timeOf(call.sent) + ' 发出',
      call.timeout && '超时设置 ' + seconds(call.timeout)].filter(Boolean).join(' · ') : '';
    const body = get('body');
    const text = call ? call.json || call.reason : e?.state === 'pending' ?
      '正在处理，尚未收到 API 请求详情。' : '没有记录到 API 请求。';
    body.hidden = !e || e.state === 'note';
    if (body.textContent !== text) {
      body.textContent = text;
      body.scrollTop = 0;
      get('foot').textContent = reminder;
    }
    tick();
  }

  function tick() {
    const now = Date.now();
    for (const [e, row] of rows) {
      if (!row.hidden && e.state === 'pending') row.firstChild.lastChild.textContent = seconds(now - e.start);
    }
    const e = current;
    const status = e && httpCode(e) ? 'HTTP ' + e.status : e?.status;
    const badge = e ? badgeOf(e) : '';
    get('meta').textContent = e ? [timeOf(e.start), summary(e), badge,
      status !== badge && status, timing(e, now)].filter(Boolean).join(' · ') : '';
  }

  function render() {
    if (!dialog?.open) return;
    const {entries} = log;
    for (const button of get('filters').children) {
      const key = button.dataset.state;
      const count = key ? entries.filter(e => e.state === key).length : entries.length;
      button.textContent = (states[key] || '全部') + ' ' + count;
      button.setAttribute('aria-pressed', String(key === filter));
    }
    for (const [e, row] of rows) {
      if (entries.includes(e)) continue;
      row.remove();
      rows.delete(e);
    }
    const visible = entries.filter(e => !filter || filter === e.state);
    if (!visible.includes(current)) {
      current = visible[0];
      selectedCall = current?.calls.at(-1)?.number ?? null;
      detail.scrollTop = 0;
      get('foot').textContent = reminder;
    }
    for (const e of entries.slice().reverse()) {
      if (!rows.has(e)) makeRow(e);
      const row = rows.get(e);
      row.hidden = !!filter && e.state !== filter;
      row.dataset.state = e.state;
      row.setAttribute('aria-current', String(e === current));
      row.firstChild.firstChild.textContent = badgeOf(e);
      if (e.end != null) row.firstChild.lastChild.textContent = seconds(e.end - e.start);
    }
    const empty = get('empty');
    empty.hidden = !!current;
    empty.textContent = filter ? (filter === 'error' ? '暂无异常记录。' : '没有正在进行的请求。') :
      '暂无日志。翻译、查证或校对时，可在这里查看请求进度和异常。';
    list.hidden = !current;
    showDetail();
    // New requests update the dropdown without hijacking the request currently being read.
    if (current && selectedCall != null && current.calls.length > 1 && selectedCall !== current.calls.at(-1).number) {
      get('foot').textContent = '详情停留在第 ' + selectedCall + ' 次请求；本任务已有第 ' + current.calls.at(-1).number +
        ' 次请求，可在下拉框切换查看最新请求。';
    }
    const pending = entries.some(e => e.state === 'pending');
    if (pending && !timer) timer = setInterval(tick, 500);
    if (!pending && timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  function open() {
    if (!dialog) mount();
    if (dialog.open) return;
    filter = '';
    get('foot').textContent = reminder;
    dialog.showModal();
    render();
  }
  const {start, request, http, end, note} = log;
  window.InkTrace = {open, start, request, http, end, note};
})();
