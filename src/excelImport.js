// Port of excel_import.parse_workbook (Parts 1-3 Excel import).
import { readXlsx } from './xlsx.js';

export const IMPORT_PARTS = ['part1', 'part2', 'part3'];
const KEY_ROW = 4, FIRST_DATA_ROW = 5;
const toEn = (s) => s.replace(/[០-៩]/g, (d) => String('០១២៣៤៥៦៧៨៩'.indexOf(d)));

function kind(f, numeric, currency, eth, multi) {
  if (f === 'record_date') return 'date';
  if (Object.prototype.hasOwnProperty.call(eth, f)) return 'eth';
  if (multi.has(f)) return 'multi';
  if (currency.has(f)) return 'money';
  if (numeric.has(f)) return 'num';
  return 'text';
}

function toText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  return String(v).trim();
}

const pad = (n) => String(n).padStart(2, '0');
function validDate(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function normDate(v) {
  if (typeof v === 'number' && v > 20000 && v < 80000) { // Excel serial date
    const dt = new Date(Math.round((v - 25569) * 86400000));
    return `${pad(dt.getUTCDate())}-${pad(dt.getUTCMonth() + 1)}-${dt.getUTCFullYear()}`;
  }
  const s = toEn(toText(v));
  const m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (!m) return null;
  const [d, mo, y] = [+m[1], +m[2], +m[3]];
  if (!validDate(y, mo, d)) return null;
  return `${pad(d)}-${pad(mo)}-${y}`;
}

function normNumber(v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'number') {
    if (v < 0 || !Number.isInteger(v)) return null;
    return String(v);
  }
  let s = toEn(toText(v));
  s = s.replace(/[\s,.៛]|រៀល|នាក់/g, '');
  if (s === '') return '';
  return /^\d+$/.test(s) ? s : null;
}

function normPairs(v, withGender) {
  const s = toEn(toText(v)).replace(/،/g, ',').replace(/、/g, ',');
  if (!s) return ['', true];
  const out = [];
  for (let chunk of s.split(/[,\n;]/)) {
    chunk = chunk.trim();
    if (!chunk) continue;
    const m = /^(.+?)\s*=\s*(\d+)\s*(?:[/(]\s*(\d+)\s*\)?)?$/.exec(chunk);
    if (!m) return [s, false];
    const name = m[1].trim(), a = m[2], b = m[3] || '0';
    out.push(withGender ? `${name}=${a}/${b}` : `${name}=${a}`);
  }
  return [out.join(', '), true];
}

export async function parseWorkbook(buf, partSections, labels, provinces, numeric, currency, eth, multi, existingKeys) {
  let sheets;
  try { sheets = await readXlsx(buf); } catch (e) {
    throw new Error('មិនអាចបើកឯកសារនេះបានទេ - សូមប្រើឯកសារ .xlsx ពីគំរូ «⬇ គំរូ Excel»។');
  }
  const result = {};
  for (const ws of sheets) {
    if (ws.state !== 'visible' || ws.maxRow < KEY_ROW) continue;
    const keys = [];
    for (let c = 1; c <= ws.maxCol; c++) keys.push(toText(ws.cells.get(`${KEY_ROW},${c}`)));
    const keyset = new Set(keys.filter(Boolean));
    if (!keyset.has('province')) continue;
    let best = null, bestOverlap = 0;
    for (const pc of IMPORT_PARTS) {
      const overlap = partSections[pc][0].fields.filter((f) => keyset.has(f)).length;
      if (overlap > bestOverlap) { best = pc; bestOverlap = overlap; }
    }
    if (!best || result[best]) continue;
    const fields = partSections[best][0].fields;
    const colOf = {};
    keys.forEach((k, i) => { if (fields.includes(k)) colOf[k] = i + 1; });
    const rows = [], seen = new Set();
    for (let r = FIRST_DATA_ROW; r <= ws.maxRow; r++) {
      const raw = {};
      for (const [f, c] of Object.entries(colOf)) raw[f] = ws.cells.has(`${r},${c}`) ? ws.cells.get(`${r},${c}`) : null;
      if (Object.values(raw).every((v) => toText(v) === '')) continue;
      const values = {}, errors = [], warnings = [];
      for (const f of fields) {
        if (!(f in colOf)) { values[f] = ''; continue; }
        const v = raw[f];
        const label = labels[`field_${f}`] ?? f;
        const k = kind(f, numeric, currency, eth, multi);
        if (k === 'date') {
          const d = normDate(v);
          if (!d) errors.push(toText(v) ? `${label}: «${toText(v)}» មិនមែនជា dd-mm-yyyy` : `${label}: ទទេ`);
          values[f] = d || toText(v);
        } else if (k === 'num' || k === 'money') {
          let n = normNumber(v);
          if (n === null) { errors.push(`${label}: «${toText(v)}» មិនមែនជាលេខ`); n = toText(v); }
          values[f] = n;
        } else if (k === 'eth' || k === 'multi') {
          const [t, ok] = normPairs(v, k === 'eth');
          if (!ok) errors.push(`${label}: «${t}» ត្រូវជា ឈ្មោះ=${k === 'eth' ? 'រួម/ស' : 'ចំនួន'}`);
          values[f] = t;
        } else values[f] = toText(v);
      }
      const prov = values.province || '';
      if (!prov) errors.push('រាជធានី/ខេត្ត: ទទេ');
      else if (!provinces.includes(prov)) errors.push(`រាជធានី/ខេត្ត: «${prov}» មិនមានក្នុងបញ្ជី`);
      const key = `${best}|${prov}|${values.record_date || ''}`;
      if (existingKeys.has(key)) warnings.push('មានទិន្នន័យខេត្ត + កាលបរិច្ឆេទនេះក្នុងកម្មវិធីរួចហើយ (អាចស្ទួន)');
      if (seen.has(key)) warnings.push('ជួរស្ទួនក្នុងឯកសារ (ខេត្ត + កាលបរិច្ឆេទដដែល)');
      seen.add(key);
      rows.push({ excel_row: r, values, errors, warnings });
    }
    result[best] = { sheet: ws.name, rows };
  }
  if (!Object.keys(result).length) throw new Error('រកមិនឃើញ Sheet ត្រួតពិនិត្យរដ្ឋបាល / បង្ក្រាប / ផាកពិន័យ ទេ - សូមប្រើគំរូពីប៊ូតុង «⬇ គំរូ Excel» (កុំលុបជួរទី ៤)។');
  return result;
}
