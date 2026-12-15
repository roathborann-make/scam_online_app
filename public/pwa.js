// "Install the app" prompt: Android / Chrome / Edge use the browser's own install dialog,
// iPhone / iPad (Safari has no install button) get the Share → Add to Home Screen steps.
(function () {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(function () {});
  var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
  var ua = navigator.userAgent || '';
  var ios = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  var mobile = ios || /android|mobile/i.test(ua);
  var deferred = null, box = null;
  function dismissedRecently() { try { return Date.now() - (+localStorage.getItem('pwaDismiss') || 0) < 3 * 864e5; } catch (e) { return false; } }
  function remember() { try { localStorage.setItem('pwaDismiss', String(Date.now())); } catch (e) {} }
  var SHARE = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="vertical-align:-3px"><path d="M12 3v12M7 8l5-5 5 5"/><path d="M5 12v8h14v-8"/></svg>';
  function close(save) { if (box) { box.remove(); box = null; } if (save) remember(); }
  function show(mode) {
    if (box || standalone) return;
    box = document.createElement('div');
    box.className = 'no-print';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'តម្លើងកម្មវិធី');
    var bottom = document.querySelector('.m-bnav') && window.innerWidth < 768 ? 76 : 14;
    box.style.cssText = 'position:fixed;left:10px;right:10px;bottom:' + bottom + 'px;z-index:2000;max-width:460px;margin:0 auto;background:#fff;color:#1C2733;border-radius:16px;box-shadow:0 8px 30px rgba(0,0,0,.3);padding:14px;font-family:inherit;';
    var head = '<div style="display:flex;gap:12px;align-items:center"><img src="/icon-192.png" alt="" width="48" height="48" style="border-radius:12px;flex:0 0 48px">' +
      '<div style="flex:1;min-width:0"><div style="font-weight:700;font-size:16px">តម្លើងកម្មវិធី Scam Online</div><div style="font-size:13px;color:#5B6B7B">បើកលឿនពីអេក្រង់ដើមទូរស័ព្ទ ដូចកម្មវិធីធម្មតា</div></div>' +
      '<button type="button" data-x aria-label="បិទ" style="border:0;background:none;font-size:22px;color:#8A96A3;padding:4px 8px">×</button></div>';
    if (mode === 'ios') {
      box.innerHTML = head + '<ol style="margin:10px 0 0;padding-left:22px;font-size:14px;line-height:1.9">' +
        '<li>ចុចប៊ូតុង <b>Share</b> ' + SHARE + ' ខាងក្រោម (ឬខាងលើ) នៃ Safari</li>' +
        '<li>ជ្រើស <b>Add to Home Screen</b> (បន្ថែមទៅអេក្រង់ដើម)</li><li>ចុច <b>Add</b></li></ol>' +
        '<div style="font-size:12px;color:#8A96A3;margin-top:4px">បើបើកក្នុង Telegram ឬ Facebook សូមបើកតំណក្នុង Safari ជាមុនសិន</div>';
    } else if (mode === 'help') {
      box.innerHTML = head + '<div style="font-size:14px;line-height:1.8;margin-top:8px">នៅក្នុង Chrome ចុចម៉ឺនុយ <b>⋮</b> ខាងលើស្តាំ → <b>Install app</b> ឬ <b>Add to Home screen</b>។<br><span style="font-size:12px;color:#8A96A3">បើបើកក្នុង Telegram ឬ Facebook សូមបើកតំណក្នុង Chrome ជាមុនសិន</span></div>';
    } else {
      box.innerHTML = head + '<div style="display:flex;gap:8px;margin-top:12px"><button type="button" data-later style="flex:1;height:44px;border:1px solid #C9D2DC;border-radius:10px;background:#fff">ពេលក្រោយ</button>' +
        '<button type="button" data-install style="flex:2;height:44px;border:0;border-radius:10px;background:#0A3D5C;color:#fff;font-weight:700">📲 តម្លើង</button></div>';
    }
    box.addEventListener('click', function (e) {
      if (e.target.closest('[data-x]') || e.target.closest('[data-later]')) close(true);
      else if (e.target.closest('[data-install]') && deferred) {
        deferred.prompt();
        deferred.userChoice.then(function (r) { if (r.outcome !== 'accepted') remember(); }).catch(function () {});
        deferred = null; close(false);
      }
    });
    document.body.appendChild(box);
  }
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    if (!dismissedRecently()) show('prompt');
  });
  window.addEventListener('appinstalled', function () { close(true); });
  // From the menu: always try, whatever was dismissed before.
  window.pwaInstall = function () {
    if (standalone) { alert('កម្មវិធីនេះត្រូវបានតម្លើងរួចហើយ'); return; }
    close(false);
    if (deferred) show('prompt'); else show(ios ? 'ios' : 'help');
  };
  document.addEventListener('DOMContentLoaded', function () {
    if (standalone) document.querySelectorAll('[data-pwa-install]').forEach(function (el) { el.style.display = 'none'; });
    if (ios && mobile && !standalone && !dismissedRecently()) setTimeout(function () { show('ios'); }, 1500);
  });
})();
