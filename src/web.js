// Flask-like plumbing for the Worker: signed-cookie session + flash, url_for,
// D1 wrapper, Nunjucks environment with the Jinja filters the templates use.
import nunjucks from 'nunjucks/browser/nunjucks-slim.js';
import { templates } from './templates.js';
import * as L from './logic.js';

nunjucks.installJinjaCompat();
const R = nunjucks.runtime;
const jinjaLookup = R.memberLookup;
function pySlice(obj, start, stop, step) {
  if (obj === null || obj === undefined) return [];
  const isStr = typeof obj === 'string';
  const arr = isStr ? [...obj] : Array.isArray(obj) ? obj : [...obj];
  const n = arr.length;
  step = step === null || step === undefined ? 1 : step;
  const norm = (i, def) => (i === null || i === undefined ? def : i < 0 ? Math.max(i + n, step < 0 ? -1 : 0) : Math.min(i, step < 0 ? n - 1 : n));
  const a = norm(start, step < 0 ? n - 1 : 0), b = norm(stop, step < 0 ? -1 : n);
  const out = [];
  for (let i = a; step > 0 ? i < b : i > b; i += step) out.push(arr[i]);
  return isStr ? out.join('') : out;
}
R.memberLookup = function (obj, val) {
  if (arguments.length === 4) return pySlice(obj, arguments[1], arguments[2], arguments[3]);
  if (typeof val === 'number' && val < 0 && (Array.isArray(obj) || typeof obj === 'string')) return obj[obj.length + val];
  if (Array.isArray(obj) && val === 'count') return (x) => obj.filter((y) => y === x).length;
  const r = jinjaLookup.apply(this, arguments);
  if (typeof obj === 'string' && typeof r === 'function' && PY_STR[val]) return PY_STR[val].bind(obj);
  return r;
};
const PY_STR = {
  strip(ch) { return ch ? this.replace(new RegExp(`^[${ch}]+|[${ch}]+$`, 'g'), '') : this.trim(); },
  lstrip() { return this.trimStart(); }, rstrip() { return this.trimEnd(); },
  startswith(x) { return this.startsWith(x); }, endswith(x) { return this.endsWith(x); },
  upper() { return this.toUpperCase(); }, lower() { return this.toLowerCase(); },
  split(sep, n) { if (sep === undefined || sep === null) return this.trim().split(/\s+/).filter(Boolean); return this.split(sep); },
  replace(a, b) { return this.split(a).join(b); }
};
R.inOperator = (key, val) => {
  if (val === null || val === undefined) return false;
  if (Array.isArray(val) || typeof val === 'string') return val.indexOf(key) !== -1;
  if (val instanceof Set || val instanceof Map) return val.has(key);
  if (typeof val === 'object') return Object.prototype.hasOwnProperty.call(val, key);
  return false;
};
R.pyTrue = (v) => {
  if (v === null || v === undefined || v === false || v === 0 || v === '' || Number.isNaN(v)) return false;
  if (Array.isArray(v)) return v.length > 0;
  if (v instanceof R.SafeString) return v.length > 0;
  if (v instanceof Number) return v.valueOf() !== 0;
  if (typeof v === 'object' && v.constructor === Object) return Object.keys(v).length > 0;
  return true;
};
R.pyStr = (v) => (v === undefined || v === null ? '' : String(v));
R.pyAdd = (a, b) => (Array.isArray(a) && Array.isArray(b) ? a.concat(b) : a + b);

const safe = (s) => new R.SafeString(s);
const kw = (args) => {
  const last = args[args.length - 1];
  if (last && typeof last === 'object' && last.__keywords) {
    const { __keywords, ...rest } = last;
    return [args.slice(0, -1), rest];
  }
  return [args, {}];
};
const inTest = (v, container) => {
  if (container === null || container === undefined) return false;
  if (Array.isArray(container) || typeof container === 'string') return container.includes(v);
  if (container instanceof Set) return container.has(v);
  return Object.prototype.hasOwnProperty.call(container, v);
};
const testFn = (name, arg) => {
  if (name === 'in') return (v) => inTest(v, arg);
  if (name === 'equalto' || name === 'eq' || name === '==') return (v) => v === arg;
  if (name === 'ne' || name === '!=') return (v) => v !== arg;
  if (name === 'none') return (v) => v === null || v === undefined;
  if (!name) return (v) => R.pyTrue(v);
  return (v) => R.pyTrue(v);
};

export const env = new nunjucks.Environment(new nunjucks.PrecompiledLoader(templates), { autoescape: true });
// Python's round() returns a float that prints as "12.0"
class PyFloat extends Number { toString() { const n = this.valueOf(); return Number.isInteger(n) ? `${n}.0` : String(n); } }
env.addFilter('round', (v, precision = 0, method = 'common') => {
  const f = 10 ** precision;
  const x = Number(v) * f;
  const r = (method === 'ceil' ? Math.ceil(x) : method === 'floor' ? Math.floor(x) : Math.round(x)) / f;
  return new PyFloat(r);
});
env.addFilter('khr', L.formatKhr);
env.addFilter('mb', L.formatMb);
env.addFilter('short_group_label', L.shortGroupLabel);
env.addFilter('gender_display', L.genderDisplay);
env.addFilter('loc_tags', (v) => safe(L.locTagsHtml(v)));
env.addFilter('eth_chips', (v) => safe(L.ethChipsHtml(v)));
env.addFilter('eth_distinct', L.ethDistinct);
env.addFilter('choice_counts', L.choiceCounts);
env.addFilter('tojson', (v) => safe(JSON.stringify(v === undefined ? null : v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026').replace(/'/g, '\\u0027')));
env.addFilter('min', (arr) => (arr && arr.length ? arr.reduce((a, b) => (b < a ? b : a)) : undefined));
env.addFilter('max', (arr) => (arr && arr.length ? arr.reduce((a, b) => (b > a ? b : a)) : undefined));
env.addFilter('map', (...args) => {
  const [[arr, name], opts] = kw(args);
  const list = Array.isArray(arr) ? arr : [...(arr || [])];
  if (opts.attribute) return list.map((x) => (x ? x[opts.attribute] : undefined));
  const f = env.getFilter(name);
  return list.map((x) => f(x));
});
env.addFilter('select', (arr, test, arg) => (arr || []).filter(testFn(test, arg)));
env.addFilter('reject', (arr, test, arg) => (arr || []).filter((x) => !testFn(test, arg)(x)));
env.addFilter('selectattr', (arr, attr, test, arg) => (arr || []).filter((x) => testFn(test, arg)(x && x[attr])));
env.addFilter('rejectattr', (arr, attr, test, arg) => (arr || []).filter((x) => !testFn(test, arg)(x && x[attr])));
env.addFilter('list', (v) => (v === null || v === undefined ? [] : typeof v === 'string' ? [...v] : Array.isArray(v) ? v.slice() : typeof v === 'object' ? Object.keys(v) : [v]));
env.addFilter('string', (v) => (v === null || v === undefined ? (v === null ? 'None' : '') : String(v)));
env.addTest('in', inTest);
env.addTest('none', (v) => v === null || v === undefined);
env.addGlobal('namespace', (...args) => kw(args)[1]);
env.addGlobal('ns_set', (ns, k, v) => { ns[k] = v; return ''; });

/* ---------------- routing table (endpoint -> path) ---------------- */

export const ROUTES = {
  dashboard: '/',
  static: '/static/<filename>',
  uploaded_file: '/uploads/<filename>',
  storage_refresh: '/storage/refresh',
  api_districts: '/api/districts', api_communes: '/api/communes', api_villages: '/api/villages',
  login: '/login', sso_login: '/sso_login', logout: '/logout',
  part_page: '/part/<part_code>',
  add_data: '/part/<part_code>/<section_key>/add',
  edit_data: '/part/<part_code>/<section_key>/edit/<record_id>',
  delete_data: '/part/<part_code>/<section_key>/delete/<record_id>',
  report_data: '/part/<part_code>/<section_key>/report',
  part_dashboard: '/part/<part_code>/dashboard',
  export_summary_excel: '/part/<part_code>/<section_key>/export_summary',
  export_summary_pdf: '/part/<part_code>/<section_key>/export_summary_pdf',
  report_detail: '/part/<part_code>/<section_key>/report/detail',
  export_excel: '/part/<part_code>/<section_key>/export',
  export_pdf: '/part/<part_code>/<section_key>/export_pdf',
  upload_logo: '/settings/logo', remove_logo: '/settings/logo/remove',
  save_option_list: '/labels/options', label_settings: '/labels', label_save: '/labels',
  user_list: '/users', user_add: '/users/add', user_edit: '/users/edit/<user_id>',
  user_reset_password: '/users/reset_password/<user_id>', user_delete: '/users/delete/<user_id>',
  import_template: '/import/template', import_excel: '/import', import_excel_confirm: '/import/confirm',
  import_part4_locations_route: '/part/part4/import-locations',
  sitrep_list: '/sitrep', sitrep_view: '/sitrep/<rid>', sitrep_extract: '/sitrep/<rid>/extract',
  sitrep_province_save: '/sitrep/<rid>/province', sitrep_generate: '/sitrep/<rid>/generate',
  sitrep_national_save: '/sitrep/<rid>/national', sitrep_print: '/sitrep/<rid>/print', sitrep_delete: '/sitrep/<rid>/delete',
  p2_report: '/p2/report/<kind>', p2_history: '/p2/history',
  p2_ai: '/p2/ai', p2_ai_extract: '/p2/ai/extract', p2_ai_check: '/p2/ai/check', p2_ai_save: '/p2/ai/save',
  backup: '/backup', backup_rows: '/backup/rows', backup_restore: '/backup/restore', backup_file: '/backup/file', backup_restore_file: '/backup/restore_file'
};

export function urlFor(endpoint, params = {}) {
  let path = ROUTES[endpoint];
  if (!path) throw new Error(`url_for: unknown endpoint ${endpoint}`);
  const q = new URLSearchParams();
  const used = new Set();
  path = path.replace(/<(\w+)>/g, (m, k) => {
    used.add(k);
    return encodeURIComponent(params[k] === undefined || params[k] === null ? '' : String(params[k])).replace(/%2F/g, '/');
  });
  for (const [k, v] of Object.entries(params)) {
    if (used.has(k) || v === undefined || v === null) continue;
    q.append(k, String(v));
  }
  const qs = q.toString();
  return qs ? `${path}?${qs.replace(/\+/g, '%20')}` : path;
}

/* ---------------- matching incoming requests ---------------- */

const COMPILED = Object.entries(ROUTES).map(([name, path]) => {
  const keys = [];
  const re = new RegExp('^' + path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/<(\w+)>/g, (m, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  return { name, re, keys };
});

export function matchRoute(pathname) {
  const hits = [];
  for (const r of COMPILED) {
    const m = r.re.exec(pathname);
    if (m) hits.push({ name: r.name, args: Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])) });
  }
  return hits;
}

/* ---------------- D1 wrapper ---------------- */

export class DB {
  constructor(d1) { this.d1 = d1; this.size = null; }
  async all(sql, params = []) {
    const r = await this.d1.prepare(sql).bind(...params.map(norm)).all();
    if (r.meta && r.meta.size_after) this.size = r.meta.size_after;
    return r.results || [];
  }
  async first(sql, params = []) { return (await this.d1.prepare(sql).bind(...params.map(norm)).first()) || null; }
  async value(sql, params = []) { const r = await this.first(sql, params); return r ? Object.values(r)[0] : null; }
  async run(sql, params = []) { const r = await this.d1.prepare(sql).bind(...params.map(norm)).run(); if (r.meta && r.meta.size_after) this.size = r.meta.size_after; return r; }
  async batch(list) { if (!list.length) return []; return this.d1.batch(list.map(([sql, p]) => this.d1.prepare(sql).bind(...(p || []).map(norm)))); }
}
const norm = (v) => (v === undefined ? null : v);

/* ---------------- session cookie (signed) ---------------- */

const te = new TextEncoder();
const b64u = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
let hmacKey = null, hmacFor = null;
async function key(secret) {
  if (hmacKey && hmacFor === secret) return hmacKey;
  hmacKey = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
  hmacFor = secret;
  return hmacKey;
}

export async function readSession(request, secret) {
  const m = /(?:^|;\s*)session=([^;]+)/.exec(request.headers.get('cookie') || '');
  if (!m || !secret) return {};
  const [data, sig] = m[1].split('.');
  if (!data || !sig) return {};
  try {
    const ok = await crypto.subtle.verify('HMAC', await key(secret), unb64u(sig), te.encode(data));
    if (!ok) return {};
    const s = JSON.parse(new TextDecoder().decode(unb64u(data)));
    if (s._exp && s._exp < Date.now()) return {};
    return s;
  } catch (e) { return {}; }
}

export async function sessionCookie(session, secret, secure = true) {
  const sec = secure ? ' Secure;' : '';
  if (!Object.keys(session).filter((k) => k !== '_exp').length) return `session=; Path=/; Max-Age=0; HttpOnly;${sec} SameSite=Lax`;
  session._exp = Date.now() + 31 * 86400000;
  const data = b64u(te.encode(JSON.stringify(session)));
  const sig = b64u(await crypto.subtle.sign('HMAC', await key(secret), te.encode(data)));
  return `session=${data}.${sig}; Path=/; Max-Age=${31 * 86400}; HttpOnly;${sec} SameSite=Lax`;
}

/* ---------------- passwords ---------------- */

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const ITER = 30000;

async function pbkdf2(password, salt, iterations, hash = 'SHA-256', bits = 256) {
  const k = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash, salt: te.encode(salt), iterations }, k, bits));
}

export async function hashPassword(password) {
  const salt = b64u(crypto.getRandomValues(new Uint8Array(12)));
  return `pbkdf2:sha256:${ITER}$${salt}$${await pbkdf2(password, salt, ITER)}`;
}

// Werkzeug hashes from the old app: "scrypt:N:r:p$salt$hex" or "pbkdf2:sha256:ITER$salt$hex".
// Ones too expensive for the Worker are checked in the browser (login page), which sends the
// derived key; we compare it here and then re-hash the password in our cheaper format.
export function legacyParams(stored) {
  const m = /^(scrypt|pbkdf2):([^$]+)\$([^$]*)\$([0-9a-f]+)$/.exec(stored || '');
  if (!m) return null;
  const [, method, args, salt] = m;
  const a = args.split(':');
  if (method === 'pbkdf2' && Number(a[1] || 600000) <= ITER) return null; // ours / cheap: server side
  return method === 'scrypt'
    ? { method, salt, n: Number(a[0] || 32768), r: Number(a[1] || 8), p: Number(a[2] || 1), dklen: 64 }
    : { method, salt, hash: a[0] || 'sha256', iterations: Number(a[1] || 600000) };
}

export async function checkPassword(stored, password, clientDk) {
  const m = /^(scrypt|pbkdf2):([^$]+)\$([^$]*)\$([0-9a-f]+)$/.exec(stored || '');
  if (!m) return false;
  const [, method, args, salt, want] = m;
  if (legacyParams(stored)) return !!clientDk && timingSafeEq(clientDk.toLowerCase(), want);
  if (method !== 'pbkdf2') return false;
  const a = args.split(':');
  const hash = (a[0] || 'sha256').toUpperCase().replace('SHA', 'SHA-');
  return timingSafeEq(await pbkdf2(password, salt, Number(a[1]), hash, want.length * 4), want);
}

function timingSafeEq(a, b) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

/* ---------------- SSO token from the DTOP hub (itsdangerous URLSafeTimedSerializer) ---------------- */

export async function ssoLoads(token, secret, maxAgeSec = 600) {
  // payload.timestamp.signature ; key = sha1('itsdangerous' + 'signer' + secret), sig = HMAC-SHA1
  const i = token.lastIndexOf('.');
  if (i < 0) throw new Error('bad');
  const value = token.slice(0, i), sig = token.slice(i + 1);
  const derived = await crypto.subtle.digest('SHA-1', te.encode('itsdangerous' + 'signer' + secret));
  const k = await crypto.subtle.importKey('raw', derived, { name: 'HMAC', hash: 'SHA-1' }, false, ['verify']);
  if (!(await crypto.subtle.verify('HMAC', k, unb64u(sig), te.encode(value)))) throw new Error('bad');
  const j = value.lastIndexOf('.');
  const payload = value.slice(0, j);
  const ts = unb64u(value.slice(j + 1)).reduce((n, b) => n * 256 + b, 0);
  if (Date.now() / 1000 - ts > maxAgeSec) throw new Error('expired');
  let bytes = unb64u(payload.startsWith('.') ? payload.slice(1) : payload);
  if (payload.startsWith('.')) bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function secureFilename(name) {
  let s = String(name || '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '');
  s = s.split(/[\/\\]/).join(' ').trim().split(/\s+/).join('_').replace(/[^A-Za-z0-9_.-]/g, '').replace(/^[._]+|[._]+$/g, '');
  return s;
}
