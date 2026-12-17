// Port of the data/aggregation helpers from the Flask app.py (same names, same rules).
import C from './config.json';

export const CFG = C;
export const CURRENCY_FIELDS = new Set(C.CURRENCY_FIELDS);
export const NUMERIC_FIELDS = new Set(C.NUMERIC_FIELDS);
export const MULTI_ENTRY_FIELDS = new Set(C.MULTI_ENTRY_FIELDS);
export const WIDE_TEXTAREA_FIELDS = new Set(C.WIDE_TEXTAREA_FIELDS);
export const ETHNICITY_GENDER_FIELDS = C.ETHNICITY_GENDER_FIELDS; // field -> [m, f]
export const HIDDEN_TABLE_FIELDS = Object.fromEntries(Object.entries(C.HIDDEN_TABLE_FIELDS).map(([k, v]) => [k, new Set(v)]));
export const PARTS = C.PARTS;
export const PART_SECTIONS = C.PART_SECTIONS;

export const CHECKBOX_FIELDS = new Set(C.CHECKBOX_FIELDS || []);
// part-specific field name (e.g. part2_field_occurrence_no) wins over the shared field_ label
export const fieldLabel = (labels, code, f) => labels[`${code}_field_${f}`] ?? labels[`field_${f}`] ?? f;
// checkbox fields are stored like ethnicity: "តុលាការ=5/2, អប់រំ=3/0" (name=total/female)
export const isPairField = (f) => isEth(f) || CHECKBOX_FIELDS.has(f);
// also accepts bare names ("តុលាការ, អប់រំ") saved before the people boxes existed
function choicePairs(v) {
  return String(v || '').split(',').map((x) => x.trim()).filter(Boolean).map((x) => (x.includes('=') ? parseEthGenderPairs(x)[0] : [x, 0, 0])).filter(Boolean);
}
export function mergeChoices(list) {
  const m = new Map();
  for (const v of list) for (const [n, t, f] of choicePairs(v)) { const e = m.get(n) || [0, 0]; e[0] += t; e[1] += f; m.set(n, e); }
  return [...m].map(([n, [t, f]]) => `${n}=${t}/${f}`).join(', ');
}
export function choiceCounts(v) {
  return Object.fromEntries(choicePairs(v).map(([n, t, f]) => [n, [t, f]]));
}
export const isEth = (f) => Object.prototype.hasOwnProperty.call(ETHNICITY_GENDER_FIELDS, f);

export function tableFields(partCode, fields) {
  const hidden = HIDDEN_TABLE_FIELDS[partCode] || new Set();
  const out = fields.filter((f) => !hidden.has(f));
  // tables read the address from small to large (ភូមិ → ឃុំ/សង្កាត់ → ស្រុក/ខណ្ឌ); the form keeps the cascade order
  const addr = ['district', 'commune', 'village'];
  const idx = addr.map((f) => out.indexOf(f));
  if (idx.every((i) => i >= 0)) { const slots = [...idx].sort((x, y) => x - y); ['village', 'commune', 'district'].forEach((f, k) => { out[slots[k]] = f; }); }
  return out;
}

export function partOr404(code) { return PARTS[code] || null; }
export function sectionOr404(code, key) { return (PART_SECTIONS[code] || []).find((s) => s.key === key) || null; }

/* ---------- formatting (template filters) ---------- */

export function shortGroupLabel(full) {
  const m = /^ផ្នែកទី[\d០-៩]+\s*\((.+)\)$/.exec(full || '');
  return m ? `(${m[1]})` : full ? `(${full})` : '';
}

const fmtInt = (n) => Math.round(n).toLocaleString('en-US');

export function formatKhr(value) {
  if (value === null || value === undefined || String(value).trim() === '') return '';
  const s = String(value).replace(/,/g, '').trim();
  const num = Number(s);
  if (s === '' || !Number.isFinite(num)) return value;
  return `${fmtInt(num)} ៛`;
}

export function parseNameCountPairs(text) {
  const pairs = [];
  if (!text) return pairs;
  for (const chunk of String(text).split(',')) {
    const parts = chunk.split('=');
    if (parts.length === 2) {
      const name = parts[0].trim();
      const t = parts[1].trim();
      if (!/^[+-]?\d+$/.test(t)) continue;
      if (name) pairs.push([name, parseInt(t, 10)]);
    }
  }
  return pairs;
}

export function parseEthGenderPairs(text) {
  const out = [];
  if (!text) return out;
  for (const chunk of String(text).split(',')) {
    const parts = chunk.split('=');
    if (parts.length !== 2) continue;
    const name = parts[0].trim();
    const mf = parts[1].split('/');
    if (!name || mf.length !== 2) continue;
    const a = mf[0].trim(), b = mf[1].trim();
    if (!/^[+-]?\d+$/.test(a) || !/^[+-]?\d+$/.test(b)) continue;
    out.push([name, parseInt(a, 10), parseInt(b, 10)]);
  }
  return out;
}

export function genderDisplay(value) {
  if (!value) return value;
  const t = parseEthGenderPairs(value);
  if (!t.length) return value;
  return t.map(([n, m, f]) => (f ? `${n}=${m}(${f})` : m ? `${n}=${m}` : n)).join(', ');
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&#34;', "'": '&#39;' }[c]));

export function locTagsHtml(value) {
  if (value === null || value === undefined || value === '' || ['', 'គ្មាន', '0'].includes(String(value).trim())) {
    return '<span class="cell-none">គ្មាន</span>';
  }
  const parts = String(value).split(/\n|,\s*(?![^()]*\))/).map((p) => p.trim()).filter(Boolean);
  return parts.map((p) => `<span class="tag-chip">${esc(p)}</span>`).join('');
}

export function ethChipsHtml(value) {
  if (!value) return '';
  const t = parseEthGenderPairs(value);
  if (!t.length) return esc(value);
  const merged = new Map();
  for (const [n, m, f] of t) {
    const x = merged.get(n) || [0, 0];
    x[0] += m; x[1] += f;
    merged.set(n, x);
  }
  return [...merged.entries()].sort((a, b) => b[1][0] - a[1][0])
    .map(([n, [m, f]]) => `<span class="tag-chip">${esc(n)}${m || f ? ` <b>${m}</b>` : ''}${f ? `<small>(${f})</small>` : ''}</span>`).join('');
}

export function ethDistinct(value) {
  if (!value) return 0;
  return new Set(parseEthGenderPairs(value).map((t) => t[0])).size;
}

export function formatMb(bytes) {
  const mb = (bytes || 0) / (1024 * 1024);
  return mb < 100 ? `${mb.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB` : `${fmtInt(mb)} MB`;
}

/* ---------- numbers ---------- */

const isDigitsSigned = (s) => /^-*\d+$/.test(s) && /\d/.test(s); // python: s.lstrip('-').isdigit()

export function fieldNumericValue(raw, field) {
  if (MULTI_ENTRY_FIELDS.has(field)) return parseNameCountPairs(raw).reduce((s, [, c]) => s + c, 0);
  const s = String(raw === null || raw === undefined ? 'None' : raw).trim();
  if (isDigitsSigned(s)) return parseInt(s.replace(/^-+/, (m) => (m.length % 2 ? '-' : '')), 10);
  if (s.includes(',')) {
    const parts = s.split(',').map((p) => p.trim());
    if (parts.length && parts.filter(Boolean).every((p) => isDigitsSigned(p))) {
      return parts.filter(Boolean).reduce((a, p) => a + parseInt(p, 10), 0);
    }
  }
  return 0;
}

export const KH_DIGITS = '០១២៣៤៥៦៧៨៩';
export const khNum = (n) => String(n).replace(/[0-9]/g, (d) => KH_DIGITS[+d]);

export function countReportItems(text) {
  if (!text) return 0;
  return String(text).split('\n').map((l) => l.trim()).filter((l) => l && !['គ្មាន', '-', '—'].includes(l)).length;
}

const has = (row, k) => row && Object.prototype.hasOwnProperty.call(row, k);

export function suppressedCount(row) {
  const val = has(row, 'suppressed_count') ? row.suppressed_count : null;
  if (val !== null && val !== undefined && val !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return Math.trunc(n);
  }
  return Math.trunc(fieldNumericValue(row.total_locations, 'total_locations'));
}

export function reportCount(row, countField, textField) {
  const o = has(row, countField) ? row[countField] : null;
  if (o !== null && o !== undefined && o !== '') {
    const t = String(o).trim();
    if (/^[+-]?\d+$/.test(t)) return parseInt(t, 10);
  }
  if (!textField || !has(row, textField)) return 0;
  return countReportItems(row[textField]);
}

export function part4Summary(rows4) {
  const rc = (r, a, b) => reportCount(r, a, b);
  return {
    voluntary_total: rows4.reduce((s, r) => s + rc(r, 'voluntary_count', 'loc_voluntary'), 0),
    voluntary_provinces: rows4.filter((r) => rc(r, 'voluntary_count', 'loc_voluntary') > 0).length,
    suppressed_total: rows4.reduce((s, r) => s + suppressedCount(r), 0),
    suppressed_provinces: rows4.filter((r) => suppressedCount(r) > 0).length,
    court_total: rows4.reduce((s, r) => s + rc(r, 'court_count', 'action_court'), 0),
    no_court_total: rows4.reduce((s, r) => s + rc(r, 'no_court_count', 'action_no_court'), 0),
    investigating_total: rows4.reduce((s, r) => s + rc(r, 'investigating_count', null), 0)
  };
}

/* ---------- dates & filters ---------- */

export const dateSortableSql = (col = 'record_date') => `(substr(${col},7,4) || '-' || substr(${col},4,2) || '-' || substr(${col},1,2))`;

// "5.12.2026", "05/12/2026", "៥-១២-២០២៦" -> "05-12-2026" (the one format the filters and reports read)
export const DATE_FIELDS = ['record_date', 'period_from', 'period_to'];
export function normDate(s) {
  const t = String(s ?? '').trim().replace(/[០-៩]/g, (d) => '០១២៣៤៥៦៧៨៩'.indexOf(d));
  const m = /^(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{4})$/.exec(t);
  return m ? `${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}-${m[3]}` : String(s ?? '').trim();
}
export function dateToSortable(dmy) {
  const p = normDate(dmy).split('-');
  if (p.length !== 3) return null;
  return `${p[2]}-${p[1]}-${p[0]}`;
}

const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const dmy = (y, m, d) => `${pad(d)}-${pad(m)}-${y}`;

export function nowKH() { return new Date(Date.now() + 7 * 3600000); } // Cambodia time, read with getUTC*

export function periodDateRange(period, yearOverride = '') {
  const t = nowKH();
  let y = t.getUTCFullYear(), m = t.getUTCMonth() + 1;
  if (yearOverride && /^\s*[+-]?\d+\s*$/.test(yearOverride)) y = parseInt(yearOverride, 10);
  let s, e;
  if (period === 'last_month') {
    m -= 1; if (m === 0) { m = 12; y -= 1; }
    s = [y, m, 1]; e = [y, m, lastDay(y, m)];
  } else if (period === 'this_month') {
    s = [y, m, 1]; e = [y, m, lastDay(y, m)];
  } else if (period === 'quarter') {
    const qs = Math.floor((m - 1) / 3) * 3 + 1, qe = qs + 2;
    s = [y, qs, 1]; e = [y, qe, lastDay(y, qe)];
  } else if (period === 'half_year') {
    const hs = m <= 6 ? 1 : 7, he = m <= 6 ? 6 : 12;
    s = [y, hs, 1]; e = [y, he, lastDay(y, he)];
  } else if (period === 'year') {
    s = [y, 1, 1]; e = [y, 12, 31];
  } else return ['', ''];
  return [dmy(...s), dmy(...e)];
}

export function yearOptions() {
  const y = nowKH().getUTCFullYear();
  const out = [];
  for (let i = 2026; i < y + 3; i++) out.push(i);
  return out;
}

export function whereForFilters(partCode, sectionKey, fields, q, dateFrom, dateTo) {
  const cond = ['part = ?', 'section = ?'];
  const params = [partCode, sectionKey];
  if (q) {
    cond.push(`(${fields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
    for (const _ of fields) params.push(`%${q}%`);
  }
  if (fields.includes('record_date')) {
    if (dateFrom) { const s = dateToSortable(dateFrom); if (s) { cond.push(`${dateSortableSql()} >= ?`); params.push(s); } }
    if (dateTo) { const s = dateToSortable(dateTo); if (s) { cond.push(`${dateSortableSql()} <= ?`); params.push(s); } }
  }
  return [cond.join(' AND '), params];
}

export async function queryRows(db, partCode, sectionKey, fields, q, dateFrom = '', dateTo = '', province = '') {
  const cond = ['part = ?', 'section = ?'];
  const params = [partCode, sectionKey];
  if (q) {
    cond.push(`(${fields.map((f) => `${f} LIKE ?`).join(' OR ')})`);
    for (const _ of fields) params.push(`%${q}%`);
  }
  if (province) { cond.push('province = ?'); params.push(province); }
  if (fields.includes('record_date')) {
    if (dateFrom) { const s = dateToSortable(dateFrom); if (s) { cond.push(`${dateSortableSql()} >= ?`); params.push(s); } }
    if (dateTo) { const s = dateToSortable(dateTo); if (s) { cond.push(`${dateSortableSql()} <= ?`); params.push(s); } }
  }
  return db.all(`SELECT * FROM record WHERE ${cond.join(' AND ')} ORDER BY ${dateSortableSql()} ASC, id ASC`, params);
}

/* ---------- group / header plans ---------- */

export function fieldToGroupKeyMap(partCode, section) {
  const map = {};
  for (const g of section.groups || []) {
    const gk = `${partCode}_${g.key}_name`;
    for (const f of g.fields || []) map[f] = gk;
    for (const sub of g.subgroups || []) for (const f of sub.fields) map[f] = `${partCode}_${g.key}_${sub.key}_name`;
  }
  return map;
}

export function buildGroupHeaderPlan(partCode, section, fields) {
  fields = fields || section.fields;
  const map = fieldToGroupKeyMap(partCode, section);
  const plan = [];
  let i = 0;
  while (i < fields.length) {
    const key = map[fields[i]] ?? null;
    let span = 1, j = i + 1;
    while (j < fields.length && (map[fields[j]] ?? null) === key) { span++; j++; }
    plan.push([key, span]);
    i = j;
  }
  return plan;
}

export function buildGroupHeaderRows(partCode, section, fields) {
  const groups = section.groups || [];
  if (!groups.some((g) => (g.subgroups || []).length)) return null;
  const fmap = {};
  for (const g of groups) {
    const gk = `${partCode}_${g.key}_name`;
    for (const f of g.fields || []) fmap[f] = [gk, null];
    for (const sub of g.subgroups || []) for (const f of sub.fields) fmap[f] = [gk, `${partCode}_${g.key}_${sub.key}_name`];
  }
  const hasSubs = new Set(groups.filter((g) => (g.subgroups || []).length).map((g) => `${partCode}_${g.key}_name`));
  const top = [], second = [];
  const gOf = (f) => (fmap[f] || [null, null])[0];
  let i = 0;
  while (i < fields.length) {
    const gk = gOf(fields[i]);
    let j = i;
    while (j < fields.length && gOf(fields[j]) === gk) j++;
    if (hasSubs.has(gk)) {
      top.push([gk, j - i, 1]);
      let k = i;
      while (k < j) {
        const sk = fmap[fields[k]][1];
        let m = k;
        while (m < j && fmap[fields[m]][1] === sk) m++;
        second.push([sk, m - k]);
        k = m;
      }
    } else top.push([gk, j - i, 2]);
    i = j;
  }
  return { top, second };
}

export function buildMobileGroups(partCode, section, fields) {
  const fmap = {};
  for (const g of section.groups || []) {
    const gk = `${partCode}_${g.key}_name`;
    for (const f of g.fields || []) fmap[f] = [gk];
    for (const sub of g.subgroups || []) for (const f of sub.fields) fmap[f] = [gk, `${partCode}_${g.key}_${sub.key}_name`];
  }
  const out = [];
  for (const f of fields) {
    const keys = fmap[f] || [];
    const last = out[out.length - 1];
    if (last && last.label_keys.join('|') === keys.join('|')) last.fields.push(f);
    else out.push({ label_keys: [...keys], fields: [f] });
  }
  return out;
}

export function groupStatsIntoColumns(code, list) {
  const layout = C.DASHBOARD_STAT_COLUMNS[code];
  if (!layout) return list.map((s) => [s]);
  const by = Object.fromEntries(list.map((s) => [s.field, s]));
  return layout.map((col) => col.filter((f) => by[f]).map((f) => by[f])).filter((c) => c.length);
}

/* ---------- summaries ---------- */

export function peopleTrioSummaryText(labels, people, nationality, ethRaw) {
  const clean = (v) => (v === null || v === undefined || v === '' ? '-' : String(v).trim());
  const male = labels.ui_gender_male ?? 'ប';
  const female = labels.ui_gender_female ?? 'ស';
  const t = parseEthGenderPairs(ethRaw);
  const names = [...new Set(t.map((x) => x[0]))].sort(pyCompare).join(',') || '-';
  const m = t.reduce((s, x) => s + x[1], 0), f = t.reduce((s, x) => s + x[2], 0);
  return `មនុស្ស=${clean(people)}, សញ្ជាតិ=${clean(nationality)}, ជនជាតិ=${names}, ចំនួន(${male}=${m} /${female}=${f})`;
}

// Python sorts str by code point; JS default sort compares UTF-16 units (same for Khmer/BMP).
export function pyCompare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }

export function formatReportPeriod(pf, pt) {
  const split = (p) => { const x = (p || '').split(/\s+/).filter(Boolean); return x.length === 2 ? x : [p || '', '']; };
  const [m1, y1] = split(pf), [m2, y2] = split(pt);
  if (!m1 && !m2) return '';
  if (m1 && m2) return y1 === y2 && y1 ? `${m1}-${m2}(${y1})` : `${m1} ${y1} - ${m2} ${y2}`;
  return m1 || m2;
}

export async function buildSummary(db, labels, partCode, sectionKey, fields, q, dateFrom, dateTo) {
  const summaryFields = fields.filter((f) => !['record_date', 'province', 'period_from', 'period_to'].includes(f));
  const numericFields = summaryFields.filter((f) => NUMERIC_FIELDS.has(f));
  const textFields = summaryFields.filter((f) => !NUMERIC_FIELDS.has(f));
  const [where, params] = whereForFilters(partCode, sectionKey, fields, q, dateFrom, dateTo);
  const cols = ['province', ...summaryFields];
  if (partCode === 'part4') cols.push('period_from', 'period_to');
  const raw = await db.all(`SELECT ${[...new Set(cols)].join(', ')} FROM record WHERE ${where}`, params);
  const trioDefs = (C.PEOPLE_TRIO_DEFINITIONS[partCode] || []).filter((t) => fields.includes(t.people));
  const incident = C.PART2_INCIDENT_FIELDS;
  const byProv = new Map();
  for (const r of raw) {
    const p = r.province;
    let e = byProv.get(p);
    if (!e) {
      e = { province: p, record_count: 0, sums: Object.fromEntries(numericFields.map((f) => [f, 0])), texts: Object.fromEntries(textFields.map((f) => [f, []])) };
      byProv.set(p, e);
    }
    e.record_count++;
    if (incident.every((f) => summaryFields.includes(f))) {
      const vals = incident.map((f) => (r[f] || '').trim());
      if (vals.some(Boolean)) (e.incidents = e.incidents || []).push(vals);
    }
    for (const f of numericFields) e.sums[f] += fieldNumericValue(r[f], f);
    for (const f of textFields) { const v = (r[f] || '').trim(); if (v) e.texts[f].push(v); }
  }
  const rows = [];
  const trio = {};
  const keys = [...byProv.keys()].sort((a, b) => pyCompareNullable(a, b));
  for (const p of keys) {
    const e = byProv.get(p);
    const row = { province: e.province, record_count: e.record_count, incidents: e.incidents || [] };
    for (const f of numericFields) row[`sum_${f}`] = e.sums[f];
    for (const f of textFields) row[`text_${f}`] = CHECKBOX_FIELDS.has(f) ? mergeChoices(e.texts[f]) : e.texts[f].join(', ');
    rows.push(row);
    for (const t of trioDefs) {
      const ps = e.sums[t.people] ?? 0;
      const nat = [...new Set(e.texts[t.nationality] || [])].sort(pyCompare).join(', ') || '-';
      const eth = (e.texts[t.ethnicity] || []).join(', ');
      (trio[p] = trio[p] || {})[t.people] = peopleTrioSummaryText(labels, ps, nat, eth);
    }
  }
  const totalCount = rows.reduce((s, r) => s + r.record_count, 0);
  const grand = Object.fromEntries(numericFields.map((f) => [f, rows.reduce((s, r) => s + r[`sum_${f}`], 0)]));
  for (const f of textFields) if (CHECKBOX_FIELDS.has(f)) grand[f] = mergeChoices(rows.map((r) => r[`text_${f}`]));
  if (partCode === 'part4' && fields.includes('period_from') && fields.includes('period_to')) {
    const per = new Map();
    for (const r of raw) if (!per.has(r.province)) per.set(r.province, [r.period_from || '', r.period_to || '']);
    for (const row of rows) { const [pf, pt] = per.get(row.province) || ['', '']; row.report_period = formatReportPeriod(pf, pt); }
  }
  return { trio_summaries: trio, summary_fields: summaryFields, numeric_fields: numericFields, text_fields: textFields, summary_rows: rows, total_count: totalCount, grand_total: grand };
}

function pyCompareNullable(a, b) {
  // sorted() on province keys; None never appears in practice but keep it first.
  if (a === null || a === undefined) return b === null || b === undefined ? 0 : -1;
  if (b === null || b === undefined) return 1;
  return pyCompare(a, b);
}

export async function categoryBreakdown(db, partCode, sectionKey, fields, q, dateFrom, dateTo, province = '') {
  const plain = fields.filter((f) => MULTI_ENTRY_FIELDS.has(f));
  const gender = fields.filter((f) => isPairField(f));
  const all = [...plain, ...gender];
  if (!all.length) return [{}, {}];
  let [where, params] = whereForFilters(partCode, sectionKey, fields, q, dateFrom, dateTo);
  if (province) { where += ' AND province = ?'; params = [...params, province]; }
  const rows = await db.all(`SELECT ${all.join(', ')} FROM record WHERE ${where}`, params);
  const breakdown = {};
  for (const f of plain) {
    const tot = new Map();
    for (const r of rows) for (const [n, c] of parseNameCountPairs(r[f])) tot.set(n, (tot.get(n) || 0) + c);
    if (tot.size) breakdown[f] = Object.fromEntries([...tot].map(([n, c]) => [n, { total: c, f_total: 0, display: String(c) }]));
  }
  for (const f of gender) {
    const sums = new Map();
    for (const r of rows) for (const [n, m, fc] of parseEthGenderPairs(r[f])) {
      const e = sums.get(n) || { m: 0, f: 0 };
      e.m += m; e.f += fc; sums.set(n, e);
    }
    if (sums.size) breakdown[f] = Object.fromEntries([...sums].map(([n, v]) => [n, { total: v.m, f_total: v.f, display: v.f ? `${v.m}(${v.f})` : String(v.m) }]));
  }
  const section = sectionOr404(partCode, sectionKey);
  const map = section ? fieldToGroupKeyMap(partCode, section) : {};
  const groupKeys = Object.fromEntries(Object.keys(breakdown).map((f) => [f, map[f] ?? null]));
  return [breakdown, groupKeys];
}

export function fieldsVersion(fields) {
  // Python used md5(...)[:8]; any stable short hash works (it only keys localStorage).
  let h = 0x811c9dc5;
  for (const ch of fields.join(',')) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}
