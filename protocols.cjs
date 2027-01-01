'use strict';

// Shared protocol adapters for provider discovery, selection and gateway calls.
// Kept dependency-free so providers.cjs and gateway.cjs can both use it without
// circular requires.

const DEFAULT_TIMEOUT_MS = 180000;
const MIN_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 3600000;
const ANTHROPIC_VERSION = '2023-06-01';

const PROTOCOLS = Object.freeze({
  chat: Object.freeze({ family: 'openai-chat', label: 'Chat Completions（OpenAI 兼容）' }),
  responses: Object.freeze({ family: 'openai-responses', label: 'Responses（OpenAI）' }),
  anthropic: Object.freeze({ family: 'anthropic', label: 'Anthropic Messages（Claude）' }),
  gemini: Object.freeze({ family: 'gemini', label: 'Gemini 标准接口（Google 官方 / 兼容第三方）' }),
});

const PROTOCOL_ALIASES = Object.freeze({
  chat: 'chat',
  'openai-chat': 'chat',
  openai: 'chat',
  grok: 'chat',
  xai: 'chat',
  deepseek: 'chat',
  glm: 'chat',
  zhipu: 'chat',
  kimi: 'chat',
  moonshot: 'chat',
  responses: 'responses',
  'openai-responses': 'responses',
  anthropic: 'anthropic',
  claude: 'anthropic',
  gemini: 'gemini',
  google: 'gemini',
  'google-compat': 'gemini',
  'google-compatible': 'gemini',
  'gemini-compat': 'gemini',
  'gemini-compatible': 'gemini',
});

class PublicError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const fail = (message, status) => { throw new PublicError(message, status); };

async function decode(stream, max = 4 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const b of stream) {
    size += b.length;
    if (size > max) throw new RangeError();
    chunks.push(b);
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
}

function canonicalProtocol(value) {
  const key = value === undefined || value === null || value === '' ? 'chat' : String(value).trim().toLowerCase();
  const canonical = PROTOCOL_ALIASES[key];
  if (!canonical) fail('请选择有效的接口协议。');
  return canonical;
}

function protocolFamily(protocol) {
  return PROTOCOLS[canonicalProtocol(protocol)].family;
}

// Canonical profile endpoints are stored in one normalized form. OpenAI-family
// and Anthropic endpoints keep the legacy base/full shape so old saved providers
// and DPAPI key bindings remain valid; Gemini always stores its base path.
function normalizeEndpoint(raw, protocol = 'chat') {
  const canonical = canonicalProtocol(protocol);
  const error = new Error('请填写 HTTPS 基础地址或完整的模型接口地址，不含账号、查询参数或片段。本机回环地址可使用 HTTP。');
  if (typeof raw !== 'string' || raw.length > 4096 || !URL.canParse(raw) || /[?#\\\s]/.test(raw.trim())) throw error;
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || !(url.protocol === 'https:' || (loopback && url.protocol === 'http:'))) throw error;
  const path = url.pathname.replace(/\/+$/, '') || (canonical === 'gemini' ? '/v1beta' : '/v1');
  if (canonical === 'gemini') {
    const prefix = path.replace(/\/models\/[^/]+:(?:generateContent|streamGenerateContent)$/i, '').replace(/\/+$/, '') || '/v1beta';
    const base = url.origin + prefix;
    return { base, endpoint: base };
  }
  if (canonical === 'anthropic') {
    const prefix = path.replace(/\/messages$/i, '').replace(/\/+$/, '') || '/v1';
    const base = url.origin + prefix;
    return { base, endpoint: base };
  }
  const prefix = path.replace(/\/(?:chat\/completions|responses)$/i, '').replace(/\/+$/, '');
  const base = url.origin + prefix;
  return { base, endpoint: prefix ? base : base + path };
}

function endpointFor(profile) {
  const protocol = canonicalProtocol(profile.protocol);
  const base = normalizeEndpoint(profile.endpoint, protocol).base;
  const family = protocolFamily(protocol);
  if (family === 'openai-chat') return base + '/chat/completions';
  if (family === 'openai-responses') return base + '/responses';
  if (family === 'anthropic') return base + '/messages';
  const model = String(profile.model || '').trim().replace(/^models\//i, '');
  return base + '/models/' + encodeURIComponent(model) + ':generateContent';
}

function authHeaders(protocol, key, endpoint) {
  const canonical = canonicalProtocol(protocol);
  const family = protocolFamily(canonical);
  const h = {};
  if (family === 'anthropic') h['anthropic-version'] = ANTHROPIC_VERSION;
  if (!key) return h;
  if (family === 'openai-chat' || family === 'openai-responses') h.Authorization = 'Bearer ' + key;
  else if (family === 'anthropic') h['x-api-key'] = key;
  else if (family === 'gemini') {
    h['x-goog-api-key'] = key;
    let host = '';
    try { host = new URL(endpoint).hostname; } catch { /* validated before use */ }
    // Third-party Gemini-compatible relays sometimes accept bearer auth instead
    // of Google's API key header. Never add it when calling Google directly.
    if (host && host !== 'generativelanguage.googleapis.com') h.Authorization = 'Bearer ' + key;
  }
  return h;
}

function headers(profile) {
  const protocol = canonicalProtocol(profile.protocol);
  return { 'Content-Type': 'application/json', ...authHeaders(protocol, profile.key, profile.endpoint) };
}

// Empty context/output means the channel decides; do not send artificial limits.
const limit = value => Number.isInteger(value) && value > 0 ? value : 0;
const maxOutput = p => limit(p?.output) || Infinity;
const budget = p => {
  const context = limit(p?.context);
  return context ? context - limit(p?.output) - 128 : Infinity;
};

function request(p, system, input, web = false) {
  if (Buffer.byteLength(system) + Buffer.byteLength(input) > budget(p)) {
    fail('超出上下文预算。请提高窗口、减小输出预留或缩短正文、术语或自定义提示词。');
  }
  const protocol = canonicalProtocol(p.protocol);
  const family = protocolFamily(protocol);
  const output = limit(p.output);
  const effort = p.effort ?? 'auto';
  const messages = [{ role: 'system', content: system }, { role: 'user', content: input }];

  if (family === 'openai-chat') {
    const body = { model: p.model, stream: false, messages };
    if (effort !== 'auto') body.reasoning_effort = effort;
    if (output) {
      if (effort !== 'auto' || /^(?:gpt-5|o[134])/.test(p.model)) body.max_completion_tokens = output;
      else body.max_tokens = output;
    }
    return body;
  }
  if (family === 'openai-responses') {
    const body = { model: p.model, stream: false, input: messages, store: false };
    if (output) body.max_output_tokens = output;
    if (effort !== 'auto') body.reasoning = { effort };
    if (web) Object.assign(body, { tools: [{ type: 'web_search' }], tool_choice: 'required' });
    return body;
  }
  if (family === 'anthropic') {
    return {
      model: p.model,
      max_tokens: output || 4096,
      system,
      messages: [{ role: 'user', content: input }],
    };
  }
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: input }] }],
  };
  if (output) body.generationConfig = { maxOutputTokens: output };
  return body;
}

// HTTP success can still carry a cancelled job or a partial assistant message.
// Some compatible providers omit completion metadata, so check it when present.
function readOpenAI(json) {
  const malformed = () => fail('模型响应格式不正确，请核对接口协议。', 502);
  const incomplete = () => fail('模型未完成请求，已忽略不完整的内容。请检查商源或输入。', 502);
  if (!json || typeof json !== 'object' || Array.isArray(json)) malformed();
  const choice = json.choices?.[0];
  const reason = json.incomplete_details?.reason;
  if (reason === 'content_filter' || choice?.finish_reason === 'content_filter') {
    fail('模型的内容过滤器阻止了输出，请检查输入。', 502);
  }
  if (choice?.finish_reason === 'length' || (json.status === 'incomplete' && (!reason || reason === 'max_output_tokens'))) {
    fail('输出被截断，请提高输出上限或减小单次输入。', 502);
  }
  if (json.error || (json.status != null && json.status !== 'completed') ||
      (choice?.finish_reason != null && choice.finish_reason !== 'stop') ||
      choice?.message?.tool_calls?.length || choice?.message?.function_call || choice?.message?.refusal) incomplete();

  const parts = [];
  if (json.output != null && !Array.isArray(json.output)) malformed();
  for (const item of json.output || []) {
    if (!item || typeof item !== 'object') malformed();
    if (item.type && item.type !== 'message') continue;
    if (item.status != null && item.status !== 'completed') incomplete();
    if (!Array.isArray(item.content)) malformed();
    for (const part of item.content) {
      if (!part || typeof part !== 'object') malformed();
      if (part.type === 'refusal') incomplete();
      if (part.type && part.type !== 'output_text') continue;
      if (typeof part.text !== 'string') malformed();
      parts.push(part);
    }
  }
  const text = choice?.message?.content ?? (parts.length ? parts.map(x => x.text).join('') : json.output_text);
  if (typeof text !== 'string' || !text.trim()) fail('未获得有效译文或模型文本，请核对接口协议。', 502);
  return { text, parts };
}

function readAnthropic(json) {
  const malformed = () => fail('模型响应格式不正确，请核对接口协议。', 502);
  const incomplete = () => fail('模型未完成请求，已忽略不完整的内容。请检查商源或输入。', 502);
  if (!json || typeof json !== 'object' || Array.isArray(json)) malformed();
  if (json.type === 'error' || json.error) incomplete();
  if (json.stop_reason === 'refusal') fail('模型的内容过滤器阻止了输出，请检查输入。', 502);
  if (json.stop_reason === 'max_tokens') fail('输出被截断，请提高输出上限或减小单次输入。', 502);
  if (json.stop_reason != null && !['end_turn', 'stop_sequence', 'pause_turn'].includes(json.stop_reason)) incomplete();
  if (!Array.isArray(json.content)) malformed();
  const chunks = [];
  for (const part of json.content) {
    if (!part || typeof part !== 'object') malformed();
    if (part.type === 'thinking' || part.type === 'redacted_thinking') continue;
    if (part.type === 'text') {
      if (typeof part.text !== 'string') malformed();
      chunks.push(part.text);
      continue;
    }
    if (part.type === 'tool_use' || part.type === 'refusal') incomplete();
  }
  const text = chunks.join('');
  if (!text.trim()) fail('未获得有效译文或模型文本，请核对接口协议。', 502);
  return { text, parts: [] };
}

function readGemini(json) {
  const malformed = () => fail('模型响应格式不正确，请核对接口协议。', 502);
  const incomplete = () => fail('模型未完成请求，已忽略不完整的内容。请检查商源或输入。', 502);
  if (!json || typeof json !== 'object' || Array.isArray(json)) malformed();
  if (json.error) incomplete();
  const blockReason = json.promptFeedback?.blockReason;
  if (blockReason && blockReason !== 'BLOCK_REASON_UNSPECIFIED') {
    fail('模型的内容过滤器阻止了输出，请检查输入。', 502);
  }
  if (!Array.isArray(json.candidates)) malformed();
  if (!json.candidates.length) fail('未获得有效译文或模型文本，请核对接口协议。', 502);
  const candidate = json.candidates[0];
  if (!candidate || typeof candidate !== 'object') malformed();
  const reason = String(candidate.finishReason || '').toUpperCase();
  if (reason === 'MAX_TOKENS') fail('输出被截断，请提高输出上限或减小单次输入。', 502);
  if (['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII', 'IMAGE_SAFETY'].includes(reason)) {
    fail('模型的内容过滤器阻止了输出，请检查输入。', 502);
  }
  if (reason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(reason)) incomplete();
  const parts = candidate.content?.parts;
  if (!Array.isArray(parts)) malformed();
  const chunks = [];
  for (const part of parts) {
    if (!part || typeof part !== 'object') malformed();
    if (part.thought === true) continue;
    if (typeof part.text === 'string') {
      chunks.push(part.text);
      continue;
    }
    if (part.functionCall || part.function_call) incomplete();
  }
  const text = chunks.join('');
  if (!text.trim()) fail('未获得有效译文或模型文本，请核对接口协议。', 502);
  return { text, parts: [] };
}

function parseResponse(protocol, json) {
  const family = protocolFamily(protocol);
  if (family === 'openai-chat' || family === 'openai-responses') return readOpenAI(json);
  if (family === 'anthropic') return readAnthropic(json);
  return readGemini(json);
}

function resolveTimeoutMs(profile, override) {
  if (Number.isFinite(override) && override > 0) return Math.floor(override);
  const ms = profile?.timeoutMs;
  if (Number.isInteger(ms) && ms >= MIN_TIMEOUT_MS && ms <= MAX_TIMEOUT_MS) return ms;
  if (Number.isInteger(profile?.timeoutSeconds) && profile.timeoutSeconds >= 5 && profile.timeoutSeconds <= 3600) {
    return profile.timeoutSeconds * 1000;
  }
  return DEFAULT_TIMEOUT_MS;
}

module.exports = {
  ANTHROPIC_VERSION,
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  PROTOCOLS,
  PROTOCOL_ALIASES,
  PublicError,
  authHeaders,
  budget,
  canonicalProtocol,
  decode,
  endpointFor,
  fail,
  headers,
  maxOutput,
  normalizeEndpoint,
  parseResponse,
  protocolFamily,
  request,
  resolveTimeoutMs,
};
