// Scam Online — one-step setup/deploy:  node deploy.mjs
// First run: creates the D1 database, deploys, sets the secrets. Later runs: just updates the code.
// (After GitHub auto-deploy is connected you normally never need this again.)
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import readline from 'node:readline/promises';

const DB = 'scam-online-db';
const W = 'npx --yes wrangler@4';
const run = (cmd, opts = {}) => execSync(cmd, { stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', shell: true, input: opts.input });
const say = (m) => console.log(`\n=== ${m}`);

say('1/4 ពិនិត្យការ Login Cloudflare');
let who = '';
try { who = run(`${W} whoami`, { capture: true }); } catch { who = ''; }
if (!who || /not authenticated|wrangler login/i.test(who)) run(`${W} login`);

say('2/4 D1 database');
let toml = readFileSync('wrangler.toml', 'utf8');
if (/database_id = ""/.test(toml)) {
  try { run(`${W} d1 create ${DB}`, { capture: true }); } catch { /* already exists */ }
  const list = JSON.parse(run(`${W} d1 list --json`, { capture: true }));
  const db = list.find((d) => d.name === DB);
  if (!db) throw new Error('រកមិនឃើញ D1 database ' + DB);
  toml = toml.replace('database_id = ""', `database_id = "${db.uuid}"`);
  writeFileSync('wrangler.toml', toml);
  console.log('database_id =', db.uuid, '(បានសរសេរចូល wrangler.toml — សូម commit ឯកសារនេះទៅ GitHub)');
} else console.log('មានរួចហើយ ✓');

say('3/4 Deploy');
const out = run(`${W} deploy`, { capture: true });
console.log(out);
const urlMatch = out.match(/https:\/\/[^\s]+workers\.dev/);
if (urlMatch) writeFileSync('.app_url', urlMatch[0]);

say('4/4 Secrets');
let existing = [], listed = false;
try {
  const raw = run(`${W} secret list`, { capture: true });
  existing = JSON.parse(raw.slice(raw.indexOf('['))).map((s) => s.name);
  listed = true;
} catch { /* not readable */ }
const put = (name, value) => run(`${W} secret put ${name}`, { capture: true, input: value });
if (listed && !existing.includes('SECRET_KEY')) { put('SECRET_KEY', randomBytes(32).toString('hex')); console.log('SECRET_KEY ✓ (បង្កើតដោយស្វ័យប្រវត្តិ — កុំលុប)'); }
if (listed && !existing.includes('SSO_SHARED_SECRET')) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const v = (await rl.question('SSO_SHARED_SECRET — លេខសម្ងាត់ដូចគ្នានឹងកម្មវិធី DTOP Hub (Enter = រំលង)៖ ')).trim();
  rl.close();
  if (v) { put('SSO_SHARED_SECRET', v); console.log('SSO_SHARED_SECRET ✓'); }
}
if (!listed) console.log('⚠ មើលមិនឃើញបញ្ជី secret — រត់ node deploy.mjs ម្តងទៀត');

say('រួចរាល់');
if (urlMatch) {
  console.log('តំណកម្មវិធី៖ ' + urlMatch[0]);
  console.log('Login ដំបូង៖ admin / admin123 (សូមប្តូរពាក្យសម្ងាត់ភ្លាម) — ឬ ផ្ទេរទិន្នន័យចាស់៖ node migrate.mjs');
}
