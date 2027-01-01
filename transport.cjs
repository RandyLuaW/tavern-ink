'use strict';

// Long-running model requests must not inherit undici's fixed 300s
// headersTimeout/bodyTimeout or a global fetch dispatcher limit. This module
// sends only the gateway's JSON POST requests over Node's native HTTP stack;
// the single deadline is the AbortSignal supplied by gateway.invoke().
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const tls = require('node:tls');

function hostOf(target) {
  return target.hostname.replace(/^\[|\]$/g, '');
}

function isLoopback(host) {
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h === '::1' || h === '0:0:0:0:0:0:0:1' || h.startsWith('127.');
}

function bypassProxy(target) {
  if (isLoopback(hostOf(target))) return true;
  const host = hostOf(target).toLowerCase();
  const port = target.port || (target.protocol === 'https:' ? '443' : '80');
  const raw = process.env.NO_PROXY || process.env.no_proxy || '';
  for (const item of raw.split(',')) {
    let entry = item.trim().toLowerCase();
    if (!entry) continue;
    if (entry === '*') return true;
    let entryPort = '';
    if (entry.startsWith('[')) {
      const end = entry.indexOf(']');
      if (end > 0) {
        const rest = entry.slice(end + 1);
        if (rest.startsWith(':')) entryPort = rest.slice(1);
        entry = entry.slice(1, end);
      }
    } else {
      const colon = entry.lastIndexOf(':');
      if (colon > 0 && entry.indexOf(':') === colon) {
        entryPort = entry.slice(colon + 1);
        entry = entry.slice(0, colon);
      }
    }
    if (entryPort && entryPort !== String(port)) continue;
    if (entry.startsWith('*.')) entry = entry.slice(1);
    if (entry.startsWith('.')) {
      if (host.endsWith(entry)) return true;
    } else if (host === entry || host.endsWith('.' + entry)) return true;
  }
  return false;
}

function proxyFor(target) {
  if (bypassProxy(target)) return null;
  const names = target.protocol === 'https:'
    ? ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
    : ['HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy'];
  for (const name of names) {
    const raw = process.env[name];
    if (!raw || !raw.trim()) continue;
    try {
      const proxy = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) ? raw.trim() : 'http://' + raw.trim());
      if (proxy.protocol === 'http:' || proxy.protocol === 'https:') return proxy;
    } catch { /* ignore malformed proxy setting */ }
  }
  return null;
}

function proxyAuth(proxy) {
  if (!proxy.username && !proxy.password) return '';
  const user = decodeURIComponent(proxy.username || '');
  const pass = decodeURIComponent(proxy.password || '');
  return 'Basic ' + Buffer.from(user + ':' + pass).toString('base64');
}

function proxyPort(proxy) {
  return Number(proxy.port) || (proxy.protocol === 'https:' ? 443 : 80);
}

function resultFrom(res, resolve) {
  const status = res.statusCode || 0;
  res.on('error', () => {});
  const hasBody = status !== 204 && status !== 205 && status !== 304;
  if (!hasBody) res.resume();
  resolve({
    status,
    ok: status >= 200 && status < 300,
    stream: hasBody ? res : null,
    dispose() { res.destroy(); },
  });
}

function sendDirect(target, headers, body, signal, resolve, reject) {
  const lib = target.protocol === 'https:' ? https : http;
  const req = lib.request({
    hostname: hostOf(target),
    port: target.port || undefined,
    path: target.pathname + target.search,
    method: 'POST',
    headers: { ...headers, Host: target.host },
    agent: false,
    timeout: 0,
    signal,
  }, res => resultFrom(res, resolve));
  req.on('error', reject);
  req.end(body);
}

function sendThroughHttpProxy(target, proxy, headers, body, signal, resolve, reject) {
  const lib = proxy.protocol === 'https:' ? https : http;
  const out = { ...headers, Host: target.host };
  const auth = proxyAuth(proxy);
  if (auth) out['Proxy-Authorization'] = auth;
  const req = lib.request({
    hostname: hostOf(proxy),
    port: proxyPort(proxy),
    path: target.href,
    method: 'POST',
    headers: out,
    agent: false,
    timeout: 0,
    signal,
  }, res => resultFrom(res, resolve));
  req.on('error', reject);
  req.end(body);
}

function sendTunnel(target, proxy, headers, body, signal, resolve, reject) {
  const proxyLib = proxy.protocol === 'https:' ? https : http;
  const authority = target.hostname + ':' + (target.port || '443');
  const connectHeaders = { Host: authority };
  const auth = proxyAuth(proxy);
  if (auth) connectHeaders['Proxy-Authorization'] = auth;
  const connectReq = proxyLib.request({
    hostname: hostOf(proxy),
    port: proxyPort(proxy),
    method: 'CONNECT',
    path: authority,
    headers: connectHeaders,
    agent: false,
    timeout: 0,
    signal,
  });
  connectReq.on('connect', (proxyRes, socket, head) => {
    if (proxyRes.statusCode !== 200) {
      socket.destroy();
      connectReq.destroy();
      reject(new Error('代理连接建立失败'));
      return;
    }
    if (head && head.length) socket.unshift(head);
    socket.on('error', () => {});
    const targetHost = hostOf(target);
    const tlsSocket = tls.connect({
      socket,
      servername: net.isIP(targetHost) ? undefined : targetHost,
      ALPNProtocols: ['http/1.1'],
    });
    tlsSocket.on('error', () => {});
    const agent = new http.Agent({ keepAlive: false, maxSockets: 1 });
    agent.createConnection = () => tlsSocket;
    const out = { ...headers, Host: target.host };
    const req = http.request({
      hostname: targetHost,
      port: Number(target.port) || 443,
      path: target.pathname + target.search,
      method: 'POST',
      headers: out,
      agent,
      timeout: 0,
      signal,
    }, res => resultFrom(res, resolve));
    req.on('error', reject);
    req.end(body);
  });
  connectReq.on('response', res => {
    res.resume();
    reject(new Error('代理拒绝了隧道请求'));
  });
  connectReq.on('error', reject);
  connectReq.end();
}

function sendJson(url, { headers = {}, body = '', signal } = {}) {
  return new Promise((resolve, reject) => {
    let target;
    try {
      target = url instanceof URL ? url : new URL(url);
    } catch (e) {
      reject(e);
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new Error('不支持的接口协议'));
      return;
    }
    if (signal?.aborted) {
      reject(signal.reason || Object.assign(new Error('已停止。'), { name: 'AbortError' }));
      return;
    }
    const payload = typeof body === 'string' ? body : Buffer.from(body);
    const out = { ...headers, 'Content-Length': Buffer.byteLength(payload) };
    const proxy = proxyFor(target);
    try {
      if (!proxy) sendDirect(target, out, payload, signal, resolve, reject);
      else if (target.protocol === 'http:') sendThroughHttpProxy(target, proxy, out, payload, signal, resolve, reject);
      else sendTunnel(target, proxy, out, payload, signal, resolve, reject);
    } catch (e) {
      reject(e);
    }
  });
}

module.exports = { sendJson };
