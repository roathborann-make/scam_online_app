// «AI នាំចូលពី Folder» — Part 2 (បង្ក្រាប) province reports read by Google Gemini (free tier).
// The browser reads the files straight from a folder on the user's computer, sends each one
// (already base64-encoded, wrapped as a Gemini "part") here, and the Worker only adds the prompt
// around it and passes Gemini's answer back: no parsing of big bodies (free plan CPU limit).

export const AI_IMPORT_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS ai_import (hash TEXT PRIMARY KEY, name TEXT, province TEXT, record_date TEXT, n INTEGER, file_name TEXT, created_by TEXT, created_at TEXT)'
];

export function extractPrompt(provinces, nationalities, actions) {
  return `អ្នកជាមន្ត្រីស្រង់ទិន្នន័យនៅសេនាធិការដ្ឋាន អគ្គស្នងការដ្ឋាននគរបាលជាតិ។ ឯកសារភ្ជាប់ជារបាយការណ៍ពីស្នងការដ្ឋាននគរបាលរាជធានី-ខេត្ត ស្តីពីការបង្ក្រាបបទល្មើសឆបោកតាមប្រព័ន្ធបច្ចេកវិទ្យា (Online Scams)។
ស្រង់ទីតាំងនីមួយៗដែលត្រូវបានបង្ក្រាប/ត្រួតពិនិត្យ ជាកំណត់ត្រាមួយ។
ច្បាប់៖
- យកតែអ្វីដែលមានក្នុងឯកសារ។ កុំប៉ាន់ស្មាន កុំបង្កើតលេខ។ បើមិនដឹង ទុកទទេ ("" ឬ 0)។
- record_date ជាទម្រង់ dd-mm-yyyy (លេខអារ៉ាប់) — ថ្ងៃបង្ក្រាប បើមាន បើមិនមាន ថ្ងៃរបាយការណ៍។
- province ត្រូវជាឈ្មោះមួយក្នុងបញ្ជីនេះ៖ ${provinces.join(', ')}។
- people៖ មួយជួរក្នុងមួយសញ្ជាតិ។ nat ត្រូវប្រើឈ្មោះដូចបញ្ជីនេះបើអាច៖ ${nationalities.join(', ')}។ total = ចំនួនសរុប female = ស្រី (លេខអារ៉ាប់)។
- action ត្រូវជាមួយក្នុង៖ ${actions.join(', ')} ឬ "" បើមិនបញ្ជាក់។ បើសញ្ជាតិមួយមានចំណាត់ការច្រើន បំបែកជាជួរច្រើន។
- location_actions៖ ចំណាត់ការលើទីតាំងដែលគ្មានចំនួនមនុស្ស (ឧ. បញ្ជូនសំណុំរឿងទៅតុលាការ) ពីបញ្ជីចំណាត់ការខាងលើ។
- evidence៖ វត្ថុតាងសង្ខេប (ឧ. កុំព្យូទ័រ ៥៨ គ្រឿង ទូរសព្ទ ១២០ គ្រឿង)។ note៖ ព័ត៌មានសំខាន់ផ្សេងៗខ្លីៗ។
- uncertain៖ ឈ្មោះ field ដែលអ្នកមិនប្រាកដ (location, district, commune, village, people, record_date, province)។
- is_report = false បើឯកសារមិនមែនជារបាយការណ៍បង្ក្រាប Online Scams។
ឆ្លើយតែ JSON មួយ (គ្មានអក្សរផ្សេង)៖
{"is_report":true,"record_date":"","province":"","places":[{"location":"","district":"","commune":"","village":"","people":[{"nat":"","total":0,"female":0,"action":""}],"location_actions":[],"evidence":"","note":"","uncertain":[]}]}`;
}

const MODELS = (env) => [env.GEMINI_MODEL, 'gemini-flash-latest', 'gemini-2.5-flash'].filter(Boolean);

// middle = one Gemini part made by the browser: {"inline_data":{...}} or {"text":"..."}
export async function geminiExtract(env, prompt, body) {
  const key = env.GEMINI_API_KEY;
  if (!key) return Response.json({ error: 'no_key' }, { status: 400 });
  const middle = await new Response(body).blob();
  const head = await middle.slice(0, 20).text();
  if (!/^\{"(inline_data|text)"/.test(head)) return Response.json({ error: 'bad_part' }, { status: 400 });
  const prefix = `{"contents":[{"role":"user","parts":[{"text":${JSON.stringify(prompt)}},`;
  const suffix = ']}],"generationConfig":{"temperature":0,"responseMimeType":"application/json"}}';
  const payload = new Blob([prefix, middle, suffix]);
  let res;
  for (const model of MODELS(env)) {
    res = await fetch(`${env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com'}/v1beta/models/${model}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: payload
    });
    if (res.status !== 404) break; // model name not available any more: try the next one
  }
  return new Response(res.body, { status: res.status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}
