// Shrinks photos in the browser before upload (the old server did this with Pillow):
// record photos -> max 600px JPEG q0.75, logo -> max 300px PNG.
(function () {
  function shrink(file, max, type, q) {
    return new Promise(function (ok) {
      if (!/^image\//.test(file.type) || file.type === 'image/gif') return ok(file);
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () {
        var s = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        var g = c.getContext('2d');
        if (type === 'image/jpeg') { g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); }
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        c.toBlob(function (b) {
          if (!b) return ok(file);
          var name = file.name.replace(/\.[^.]+$/, '') + (type === 'image/png' ? '.png' : '.jpg');
          ok(new File([b], name, { type: type }));
        }, type, q);
      };
      img.onerror = function () { URL.revokeObjectURL(url); ok(file); };
      img.src = url;
    });
  }
  window.addEventListener('submit', function (e) {
    var form = e.target;
    if (e.defaultPrevented || form.dataset.shrunk || !window.DataTransfer) return;
    var inputs = Array.prototype.filter.call(form.querySelectorAll('input[type=file]'), function (i) { return i.files && i.files.length; });
    if (!inputs.length) return;
    e.preventDefault();
    var submitter = e.submitter;
    Promise.all(inputs.map(function (inp) {
      var logo = inp.name === 'logo';
      return Promise.all(Array.prototype.map.call(inp.files, function (f) { return shrink(f, logo ? 300 : 600, logo ? 'image/png' : 'image/jpeg', 0.75); }))
        .then(function (files) { var dt = new DataTransfer(); files.forEach(function (f) { dt.items.add(f); }); inp.files = dt.files; });
    })).catch(function () {}).then(function () {
      form.dataset.shrunk = '1';
      if (submitter && submitter.name) { var h = document.createElement('input'); h.type = 'hidden'; h.name = submitter.name; h.value = submitter.value; form.appendChild(h); }
      HTMLFormElement.prototype.submit.call(form);
    });
  });
})();
