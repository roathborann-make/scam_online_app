// Scam Online service worker: makes the app installable. Pages always come from the network
// (data must be current and needs the login), with a short offline notice when there is no connection.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || e.request.mode !== 'navigate') return;
  e.respondWith(fetch(e.request).catch(() => new Response(
    '<!doctype html><html lang="km"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Scam Online</title>' +
    '<body style="font-family:sans-serif;background:#0A3D5C;color:#fff;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;text-align:center">' +
    '<div><div style="font-size:48px">📶</div><h2>គ្មានអ៊ីនធឺណិត</h2><p>សូមភ្ជាប់អ៊ីនធឺណិត ហើយសាកម្តងទៀត</p><button onclick="location.reload()" style="font-size:16px;padding:10px 20px;border:0;border-radius:10px;background:#FFD23F">សាកម្តងទៀត</button></div></body></html>',
    { headers: { 'content-type': 'text/html; charset=utf-8' } })));
});
