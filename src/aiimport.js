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
- យកតែលទ្ធផល «បង្ក្រាប / ឆែកឆេរ / ឃាត់ខ្លួន» Online Scams ដែលកើតឡើងក្នុងរបាយការណ៍នេះ។ កុំយក៖ លេខ «សរុបពីដើមវគ្គ / បូកសរុប / ពីដើមឆ្នាំ», ការត្រួតពិនិត្យរដ្ឋបាល ឬជនបរទេសដែល «រកឃើញ» ក្នុងការត្រួតពិនិត្យរដ្ឋបាល (ផ្នែក អនុក្រឹត្យលេខ០៣), ការផាកពិន័យ, តារាងផាកពិន័យ, ទិសដៅបន្ត។ បើផ្នែកបង្ក្រាបសរសេរ «ពុំមាន / គ្មាន» → places = []។
- ទីតាំងនីមួយៗ (ទីតាំងទី១ ទីតាំងទី២ ផ្ទះវីឡា … ) = កំណត់ត្រាមួយ។ បើរបាយការណ៍ប្រាប់ចំនួនទីតាំងច្រើន ប៉ុន្តែឱ្យតែលេខរួម មិនបែងចែកតាមទីតាំង → កំណត់ត្រាមួយ ជាមួយលេខរួម។
- យកតែអ្វីដែលមានក្នុងឯកសារ។ កុំប៉ាន់ស្មាន កុំបង្កើតលេខ។ បើមិនដឹង ទុកទទេ ("" ឬ 0)។
- record_date = ថ្ងៃបង្ក្រាប/ចុះប្រតិបត្តិការ (ឧ. «នៅថ្ងៃទី..ខែ..ឆ្នាំ..») ជាទម្រង់ dd-mm-yyyy លេខអារ៉ាប់។ បើមិនមានថ្ងៃប្រតិបត្តិការ ទើបប្រើថ្ងៃរបាយការណ៍ («ប្រចាំថ្ងៃទី…»)។
- province ត្រូវជាឈ្មោះមួយក្នុងបញ្ជីនេះ (តាមស្នងការដ្ឋានដែលធ្វើរបាយការណ៍)៖ ${provinces.join(', ')}។
- location = ឈ្មោះទីតាំងដូចក្នុងរបាយការណ៍ (ឧ. «ផ្ទះវីឡាឈ្មោះ …», «ក្រុមហ៊ុនកាស៊ីណូ …», «ផ្ទះ១ល្វែង (លេខផ្ទះ)», «បុរី …»)។ បើមានតែម្ចាស់ផ្ទះ សរសេរ «ផ្ទះឈ្មោះ …»។ បើគ្មានឈ្មោះទីតាំង ទុកទទេ។
- district / commune / village = តែឈ្មោះ ដកពាក្យ ខេត្ត ក្រុង ស្រុក ខណ្ឌ សង្កាត់ ឃុំ ភូមិ ចេញ (ឧ. «ភូមិក សង្កាត់ខ ក្រុងគ» → village «ក», commune «ខ», district «គ»)។ ភូមិជាលេខ សរសេរ «ភូមិ ១៤»។
- people៖ មួយជួរក្នុងមួយសញ្ជាតិ (និងមួយចំណាត់ការ) សម្រាប់ទីតាំងនោះ។ nat ប្រើឈ្មោះដូចបញ្ជីនេះបើអាច៖ ${nationalities.join(', ')}, ខ្មែរ។ total = ចំនួនសរុប female = ស្រី (លេខអារ៉ាប់)។ ពិនិត្យថា ផលបូក total ស្មើចំនួនឃាត់ខ្លួនរបស់ទីតាំង ហើយកុំរាប់ស្ទួន។
- action ត្រូវជាមួយក្នុង៖ ${actions.join(', ')} ឬ "" បើមិនបញ្ជាក់។ បម្លែង៖ «បញ្ជូនទៅការិយាល័យជំនាញ / សាកសួរ / កសាងសំណុំរឿង / រក្សាទុកនៅស្នងការដើម្បីអនុវត្តនីតិវិធី / បន្តនីតិវិធី» → បន្តនីតិវិធី; «បញ្ជូនទៅតុលាការ / សាលាដំបូង / ព្រះរាជអាជ្ញា» → តុលាការ; «បញ្ជូនទៅអគ្គនាយកដ្ឋានអន្តោប្រវេសន៍ / បណ្តេញចេញ» → អន្តោប្រវេសន៍; «ធ្វើកិច្ចសន្យា / អប់រំ» → អប់រំ; «ស្នើសុំ/ស្ម័គ្រចិត្តត្រឡប់ទៅប្រទេសវិញ» → ស្នើសុំត្រឡប់ទៅប្រទេសកំណើតវិញ។ បើចំណាត់ការរួម (ឧ. «ជនសង្ស័យទាំងអស់ … បញ្ជូនទៅការិយាល័យជំនាញ») អនុវត្តចំពោះគ្រប់ទីតាំង ដាក់ action នោះគ្រប់ជួរ។
- location_actions៖ ចំណាត់ការលើទីតាំងដែលគ្មានចំនួនមនុស្ស (ឧ. ទីតាំងគ្មានមនុស្ស ប៉ុន្តែបញ្ជូនសំណុំរឿងទៅតុលាការ)។ ធម្មតាទុក []។
- evidence = វត្ថុតាងដែលដកហូតពីទីតាំងនោះ សង្ខេបមួយបន្ទាត់ (ឧ. «កុំព្យូទ័រយួរដៃ .. គ្រឿង, ទូរស័ព្ទដៃ .. គ្រឿង»)។ note = ព័ត៌មានសំខាន់ផ្សេងខ្លីៗ (ឧ. លិខិតឆ្លងដែន ឬកលល្បិចថ្មី) ឬ ""។
- uncertain៖ ឈ្មោះ field ដែលអ្នកមិនប្រាកដ (location, district, commune, village, people, record_date, province)។
- is_report = false បើឯកសារមិនមែនជារបាយការណ៍ពីស្នងការដ្ឋាននគរបាលរាជធានី-ខេត្ត។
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
