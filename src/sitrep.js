// «របាយការណ៍សង្ខេបសភាពការណ៍ Online Scams» — province reports read by AI (Claude API),
// then one national summary written by AI in the format of the 2026 report.
// The PDFs never pass through JSON parsing here: the browser sends them already base64-encoded
// and the Worker streams them straight to the API (keeps the free plan's 10 ms CPU limit).

export const SITREP_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS sitrep_report (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, intro TEXT, national TEXT, created_by TEXT, created_at TEXT, updated_at TEXT)',
  'CREATE TABLE IF NOT EXISTS sitrep_province (id INTEGER PRIMARY KEY AUTOINCREMENT, report_id INTEGER NOT NULL, province TEXT NOT NULL, data TEXT NOT NULL, file_names TEXT, updated_by TEXT, updated_at TEXT, UNIQUE(report_id, province))'
];

export const POINTS = [
  ['assessment', '(១) ការវាយតម្លៃសភាពការណ៍ និងស្ថានភាពបច្ចុប្បន្ន'],
  ['tactics', '(២) កលល្បិចនៃការប្រព្រឹត្ត ជាពិសេសកលល្បិចថ្មីៗ'],
  ['measures', '(៣) វិធានការបង្ការ ទប់ស្កាត់ និងបង្ក្រាប'],
  ['challenges', '(៤) បញ្ហាប្រឈម'],
  ['directions', '(៥) ទិសដៅ និងវិធានការបន្ត'],
  ['requests', 'សំណូមពរ']
];

export const NATIONAL_PARTS = [
  ['overview', 'I.១ ទិដ្ឋភាពទូទៅ'],
  ['tactics', 'II. កលល្បិចនៃការប្រព្រឹត្តសកម្មភាពឆបោក ជាពិសេសកលល្បិចថ្មីៗ'],
  ['measures', 'III. វិធានការបង្ការ ទប់ស្កាត់ និងបង្ក្រាប'],
  ['challenges', 'IV. បញ្ហាប្រឈម'],
  ['directions', 'V. ទិសដៅ និងវិធានការបន្ត'],
  ['requests', 'VI. សំណូមពរ និងតម្រូវការរបស់រាជធានី-ខេត្ត'],
  ['conclusion', 'សេចក្តីសន្និដ្ឋាន']
];

export const PROVINCE_ORDER = ['បន្ទាយមានជ័យ', 'បាត់ដំបង', 'កំពង់ចាម', 'កំពង់ឆ្នាំង', 'កំពង់ស្ពឺ', 'កំពង់ធំ', 'កំពត', 'កណ្តាល', 'កោះកុង', 'ក្រចេះ', 'មណ្ឌលគិរី', 'រាជធានីភ្នំពេញ', 'ព្រះវិហារ', 'ព្រៃវែង', 'ពោធិ៍សាត់', 'រតនគិរី', 'សៀមរាប', 'ព្រះសីហនុ', 'ស្ទឹងត្រែង', 'ស្វាយរៀង', 'តាកែវ', 'ឧត្តរមានជ័យ', 'កែប', 'ប៉ៃលិន', 'ត្បូងឃ្មុំ'];

export const DEFAULT_INTRO = 'យោងតាមបទបញ្ជាដ៏ខ្ពង់ខ្ពស់របស់ ឯកឧត្តម នាយឧត្តមសេនីយ៍ អគ្គស្នងការនគរបាលជាតិ សេនាធិការដ្ឋានបានជម្រាបជូនស្នងការដ្ឋាននគរបាលរាជធានី-ខេត្ត ឱ្យរៀបចំធ្វើរបាយការណ៍អំពីសភាពការណ៍បទល្មើសឆបោកតាមប្រព័ន្ធបច្ចេកវិទ្យា ផ្ញើមកក្នុង Group Telegram «ក្រុមការងារ ០៦៣» ឱ្យបានត្រឹមថ្ងៃទី.. ខែ.. ឆ្នាំ.... ដោយបញ្ជាក់ ៥ចំណុច៖ (១) ការវាយតម្លៃសភាពការណ៍ និងស្ថានភាពបច្ចុប្បន្ន (២) កលល្បិចនៃការប្រព្រឹត្ត ជាពិសេសកលល្បិចថ្មីៗ (៣) វិធានការបង្ការ ទប់ស្កាត់ និងបង្ក្រាប (៤) បញ្ហាប្រឈម និង (៥) ទិសដៅ និងវិធានការបន្ត។';

const EXTRACT_SYSTEM = `អ្នកជាមន្ត្រីវិភាគរបាយការណ៍នៅសេនាធិការដ្ឋាន អគ្គស្នងការដ្ឋាននគរបាលជាតិ។ អ្នកអានរបាយការណ៍របស់ស្នងការដ្ឋាននគរបាលរាជធានី-ខេត្តមួយ ស្តីពីបទល្មើសឆបោកតាមប្រព័ន្ធបច្ចេកវិទ្យា (Online Scams) ហើយទាញខ្លឹមសារតាម ៥ ចំណុច។
ច្បាប់៖
- សរសេរជាភាសាខ្មែរផ្លូវការ ខ្លី ច្បាស់ ប្រើលេខខ្មែរ (១២៣) សម្រាប់ចំនួន និងកាលបរិច្ឆេទ។
- យកតែការពិតដែលមានក្នុងរបាយការណ៍ (ចំនួនលើក ទីតាំង មនុស្ស សញ្ជាតិ ប្រាក់ពិន័យ លេខផែនការ កាលបរិច្ឆេទ) កុំបន្ថែម កុំប៉ាន់ស្មាន។
- status = សេចក្តីសង្ខេប ២-៤ ប្រយោគ (មិនលើស ៨០ ពាក្យ) អំពីស្ថានភាព និងលទ្ធផលសំខាន់ៗ ដូចក្នុងតារាងរបាយការណ៍ជាតិ ឧ. «បង្ក្រាប ២២លើក/២៥ទីតាំង ឃាត់ជនសង្ស័យ ១៧៥នាក់ ...»។
- ចំណុចនីមួយៗជាបញ្ជីប្រយោគខ្លីៗ (១ ធាតុ = ១ គំនិត)។ បើរបាយការណ៍មិននិយាយ ទុកបញ្ជីទទេ។
- no_case = true តែពេលខេត្តរាយការណ៍ថាគ្មានករណី Online Scams។
ឆ្លើយតែ JSON មួយ (គ្មានអក្សរផ្សេង) តាមទម្រង់៖
{"province":"","no_case":false,"status":"","assessment":[],"tactics":[],"measures":[],"challenges":[],"directions":[],"requests":[]}`;

const NATIONAL_SYSTEM = `អ្នកជាមន្ត្រីសរសេររបាយការណ៍នៅសេនាធិការដ្ឋាន អគ្គស្នងការដ្ឋាននគរបាលជាតិ។ អ្នកទទួលខ្លឹមសារសង្ខេបពីរបាយការណ៍រាជធានី-ខេត្ត (JSON) ហើយសរសេរ «របាយការណ៍សង្ខេប ស្តីពីសភាពការណ៍បទល្មើសឆបោកតាមប្រព័ន្ធបច្ចេកវិទ្យា» ជូនថ្នាក់ដឹកនាំ។
របៀបសរសេរ៖
- ភាសាខ្មែររដ្ឋបាលផ្លូវការ សង្ខេប ច្បាស់ លេខខ្មែរ។ យកតែការពិតពីទិន្នន័យ កុំបន្ថែម។
- បញ្ចូលគំនិតដែលខេត្តច្រើននិយាយដូចគ្នា ទៅជាប្រយោគតែមួយ ហើយដាក់ឈ្មោះខេត្តក្នុងវង់ក្រចកនៅចុងប្រយោគ ឧ. «(ភ្នំពេញ សៀមរាប បន្ទាយមានជ័យ)»។ ឈ្មោះខេត្តសរសេរខ្លី (ភ្នំពេញ មិនមែន រាជធានីភ្នំពេញ)។
- ករណីពិសេសរបស់ខេត្តមួយ អាចចាប់ផ្តើមដោយ «ខេត្ត...» ។
- overview៖ ៣-៦ ចំណុច វាយតម្លៃទូទៅ (ទិដ្ឋភាពរួម និន្នាការ ខេត្តដែលកើនឡើង/ស្ងប់ស្ងាត់)។
- tactics, measures៖ ចែកជាក្រុមរង ២-៤ ក្រុម (heading ខ្លី) ហើយក្រុមនីមួយៗមាន ២-៦ ចំណុច។ ឧ. tactics៖ «កលល្បិចក្នុងការលាក់ទីតាំង និងគេចពីសមត្ថកិច្ច» «ការប្រើប្រាស់ជនជាតិខ្មែរ និងការជ្រើសរើសពីចម្ងាយ» «ទម្រង់ឆបោកលើជនរងគ្រោះ»។ measures៖ «មូលដ្ឋានច្បាប់ និងផែនការ» «វិធានការផ្សព្វផ្សាយ និងអប់រំ» «វិធានការរដ្ឋបាល» «វិធានការជំនាញ និងបង្ក្រាប»។
- challenges៖ ៥-៨ ធាតុ នីមួយៗមាន title ខ្លី និង text។
- directions៖ ៦-១០ ចំណុច។ requests៖ សំណូមពររបស់ខេត្ត (មានឈ្មោះខេត្ត)។
- conclusion៖ កថាខណ្ឌមួយ (៣-៥ ប្រយោគ) រួមទាំងឈ្មោះខេត្តដែលគ្មានសកម្មភាព។
ឆ្លើយតែ JSON មួយ (គ្មានអក្សរផ្សេង)៖
{"overview":[""],"tactics":[{"heading":"","items":[""]}],"measures":[{"heading":"","items":[""]}],"challenges":[{"title":"","text":""}],"directions":[""],"requests":[""],"conclusion":""}`;


// Sends prefix + browser body + suffix to the Claude API and streams the SSE answer back to the browser.
export async function aiStream(env, system, userPrefix, middle, userSuffix, maxTokens) {
  if (!env.ANTHROPIC_API_KEY) return new Response(JSON.stringify({ error: 'no_key' }), { status: 400, headers: { 'content-type': 'application/json' } });
  const model = env.AI_MODEL || 'claude-sonnet-5-5';
  const head = `{"model":${JSON.stringify(model)},"max_tokens":${maxTokens},"stream":true,"system":${JSON.stringify(system)},"messages":[{"role":"user","content":[${userPrefix}`;
  const tail = `${userSuffix}]}]}`;
  // A Blob keeps the PDF bytes out of JavaScript (no decoding or copying) and gives the API a known length.
  const mid = typeof middle === 'string' ? middle : await new Response(middle).blob();
  const res = await fetch(`${env.AI_BASE_URL || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    body: new Blob([head, mid, tail])
  });
  return new Response(res.body, { status: res.status, headers: { 'content-type': res.headers.get('content-type') || 'text/event-stream', 'cache-control': 'no-store' } });
}

export const extractPrompt = (province) => ({
  system: EXTRACT_SYSTEM,
  // browser sends: {"type":"document",...},{"type":"image",...}  (already JSON, comma-separated)
  suffix: `,{"type":"text","text":${JSON.stringify(`របាយការណ៍នេះជារបស់៖ ${province}។ សូមទាញខ្លឹមសារជា JSON។`)}}`
});

export const nationalPrompt = { system: NATIONAL_SYSTEM };

export function nationalUserText(data, missing) {
  return `ចំនួនរបាយការណ៍ដែលទទួលបាន៖ ${data.length}/២៥។ ខេត្តមិនទាន់ផ្ញើ៖ ${missing.join(' ') || 'គ្មាន'}។\nទិន្នន័យខេត្ត (JSON)៖\n${JSON.stringify(data)}`;
}

// Free way (no API key): the same instructions, copied into an ordinary Claude chat with the PDF attached.
export const chatProvincePrompt = (province) => `${EXTRACT_SYSTEM}\n\nឯកសារដែលភ្ជាប់ជាមួយសារនេះ ជារបាយការណ៍របស់៖ ${province}។ សូមអានឯកសារទាំងអស់ ហើយឆ្លើយតែ JSON មួយក្នុងប្លុកកូដ។`;
export const chatNationalPrompt = (text) => `${NATIONAL_SYSTEM}\n\n${text}\n\nសូមឆ្លើយតែ JSON មួយក្នុងប្លុកកូដ។`;

export function lines(v) {
  return Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : String(v || '').split('\n').map((x) => x.replace(/^[•\-–]\s*/, '').trim()).filter(Boolean);
}

// national JSON <-> editable text: tactics/measures use "# heading" lines, challenges use "title: text"
export function nationalToText(n) {
  const o = {};
  o.overview = (n.overview || []).join('\n');
  for (const k of ['tactics', 'measures']) o[k] = (n[k] || []).map((g) => [`# ${g.heading || ''}`, ...(g.items || [])].join('\n')).join('\n\n');
  o.challenges = (n.challenges || []).map((c) => `${c.title || ''}៖ ${c.text || ''}`).join('\n');
  o.directions = (n.directions || []).join('\n');
  o.requests = (n.requests || []).join('\n');
  o.conclusion = n.conclusion || '';
  return o;
}

export function textToNational(t) {
  const groups = (s) => {
    const out = [];
    for (const raw of String(s || '').split('\n')) {
      const l = raw.trim();
      if (!l) continue;
      if (l.startsWith('#')) out.push({ heading: l.replace(/^#+\s*/, ''), items: [] });
      else { if (!out.length) out.push({ heading: '', items: [] }); out[out.length - 1].items.push(l.replace(/^[•\-–]\s*/, '')); }
    }
    return out;
  };
  return {
    overview: lines(t.overview),
    tactics: groups(t.tactics),
    measures: groups(t.measures),
    challenges: lines(t.challenges).map((l) => { const i = l.indexOf('៖'); return i > 0 ? { title: l.slice(0, i).trim(), text: l.slice(i + 1).trim() } : { title: '', text: l }; }),
    directions: lines(t.directions),
    requests: lines(t.requests),
    conclusion: String(t.conclusion || '').trim()
  };
}
