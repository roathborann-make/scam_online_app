// Part 2 (បង្ក្រាប): nationality × action detail, and the three report formats
//   ① by date (daily_report)   ② by month / year (boss)   ③ annex by nationality
// Each record keeps p2_detail = "ចិន=41/2@បន្តនីតិវិធី, ខ្មែរ=11/8@តុលាការ" (name=total/female@action).
// ethnicity, p2_action, people_count and nationality are derived from it when it is filled.
// Older records without p2_detail count their ethnicity with the action «មិនបានបញ្ជាក់».

export const UNSET = 'មិនបានបញ្ជាក់';
export const MONTHS_KH = ['មករា', 'កុម្ភៈ', 'មីនា', 'មេសា', 'ឧសភា', 'មិថុនា', 'កក្កដា', 'សីហា', 'កញ្ញា', 'តុលា', 'វិច្ឆិកា', 'ធ្នូ'];
const KH = '០១២៣៤៥៦៧៨៩';
const toInt = (v) => { const n = parseInt(String(v ?? '').replace(/[០-៩]/g, (d) => KH.indexOf(d)).replace(/[^\d-]/g, ''), 10); return Number.isFinite(n) && n > 0 ? n : 0; };
const clean = (s) => String(s || '').replace(/[=,/@]/g, ' ').trim();

export function parseDetail(text) {
  const out = [];
  for (const chunk of String(text || '').split(',')) {
    const m = /^\s*(.*?)=(\d+)\/(\d+)(?:@(.*))?\s*$/.exec(chunk);
    if (m && (m[1].trim() || (m[4] || '').trim())) out.push({ nat: m[1].trim(), t: +m[2], f: +m[3], act: (m[4] || '').trim() });
  }
  return out;
}
export const formatDetail = (lines) => lines.filter((l) => (l.nat && (l.t || l.f)) || (!l.nat && l.act)).map((l) => `${clean(l.nat)}=${l.t}/${l.f}@${clean(l.act)}`).join(', ');

function pairs(text) { // "name=t/f, ..." (ethnicity / action format)
  const out = [];
  for (const chunk of String(text || '').split(',')) {
    const m = /^\s*(.+?)=(\d+)\/(\d+)\s*$/.exec(chunk);
    if (m) out.push([m[1].trim(), +m[2], +m[3]]);
  }
  return out;
}
const mergeTo = (lines, key) => {
  const m = new Map();
  for (const l of lines) { if (!l[key]) continue; const e = m.get(l[key]) || [0, 0]; e[0] += l.t; e[1] += l.f; m.set(l[key], e); }
  return [...m].map(([n, [t, f]]) => `${n}=${t}/${f}`).join(', ');
};

// Called on save (form and Excel import): fills the summary fields from p2_detail.
export function derivePart2(values) {
  if (!('p2_detail' in values)) return values;
  const lines = parseDetail(values.p2_detail);
  values.p2_detail = formatDetail(lines);
  if (!lines.length) return values;
  if (lines.some((l) => l.nat)) values.ethnicity = mergeTo(lines, 'nat');
  if (lines.some((l) => l.act)) values.p2_action = mergeTo(lines, 'act');
  if (lines.some((l) => l.nat)) values.people_count = String(lines.reduce((s, l) => s + l.t, 0));
  values.nationality = String(new Set(lines.filter((l) => l.nat).map((l) => l.nat)).size);
  return values;
}

// The nationality × action lines of one record (falls back to its ethnicity for older records).
export function linesOf(r) {
  const d = parseDetail(r.p2_detail);
  if (d.length) return d.map((l) => ({ ...l, act: l.act || UNSET }));
  return pairs(r.ethnicity).map(([nat, t, f]) => ({ nat, t, f, act: UNSET }));
}
export const placesOf = (r) => { const s = String(r.occurrence_no ?? '').trim(); if (!s) return 0; const n = toInt(s.split(/[,\s]/)[0]); return n || 1; };

// dd-mm-yyyy -> [y, m, d]
export const ymd = (s) => { const m = /^(\d{1,2})\s*[-./]\s*(\d{1,2})\s*[-./]\s*(\d{4})$/.exec(String(s || '').trim()); return m ? [+m[3], +m[2], +m[1]] : null; };
const sortKey = (r) => { const d = ymd(r.record_date); return d ? d[0] * 10000 + d[1] * 100 + d[2] : 0; };

const orderBy = (map, base = []) => { // keys of a Map(name -> total) by total, base order first for ties
  return [...map.keys()].sort((a, b) => (map.get(b) - map.get(a)) || (base.indexOf(a) - base.indexOf(b)) || a.localeCompare(b));
};
function actionsList(base, seen) {
  const out = [...base];
  for (const a of seen) if (!out.includes(a) && a !== UNSET) out.push(a);
  if (seen.has(UNSET)) out.push(UNSET);
  return out;
}

/* ---------- ① by date ---------- */
export function dailyReport(records, actOptions) {
  const recs = [...records].sort((a, b) => sortKey(a) - sortKey(b) || a.id - b.id);
  const natTot = new Map(), seenAct = new Set();
  const rows = recs.map((r) => {
    const lines = linesOf(r);
    const nat = {};
    for (const l of lines) {
      seenAct.add(l.act);
      if (!l.nat) continue;
      const e = nat[l.nat] || (nat[l.nat] = [0, 0]); e[0] += l.t; e[1] += l.f;
      natTot.set(l.nat, (natTot.get(l.nat) || 0) + l.t);
    }
    return { r, lines, nat, acts: [...new Set(lines.map((l) => l.act))], places: placesOf(r), t: lines.reduce((s, l) => s + l.t, 0), f: lines.reduce((s, l) => s + l.f, 0) };
  });
  // ល.រ: one number per province, in order of first appearance
  const no = new Map();
  for (const x of rows) if (!no.has(x.r.province)) no.set(x.r.province, no.size + 1);
  rows.sort((a, b) => no.get(a.r.province) - no.get(b.r.province) || sortKey(a.r) - sortKey(b.r));
  let last = null;
  for (const x of rows) { x.no = x.r.province !== last ? no.get(x.r.province) : ''; last = x.r.province; }
  for (let i = 0; i < rows.length; i++) if (rows[i].no !== '') { let k = i + 1; while (k < rows.length && rows[k].no === '') k++; rows[i].span = k - i; }
  const nats = orderBy(natTot);
  const acts = actionsList(actOptions, seenAct);
  const cross = Object.fromEntries(acts.map((a) => [a, { t: 0, f: 0, nat: Object.fromEntries(nats.map((n) => [n, [0, 0]])) }]));
  for (const x of rows) for (const l of x.lines) { const c = cross[l.act]; if (!l.nat) continue; c.t += l.t; c.f += l.f; c.nat[l.nat][0] += l.t; c.nat[l.nat][1] += l.f; }
  const total = { places: 0, t: 0, f: 0, nat: Object.fromEntries(nats.map((n) => [n, [0, 0]])) };
  for (const x of rows) { total.places += x.places; total.t += x.t; total.f += x.f; for (const n of nats) if (x.nat[n]) { total.nat[n][0] += x.nat[n][0]; total.nat[n][1] += x.nat[n][1]; } }
  const groups = [];
  for (const x of rows) { if (x.no !== '' || !groups.length) groups.push({ no: x.no, province: x.r.province, rows: [] }); groups[groups.length - 1].rows.push(x); }
  for (const x of rows) x.natList = nats.filter((n) => x.nat[n] && x.nat[n][0]).map((n) => ({ n, t: x.nat[n][0], f: x.nat[n][1] }));
  for (const a of acts) cross[a].natText = nats.filter((n) => cross[a].nat[n][0]).map((n) => `${n} ${cross[a].nat[n][0]}${cross[a].nat[n][1] ? `(${cross[a].nat[n][1]})` : ''}`).join(' · ');
  return { rows, nats, acts, cross, total, groups };
}

/* ---------- ② by month / year ---------- */
// history: { "2025": { places, nat: { ចិន: { អន្តោប្រវេសន៍: 12, ... } }, prov: { ភ្នំពេញ: 49 } } }
export function monthlyReport(records, year, history, actOptions, provinceOrder) {
  const periods = [];
  for (const y of Object.keys(history || {}).filter((y) => +y < year).sort()) periods.push({ key: `y${y}`, label: y, year: y, manual: true });
  const now = new Date(Date.now() + 7 * 3600e3);
  const lastM = year === now.getUTCFullYear() ? now.getUTCMonth() + 1 : 12;
  for (let m = 1; m <= lastM; m++) periods.push({ key: `m${m}`, label: MONTHS_KH[m - 1], year: m === 1 ? String(year) : '', month: m });
  const cell = () => ({ places: 0, t: 0, nat: {}, act: {} });
  const by = Object.fromEntries(periods.map((p) => [p.key, cell()]));
  const prov = {}, natTot = new Map(), seenAct = new Set();
  const add = (c, nat, act, t) => { if (!nat) { seenAct.add(act); if (!c.act[act]) c.act[act] = { t: 0, nat: {} }; return; } c.t += t; c.nat[nat] = (c.nat[nat] || 0) + t; const a = c.act[act] || (c.act[act] = { t: 0, nat: {} }); a.t += t; a.nat[nat] = (a.nat[nat] || 0) + t; natTot.set(nat, (natTot.get(nat) || 0) + t); seenAct.add(act); };
  for (const p of periods.filter((x) => x.manual)) {
    const h = history[p.year] || {};
    by[p.key].places = toInt(h.places);
    for (const [nat, acts] of Object.entries(h.nat || {})) for (const [act, t] of Object.entries(acts || {})) if (toInt(t)) add(by[p.key], nat, act, toInt(t));
    for (const [pv, n] of Object.entries(h.prov || {})) if (toInt(n)) (prov[pv] || (prov[pv] = {}))[p.key] = toInt(n);
  }
  for (const r of records) {
    const d = ymd(r.record_date);
    if (!d || d[0] !== year) continue;
    const c = by[`m${d[1]}`];
    if (!c) continue;
    const pl = placesOf(r);
    c.places += pl;
    const pv = prov[r.province] || (prov[r.province] = {});
    pv[`m${d[1]}`] = (pv[`m${d[1]}`] || 0) + pl;
    for (const l of linesOf(r)) add(c, l.nat, l.act, l.t);
  }
  const nats = orderBy(natTot);
  const acts = actionsList(actOptions, seenAct).filter((a) => a !== UNSET || seenAct.has(UNSET));
  // province table: only periods that have any value
  const provPeriods = periods.filter((p) => Object.values(prov).some((v) => v[p.key]));
  const provRows = Object.keys(prov).filter((pv) => provPeriods.some((p) => prov[pv][p.key]))
    .map((pv) => ({ name: pv, vals: provPeriods.map((p) => prov[pv][p.key] || 0) }))
    .map((x) => ({ ...x, total: x.vals.reduce((a, b) => a + b, 0) }))
    .sort((a, b) => b.total - a.total || provinceOrder.indexOf(a.name) - provinceOrder.indexOf(b.name));
  const provTotals = provPeriods.map((_, i) => provRows.reduce((t, r) => t + r.vals[i], 0));
  // phone view: one list per action ('' = all), bars scaled to the largest month
  const view = (pick) => { const list = periods.map((p) => { const c = pick(by[p.key]) || { t: 0, nat: {} }; return { label: p.manual ? `${p.year} ✎` : p.label, t: c.t, top: Object.entries(c.nat || {}).filter(([, v]) => v).sort((x, y) => y[1] - x[1]).slice(0, 3).map(([n, v]) => ({ n, v })) }; }); const mx = Math.max(1, ...list.map((x) => x.t)); list.forEach((x) => { x.pct = Math.round((100 * x.t) / mx); }); return list; };
  const views = [{ name: 'ទាំងអស់', list: view((c) => c) }, ...acts.map((a) => ({ name: a, list: view((c) => c.act[a]) }))];
  const pmax = Math.max(1, ...provRows.map((r) => r.total));
  provRows.forEach((r) => { r.pct = Math.round((100 * r.total) / pmax); });
  return { periods, by, nats, acts, provPeriods, provRows, provTotals, provTotal: provTotals.reduce((a, b) => a + b, 0), views, totalT: periods.reduce((s, p) => s + by[p.key].t, 0), totalPlaces: periods.reduce((s, p) => s + by[p.key].places, 0), natCount: nats.length };
}

/* ---------- ③ annex by nationality ---------- */
export function annexReport(records, actOptions) {
  const months = new Map(); // "yyyy-mm" -> { places, nat: { n: { act: t } } }
  const tot = {}, natTot = new Map(), seenAct = new Set();
  for (const r of [...records].sort((a, b) => sortKey(a) - sortKey(b))) {
    const d = ymd(r.record_date);
    if (!d) continue;
    const key = `${d[0]}-${String(d[1]).padStart(2, '0')}`;
    const m = months.get(key) || { key, label: `ខែ${MONTHS_KH[d[1] - 1]} ${d[0]}`, places: 0, nat: {} };
    months.set(key, m);
    m.places += placesOf(r);
    for (const l of linesOf(r)) {
      if (!l.nat) { seenAct.add(l.act); continue; }
      const a = (m.nat[l.nat] || (m.nat[l.nat] = {})); a[l.act] = (a[l.act] || 0) + l.t;
      const b = (tot[l.nat] || (tot[l.nat] = {})); b[l.act] = (b[l.act] || 0) + l.t;
      natTot.set(l.nat, (natTot.get(l.nat) || 0) + l.t); seenAct.add(l.act);
    }
  }
  const nats = orderBy(natTot);
  const acts = actionsList(actOptions, seenAct).filter((a) => a !== UNSET || seenAct.has(UNSET));
  const table = (src) => {
    const rows = nats.filter((n) => src[n]).map((n) => { const v = acts.map((a) => src[n][a] || 0); return { nat: n, vals: v, total: v.reduce((x, y) => x + y, 0) }; });
    const sums = acts.map((_, i) => rows.reduce((s, r) => s + r.vals[i], 0));
    const counts = acts.map((_, i) => rows.filter((r) => r.vals[i] > 0).length);
    return { rows, sums, counts, total: sums.reduce((a, b) => a + b, 0), natCount: rows.filter((r) => r.total > 0).length };
  };
  const monthList = [...months.values()].sort((a, b) => a.key.localeCompare(b.key)).map((m) => { const t = table(m.nat); return { ...m, table: t, byNat: Object.fromEntries(t.rows.map((r) => [r.nat, r])) }; });
  return { acts, nats, total: table(tot), months: monthList, places: monthList.reduce((s, m) => s + m.places, 0) };
}
