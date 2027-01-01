'use strict';

const { execFile } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const { homedir } = require('node:os');
const { join } = require('node:path');

const tasks = ['translate', 'analysis', 'refine', 'research'];
const efforts = ['auto', 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'];
const defaultDir = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'TavernInk');

// Only the fixed script travels on the command line. DPAPI is bound to the current
// Windows login. The protected payload includes its endpoint to prevent key reuse
// if a saved endpoint is changed outside the UI.
function dpapi(input, decrypt = false) {
  const fail = () => new Error(decrypt
    ? '无法解密保存的密钥，请用原 Windows 账户打开或重新填写密钥。'
    : '无法使用 Windows 账户保护密钥，原配置未更改。');
  if (process.platform !== 'win32') throw fail();
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    "$ErrorActionPreference='Stop'",
    'Add-Type -AssemblyName System.Security',
    '$raw=[Convert]::FromBase64String([Console]::In.ReadToEnd())',
    '$scope=[Security.Cryptography.DataProtectionScope]::CurrentUser',
    '$result=[Security.Cryptography.ProtectedData]::' + (decrypt ? 'Unprotect' : 'Protect') + '($raw,$null,$scope)',
    '[Console]::Out.Write([Convert]::ToBase64String($result))',
  ].join(';');
  return new Promise((resolve, reject) => {
    const child = execFile(exe, ['-NoProfile', '-NoLogo', '-NonInteractive', '-Command', script],
      { windowsHide: true, timeout: 15000, maxBuffer: 65536 },
      (error, output) => {
        if (error || !output || !/^[A-Za-z0-9+/]+=*$/.test(output)) return reject(fail());
        resolve(decrypt ? Buffer.from(output, 'base64').toString('utf8') : output);
      });
    child.stdin.on('error', () => reject(fail()));
    child.stdin.end(decrypt ? input : Buffer.from(input, 'utf8').toString('base64'));
  });
}

function address(raw) {
  const error = new Error('请填写 HTTPS 基础地址或完整 /chat/completions、/responses 地址，不含账号、查询参数或片段。本机回环地址可使用 HTTP。');
  if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw) || /[?#\\\s]/.test(raw.trim())) throw error;
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) throw error;
  const path = url.pathname.replace(/\/+$/, '') || '/v1';
  const prefix = path.replace(/\/(?:chat\/completions|responses)$/, '').replace(/\/+$/, '');
  const base = url.origin + prefix;
  return { base, endpoint: prefix ? base : base + path };
}

function optionalLimit(raw) {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) return '';
  if (!Number.isInteger(raw) || raw <= 0 || raw > 2147483647) {
    throw Error('上下文窗口和最大输出可留空由渠道自动决定；填写时须为正整数。');
  }
  return raw;
}
function profile(p) {
  if (typeof p?.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(p.id)) throw Error('商源编号无效。');
  const { id, effort = 'auto', protocol = 'chat' } = p;
  if (!['chat', 'responses'].includes(protocol)) throw Error('请选择有效的接口协议。');
  if (![p.name, p.model].every(x => typeof x === 'string' && x.trim() && x.length <= 512 && !/[\x00-\x1f]/.test(x))) {
    throw Error('每个商源都需要名称和模型，请检查空值或换行。');
  }
  if (!efforts.includes(effort)) throw Error('请选择有效的思考深度。');
  const context = optionalLimit(p.context), output = optionalLimit(p.output);
  if (context !== '' && output !== '' && output >= context) {
    throw Error('最大输出必须小于上下文窗口；两项均可留空由渠道自动决定。');
  }
  return { id, name: p.name.trim(), endpoint: address(p.endpoint).endpoint, model: p.model.trim(), protocol, effort, context, output };
}

function routing(profiles, selected = {}) {
  const ids = new Set(profiles.map(p => p.id));
  if (ids.size !== profiles.length) throw Error('商源编号重复。');
  const routes = {};
  for (const task of tasks) {
    const id = selected?.[task] || profiles[0]?.id || '';
    if (id && !ids.has(id)) throw Error('路由指向不存在的商源，请重新选择。');
    routes[task] = id;
  }
  return routes;
}

function view({ profiles, routes }) {
  return { profiles: profiles.map(({ sealed, ...p }) => ({ ...p, hasKey: !!sealed })), routes };
}

function credentials(input, current, endpoint) {
  const { key = '', clearKey = false, copyKeyFrom } = input;
  if (typeof key !== 'string' || key.length > 8192 || /[^\x20-\x7e]/.test(key) || typeof clearKey !== 'boolean') {
    throw Error('密钥过长或含有异常字符，请重新填写。');
  }
  if (clearKey) return { key: '', sealed: '' };
  if (key.trim()) return { key: key.trim(), sealed: '' };
  const saved = current.profiles.find(p => p.id === (copyKeyFrom || input.id));
  if (copyKeyFrom && !saved) throw Error('复制来源已删除，请重新选择。');
  if (saved?.sealed && saved.endpoint !== endpoint) {
    throw Error('接口地址已变化，请为新地址输入密钥或明确清除原密钥。');
  }
  return { key: '', sealed: saved?.sealed || '' };
}

async function unlock(sealed, endpoint) {
  if (!sealed) return '';
  const raw = await dpapi(sealed, true);
  let data;
  try { data = JSON.parse(raw); } catch { throw Error('密钥数据损坏，请重新填写。'); }
  if (data?.endpoint !== endpoint || typeof data.key !== 'string') throw Error('密钥与接口地址不匹配，请重新填写。');
  return data.key;
}

async function discover(base, key, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let payload, status;
  try {
    const headers = { Accept: 'application/json' };
    if (key) headers.Authorization = 'Bearer ' + key;
    const res = await fetch(base + '/models', { headers, signal, redirect: 'manual' });
    status = res.status;
    if (res.ok) {
      const chunks = [];
      let bytes = 0;
      for await (const chunk of res.body) {
        bytes += chunk.length;
        if (bytes > 4 * 1024 * 1024) throw new RangeError();
        chunks.push(chunk);
      }
      payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } else {
      await res.body?.cancel();
    }
  } catch (error) {
    if (signal.aborted) throw Error('发现模型超时，请重试或手工填写模型名。');
    if (error instanceof RangeError) throw Error('模型列表超过 4 MiB，请手工填写模型名。');
    throw Error('无法读取模型列表，请检查网络和基础地址，或手工填写模型名。');
  }
  if (status >= 300 && status < 400) throw Error('模型接口要求跳转，请填写最终接口地址。');
  if (status === 401 || status === 403) throw Error('模型列表访问被拒绝，请检查密钥和权限。');
  if (status >= 400) throw Error('模型列表接口返回 HTTP ' + status + '，可手工填写模型名。');
  const items = Array.isArray(payload) ? payload : payload?.data ?? payload?.models;
  if (!Array.isArray(items)) throw Error('商源未返回兼容的模型列表，请手工填写模型名。');
  const ids = new Set();
  for (const item of items) {
    const id = typeof item === 'string' ? item : item?.id;
    if (typeof id !== 'string' || !id.trim() || id.length > 512 || /[\x00-\x1f]/.test(id)) continue;
    if (key && (id.trim() === key || (key.length >= 8 && id.includes(key)))) continue;
    ids.add(id.trim());
  }
  return { models: [...ids].sort() };
}

function createProviders({ dir = defaultDir, timeoutMs = 25000 } = {}) {
  const path = join(dir, 'providers.json');
  async function read() {
    try {
      const raw = JSON.parse(await fs.readFile(path, 'utf8'));
      if (raw.version !== 1 || !Array.isArray(raw.profiles)) throw Error();
      const profiles = raw.profiles.map(p => {
        if (typeof p.sealed !== 'string') throw Error();
        // 旧版曾把默认值直接落盘，单凭数值无法区分自动默认与用户手填。
        // 因此已有数值一律原样保留；只有缺失或明确留空的项才按自动处理。
        return { ...profile(p), sealed: p.sealed };
      });
      return { profiles, routes: routing(profiles, raw.routes) };
    } catch (error) {
      if (error.code === 'ENOENT') return { profiles: [], routes: routing([]) };
      throw Error('无法读取商源配置，请检查本机配置文件。为保留原数据，已停止写入。');
    }
  }

  async function persist(data) {
    if (!Array.isArray(data?.profiles)) throw Error('缺少商源列表。');
    const current = await read();
    const profiles = data.profiles.map(profile);
    const routes = routing(profiles, data.routes);
    for (const [i, p] of profiles.entries()) {
      const { key, sealed } = credentials(data.profiles[i], current, p.endpoint);
      p.sealed = key ? await dpapi(JSON.stringify({ endpoint: p.endpoint, key })) : sealed;
    }
    const tmp = path + '.' + randomUUID() + '.tmp';
    try {
      await fs.mkdir(dir, { recursive: true });
      const contents = JSON.stringify({ version: 1, profiles, routes });
      await fs.writeFile(tmp, contents, { flag: 'wx', mode: 0o600, flush: true });
      await fs.rename(tmp, path);
    } catch {
      await fs.unlink(tmp).catch(() => {});
      throw Error('商源配置保存失败，请检查本地目录权限和剩余空间。');
    }
    return view({ profiles, routes });
  }
  let pending = Promise.resolve();
  return {
    async get() { return view(await read()); },
    save(data) {
      const next = pending.then(() => persist(data));
      pending = next.catch(() => {});
      return next;
    },
    async models(data) {
      const { base, endpoint } = address(data?.endpoint);
      const { key, sealed } = credentials(data, await read(), endpoint);
      return discover(base, key || await unlock(sealed, endpoint), timeoutMs);
    },
    async resolve(task) {
      if (!tasks.includes(task)) throw Error('未识别的任务类型。');
      const { profiles, routes } = await read();
      const p = profiles.find(item => item.id === routes[task]);
      if (!p) throw Error('请先配置商源与任务路由。');
      const { sealed, ...settings } = p;
      const key = await unlock(sealed, p.endpoint);
      const suffix = p.protocol === 'responses' ? '/responses' : '/chat/completions';
      return { ...settings, key, endpoint: address(p.endpoint).base + suffix };
    },
  };
}

module.exports = { createProviders };
