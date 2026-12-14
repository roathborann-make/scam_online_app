// Scam Online — move the old data from the NAS (Flask) into Cloudflare.
//   1. Copy from the NAS:  scam.db   and the folder  static/uploads
//   2. Run:  node migrate.mjs  path\to\scam.db  path\to\uploads
// Replaces the data in the Cloudflare app with the data from scam.db (users, records, labels,
// settings, logo and photos), then checks that the counts match.
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, readdirSync, statSync, mkdirSync, existsSync } from 'node:fs';
import { join, basename, dirname } from 'node:path';
import { randomBytes } from 'node:crypto';

const DB = 'scam-online-db';
const W = 'npx --yes wrangler@4';
const WHERE = process.env.LOCAL ? '--local' : '--remote'; // LOCAL=1 for testing with wrangler dev
const run = (cmd, opts = {}) => execSync(cmd, { stdio: opts.capture ? 'pipe' : 'inherit', encoding: 'utf8', shell: true, input: opts.input, maxBuffer: 64 * 1024 * 1024 });
const say = (m) => console.log(`\n=== ${m}`);

const [dbPath, upDir] = process.argv.slice(2);
// No old database: only send the national Part 4 table (migration/scam_locations_import.json).
const SEED_ONLY = !dbPath;
if (!SEED_ONLY && !existsSync(dbPath)) { console.log(`រកមិនឃើញ ${dbPath}\nរបៀបប្រើ៖ node migrate.mjs scam.db uploads   (ឬ node migrate.mjs ដើម្បីដាក់តែតារាងផ្នែកទី ៤)`); process.exit(1); }
if (SEED_ONLY) await sendFiles([]).then((f) => { if (f.length) { console.log('\n⚠ មិនទាន់បាន — សូមថតអេក្រង់ផ្ញើមក'); process.exit(1); } console.log('\n✅ រួចរាល់ — ក្នុងកម្មវិធី ចូល «គ្រប់គ្រងទីតាំង Scam» ហើយចុចប៊ូតុង ទាញបញ្ចូលទិន្នន័យគ្រប់ខេត្ត'); process.exit(0); });

say('1/5 អាន scam.db');
const initSqlJs = (await import('sql.js')).default;
const SQL = await initSqlJs();
const old = new SQL.Database(readFileSync(dbPath));
const rowsOf = (t) => { try { const r = old.exec(`SELECT * FROM "${t}"`)[0]; return r ? r.values.map((v) => Object.fromEntries(r.columns.map((c, i) => [c, v[i]]))) : []; } catch { return []; } };
const tables = { user: rowsOf('user'), setting: rowsOf('setting'), label: rowsOf('label'), record: rowsOf('record') };
const counts = {};
for (const r of tables.record) counts[r.part] = (counts[r.part] || 0) + 1;
console.log(`user ${tables.user.length} · label ${tables.label.length} · setting ${tables.setting.length} · record ${tables.record.length}`, counts);

say('2/5 បង្កើត SQL');
const cfg = JSON.parse(readFileSync('src/config.json', 'utf8'));
const lit = (v) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
const recordCols = ['id', 'part', 'section', ...cfg.ALL_FIELDS, 'file_photo', 'created_by', 'created_at'];
const sql = [
  `CREATE TABLE IF NOT EXISTS user (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT UNIQUE NOT NULL, password_hash TEXT NOT NULL, permission TEXT NOT NULL DEFAULT 'Viewer');`,
  `CREATE TABLE IF NOT EXISTS setting (setting_key TEXT PRIMARY KEY, setting_value TEXT);`,
  `CREATE TABLE IF NOT EXISTS label (field_key TEXT PRIMARY KEY, label_text TEXT NOT NULL);`,
  `CREATE TABLE IF NOT EXISTS record (id INTEGER PRIMARY KEY AUTOINCREMENT, part TEXT NOT NULL, section TEXT NOT NULL, ${cfg.ALL_FIELDS.map((f) => `${f} TEXT`).join(', ')}, file_photo TEXT, created_by TEXT, created_at TEXT);`,
  'DELETE FROM record;', 'DELETE FROM label;', 'DELETE FROM user;', "DELETE FROM setting WHERE setting_key <> 'storage_cache';"
];
for (const u of tables.user) sql.push(`INSERT INTO user (id, username, password_hash, permission) VALUES (${lit(u.id)}, ${lit(u.username)}, ${lit(u.password_hash)}, ${lit(u.permission)});`);
for (const s of tables.setting) sql.push(`INSERT INTO setting (setting_key, setting_value) VALUES (${lit(s.setting_key)}, ${lit(s.setting_value)});`);
sql.push("INSERT OR REPLACE INTO setting (setting_key, setting_value) VALUES ('part4_seeded', '1');");
for (const l of tables.label) sql.push(`INSERT INTO label (field_key, label_text) VALUES (${lit(l.field_key)}, ${lit(l.label_text)});`);
for (const r of tables.record) sql.push(`INSERT INTO record (${recordCols.join(', ')}) VALUES (${recordCols.map((c) => lit(r[c])).join(', ')});`);
mkdirSync('migration', { recursive: true });
writeFileSync('migration/seed.sql', sql.join('\n') + '\n');
console.log(`migration/seed.sql (${sql.length} ជួរ)`);

say('3/5 បញ្ចូលទិន្នន័យទៅ Cloudflare D1');
run(`${W} d1 execute ${DB} ${WHERE} --file=migration/seed.sql --yes`);

const failed = await sendFiles();

say('5/5 ពិនិត្យចំនួន');
const res = JSON.parse(run(`${W} d1 execute ${DB} ${WHERE} --json --command "SELECT part, COUNT(*) AS n FROM record GROUP BY part"`, { capture: true }));
const remote = Object.fromEntries(res[0].results.map((r) => [r.part, r.n]));
let ok = true;
for (const p of new Set([...Object.keys(counts), ...Object.keys(remote)])) {
  const same = (counts[p] || 0) === (remote[p] || 0);
  ok = ok && same;
  console.log(`${same ? '✓' : '✗'} ${p}: NAS ${counts[p] || 0} · Cloudflare ${remote[p] || 0}`);
}
console.log(ok && !failed.length ? '\n✅ ផ្ទេររួចរាល់ — ចំនួនដូចគ្នា' : '\n⚠ មានចំណុចមិនដូចគ្នា — សូមថតអេក្រង់ផ្ញើមក');

async function sendFiles(_unused) {
  say('រូបភាព និង Logo');
  const files = upDir && existsSync(upDir) ? readdirSync(upDir).filter((f) => statSync(join(upDir, f)).isFile() && /\.(jpe?g|png|gif|bmp|webp)$/i.test(f)).map((f) => join(upDir, f)) : [];
  // national Part 4 table for the «reload» button (kept out of GitHub: it is real report data)
  const seed = [dbPath ? join(dirname(dbPath), 'scam_locations_import.json') : null, 'scam_locations_import.json', 'migration/scam_locations_import.json'].filter(Boolean).find((p) => existsSync(p));
  if (seed) files.push(seed);
  let sent = 0;
  const failed = [];
  if (files.length) {
    let url = process.env.APP_URL || (existsSync('.app_url') ? readFileSync('.app_url', 'utf8').trim() : '');
    if (!url) { const rl = (await import('node:readline/promises')).default.createInterface({ input: process.stdin, output: process.stdout }); url = (await rl.question('តំណកម្មវិធី (ឧ. https://scam-online.xxx.workers.dev)៖ ')).trim(); rl.close(); }
    const token = process.env.LOCAL ? process.env.MIGRATE_TOKEN : randomBytes(24).toString('hex');
    if (!process.env.LOCAL) {
      run(`${W} secret put MIGRATE_TOKEN`, { capture: true, input: token });
      console.log('រង់ចាំ ១៥ វិនាទី...'); await new Promise((r) => setTimeout(r, 15000));
    }
    const type = (f) => (f.endsWith('.json') ? 'application/json' : { png: 'image/png', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp' }[f.split('.').pop().toLowerCase()] || 'image/jpeg');
    const queue = [...files];
    await Promise.all([1, 2, 3, 4].map(async () => {
      while (queue.length) {
        const path = queue.shift();
        const f = path.endsWith('scam_locations_import.json') ? '_part4_seed.json' : basename(path);
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const r = await fetch(`${url.replace(/\/$/, '')}/migrate/upload?name=${encodeURIComponent(f)}`, { method: 'POST', headers: { 'x-migrate-token': token, 'content-type': type(f) }, body: readFileSync(path) });
            if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
            sent++; process.stdout.write(`\r${sent}/${files.length}`);
            break;
          } catch (e) { if (attempt === 2) failed.push(`${f}: ${e.message}`); else await new Promise((r) => setTimeout(r, 3000)); }
        }
      }
    }));
    if (!process.env.LOCAL) { try { run(`${W} secret delete MIGRATE_TOKEN`, { capture: true, input: 'y\n' }); } catch (e) { console.log('(លុប MIGRATE_TOKEN មិនបាន — មិនអីទេ)'); } }
    console.log(`\nរូបភាព ${sent}/${files.length}`);
    if (failed.length) console.log('មិនបាន៖\n' + failed.join('\n'));
  } else console.log('គ្មានថត uploads — រំលង');

  return failed;
}
