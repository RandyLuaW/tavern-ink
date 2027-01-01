'use strict';

// One profile is an independently routable model with its own limits.
(() => {
  const tasks = {translate: '正文翻译', analysis: '整卡分析', refine: '术语精翻', research: '联网核实'};
  const efforts = {
    auto: '跟随模型默认', none: '关闭 · none', minimal: '最低 · minimal', low: '低 · low',
    medium: '中 · medium', high: '高 · high', xhigh: '极高 · xhigh'
  };
  const defaults = {protocol: 'chat', model: '', endpoint: '', effort: 'auto', context: '', output: ''};
  const limitOf = v => v == null || v === '' || Number.isNaN(v) ? '' : v;
  let saved = {profiles: [], routes: {}}, draft = [], routes = {}, active;
  let timer, revision = 0, saving = false, dirty = false;

  function el(tag, parent, text = '', cls = '') {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    parent.append(n);
    return n;
  }
  function button(parent, caption, onclick, cls = '') {
    const b = el('button', parent, caption, cls);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  }
  function message(node, text, error = false) {
    node.textContent = text;
    node.classList.toggle('pi-error', error);
  }
  function field(parent, caption, type = 'text', options = {}) {
    const label = el('label', parent, caption);
    const n = el(type === 'select' ? 'select' : 'input', label);
    if (type === 'select') {
      for (const [key, name] of Object.entries(options)) n.add(new Option(name, key));
    } else {
      n.type = type;
      n.spellcheck = false;
      n.autocomplete = type === 'password' ? 'new-password' : 'off';
      if (type === 'number') {
        n.min = '1';
        n.max = '2147483647';
      }
    }
    return n;
  }
  const dlg = el('dialog', document.body, '', 'pi-modal');
  dlg.id = 'profilesDialog';
  const form = el('form', dlg);
  form.noValidate = true;
  const title = el('div', form, '', 'pi-title');
  el('h2', title, '商源与任务路由').id = 'pi-heading';
  dlg.setAttribute('aria-labelledby', 'pi-heading');
  el('p', title, '每份配置对应一个模型。同一商源可以添加多个模型，分别设置思考深度和窗口。');
  const panes = el('div', form, '', 'pi-panes');
  const nav = el('section', panes, '', 'pi-nav');
  const navTitle = el('div', nav, '', 'pi-line');
  el('h3', navTitle, '商源配置');
  const add = button(navTitle, '＋ 新增', () => insert(), 'bare');
  const list = el('div', nav, '', 'pi-list');
  const empty = el('p', nav, '尚无商源。请新增一份配置。');
  const main = el('section', panes, '', 'pi-edit');
  const actions = el('div', main, '', 'pi-line');
  el('h3', actions, '模型设置');
  button(actions, '同源加模型', () => insert(active), 'bare');
  button(actions, '删除', remove, 'bare pi-remove');
  const pair = el('div', main, '', 'pi-pair');
  const name = field(pair, '配置名称');
  name.maxLength = 512;
  const protocol = field(pair, '接口协议', 'select', {chat:'Chat Completions', responses:'Responses'});
  const endpoint = field(main, '接口地址', 'url');
  endpoint.placeholder = 'https://…/v1 或完整模型接口地址';
  const keyLine = el('div', main, '', 'pi-line');
  const key = field(keyLine, 'API 密钥', 'password');
  const clear = button(keyLine, '清除密钥', clearKey, 'bare');
  const keyNote = el('p', main);
  const modelLine = el('div', main, '', 'pi-line');
  const model = field(modelLine, '模型 ID');
  model.placeholder = '从下方选择，或手动输入';
  model.maxLength = 512;
  const probe = button(modelLine, '刷新列表', () => discover(active));
  const options = el('select', main, '', 'pi-models');
  options.setAttribute('aria-label', '接口可用模型列表');
  const discovery = el('p', main);
  discovery.setAttribute('role', 'status');
  const triple = el('div', main, '', 'pi-triple');
  const effort = field(triple, '思考深度', 'select', efforts);
  const context = field(triple, '上下文窗口', 'number');
  const output = field(triple, '最大输出', 'number');
  context.placeholder = output.placeholder = '留空由渠道自动决定';
  context.title = output.title = '留空由渠道自动决定；清空已填数值并保存即可恢复自动';
  const clearLimitsBtn = button(main, '恢复窗口与输出留空', () => {
    if (!active) return;
    context.value = output.value = '';
    active.context = active.output = '';
    changed();
  }, 'bare pi-clear-limits');
  clearLimitsBtn.title = '清空这两项已填数值，保存后由渠道自动决定';
  el('p', main, '窗口和输出以 token 计，窗口包含输入和输出。默认留空由渠道自动决定；填写时必须为正整数，且两项都填写时最大输出须小于上下文窗口。若模型不支持思考参数，选择“跟随模型默认”。');
  const right = el('section', panes, '', 'pi-routes');
  el('h3', right, '任务路由');
  el('p', right, '可用轻量模型翻译正文，把整卡分析和术语精翻交给更强的模型。');
  const select = {};
  for (const [task, caption] of Object.entries(tasks)) {
    const route = select[task] = field(right, caption, 'select');
    route.onchange = () => {
      routes[task] = route.value;
      route.title = route.selectedOptions[0].text;
      save.disabled = Object.values(select).some(x => !x.value);
      changed();
    };
  }
  el('p', right, '浏览器自动搜索，联网核实只需选择负责阅读搜索结果的普通模型。');
  const footer = el('div', form, '', 'pi-footer');
  const status = el('p', footer);
  status.setAttribute('role', 'status');
  const cancel = button(footer, '取消', () => dlg.requestClose ? dlg.requestClose() : dlg.close());
  const save = el('button', footer, '保存配置', 'primary');
  save.type = 'submit';
  const fields = {name, protocol, endpoint, model, effort, context, output};
  const toBase = raw => {
    const url = new URL(raw.trim());
    if (url.username || url.password || /[?#\\\s]/.test(raw.trim()) ||
        !(url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)))) {
      throw Error('请填写 HTTPS 或本机回环 HTTP 地址，不要包含账号、查询参数或片段。');
    }
    const path = url.pathname.replace(/\/+$/, '') || '/v1';
    return url.origin + path.replace(/\/(chat\/completions|responses)$/, '').replace(/\/+$/, '');
  };
  function changed() {
    dirty = true;
    message(status, '尚未保存。保存后，密钥由 Windows 当前用户加密保管。');
  }
  function titleOf(profile, i) {
    return (i + 1) + ' · ' + (profile.name.trim() || '未命名配置');
  }
  function renderNav() {
    list.replaceChildren();
    main.hidden = right.hidden = !draft.length;
    empty.hidden = !!draft.length;
    draft.forEach((p,i) => {
      const b = button(list, '', () => { if (p !== active) show(p); }, 'pi-item');
      b.setAttribute('aria-pressed', String(active === p));
      el('strong', b, titleOf(p,i));
      el('span', b, p.model.trim() || '未选择模型');
    });
    for (const [task, n] of Object.entries(select)) {
      n.replaceChildren(new Option('请选择配置', ''));
      draft.forEach((p, i) => {
        n.add(new Option(titleOf(p,i) + (p.model ? ' · ' + p.model : ''), p.id));
      });
      n.value = routes[task] || '';
      n.title = n.selectedOptions[0]?.text || '';
    }
    save.disabled = saving || (draft.length > 0 && Object.values(select).some(n=>!n.value));
  }
  function keyState() {
    const retained = (active.hasKey || active.copyKeyFrom) && !active.clearKey;
    key.placeholder = active.key ? '已填写，留空保留' : retained ? '已加密保存，留空沿用' : '无需认证时留空';
    clear.disabled = !retained && !active.key;
    keyNote.textContent = (active.clearKey ? '本配置将不再使用原密钥。' : '') +
      '粘贴密钥或移出输入框后自动查询模型。更改地址会清除旧密钥。';
  }
  function renderModels() {
    options.replaceChildren();
    const models = active.models || [];
    options.hidden = !models.length;
    if (models.length) {
      options.add(new Option('选择可用模型（' + models.length + '）', ''));
      for (const id of models) options.add(new Option(id,id));
      options.value = models.includes(active.model) ? active.model : '';
    }
    probe.disabled = !!active.pending;
    message(discovery, active.hint || '支持自动发现和手动输入。', active.failed);
  }
  function show(p) {
    clearTimeout(timer);
    key.value = '';
    active = p;
    renderNav();
    if (!p) { add.focus(); return; }
    for (const [k,n] of Object.entries(fields)) n.value = k === 'context' || k === 'output' ? limitOf(p[k]) : (p[k] ?? '');
    keyState();
    renderModels();
    if (!p.hint) queueProbe();
  }
  function insert(from) {
    const p = {...defaults, id:crypto.randomUUID(), name:'商源 ' + (draft.length+1)};
    if (from) {
      for (const k of ['endpoint','protocol','context','output','effort','key']) p[k] = from[k];
      if (!from.key && !from.clearKey) p.copyKeyFrom = from.copyKeyFrom || (from.hasKey ? from.id : undefined);
      p.name = from.name + ' · 新模型';
      p.models = from.models;
    }
    p.context = limitOf(p.context);
    p.output = limitOf(p.output);
    draft.push(p);
    if (draft.length === 1) for (const task in tasks) routes[task] = p.id;
    changed();
    show(p);
    (from ? model : name).select();
  }
  function remove() {
    if (!confirm('移除这份配置？保存后生效。')) return;
    const index = draft.indexOf(active);
    draft.splice(index,1);
    for (const task in tasks) if (routes[task] === active.id) routes[task] = '';
    changed();
    show(draft[index] || draft.at(-1));
    if (save.disabled) message(status, '请为缺少配置的任务重新选择商源。', true);
  }
  function clearKey() {
    key.value = '';
    active.key = '';
    delete active.copyKeyFrom;
    active.clearKey = true;
    changed();
    keyState();
    resetDiscovery();
  }
  function resetDiscovery() {
    clearTimeout(timer);
    active.ticket = null;
    active.hint = '';
    active.failed = active.pending = false;
    active.models = [];
    renderModels();
  }
  function queueProbe() {
    const p = active;
    clearTimeout(timer);
    if (!p.endpoint || p.pending || p.hint) return;
    try { toBase(p.endpoint); } catch { return; }
    timer = setTimeout(() => discover(p), 450);
  }
  function credentials(p) {
    const data = {id:p.id, endpoint:p.endpoint.trim()};
    if (p.key) data.key = p.key;
    else if (p.clearKey) data.clearKey = true;
    else if (p.copyKeyFrom) data.copyKeyFrom = p.copyKeyFrom;
    return data;
  }
  async function discover(p) {
    clearTimeout(timer);
    if (!p || p.pending || !dlg.open) return;
    const ticket = p.ticket = Symbol();
    p.hint = '正在获取模型列表…';
    p.pending = true;
    p.failed = false;
    renderModels();
    try {
      toBase(p.endpoint);
      const result = await window.api('/profiles/models', credentials(p));
      if (ticket !== p.ticket) return;
      p.models = result.models;
      p.hint = p.models.length ? '已发现 ' + p.models.length + ' 个模型，可手动输入其他 ID。' : '接口未列出模型，请手动输入 ID。';
    } catch (err) {
      if (ticket !== p.ticket) return;
      p.models = [];
      p.failed = true;
      p.hint = (err instanceof TypeError ? '请检查接口地址。' : err.message) + ' 也可以手动输入模型 ID。';
    } finally {
      if (ticket === p.ticket) {
        p.pending = false;
        if (p === active && dlg.open) renderModels();
      }
    }
  }
  for (const [k,n] of Object.entries(fields)) n.oninput = () => {
    if (k === 'endpoint' && active.endpoint.trim() !== n.value.trim()) {
      if (active.key || active.hasKey || active.copyKeyFrom) clearKey();
      else resetDiscovery();
      if (/\/responses\/*$/i.test(n.value.trim())) active.protocol = protocol.value = 'responses';
      if (/\/chat\/completions\/*$/i.test(n.value.trim())) active.protocol = protocol.value = 'chat';
    }
    active[k] = n.type === 'number' ? (n.value.trim() === '' ? '' : n.valueAsNumber) : n.value;
    if (k === 'model') options.value = active.models?.includes(n.value) ? n.value : '';
    if (k === 'name' || k === 'model') renderNav();
    changed();
  };
  endpoint.onchange = queueProbe;
  key.oninput = e => {
    active.key = key.value.trim();
    if (active.key) active.clearKey = false;
    resetDiscovery();
    keyState();
    changed();
    if (e.inputType === 'insertFromPaste') queueProbe();
  };
  key.onchange = queueProbe;
  options.onchange = () => {
    if (options.value) {
      model.value = options.value;
      model.oninput();
    }
  };

  function invalid(p) {
    if (!p.name.trim()) return [name, '请填写配置名称。'];
    try { toBase(p.endpoint); } catch (e) { return [endpoint, e instanceof TypeError ? '请输入完整的接口地址。' : e.message]; }
    if (!p.model.trim()) return [model, '请选择或输入模型 ID。'];
    for (const k of ['context', 'output']) {
      if (p[k] === '' || p[k] == null) continue;
      if (!Number.isInteger(p[k]) || p[k] < 1 || p[k] > 2147483647) return [fields[k], '上下文窗口和最大输出可留空由渠道决定；填写时须为 1 至 2147483647 的整数。'];
    }
    if (p.context !== '' && p.context != null && p.output !== '' && p.output != null && p.output >= p.context) return [output, '最大输出必须小于上下文窗口（留空的一侧由渠道自动决定）。'];
  }
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (saving || save.disabled) return;
    for (const p of draft) {
      const error = invalid(p);
      if (error) {
        if (p !== active) show(p);
        error[0].focus();
        message(status, error[1], true);
        return;
      }
    }
    clearTimeout(timer);
    const profiles = draft.map(p => ({
      ...credentials(p), name:p.name.trim(), model:p.model.trim(), protocol:p.protocol,
      effort:p.effort, context:(p.context === '' || p.context == null) ? null : p.context,
      output:(p.output === '' || p.output == null) ? null : p.output
    }));
    saving = panes.inert = cancel.disabled = save.disabled = true;
    message(status, '正在保存…');
    try {
      const result = await window.api('/profiles/save', {profiles, routes});
      revision++;
      saved = result;
      dirty = false;
      dlg.close();
      document.dispatchEvent(new Event('profilesaved'));
    } catch (err) {
      message(status, err.message, true);
    } finally {
      saving = panes.inert = cancel.disabled = save.disabled = false;
    }
  };
  dlg.oncancel = e => {
    if (saving || (dirty && !confirm('放弃尚未保存的配置改动？'))) e.preventDefault();
  };
  dlg.onclose = () => {
    clearTimeout(timer);
    for (const p of draft) { p.key = ''; p.ticket = null; }
    draft = [];
    active = null;
    key.value = '';
  };
  async function refresh() {
    const started = revision;
    const result = await window.api('/profiles/read', {});
    if (revision === started) saved = result;
    return saved;
  }
  async function open(legacy = {}) {
    if (dlg.open || saving) return;
    await refresh();
    if (dlg.open) return;
    draft = saved.profiles.map(p=>({...defaults, ...p, context:limitOf(p.context), output:limitOf(p.output)}));
    routes = {...saved.routes};
    dirty = false;
    message(status, '本机保存配置，密钥由 Windows 当前用户加密保管。');
    dlg.showModal();
    let first = draft[0];
    if (legacy?.endpoint) {
      let base;
      try { base = toBase(legacy.endpoint); } catch {
        if (first) show(first); else insert();
        message(status, '旧地址含不支持的格式，请手动填写不含账号、参数和片段的地址。',true);
        return;
      }
      const matched = draft.find(p=>toBase(p.endpoint) === base && p.model === legacy.model);
      if (!matched) {
        insert();
        active.name = '当前商源';
        active.endpoint = legacy.endpoint;
        active.protocol = /\/responses\/*$/i.test(legacy.endpoint) ? 'responses' : 'chat';
        active.key = legacy.key || '';
        active.model = legacy.model || '';
        show(active);
        message(status, '已带入当前商源。点击保存后，下次启动可继续使用。');
        return;
      }
      first = matched;
    }
    if (first) show(first);
    else { insert(); dirty = false; message(status, '填写第一份配置后，默认分配给全部任务。'); }
  }
  window.Profiles = {
    open, refresh, current: () => saved,
    route: task => saved.profiles.find(p=>p.id === saved.routes[task])
  };
})();


