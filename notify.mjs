/**
 * 家底 · 提醒推送（渠道与参数名对齐「日志推送 / FnMessageBot」，方便一键导入它的配置）
 *
 * 只发纯文本，不带具体金额明细，避免推到群里等于公开账目。
 * 配置存在数据目录的 notify.json（0600），不进账本——账本会下发给每个客户端。
 */

import { physicalIsStale } from './ledger-domain.mjs';

export const CHANNELS = [
  { key: 'wechat',    name: '企业微信（群机器人）', kind: 'url',  env: 'WECHAT_WEBHOOK_URL' },
  { key: 'dingtalk',  name: '钉钉（群机器人）',     kind: 'url',  env: 'DINGTALK_WEBHOOK_URL' },
  { key: 'feishu',    name: '飞书（群机器人）',     kind: 'url',  env: 'FEISHU_WEBHOOK_URL' },
  { key: 'bark',      name: 'Bark（iOS 推送）',     kind: 'url',  env: 'BARK_URL' },
  { key: 'pushplus',  name: 'PushPlus',             kind: 'json', env: 'PUSHPLUS_PARAMS', need: ['token'] },
  { key: 'magicpush', name: '魔法推送',             kind: 'json', env: 'MAGIC_PUSH_PARAMS', need: ['base_url', 'token'] },
  { key: 'smtp',      name: 'SMTP 邮件',            kind: 'json', env: 'SMTP_PARAMS', need: ['host', 'to'] },
  { key: 'wecomapp',  name: '企业微信应用',         kind: 'json', env: 'WECOM_APP_PARAMS', need: ['corp_id', 'corp_secret', 'agent_id'] },
  { key: 'webhook',   name: '通用 Webhook',         kind: 'json', env: 'WEBHOOK_PARAMS', need: ['url'] },
  { key: 'meow',      name: 'MeoW',                 kind: 'json', env: 'MEOW_PARAMS', need: ['api_base', 'nickname'] },
];
const BY_KEY = new Map(CHANNELS.map(c => [c.key, c]));

export const DEFAULT_NOTIFY = { enabled: false, cron: '0 9 * * *', channels: {}, lastRun: null };

/* ---------------- cron（5 段：分 时 日 月 周） ---------------- */

const CRON_FIELD = {
  minute: [0, 59], hour: [0, 23], dom: [1, 31], month: [1, 12], dow: [0, 7],
};

function parseField(raw, name, min, max) {
  const out = new Set();
  for (const part of String(raw).split(',')) {
    const text = part.trim();
    if (!text) throw new Error(name + ' 段有空项');
    const [rangeText, stepText] = text.split('/');
    const step = stepText === undefined ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1 || step > max) throw new Error(name + ' 段的步长不合法');
    let from, to;
    if (rangeText === '*') { from = min; to = max; }
    else if (rangeText.includes('-')) {
      const [a, b] = rangeText.split('-').map(Number);
      if (!Number.isInteger(a) || !Number.isInteger(b)) throw new Error(name + ' 段范围不合法');
      from = Math.min(a, b); to = Math.max(a, b);
    } else {
      const v = Number(rangeText);
      if (!Number.isInteger(v)) throw new Error(name + ' 段出现非数字');
      from = to = v;
    }
    if (from < min || to > max) throw new Error(name + ' 段超出 ' + min + '–' + max);
    for (let v = from; v <= to; v += step) out.add(name === 'dow' && v === 7 ? 0 : v);
  }
  return out;
}

export function parseCron(expr) {
  const fields = String(expr || '').trim().split(/\s+/);
  if (fields.length !== 5) throw new Error('cron 必须是 5 段：分 时 日 月 周');
  const [m, h, dom, mon, dow] = fields;
  return {
    minute: parseField(m, 'minute', ...CRON_FIELD.minute),
    hour: parseField(h, 'hour', ...CRON_FIELD.hour),
    dom: parseField(dom, 'dom', ...CRON_FIELD.dom),
    month: parseField(mon, 'month', ...CRON_FIELD.month),
    dow: parseField(dow, 'dow', ...CRON_FIELD.dow),
  };
}

export function validCron(expr) {
  try { parseCron(expr); return true; } catch { return false; }
}

/** 分钟级匹配（已解析版本）；日与周同时受限时按 cron 惯例取「或」 */
export function cronMatchesParsed(c, date) {
  const minute = date.getMinutes(), hour = date.getHours();
  const dom = date.getDate(), month = date.getMonth() + 1, dow = date.getDay();
  if (!c.minute.has(minute) || !c.hour.has(hour) || !c.month.has(month)) return false;
  const domAll = c.dom.size === 31, dowAll = c.dow.size === 7;
  const domOk = c.dom.has(dom), dowOk = c.dow.has(dow);
  if (domAll && dowAll) return true;
  if (domAll) return dowOk;
  if (dowAll) return domOk;
  return domOk || dowOk;
}

/** 分钟级匹配；日与周同时受限时按 cron 惯例取「或」 */
export function cronMatches(expr, date) {
  return cronMatchesParsed(parseCron(expr), date);
}

/** 今天（本地日历日）最近一次已经到点的计划时间；没有则 null。用于应用/NAS 重启后的补发 */
export function lastScheduledToday(expr, now = new Date()) {
  const c = parseCron(expr);
  const cursor = new Date(now.getTime());
  cursor.setSeconds(0, 0);
  for (let i = 0; i <= 24 * 60; i++) {
    if (cronMatchesParsed(c, cursor)) return new Date(cursor.getTime());
    if (cursor.getDate() !== now.getDate()) return null;
    cursor.setMinutes(cursor.getMinutes() - 1);
  }
  return null;
}

export function nextRuns(expr, from = new Date(), count = 3, limitMinutes = 60 * 24 * 366) {
  const c = parseCron(expr);          // 只解析一次：原来每分钟都 parseCron，年/月级计划会卡几秒
  const out = [];
  const cursor = new Date(from.getTime());
  cursor.setSeconds(0, 0);
  cursor.setMinutes(cursor.getMinutes() + 1);
  for (let i = 0; i < limitMinutes && out.length < count; i++) {
    if (cronMatchesParsed(c, cursor)) out.push(new Date(cursor.getTime()));
    cursor.setMinutes(cursor.getMinutes() + 1);
  }
  return out;
}

export function describeCron(expr) {
  try { parseCron(expr); } catch (e) { return e.message; }
  const [m, h, dom, mon, dow] = String(expr).trim().split(/\s+/);
  const at = (h === '*' || m === '*') ? '每小时第 ' + m + ' 分' : h + ':' + String(m).padStart(2, '0');
  if (h === '*' || m === '*') return '每隔 ' + (m === '*' ? 1 : m) + ' 分钟';
  if (mon === '*' && dom === '*' && dow === '*') return '每天 ' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  if (mon === '*' && dom === '*' && dow !== '*') return '每周 ' + ['日', '一', '二', '三', '四', '五', '六'][Number(dow)] + ' ' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  if (mon === '*' && dow === '*' && dom !== '*') return '每月 ' + dom + ' 日 ' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  if (dow === '*' && dom === '*') return '每年 ' + mon + ' 月每天 ' + String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  return at;
}

/* ---------------- 渠道配置 ---------------- */

const SENSITIVE = /key|secret|token|password|pass|webhook|url|corp|auth/i;

export function splitMulti(value) {
  return String(value || '').split('|').map(s => s.trim()).filter(Boolean);
}

export function maskConfig(channels = {}) {
  const out = {};
  for (const [key, raw] of Object.entries(channels)) {
    if (!raw) continue;
    if (BY_KEY.get(key)?.kind === 'url') {
      out[key] = splitMulti(raw).map(maskUrl).join(' | ');
    } else {
      const parts = splitMulti(raw).map(s => {
        try { return JSON.stringify(maskObject(JSON.parse(s))); } catch { return '（格式无效）'; }
      });
      out[key] = parts.join(' | ');
    }
  }
  return out;
}

function maskUrl(url) {
  try {
    const u = new URL(url);
    const tail = u.pathname.split('/').filter(Boolean).pop() || '';
    const head = tail ? tail.slice(-4) : '';
    return u.origin + '/…' + (head ? head : '');
  } catch { return '…'; }
}

function maskObject(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = maskObject(v);
    else if (typeof v === 'string' && SENSITIVE.test(k) && v.length > 4) out[k] = v.slice(0, 2) + '…' + v.slice(-2);
    else out[k] = v;
  }
  return out;
}

export function isMasked(value) {
  return typeof value === 'string' && value.includes('…');
}

/** 主机是否为链路本地 / 云元数据（含 IPv6 映射与常见云厂商地址）。
    内网 192.168/10/172.16 是魔法推送的正常用法，必须放行。 */
export function blockedHost(hostRaw) {
  const host = String(hostRaw || '').replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (host === '0.0.0.0' || host === '::' || host === '') return '地址为空';
  if (/^169\.254\./.test(host) || host === '100.100.100.200') {
    return '不允许推送到链路本地地址（含云元数据接口）';
  }
  if (/^::ffff:/i.test(host)) {
    const rest = host.slice(7);
    if (/^169\.254\./.test(rest)) return '不允许推送到链路本地地址（含云元数据接口）';
    const hex = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hex) {
      const hi = parseInt(hex[1], 16);
      if (((hi >> 8) & 255) === 169 && (hi & 255) === 254) {
        return '不允许推送到链路本地地址（含云元数据接口）';
      }
    }
  }
  if (/^fe80:/i.test(host)) return '不允许推送到链路本地地址（含云元数据接口）';
  if (/^fd00:ec2:/i.test(host)) return '不允许推送到云元数据地址';
  if (host === 'metadata.google.internal' || host === 'metadata' || host === 'metadata.goog') {
    return '不允许推送到云元数据地址';
  }
  return null;
}

/** 挡掉不该被推送去访问的目标 URL（解析主机后走 blockedHost）。 */
export function blockedTarget(rawUrl) {
  let u;
  try { u = new URL(rawUrl); } catch { return '地址不合法'; }
  return blockedHost(u.hostname);
}

function validateChannelPiece(meta, piece) {
  if (meta.kind === 'url') {
    let u;
    try { u = new URL(piece); } catch { throw new Error(meta.name + ' 的地址不是合法 URL'); }
    if (!/^https?:$/.test(u.protocol)) throw new Error(meta.name + ' 只支持 http/https 地址');
    const blocked = blockedTarget(piece);
    if (blocked) throw new Error(meta.name + ' ' + blocked);
    return;
  }
  let obj;
  try { obj = JSON.parse(piece); } catch { throw new Error(meta.name + ' 的参数必须是 JSON 对象'); }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) throw new Error(meta.name + ' 的参数必须是 JSON 对象');
  for (const need of meta.need || []) {
    if (!obj[need]) throw new Error(meta.name + ' 缺少 ' + need);
  }
  /* JSON 渠道里的地址 / SMTP host 同样要挡 */
  for (const field of ['url', 'base_url', 'api_base']) {
    if (typeof obj[field] === 'string') {
      const blocked = blockedTarget(obj[field]);
      if (blocked) throw new Error(meta.name + ' 的 ' + field + ' ' + blocked);
    }
  }
  if (typeof obj.host === 'string' && obj.host) {
    const blocked = blockedHost(obj.host);
    if (blocked) throw new Error(meta.name + ' 的 host ' + blocked);
  }
}

/** 校验 + 生成待存配置：把每个渠道的原始值规整成字符串（多套用 | 分隔）
 *  可选 items:[{key,value,enabled}] —— 对齐日志推送「按行添加 / 关开关仍保留」 */
export function normalizeNotifyConfig(input = {}) {
  const cfg = {
    enabled: !!input.enabled,
    cron: String(input.cron || DEFAULT_NOTIFY.cron).trim(),
    channels: {},
  };
  parseCron(cfg.cron);
  if (Array.isArray(input.items)) {
    cfg.items = [];
    for (const raw of input.items) {
      const key = raw && raw.key;
      const meta = BY_KEY.get(key);
      if (!meta) continue;
      const text = String(raw.value == null ? '' : raw.value).trim();
      if (!text) continue;
      validateChannelPiece(meta, text);
      const enabled = raw.enabled !== false;
      cfg.items.push({ key, value: text, enabled });
      if (enabled) cfg.channels[key] = cfg.channels[key] ? (cfg.channels[key] + '|' + text) : text;
    }
  } else {
    const channels = input.channels || {};
    for (const [key, value] of Object.entries(channels)) {
      const meta = BY_KEY.get(key);
      if (!meta) continue;
      const text = String(value == null ? '' : value).trim();
      if (!text) continue;
      for (const piece of splitMulti(text)) validateChannelPiece(meta, piece);
      cfg.channels[key] = text;
    }
  }
  if (cfg.enabled && !Object.keys(cfg.channels).length) throw new Error('至少配置一个推送渠道');
  return cfg;
}

/** 保存时遇到界面回传的掩码值就保留旧值 */
export function mergeMaskedChannels(previous = {}, incoming = {}) {
  const out = { ...previous };
  for (const [key, value] of Object.entries(incoming || {})) {
    if (isMasked(value)) continue;
    if (String(value || '').trim() === '') delete out[key];
    else out[key] = String(value).trim();
  }
  return out;
}

/** 行式渠道：掩码行按同下标同 key 回填旧值 */
export function mergeMaskedItems(previous = [], incoming = []) {
  const prev = Array.isArray(previous) ? previous : [];
  const used = new Set();
  return (Array.isArray(incoming) ? incoming : []).map((it, i) => {
    const key = it && it.key;
    let value = String((it && it.value) == null ? '' : it.value).trim();
    if (isMasked(value)) {
      let hit = null;
      if (prev[i] && prev[i].key === key && !used.has(i)) { hit = prev[i].value; used.add(i); }
      else {
        const j = prev.findIndex((p, idx) => p && p.key === key && !used.has(idx));
        if (j >= 0) { hit = prev[j].value; used.add(j); }
      }
      if (hit) value = hit;
    }
    return { key, value, enabled: !it || it.enabled !== false };
  }).filter(it => it.key && it.value);
}

/** 旧版只有 channels 对象时，展开成行（全部启用） */
export function expandChannelItems(channels = {}) {
  const items = [];
  for (const [key, value] of Object.entries(channels || {})) {
    if (!BY_KEY.has(key) || value == null || String(value).trim() === '') continue;
    for (const piece of splitMulti(String(value))) items.push({ key, value: piece, enabled: true });
  }
  return items;
}

export function maskItems(items = []) {
  return (Array.isArray(items) ? items : []).map(it => ({
    key: it.key,
    value: maskConfig({ [it.key]: it.value })[it.key] || it.value,
    enabled: it.enabled !== false,
  }));
}

/* ---------------- 报文 ---------------- */

export function buildPayload(key, params, message) {
  const text = message.content ? message.title + '\n' + message.content : message.title;
  const title = message.title || '家底';
  switch (key) {
    case 'wechat':
    case 'dingtalk':
      return { url: params, body: { msgtype: 'text', text: { content: text } } };
    case 'feishu':
      return { url: params, body: { msg_type: 'text', content: { text } } };
    case 'bark': {
      const u = new URL(params);
      const device = u.pathname.split('/').filter(Boolean).pop() || '';
      const body = { device_key: device, title, body: message.content || title };
      return { url: u.origin + '/push', body };
    }
    case 'pushplus':
      return { url: 'https://www.pushplus.plus/send', body: { ...params, title, content: text } };
    case 'magicpush': {
      const base = String(params.base_url || '').replace(/\/+$/, '');
      const path = params.use_inbound ? 'inbound' : 'push';
      return { url: base + '/api/' + path + '/' + encodeURIComponent(params.token), body: { title, content: message.content || text, type: 'text' } };
    }
    case 'webhook': {
      const values = { title, content: message.content || '', text, time: message.time };
      const render = v => String(v == null ? '' : v).replace(/\{\{(\w+)\}\}/g, (_, k) => values[k] ?? '');
      const body = params.body ? render(typeof params.body === 'string' ? params.body : JSON.stringify(params.body)) : JSON.stringify(values);
      const headers = { 'content-type': 'application/json', ...(params.headers || {}) };
      return { url: params.url, method: params.method || 'POST', headers, body };
    }
    case 'meow':
      return { url: String(params.api_base).replace(/\/+$/, '') + '/' + encodeURIComponent(params.nickname), body: { title, msg: message.content || title } };
    case 'wecomapp':
    case 'smtp':
      return null;   // 单独实现
    default:
      throw new Error('未知渠道 ' + key);
  }
}

const isOkBody = (key, status, body) => {
  if (status >= 300) return false;
  if (!body || typeof body !== 'object') return true;
  if (key === 'feishu' && body.code !== undefined && body.code !== 0) return false;
  if ((key === 'wechat' || key === 'dingtalk') && body.errcode !== undefined && body.errcode !== 0) return false;
  if (key === 'pushplus' && body.code !== undefined && body.code !== 200) return false;
  if (key === 'magicpush' && body.success === false) return false;
  if (key === 'meow' && body.status !== undefined && body.status !== 'success' && body.status !== 'ok') return false;
  return true;
};

async function postJson(fetchImpl, url, body, headers) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(headers || {}) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    redirect: 'error',   // 禁止 302 跳到元数据口绕过 blockedTarget
    signal: AbortSignal.timeout(10000),
  });
  let parsed = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

/* 企业微信自建应用：gettoken → message/send */
async function sendWecomApp(fetchImpl, params, message) {
  const api = String(params.api_base || 'https://qyapi.weixin.qq.com').replace(/\/+$/, '');
  const tokenRes = await fetchImpl(api + '/cgi-bin/gettoken?corpid=' + encodeURIComponent(params.corp_id) + '&corpsecret=' + encodeURIComponent(params.corp_secret), {
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  const tokenBody = await tokenRes.json().catch(() => null);
  const token = tokenBody && tokenBody.access_token;
  if (!token) return { ok: false, detail: '取 access_token 失败', response: tokenBody };
  const text = message.content ? message.title + '\n' + message.content : message.title;
  const send = await postJson(fetchImpl, api + '/cgi-bin/message/send?access_token=' + encodeURIComponent(token), {
    touser: params.to_user || '@all', toparty: params.to_party || '', totag: params.to_tag || '',
    msgtype: 'text', agentid: Number(params.agent_id), text: { content: text.slice(0, 2000) },
  });
  return { ok: send.status < 300 && !(send.body && send.body.errcode), response: send.body, detail: send.body && send.body.errmsg };
}

function pieceBlocked(key, params) {
  if (typeof params === 'string') return blockedTarget(params);
  for (const field of ['url', 'base_url', 'api_base']) {
    if (typeof params[field] === 'string' && params[field]) {
      const blocked = blockedTarget(params[field]);
      if (blocked) return blocked;
    }
  }
  if (key === 'smtp' && typeof params.host === 'string' && params.host) return blockedHost(params.host);
  return null;
}

async function sendOnePiece(key, meta, piece, message, fetchImpl, index) {
  let params;
  if (meta.kind === 'url') params = piece;
  else {
    try { params = JSON.parse(piece); }
    catch { return { key, index, channel: meta.name, ok: false, detail: '参数不是合法 JSON' }; }
  }
  try {
    /* 配置可能被手改过 notify.json：发送前再拦一次；JSON 渠道要检查所有地址字段 */
    const blocked = pieceBlocked(key, params);
    if (blocked) return { key, index, channel: meta.name, ok: false, detail: blocked };
    if (key === 'wecomapp') {
      const r = await sendWecomApp(fetchImpl, params, message);
      return { key, index, channel: meta.name, ok: !!r.ok, detail: r.detail || '', response: r.response };
    }
    if (key === 'smtp') {
      const r = await sendMail(params, message);
      return { key, index, channel: meta.name, ok: !!r.ok, detail: r.detail || '' };
    }
    const req = buildPayload(key, params, message);
    const { status, body } = await postJson(fetchImpl, req.url, req.body, req.headers);
    const ok = isOkBody(key, status, body);
    return {
      key, index, channel: meta.name, ok,
      detail: ok ? '' : 'HTTP ' + status + (body && body.errmsg ? ' ' + body.errmsg : ''),
      response: body,
    };
  } catch (e) {
    return { key, index, channel: meta.name, ok: false, detail: String((e && e.message) || e).slice(0, 160) };
  }
}

/** 失败条目 id：同渠道多地址时用 key#下标，避免重试把已成功的那条再发一遍 */
export function failedPieceId(key, index) {
  return key + '#' + index;
}

function shouldSendPiece(only, key, index) {
  if (!only) return true;
  return only.has(key) || only.has(failedPieceId(key, index));
}

/* ---------------- 入口 ---------------- */

export async function sendToChannel(key, value, message, { fetchImpl = globalThis.fetch } = {}) {
  const meta = BY_KEY.get(key);
  if (!meta) return [{ key, index: 0, channel: key, ok: false, detail: '未知渠道' }];
  const results = [];
  const pieces = splitMulti(value);
  for (let index = 0; index < pieces.length; index++) {
    results.push(await sendOnePiece(key, meta, pieces[index], message, fetchImpl, index));
  }
  return results;
}

/** only: ['wechat'] 整渠道，或 ['wechat#0'] 单条地址；避免把已经送达的条目再发一遍 */
export async function sendAll(channels, message, opts = {}) {
  const only = Array.isArray(opts.only) && opts.only.length ? new Set(opts.only) : null;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const results = [];
  for (const [key, value] of Object.entries(channels || {})) {
    if (!value) continue;
    const meta = BY_KEY.get(key);
    if (!meta) {
      results.push({ key, index: 0, channel: key, ok: false, detail: '未知渠道' });
      continue;
    }
    const pieces = splitMulti(value);
    for (let index = 0; index < pieces.length; index++) {
      if (!shouldSendPiece(only, key, index)) continue;
      results.push(await sendOnePiece(key, meta, pieces[index], message, fetchImpl, index));
    }
  }
  return { ok: results.length > 0 && results.every(r => r.ok), results };
}

/* ---------------- 最小 SMTP（无依赖） ---------------- */
async function sendMail(params, message) {
  const net = await import('node:net');
  const tls = await import('node:tls');
  const host = String(params.host || '');
  const port = Number(params.port || (params.secure === false ? 587 : 465));
  const secure = params.secure !== false && port === 465;
  const user = String(params.user || params.username || '');
  const pass = String(params.password || params.pass || '');
  const from = String(params.from || user);
  const to = Array.isArray(params.to) ? params.to : splitMulti(String(params.to || '').replace(/,/g, '|'));
  if (!host || !to.length) return { ok: false, detail: 'SMTP 缺少 host 或 to' };
  const subject = '=?UTF-8?B?' + Buffer.from(message.title || '家底').toString('base64') + '?=';
  const bodyText = (message.content || message.title || '').replace(/\r?\n/g, '\r\n');
  const mail = [
    'From: ' + from, 'To: ' + to.join(', '), 'Subject: ' + subject, 'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: base64', '',
    Buffer.from(bodyText, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n'),
  ].join('\r\n');

  let socket = secure ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
  const expect = (code) => new Promise((resolve, reject) => {
    let buf = '', settled = false;
    const done = (err, ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.removeListener('error', onErr);
      if (err || ok instanceof Error) reject(err || ok);
      else resolve(ok);
    };
    const timer = setTimeout(() => done(new Error('SMTP 超时')), 15000);
    timer.unref?.();
    const onData = chunk => {
      buf += chunk.toString('utf8');
      const lines = buf.split('\r\n').filter(Boolean);
      const last = lines[lines.length - 1] || '';
      /* 多行应答以「码+空格」收尾（如 250-… / 250 OK）；码后带 - 的是中间行 */
      if (/^\d{3} /.test(last)) {
        done(null, String(last).startsWith(String(code)) ? last : new Error('SMTP 期待 ' + code + '，得到 ' + last));
      }
    };
    const onErr = err => done(err);
    socket.on('data', onData);
    socket.on('error', onErr);
  });
  const write = line => new Promise((r, j) => socket.write(line + '\r\n', e => e ? j(e) : r()));
  const waitUp = event => new Promise((res, rej) => { socket.once(event, res); socket.once('error', rej); });
  try {
    await waitUp(secure ? 'secureConnect' : 'connect');
    await expect(220);
    await write('EHLO jiadi'); await expect(250);
    if (!secure) {
      /* STARTTLS：220 后升级套接字；TLS 握手完成即可 EHLO，服务端不会再发一轮 220 */
      await write('STARTTLS'); await expect(220);
      socket = tls.connect({ socket, servername: host });
      await waitUp('secureConnect');
      await write('EHLO jiadi'); await expect(250);
    }
    if (user) {
      await write('AUTH LOGIN'); await expect(334);
      await write(Buffer.from(user).toString('base64')); await expect(334);
      await write(Buffer.from(pass).toString('base64')); await expect(235);
    }
    await write('MAIL FROM:<' + from + '>'); await expect(250);
    for (const rcpt of to) { await write('RCPT TO:<' + rcpt + '>'); await expect(250); }
    await write('DATA'); await expect(354);
    await write(mail + '\r\n.'); await expect(250);
    await write('QUIT');
    return { ok: true };
  } catch (e) {
    return { ok: false, detail: String((e && e.message) || e).slice(0, 160) };
  } finally {
    try { socket.destroy(); } catch {}
  }
}

/* ---------------- 摘要内容（纯文本；净值差额是条数级摘要，不带 ¥ 与账户明细） ---------------- */

/** 本地日历日（yyyy-mm-dd）。注意不能用 toISOString：那是 UTC，东八区 00:00–08:00 会差一天。 */
const localYmd = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

export function buildDigest(ledger, now = new Date(), opts = {}) {
  const accounts = Array.isArray(ledger && ledger.accounts) ? ledger.accounts : [];
  const snapshots = Array.isArray(ledger && ledger.snapshots) ? ledger.snapshots : [];
  const ym = localYmd(now).slice(0, 7);
  const today = localYmd(now);
  const checkinMissing = !snapshots.some(s => s.month === ym);
  /* 与首页/明细同一套「顺延 N 个月」陈旧口径；默认 2 个月，可用 opts.staleMonths 覆盖 */
  const staleMonths = Math.max(1, Number(opts.staleMonths || 2) || 2);
  /* 与首页提醒口径一致：关户 / 不参与提醒 / 不计入净值的账户都不提醒 */
  const remindable = a => !a.closed && a.remind !== false && a.inNet !== false;
  const stale = accounts.filter(a => remindable(a) && physicalIsStale(a, today, staleMonths)).length;
  const lead = Number(opts.dueLeadDays || 30);
  const dueSoon = accounts.filter(a => {
    if (!a.due || !remindable(a)) return false;
    const d = Date.parse(a.due + 'T00:00:00');
    if (!Number.isFinite(d)) return false;
    const days = (d - Date.parse(today + 'T00:00:00')) / 86400000;
    return days >= 0 && days <= lead;
  }).length;
  const counted = accounts.filter(a => !a.closed && a.inNet !== false);
  const net = counted.reduce((sum, a) => sum + Math.round((a.isDebt ? -1 : 1) * a.amount * 100), 0) / 100;
  /* 对比「当前月之前」最近一期快照；缺月时文案标出具体月份，避免「上期」误导 */
  const prevSnap = snapshots
    .filter(s => String(s.month) < ym)
    .sort((a, b) => String(a.month).localeCompare(String(b.month)))
    .pop();
  const delta = prevSnap ? net - (prevSnap.A - prevSnap.L) : null;
  const [yy, mm] = ym.split('-').map(Number);
  const adjacentMonth = mm === 1 ? (yy - 1) + '-12' : yy + '-' + String(mm - 1).padStart(2, '0');

  const lines = [];
  lines.push(ym + ' 盘点：' + (checkinMissing ? '还没盘' : '已盘点'));
  if (stale) lines.push('超过 ' + staleMonths + ' 个月没更新的账户：' + stale + ' 个');
  if (dueSoon) lines.push('未来 ' + lead + ' 天内到期：' + dueSoon + ' 个');
  if (delta !== null) {
    const label = String(prevSnap.month) === adjacentMonth ? '净值较上期' : ('净值较 ' + prevSnap.month);
    lines.push(label + '：' + (delta >= 0 ? '+' : '') + (Math.round(delta * 100) / 100));
  }
  lines.push('（登录家底查看明细）');
  const nothing = !checkinMissing && !stale && !dueSoon;
  return {
    title: '家底 · ' + (nothing ? '账本状态正常' : '盘点与到期提醒'),
    content: lines.join('\n'),
    nothingToDo: nothing,
    facts: { checkinMissing, stale, dueSoon },
  };
}
