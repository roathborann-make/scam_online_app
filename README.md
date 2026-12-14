# Scam Online — Cloudflare

កម្មវិធី Scam Online (ត្រួតពិនិត្យរដ្ឋបាល / បង្ក្រាប / ផាកពិន័យ / ទីតាំង Scam) ដំណើរការលើ **Cloudflare Workers + D1**។
ទិន្នន័យ និងរូបភាពនៅក្នុង D1 · Push ទៅ GitHub → Cloudflare Update ដោយស្វ័យប្រវត្តិ។

## ដំឡើងលើកដំបូង (ម្តងគត់)
```
npm install
node deploy.mjs
```
## ផ្ទេរទិន្នន័យចាស់ពី NAS
ចម្លង `scam.db`, ថត `static/uploads` និង `scam_locations_import.json` ពី NAS មកកុំព្យូទ័រ រួច៖
```
node migrate.mjs scam.db uploads
```
## Update
កែកូដ → Push ទៅ GitHub branch `main` → Cloudflare Deploy ខ្លួនឯង (~១ នាទី)។

## រចនាសម្ព័ន្ធ
- `src/worker.js` — Routes (ដូច app.py ចាស់)
- `src/logic.js` — ការគណនាសរុប/តារាង
- `templates/*.html` — ទំព័រ (Jinja ដដែល, build.mjs បម្លែងទៅ `src/templates.js`)
- `src/xlsx.js`, `src/excelImport.js` — Excel នាំចេញ/នាំចូល
- PDF = ទំព័របោះពុម្ព (Save as PDF ក្នុង Browser)

តំណកម្មវិធី៖ https://scam-online.roath-borann.workers.dev
