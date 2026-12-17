// Scam Online on Cloudflare Workers (port of the Flask app.py).
import * as L from './logic.js';
import { env as nj, urlFor, matchRoute, DB, readSession, sessionCookie, hashPassword, checkPassword, legacyParams, ssoLoads, secureFilename } from './web.js';
import { buildXlsx } from './xlsx.js';
import { parseWorkbook, IMPORT_PARTS } from './excelImport.js';
import * as S from './sitrep.js';
import * as R from './p2report.js';
import * as AI from './aiimport.js';
import { colName } from './xlsx.js';

const C = L.CFG;
const { PARTS, PART_SECTIONS } = L;

class Redirect { constructor(url) { this.url = url; } }
class HttpErr { constructor(status, msg) { this.status = status; this.msg = msg; } }

/* ---------------- schema ---------------- */

let schemaReady = false;
async function fixDates(db) {
  const bad = await db.all(`SELECT id, ${L.DATE_FIELDS.join(', ')} FROM record WHERE ${L.DATE_FIELDS.map((f) => `(${f} <> '' AND ${f} NOT GLOB '[0-3][0-9]-[01][0-9]-[12][0-9][0-9][0-9]')`).join(' OR ')} LIMIT 500`);
  const stmts = [];
  for (const r of bad) {
    const set = L.DATE_FIELDS.filter((f) => r[f] && L.normDate(r[f]) !== r[f]);
    if (set.length) stmts.push([`UPDATE record SET ${set.map((f) => `${f} = ?`).join(', ')} WHERE id = ?`, [...set.map((f) => L.normDate(r[f])), r.id]]);
  }
  for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
}
async function ensureSchema(db) {
  if (schemaReady) return;
  const cols = C.ALL_FIELDS.map((f) => `${f} TEXT`).join(', ');
  await db.batch([
    ['CREATE TABLE IF NOT EXISTS user (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, permission TEXT NOT NULL DEFAULT \'Viewer\')'],
    ['CREATE TABLE IF NOT EXISTS setting (setting_key TEXT PRIMARY KEY, setting_value TEXT)'],
    ['CREATE TABLE IF NOT EXISTS label (field_key TEXT PRIMARY KEY, label_text TEXT NOT NULL)'],
    [`CREATE TABLE IF NOT EXISTS record (id INTEGER PRIMARY KEY AUTOINCREMENT, part TEXT NOT NULL, section TEXT NOT NULL, ${cols}, file_photo TEXT, created_by TEXT, created_at TEXT)`],
    ['CREATE TABLE IF NOT EXISTS import_tmp (token TEXT PRIMARY KEY, data TEXT NOT NULL, created_at INTEGER NOT NULL)'],
    ['CREATE INDEX IF NOT EXISTS idx_record_part ON record(part, section)'],
    ...S.SITREP_SCHEMA.map((q) => [q]),
    ...AI.AI_IMPORT_SCHEMA.map((q) => [q]),
    ['CREATE TABLE IF NOT EXISTS upload (name TEXT PRIMARY KEY, type TEXT, data BLOB NOT NULL, size INTEGER NOT NULL, created_at TEXT)'],
    // labels saved before photos could also be PDF/Word: move the old default wording to the new one
    ["UPDATE label SET label_text = 'រូបភាព / ឯកសារ' WHERE field_key = 'ui_photo_label' AND label_text = 'រូបភាព'"],
    ["UPDATE label SET label_text = 'បញ្ចូលរូបភាព / PDF / Word' WHERE field_key = 'ui_photo_placeholder' AND label_text = 'បញ្ចូលរូបភាព'"],
    ["UPDATE setting SET setting_value = REPLACE(setting_value, 'បន្តនិតិវិធី', 'បន្តនីតិវិធី') WHERE setting_key = 'p2_action_options'"]
  ]);
  const existing = new Set((await db.all('PRAGMA table_info(record)')).map((r) => r.name));
  const missing = ['section', ...C.ALL_FIELDS, 'file_photo'].filter((c) => !existing.has(c));
  if (missing.length) await db.batch(missing.map((c) => [`ALTER TABLE record ADD COLUMN ${c} TEXT`]));
  await fixDates(db);
  const users = await db.value('SELECT COUNT(*) FROM user');
  if (!users) await db.run('INSERT INTO user (username, password_hash, permission) VALUES (?, ?, ?)', ['admin', await hashPassword('admin123'), 'Admin']);
  schemaReady = true;
}

// The national Part 4 table (scam_locations_import.json) is kept in D1 by migrate.mjs, not in the
// code repository, because it holds real report data.
async function importPart4(db, replace) {
  const row0 = await db.first("SELECT data FROM upload WHERE name = '_part4_seed.json'");
  if (!row0) throw new Error('រកមិនឃើញ scam_locations_import.json (ដាក់ដោយ migrate.mjs)');
  const PART4_SEED = JSON.parse(new TextDecoder().decode(new Uint8Array(row0.data)));
  const fields = ['period_from', 'period_to', 'province', 'loc_voluntary', 'voluntary_count', 'loc_suppressed', 'suppressed_count', 'action_court', 'court_count', 'action_no_court', 'no_court_count', 'investigating_count', 'total_locations', 'remark'];
  const columns = ['part', 'section', ...fields, 'file_photo', 'created_by', 'created_at'];
  const sql = `INSERT INTO record (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  const stmts = [];
  if (replace) stmts.push(["DELETE FROM record WHERE part = 'part4'"]);
  const now = isoNow();
  for (const row of PART4_SEED) stmts.push([sql, ['part4', 'default', ...fields.map((f) => row[f] ?? ''), '', 'import', now]]);
  await db.batch(stmts);
  return PART4_SEED.length;
}

/* ---------------- settings / labels ---------------- */

async function getSetting(db, key, def = null) {
  const r = await db.first('SELECT setting_value FROM setting WHERE setting_key = ?', [key]);
  return r ? r.setting_value : def;
}
async function setSetting(db, key, value) {
  await db.run('INSERT INTO setting (setting_key, setting_value) VALUES (?, ?) ON CONFLICT(setting_key) DO UPDATE SET setting_value = excluded.setting_value', [key, value]);
}

function isoNow() { return L.nowKH().toISOString().replace('Z', '').replace(/\.(\d{3})$/, '.$1000'); }

/* ---------------- per-request context ---------------- */

class Ctx {
  constructor(request, env, cfctx) {
    this.request = request; this.env = env; this.cfctx = cfctx;
    this.url = new URL(request.url);
    this.db = new DB(env.DB);
    this.session = {};
    this.dirty = false;
    this._labels = null; this._settings = null;
  }
  arg(k) { return (this.url.searchParams.get(k) || '').trim(); }
  flash(msg, cat = 'message') { (this.session._flashes = this.session._flashes || []).push([cat, msg]); this.dirty = true; }
  async settings() {
    if (!this._settings) this._settings = Object.fromEntries((await this.db.all('SELECT setting_key, setting_value FROM setting')).map((r) => [r.setting_key, r.setting_value]));
    return this._settings;
  }
  async setting(k, d = null) { const s = await this.settings(); return k in s ? s[k] : d; }
  async set(k, v) { await setSetting(this.db, k, v); if (this._settings) this._settings[k] = v; }
  async labels() {
    if (!this._labels) {
      this._labels = { ...C.DEFAULT_LABELS };
      for (const r of await this.db.all('SELECT field_key, label_text FROM label')) this._labels[r.field_key] = r.label_text;
    }
    return this._labels;
  }
  async optionList(key) {
    const raw = await this.setting(key);
    if (raw === null || raw.trim() === '') return C.DEFAULT_OPTION_LISTS[key] || [];
    const items = raw.split(',').map((x) => x.trim()).filter(Boolean);
    return items.length ? items : C.DEFAULT_OPTION_LISTS[key] || [];
  }
  async form() {
    if (!this._form) this._form = await this.request.formData();
    return this._form;
  }
  async f(k) { const v = (await this.form()).get(k); return typeof v === 'string' ? v : v === null ? '' : ''; }
}

async function storageInfo(ctx) {
  let info = null;
  const cached = await ctx.setting('storage_cache');
  if (cached) { try { info = JSON.parse(cached); } catch (e) { info = null; } }
  if (!info || Date.now() - (info._t || 0) > 1800000) info = await computeStorage(ctx);
  const quotaMb = parseInt(await ctx.setting('disk_quota_mb') || '5120', 10) || 5120;
  info.quota = quotaMb * 1024 * 1024;
  info.quota_mb = quotaMb;
  info.percent = info.quota ? Math.round((info.total / info.quota) * 1000) / 10 : 0;
  return info;
}

async function computeStorage(ctx) {
  const sizes = Object.fromEntries(C.STORAGE_CATEGORIES.map((k) => [k, 0]));
  await ctx.db.all('SELECT 1');
  sizes.database = ctx.db.size || 0;
  sizes.uploads = (await ctx.db.value('SELECT COALESCE(SUM(size), 0) FROM upload')) || 0;
  sizes.database = Math.max(0, sizes.database - sizes.uploads);
  const t = L.nowKH();
  const p = (n) => String(n).padStart(2, '0');
  const info = { sizes, total: Object.values(sizes).reduce((a, b) => a + b, 0), computed_at: `${p(t.getUTCDate())}-${p(t.getUTCMonth() + 1)}-${t.getUTCFullYear()} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}`, _t: Date.now() };
  await ctx.set('storage_cache', JSON.stringify(info));
  return info;
}

async function render(ctx, name, vars = {}, endpoint = '', viewArgs = {}) {
  const multi = {};
  for (const f of C.MULTI_ENTRY_FIELDS) multi[f] = await ctx.optionList(C.FIELD_TO_OPTION_LIST[f]);
  for (const f of Object.keys(L.ETHNICITY_GENDER_FIELDS)) multi[f] = await ctx.optionList(C.FIELD_TO_OPTION_LIST[f]);
  for (const f of C.CHECKBOX_FIELDS) multi[f] = await ctx.optionList(C.FIELD_TO_OPTION_LIST[f]);
  const flashes = ctx.session._flashes || [];
  if (flashes.length) { delete ctx.session._flashes; ctx.dirty = true; }
  const perm = ctx.session.permission;
  const g = {
    PARTS, PART_SECTIONS, FIELD_LABELS: C.FIELD_LABELS, PROVINCES: C.PROVINCES,
    labels: await ctx.labels(), app_logo: await ctx.setting('app_logo'), CURRENCY_FIELDS: C.CURRENCY_FIELDS,
    MULTI_ENTRY_FIELDS: C.MULTI_ENTRY_FIELDS, CHECKBOX_FIELDS: C.CHECKBOX_FIELDS, MULTI_ENTRY_OPTIONS: multi, ETHNICITY_GENDER_FIELDS: L.ETHNICITY_GENDER_FIELDS,
    WIDE_TEXTAREA_FIELDS: C.WIDE_TEXTAREA_FIELDS, KHMER_MONTHS: C.KHMER_MONTHS, year_options: L.yearOptions(),
    OPTION_LIST_KEYS: C.OPTION_LIST_KEYS, UI_STRUCTURE_VERSION: C.UI_STRUCTURE_VERSION,
    storage: perm === 'Admin' || perm === 'Editor' ? await storageInfo(ctx) : null,
    STORAGE_CATEGORIES: C.STORAGE_CATEGORIES,
    session: { ...ctx.session },
    request: { endpoint, view_args: viewArgs, args: Object.fromEntries(ctx.url.searchParams), path: ctx.url.pathname },
    url_for: (endpoint2, ...rest) => {
      const last = rest[rest.length - 1];
      const kwargs = last && last.__keywords ? (({ __keywords, ...o }) => o)(last) : {};
      return urlFor(endpoint2, kwargs);
    },
    get_flashed_messages: (...a) => {
      const last = a[a.length - 1];
      const withCat = last && last.__keywords ? last.with_categories : a[0];
      return withCat ? flashes.map(([c, m]) => [c, m]) : flashes.map(([, m]) => m);
    }
  };
  const html = nj.render(name, { ...g, ...vars });
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
}

/* ---------------- auth guards ---------------- */

function loginRequired(ctx) { if (!ctx.session.user_id) throw new Redirect(urlFor('login')); }
function permissionRequired(ctx, ...allowed) {
  if (!allowed.includes(ctx.session.permission)) { ctx.flash('You do not have permission to access this page.', 'danger'); throw new Redirect(urlFor('dashboard')); }
}

/* ---------------- handlers ---------------- */

const H = {};

H.login = async (ctx) => {
  if (ctx.request.method === 'POST') {
    const username = (await ctx.f('username')).trim();
    const password = await ctx.f('password');
    const dk = await ctx.f('dk');
    const user = await ctx.db.first('SELECT * FROM user WHERE username = ?', [username]);
    if (user && await checkPassword(user.password_hash, password, dk)) {
      if (legacyParams(user.password_hash) && password) await ctx.db.run('UPDATE user SET password_hash = ? WHERE id = ?', [await hashPassword(password), user.id]);
      Object.assign(ctx.session, { user_id: user.id, username: user.username, permission: user.permission });
      ctx.flash(`Welcome, ${user.username}! (${user.permission})`, 'success');
      throw new Redirect(urlFor('dashboard'));
    }
    ctx.flash('Invalid username or password.', 'danger');
  }
  return render(ctx, 'login.html', {}, 'login');
};

// Login page asks this first: old-app password hashes are checked in the browser.
H.login_params = async (ctx) => {
  const { username } = await ctx.request.json().catch(() => ({}));
  const user = await ctx.db.first('SELECT password_hash FROM user WHERE username = ?', [String(username || '').trim()]);
  return Response.json((user && legacyParams(user.password_hash)) || {});
};

H.sso_login = async (ctx) => {
  let data;
  try { data = await ssoLoads(ctx.arg('token'), ctx.env.SSO_SHARED_SECRET || ''); } catch (e) {
    ctx.flash(e.message === 'expired' ? 'Sign-in link expired - please open it from the hub page again.' : 'Invalid sign-in link.', 'danger');
    throw new Redirect(urlFor('login'));
  }
  if (!data || data.permission !== 'Admin') { ctx.flash('This sign-in link is not authorized.', 'danger'); throw new Redirect(urlFor('login')); }
  const admin = await ctx.db.first("SELECT * FROM user WHERE permission = 'Admin' ORDER BY id LIMIT 1");
  if (!admin) { ctx.flash('No Admin account exists here to sign in as.', 'danger'); throw new Redirect(urlFor('login')); }
  Object.assign(ctx.session, { user_id: admin.id, username: admin.username, permission: admin.permission });
  ctx.flash(`Signed in via Hub as ${admin.username} (Admin)`, 'success');
  throw new Redirect(urlFor('dashboard'));
};

H.logout = async (ctx) => {
  ctx.session = {};
  ctx.flash('Logged out successfully.', 'info');
  throw new Redirect(urlFor('login'));
};

H.uploaded_file = async (ctx, a) => {
  loginRequired(ctx);
  const obj = await ctx.db.first('SELECT type, data FROM upload WHERE name = ?', [a.filename]);
  if (!obj) return new Response('Not found', { status: 404 });
  // large files (PDF/Word) are kept in several rows: name, name#p1, name#p2, ...
  const parts = [new Uint8Array(obj.data)];
  for (const r of await ctx.db.all("SELECT name, data FROM upload WHERE name LIKE ? ESCAPE '\\' ORDER BY CAST(substr(name, ?) AS INTEGER)", [a.filename.replace(/[\\%_]/g, '\\$&') + '#p%', a.filename.length + 3])) parts.push(new Uint8Array(r.data));
  const type = obj.type || guessType(a.filename);
  const headers = { 'content-type': type, 'cache-control': 'private, max-age=604800' };
  if (/word|officedocument/.test(type)) headers['content-disposition'] = `attachment; filename="${a.filename}"`;
  return new Response(parts.length === 1 ? parts[0] : new Blob(parts), { headers });
};
const CHUNK = 1900 * 1024; // D1 row limit is 2 MB; photos are shrunk in the browser, documents are split into rows
const MAX_DOC = 15 * 1024 * 1024;
async function putUpload(db, name, buf, type) {
  if (buf.byteLength > MAX_DOC) throw new HttpErr(413, 'ឯកសារធំពេក (លើស 15 MB)');
  const stmts = [];
  for (let i = 0, off = 0; off < buf.byteLength || i === 0; i++, off += CHUNK) {
    const part = buf.slice(off, off + CHUNK);
    stmts.push(['INSERT OR REPLACE INTO upload (name, type, data, size, created_at) VALUES (?, ?, ?, ?, ?)', [i ? `${name}#p${i}` : name, type, part, part.byteLength, isoNow()]]);
  }
  for (const [q, args] of stmts) await db.run(q, args);
}
const DOC_TYPES = { pdf: 'application/pdf', doc: 'application/msword', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const guessType = (n) => ({ png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', ...DOC_TYPES }[(n.split('.').pop() || '').toLowerCase()] || 'image/jpeg');

H.storage_refresh = async (ctx) => {
  loginRequired(ctx);
  await computeStorage(ctx);
  ctx.flash('💾 បានគណនាទំហំផ្ទុកឡើងវិញ។', 'success');
  throw new Redirect(ctx.request.headers.get('referer') || urlFor('dashboard'));
};

async function adminData(ctx, file) {
  const r = await ctx.env.ASSETS.fetch(new Request(`https://assets.local/data/admin/${file}`));
  return r.ok ? r.json() : null;
}
async function provinceData(ctx, province) {
  const idx = await adminData(ctx, 'index.json');
  const i = idx ? idx.indexOf(province) : -1;
  return i < 0 ? null : adminData(ctx, `p${i}.json`);
}
H.api_districts = async (ctx) => {
  loginRequired(ctx);
  const p = await provinceData(ctx, ctx.url.searchParams.get('province') || '');
  return Response.json(p ? p.districts.map((d) => ({ code: d.code, name_km: d.name_km })) : []);
};
H.api_communes = async (ctx) => {
  loginRequired(ctx);
  const p = await provinceData(ctx, ctx.url.searchParams.get('province') || '');
  const d = p && p.districts.find((x) => x.code === (ctx.url.searchParams.get('district') || ''));
  return Response.json(d ? d.communes.map((c) => ({ code: c.code, name_km: c.name_km })) : []);
};
H.api_villages = async (ctx) => {
  loginRequired(ctx);
  const p = await provinceData(ctx, ctx.url.searchParams.get('province') || '');
  const d = p && p.districts.find((x) => x.code === (ctx.url.searchParams.get('district') || ''));
  const c = d && d.communes.find((x) => x.code === (ctx.url.searchParams.get('commune') || ''));
  return Response.json(c ? c.villages.map((v) => ({ code: v.code, name_km: v.name_km })) : []);
};

function dateWhere(dateFrom, dateTo) {
  const cond = [], params = [];
  if (dateFrom) { const s = L.dateToSortable(dateFrom); if (s) { cond.push(`${L.dateSortableSql()} >= ?`); params.push(s); } }
  if (dateTo) { const s = L.dateToSortable(dateTo); if (s) { cond.push(`${L.dateSortableSql()} <= ?`); params.push(s); } }
  return [cond.length ? ' AND ' + cond.join(' AND ') : '', params];
}

H.dashboard = async (ctx) => {
  loginRequired(ctx);
  const period = ctx.arg('period');
  let dateFrom = ctx.arg('date_from'), dateTo = ctx.arg('date_to');
  const year = ctx.arg('year');
  if (period || year) [dateFrom, dateTo] = L.periodDateRange(period || 'year', year);
  const [dw, dp] = dateWhere(dateFrom, dateTo);
  const counts = {}, provinceStats = {}, highlightByPart = {};
  const all = await ctx.db.all(`SELECT * FROM record WHERE 1=1${dw}`, dp);
  for (const code of Object.keys(PARTS)) {
    const raw = all.filter((r) => r.part === code);
    counts[code] = raw.length;
    const highlights = C.TOTAL_HIGHLIGHT_FIELDS[code];
    let rows;
    if (code === 'part4') {
      const rc = L.reportCount;
      const totals = [
        { field: 'p4_voluntary', group_key: null, unit_label: 'ទីតាំងស្ម័គ្រចិត្ត', total: raw.reduce((s, r) => s + rc(r, 'voluntary_count', 'loc_voluntary'), 0) },
        { field: 'p4_suppressed', group_key: null, unit_label: 'ទីតាំងបង្ក្រាប', total: raw.reduce((s, r) => s + L.suppressedCount(r), 0) },
        { field: 'p4_court', group_key: null, unit_label: 'តុលាការ', total: raw.reduce((s, r) => s + rc(r, 'court_count', 'action_court'), 0) },
        { field: 'p4_no_court', group_key: null, unit_label: 'អប់រំ/កិច្ចសន្យា', total: raw.reduce((s, r) => s + rc(r, 'no_court_count', 'action_no_court'), 0) }
      ];
      highlightByPart[code] = L.groupStatsIntoColumns(code, totals);
      rows = raw.map((r) => ({
        province: r.province,
        cnt: Math.trunc(L.fieldNumericValue(r.total_locations, 'total_locations')),
        breakdown: L.groupStatsIntoColumns(code, [
          { field: 'p4_court', group_key: null, unit_label: 'តុលាការ', value: rc(r, 'court_count', 'action_court') },
          { field: 'p4_no_court', group_key: null, unit_label: 'អប់រំ/កិច្ចសន្យា', value: rc(r, 'no_court_count', 'action_no_court') }
        ])
      }));
      rows = stableSortDesc(rows, (r) => r.cnt);
    } else if (highlights) {
      const hf = highlights.map((h) => h.field);
      const fieldTotals = Object.fromEntries(hf.map((f) => [f, 0]));
      const byProv = new Map();
      for (const r of raw) {
        let pp = byProv.get(r.province);
        if (!pp) { pp = Object.fromEntries(hf.map((f) => [f, 0])); byProv.set(r.province, pp); }
        for (const f of hf) { const v = L.fieldNumericValue(r[f], f); fieldTotals[f] += v; pp[f] += v; }
      }
      highlightByPart[code] = L.groupStatsIntoColumns(code, highlights.map((h) => ({ field: h.field, group_key: h.group_key, unit_label: h.unit_label ?? null, total: fieldTotals[h.field] })));
      rows = [...byProv.entries()].map(([p, pp]) => ({
        province: p, cnt: Object.values(pp).reduce((a, b) => a + b, 0),
        breakdown: L.groupStatsIntoColumns(code, highlights.map((h) => ({ field: h.field, group_key: h.group_key, unit_label: h.unit_label ?? null, value: pp[h.field] })))
      }));
      rows = stableSortDesc(rows, (r) => r.cnt);
    } else {
      const m = new Map();
      for (const r of raw) m.set(r.province, (m.get(r.province) || 0) + 1);
      rows = stableSortDesc([...m.entries()].map(([p, c]) => ({ province: p, cnt: c, breakdown: null })), (r) => r.cnt);
    }
    provinceStats[code] = { rows, max_cnt: rows.reduce((m, r) => Math.max(m, r.cnt), 0) };
  }
  return render(ctx, 'dashboard.html', { counts, province_stats: provinceStats, highlight_totals_by_part: highlightByPart, active_period: period, date_from: dateFrom, date_to: dateTo, active_year: year, year_options: L.yearOptions() }, 'dashboard');
};
const stableSortDesc = (arr, key) => arr.map((v, i) => [v, i]).sort((a, b) => key(b[0]) - key(a[0]) || a[1] - b[1]).map((x) => x[0]);

H.part_page = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code);
  if (!part) { ctx.flash('Unknown part.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const sections = PART_SECTIONS[a.part_code] || [];
  const sectionCounts = {};
  for (const s of sections) sectionCounts[s.key] = await ctx.db.value('SELECT COUNT(*) FROM record WHERE part = ? AND section = ?', [a.part_code, s.key]);
  return render(ctx, 'part_page.html', { part, sections, section_counts: sectionCounts }, 'part_page', a);
};

async function autoAddNewOptionValues(ctx, fields, values) {
  for (const f of fields) {
    if (!L.MULTI_ENTRY_FIELDS.has(f)) continue;
    const key = C.FIELD_TO_OPTION_LIST[f];
    if (!key) continue;
    const pairs = L.parseNameCountPairs(values[f] || '');
    if (!pairs.length) continue;
    const current = await ctx.optionList(key);
    const set = new Set(current);
    const merged = [...current];
    for (const [n] of pairs) if (!set.has(n)) { merged.push(n); set.add(n); }
    if (merged.length !== current.length) await ctx.set(key, merged.join(', '));
  }
}

function ungrouped(section) {
  const fields = section.fields, groups = section.groups;
  if (groups) {
    const s = new Set();
    for (const g of groups) { g.fields.forEach((f) => s.add(f)); for (const sub of g.subgroups || []) sub.fields.forEach((f) => s.add(f)); }
    return fields.filter((f) => !s.has(f) && f !== 'remark');
  }
  return fields.filter((f) => f !== 'remark');
}

async function savePhotos(ctx, files, seedName, existingCsv = '') {
  const kept = (existingCsv || '').split(',').map((f) => f.trim()).filter(Boolean);
  const newNames = [];
  let i = 0;
  for (const file of files) {
    if (!file || typeof file === 'string' || !file.name) { i++; continue; }
    const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
    if (!['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', ...Object.keys(DOC_TYPES)].includes(ext)) { i++; continue; }
    const outExt = DOC_TYPES[ext] ? ext : 'jpg';
    const safeName = secureFilename(seedName ? `${seedName}_${i}` : 'unknown') || 'unknown';
    let name = `${safeName}_${Math.floor(Date.now() / 1000)}.${outExt}`;
    if (newNames.includes(name) || await ctx.db.first('SELECT 1 FROM upload WHERE name = ?', [name])) name = `${safeName}_${Math.floor(Date.now() / 1000)}_${crypto.randomUUID().slice(0, 6)}.${outExt}`;
    await putUpload(ctx.db, name, await file.arrayBuffer(), DOC_TYPES[ext] || file.type || 'image/jpeg');
    newNames.push(name);
    i++;
  }
  const combined = [...kept, ...newNames];
  return combined.length ? combined.join(', ') : null;
}

async function readValues(ctx, fields) {
  const values = {};
  for (const f of fields) {
    if (L.CHECKBOX_FIELDS.has(f)) {
      const n = async (k) => Math.max(0, parseInt(String(await ctx.f(k)).replace(/[០-៩]/g, (d) => '០១២៣៤៥៦៧៨៩'.indexOf(d)), 10) || 0);
      const out = [];
      for (const opt of (await ctx.form()).getAll(f).map((x) => String(x).trim()).filter(Boolean)) out.push(`${opt.replace(/[=,/]/g, ' ')}=${await n(`${f}__t__${opt}`)}/${await n(`${f}__f__${opt}`)}`);
      values[f] = out.join(', ');
    } else values[f] = (await ctx.f(f)).trim();
  }
  for (const df of L.DATE_FIELDS) if (df in values) values[df] = L.normDate(values[df]);
  R.derivePart2(values);
  for (const cf of C.CURRENCY_FIELDS) if (cf in values) values[cf] = values[cf].replace(/,/g, '');
  return values;
}
const seedOf = (v) => v.case_no || v.subject_name || v.building || v.target || 'record';

H.add_data = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const fields = section.fields;
  if (ctx.request.method === 'POST') {
    const values = await readValues(ctx, fields);
    await autoAddNewOptionValues(ctx, fields, values);
    const photo = await savePhotos(ctx, (await ctx.form()).getAll('photo'), seedOf(values));
    const columns = ['part', 'section', ...fields, 'file_photo', 'created_by', 'created_at'];
    await ctx.db.run(`INSERT INTO record (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`, [a.part_code, a.section_key, ...fields.map((f) => values[f]), photo, ctx.session.username, isoNow()]);
    ctx.flash('រក្សាទុកបានជោគជ័យ! / Saved successfully!', 'success');
    throw new Redirect(urlFor('add_data', a));
  }
  return render(ctx, 'add_data.html', { part, section, mode: 'add', record: null, fields, groups: section.groups || null, ungrouped_fields: ungrouped(section) }, 'add_data', a);
};

H.edit_data = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  if (!/^\d+$/.test(a.record_id)) throw new HttpErr(404, 'Not Found');
  const fields = section.fields;
  const record = await ctx.db.first('SELECT * FROM record WHERE id = ? AND part = ? AND section = ?', [+a.record_id, a.part_code, a.section_key]);
  if (!record) { ctx.flash('Record not found.', 'danger'); throw new Redirect(urlFor('report_data', { part_code: a.part_code, section_key: a.section_key })); }
  if (ctx.request.method === 'POST') {
    const values = await readValues(ctx, fields);
    await autoAddNewOptionValues(ctx, fields, values);
    const photo = await savePhotos(ctx, (await ctx.form()).getAll('photo'), seedOf(values), await ctx.f('existing_photos'));
    await ctx.db.run(`UPDATE record SET ${fields.map((f) => `${f} = ?`).join(', ')}, file_photo = ? WHERE id = ?`, [...fields.map((f) => values[f]), photo, +a.record_id]);
    ctx.flash('កែប្រែបានជោគជ័យ! / Updated successfully!', 'success');
    throw new Redirect(urlFor('report_data', { part_code: a.part_code, section_key: a.section_key }));
  }
  return render(ctx, 'add_data.html', { part, section, mode: 'edit', record, fields, groups: section.groups || null, ungrouped_fields: ungrouped(section) }, 'edit_data', a);
};

H.delete_data = async (ctx, a) => {
  loginRequired(ctx);
  permissionRequired(ctx, 'Admin', 'Editor');
  if (!/^\d+$/.test(a.record_id)) throw new HttpErr(404, 'Not Found');
  await ctx.db.run('DELETE FROM record WHERE id = ? AND part = ? AND section = ?', [+a.record_id, a.part_code, a.section_key]);
  ctx.flash('លុបបានជោគជ័យ! / Deleted.', 'info');
  throw new Redirect(urlFor('report_data', { part_code: a.part_code, section_key: a.section_key }));
};

function filtersFromArgs(ctx, withPeriod) {
  const q = ctx.arg('q');
  const period = withPeriod ? ctx.arg('period') : '';
  let dateFrom = ctx.arg('date_from'), dateTo = ctx.arg('date_to');
  const year = withPeriod ? ctx.arg('year') : '';
  if (period || year) [dateFrom, dateTo] = L.periodDateRange(period || 'year', year);
  return { q, period, dateFrom, dateTo, year, province: ctx.arg('province') };
}

const P4_FIELDS = ['loc_voluntary', 'voluntary_count', 'loc_suppressed', 'suppressed_count', 'action_court', 'court_count', 'action_no_court', 'no_court_count', 'investigating_count', 'total_locations'];

H.report_data = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const fields = L.tableFields(a.part_code, section.fields);
  const { q, period, dateFrom, dateTo, year } = filtersFromArgs(ctx, true);
  const labels = await ctx.labels();
  const agg = await L.buildSummary(ctx.db, labels, a.part_code, a.section_key, fields, q, dateFrom, dateTo);
  const [cb, cbg] = await L.categoryBreakdown(ctx.db, a.part_code, a.section_key, fields, q, dateFrom, dateTo);
  let p4 = null;
  if (a.part_code === 'part4') p4 = L.part4Summary(await L.queryRows(ctx.db, 'part4', a.section_key, P4_FIELDS, q, dateFrom, dateTo, ''));
  const highlight = (C.TOTAL_HIGHLIGHT_FIELDS[a.part_code] || []).map((h) => ({ field: h.field, group_key: h.group_key, unit_label: h.unit_label ?? null, total: agg.grand_total[h.field] ?? 0 }));
  let display = [...agg.summary_fields];
  if (C.PART2_INCIDENT_FIELDS.every((f) => display.includes(f))) display = display.filter((f) => !C.PART2_INCIDENT_FIELDS.slice(1).includes(f));
  const headerPlan = section.groups ? L.buildGroupHeaderPlan(a.part_code, section, display) : null;
  const headerRows3 = section.groups ? L.buildGroupHeaderRows(a.part_code, section, display) : null;
  return render(ctx, 'summary.html', {
    part, section, summary_rows: agg.summary_rows, numeric_fields: agg.numeric_fields, text_fields: agg.text_fields, summary_fields: display,
    header_rows3: headerRows3, PART2_INCIDENT_FIELDS: C.PART2_INCIDENT_FIELDS, mobile_groups: L.buildMobileGroups(a.part_code, section, display),
    nat_from_eth: C.NATIONALITY_FROM_ETHNICITY[a.part_code] || {}, category_breakdown: cb, category_breakdown_group_keys: cbg,
    highlight_totals: highlight, part4_summary: p4, trio_summaries: agg.trio_summaries, header_plan: headerPlan, fields_version: L.fieldsVersion(display),
    q, date_from: dateFrom, date_to: dateTo, active_period: period, active_year: year, year_options: L.yearOptions(), total_count: agg.total_count, grand_total: agg.grand_total
  }, 'report_data', a);
};

H.part_dashboard = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), cfg = C.PART_DASHBOARD_CONFIG[a.part_code];
  if (!part || !cfg) throw new Redirect(urlFor('dashboard'));
  const section = PART_SECTIONS[a.part_code][0];
  const fields = section.fields;
  const period = ctx.arg('period'), year = ctx.arg('year');
  let dateFrom = '', dateTo = '';
  if (period || year) [dateFrom, dateTo] = L.periodDateRange(period || 'year', year);
  const [where, params] = L.whereForFilters(a.part_code, section.key, fields, '', dateFrom, dateTo);
  const rows = await ctx.db.all(`SELECT * FROM record WHERE ${where}`, params);
  const num = (r, f) => (f in r ? L.fieldNumericValue(r[f], f) : 0);
  const labels = await ctx.labels();
  const hl = Object.fromEntries((C.TOTAL_HIGHLIGHT_FIELDS[a.part_code] || []).map((h) => [h.field, h]));
  const kpiLabel = (f) => {
    const h = hl[f] || {};
    if (h.unit_label) return h.unit_label;
    const base = L.fieldLabel(labels, a.part_code, f);
    if (h.group_key) return L.shortGroupLabel(labels[`${a.part_code}_${h.group_key}_name`] ?? '').slice(1, -1) + ' · ' + base;
    return base;
  };
  const kpis = cfg.kpis.filter((f) => fields.includes(f)).map((f) => ({ field: f, label: kpiLabel(f), total: rows.reduce((s, r) => s + num(r, f), 0) }));
  const provinces = new Map();
  for (const r of rows) { const p = r.province || '-'; provinces.set(p, (provinces.get(p) || 0) + num(r, cfg.bar)); }
  const byProvince = stableSortDesc([...provinces.entries()], (kv) => kv[1]);
  const maxProv = Math.max(0, ...byProvince.map((kv) => kv[1]));
  const eth = new Map();
  for (const r of rows) for (const ef of cfg.eth) if (ef in r) for (const [n, m, f] of L.parseEthGenderPairs(r[ef] || '')) { const x = eth.get(n) || [0, 0]; x[0] += m; x[1] += f; eth.set(n, x); }
  const ethRows = stableSortDesc([...eth.entries()], (kv) => kv[1][0]);
  const maxEth = Math.max(0, ...ethRows.map((kv) => kv[1][0]));
  const months = new Map();
  for (const r of rows) {
    const d = r.record_date || '';
    if (d.length === 10 && d[2] === '-' && d[5] === '-') { const k = `${+d.slice(6)}|${+d.slice(3, 5)}`; months.set(k, (months.get(k) || 0) + num(r, cfg.month)); }
  }
  let monthBars = [];
  if (months.size) {
    const keys = [...months.keys()].map((k) => k.split('|').map(Number)).sort((x, y) => x[0] - y[0] || x[1] - y[1]);
    let [y, m] = keys[0];
    const [y1, m1] = keys[keys.length - 1];
    const curY = L.nowKH().getUTCFullYear();
    while ((y < y1 || (y === y1 && m <= m1)) && monthBars.length < 24) {
      monthBars.push({ label: C.KHMER_MONTH_SHORT[m - 1] + (y === curY ? '' : ` ${y}`), value: months.get(`${y}|${m}`) || 0 });
      m++; if (m === 13) { y++; m = 1; }
    }
    monthBars = monthBars.slice(-12);
  }
  const maxMonth = Math.max(0, ...monthBars.map((b) => b.value));
  const sortKey = (r) => { const d = r.record_date || ''; return [d.slice(6), d.slice(3, 5), d.slice(0, 2), r.id]; };
  const cmp = (x, y) => { for (let i = 0; i < 4; i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; };
  const recent = [...rows].sort((x, y) => cmp(sortKey(y), sortKey(x))).slice(0, 5).map((r) => ({
    id: r.id, date: r.record_date || '', province: r.province || '',
    text: cfg.text.filter((f) => f in r && r[f]).map((f) => String(r[f])).join(' · '), value: num(r, cfg.bar)
  }));
  return render(ctx, 'part_dashboard.html', {
    part, section, cfg, kpis, n_provinces: [...provinces.keys()].filter((p) => p !== '-').length,
    by_province: byProvince, max_prov: maxProv, eth_rows: ethRows, max_eth: maxEth, eth_total: ethRows.reduce((s, kv) => s + kv[1][0], 0),
    month_bars: monthBars, max_month: maxMonth, recent, active_period: period, active_year: year, date_from: dateFrom, date_to: dateTo, year_options: L.yearOptions()
  }, 'part_dashboard', a);
};

H.report_detail = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const fields = L.tableFields(a.part_code, section.fields);
  const { q, dateFrom, dateTo, province } = filtersFromArgs(ctx, false);
  const rows = await L.queryRows(ctx.db, a.part_code, a.section_key, fields, q, dateFrom, dateTo, province);
  let headerPlan = section.groups ? L.buildGroupHeaderPlan(a.part_code, section, fields) : null;
  let fv = L.fieldsVersion(fields);
  const numericFields = fields.filter((f) => L.NUMERIC_FIELDS.has(f));
  const columnTotals = Object.fromEntries(numericFields.map((f) => [f, rows.reduce((s, r) => s + L.fieldNumericValue(r[f], f), 0)]));
  for (const f of fields) if (L.CHECKBOX_FIELDS.has(f)) columnTotals[f] = L.mergeChoices(rows.map((r) => r[f]));
  const [cb, cbg] = await L.categoryBreakdown(ctx.db, a.part_code, a.section_key, fields, q, dateFrom, dateTo, province);
  const labels = await ctx.labels();
  const trio = {};
  for (const t of C.PEOPLE_TRIO_DEFINITIONS[a.part_code] || []) {
    if (!fields.includes(t.people)) continue;
    for (const r of rows) (trio[r.id] = trio[r.id] || {})[t.people] = L.peopleTrioSummaryText(labels, r[t.people], r[t.nationality], r[t.ethnicity]);
  }
  const highlight = (C.TOTAL_HIGHLIGHT_FIELDS[a.part_code] || []).map((h) => ({ field: h.field, group_key: h.group_key, unit_label: h.unit_label ?? null, total: columnTotals[h.field] ?? 0 }));
  let p4 = null;
  if (a.part_code === 'part4') p4 = L.part4Summary(await L.queryRows(ctx.db, 'part4', a.section_key, P4_FIELDS, q, dateFrom, dateTo, province));
  let displayFields = fields, displayRows = rows;
  if (a.part_code === 'part4' && fields.includes('period_from') && fields.includes('period_to')) {
    displayFields = fields.filter((f) => f !== 'period_to').map((f) => (f === 'period_from' ? 'report_period' : f));
    displayRows = rows.map((r) => ({ ...r, report_period: L.formatReportPeriod(r.period_from, r.period_to) }));
    fv = L.fieldsVersion(displayFields);
    if (headerPlan) headerPlan = L.buildGroupHeaderPlan(a.part_code, section, displayFields);
  }
  return render(ctx, 'report.html', {
    part, section, rows: displayRows, q, date_from: dateFrom, date_to: dateTo, province, highlight_totals: highlight, trio_summaries: trio,
    part4_summary: p4, fields: displayFields, total_count: rows.length, header_plan: headerPlan, fields_version: fv,
    numeric_fields: numericFields, column_totals: columnTotals, category_breakdown: cb, category_breakdown_group_keys: cbg
  }, 'report_detail', a);
};

/* ---------------- exports ---------------- */

const stamp = () => { const t = L.nowKH(); const p = (n) => String(n).padStart(2, '0'); return `${t.getUTCFullYear()}${p(t.getUTCMonth() + 1)}${p(t.getUTCDate())}_${p(t.getUTCHours())}${p(t.getUTCMinutes())}${p(t.getUTCSeconds())}`; };
const xlsxResponse = (bytes, filename) => new Response(bytes, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="${filename}"` } });

function titleRows(ctx, rows, styles) {
  const ph = ctx.arg('print_header'), pn = ctx.arg('print_note');
  if (ph) { styles[rows.length] = 2; rows.push([ph]); }
  if (pn) { styles[rows.length] = 3; rows.push([pn]); }
  if (ph || pn) rows.push([]);
}

H.export_summary_excel = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const fields = L.tableFields(a.part_code, section.fields);
  const { q, dateFrom, dateTo } = filtersFromArgs(ctx, false);
  const labels = await ctx.labels();
  const agg = await L.buildSummary(ctx.db, labels, a.part_code, a.section_key, fields, q, dateFrom, dateTo);
  const rows = [], styles = {};
  titleRows(ctx, rows, styles);
  const headers = ['No'];
  if (a.part_code === 'part4') headers.push(labels.field_report_period ?? 'កាលបរិច្ឆេទ');
  headers.push('រាជធានី/ខេត្ត', ...agg.summary_fields.map((f) => L.fieldLabel(labels, a.part_code, f)));
  styles[rows.length] = 1; rows.push(headers);
  agg.summary_rows.forEach((r, i) => {
    const row = [i + 1];
    if (a.part_code === 'part4') row.push(r.report_period || '');
    row.push(r.province);
    for (const f of agg.summary_fields) row.push(agg.numeric_fields.includes(f) ? (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(r[`sum_${f}`]) : r[`sum_${f}`]) : L.isPairField(f) ? L.genderDisplay(r[`text_${f}`]) : r[`text_${f}`]);
    rows.push(row);
  });
  const total = [''];
  if (a.part_code === 'part4') total.push('');
  total.push('សរុប / TOTAL');
  for (const f of agg.summary_fields) total.push(agg.numeric_fields.includes(f) ? (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(agg.grand_total[f]) : agg.grand_total[f]) : L.CHECKBOX_FIELDS.has(f) ? L.genderDisplay(agg.grand_total[f]) : '');
  rows.push(total);
  return xlsxResponse(buildXlsx([{ name: 'Summary', rows, styles }]), `scam_online_${a.part_code}_${a.section_key}_summary_${stamp()}.xlsx`);
};

H.export_excel = async (ctx, a) => {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const fields = L.tableFields(a.part_code, section.fields);
  const { q, dateFrom, dateTo, province } = filtersFromArgs(ctx, false);
  const data = await L.queryRows(ctx.db, a.part_code, a.section_key, fields, q, dateFrom, dateTo, province);
  const rows = [], styles = {};
  titleRows(ctx, rows, styles);
  styles[rows.length] = 1;
  const labels = await ctx.labels();
  rows.push(['No', ...fields.map((f) => L.fieldLabel(labels, a.part_code, f)), 'Created By', 'Created At']);
  data.forEach((r, i) => rows.push([i + 1, ...fields.map((f) => (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(r[f]) : L.CHECKBOX_FIELDS.has(f) ? L.genderDisplay(r[f]) : r[f])), r.created_by, r.created_at]));
  return xlsxResponse(buildXlsx([{ name: section.name_en.slice(0, 31), rows, styles }]), `scam_online_${a.part_code}_${a.section_key}_${stamp()}.xlsx`);
};

// PDFs are produced by the browser's own "Save as PDF" from a print page (Khmer shapes perfectly).
H.export_pdf = async (ctx, a) => exportPrint(ctx, a, false);
H.export_summary_pdf = async (ctx, a) => exportPrint(ctx, a, true);

async function exportPrint(ctx, a, summary) {
  loginRequired(ctx);
  const part = L.partOr404(a.part_code), section = L.sectionOr404(a.part_code, a.section_key);
  if (!part || !section) { ctx.flash('Unknown part or section.', 'danger'); throw new Redirect(urlFor('dashboard')); }
  const labels = await ctx.labels();
  const ph = ctx.arg('print_header'), pn = ctx.arg('print_note');
  const { q, dateFrom, dateTo, province } = filtersFromArgs(ctx, false);
  if (a.part_code === 'part4') {
    const fields = ['period_from', 'period_to', 'province', 'loc_voluntary', 'voluntary_count', 'loc_suppressed', 'suppressed_count', 'action_court', 'court_count', 'action_no_court', 'no_court_count', 'investigating_count', 'total_locations', 'remark'];
    const rows = await L.queryRows(ctx.db, 'part4', a.section_key, fields, q, dateFrom, dateTo, summary ? '' : province);
    const rc = L.reportCount;
    const s = L.part4Summary(rows);
    s.court_provinces = rows.filter((r) => rc(r, 'court_count', 'action_court') > 0).length;
    s.no_court_provinces = rows.filter((r) => rc(r, 'no_court_count', 'action_no_court') > 0).length;
    const n = (r, k) => { const v = parseInt(r[k] || 0, 10); return Number.isFinite(v) ? v : 0; };
    const tot = { vol: 0, sup: 0, court: 0, edu: 0, inv: 0, all: 0 };
    const lines = rows.map((r, i) => {
      const x = { vc: n(r, 'voluntary_count'), sc: n(r, 'suppressed_count'), cc: n(r, 'court_count'), nc: n(r, 'no_court_count'), ic: n(r, 'investigating_count'), tc: n(r, 'total_locations') };
      tot.vol += x.vc; tot.sup += x.sc; tot.court += x.cc; tot.edu += x.nc; tot.inv += x.ic; tot.all += x.tc;
      const k = (v, none = 'គ្មាន') => (v ? L.khNum(v) : none);
      return [L.khNum(i + 1), r.province || '', r.loc_voluntary || 'គ្មាន', k(x.vc), r.loc_suppressed || 'គ្មាន', k(x.sc), k(x.cc), k(x.nc), k(x.ic), k(x.tc, '០')];
    });
    return render(ctx, 'print_part4.html', {
      print_header: ph, print_note: pn, period_from: (rows.find((r) => r.period_from) || {}).period_from || '', period_to: (rows.find((r) => r.period_to) || {}).period_to || '',
      s, kh: L.khNum, lines, tot: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, L.khNum(v)]))
    });
  }
  const fields = L.tableFields(a.part_code, section.fields);
  let cols, groupPlan, bodyRows, totalRow, count;
  const fmt = (raw, f) => (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(raw) : L.isPairField(f) ? L.genderDisplay(raw) || '' : raw ?? '');
  if (summary) {
    const agg = await L.buildSummary(ctx.db, labels, a.part_code, a.section_key, fields, q, dateFrom, dateTo);
    const sf = agg.summary_fields;
    cols = ['No', 'ខេត្ត', ...sf.map((f) => L.fieldLabel(labels, a.part_code, f))];
    groupPlan = section.groups ? [[null, 2], ...L.buildGroupHeaderPlan(a.part_code, section, sf)] : null;
    totalRow = [['សរុប / TOTAL', 2], ...sf.map((f) => { if (L.CHECKBOX_FIELDS.has(f)) return [L.genderDisplay(agg.grand_total[f]) || '', 1]; const v = agg.numeric_fields.includes(f) ? agg.grand_total[f] || 0 : 0; return [v ? (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(v) : String(v)) : '', 1]; })];
    bodyRows = agg.summary_rows.map((r, i) => [String(i + 1), r.province, ...sf.map((f) => (agg.numeric_fields.includes(f) ? (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(r[`sum_${f}`]) : r[`sum_${f}`] || '') : L.isPairField(f) ? L.genderDisplay(r[`text_${f}`]) || '' : r[`text_${f}`] || ''))]);
    count = agg.total_count;
  } else {
    const rows = await L.queryRows(ctx.db, a.part_code, a.section_key, fields, q, dateFrom, dateTo, province);
    cols = ['No', ...fields.map((f) => L.fieldLabel(labels, a.part_code, f))];
    groupPlan = section.groups ? [[null, 1], ...L.buildGroupHeaderPlan(a.part_code, section, fields)] : null;
    const totals = Object.fromEntries(fields.filter((f) => L.NUMERIC_FIELDS.has(f)).map((f) => [f, rows.reduce((s, r) => s + L.fieldNumericValue(r[f], f), 0)]));
    for (const f of fields) if (L.CHECKBOX_FIELDS.has(f)) totals[f] = L.mergeChoices(rows.map((r) => r[f]));
    totalRow = [['សរុប / TOTAL', 2], ...fields.slice(1).map((f) => L.CHECKBOX_FIELDS.has(f) ? [L.genderDisplay(totals[f]) || '', 1] : [totals[f] ? (L.CURRENCY_FIELDS.has(f) ? L.formatKhr(totals[f]) : String(totals[f])) : '', 1])];
    bodyRows = rows.map((r, i) => [String(i + 1), ...fields.map((f) => fmt(r[f], f))]);
    count = rows.length;
  }
  const title = ph || `${labels[`${a.part_code}_name`]} - ${labels[`${a.part_code}_section_name`]}${summary ? ' (សង្ខេបតាមខេត្ត)' : ''}`;
  return render(ctx, 'print_table.html', { title, print_note: pn, total_label: labels.ui_total ?? 'Total', count, cols, group_plan: groupPlan, total_row: totalRow, body_rows: bodyRows });
}

/* ---------------- labels / logo / users ---------------- */

H.upload_logo = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const file = (await ctx.form()).get('logo');
  if (!file || typeof file === 'string' || !file.name) { ctx.flash('សូមជ្រើសរើសរូបភាព logo ជាមុនសិន!', 'danger'); throw new Redirect(urlFor('label_settings')); }
  const ext = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
  if (!['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp'].includes(ext)) { ctx.flash('សូមប្រើឯកសាររូបភាព (jpg/png/gif/webp)!', 'danger'); throw new Redirect(urlFor('label_settings')); }
  const name = `app_logo_${Date.now()}.${ext === 'jpeg' ? 'jpg' : ext}`;
  await putUpload(ctx.db, name, await file.arrayBuffer(), file.type || guessType(name));
  const old = await ctx.setting('app_logo');
  await ctx.set('app_logo', name);
  if (old && old !== name && old.startsWith('app_logo')) await ctx.db.run('DELETE FROM upload WHERE name = ?', [old]);
  ctx.flash('Logo ត្រូវបានផ្លាស់ប្តូរជោគជ័យ!', 'success');
  throw new Redirect(urlFor('label_settings'));
};

H.remove_logo = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  await ctx.set('app_logo', '');
  ctx.flash('Logo ត្រូវបានលុបចេញ, ត្រឡប់ទៅរូបតំណាងលំនាំដើម។', 'info');
  throw new Redirect(urlFor('label_settings'));
};

H.save_option_list = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const form = await ctx.form();
  for (const key of Object.keys(C.OPTION_LIST_KEYS)) {
    const raw = form.get(key);
    if (raw !== null) await ctx.set(key, String(raw).replace(/,/g, '\n').split('\n').map((x) => x.trim()).filter(Boolean).join(', '));
  }
  ctx.flash('បញ្ជីជម្រើសត្រូវបានរក្សាទុកជោគជ័យ!', 'success');
  throw new Redirect(urlFor('label_settings'));
};

H.label_settings = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  if (ctx.request.method === 'POST') return H.label_save(ctx);
  const labels = await ctx.labels();
  const partGroups = Object.keys(PARTS).map((code) => {
    const seen = [], sectionKeys = [], groupKeys = [];
    for (const s of PART_SECTIONS[code] || []) {
      sectionKeys.push(`${code}_section_name`);
      for (const g of s.groups || []) { groupKeys.push(`${code}_${g.key}_name`); for (const sub of g.subgroups || []) groupKeys.push(`${code}_${g.key}_${sub.key}_name`); }
      for (const f of s.fields) { const k = `${code}_field_${f}` in C.DEFAULT_LABELS ? `${code}_field_${f}` : `field_${f}`; if (!seen.includes(k)) seen.push(k); }
    }
    return { code, part_name_key: `${code}_name`, part_name_value: labels[`${code}_name`], section_keys: [...new Set(sectionKeys)], group_keys: groupKeys, field_keys: seen };
  });
  const ui = Object.fromEntries(Object.entries(labels).filter(([k]) => k.startsWith('ui_')));
  const optionLists = {};
  for (const k of Object.keys(C.OPTION_LIST_KEYS)) optionLists[k] = await ctx.optionList(k);
  return render(ctx, 'labels.html', { part_groups: partGroups, labels, ui_labels: ui, option_lists: optionLists }, 'label_settings');
};

H.label_save = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const stmts = [];
  for (const [k, v] of (await ctx.form()).entries()) {
    if (k.startsWith('label_') && typeof v === 'string') stmts.push(['INSERT INTO label (field_key, label_text) VALUES (?, ?) ON CONFLICT(field_key) DO UPDATE SET label_text = excluded.label_text', [k.slice(6), v.trim()]]);
  }
  for (let i = 0; i < stmts.length; i += 90) await ctx.db.batch(stmts.slice(i, i + 90));
  ctx.flash('Labels updated successfully!', 'success');
  throw new Redirect(urlFor('label_settings'));
};

H.user_list = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  return render(ctx, 'users.html', { users: await ctx.db.all('SELECT * FROM user ORDER BY id') }, 'user_list');
};
H.user_add = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const username = (await ctx.f('username')).trim(), password = await ctx.f('password'), permission = (await ctx.f('permission')) || 'Viewer';
  if (!username || !password) { ctx.flash('Username and password are required.', 'danger'); throw new Redirect(urlFor('user_list')); }
  if (!['Admin', 'Editor', 'Viewer'].includes(permission)) { ctx.flash('Please select a valid role.', 'danger'); throw new Redirect(urlFor('user_list')); }
  if (await ctx.db.first('SELECT id FROM user WHERE username = ?', [username])) { ctx.flash('Username already exists.', 'danger'); throw new Redirect(urlFor('user_list')); }
  await ctx.db.run('INSERT INTO user (username, password_hash, permission) VALUES (?, ?, ?)', [username, await hashPassword(password), permission]);
  ctx.flash('User added successfully!', 'success');
  throw new Redirect(urlFor('user_list'));
};
H.user_edit = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const permission = await ctx.f('permission');
  if (!['Admin', 'Editor', 'Viewer'].includes(permission)) { ctx.flash('Please select a valid role.', 'danger'); throw new Redirect(urlFor('user_list')); }
  const user = await ctx.db.first('SELECT * FROM user WHERE id = ?', [+a.user_id]);
  if (!user) { ctx.flash('User not found.', 'danger'); throw new Redirect(urlFor('user_list')); }
  if (user.permission === 'Admin' && permission !== 'Admin' && (await ctx.db.value("SELECT COUNT(*) FROM user WHERE permission = 'Admin'")) <= 1) { ctx.flash('Cannot change role: this is the last Admin account!', 'danger'); throw new Redirect(urlFor('user_list')); }
  await ctx.db.run('UPDATE user SET permission = ? WHERE id = ?', [permission, +a.user_id]);
  ctx.flash('User updated.', 'success');
  throw new Redirect(urlFor('user_list'));
};
H.user_reset_password = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const pw = await ctx.f('new_password');
  if (!pw) { ctx.flash('Please enter a new password.', 'danger'); throw new Redirect(urlFor('user_list')); }
  await ctx.db.run('UPDATE user SET password_hash = ? WHERE id = ?', [await hashPassword(pw), +a.user_id]);
  ctx.flash('Password reset successfully.', 'success');
  throw new Redirect(urlFor('user_list'));
};
H.user_delete = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const user = await ctx.db.first('SELECT * FROM user WHERE id = ?', [+a.user_id]);
  if (!user) { ctx.flash('User not found.', 'danger'); throw new Redirect(urlFor('user_list')); }
  if (user.permission === 'Admin' && (await ctx.db.value("SELECT COUNT(*) FROM user WHERE permission = 'Admin'")) <= 1) { ctx.flash('Cannot delete the last Admin account!', 'danger'); throw new Redirect(urlFor('user_list')); }
  await ctx.db.run('DELETE FROM user WHERE id = ?', [+a.user_id]);
  ctx.flash('User deleted.', 'success');
  throw new Redirect(urlFor('user_list'));
};

/* ---------------- Excel import ---------------- */

H.import_template = async (ctx) => {
  loginRequired(ctx);
  const r = await ctx.env.ASSETS.fetch(new Request('https://assets.local/Scam_Import_Template.xlsx'));
  return new Response(r.body, { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': 'attachment; filename="Scam_Import_Template.xlsx"' } });
};

H.import_excel = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  await ctx.db.run('DELETE FROM import_tmp WHERE created_at < ?', [Date.now() - 86400000]);
  if (ctx.request.method === 'GET') return render(ctx, 'import.html', { preview: null }, 'import_excel');
  const upload = (await ctx.form()).get('file');
  if (!upload || typeof upload === 'string' || !/\.(xlsx|xlsm)$/i.test(upload.name || '')) { ctx.flash('សូមជ្រើសឯកសារ Excel (.xlsx)។', 'danger'); throw new Redirect(urlFor('import_excel')); }
  const existing = new Set((await ctx.db.all("SELECT part, province, record_date FROM record WHERE part IN ('part1','part2','part3')")).map((r) => `${r.part}|${r.province || ''}|${r.record_date || ''}`));
  let parsed;
  try {
    parsed = await parseWorkbook(await upload.arrayBuffer(), PART_SECTIONS, await ctx.labels(), C.PROVINCES, L.NUMERIC_FIELDS, L.CURRENCY_FIELDS, L.ETHNICITY_GENDER_FIELDS, L.MULTI_ENTRY_FIELDS, existing);
  } catch (e) { ctx.flash(e.message, 'danger'); throw new Redirect(urlFor('import_excel')); }
  const token = [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await ctx.db.run('INSERT INTO import_tmp (token, data, created_at) VALUES (?, ?, ?)', [token, JSON.stringify({ filename: upload.name, parsed }), Date.now()]);
  const all = Object.values(parsed).flatMap((p) => p.rows);
  return render(ctx, 'import.html', { preview: parsed, token, filename: upload.name, n_rows: all.length, n_err: all.filter((r) => r.errors.length).length, n_warn: all.filter((r) => r.warnings.length).length, import_parts: IMPORT_PARTS }, 'import_excel');
};

H.import_excel_confirm = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const token = (await ctx.f('token')).replace(/[^0-9a-f]/g, '');
  const row = token ? await ctx.db.first('SELECT data FROM import_tmp WHERE token = ?', [token]) : null;
  if (!row) { ctx.flash('ការពិនិត្យបានផុតកំណត់ - សូម upload ឯកសារម្តងទៀត។', 'danger'); throw new Redirect(urlFor('import_excel')); }
  const data = JSON.parse(row.data);
  const parsed = data.parsed;
  if (Object.values(parsed).some((p) => p.rows.some((r) => r.errors.length))) { ctx.flash('នៅមានកំហុស - សូមកែក្នុង Excel ហើយ upload ម្តងទៀត។', 'danger'); throw new Redirect(urlFor('import_excel')); }
  const counts = {}, now = isoNow(), user = ctx.session.username, stmts = [];
  for (const [pc, info] of Object.entries(parsed)) {
    const section = PART_SECTIONS[pc][0], fields = section.fields;
    const columns = ['part', 'section', ...fields, 'file_photo', 'created_by', 'created_at'];
    const sql = `INSERT INTO record (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
    for (const r of info.rows) {
      const values = Object.fromEntries(fields.map((f) => [f, r.values[f] ?? '']));
      for (const df of L.DATE_FIELDS) if (df in values) values[df] = L.normDate(values[df]);
      if (pc === 'part2') R.derivePart2(values);
      await autoAddNewOptionValues(ctx, fields, values);
      stmts.push([sql, [pc, section.key, ...fields.map((f) => values[f]), '', user, now]]);
      counts[pc] = (counts[pc] || 0) + 1;
    }
  }
  for (let i = 0; i < stmts.length; i += 90) await ctx.db.batch(stmts.slice(i, i + 90));
  await ctx.db.run('DELETE FROM import_tmp WHERE token = ?', [token]);
  const labels = await ctx.labels();
  const summary = Object.entries(counts).map(([pc, n]) => `${labels[`${pc}_name`] ?? pc} ${n}`).join(', ');
  ctx.flash(`✅ បាននាំចូល ${Object.values(counts).reduce((a, b) => a + b, 0)} ជួរ (${summary}) ពី «${data.filename}»។`, 'success');
  throw new Redirect(urlFor('dashboard'));
};

H.import_part4_locations_route = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  try { const n = await importPart4(ctx.db, true); ctx.flash(`បានទាញបញ្ចូលទិន្នន័យគ្រប់ខេត្ត (${n} ខេត្ត)។`, 'success'); } catch (e) { ctx.flash(`មិនអាចទាញបញ្ចូលបានទេ: ${e.message}`, 'danger'); }
  throw new Redirect(urlFor('report_data', { part_code: 'part4', section_key: 'default' }));
};

/* ---------------- one-time photo migration from the NAS (migrate.mjs) ---------------- */

async function migrateUpload(ctx) {
  const tok = ctx.env.MIGRATE_TOKEN;
  if (!tok || ctx.request.headers.get('x-migrate-token') !== tok) throw new HttpErr(403, 'Forbidden');
  const raw = ctx.url.searchParams.get('name') || '';
  const name = raw === '_part4_seed.json' ? raw : secureFilename(raw);
  if (!name) throw new HttpErr(400, 'name');
  const buf = await ctx.request.arrayBuffer();
  await putUpload(ctx.db, name, buf, ctx.request.headers.get('content-type') || guessType(name));
  return Response.json({ ok: true, name, size: buf.byteLength });
}

/* ---------------- Situation report (AI) ---------------- */

async function sitrepOr404(ctx, rid) {
  const r = /^\d+$/.test(rid) ? await ctx.db.first('SELECT * FROM sitrep_report WHERE id = ?', [+rid]) : null;
  if (!r) { ctx.flash('រកមិនឃើញរបាយការណ៍។', 'danger'); throw new Redirect(urlFor('sitrep_list')); }
  return r;
}
const parseJson = (s, d) => { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } };

H.sitrep_list = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  if (ctx.request.method === 'POST') {
    const title = (await ctx.f('title')).trim() || 'របាយការណ៍សង្ខេប ស្តីពីសភាពការណ៍បទល្មើសឆបោកតាមប្រព័ន្ធបច្ចេកវិទ្យា (Online Scams)';
    const r = await ctx.db.run('INSERT INTO sitrep_report (title, intro, national, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [title, S.DEFAULT_INTRO, '', ctx.session.username, isoNow(), isoNow()]);
    throw new Redirect(urlFor('sitrep_view', { rid: r.meta.last_row_id }));
  }
  const reports = await ctx.db.all('SELECT r.id, r.title, r.created_at, r.updated_at, (SELECT COUNT(*) FROM sitrep_province p WHERE p.report_id = r.id) AS n FROM sitrep_report r ORDER BY r.id DESC');
  return render(ctx, 'sitrep_list.html', { reports, kh_year: L.khNum(L.nowKH().getUTCFullYear()) }, 'sitrep_list');
};

H.sitrep_view = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const rep = await sitrepOr404(ctx, a.rid);
  const rows = await ctx.db.all('SELECT province, data, file_names, updated_by, updated_at FROM sitrep_province WHERE report_id = ?', [rep.id]);
  const byP = Object.fromEntries(rows.map((r) => [r.province, { ...parseJson(r.data, {}), file_names: r.file_names, updated_by: r.updated_by, updated_at: r.updated_at }]));
  const provinces = S.PROVINCE_ORDER.map((p) => ({ name: p, got: !!byP[p], no_case: !!(byP[p] && byP[p].no_case) }));
  const cur = ctx.arg('p') && S.PROVINCE_ORDER.includes(ctx.arg('p')) ? ctx.arg('p') : '';
  const curData = cur ? byP[cur] || {} : {};
  const curText = Object.fromEntries(S.POINTS.map(([k]) => [k, (curData[k] || []).join('\n')]));
  const national = parseJson(rep.national, null);
  const natData = S.PROVINCE_ORDER.filter((p) => byP[p]).map((p) => { const { file_names, updated_by, updated_at, ...d } = byP[p]; return { province: p, ...d }; });
  return render(ctx, 'sitrep_view.html', {
    chat_province: cur ? S.chatProvincePrompt(cur) : '',
    chat_national: natData.length ? S.chatNationalPrompt(S.nationalUserText(natData, S.PROVINCE_ORDER.filter((p) => !byP[p]))) : '',
    rep, provinces, cur, cur_data: curData, cur_text: curText, points: S.POINTS, national_parts: S.NATIONAL_PARTS,
    national_text: national ? S.nationalToText(national) : {}, has_national: !!national, n_got: rows.length,
    ai_ready: !!ctx.env.ANTHROPIC_API_KEY
  }, 'sitrep_view', a);
};

H.sitrep_extract = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const province = ctx.arg('province');
  if (!S.PROVINCE_ORDER.includes(province)) throw new HttpErr(400, 'province');
  const p = S.extractPrompt(province);
  return S.aiStream(ctx.env, p.system, '', ctx.request.body, p.suffix, 4000);
};

H.sitrep_province_save = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const rep = await sitrepOr404(ctx, a.rid);
  const province = await ctx.f('province');
  if (!S.PROVINCE_ORDER.includes(province)) throw new HttpErr(400, 'province');
  if (await ctx.f('remove')) {
    await ctx.db.run('DELETE FROM sitrep_province WHERE report_id = ? AND province = ?', [rep.id, province]);
    ctx.flash(`បានលុបរបាយការណ៍ ${province}។`, 'info');
    throw new Redirect(urlFor('sitrep_view', { rid: rep.id }));
  }
  const data = { no_case: !!(await ctx.f('no_case')), status: (await ctx.f('status')).trim() };
  for (const [k] of S.POINTS) data[k] = S.lines(await ctx.f(k));
  await ctx.db.run(`INSERT INTO sitrep_province (report_id, province, data, file_names, updated_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(report_id, province) DO UPDATE SET data = excluded.data, file_names = COALESCE(NULLIF(excluded.file_names, ''), sitrep_province.file_names), updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  [rep.id, province, JSON.stringify(data), (await ctx.f('file_names')).slice(0, 500), ctx.session.username, isoNow()]);
  await ctx.db.run('UPDATE sitrep_report SET updated_at = ? WHERE id = ?', [isoNow(), rep.id]);
  ctx.flash(`✅ បានរក្សាទុករបាយការណ៍ ${province}។`, 'success');
  const next = S.PROVINCE_ORDER[S.PROVINCE_ORDER.indexOf(province) + 1];
  throw new Redirect(urlFor('sitrep_view', next ? { rid: rep.id, p: next } : { rid: rep.id }));
};

H.sitrep_generate = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const rep = await sitrepOr404(ctx, a.rid);
  const rows = await ctx.db.all('SELECT province, data FROM sitrep_province WHERE report_id = ?', [rep.id]);
  const data = S.PROVINCE_ORDER.filter((p) => rows.some((r) => r.province === p)).map((p) => ({ province: p, ...parseJson(rows.find((r) => r.province === p).data, {}) }));
  const missing = S.PROVINCE_ORDER.filter((p) => !rows.some((r) => r.province === p));
  const text = S.nationalUserText(data, missing);
  return S.aiStream(ctx.env, S.nationalPrompt.system, '', JSON.stringify({ type: 'text', text }), '', 16000);
};

H.sitrep_national_save = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const rep = await sitrepOr404(ctx, a.rid);
  const t = {};
  for (const [k] of S.NATIONAL_PARTS) t[k] = await ctx.f(`n_${k}`);
  const title = (await ctx.f('title')).trim() || rep.title;
  await ctx.db.run('UPDATE sitrep_report SET title = ?, intro = ?, national = ?, updated_at = ? WHERE id = ?', [title, (await ctx.f('intro')).trim(), JSON.stringify(S.textToNational(t)), isoNow(), rep.id]);
  ctx.flash('✅ បានរក្សាទុករបាយការណ៍ជាតិ។', 'success');
  throw new Redirect(urlFor('sitrep_view', { rid: rep.id }) + '#national');
};

H.sitrep_delete = async (ctx, a) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const rep = await sitrepOr404(ctx, a.rid);
  await ctx.db.batch([['DELETE FROM sitrep_province WHERE report_id = ?', [rep.id]], ['DELETE FROM sitrep_report WHERE id = ?', [rep.id]]]);
  ctx.flash('បានលុបរបាយការណ៍។', 'info');
  throw new Redirect(urlFor('sitrep_list'));
};

H.sitrep_print = async (ctx, a) => {
  loginRequired(ctx);
  const rep = await sitrepOr404(ctx, a.rid);
  const rows = await ctx.db.all('SELECT province, data FROM sitrep_province WHERE report_id = ?', [rep.id]);
  const byP = Object.fromEntries(rows.map((r) => [r.province, parseJson(r.data, {})]));
  const table = S.PROVINCE_ORDER.filter((p) => byP[p]).map((p, i) => ({ n: L.khNum(i + 1), province: p, status: byP[p].no_case && !byP[p].status ? 'រាយការណ៍ថា គ្មានករណី Online Scams។' : byP[p].status || '' }));
  const none = S.PROVINCE_ORDER.filter((p) => byP[p] && byP[p].no_case).map((p) => p.replace('រាជធានី', ''));
  const n = rows.length;
  const word = ctx.arg('word') === '1';
  const res = await render(ctx, 'sitrep_print.html', {
    rep, table, n_kh: L.khNum(n), all: n === 25, none, national: parseJson(rep.national, {}), word,
    roman: ['I', 'II', 'III', 'IV', 'V', 'VI'], kh: L.khNum
  });
  if (!word) return res;
  return new Response(res.body, { headers: { 'content-type': 'application/msword; charset=utf-8', 'content-disposition': `attachment; filename="Online_Scams_report_${rep.id}.doc"` } });
};

/* ---------------- dispatch ---------------- */

/* ---------------- Part 2: three report formats ---------------- */

const p2dmy = (d) => `${String(d.getUTCDate()).padStart(2, '0')}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${d.getUTCFullYear()}`;
async function p2History(ctx) { try { return JSON.parse((await ctx.setting('p2_history')) || '{}') || {}; } catch { return {}; } }
const khDate = (s) => { const d = R.ymd(s); return d ? `ថ្ងៃទី ${L.khNum(d[2])} ខែ${R.MONTHS_KH[d[1] - 1]} ឆ្នាំ${L.khNum(d[0])}` : ''; };

H.p2_report = async (ctx, a) => {
  loginRequired(ctx);
  const kind = ['daily', 'monthly', 'annex'].includes(a.kind) ? a.kind : 'daily';
  const today = L.nowKH();
  const province = ctx.arg('province');
  let dateFrom = ctx.arg('date_from'), dateTo = ctx.arg('date_to');
  let year = parseInt(ctx.arg('year'), 10) || today.getUTCFullYear();
  if (kind === 'monthly') { dateFrom = `01-01-${year}`; dateTo = `31-12-${year}`; }
  if (!dateFrom && !dateTo) {
    dateTo = p2dmy(today);
    dateFrom = kind === 'daily' ? p2dmy(new Date(today.getTime() - 6 * 864e5)) : `01-01-${today.getUTCFullYear()}`;
  }
  const records = await L.queryRows(ctx.db, 'part2', 'default', ['record_date'], '', dateFrom, dateTo, province);
  const acts = await ctx.optionList('p2_action_options');
  const vars = { kind, date_from: dateFrom, date_to: dateTo, year, province, n_records: records.length, period_text: `គិតចាប់ពី${khDate(dateFrom)} ដល់${khDate(dateTo)}`, year_options: L.yearOptions() };
  let rep;
  if (kind === 'daily') rep = R.dailyReport(records, acts);
  else if (kind === 'monthly') rep = R.monthlyReport(records, year, await p2History(ctx), acts, S.PROVINCE_ORDER);
  else rep = R.annexReport(records, acts);
  if (ctx.arg('xlsx')) return xlsxResponse(buildXlsx(p2Sheets(kind, rep, vars)), `scam_online_bangkrab_${kind}_${stamp()}.xlsx`);
  if (ctx.arg('print')) return render(ctx, 'p2_print.html', { ...vars, rep }, 'p2_report', a);
  return render(ctx, 'p2_report.html', { ...vars, rep }, 'p2_report', a);
};

function p2Sheets(kind, rep, v) {
  const sheet = (name, title, sub, head, body, foot, widths, extraMerges = [], headRows = null) => {
    const ncol = Math.max(...head.map((r) => r.length));
    const pad = (r) => [...r, ...Array(Math.max(0, ncol - r.length)).fill('')];
    const rows = [[title], [sub], ...(headRows || head).map(pad), ...body.map(pad), ...foot.map(pad)];
    const styles = { 0: 7, 1: 7 };
    const hn = (headRows || head).length;
    for (let i = 0; i < hn; i++) styles[2 + i] = 5;
    for (let i = 0; i < body.length; i++) styles[2 + hn + i] = 4;
    for (let i = 0; i < foot.length; i++) styles[2 + hn + body.length + i] = 6;
    const last = colName(ncol - 1);
    return { name, rows, styles, colWidths: widths, merges: [`A1:${last}1`, `A2:${last}2`, ...extraMerges] };
  };
  const nz = (x) => x || '';
  if (kind === 'daily') {
    const h1 = ['ល.រ', 'ចំណុច', 'ភូមិ', 'ឃុំ/សង្កាត់', 'ស្រុក/ក្រុង', 'រាជធានី/ខេត្ត', 'កាលបរិច្ឆេទ', 'ចំណាត់ការ', 'ទីតាំង', 'មនុស្ស', 'ស្រី', ...rep.nats.flatMap((n) => [n, ''])];
    const h2 = [...Array(11).fill(''), ...rep.nats.flatMap(() => ['ចំនួន', 'ស្រី'])];
    const body = rep.rows.map((x) => [x.no, x.r.suspicious_location || '', x.r.village || '', x.r.commune || '', x.r.district || '', x.r.province || '', x.r.record_date || '', x.acts.join(', '), nz(x.places), nz(x.t), nz(x.f), ...rep.nats.flatMap((n) => [nz((x.nat[n] || [])[0]), nz((x.nat[n] || [])[1])])]);
    const foot = [['សរុប', '', '', '', '', '', '', '', rep.total.places, rep.total.t, rep.total.f, ...rep.nats.flatMap((n) => [nz(rep.total.nat[n][0]), nz(rep.total.nat[n][1])])]];
    const merges = [];
    for (let c = 0; c < 11; c++) merges.push(`${colName(c)}3:${colName(c)}4`);
    rep.nats.forEach((_, i) => merges.push(`${colName(11 + 2 * i)}3:${colName(12 + 2 * i)}3`));
    const s1 = sheet('បង្ក្រាប', 'លទ្ធផលបង្ក្រាប ONLINE SCAMS', v.period_text, [h1, h2], body, foot, [5, 24, 14, 14, 14, 14, 12, 16, 7, 8, 6, ...rep.nats.flatMap(() => [8, 6])], merges);
    const ch = ['ចំណាត់ការ', 'មនុស្ស', 'ស្រី', ...rep.nats.flatMap((n) => [n, 'ស្រី'])];
    const cb = rep.acts.map((a) => { const c = rep.cross[a]; return [a, nz(c.t), nz(c.f), ...rep.nats.flatMap((n) => [nz(c.nat[n][0]), nz(c.nat[n][1])])]; });
    const cf = [['សរុប', rep.total.t, rep.total.f, ...rep.nats.flatMap((n) => [nz(rep.total.nat[n][0]), nz(rep.total.nat[n][1])])]];
    const s2 = sheet('ចំណាត់ការ', 'ចំណាត់ការ តាមសញ្ជាតិ', v.period_text, [ch], cb, cf, [30, 9, 7, ...rep.nats.flatMap(() => [8, 6])]);
    return [s1, s2];
  }
  if (kind === 'monthly') {
    const head = ['ឆ្នាំ', 'ខែ', 'ទីតាំង', 'មនុស្ស', ...rep.nats];
    const line = (p, c, natOf) => [p.manual ? p.year : p.year, p.manual ? 'ពេញឆ្នាំ' : p.label, nz(c.places), nz(c.t), ...rep.nats.map((n) => nz(natOf(n)))];
    const body = rep.periods.map((p) => line(p, rep.by[p.key], (n) => rep.by[p.key].nat[n]));
    const sum = (f) => rep.periods.reduce((s, p) => s + (f(rep.by[p.key]) || 0), 0);
    const foot = [['', 'សរុបរួម', sum((c) => c.places), sum((c) => c.t), ...rep.nats.map((n) => sum((c) => c.nat[n]))]];
    const w = [8, 12, 8, 9, ...rep.nats.map(() => 9)];
    const sheets = [sheet('សរុបតាមខែ', `លទ្ធផលបង្ក្រាប Online Scams ឆ្នាំ${v.year}`, 'ឆ្នាំមុនៗ ពីលេខសរុបបញ្ចូលដោយដៃ', [head], body, foot, w)];
    for (const act of rep.acts) {
      const ab = rep.periods.map((p) => { const c = (rep.by[p.key].act[act]) || { t: 0, nat: {} }; return [p.year, p.manual ? 'ពេញឆ្នាំ' : p.label, '', nz(c.t), ...rep.nats.map((n) => nz(c.nat[n]))]; });
      const af = [['', `សរុប ${act}`, '', sum((c) => (c.act[act] || {}).t), ...rep.nats.map((n) => sum((c) => ((c.act[act] || {}).nat || {})[n]))]];
      sheets.push(sheet(act.slice(0, 28), `${act} — ឆ្នាំ${v.year}`, '', [['ឆ្នាំ', 'ខែ', '', 'មនុស្ស', ...rep.nats]], ab, af, w));
    }
    const ph = ['ល.រ', 'រាជធានី/ខេត្ត', 'សរុបទីតាំង', ...rep.provPeriods.map((p) => (p.manual ? `ឆ្នាំ${p.year}` : `${p.label} ${v.year}`))];
    const pb = rep.provRows.map((r, i) => [i + 1, r.name, r.total, ...r.vals.map(nz)]);
    const pf = [['', 'សរុបរួម', rep.provRows.reduce((s, r) => s + r.total, 0), ...rep.provPeriods.map((_, i) => rep.provRows.reduce((s, r) => s + r.vals[i], 0))]];
    sheets.push(sheet('ចំនួនទីតាំងសរុប', 'រាជធានី ខេត្ត ដែលបានបង្ក្រាប Online Scams', `ឆ្នាំ${v.year}`, [ph], pb, pf, [6, 22, 11, ...rep.provPeriods.map(() => 11)]));
    return sheets;
  }
  // annex
  const tHead = (withNo) => [...(withNo ? ['ល.រ'] : []), 'សញ្ជាតិ', 'ឃាត់ខ្លួនសរុប', ...rep.acts];
  const tb = (t, withNo) => t.rows.map((r, i) => [...(withNo ? [i + 1] : []), r.nat, r.total, ...r.vals.map(nz)]);
  const tf = (t, withNo) => [[...(withNo ? [''] : []), 'សរុបរួម', t.total, ...t.sums], [...(withNo ? [''] : []), 'សរុបសញ្ជាតិ', t.natCount, ...t.counts]];
  const s1 = sheet('សរុប', 'ជនបរទេសដែលពាក់ព័ន្ធបទល្មើស (Online Scams)', v.period_text, [tHead(true)], tb(rep.total, true), tf(rep.total, true), [6, 18, 12, ...rep.acts.map(() => 12)]);
  // ចំណាត់ការ: months side by side, like the template
  const per = rep.acts.length + 2; // total + actions + places
  const natRows = rep.nats;
  const h1 = ['ល.រ', 'សញ្ជាតិ'], h2 = ['', ''], merges = ['A3:A4', 'B3:B4'];
  rep.months.forEach((m, i) => {
    const c0 = 2 + i * per;
    h1.push('ឃាត់ខ្លួន', m.label, ...Array(rep.acts.length - 1).fill(''), 'ទីតាំង');
    h2.push('សរុប', ...rep.acts, m.places);
    merges.push(`${colName(c0 + 1)}3:${colName(c0 + rep.acts.length)}3`);
  });
  const body = natRows.map((n, ri) => {
    const row = [ri + 1, n];
    for (const m of rep.months) { const r = m.table.rows.find((x) => x.nat === n); row.push(r ? nz(r.total) : '', ...rep.acts.map((_, k) => (r ? nz(r.vals[k]) : '')), ''); }
    return row;
  });
  const foot = [['', 'សរុបរួម', ...rep.months.flatMap((m) => [m.table.total, ...m.table.sums, ''])], ['', 'សរុបសញ្ជាតិ', ...rep.months.flatMap((m) => [m.table.natCount, ...m.table.counts, ''])]];
  const s2 = sheet('ចំណាត់ការ', 'ជនបរទេសដែលពាក់ព័ន្ធបទល្មើស (Online Scams)', v.period_text, [h1, h2], body, foot, [6, 18, ...rep.months.flatMap(() => [9, ...rep.acts.map(() => 9), 8])], merges);
  return [s1, s2];
}

H.p2_history = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const hist = await p2History(ctx);
  const acts = await ctx.optionList('p2_action_options');
  if (ctx.request.method === 'POST') {
    const form = await ctx.form();
    const y = String(parseInt(form.get('year'), 10) || '');
    if (!/^\d{4}$/.test(y)) throw new HttpErr(400, 'year');
    const h = { places: parseInt(form.get('places'), 10) || 0, nat: {}, prov: {} };
    for (const [k, val] of form.entries()) {
      const n = parseInt(String(val).replace(/[^\d]/g, ''), 10) || 0;
      if (!n) continue;
      let m;
      if ((m = /^n__(.+)__(.+)$/.exec(k))) (h.nat[m[1]] || (h.nat[m[1]] = {}))[m[2]] = n;
      else if ((m = /^p__(.+)$/.exec(k))) h.prov[m[1]] = n;
    }
    const extra = String(form.get('new_nat') || '').trim();
    if (extra && !h.nat[extra]) h.nat[extra] = {};
    if (h.places || Object.keys(h.nat).length || Object.keys(h.prov).length) hist[y] = h; else delete hist[y];
    await ctx.set('p2_history', JSON.stringify(hist));
    ctx.flash(`✅ បានរក្សាទុកលេខសរុបឆ្នាំ ${y}។`, 'success');
    throw new Redirect(urlFor('p2_history') + `?year=${y}`);
  }
  const year = String(parseInt(ctx.arg('year'), 10) || L.nowKH().getUTCFullYear() - 1);
  const h = hist[year] || { places: '', nat: {}, prov: {} };
  const natNames = [...new Set([...Object.keys(h.nat || {}), ...(await ctx.optionList('nationality_options')), ...(await ctx.optionList('ethnicity_options'))])];
  const histActs = [...new Set([...acts, ...Object.values(h.nat || {}).flatMap((x) => Object.keys(x))])];
  return render(ctx, 'p2_history.html', { year, h, nat_names: natNames, acts: histActs, provinces: S.PROVINCE_ORDER, years: Object.keys(hist).sort() }, 'p2_history');
};

const METHODS = {
  login: ['GET', 'POST'], add_data: ['GET', 'POST'], edit_data: ['GET', 'POST'], import_excel: ['GET', 'POST'], label_settings: ['GET', 'POST'],
  delete_data: ['POST'], upload_logo: ['POST'], remove_logo: ['POST'], save_option_list: ['POST'], user_add: ['POST'], user_edit: ['POST'],
  user_reset_password: ['POST'], user_delete: ['POST'], import_excel_confirm: ['POST'], import_part4_locations_route: ['POST'],
  sitrep_list: ['GET', 'POST'], p2_history: ['GET', 'POST'], sitrep_extract: ['POST'], sitrep_province_save: ['POST'], sitrep_generate: ['POST'],
  sitrep_national_save: ['POST'], sitrep_delete: ['POST'],
  p2_ai_extract: ['POST'], p2_ai_check: ['POST'], p2_ai_save: ['POST'], backup_restore: ['POST'], backup_restore_file: ['POST']
};

export default {
  async fetch(request, env, cfctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/static/')) return env.ASSETS.fetch(new Request(new URL(url.pathname.replace(/^\/static\//, '/'), url), request));
    const ctx = new Ctx(request, env, cfctx);
    if (!env.SECRET_KEY) return new Response('SECRET_KEY secret is not set (run deploy.mjs).', { status: 500 });
    ctx.session = await readSession(request, env.SECRET_KEY);
    let res;
    try {
      await ensureSchema(ctx.db);
      if (url.pathname === '/login/params' && request.method === 'POST') res = await H.login_params(ctx);
      else if (url.pathname === '/migrate/upload' && request.method === 'POST') res = await migrateUpload(ctx);
      else {
        const hits = matchRoute(url.pathname);
        const method = request.method === 'HEAD' ? 'GET' : request.method;
        const hit = hits.find((h) => (METHODS[h.name] || ['GET']).includes(method) && H[h.name]);
        if (!hit) {
          if (hits.length) throw new HttpErr(405, 'Method Not Allowed');
          const asset = await env.ASSETS.fetch(request);
          if (asset.status !== 404) return asset;
          throw new HttpErr(404, 'Not Found');
        }
        res = await H[hit.name](ctx, hit.args);
      }
    } catch (e) {
      if (e instanceof Redirect) res = new Response(null, { status: 302, headers: { location: e.url } });
      else if (e instanceof HttpErr) res = new Response(`<h1>${e.status} ${e.msg}</h1>`, { status: e.status, headers: { 'content-type': 'text/html; charset=utf-8' } });
      else { console.error(e && e.stack || e); res = new Response(`<h1>500 Internal Server Error</h1><pre>${String(e && e.message || e).replace(/</g, '&lt;')}</pre>`, { status: 500, headers: { 'content-type': 'text/html; charset=utf-8' } }); }
    }
    res = new Response(res.body, res);
    res.headers.append('set-cookie', await sessionCookie(ctx.session, env.SECRET_KEY, url.protocol === 'https:'));
    if ((res.headers.get('content-type') || '').startsWith('text/html')) res.headers.set('cache-control', 'no-store');
    return res;
  }
};

// ---------- AI import from a folder (Part 2) ----------
const normLoc = (s) => String(s || '').toLowerCase().replace(/[\s\u200b.,()\-–]/g, '');
H.p2_ai = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  return render(ctx, 'p2_ai.html', {
    ai_ready: !!ctx.env.GEMINI_API_KEY, provinces: C.PROVINCES,
    nat_options: await ctx.optionList('ethnicity_options'), act_options: await ctx.optionList('p2_action_options')
  }, 'p2_ai');
};
H.p2_ai_extract = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  if (ctx.request.method !== 'POST') throw new HttpErr(405, 'POST');
  const prompt = AI.extractPrompt(C.PROVINCES, await ctx.optionList('ethnicity_options'), await ctx.optionList('p2_action_options'));
  return AI.geminiExtract(ctx.env, prompt, ctx.request.body);
};
// which files were imported before, and which places already exist (same date + province + location)
H.p2_ai_check = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const b = await ctx.request.json();
  const seen = {};
  const hashes = (b.hashes || []).filter((h) => /^[0-9a-f]{64}$/.test(h)).slice(0, 500);
  for (let i = 0; i < hashes.length; i += 90) {
    const part = hashes.slice(i, i + 90);
    for (const r of await ctx.db.all(`SELECT hash, name, province, record_date, n, created_at FROM ai_import WHERE hash IN (${part.map(() => '?').join(',')})`, part)) seen[r.hash] = r;
  }
  const dup = [];
  for (const p of (b.places || []).slice(0, 200)) {
    const rows = p.date && p.province ? await ctx.db.all("SELECT suspicious_location FROM record WHERE part = 'part2' AND record_date = ? AND province = ?", [p.date, p.province]) : [];
    const k = normLoc(p.location);
    dup.push(!!k && rows.some((r) => normLoc(r.suspicious_location) === k));
  }
  return Response.json({ seen, dup });
};
H.p2_ai_save = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin', 'Editor');
  const form = await ctx.form();
  let records;
  try { records = JSON.parse(String(form.get('records') || '[]')); } catch { return Response.json({ error: 'records' }, { status: 400 }); }
  const hash = String(form.get('hash') || '').replace(/[^0-9a-f]/g, '').slice(0, 64);
  const name = String(form.get('name') || '').slice(0, 200);
  const section = PART_SECTIONS.part2[0], fields = section.fields;
  let photo = null;
  if (records.length) photo = await savePhotos(ctx, form.getAll('photo'), `ai_${(records[0].province || 'p2').slice(0, 20)}`);
  const columns = ['part', 'section', ...fields, 'file_photo', 'created_by', 'created_at'];
  const sql = `INSERT INTO record (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`;
  const now = isoNow(), stmts = [];
  for (const r of records.slice(0, 200)) {
    const values = Object.fromEntries(fields.map((f) => [f, String(r[f] ?? '').slice(0, 4000)]));
    for (const df of L.DATE_FIELDS) if (df in values) values[df] = L.normDate(values[df]);
    R.derivePart2(values);
    await autoAddNewOptionValues(ctx, fields, values);
    stmts.push([sql, ['part2', section.key, ...fields.map((f) => values[f]), photo, ctx.session.username, now]]);
  }
  for (let i = 0; i < stmts.length; i += 90) await ctx.db.batch(stmts.slice(i, i + 90));
  if (hash.length === 64) await ctx.db.run('INSERT OR REPLACE INTO ai_import (hash, name, province, record_date, n, file_name, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [hash, name, records[0]?.province || '', records[0]?.record_date || '', stmts.length, photo, ctx.session.username, now]);
  return Response.json({ ok: true, n: stmts.length });
};

// ---------- Backup / Restore (Admin) ----------
// The browser pulls each table page by page and builds the .json file itself, and restores by
// sending small batches back: no big JSON is parsed or built in the Worker (free plan CPU limit).
const BACKUP_TABLES = ['record', 'setting', 'label', 'sitrep_report', 'sitrep_province', 'ai_import', 'upload'];
const tableCols = async (db, t) => (await db.all(`PRAGMA table_info(${t})`)).map((r) => r.name);
H.backup = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const counts = {};
  for (const t of BACKUP_TABLES) counts[t] = await ctx.db.value(`SELECT COUNT(*) FROM ${t}`);
  counts.upload_mb = Math.round(((await ctx.db.value('SELECT COALESCE(SUM(size),0) FROM upload')) || 0) / 1048576 * 10) / 10;
  return render(ctx, 'backup.html', { counts, tables: BACKUP_TABLES }, 'backup');
};
H.backup_rows = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const t = ctx.url.searchParams.get('table');
  if (!BACKUP_TABLES.includes(t)) throw new HttpErr(400, 'table');
  const offset = Math.max(0, +ctx.url.searchParams.get('offset') || 0);
  const limit = 300;
  const cols = await tableCols(ctx.db, t);
  // file contents are fetched one by one as raw bytes (backup_file), not inside this JSON
  const rows = await ctx.db.all(`SELECT ${t === 'upload' ? 'name, type, size, created_at' : '*'} FROM ${t} ORDER BY rowid LIMIT ? OFFSET ?`, [limit, offset]);
  return Response.json({ cols, rows, done: rows.length < limit });
};
H.backup_file = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const r = await ctx.db.first('SELECT data FROM upload WHERE name = ?', [ctx.url.searchParams.get('name') || '']);
  if (!r) return new Response('Not found', { status: 404 });
  return new Response(new Uint8Array(r.data), { headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
};
H.backup_restore_file = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const q = ctx.url.searchParams;
  const name = q.get('name') || '';
  if (!name) throw new HttpErr(400, 'name');
  const buf = await ctx.request.arrayBuffer();
  await ctx.db.run(`INSERT OR ${q.get('mode') === 'replace' ? 'REPLACE' : 'IGNORE'} INTO upload (name, type, data, size, created_at) VALUES (?, ?, ?, ?, ?)`, [name, q.get('type') || '', buf, buf.byteLength, q.get('created_at') || isoNow()]);
  return Response.json({ ok: true });
};
H.backup_restore = async (ctx) => {
  loginRequired(ctx); permissionRequired(ctx, 'Admin');
  const b = await ctx.request.json();
  const t = b.table;
  if (!BACKUP_TABLES.includes(t)) throw new HttpErr(400, 'table');
  const cols = new Set(await tableCols(ctx.db, t));
  if (b.clear) await ctx.db.run(`DELETE FROM ${t}`);
  const stmts = [];
  for (const r of (b.rows || []).slice(0, 300)) {
    const keys = Object.keys(r).filter((k) => cols.has(k));
    if (!keys.length) continue;
    if (t === 'upload') continue; // files go through backup_restore_file
    const vals = keys.map((k) => r[k]);
    stmts.push([`INSERT OR ${b.mode === 'replace' ? 'REPLACE' : 'IGNORE'} INTO ${t} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, vals]);
  }
  for (let i = 0; i < stmts.length; i += 90) await ctx.db.batch(stmts.slice(i, i + 90));
  if (t === 'record') await fixDates(ctx.db);
  return Response.json({ ok: true, n: stmts.length });
};
