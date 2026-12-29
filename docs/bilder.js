/* Espresso Dial-In – Bilder der Packungen.
   Jedes Bild kommt einmal über das Google-Script, wird auf 400 px verkleinert und bleibt danach
   auf dem iPhone (IndexedDB), damit die Listen auch ohne Netz Bilder zeigen.
   key ist der Inhalt von imageUrl: https-Adresse, „foto:…“ (eigenes Foto), „kein“ (entfernt) oder leer. */
(function (root) {
  'use strict';
  var SIZE = 400, PHOTO = 1000, RETRY = 6 * 3600e3;
  var mem = {}, errs = {}, busy = {}, uploads = {}, queue = [], active = 0, dbp = null, onChange = function () {}, call = null;

  function id(beanId, key) { return beanId + '|' + key; }
  function isImage(key) { return /^(https:\/\/|foto:)/i.test(key || ''); }

  /* ---------------- Ablage auf dem Gerät ---------------- */
  function open() {
    if (!dbp) dbp = new Promise(function (ok, no) {
      var r = indexedDB.open('edi1_bilder', 1);
      r.onupgradeneeded = function () { r.result.createObjectStore('bild'); r.result.createObjectStore('senden'); };
      r.onsuccess = function () { ok(r.result); }; r.onerror = function () { no(r.error); };
    });
    return dbp;
  }
  function tx(store, mode, fn) {
    return open().then(function (d) {
      return new Promise(function (ok, no) {
        var t = d.transaction(store, mode), q = fn(t.objectStore(store));
        t.oncomplete = function () { ok(q && q.result); }; t.onerror = t.onabort = function () { no(t.error); };
      });
    });
  }
  function readAll(store) {
    return Promise.all([tx(store, 'readonly', function (s) { return s.getAllKeys(); }), tx(store, 'readonly', function (s) { return s.getAll(); })])
      .then(function (r) { var o = {}; r[0].forEach(function (k, i) { o[k] = r[1][i]; }); return o; });
  }
  function show(k, buf) { if (mem[k]) URL.revokeObjectURL(mem[k]); mem[k] = URL.createObjectURL(new Blob([buf], { type: 'image/jpeg' })); }

  /* ---------------- Bild zuschneiden und verkleinern ---------------- */
  function decode(blob) {
    return new Promise(function (ok, no) {
      var u = URL.createObjectURL(blob), i = new Image();
      i.onload = function () { URL.revokeObjectURL(u); if (i.naturalWidth > 1 && i.naturalHeight > 1) ok(i); else no(new Error('Bild leer')); };
      i.onerror = function () { URL.revokeObjectURL(u); no(new Error('Bild nicht lesbar')); }; i.src = u;
    });
  }
  function canvas(w, h) { var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; }
  function toBuffer(c, q) {
    return new Promise(function (ok, no) { c.toBlob(function (b) { if (!b) return no(new Error('Bild nicht lesbar')); new Response(b).arrayBuffer().then(ok, no); }, 'image/jpeg', q); });
  }
  function shrink(img, max) {
    var f = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight)), c = canvas(img.naturalWidth * f, img.naturalHeight * f), x = c.getContext('2d', { willReadFrequently: true });
    x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
    return c;
  }
  /* Einfarbigen Rand suchen: Farbe aus den Ecken, dann der Kasten um alles, was davon abweicht */
  function frame(c) {
    var w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data;
    var at = function (x, y) { var i = (y * w + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
    var m = 2, cs = [at(m, m), at(w - 1 - m, m), at(m, h - 1 - m), at(w - 1 - m, h - 1 - m)];
    var bg = [0, 1, 2].map(function (k) { return Math.round((cs[0][k] + cs[1][k] + cs[2][k] + cs[3][k]) / 4); });
    var far = function (p, t) { return Math.max(Math.abs(p[0] - bg[0]), Math.abs(p[1] - bg[1]), Math.abs(p[2] - bg[2])) > t; };
    var box = { bg: bg, x: 0, y: 0, w: w, h: h, plain: !cs.some(function (p) { return far(p, 14); }) };
    if (!box.plain) return box;
    var rows = [], cols = [], x, y;
    for (y = 0; y < h; y++) for (x = 0; x < w; x++) if (far(at(x, y), 26)) { rows[y] = (rows[y] || 0) + 1; cols[x] = (cols[x] || 0) + 1; }
    var edge = function (a, n, min) { var i = 0, j = n - 1; while (i < n && !(a[i] > min)) i++; while (j > i && !(a[j] > min)) j--; return [i, j]; };
    var ex = edge(cols, w, 2), ey = edge(rows, h, 2), bw = ex[1] - ex[0] + 1, bh = ey[1] - ey[0] + 1;
    if (bw > w * .15 && bh > h * .15) { box.x = ex[0]; box.y = ey[0]; box.w = bw; box.h = bh; }
    return box;
  }
  /* Quadratisches Bild, das sein Feld ganz füllt: der Grund nimmt die Farbe des Fotos auf */
  function tile(img, photo) {
    var c = shrink(img, 900), o = canvas(SIZE, SIZE), x = o.getContext('2d'); x.imageSmoothingQuality = 'high';
    if (photo) { var s = Math.min(c.width, c.height); x.drawImage(c, (c.width - s) / 2, (c.height - s) / 2, s, s, 0, 0, SIZE, SIZE); return toBuffer(o, .85); }
    var b = frame(c); x.fillStyle = 'rgb(' + b.bg.join(',') + ')'; x.fillRect(0, 0, SIZE, SIZE);
    var f = SIZE * (b.plain ? .92 : 1) / Math.max(b.w, b.h), w = b.w * f, h = b.h * f;
    x.drawImage(c, b.x, b.y, b.w, b.h, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
    return toBuffer(o, .85);
  }
  function b64ToBlob(data, type) { var s = atob(data), a = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return new Blob([a], { type: type || 'image/jpeg' }); }
  function bufToB64(buf) { var a = new Uint8Array(buf), s = ''; for (var i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192)); return btoa(s); }

  /* ---------------- Holen und senden, höchstens zwei gleichzeitig ---------------- */
  function next() {
    while (active < 2 && queue.length) {
      active++; run(queue.shift());
    }
  }
  function run(j) {
    var k = id(j.beanId, j.key);
    call({ action: 'image', beanId: j.beanId, key: j.key }).then(function (r) {
      return decode(b64ToBlob(r.data, r.type)).then(function (img) { return tile(img, /^foto:/.test(j.key)); });
    }).then(function (buf) {
      show(k, buf); delete errs[k];
      return tx('bild', 'readwrite', function (s) { return s.put(buf, k); }).catch(function () {});
    }).catch(function (e) {
      // Ohne Netz ist nichts kaputt, dann beim nächsten Abgleich noch einmal
      if (!e.offline) errs[k] = Date.now();
    }).then(function () { active--; delete busy[k]; onChange(j.beanId); next(); });
  }

  var api = {
    /** Gespeicherte Bilder laden, dann ist der erste Aufbau schon mit Bildern möglich. */
    init: function (caller, changed) {
      call = caller; onChange = changed;
      if (!root.indexedDB) return Promise.resolve();
      return Promise.all([readAll('bild'), readAll('senden')]).then(function (r) {
        Object.keys(r[0]).forEach(function (k) { if (!mem[k]) show(k, r[0][k]); }); uploads = r[1];
        changed();
      }).catch(function () {});
    },
    isImage: isImage,
    url: function (beanId, key) { return isImage(key) ? mem[id(beanId, key)] || '' : ''; },
    state: function (beanId, key) {
      if (!isImage(key)) return 'ohne';
      var k = id(beanId, key); return mem[k] ? 'da' : busy[k] ? 'laedt' : errs[k] ? 'fehler' : 'wartet';
    },
    /** Fehlende Bilder nachladen. list: [{ beanId, key }] */
    ensure: function (list, again) {
      list.forEach(function (j) {
        var k = id(j.beanId, j.key);
        if (!isImage(j.key) || mem[k] || busy[k] || (errs[k] && !again && Date.now() - errs[k] < RETRY)) return;
        delete errs[k]; busy[k] = true; queue.push(j);
      });
      next();
    },
    /** Eigenes Foto: sofort zeigen, Upload folgt beim nächsten Abgleich. */
    photo: function (beanId, file) {
      var key = 'foto:' + Date.now(), k = id(beanId, key);
      return decode(file).then(function (img) {
        return Promise.all([tile(img, true), toBuffer(shrink(img, PHOTO), .85)]);
      }).then(function (b) {
        return Promise.all([tx('bild', 'readwrite', function (s) { return s.put(b[0], k); }), tx('senden', 'readwrite', function (s) { return s.put(b[1], k); })])
          .then(function () { show(k, b[0]); uploads[k] = b[1]; return key; });
      });
    },
    waiting: function (beanId, key) { return !!uploads[id(beanId, key)]; },
    upload: function () {
      Object.keys(uploads).forEach(function (k) {
        if (busy['up' + k]) return; busy['up' + k] = true;
        var i = k.indexOf('|');
        call({ action: 'saveImage', beanId: k.slice(0, i), key: k.slice(i + 1), data: bufToB64(uploads[k]) }).then(function () {
          delete uploads[k]; return tx('senden', 'readwrite', function (s) { return s.delete(k); });
        }).catch(function () {}).then(function () { delete busy['up' + k]; });
      });
    },
    /** Bilder entfernen, die zu keiner Bohne mehr gehören. list wie bei ensure. */
    prune: function (list) {
      var keep = {}; list.forEach(function (j) { keep[id(j.beanId, j.key)] = true; });
      Object.keys(mem).forEach(function (k) {
        if (keep[k] || uploads[k]) return;
        URL.revokeObjectURL(mem[k]); delete mem[k]; tx('bild', 'readwrite', function (s) { return s.delete(k); }).catch(function () {});
      });
    }
  };
  root.Bilder = api;
})(this);
