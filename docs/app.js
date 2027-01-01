/* Espresso Dial-In – App (UI, lokale Datenhaltung, Sync mit Google Sheets) */
(function () {
  'use strict';

  var K = { db: 'edi1_db', out: 'edi1_outbox', set: 'edi1_settings', such: 'edi1_suche' };
  var L = window.Logic, B = window.Bilder;
  var FLAVORS = ['Schokolade', 'Nuss', 'Karamell', 'Rote Früchte', 'Steinobst', 'Zitrus', 'Floral', 'Würzig', 'Erdig', 'Rauchig', 'Gummiartig/Fehler'];
  var PROCESSES = [['', '–'], ['washed', 'Gewaschen'], ['natural', 'Natural'], ['honey', 'Honey'], ['anaerob', 'Anaerob'], ['mix', 'Gemischt']];
  var ROAST = ['', 'Hell', 'Hell-Mittel', 'Mittel', 'Mittel-Dunkel', 'Dunkel'];
  var BALANCE = [[-2, 'sehr sauer'], [-1, 'sauer'], [0, 'ausgewogen'], [1, 'bitter'], [2, 'sehr bitter']];

  var db, outbox, settings, seq;
  var st = { route: null, syncing: false, again: false, timer: null, form: null, sw: null, wake: null };

  /* ---------------- Hilfen ---------------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (m) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]; }); }
  function uid(p) { return p + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function num(v, d) { if (!isNum(v)) return '–'; var s = v.toFixed(d); return d ? s.replace(/\.?0+$/, '').replace('.', ',') : s; }
  function fixed(v, d) { return isNum(v) ? v.toFixed(d).replace('.', ',') : '–'; }
  function today() { var d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function daysSince(iso) { if (!iso) return null; var t = new Date(iso.slice(0, 10) + 'T00:00:00'); var d = Math.floor((Date.now() - t.getTime()) / 864e5); return d >= 0 ? d : null; }
  function ageText(days) { if (days === null) return ''; if (days < 14) return days + (days === 1 ? ' Tag' : ' Tage'); return num(days / 7, 1) + ' Wochen'; }
  function localDT(iso) { var d = new Date(iso); if (isNaN(d)) return ''; return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  function parseNum(v) { if (v === '' || v == null) return null; var n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : null; }

  /* Rückmeldung als Zeile dort, wo gerade gearbeitet wird */
  function toast(msg, err) {
    st.msg = { text: msg, err: !!err, until: Date.now() + (err ? 10000 : 6000) };
    clearTimeout(toast.h); toast.h = setTimeout(showMsg, err ? 10100 : 6100);
    showMsg();
  }
  function showMsg() {
    var m = st.msg && Date.now() < st.msg.until ? st.msg : null;
    var open = document.documentElement.classList.contains('offen');
    [['#msg', !open], ['#blatt-msg', open]].forEach(function (x) { var el = $(x[0]); if (!el) return; el.textContent = m && x[1] ? m.text : ''; el.className = 'meldung' + (m && m.err ? ' err' : ''); });
    if (!m) st.msg = null;
  }

  /* ---------------- Speicher ---------------- */
  function load() {
    try { db = JSON.parse(localStorage.getItem(K.db)) || null; } catch (e) { db = null; }
    try { outbox = JSON.parse(localStorage.getItem(K.out)) || []; } catch (e) { outbox = []; }
    try { settings = JSON.parse(localStorage.getItem(K.set)) || {}; } catch (e) { settings = {}; }
    if (!db) db = {};
    L.TABLES.forEach(function (t) { db[t] = db[t] || []; });
    seq = outbox.reduce(function (m, o) { return Math.max(m, o.seq || 0); }, 0);
    if (settings.smallerIsFiner === undefined || !settings.migFiner) { settings.smallerIsFiner = true; settings.migFiner = true; }
    if (!all('Equipment').length) {
      put('Equipment', { id: 'eq_machine', type: 'machine', name: 'Profitec Go', grindStep: null, notes: '', active: true, createdAt: new Date().toISOString() });
      put('Equipment', { id: 'eq_grinder1', type: 'grinder', name: 'Varia VS3', grindStep: 0.05, notes: '', active: true, createdAt: new Date().toISOString() });
    }
    if (!settings.grinderId) settings.grinderId = 'eq_grinder1';
    if (!settings.machineId) settings.machineId = 'eq_machine';
    if (!settings.migFirstDrop) {
      var pm = get('Equipment', 'eq_machine');
      if (pm && !isNum(pm.firstDropS)) put('Equipment', { id: pm.id, firstDropS: 10 }, { noSync: true });
      settings.migFirstDrop = true;
    }
    saveSettings();
  }
  function saveDb() { localStorage.setItem(K.db, JSON.stringify(db)); localStorage.setItem(K.out, JSON.stringify(outbox)); }
  function saveSettings() { localStorage.setItem(K.set, JSON.stringify(settings)); }

  function all(t) { return db[t].filter(function (r) { return !r.deleted; }); }
  function get(t, id) { if (!id) return null; for (var i = 0; i < db[t].length; i++) if (db[t][i].id === id) return db[t][i].deleted ? null : db[t][i]; return null; }
  function enqueue(t, row) {
    outbox = outbox.filter(function (o) { return !(o.table === t && o.row.id === row.id); });
    outbox.push({ seq: ++seq, table: t, row: row });
  }
  function put(t, row, opts) {
    row.updatedAt = Date.now();
    var i = db[t].findIndex(function (r) { return r.id === row.id; });
    if (i >= 0) db[t][i] = Object.assign({}, db[t][i], row); else db[t].push(row);
    enqueue(t, i >= 0 ? db[t][i] : row);
    saveDb();
    if (!(opts && opts.noSync)) scheduleSync();
    return row;
  }
  function remove(t, id) { var r = get(t, id); if (r) put(t, { id: id, deleted: true }); }

  /* ---------------- Abgeleitete Daten ---------------- */
  function shotsOf(beanId) { return all('Shots').filter(function (s) { return s.beanId === beanId; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; }); }
  function refShot(bean) { return get('Shots', bean.referenceShotId) || shotsOf(bean.id)[0] || null; }
  function bagsOf(beanId) { return all('Bags').filter(function (b) { return b.beanId === beanId; }).sort(function (a, b) { return (a.roastDate || a.createdAt) < (b.roastDate || b.createdAt) ? 1 : -1; }); }
  function currentBag(beanId) { var bs = bagsOf(beanId); return bs.find(function (b) { return b.status !== 'leer'; }) || bs[0] || null; }
  function openSession(beanId) { return all('Sessions').find(function (s) { return s.beanId === beanId && s.status === 'offen'; }) || null; }
  function grinder() { return get('Equipment', settings.grinderId) || all('Equipment').find(function (e) { return e.type === 'grinder'; }) || null; }
  function machine() { return get('Equipment', settings.machineId) || all('Equipment').find(function (e) { return e.type === 'machine'; }) || null; }
  function firstDrop() { var m = machine(); return m && isNum(m.firstDropS) ? m.firstDropS : null; }
  function grindStep() { var g = grinder(); return (g && g.grindStep) || 0.05; }
  function lastActivity(bean) { var s = shotsOf(bean.id)[0]; return Math.max(bean.updatedAt || 0, s ? new Date(s.createdAt).getTime() : 0); }
  function shotsById() { var m = {}; db.Shots.forEach(function (s) { m[s.id] = s; }); return m; }
  function sps() { var g = grinder(); return g ? L.secondsPerStep(db.Shots, g.id, grindStep(), settings.smallerIsFiner) : null; }

  /* ---------------- Bilder und Suche ---------------- */
  function api(body) {
    return fetch(settings.apiUrl, { method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(Object.assign({ token: settings.token }, body)) })
      .catch(function (e) { e.offline = true; throw e; })
      .then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) { if (!j.ok) throw new Error(j.error || 'Fehler'); return j; });
  }
  function can(what) { return configured() && !!(settings.features && settings.features[what]); }
  function picList() { return all('Beans').map(function (b) { return { beanId: b.id, key: b.imageUrl || '' }; }).concat(all('Vorschlaege').map(function (t) { return { beanId: t.id, key: t.imageUrl || '' }; })); }
  function loadPics() { if (can('images')) { B.upload(); B.ensure(picList()); } }
  /* Nur die Bildfelder tauschen, damit unter dem Finger nichts springt */
  function refreshPics(beanId) {
    document.querySelectorAll('[data-bild]').forEach(function (el) { var b = get('Beans', el.dataset.bild) || get('Vorschlaege', el.dataset.bild); if (b && (!beanId || b.id === beanId)) el.outerHTML = pic(b, el.dataset.art); });
    var c = $('#bohnenbild'), o = st.route && st.route.name === 'bean' ? get('Beans', st.route.id) : null;
    if (c && o && (!beanId || o.id === beanId) && !typing()) c.innerHTML = picCard(o);
  }
  function setPic(b, key) {
    st.picUndo = { id: b.id, old: b.imageUrl || '', gone: key === 'kein' };
    put('Beans', { id: b.id, imageUrl: key }); st.picOpen = false; st.picLink = ''; st.picMsg = null;
    if (can('images')) B.ensure([{ beanId: b.id, key: key }], true);
    render();
  }
  /* Stand der Suche kommt mit jedem Abgleich: { bohnenId: { at, n, s } } */
  function loadSearch() { try { st.search = JSON.parse(localStorage.getItem(K.such)) || {}; } catch (e) { st.search = {}; } }
  function saveSearch(x) { st.search = x || {}; localStorage.setItem(K.such, JSON.stringify(st.search)); watchSearch(); }
  function searching(x) { return !!x && x.s === 'laeuft'; }
  /* Läuft eine Suche, kurz nachfragen, solange die App offen ist (höchstens 30 Minuten) */
  function watchSearch() {
    clearTimeout(st.searchTimer);
    var on = Object.keys(st.search).some(function (id) { return searching(st.search[id]) && Date.now() - st.search[id].at < 18e5; });
    if (on) st.searchTimer = setTimeout(function () { if (document.visibilityState === 'visible') syncNow(); }, 60000);
  }

  /* ---------------- Sync ---------------- */
  function setStatus(kind, text) {
    var el = $('#sync-status');
    var pend = outbox.length;
    var map = { local: ['', 'Kein Sheet verbunden'], busy: ['busy', 'Wird abgeglichen'], ok: ['ok', 'Im Sheet gespeichert'], pending: ['busy', pend + ' noch offen'], err: ['err', (text || 'Offline') + (pend ? ', ' + pend + ' offen' : '')] };
    var m = map[kind] || map.local;
    el.className = 'sync ' + m[0]; el.textContent = m[1];
  }
  function configured() { return !!(settings.apiUrl && settings.token); }
  function scheduleSync() {
    if (!configured()) { setStatus('local'); return; }
    setStatus('pending');
    clearTimeout(st.timer); st.timer = setTimeout(syncNow, 1200);
  }
  function syncNow(manual) {
    if (!configured()) { setStatus('local'); if (manual === true) toast('Noch kein Google Sheet verbunden. Das geht unter Einstellungen, Daten.', true); return Promise.resolve(); }
    if (st.syncing) { st.again = true; return Promise.resolve(); }
    st.syncing = true; setStatus('busy');
    var batch = outbox.slice();
    var sent = {}; batch.forEach(function (o) { sent[o.seq] = true; });
    return api({ action: 'sync', changes: batch.map(function (o) { return { table: o.table, row: o.row }; }) })
      .then(function (j) {
        outbox = outbox.filter(function (o) { return !sent[o.seq]; });
        var pending = {};
        outbox.forEach(function (o) { (pending[o.table] = pending[o.table] || {})[o.row.id] = true; });
        var res = L.mergeServer(db, j.data, pending);
        db = res.db;
        res.requeue.forEach(function (q) { enqueue(q.table, q.row); });
        saveDb();
        settings.lastSync = Date.now(); settings.features = j.features || {}; saveSettings();
        saveSearch(j.search); loadPics();
        if (can('images')) B.prune(db.Beans.concat(db.Vorschlaege).map(function (b) { return { beanId: b.id, key: b.imageUrl || '' }; }).concat(st.picUndo ? [{ beanId: st.picUndo.id, key: st.picUndo.old }] : []));
        st.syncing = false;
        if (outbox.length) { setStatus('pending'); if (res.requeue.length && !st.requeued) { st.requeued = true; return syncNow(); } }
        else setStatus('ok');
        st.requeued = false;
        if (manual === true) toast('Abgeglichen um ' + clock(Date.now()) + ' Uhr.');
        if (!isFormRoute() && !typing()) render();
        if (st.again) { st.again = false; return syncNow(); }
      })
      .catch(function (e) {
        st.syncing = false;
        var msg = /autorisiert/.test(e.message) ? 'Token falsch' : 'Offline';
        setStatus('err', msg);
        if (manual === true) toast('Abgleich fehlgeschlagen: ' + e.message + '. Deine Daten bleiben auf dem iPhone.', true);
      });
  }
  function isFormRoute() { return st.route && /^(shot|beanEdit|beanNew|settings)$/.test(st.route.name); }
  /* Nach einem Abgleich nur neu zeichnen, wenn gerade nichts eingegeben wird */
  function typing() { var a = document.activeElement; return !!a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); }

  /* ---------------- Routing ---------------- */
  /* Fünf Tabs liegen als Seite im Hintergrund, Bohne und Shot öffnen als Fenster von unten. */
  var TABS = { home: ['#/', 'Start', 'nav-home'], list: ['#/beans', 'Bohnen', 'nav-list'], shots: ['#/shots', 'Shots', 'nav-shots'], report: ['#/report', 'Report', 'nav-report'], settings: ['#/settings', 'Einstellungen', 'nav-settings'] };
  function parseRoute() {
    var h = location.hash.replace(/^#\/?/, '');
    var parts = h.split('?'); var path = parts[0].split('/'); var q = {};
    (parts[1] || '').split('&').forEach(function (kv) { if (kv) { var p = kv.split('='); q[p[0]] = decodeURIComponent(p[1] || ''); } });
    if (path[0] === 'bean' && path[2] === 'edit') return { name: 'beanEdit', id: path[1], q: q };
    if (path[0] === 'bean' && path[1]) return { name: 'bean', id: path[1], q: q };
    if (path[0] === 'tips') return { name: 'tips', q: q };
    if (path[0] === 'tip' && path[1]) return { name: 'tip', id: path[1], q: q };
    if (path[0] === 'new-bean') return { name: 'beanNew', q: q };
    if (path[0] === 'shot' || path[0] === 'brew') return { name: 'shot', q: q };
    if (path[0] === 'session' && path[1]) { var s = get('Sessions', path[1]); if (s) return { name: 'bean', id: s.beanId, q: q }; }
    if (path[0] === 'settings') return { name: 'settings', q: q };
    if (path[0] === 'shots') return { name: 'shots', q: q };
    if (path[0] === 'beans') return { name: 'list', q: q };
    if (path[0] === 'report') return { name: 'report', q: q };
    return { name: 'home', q: q };
  }
  function go(hash) { if (location.hash === hash || (hash === '#/' && !location.hash)) render(); else location.hash = hash; }

  function openDetails(root) { var o = {}; [].forEach.call(root.querySelectorAll('details'), function (d, i) { o[d.dataset.k || i] = d.open; }); return o; }
  function restoreDetails(root, o) { [].forEach.call(root.querySelectorAll('details'), function (d, i) { var k = d.dataset.k || i; if (o[k] !== undefined) d.open = o[k]; }); }

  function renderBase(r) {
    var same = st.base && st.base.name === r.name, el = $('#view');
    var y = window.scrollY;
    st.open = st.open || {}; if (st.base && el.innerHTML) st.open[st.base.name] = openDetails(el);
    if (!same) st.dot = null;
    st.base = { name: r.name, hash: r.name === 'shots' && r.q.bean ? '#/shots?bean=' + encodeURIComponent(r.q.bean) : TABS[r.name][0], q: r.q };
    el.innerHTML = '<div id="msg" class="meldung" role="status"></div>' +
      { home: viewHome, list: viewList, shots: function () { return viewShots(r.q); }, report: viewReport, settings: viewSettings }[r.name]();
    if (st.open[r.name]) restoreDetails(el, st.open[r.name]);
    $('#title').textContent = TABS[r.name][1];
    Object.keys(TABS).forEach(function (k) {
      var b = $('#' + TABS[k][2]); b.classList.toggle('on', k === r.name);
      if (k === r.name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    document.body.classList.toggle('ohnestatus', r.name === 'settings');
    document.body.classList.toggle('mitknopf', r.name === 'home' || r.name === 'shots');
    window.scrollTo(0, same ? y : 0);
  }

  function render() {
    stopStopwatch();
    var prev = st.route, r = st.route = parseRoute(); keepUndo(r);
    if (st.refUndo && (!prev || prev.name !== r.name || prev.id !== r.id)) st.refUndo = null;
    var root = document.documentElement;
    if (TABS[r.name]) {
      root.classList.remove('offen'); $('#blatt').innerHTML = ''; st.from = null; st.picUndo = null;
      renderBase(r); showMsg(); return;
    }
    var bean = null, shot = null, tip = null;
    if (r.name === 'tip') { tip = get('Vorschlaege', r.id); if (!tip) return go('#/tips'); }
    if (r.name === 'bean' || r.name === 'beanEdit') { bean = get('Beans', r.id); if (!bean) return go('#/beans'); }
    if (r.name === 'shot' && r.q.edit) { shot = get('Shots', r.q.edit); if (!shot) return go('#/shots'); }
    renderBase(st.base || { name: r.name === 'shot' ? 'home' : 'list', q: {} });
    // Schließen führt dorthin zurück, wo das Fenster aufging
    if (r.name === 'shot' && !(prev && prev.name === 'shot')) st.from = prev && prev.name === 'bean' ? '#/bean/' + prev.id : prev && /^tips?$/.test(prev.name) ? '#/tips' : null;
    if (r.name === 'tip' && !(prev && prev.name === 'tip')) st.tipFrom = prev && prev.name === 'tips' ? '#/tips' : null;
    var el = $('#blatt'), same = prev && prev.name === r.name && prev.id === r.id && el.innerHTML && /^(bean|tips?)$/.test(r.name);
    if (prev && prev.name === 'tips' && el.innerHTML) st.tipsY = $('.inhalt', el).scrollTop;
    var y = same ? $('.inhalt', el).scrollTop : 0, open = same ? openDetails(el) : {};
    if (!same) { st.sel = null; st.dot = null; st.picOpen = false; st.picUndo = null; st.picLink = ''; st.picMsg = null; }
    var v = r.name === 'bean' ? viewBean(bean) : r.name === 'shot' ? viewShot(r.q, shot) : r.name === 'tips' ? viewTips() : tip ? viewTip(tip) : viewBeanForm(bean);
    st.back = r.name === 'beanEdit' ? '#/bean/' + bean.id : r.name === 'shot' && st.from ? st.from : tip && st.tipFrom ? st.tipFrom : st.base.hash;
    el.innerHTML = '<div class="griff"></div><div class="bkopf"><div class="wachs"><h2 id="blatt-titel" class="z">' + esc(v.title) + '</h2>' + (v.sub ? '<div class="klein">' + esc(v.sub) + '</div>' : '') + '</div>' +
      '<button class="rund" data-action="close" aria-label="Schließen">' + icon('M5 5l14 14M19 5L5 19') + '</button></div>' +
      '<div class="inhalt">' + v.body + '</div><div class="fuss"><div id="blatt-msg" class="meldung" role="status"></div>' + (v.foot || '') + '</div>';
    root.classList.add('offen');
    if (same) { restoreDetails(el, open); $('.inhalt', el).scrollTop = y; } else el.focus({ preventScroll: true });
    if (r.name === 'tips' && prev && prev.name === 'tip') $('.inhalt', el).scrollTop = st.tipsY || 0;
    if (r.name === 'shot') { updateRatio(); showTime(); }
    st.dirty = false;
    showMsg();
  }
  function icon(d) { return '<svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="' + d + '"/></svg>'; }

  /* ---------------- Gemeinsame Bausteine ---------------- */
  var ARROW = '<span class="pfeil" aria-hidden="true">›</span>';
  function gr(v) { if (!isNum(v)) return '–'; var s = v.toFixed(2).replace(/0$/, ''); return s.replace('.', ','); }
  function clock(iso) { var d = new Date(iso); return d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); }
  function dayText(iso) {
    var d = new Date(iso), a = new Date(d), b = new Date(); a.setHours(0, 0, 0, 0); b.setHours(0, 0, 0, 0);
    var n = Math.round((b - a) / 864e5);
    if (n === 0) return 'Heute'; if (n === 1) return 'Gestern';
    var t = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][d.getDay()] + ' ' + String(d.getDate()).padStart(2, '0') + '.' + String(d.getMonth() + 1).padStart(2, '0') + '.';
    return d.getFullYear() === b.getFullYear() ? t : t + d.getFullYear();
  }
  function imported(s) { return String(s.source || '').indexOf('import') === 0; }
  /* Fließzeit ab dem ersten Tropfen. Importierte Shots kennen nur eine Gesamtzeit. */
  function flowOf(s) {
    if (!s || !isNum(s.timeS)) return null;
    var fd = isNum(s.firstDropS) ? s.firstDropS : (imported(s) ? null : firstDrop() || 0);
    return fd === null ? null : Math.max(0, L.round(s.timeS - fd, 1));
  }
  function timeText(s) { var f = flowOf(s); return f !== null ? num(f, 1) + ' s' : isNum(s.timeS) ? num(s.timeS, 1) + ' s gesamt' : '–'; }
  function verdict(f) {
    if (f === null) return { word: 'ohne Zeit', cls: '' };
    var T = L.TARGET;
    if (f >= T.tMin && f <= T.tMax) return { word: 'im Zielbereich', cls: 'gut' };
    var near = f < T.tMin ? T.tMin - f <= 2 : f - T.tMax <= 2;
    return { word: (near ? 'knapp ' : '') + (f < T.tMin ? 'zu schnell' : 'zu langsam'), cls: 'acht' };
  }
  function drinkText(s) { return s.drink === 'milk' ? 'mit Milch' : s.drink === 'espresso' ? 'pur' : ''; }
  function scale(f, id) {
    var p = f === null ? 0 : Math.max(3, Math.min(97, (f - 10) / 40 * 100));
    return '<div class="skala" aria-hidden="true"><div class="bahn"><i></i><i></i><i></i></div><span class="marke"' + (id ? ' id="' + id + '"' : '') + ' style="left:' + p + '%' + (f === null ? ';display:none' : '') + '"></span>' +
      '<div class="worte"><span>zu schnell</span><span>' + L.TARGET.tMin + ' bis ' + L.TARGET.tMax + ' s</span><span>zu langsam</span></div></div>';
  }
  function three(r) {
    return '<div class="drei"><div><div class="klein">Mahlgrad</div><div class="z">' + gr(r.grind) + '</div></div><div><div class="klein">Bohnen</div><div class="z">' + num(r.doseIn, 1) + (isNum(r.doseIn) ? ' g' : '') +
      '</div></div><div><div class="klein">Espresso</div><div class="z">' + num(r.yieldOut, 1) + (isNum(r.yieldOut) ? ' g' : '') + '</div></div></div>';
  }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(label) + '</option>'; }
  function field(label, inner) { return '<label class="feld">' + esc(label) + inner + '</label>'; }
  function unique(a) { var s = {}; return a.filter(function (x) { if (!x || s[x]) return false; s[x] = 1; return true; }).sort(); }
  function head(t, right) { return '<div class="abschnitt"><h2 class="titel">' + esc(t) + '</h2>' + (right || '') + '</div>'; }
  function lower(t) { return t.replace('Heute', 'heute').replace('Gestern', 'gestern'); }
  function count(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function byNew(a, b) { return a.createdAt < b.createdAt ? 1 : -1; }
  function runningSessions() { return all('Sessions').filter(function (s) { return s.status === 'offen' && get('Beans', s.beanId); }); }
  function shotsOfSession(id) { return all('Shots').filter(function (x) { return x.sessionId === id; }).sort(byNew); }
  /* Gelöschtes bleibt ohne Zeitlimit an seinem Platz stehen, bis man die Ansicht verlässt */
  function keepUndo(r) {
    var u = st.undo; if (!u) return;
    var tab = !!TABS[r.name], key = r.name + '|' + (r.id || '');
    if (!u.at) { u.at = key; u.tab = tab; } else if (u.at !== key && (tab || (!u.tab && r.name === 'bean'))) st.undo = null;
  }
  function withUndo(t, rows) { var u = st.undo; if (!u || u.table !== t) return rows; var r = db[t].find(function (x) { return x.id === u.id && x.deleted; }); return r ? rows.concat([r]) : rows; }
  function undoRow(text) { return '<div class="zeile"><span class="wachs">' + esc(text) + '</span><button class="pille" data-action="undo">Rückgängig</button></div>'; }

  /* Packung der Sorte. Der Name steht immer daneben, deshalb für die Vorlesehilfe versteckt. art: '' | 'm' | 'l' */
  function pic(b, art) {
    var u = b && B.url(b.id, b.imageUrl), z = b ? B.state(b.id, b.imageUrl) : 'ohne', load = z === 'laedt' || (z === 'wartet' && can('images') && navigator.onLine);
    return '<span class="pbild ' + (art || '') + (u ? '' : load ? ' laedt' : ' leerb') + '" data-bild="' + esc(b ? b.id : '') + '" data-art="' + (art || '') + '" aria-hidden="true">' +
      (u ? '<img src="' + u + '" alt="">' : load ? '' : icon('M6 3h12l-1 4 2 4v10H5V11l2-4zM7 7h10')) + '</span>';
  }
  /* Kopf im Fenster der Bohne: Bild groß, Geschmack, Bild ändern klappt an Ort und Stelle auf */
  function picCard(b) {
    var z = B.state(b.id, b.imageUrl), has = B.isImage(b.imageUrl), u = st.picUndo && st.picUndo.id === b.id ? st.picUndo : null, open = st.picOpen === b.id, x = st.search[b.id];
    var note = z === 'fehler' ? 'Das Bild ließ sich nicht laden.' : has && z === 'wartet' && !can('images') ? 'Das Bild kommt, sobald das Google-Script aktualisiert ist.' : has && z === 'wartet' ? 'Das Bild kommt, sobald du wieder Netz hast.' : '';
    var h = '<section class="karte"><div class="reihe kopfbild">' + pic(b, 'l') + '<div class="neben"><div class="klein">Geschmack laut Rösterei</div><p>' + esc(b.roasterNotes || (searching(x) ? 'wird gesucht' : '–')) + '</p>' +
      (note ? '<p class="klein" style="margin-top:4px">' + note + '</p>' : '') +
      '<button class="link" data-action="picToggle" data-id="' + esc(b.id) + '" aria-expanded="' + open + '">' + (open ? 'Auswahl schließen' : has ? 'Bild ändern ›' : 'Bild hinzufügen ›') + '</button></div></div>';
    if (open) h += '<div class="felder trenn" style="margin-top:12px;padding-top:12px">' + (z === 'fehler' ? '<button class="link voll" data-action="picRetry" data-id="' + esc(b.id) + '">Bild noch einmal laden ›</button>' : '') +
      '<label class="pille breit datei">Foto machen oder auswählen<input type="file" accept="image/*" data-change="picFile" data-id="' + esc(b.id) + '"></label>' +
      '<div>' + field('Oder Link zur Produktseite oder zum Bild', '<input id="pic-link" class="eingabe" type="url" inputmode="url" autocapitalize="off" autocomplete="off" placeholder="https://" data-input="picLink" value="' + esc(st.picLink || '') + '">') +
      '<button class="link" data-action="picLink" data-id="' + esc(b.id) + '">Bild von dort übernehmen ›</button></div>' +
      (has ? '<button class="link rot" data-action="picRemove" data-id="' + esc(b.id) + '">Bild entfernen</button>' : '') + '</div>';
    if (st.picMsg) h += '<p class="meldung err" role="alert" style="padding:8px 0 0">' + esc(st.picMsg) + '</p>';
    if (u) h += '<div class="zeile trenn" style="margin-top:12px;padding-bottom:0" role="status"><span class="wachs">' + (u.gone ? 'Bild entfernt' : 'Bild geändert') + '</span><button class="pille" data-action="picUndo">Zurückholen</button></div>';
    return h + '</section>';
  }
  /* Suche nach Angaben: was läuft, seit wann, wie lange, wo steht es danach */
  function searchCard(b) {
    var x = st.search[b.id]; if (!x) return '';
    var min = (Date.now() - x.at) / 6e4, again = '<button class="link" data-action="search" data-id="' + esc(b.id) + '">Noch einmal suchen ›</button>', t, p, btn = '';
    if (x.s === 'laeuft' && min < 20) { t = 'Infos und Bild werden gesucht'; p = 'Seit ' + clock(x.at) + ' Uhr, das dauert meist wenige Minuten. Du kannst die App schließen. Danach stehen die Angaben hier unter „Über die Bohne“.'; }
    else if (x.s === 'laeuft') { t = 'Die Suche dauert länger als sonst'; p = 'Gestartet ' + dayText(x.at).replace('Heute', 'heute').replace('Gestern', 'gestern') + ' um ' + clock(x.at) + ' Uhr. Deine eigenen Angaben sind gespeichert.'; btn = again; }
    else if (x.s === 'nichts') { t = 'Online nichts Passendes gefunden'; p = 'Trag die Angaben selbst ein, wenn du magst. Steht die Rösterei dabei, klappt die Suche besser.'; btn = again; }
    else { t = 'Die Suche ist nicht gestartet'; p = 'Deine eigenen Angaben sind gespeichert.'; btn = again; }
    return '<section class="karte" role="status"><h3 class="titel">' + t + '</h3><p class="klein" style="margin-top:4px">' + p + '</p>' + btn + '</section>';
  }

  /* Eine Zeile je Shot, ganze Zeile öffnet das Bearbeiten */
  function shotLine(s, mode) {
    if (s.deleted) return undoRow('Shot gelöscht');
    var b = get('Beans', s.beanId) || { name: 'Gelöschte Bohne' };
    var ref = b.referenceShotId === s.id && mode === 'bean';
    var when = (mode === 'day' ? '' : dayText(s.createdAt) + ', ') + clock(s.createdAt);
    var top = mode === 'day' ? when + ', ' + b.name : when;
    var bal = BALANCE.filter(function (x) { return x[0] === s.balance; }).map(function (x) { return x[1]; })[0];
    var sub = ['Mahlgrad ' + gr(s.grind), mode === 'home' ? b.name : '', mode === 'home' ? '' : drinkText(s), mode === 'bean' && bal ? bal : '', ref ? 'dein Rezept' : '', imported(s) && mode !== 'home' ? 'importiert' : ''].filter(Boolean).join(', ');
    return '<button class="zeile" data-action="nav" data-to="#/shot?edit=' + esc(s.id) + '">' + (mode === 'bean' ? '' : pic(b.id ? b : null)) + '<span class="wachs"><span class="block fett kurz">' + esc(top) + '</span><span class="block klein kurz">' + esc(sub) + '</span></span>' +
      '<span class="wert"><span class="z">' + timeText(s) + '</span><span class="klein">Note ' + num(s.rating, 1) + '</span></span>' + ARROW + '</button>';
  }

  /* ---------------- Ansicht: Start ---------------- */
  function rotation() {
    var beans = all('Beans').filter(function (b) { return !b.archived; });
    var dd = beans.find(function (b) { return b.isDailyDriver; }) || null;
    var others = beans.filter(function (b) { return b !== dd && b.inUse; });
    others.sort(function (a, b) { return lastActivity(b) - lastActivity(a); });
    return { dd: dd, others: others };
  }
  function mainBeans() {
    var run = runningSessions().map(function (s) { return get('Beans', s.beanId); }), dd = rotation().dd;
    return run.concat(dd && run.indexOf(dd) < 0 ? [dd] : []);
  }
  /* ---------------- Antworten aus den Shots einer Bohne ---------------- */
  var BAL = { '-2': 'sehr sauer', '-1': 'sauer', '0': 'ausgewogen', '1': 'bitter', '2': 'sehr bitter' };
  function hitS(f) { return f >= L.TARGET.tMin && f <= L.TARGET.tMax; }
  /* Shots mit bekannter Fließzeit, älteste zuerst, höchstens die letzten 30 */
  function timed(b) { return shotsOf(b.id).filter(function (s) { return flowOf(s) !== null && isNum(s.grind); }).slice(0, 30).reverse(); }
  /* Gleiche Einstellung heißt gleicher Mahlgrad und (fast) gleiche Mengen */
  function sameSet(a, b) {
    var near = function (x, y, d) { return !isNum(x) || !isNum(y) || Math.abs(x - y) <= d + 1e-9; };
    return Math.abs(a.grind - b.grind) < .001 && near(a.yieldOut, b.yieldOut, 1) && near(a.doseIn, b.doseIn, .2);
  }
  function times(n) { return n === 1 ? 'einmal' : n === 2 ? 'zweimal' : n === 3 ? 'dreimal' : n + '-mal'; }
  function secs(list) {
    var f = list.map(flowOf).sort(function (x, y) { return x - y; }).map(function (x) { return num(x, 0); });
    return f[0] === f[f.length - 1] ? f[0] : f[0] + (f.length === 2 ? ' und ' : ' bis ') + f[f.length - 1];
  }
  /* Passt die Einstellung? Antwort und Satz zum letzten Shot */
  function setAnswer(list, last) {
    var f = flowOf(last), v = verdict(f), same = list.filter(function (s) { return sameSet(s, last); }), hits = same.filter(function (s) { return hitS(flowOf(s)); }).length, n = same.length;
    var off = f < L.TARGET.tMin ? 'zu schnell' : 'zu langsam', how = 'Mahlgrad ' + gr(last.grind) + (isNum(last.yieldOut) ? ' mit ' + num(last.yieldOut, 1) + ' g Espresso' : '');
    var rate = hits + ' von ' + n + ' Shots mit ' + how + (hits === 1 ? ' lag' : ' lagen') + ' im Zielbereich.';
    if (v.cls !== 'gut') return n >= 3 && hits / n >= .6 ? { t: 'Meistens, zuletzt ' + off, p: rate } : { t: 'Noch nicht, zuletzt ' + off, p: how + ' lief ' + num(f, 1) + ' Sekunden.' };
    if (last.balance) return { t: 'Die Zeit ja, der Geschmack nicht', p: 'Der letzte Shot lief ' + num(f, 1) + ' Sekunden, schmeckte aber ' + BAL[last.balance] + '.' };
    var miss = isNum(last.balance) ? '' : ' Beim letzten Shot fehlt noch der Geschmack.';
    if (n === 1) {
      var o = list.filter(function (s) { return s.grind === last.grind && !sameSet(s, last) && !hitS(flowOf(s)); }).pop();
      return { t: 'Ja, aber erst einmal getroffen', p: how + ' passte.' + (o && isNum(o.yieldOut) && o.yieldOut !== last.yieldOut ? ' Mit ' + num(o.yieldOut, 1) + ' g lief derselbe Mahlgrad ' + num(flowOf(o), 1) + ' Sekunden.' : '') + miss };
    }
    return hits === n ? { t: 'Ja, schon ' + times(n) + ' getroffen', p: 'Alle ' + n + ' Shots mit ' + how + ' lagen im Zielbereich.' + miss } : { t: hits / n >= .6 ? 'Ja, meistens' : 'Zuletzt ja, noch nicht sicher', p: rate + miss };
  }
  /* Rezept hat nie getroffen, der letzte Shot schon: einmal fragen. „Nein“ gilt für genau diesen Shot. */
  function refAsk(b) {
    var u = st.refUndo; if (u && u.id === b.id) return '<section class="karte"><div class="zeile" style="padding:0" role="status"><span class="wachs">' + (u.kept ? 'Dein Rezept bleibt' : 'Dein Rezept ist jetzt Mahlgrad ' + gr((refShot(b) || {}).grind)) + '</span><button class="pille" data-action="refUndo">Rückgängig</button></div></section>';
    var ref = get('Shots', b.referenceShotId), list = timed(b), last = list[list.length - 1];
    if (!ref || !last || openSession(b.id) || isNum(b.nextGrind) || flowOf(ref) === null || !isNum(ref.grind) || last.id !== (shotsOf(b.id)[0] || {}).id) return '';
    if (sameSet(ref, last) || !hitS(flowOf(last)) || last.balance !== 0 || (last.rating || 0) < (ref.rating || 0) || (settings.keepRef || {})[b.id] === last.id) return '';
    var old = list.filter(function (s) { return sameSet(s, ref); }); if (!old.length || old.some(function (s) { return hitS(flowOf(s)); })) return '';
    var g = ref.grind !== last.grind, name = function (s) { return gr(s.grind) + (g ? '' : ' mit ' + num(s.yieldOut, 1) + ' g'); };
    var fast = old.filter(function (s) { return flowOf(s) < L.TARGET.tMin; }).length, off = fast === old.length ? 'zu schnell' : fast ? 'am Zielbereich vorbei' : 'zu langsam';
    return '<section class="frage"><h3 class="titel">' + name(last) + ' als dein Rezept übernehmen?</h3><p style="margin:4px 0 12px">Gespeichert ist ' + name(ref) + '. Damit lief er ' + times(old.length) + ' ' + off + ', ' + secs(old) + ' Sekunden.</p>' +
      '<button class="pille breit" data-action="refTake" data-id="' + esc(b.id) + '" data-shot="' + esc(last.id) + '">Ja, ' + gr(last.grind) + (isNum(last.yieldOut) ? ' mit ' + num(last.yieldOut, 1) + ' g' : '') + '</button><button class="link voll" style="text-align:center" data-action="refKeep" data-id="' + esc(b.id) + '" data-shot="' + esc(last.id) + '">Nein, ' + name(ref) + ' behalten</button></section>';
  }
  function bagLeft(b) { return L.stock({ Beans: [b], Bags: db.Bags, Shots: db.Shots }, Date.now()); }
  function bagText(b) {
    var x = bagLeft(b), g = currentBag(b.id); if (!x) return null;
    var left = Math.round(x.grams / 10) * 10, a = g ? daysSince(g.roastDate) : null;
    return { t: x.shots ? 'Noch etwa ' + count(x.shots, 'Shot', 'Shots') + ' in der Packung' : 'Die Packung ist wohl leer', p: ['rund ' + left + (g && isNum(g.weightG) ? ' von ' + num(g.weightG, 0) : '') + ' g übrig', a !== null ? 'geröstet ' + (a ? 'vor ' + count(a, 'Tag', 'Tagen') : 'heute') : ''].filter(Boolean).join(', ') };
  }

  /* ---------------- Punktbilder ---------------- */
  /* Tippen wählt den nächsten Punkt, die Pfeile gehen der Reihe nach. st.dot = { k: Bild, i: Shot } */
  function dotPick(k, list) { var i = st.dot && st.dot.k === k ? list.findIndex(function (s) { return s.id === st.dot.i; }) : -1; return i < 0 ? list.length - 1 : i; }
  function dotLine(k, list, sel, text) {
    var arrow = function (d, i, label) { return '<button class="rund ohne" data-action="dotGo" data-k="' + k + '" data-i="' + (list[i] ? esc(list[i].id) : '') + '" data-dir="' + (label === 'Shot davor' ? 0 : 1) + '" aria-label="' + label + '"' + (list[i] ? '' : ' disabled') + '>' + icon(d) + '</button>'; };
    return '<div class="ablese">' + arrow('M15 5l-7 7 7 7', sel - 1, 'Shot davor') + '<span role="status">' + text + '</span>' + arrow('M9 5l7 7-7 7', sel + 1, 'Shot danach') + '</div>';
  }
  function shotSay(s) { var f = flowOf(s); return '<b>' + dayText(s.createdAt) + ', ' + clock(s.createdAt) + '</b> Mahlgrad ' + gr(s.grind) + ', ' + num(f, 1) + '\u00a0s, ' + (isNum(s.balance) ? BAL[s.balance] : verdict(f).word); }
  function dotSvg(k, h, label, inner) { return '<svg class="bild" data-action="dotTap" data-k="' + k + '" viewBox="0 0 324 ' + h + '" role="img" aria-label="' + esc(label) + '">' + inner + '</svg>'; }
  function dot(s, x, y, r, cls) { return '<circle data-i="' + esc(s.id) + '" cx="' + L.round(x, 1) + '" cy="' + L.round(y, 1) + '" r="' + r + '" class="' + cls + '"/>'; }
  function band(x, y, w, h) { return '<rect x="' + L.round(x, 1) + '" y="' + L.round(y, 1) + '" width="' + L.round(w, 1) + '" height="' + L.round(h, 1) + '" fill="var(--acc2)" stroke="var(--acc)" stroke-dasharray="3 3"/>'; }
  function secAxis(fl, lo, hi) {
    lo = Math.min(lo, Math.floor(Math.min.apply(null, fl) / 10) * 10); hi = Math.max(hi, Math.ceil(Math.max.apply(null, fl) / 10) * 10);
    var step = hi - lo > 60 ? 20 : 10, t = []; for (var v = Math.ceil(lo / step) * step; v <= hi; v += step) t.push(v);
    return { lo: lo, hi: hi, ticks: t };
  }
  function secTicks(ax, x, y) { return ax.ticks.map(function (v, i) { return '<text x="' + L.round(x(v), 1) + '" y="' + y + '" text-anchor="middle">' + v + (i === ax.ticks.length - 1 ? ' s' : '') + '</text>'; }).join(''); }
  /* Start: alle Shots auf einer Zeitachse, beschriftet mit dem Mahlgrad */
  function timeDots(b, all30) {
    var k = 'zeit-' + b.id, list = all30.slice(-12), sel = dotPick(k, list), ls = list.length - 1, fl = list.map(flowOf), T = L.TARGET, ax = secAxis(fl, 10, 50);
    var x = function (v) { return 10 + (v - ax.lo) / (ax.hi - ax.lo) * 296; }, used = [], lab = '';
    [sel, ls].concat(list.map(function (s, i) { return ls - i; })).forEach(function (i) {
      var px = x(fl[i]); if (used.some(function (u) { return Math.abs(u - px) < 26; })) return;
      used.push(px); lab += '<text x="' + L.round(px, 1) + '" y="30" text-anchor="middle" class="' + (i === sel ? 'stark' : 'mittel') + '">' + gr(list[i].grind) + '</text>';
    });
    return dotLine(k, list, sel, shotSay(list[sel])) + dotSvg(k, 90, 'Sekunden ab dem ersten Tropfen, ' + count(list.length, 'Shot', 'Shots') + '. Zuletzt ' + num(fl[ls], 1) + ' Sekunden, Zielbereich ' + T.tMin + ' bis ' + T.tMax + '.',
      band(x(T.tMin), 8, x(T.tMax) - x(T.tMin), 58) + '<line x1="10" x2="306" y1="47" y2="47" stroke="var(--line)" stroke-width="2"/>' +
      list.map(function (s, i) { return i === ls ? '' : dot(s, x(fl[i]), 47, 5, 'p' + (i === sel ? ' wahl' : '')); }).join('') + dot(list[ls], x(fl[ls]), 47, 8, 'p an' + (ls === sel && list.length > 1 && st.dot ? ' wahl' : '')) + lab + secTicks(ax, x, 84)) +
      '<div class="legende"><span><i></i>letzter Shot</span>' + (ls ? '<span><i class="grau"></i>früher, mit Mahlgrad</span>' : '') + '<span><i class="band"></i>Ziel ' + T.tMin + '–' + T.tMax + ' s</span></div>';
  }
  /* Bohne: je Mahlgrad, wie oft das Ziel getroffen wurde */
  function grindGroups(list) {
    var m = {}; list.forEach(function (s) { var g = L.round(s.grind, 2); (m[g] = m[g] || { g: g, s: [] }).s.push(s); });
    return Object.keys(m).map(function (k) {
      var o = m[k]; o.n = o.s.length; o.hit = o.s.filter(function (s) { return hitS(flowOf(s)); }).length; o.fast = o.s.filter(function (s) { return flowOf(s) < L.TARGET.tMin; }).length; o.slow = o.n - o.hit - o.fast; return o;
    }).sort(function (x, y) { return x.g - y.g; });
  }
  /* Vorsichtig gewichtet: 1 von 1 zählt weniger als 5 von 5 */
  function bestGrind(gs) { return gs.filter(function (o) { return o.hit; }).sort(function (x, y) { return (y.hit + 1) / (y.n + 2) - (x.hit + 1) / (x.n + 2) || y.hit - x.hit; })[0] || null; }
  function grindAnswer(list, gs, best) {
    if (!best) {
      var f = gs.reduce(function (n, o) { return n + o.fast; }, 0), n = list.length;
      return { t: 'Noch kein Treffer', p: f && f < n ? times(f).replace(/^e/, 'E').replace(/^z/, 'Z').replace(/^d/, 'D') + ' lief er zu schnell, ' + times(n - f) + ' zu langsam.' : n === 1 ? 'Der erste Shot lief ' + (f ? 'zu schnell.' : 'zu langsam.') : 'Alle ' + n + ' Shots liefen ' + (f ? 'zu schnell.' : 'zu langsam.') };
    }
    var g = gr(best.g), bad = best.s.filter(function (s) { return hitS(flowOf(s)) && s.balance; }).length, taste = bad ? ' ' + (best.hit === 1 ? 'Er schmeckte aber nicht ausgewogen.' : bad + ' davon ' + (bad === 1 ? 'schmeckte' : 'schmeckten') + ' nicht ausgewogen.') : '';
    if (best.n >= 3 && best.hit === best.n) return { t: g + ' trifft dein Ziel', p: 'Alle ' + best.n + ' Shots damit liefen ' + secs(best.s) + ' Sekunden.' + taste };
    var p = best.n === 1 ? 'Der eine Shot damit lag im Zielbereich, das ist noch nicht sicher.' : best.hit + ' von ' + best.n + ' Shots damit ' + (best.hit === 1 ? 'lag' : 'lagen') + ' im Zielbereich.';
    return { t: g + (best.n >= 3 && best.hit / best.n >= .6 ? ' trifft meistens' : ' passt bisher am ehesten'), p: p + taste };
  }
  function grindDots(b, list, gs, best) {
    var k = 'mahl-' + b.id, sel = dotPick(k, list), ls = list.length - 1, fl = list.map(flowOf), T = L.TARGET, ax = secAxis(fl, 20, 40), H = 176, lo = gs[0].g, hi = gs[gs.length - 1].g;
    if (ax.lo > 15) ax.lo = 15; if (ax.hi < 45) ax.hi = 45;
    var y = function (v) { return 10 + (ax.hi - v) / (ax.hi - ax.lo) * (H - 14); }, x = function (g) { return hi === lo ? 177 : 58 + (g - lo) / (hi - lo) * 238; };
    var gap = gs.reduce(function (m, o, i) { return i ? Math.min(m, x(o.g) - x(gs[i - 1].g)) : m; }, 60), jit = Math.min(9, gap / 3), at = {}, lab = '', lastX = -99;
    gs.forEach(function (o) {
      // Punkte mit fast gleicher Zeit nebeneinander statt übereinander
      var prev = -99, run = 0;
      o.s.slice().sort(function (p, q) { return flowOf(p) - flowOf(q); }).forEach(function (s) { var f = flowOf(s); run = f - prev < 2.6 ? run + 1 : 0; prev = f; at[s.id] = x(o.g) + [0, jit, -jit][run % 3]; });
      if (x(o.g) - lastX >= 28 || o === best) { lab += '<text x="' + L.round(x(o.g), 1) + '" y="' + (H + 18) + '" text-anchor="middle" class="' + (o === best ? 'stark' : 'mittel') + '">' + gr(o.g) + '</text>'; lastX = x(o.g); }
    });
    var word = settings.smallerIsFiner ? ['feiner', 'gröber'] : ['gröber', 'feiner'];
    return dotLine(k, list, sel, shotSay(list[sel])) + '<div class="klein">Sekunden ab dem ersten Tropfen</div>' + dotSvg(k, H + 34, 'Sekunden je Mahlgrad. ' + gs.map(function (o) { return 'Mahlgrad ' + gr(o.g) + ': ' + o.hit + ' von ' + o.n + ' im Zielbereich'; }).join(', ') + '.',
      band(30, y(T.tMax), 294, y(T.tMin) - y(T.tMax)) + ax.ticks.map(function (v) { return '<line x1="30" x2="324" y1="' + L.round(y(v), 1) + '" y2="' + L.round(y(v), 1) + '" stroke="var(--line)"/><text x="24" y="' + L.round(y(v) + 4, 1) + '" text-anchor="end">' + v + '</text>'; }).join('') +
      list.map(function (s, i) { return dot(s, at[s.id], y(fl[i]), i === sel ? 7 : 4.5, 'p' + (best && L.round(s.grind, 2) === best.g ? ' an' : '') + (i === sel ? ' wahl' : '')); }).join('') + lab +
      (gs.length > 1 ? '<text x="30" y="' + (H + 32) + '">' + word[0] + '</text><text x="324" y="' + (H + 32) + '" text-anchor="end">' + word[1] + '</text>' : '')) +
      '<div class="legende">' + (best ? '<span><i></i>mit ' + gr(best.g) + '</span>' : '') + (!best || gs.length > 1 ? '<span><i class="grau"></i>' + (best ? 'andere Mahlgrade' : 'Shot') + '</span>' : '') + '<span><i class="ring"></i>' + (sel === ls ? 'letzter Shot' : 'gewählter Shot') + '</span><span><i class="band"></i>Ziel ' + T.tMin + '–' + T.tMax + ' s</span></div>';
  }
  /* Ursache und Folge: was gröber und feiner bewirkt hat */
  function grindWhy(gs, best) {
    if (!best || gs.length < 2) return '';
    var side = function (low) { return gs.filter(function (o) { return low ? o.g < best.g : o.g > best.g; }); }, fine = settings.smallerIsFiner;
    var rows = [[side(!fine), 'Gröber'], [side(fine), 'Feiner']].filter(function (r) { return r[0].length; }).map(function (r) {
      var s = [], c = { hit: 0, fast: 0, slow: 0 }; r[0].forEach(function (o) { s = s.concat(o.s); c.hit += o.hit; c.fast += o.fast; c.slow += o.slow; });
      var top = ['fast', 'slow', 'hit'].sort(function (p, q) { return c[q] - c[p]; })[0], w = { fast: 'zu schnell', slow: 'zu langsam', hit: 'im Ziel' }[top], g = r[0].map(function (o) { return gr(o.g); });
      return '<div class="grund"><span><span class="block fett">' + r[1] + ', ' + (g.length > 1 ? g[0] + ' bis ' + g[g.length - 1] : g[0]) + '</span><span class="block klein">' + count(s.length, 'Shot', 'Shots') + ', ' + secs(s) + '\u00a0s</span></span><span class="pfeil" aria-label="ergab">→</span><span>' + (c[top] < s.length ? c[top] + ' von ' + s.length + ' ' : s.length > 1 ? 'alle ' : '') + w + '</span></div>';
    });
    var ys = gs.reduce(function (l, o) { return l.concat(o.s.map(function (s) { return s.yieldOut; }).filter(isNum)); }, []);
    return '<section class="karte" style="padding-bottom:6px"><h3 class="titel">Was der Mahlgrad bewirkt hat</h3><div class="liste">' + rows.join('') + '</div>' +
      (ys.length && Math.max.apply(null, ys) - Math.min.apply(null, ys) > 1 ? '<p class="klein" style="padding:4px 0 10px">Die Espressomenge war nicht immer gleich. Auch sie verändert die Zeit.</p>' : '') + '</section>';
  }

  /* ---------------- Drift: feiner mahlen, je länger die Packung offen ist? ---------------- */
  function driftOpts(g) { return { step: grindStep(), smallerIsFiner: settings.smallerIsFiner, secPerStep: sps(), openedDate: g && g.openedDate }; }
  /* Eine Gruppe je Packung. Shots ohne Packung zählen je Sorte zusammen. */
  function driftBags() {
    var m = {}; all('Shots').forEach(function (s) { if (imported(s) || !get('Beans', s.beanId)) return; var k = s.beanId + '|' + (s.bagId || ''); (m[k] = m[k] || []).push(s); });
    return Object.keys(m).map(function (k) { var i = k.split('|'), g = get('Bags', i[1]); return { b: get('Beans', i[0]), g: g, d: L.drift(m[k], driftOpts(g)) }; }).filter(function (x) { return x.d; })
      .sort(function (x, y) { return byNew(x.d.pts[x.d.pts.length - 1].s, y.d.pts[y.d.pts.length - 1].s); });
  }
  function driftOf(b) { return driftBags().filter(function (x) { return x.b.id === b.id; })[0] || null; }
  function perWeek(d) { return Math.abs(d.perDay) * 7 / d.secPerStep; }
  function stepsText(n) { n = Math.round(n * 2) / 2; return n < .5 ? 'weniger als einen halben Schritt' : n === .5 ? 'einen halben Schritt' : n === 1 ? 'einen Schritt' : num(n, 1) + ' Schritte'; }
  function driftAnswer(d) {
    var n = count(d.n, 'Shot', 'Shots'), days = count(Math.max(1, Math.round(d.days)), 'Tag', 'Tagen');
    if (d.state === 'feiner') return { t: 'Ja, du musst feiner mahlen', p: 'Bisher etwa ' + stepsText(perWeek(d)) + ' pro Woche, aus ' + n + ' in ' + days + '.' };
    if (d.state === 'groeber') return { t: 'Nein, eher gröber', p: 'Derselbe Mahlgrad läuft in dieser Packung mit der Zeit langsamer.' };
    if (d.state === 'gleich') return { t: 'Nein, es bleibt etwa gleich', p: 'Der passende Mahlgrad hat sich in ' + days + ' kaum verändert.' };
    if (d.state === 'offen') return { t: 'Noch nicht zu erkennen', p: 'Die Shots schwanken stärker, als sich der Mahlgrad in ' + days + ' verschoben hat.' };
    return { t: Math.abs(d.perDay) > d.err ? 'Bisher eher ' + (d.perDay < 0 ? 'feiner' : 'gröber') + ', noch unsicher' : 'Noch zu früh', p: n + ' in ' + days + '. Für eine Antwort braucht es mindestens ' + [d.n < L.DRIFT.minShots ? L.DRIFT.minShots + ' Shots' : '', d.days < L.DRIFT.minDays ? L.DRIFT.minDays + ' Tage' : ''].filter(Boolean).join(' und ') + '.' };
  }
  function driftPic(b, d) {
    var k = 'drift-' + b.id, pts = d.pts.filter(function (p) { return p.use; }), list = pts.map(function (p) { return p.s; }), sel = dotPick(k, list), ls = list.length - 1, H = 150, st2 = grindStep(), q = pts[sel];
    var ys = pts.map(function (p) { return p.g; }).concat([d.line(d.from), d.line(d.to)]), lo = Math.floor(Math.min.apply(null, ys) / st2 - .2) * st2, hi = Math.ceil(Math.max.apply(null, ys) / st2 + .2) * st2, max = Math.max(7, Math.ceil(d.to));
    var y = function (v) { return 10 + (hi - v) / (hi - lo) * (H - 20); }, x = function (v) { return 44 + v / max * 270; }, grid = '', every = Math.ceil((hi - lo) / st2 / 4);
    for (var i = 0; lo + i * st2 <= hi + 1e-6; i += every) { var v = lo + i * st2; grid += '<line x1="38" x2="324" y1="' + L.round(y(v), 1) + '" y2="' + L.round(y(v), 1) + '" stroke="var(--line)"/><text x="30" y="' + L.round(y(v) + 4, 1) + '" text-anchor="end">' + gr(L.round(v, 2)) + '</text>'; }
    var sd = max > 14 ? 7 : max > 7 ? 2 : 1, tx = ''; for (i = 0; i < max; i += sd) tx += '<text x="' + L.round(x(i + .5), 1) + '" y="' + (H + 14) + '" text-anchor="middle">' + (i + 1) + '</text>';
    var sure = d.state === 'feiner' || d.state === 'groeber';
    return dotLine(k, list, sel, '<b>' + dayText(q.s.createdAt) + ', ' + clock(q.s.createdAt) + '</b> ' + gr(q.s.grind) + ' lief ' + num(flowOf(q.s), 1) + '\u00a0s, gepasst hätte ca. ' + gr(L.round(q.g, 2))) +
      '<div class="klein">Passender Mahlgrad je Shot, unten ist ' + (settings.smallerIsFiner ? 'feiner' : 'gröber') + '</div>' +
      dotSvg(k, H + 32, 'Passender Mahlgrad je Tag seit ' + (d.opened ? 'dem Öffnen' : 'dem ersten Shot') + ', ' + count(list.length, 'Shot', 'Shots') + '.', grid +
        '<line x1="' + L.round(x(d.from), 1) + '" y1="' + L.round(y(d.line(d.from)), 1) + '" x2="' + L.round(x(d.to), 1) + '" y2="' + L.round(y(d.line(d.to)), 1) + '" stroke="var(--ink)" stroke-width="2"' + (sure ? '' : ' stroke-dasharray="5 4"') + '/>' +
        pts.map(function (p, i) { return dot(p.s, x(p.day), y(p.g), i === ls ? 7 : 5, 'p' + (i === ls ? ' an' : '') + (i === sel ? ' wahl' : '')); }).join('') + tx +
        '<text x="44" y="' + (H + 29) + '">Tag seit ' + (d.opened ? 'dem Öffnen' : 'dem ersten Shot') + '</text>') +
      '<div class="legende"><span><i></i>letzter Shot</span><span><i class="grau"></i>früher</span><span><i class="trend' + (sure ? '' : ' offen') + '"></i>' + (sure ? 'Verlauf' : 'Verlauf, noch nicht sicher') + '</span></div>';
  }
  /* ENTWURF B: gleiche Einstellung, erster gegen letzten Shot */
  function driftPairs(d) {
    var gs = []; d.pts.forEach(function (p) { var o = gs.find(function (x) { return sameSet(x[0].s, p.s); }); if (o) o.push(p); else gs.push([p]); });
    gs = gs.filter(function (o) { return o.length > 1 && o[o.length - 1].day - o[0].day > .5; }); if (!gs.length) return '<p>Noch keine Einstellung an zwei Tagen wiederholt.</p>';
    var x = function (v) { return 10 + (v - 10) / 40 * 304; }, T = L.TARGET, h = '', H = gs.length * 62;
    gs.forEach(function (o, i) { var a = flowOf(o[0].s), z = flowOf(o[o.length - 1].s), Y = 40 + i * 62; h += '<text x="0" y="' + (Y - 20) + '" class="stark">Mahlgrad ' + gr(o[0].s.grind) + ', ' + num(o[0].s.yieldOut, 0) + ' g: ' + num(a, 0) + ' s → ' + num(z, 0) + ' s</text><line x1="10" x2="314" y1="' + Y + '" y2="' + Y + '" stroke="var(--line)" stroke-width="2"/><line x1="' + x(a) + '" x2="' + x(z) + '" y1="' + Y + '" y2="' + Y + '" stroke="var(--acc)" stroke-width="3"/><circle class="p" cx="' + x(a) + '" cy="' + Y + '" r="6"/><circle class="p an" cx="' + x(z) + '" cy="' + Y + '" r="8"/>'; });
    return '<svg class="bild" viewBox="0 0 324 ' + (H + 20) + '">' + band(x(T.tMin), 26, x(T.tMax) - x(T.tMin), H - 30) + h + [10, 20, 30, 40, 50].map(function (v) { return '<text x="' + x(v) + '" y="' + (H + 14) + '" text-anchor="middle">' + v + (v === 50 ? ' s' : '') + '</text>'; }).join('') + '</svg><div class="legende"><span><i class="grau"></i>erster Shot</span><span><i></i>letzter Shot</span><span><i class="band"></i>Ziel 25–32 s</span></div>';
  }
  function driftFold(b) {
    var x = driftOf(b); if (!x) return ''; var d = x.d, a = driftAnswer(d), sure = d.state === 'feiner' || d.state === 'groeber';
    return '<details data-k="Drift"' + (sure ? ' open' : '') + '><summary>' + foldHead('Feiner mahlen mit der Zeit?', a.t) + '</summary><div class="innen"><p>' + a.p + '</p>' + (window.DRIFT_B ? driftPairs(d) : '<div data-bildnr="drift-' + esc(b.id) + '">' + driftPic(b, d) + '</div>') +
      (window.DRIFT_B ? '' : '<p class="klein" style="margin-top:10px">Jeder Shot ist auf den Mahlgrad umgerechnet, mit dem er ' + num(L.TARGET.tMid, 1) + ' Sekunden gelaufen wäre.' + (d.skipped ? ' ' + count(d.skipped, 'Shot', 'Shots') + ' weit neben dem Ziel ' + (d.skipped === 1 ? 'zählt' : 'zählen') + ' nicht mit.' : '') + '</p>') + '</div></details>';
  }
  /* Report: alle Packungen zusammen, Punkt mit Spanne um „keine Änderung“ */
  var TEST = { perDay: -6 / 27 }; // Square Mile, gleicher Mahlgrad: 33 s am Tag 1, 27 s nach 4 Wochen
  function driftCard() {
    var l = driftBags().filter(function (x) { return x.d.n >= 4 && x.d.days >= 2; }), a = L.driftAll(l.map(function (x) { return x.d; })); if (!a) return '';
    var t = { feiner: 'Ja, bei dir auch', groeber: 'Nein, bei dir eher gröber', gleich: 'Nein, kaum ein Unterschied', offen: 'Bei dir noch nicht zu erkennen', wenig: 'Noch zu wenig Packungen' }[a.state];
    var p = a.state === 'feiner' ? 'Derselbe Mahlgrad läuft pro Woche etwa ' + num(-a.perDay * 7, 1) + ' Sekunden schneller.' : a.state === 'groeber' ? 'Derselbe Mahlgrad läuft pro Woche etwa ' + num(a.perDay * 7, 1) + ' Sekunden langsamer.' : a.state === 'gleich' ? 'Dein Mahlgrad kann über die ganze Packung bleiben.' : a.state === 'wenig' ? 'Ab 3 Packungen gibt es eine Antwort, bisher sind es ' + a.bags + '.' : 'Deine ' + a.bags + ' Packungen zeigen in verschiedene Richtungen. Mit jeder weiteren wird es klarer.';
    var M = Math.max(2, Math.min(10, Math.ceil(l.reduce(function (m, x) { return Math.max(m, Math.abs(x.d.perDay) + x.d.err); }, 0)))), pct = function (v) { return L.round((Math.max(-M, Math.min(M, v)) + M) / (2 * M) * 100, 1); };
    var row = function (name, sub, v, e, cls) { var lo = pct(v - e), hi = pct(v + e); return '<div class="spanne"><span><span class="block fett zweizeilig">' + esc(name) + '</span><span class="block klein">' + esc(sub) + '</span></span><span class="bahn" role="img" aria-label="' + num(Math.abs(v), 1) + ' Sekunden pro Tag ' + (v < 0 ? 'schneller' : 'langsamer') + '"><em></em>' + (e ? '<u style="left:' + lo + '%;width:' + L.round(hi - lo, 1) + '%"></u>' : '') + '<i class="' + cls + '" style="left:' + pct(v) + '%"></i></span></div>'; };
    return '<section class="karte"><div class="klein">3. Feiner mahlen, je länger die Packung offen ist?</div><p class="z antwort" style="margin-top:4px">' + t + '</p><p>' + p + '</p><div class="klein" style="margin-top:12px">Sekunden pro Tag bei gleichem Mahlgrad</div>' +
      l.slice(0, 5).map(function (x) { return row(x.b.name, count(x.d.n, 'Shot', 'Shots') + ', ' + count(Math.round(x.d.days), 'Tag', 'Tage'), x.d.perDay, x.d.err, 'grau'); }).join('') + row('Alle zusammen', count(a.n, 'Shot', 'Shots'), a.perDay, a.err, '') + row('Zum Vergleich', 'Test einer Rösterei', TEST.perDay, 0, 'raute') +
      '<div class="spanne achse" aria-hidden="true"><span></span><span><span>−' + M + '<br>schneller</span><span>0</span><span>+' + M + '<br>langsamer</span></span></div>' +
      '<div class="legende"><span><i></i>alle zusammen</span><span><i class="grau"></i>eine Packung</span><span><i class="spanne"></i>Unsicherheit</span><span><i class="raute"></i>Test</span></div>' +
      '<p class="klein" style="margin-top:10px">Im Test von Square Mile lief derselbe Mahlgrad in vier Wochen von 33 auf 27 Sekunden. Gezählt wurde ab der Röstung.</p></section>';
  }

  function mainCard(b) {
    var last = shotsOf(b.id).filter(function (s) { return !imported(s); })[0] || null, ref = refShot(b), sess = openSession(b.id), list = timed(b), f = flowOf(last);
    var inSess = sess && last && last.sessionId === sess.id, rec = inSess ? last : ref, ask = refAsk(b);
    if (!inSess && rec && isNum(b.nextGrind)) rec = Object.assign({}, rec, { grind: b.nextGrind });
    var ok = f !== null && isNum(last.grind), a = !last ? { t: 'Noch kein Shot erfasst', p: '' } : !ok ? { t: f === null ? 'Beim letzten Shot fehlt die Zeit' : 'Beim letzten Shot fehlt der Mahlgrad', p: '' } : setAnswer(list, last);
    return '<section class="karte" style="padding-bottom:0"><div class="reihe">' + pic(b) + '<div class="wachs"><h2 class="titel">' + esc(b.name) + '</h2><div class="klein">' + (sess ? 'Dial-In läuft, ' + count(shotsOfSession(sess.id).length, 'Shot', 'Shots') : 'Passt die Einstellung?') + '</div></div></div>' +
      '<p class="z antwort">' + a.t + '</p>' + (a.p ? '<p>' + esc(a.p) + '</p>' : '') + (ok ? '<div data-bildnr="zeit-' + esc(b.id) + '">' + timeDots(b, list) + '</div>' : '') +
      (rec && (!ask || inSess) ? '<div class="trenn" style="margin-top:14px;padding-top:12px"><div class="klein" style="margin-bottom:4px">' + (inSess ? 'So war der letzte Shot' : 'Dein Rezept') + '</div>' + three(rec) + '</div>' : '') +
      '<button class="link voll trenn" style="margin-top:12px" data-action="nav" data-to="#/bean/' + esc(b.id) + '">Verlauf und Bohne ansehen ›</button></section>' + ask;
  }
  function viewHome() {
    if (!all('Beans').length) return '<section class="karte"><p class="z aussage">Noch keine Bohnen</p><p style="margin:6px 0 12px">Lege deine erste Bohne an oder hole deine Daten aus einem Backup.</p><button class="pille breit" data-action="nav" data-to="#/new-bean">Bohne anlegen</button><button class="link voll" data-action="nav" data-to="#/settings">Daten importieren ›</button></section>';
    var main = mainBeans(), h = main.map(mainCard).join('');
    if (!main.length) h += '<section class="karte"><p class="z aussage">Noch keine Hauptbohne</p><p style="margin-top:6px">Öffne eine Bohne und wähle dort „Hauptbohne“.</p><button class="link" data-action="nav" data-to="#/beans">Bohne auswählen ›</button></section>';
    var tips = tipsCard(); h += tips;
    var recent = withUndo('Shots', all('Shots').filter(function (x) { return x.source !== 'import'; })).sort(byNew).slice(0, 3);
    // Meldet die Vorschlagskarte schon den knappen Kaffee, steht der Rest nicht noch einmal da
    var bags = tips ? [] : main.map(function (b) { return { b: b, x: bagText(b) }; }).filter(function (o) { return o.x; });
    h += '<section class="karte liste">' + bags.map(function (o) {
      return '<button class="zeile" data-action="nav" data-to="#/bean/' + esc(o.b.id) + '"><span class="wachs"><span class="block fett">' + o.x.t + '</span><span class="block klein">' + esc((main.length > 1 ? o.b.name + ', ' : '') + o.x.p) + '</span></span>' + ARROW + '</button>';
    }).join('') + fold('Letzte Shots', recent.length ? 'zuletzt ' + lower(dayText(recent[0].createdAt)) + ', ' + clock(recent[0].createdAt) + ' Uhr, ' + timeText(recent[0]) : 'noch keine',
      '<div class="liste">' + (recent.map(function (s) { return shotLine(s, 'home'); }).join('') || '<p class="leer">Noch keine Shots.</p>') + '<button class="link voll" data-action="nav" data-to="#/shots">Alle Shots ›</button></div>', st.undo && st.undo.table === 'Shots') + '</section>';
    var others = rotation().others.filter(function (b) { return main.indexOf(b) < 0; });
    if (others.length) h += head('Auch auf Start') + '<section class="karte liste">' + others.map(function (b) {
      var s = refShot(b), g = isNum(b.nextGrind) ? b.nextGrind : s ? s.grind : null;
      return '<button class="zeile" data-action="nav" data-to="#/bean/' + esc(b.id) + '">' + pic(b) + '<span class="wachs"><span class="block fett zweizeilig">' + esc(b.name) + '</span><span class="block klein kurz">' + (s ? num(s.doseIn, 1) + ' g, ' + num(s.yieldOut, 1) + ' g Espresso, Note ' + num(s.rating, 1) : 'noch kein Shot') + '</span></span>' +
        '<span class="wert"><span class="z">' + gr(g) + '</span><span class="klein">Mahlgrad</span></span>' + ARROW + '</button>';
    }).join('') + '</section>';
    return h;
  }

  /* ---------------- Ansicht: Shots ---------------- */
  function viewShots(q) {
    var beanId = q.bean || '', rows = all('Shots');
    var used = unique(rows.map(function (x) { return x.beanId; })).map(function (id) { return get('Beans', id); }).filter(Boolean).sort(function (a, c) { return a.name.localeCompare(c.name, 'de'); });
    var shots = withUndo('Shots', rows).filter(function (x) { return !beanId || x.beanId === beanId; }).sort(byNew);
    var h = '<select class="eingabe" style="background-color:var(--card)" data-change="shotsBean" aria-label="Bohne auswählen"><option value="">Alle Bohnen, ' + count(rows.length, 'Shot', 'Shots') + '</option>' + used.map(function (b) { return opt(b.id, b.name, beanId); }).join('') + '</select>';
    if (!shots.length) return h + '<section class="karte">Noch keine Shots.</section>';
    var days = [];
    shots.slice(0, 300).forEach(function (s) { var d = dayText(s.createdAt), l = days[days.length - 1]; if (!l || l.d !== d) days.push(l = { d: d, r: [] }); l.r.push(shotLine(s, 'day')); });
    return h + days.map(function (d) { return '<h2 class="tag">' + d.d + '</h2><section class="karte liste">' + d.r.join('') + '</section>'; }).join('') +
      '<p class="klein" style="margin:0 4px">Sekunden zählen ab dem ersten Tropfen. Importierte Shots haben nur eine Gesamtzeit.' + (shots.length > 300 ? ' Du siehst die letzten 300 Shots.' : '') + '</p>';
  }

  /* ---------------- Ansicht: Bohnen ---------------- */
  function viewList() {
    var sort = st.listSort || 'rating', n = all('Beans').filter(function (b) { return b.archived; }).length;
    if (!n) st.showArchived = false;
    return '<label class="suche">' + icon('M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14M16 16l5 5') + '<input id="q" type="search" placeholder="Bohne, Rösterei oder Notiz suchen" aria-label="Bohnen suchen" value="' + esc(st.listQuery || '') + '" data-input="listQuery"></label>' +
      '<div class="wahl" role="group" aria-label="Reihenfolge">' + [['rating', 'Beste'], ['recent', 'Zuletzt'], ['name', 'A bis Z']].map(function (o) { return '<button data-action="listSort" data-v="' + o[0] + '" aria-pressed="' + (sort === o[0]) + '"' + (sort === o[0] ? ' class="on"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div>' +
      '<section class="karte liste" id="beanlist">' + beanRows() + '</section>' +
      '<button class="pille breit" data-action="nav" data-to="#/new-bean">Bohne anlegen</button>' +
      (can('tips') || all('Vorschlaege').length ? '<button class="link" data-action="nav" data-to="#/tips">Vorschläge für neue Sorten ›</button>' : '') +
      (n ? '<button class="link" data-action="toggleArchived">' + (st.showArchived ? 'Aktuelle Bohnen ansehen ›' : 'Archiv ansehen, ' + count(n, 'Bohne', 'Bohnen') + ' ›') + '</button>' : '');
  }
  function beanRows() {
    var q = (st.listQuery || '').trim().toLowerCase(), sort = st.listSort || 'rating', info = {};
    var beans = withUndo('Beans', all('Beans')).filter(function (b) {
      return !!b.archived === !!st.showArchived && (!q || [b.name, b.roaster, b.origin, b.notes, b.roasterNotes, b.composition].join(' ').toLowerCase().indexOf(q) !== -1);
    });
    beans.forEach(function (b) { info[b.id] = { ref: refShot(b), act: lastActivity(b) }; });
    var note = function (b) { return (info[b.id].ref && info[b.id].ref.rating) || 0; };
    beans.sort(function (a, b) { return sort === 'name' ? a.name.localeCompare(b.name, 'de') : sort === 'recent' ? info[b.id].act - info[a.id].act : note(b) - note(a); });
    if (!beans.length) return '<p class="leer">' + (q ? 'Keine Bohne passt zu deiner Suche.' : 'Hier ist noch keine Bohne.') + '</p>';
    return beans.map(function (b) {
      if (b.deleted) return undoRow(b.name + ' gelöscht');
      var s = info[b.id].ref, g = isNum(b.nextGrind) ? b.nextGrind : s ? s.grind : null;
      var sub = [b.isDailyDriver ? 'Hauptbohne' : b.inUse ? 'Auf Start' : '', openSession(b.id) ? 'Dial-In läuft' : '', b.roaster || 'Rösterei fehlt'].filter(Boolean).join(', ');
      return '<button class="zeile" data-action="nav" data-to="#/bean/' + esc(b.id) + '">' + pic(b) + '<span class="wachs"><span class="block fett zweizeilig">' + esc(b.name) + '</span><span class="block klein kurz">' + esc(sub) + '</span></span>' +
        '<span class="wert"><span class="z">' + num(s && s.rating, 1) + '</span><span class="klein">Mahlgrad ' + gr(g) + '</span></span>' + ARROW + '</button>';
    }).join('');
  }

  /* ---------------- Vorschläge für neue Sorten ---------------- */
  /* Das Google-Script legt eine Runde aus einem Shop an, wenn der Kaffee knapp wird. Hier wird sie nur gezeigt. */
  var LOW_G = 100; // wie TIP_LOW_G in backend/Code.gs
  function euro(v) { return isNum(v) ? fixed(v, 2) + ' €' : '–'; }
  function lastRound() { return db.Vorschlaege.reduce(function (m, t) { return t.round > m ? t.round : m; }, ''); }
  function adopted(t) { return t.status === 'uebernommen' ? get('Beans', t.beanId) : null; }
  function byTip(a, b) { return a.round !== b.round ? (a.round < b.round ? 1 : -1) : a.id < b.id ? -1 : 1; }
  /* Dublette: Frage mit der vorhandenen Sorte und zwei Antworten, im Formular und bei den Vorschlägen */
  function twinOf(bean, skip) { return L.findTwin(bean, all('Beans').sort(function (a, b) { return lastActivity(b) - lastActivity(a); }), skip); }
  function tipTwin(t) { return twinOf(t); }
  function twinCard(twin, yes, yesText, no, noText, id) {
    var b = twin.bean, ref = refShot(b), n = shotsOf(b.id).length;
    var sub = [b.roaster && b.name.toLowerCase().indexOf(b.roaster.toLowerCase()) < 0 ? b.roaster.replace(/ \(.*\)/, '') : '', ref && ref.rating ? 'Note ' + num(ref.rating, 1) : n ? count(n, 'Shot', 'Shots') : 'noch kein Shot', b.archived ? 'archiviert' : ''].filter(Boolean).join(', ');
    return '<section class="frage"><h3 class="titel">' + (twin.level === 'same' ? 'Hast du diese Sorte schon?' : 'Ähnlicher Name, dieselbe Sorte?') + '</h3>' +
      '<div class="zeile">' + pic(b) + '<span class="wachs"><span class="block fett zweizeilig">' + esc(b.name) + '</span><span class="block klein">' + esc(sub) + '</span></span></div>' +
      '<button type="button" class="pille breit" data-action="' + yes + '" data-id="' + esc(id || '') + '" data-bean="' + esc(b.id) + '">' + yesText + '</button>' +
      '<button type="button" class="pille breit" data-action="' + no + '" data-id="' + esc(id || '') + '">' + noText + '</button></section>';
  }
  function tipRow(t, sub) {
    return '<button class="zeile" style="min-height:64px" data-action="nav" data-to="#/tip/' + esc(t.id) + '">' + pic(t) + '<span class="wachs"><span class="block fett zweizeilig">' + esc(t.name) + '</span><span class="block klein">' + esc(sub) + '</span></span>' +
      '<span class="wert"><span class="z">' + euro(t.priceEur) + '</span>' + (isNum(t.weightG) ? '<span class="klein">' + num(t.weightG, 0) + ' g</span>' : '') + '</span>' + ARROW + '</button>';
  }
  function tipsCard() {
    var round = lastRound(), list = all('Vorschlaege').filter(function (t) { return t.round === round && !adopted(t); }).sort(byTip), left = L.stock(db, Date.now());
    if (!list.length || !left || left.grams > LOW_G) return '';
    return '<section class="karte" style="padding-bottom:0"><h2 class="z aussage">' + (left.shots ? 'Noch etwa ' + count(left.shots, 'Shot', 'Shots') + ' übrig' : 'Dein Kaffee ist wohl leer') + '</h2>' +
      '<p class="klein" style="margin:4px 0 8px">Das könnte dir schmecken. Shop: ' + esc(list[0].shop) + '</p><div class="liste">' +
      list.map(function (t) { return tipRow(t, t.roasterNotes); }).join('') + '<button class="link voll" data-action="nav" data-to="#/tips">Alle Vorschläge ›</button></div></section>';
  }
  function tipTaken(t, b) {
    var bag = t.bagId ? get('Bags', t.bagId) : null, used = t.bagId ? !bag || all('Shots').some(function (s) { return s.bagId === t.bagId; }) : shotsOf(b.id).length;
    return '<div class="reihe" style="flex-wrap:wrap;gap:4px 12px;min-height:44px"><span class="urteil gut">' + (t.bagId ? 'Packung angelegt' : 'In deinen Bohnen') + '</span><span class="wachs"></span>' +
      (used ? '' : '<button class="link" data-action="tipUndo" data-id="' + esc(t.id) + '">Rückgängig</button>') + '</div>';
  }
  function viewTips() {
    var round = lastRound(), run = st.tipRun, item = function (t) {
      if (t.deleted) return undoRow(t.name + ' entfernt');
      var b = adopted(t), twin;
      return '<div style="padding:12px 0">' + tipRow(t, (t.round === round ? '' : t.shop + ', ') + t.roasterNotes) + (b ? tipTaken(t, b) + '<button class="pille breit" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '" aria-label="Shot mit ' + esc(b.name) + ' erfassen">Shot erfassen</button>' : (twin = tipTwin(t)) ? twinCard(twin, 'bagAdopt', 'Ja, neue Packung anlegen', 'tipAdopt', 'Nein, neu übernehmen', t.id) :
        '<button class="pille breit" style="margin-top:4px" data-action="tipAdopt" data-id="' + esc(t.id) + '" aria-label="' + esc(t.name) + ' übernehmen">Übernehmen</button>') + '</div>';
    };
    var rows = withUndo('Vorschlaege', all('Vorschlaege')).sort(byTip), neu = rows.filter(function (t) { return t.round === round; }), alt = rows.filter(function (t) { return t.round !== round; }), h = '';
    if (run && run.at) h += '<section class="karte" role="status"><h3 class="titel">Die Shops werden durchsucht</h3><p class="klein" style="margin-top:4px">Seit ' + clock(run.at) + ' Uhr, das dauert meist unter einer Minute. Neue Sorten erscheinen hier.</p></section>';
    else if (run) h += '<section class="karte" role="status"><h3 class="titel">' + esc(run.title) + '</h3><p class="klein" style="margin-top:4px">' + esc(run.text) + '</p></section>';
    if (neu.length) h += head('Neu, Shop: ' + neu[0].shop) + '<section class="karte liste">' + neu.map(item).join('') + '</section>';
    if (alt.length) h += head('Frühere Vorschläge') + '<section class="karte liste">' + alt.map(item).join('') + '</section>';
    if (!rows.length && !run) h += '<section class="karte"><p>Noch keine Vorschläge. Sie kommen von selbst, sobald dein Kaffee zur Neige geht.</p></section>';
    return { title: 'Vorschläge', sub: rows.length ? 'Bleiben hier, bis du sie entfernst' : '', body: h,
      foot: can('tips') ? '<button class="pille breit" data-action="tipSearch"' + (run && run.at ? ' disabled' : '') + '>Neue Sorten suchen</button>' : '' };
  }
  function viewTip(t) {
    var b = adopted(t), twin = b ? null : tipTwin(t), proc = PROCESSES.filter(function (p) { return p[0] && p[0] === t.process; })[0];
    var info = [['Geschmack', t.roasterNotes], ['Mischung', t.composition], ['Röstgrad', ROAST[t.roastLevel]], ['Aufbereitung', proc && proc[1]], ['Herkunft', t.origin]].filter(function (i) { return i[1]; });
    var h = (twin ? twinCard(twin, 'bagAdopt', 'Ja, neue Packung anlegen', 'tipAdopt', 'Nein, neu übernehmen', t.id) : '') + '<section class="karte"><div class="reihe kopfbild">' + pic(t, 'l') + '<div class="neben"><div class="z" style="font-size:1.625rem">' + euro(t.priceEur) + '</div><div class="klein">' + (isNum(t.weightG) ? num(t.weightG, 0) + ' g, ' : '') + 'ganze Bohne</div>' +
      (isNum(t.shipEur) ? '<div class="klein">Versand ' + euro(t.shipEur) + (isNum(t.freeFromEur) ? ', ab ' + num(t.freeFromEur, 0) + ' € frei' : '') + '</div>' : '') +
      (/^https:\/\//.test(t.infoSource) ? '<a class="link" style="display:inline-flex;align-items:center;text-decoration:none" href="' + esc(t.infoSource) + '" target="_blank" rel="noopener noreferrer">Im Shop ansehen ›</a>' : '') + '</div></div></section>' +
      '<section class="karte"><h3 class="titel">Warum diese Sorte?</h3><p style="margin-top:4px">' + esc(t.reason) + '</p></section>' +
      '<section class="karte"><h3 class="titel" style="margin-bottom:4px">Angaben der Rösterei</h3>' + info.map(function (i) { return '<div class="paar"><span>' + i[0] + '</span><span>' + esc(i[1]) + '</span></div>'; }).join('') + '<p class="klein" style="margin-top:6px">Preis und Angaben ' + ('vom ' + dayText(t.createdAt)).replace('vom Heute', 'von heute').replace('vom Gestern', 'von gestern') + '</p></section>' +
      (b ? '<section class="karte">' + tipTaken(t, b) + '</section>' : '<button class="link voll" style="text-align:center" data-action="tipRemove" data-id="' + esc(t.id) + '">Nicht mein Fall, entfernen</button>');
    return { title: t.name, sub: t.roaster === t.shop ? t.shop : t.roaster + ', ' + t.shop, body: h,
      foot: b ? '<button class="pille voll breit" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '">Shot erfassen</button>' : twin ? '' : '<button class="pille voll breit" data-action="tipAdopt" data-id="' + esc(t.id) + '">In meine Bohnen übernehmen</button>' };
  }

  /* ---------------- Fenster: Bohne ---------------- */
  function viewBean(b) {
    var shots = shotsOf(b.id), ref = refShot(b), bags = bagsOf(b.id), sess = openSession(b.id);
    var list = timed(b), gs = grindGroups(list), best = bestGrind(gs), about = '<div id="bohnenbild">' + picCard(b) + '</div>' + searchCard(b), h = '';
    // Ohne eigene Zeiten gibt es noch keine Antwort, dann stehen Bild und Geschmack vorn
    if (list.length) {
      var a = grindAnswer(list, gs, best);
      h += '<section class="karte"><div class="klein">Welcher Mahlgrad passt?</div><p class="z antwort" style="margin-top:4px">' + a.t + '</p><p>' + esc(a.p) + '</p><div data-bildnr="mahl-' + esc(b.id) + '">' + grindDots(b, list, gs, best) + '</div></section>';
    } else h += about;
    if (sess) {
      var n = shotsOfSession(sess.id).length;
      h += '<section class="karte"><h3 class="titel">Dial-In läuft, ' + count(n, 'Shot', 'Shots') + '</h3><p class="klein" style="margin-bottom:12px">Die Empfehlung steht im Fenster, sobald du den nächsten Shot erfasst.</p>' +
        '<div class="wahl" role="group" aria-label="Ziel des Dial-Ins">' + [['milk', 'Ziel mit Milch'], ['espresso', 'Ziel pur']].map(function (o) { var on = (sess.goal === 'espresso') === (o[0] === 'espresso'); return '<button data-action="sessGoal" data-id="' + esc(sess.id) + '" data-v="' + o[0] + '" aria-pressed="' + on + '"' + (on ? ' class="on"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div>' +
        (n ? '<button class="link voll" style="margin-top:8px" data-action="finishSession" data-id="' + esc(sess.id) + '">Dial-In beenden, Rezept passt ›</button>' : '') +
        '<button class="link voll' + (n ? ' trenn' : '') + '" data-action="cancelSession" data-id="' + esc(sess.id) + '">Dial-In ohne Ergebnis beenden ›</button></section>';
    }
    h += '<section class="karte" style="padding-bottom:' + (sess ? '16px' : '0') + '"><h3 class="titel" style="margin-bottom:8px">Dein Rezept</h3>' + (ref ? three(Object.assign({}, ref, isNum(b.nextGrind) ? { grind: b.nextGrind } : {})) +
      '<p class="klein" style="margin-top:8px">' + (imported(ref) ? 'Aus der alten App übernommen' : 'Shot vom ' + dayText(ref.createdAt).replace(/^H/, 'h').replace(/^G/, 'g').replace(/^(heute|gestern)$/, '$1') + ', ' + clock(ref.createdAt) + ' Uhr') + ', Note ' + num(ref.rating, 1) + '</p>'
      : '<p style="margin-bottom:12px">Noch kein Shot. Starte ein Dial-In, dann bekommst du ein Startrezept.</p>').replace('Shot vom heute', 'Shot von heute').replace('Shot vom gestern', 'Shot von gestern') +
      (sess ? '' : '<button class="link voll trenn" style="margin-top:12px" data-action="startSession" data-id="' + esc(b.id) + '">Dial-In ' + (ref ? 'neu ' : '') + 'starten ›</button>') + '</section>' + refAsk(b) + grindWhy(gs, best) + (list.length ? about : '');
    var place = b.isDailyDriver ? 'dd' : b.inUse ? 'use' : '';
    var placeCard = fold('Auf der Startseite', place === 'dd' ? 'als Hauptbohne' : place === 'use' ? 'wird auch gezeigt' : 'wird nicht gezeigt', '<div class="wahl" role="group" aria-label="Auf der Startseite">' + [['dd', 'Hauptbohne'], ['use', 'Auch zeigen'], ['', 'Nicht zeigen']].map(function (o) { return '<button data-action="place" data-id="' + esc(b.id) + '" data-v="' + o[0] + '" aria-pressed="' + (place === o[0]) + '"' + (place === o[0] ? ' class="on"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div>');

    var proc = PROCESSES.filter(function (p) { return p[0] && p[0] === b.process; }).map(function (p) { return p[1]; })[0];
    var info = [['Rösterei', b.roaster], ['Mischung', b.composition], ['Herkunft', b.origin], ['Aufbereitung', proc], ['Röstgrad', ROAST[b.roastLevel || 0]], ['Geschmack', b.roasterNotes], ['Koffein', b.decaf ? 'entkoffeiniert' : ''], [recipeSource(b.roasterRecipe).label, recipeText(recipeSource(b.roasterRecipe).text)], ['Deine Notiz', b.notes]].filter(function (x) { return x[1]; });
    var url = /^https?:\/\//.test(b.infoSource || '') ? b.infoSource : '';
    var streak = 0; while (streak < list.length && hitS(flowOf(list[list.length - 1 - streak]))) streak++;
    var last = list[list.length - 1], left = bagText(b), top = shots.reduce(function (m, s) { return Math.max(m, s.rating || 0); }, 0);
    h += '<section class="karte liste">' + (list.length > 1 ? fold('Verlauf', streak > 1 ? 'die letzten ' + streak + ' Shots im Zielbereich' : 'zuletzt ' + num(flowOf(last), 1) + ' s, ' + verdict(flowOf(last)).word, '<div id="verlauf">' + chart(b) + '</div>') : '') +
      driftFold(b) + '<details data-k="Bohne"><summary>' + foldHead('Über die Bohne', b.composition || b.origin || (info.length ? info[0][1] : 'noch keine Angaben')) + '</summary><div class="innen">' + info.map(function (i) { return '<div class="paar"><span>' + i[0] + '</span><span>' + esc(i[1]) + '</span></div>'; }).join('') +
      (url ? '<div class="paar"><span>Quelle</span><span><a href="' + esc(url) + '" target="_blank" rel="noopener">' + esc(url.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]) + '</a></span></div>' : '') +
      (info.length ? '' : '<p>Noch keine Angaben.</p>') + (can('search') && !url && !st.search[b.id] ? '<button class="link voll" data-action="search" data-id="' + esc(b.id) + '">Infos online suchen ›</button>' : '') + '<button class="link voll" data-action="nav" data-to="#/bean/' + esc(b.id) + '/edit">Bohne bearbeiten ›</button></div></details>';
    h += '<details data-k="Packungen"><summary>' + foldHead('Packungen', left ? left.p : bags.length ? count(bags.length, 'Packung', 'Packungen') : 'noch keine angelegt') + '</summary><div class="innen">' + bags.map(function (g) {
      var a = daysSince(g.roastDate);
      return '<div class="zeile"><span class="wachs"><span class="block fett">' + (g.roastDate ? 'Röstung ' + new Date(g.roastDate + 'T00:00:00').toLocaleDateString('de-DE') : 'Ohne Röstdatum') + '</span><span class="block klein">' + esc([a !== null ? ageText(a) + ' alt' : '', isNum(g.weightG) ? num(g.weightG, 0) + ' g' : '', isNum(g.priceEur) ? fixed(g.priceEur, 2) + ' €' : '', g.status].filter(Boolean).join(', ')) + '</span></span>' +
        (g.status !== 'leer' ? '<button class="link" data-action="bagEmpty" data-id="' + esc(g.id) + '">Als leer markieren</button>' : '') + '</div>';
    }).join('') + '<div class="felder' + (bags.length ? ' trenn' : '') + '" style="padding-top:12px"><b>Neue Packung</b>' + field('Röstdatum', '<input id="newbag-date" class="eingabe" type="date">') + '<div class="zwei">' + field('Gewicht in g', '<input id="newbag-weight" class="eingabe" type="number" inputmode="decimal" step="any">') + field('Preis in €', '<input id="newbag-price" class="eingabe" type="number" inputmode="decimal" step="any">') + '</div>' +
      '<button class="link" data-action="addBag" data-id="' + esc(b.id) + '">Packung anlegen ›</button></div></div></details>';
    h += '<details data-k="Shots"' + (sess ? ' open' : '') + '><summary>' + foldHead('Alle Shots', shots.length ? shots.length + (top ? ', beste Note ' + num(top, 1) : '') : 'noch keine') + '</summary><div class="innen liste">' + (withUndo('Shots', shots).filter(function (s) { return s.beanId === b.id; }).sort(byNew).map(function (s) { return shotLine(s, 'bean'); }).join('') || '<p>Noch keine Shots.</p>') + '</div></details>' + placeCard + '</section>';
    return { title: b.name, sub: [b.roaster, b.roastLevel ? 'Röstgrad ' + ROAST[b.roastLevel] : ''].filter(Boolean).join(', '), body: h,
      foot: '<button class="pille breit" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '">' + (sess && !shotsOfSession(sess.id).length ? 'Ersten Shot erfassen' : 'Shot erfassen') + '</button>' };
  }

  /* Sekunden je Shot mit Zielbereich, höchstens die letzten 12 */
  function chartShots(b) { return shotsOf(b.id).filter(function (s) { return flowOf(s) !== null; }).slice(0, 12).reverse(); }
  function chart(b) {
    var re = chartShots(b), T = L.TARGET, H = 176, X0 = 30, XW = 294;
    if (re.length < 2) return '';
    var fl = re.map(flowOf), lo = Math.min(20, Math.floor(Math.min.apply(null, fl) / 10) * 10), hi = Math.max(45, Math.ceil(Math.max.apply(null, fl) / 10) * 10);
    var y = function (v) { return L.round(8 + (hi - v) / (hi - lo) * 136, 1); }, W = XW / re.length, x = function (i) { return L.round(X0 + W * (i + .5), 1); };
    var sel = st.sel === null || st.sel === undefined ? re.length - 1 : Math.max(0, Math.min(re.length - 1, st.sel)), s = re[sel], step = hi - lo > 40 ? 20 : 10, grid = '', prev = '', lastX = -99;
    for (var v = lo; v <= hi; v += step) grid += '<line x1="' + X0 + '" x2="324" y1="' + y(v) + '" y2="' + y(v) + '" stroke="var(--line)"/><text x="22" y="' + (y(v) + 4) + '" text-anchor="end">' + v + '</text>';
    var dots = re.map(function (r, i) {
      var d = new Date(r.createdAt), t = d.getDate() + '.' + (d.getMonth() + 1) + '.', lab = t !== prev && x(i) - lastX >= 34; prev = t; if (lab) lastX = x(i);
      return '<g data-action="chartSel" data-i="' + i + '" style="cursor:pointer"><rect x="' + (X0 + W * i) + '" y="0" width="' + W + '" height="' + H + '" fill="transparent"/><circle cx="' + x(i) + '" cy="' + y(fl[i]) + '" r="' + (i === sel ? 5 : 3) + '" fill="var(--acc)"/>' + (lab ? '<text x="' + Math.min(x(i), 308) + '" y="170" text-anchor="middle">' + t + '</text>' : '') + '</g>';
    }).join('');
    var arrow = function (d, i, label) { return '<button class="rund ohne" data-action="chartSel" data-i="' + i + '" aria-label="' + label + '"' + (i < 0 || i >= re.length ? ' disabled' : '') + '>' + icon(d) + '</button>'; };
    return '<div class="klein">Sekunden je Shot ab dem ersten Tropfen</div><div class="ablese">' + arrow('M15 5l-7 7 7 7', sel - 1, 'Shot davor') +
      '<span role="status"><b>' + dayText(s.createdAt) + ', ' + clock(s.createdAt) + '</b> Mahlgrad ' + gr(s.grind) + ', ' + num(fl[sel], 1) + ' s</span>' + arrow('M9 5l7 7-7 7', sel + 1, 'Shot danach') + '</div>' +
      '<svg class="bild" viewBox="0 0 324 ' + H + '" role="img" aria-label="Sekunden je Shot ab dem ersten Tropfen, ' + re.length + ' Shots. Zuletzt ' + num(fl[re.length - 1], 1) + ' Sekunden, Zielbereich ' + T.tMin + ' bis ' + T.tMax + '."><rect x="' + X0 + '" y="' + y(T.tMax) + '" width="' + XW + '" height="' + (y(T.tMin) - y(T.tMax)) + '" fill="var(--acc2)" stroke="var(--acc)" stroke-dasharray="3 3"/>' + grid +
      '<line x1="' + x(sel) + '" x2="' + x(sel) + '" y1="6" y2="150" stroke="var(--mute)"/><polyline points="' + fl.map(function (v, i) { return x(i) + ',' + y(v); }).join(' ') + '" fill="none" stroke="var(--acc)" stroke-width="1.5" stroke-linejoin="round"/>' + dots + '</svg>' +
      '<div class="legende"><span><i></i>Shot</span><span><i class="band"></i>Zielbereich ' + T.tMin + '–' + T.tMax + '</span></div>';
  }

  /* ---------------- Ansicht: Report ---------------- */
  function robustaPct(c) {
    c = String(c || ''); if (!c) return null;
    var m = c.match(/(\d+)\s*%\s*(Robusta|Conilon|Canephora)/i); if (m) return +m[1];
    m = c.match(/(\d+)\s*%\s*Arabica/i); if (m) return 100 - m[1];
    if (/überwiegend robusta|hoher robusta/i.test(c)) return 70;
    if (/1\/3 robusta/i.test(c)) return 33;
    if (/^arabica/i.test(c.trim())) return 0;
    return null;
  }
  function beanScore(b) {
    var r = refShot(b); var best = shotsOf(b.id).reduce(function (m, s) { return isNum(s.rating) && s.rating > m ? s.rating : m; }, 0);
    return r && isNum(r.rating) && r.rating > 0 ? Math.max(r.rating, best) : (best || null);
  }
  function groupAvg(beans, keyFn, order) {
    var g = {};
    beans.forEach(function (b) { var k = keyFn(b); if (k == null || k === '') return; (g[k] = g[k] || []).push(b.score); });
    var keys = order ? order.filter(function (k) { return g[k]; }) : Object.keys(g);
    return keys.map(function (k) { var a = g[k]; var m = a.reduce(function (s, x) { return s + x; }, 0) / a.length; return { label: k, v: m, n: a.length, a: a }; });
  }
  var NOTE_WORDS = [['Schokolade', /schoko|kakao|bitterschok|zartbitter/i], ['Nuss', /nuss|mandel|walnuss|macadamia|nougat|marzipan/i], ['Karamell', /karamell|toffee|kandis|honig|dattel/i],
    ['Beere', /beere|kirsche|frucht|apfel|grapefruit/i], ['Zitrus', /zitrus|zitron|grapefruit/i], ['Würzig', /würz|rauch|gewürz|süßholz|erdig|herb/i], ['Säurearm', /wenig säure|säurearm|sehr wenig säure/i]];
  function weekStart(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  /* Schnitt je Gruppe, dahinter jede Bohne einzeln. Überall dieselbe Achse von 1 bis 10. */
  function dotRows(items) {
    if (!items.length) return '<p>Noch zu wenig Daten.</p>';
    var pct = function (v) { return L.round((Math.max(1, v) - 1) / 9 * 100, 1); };
    return items.map(function (i) { return '<div class="punkte"><span><span class="block fett">' + esc(i.label) + '</span><span class="block klein">' + count(i.n, 'Bohne', 'Bohnen') + '</span></span><span class="bahn" aria-hidden="true">' + (i.a || []).map(function (v) { return '<u style="left:' + pct(v) + '%"></u>'; }).join('') + (i.n > 1 ? '<i style="left:' + pct(i.v) + '%"></i>' : '') + '</span><span class="z">' + fixed(i.v, 1) + '</span></div>'; }).join('') +
      '<div class="punkte achse" aria-hidden="true"><span></span><span><span>1</span><span>4</span><span>7</span><span>10</span></span><span></span></div><div class="legende"><span><i></i>Schnitt</span><span><i class="grau hell"></i>einzelne Bohne</span></div>';
  }
  function gleich(list, best) {
    var l = list.filter(function (x) { return x.n >= 3; }); if (l.length < 2) return 'noch zu wenig Bohnen';
    var v = l.map(function (x) { return x.v; }), lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
    return hi - lo < .5 ? 'etwa gleich, ' + fixed(lo, 1) + ' bis ' + fixed(hi, 1) : best.label + ' vorn, ' + fixed(best.v, 1) + ' aus ' + best.n + ' Bohnen';
  }
  /* 1. Zielbereich und Geschmack: nur Shots, bei denen erster Tropfen und Geschmack wirklich erfasst sind */
  function tasted() { return all('Shots').filter(function (s) { return isNum(s.firstDropS) && isNum(s.timeS) && !imported(s); }).sort(byNew).slice(0, 60).reverse(); }
  function tasteDots(list) {
    var k = 'geschmack', on = st.dot && st.dot.k === k, sel = on ? dotPick(k, list) : -1, fl = list.map(flowOf), T = L.TARGET, ax = secAxis(fl, 20, 50); ax.lo = Math.min(ax.lo, 15);
    var x = function (v) { return 86 + (v - ax.lo) / (ax.hi - ax.lo) * 222; }, Y = [30, 74, 118], bin = {}, row = function (s) { return s.balance > 0 ? 0 : s.balance < 0 ? 2 : 1; }, key = function (s, i) { return row(s) + '|' + Math.round(fl[i] / 1.5); };
    list.forEach(function (s, i) { var q = key(s, i); (bin[q] = bin[q] || []).push(i); });
    var s0 = list[sel], text = s0 ? '<b>' + dayText(s0.createdAt) + '</b> ' + esc((get('Beans', s0.beanId) || { name: 'Gelöschte Bohne' }).name) + ', ' + num(fl[sel], 1) + ' s, ' + BAL[s0.balance] : '<b>' + count(list.length, 'Shot', 'Shots') + '</b> mit Zeit und Geschmack';
    return dotLine(k, list, sel < 0 ? list.length : sel, text) + dotSvg(k, 164, 'Geschmack nach Sekunden ab dem ersten Tropfen, ' + count(list.length, 'Shot', 'Shots') + '.',
      band(x(T.tMin), 4, x(T.tMax) - x(T.tMin), 136) + ['bitter', 'ausgewogen', 'sauer'].map(function (w, i) { return '<line x1="86" x2="318" y1="' + Y[i] + '" y2="' + Y[i] + '" stroke="var(--line)"/><text x="0" y="' + (Y[i] + 4) + '" class="mittel">' + w + '</text>'; }).join('') +
      list.map(function (s, i) { var q = bin[key(s, i)]; return dot(s, x(fl[i]), Y[row(s)] - q.indexOf(i) * Math.min(11, 24 / Math.max(1, q.length - 1)), i === sel ? 7 : 5, 'p' + (hitS(fl[i]) ? ' an' : '') + (i === sel ? ' wahl' : '')); }).join('') + secTicks(ax, x, 158)) +
      '<div class="legende"><span><i></i>im Ziel, ' + T.tMin + '–' + T.tMax + ' s</span><span><i class="grau"></i>außerhalb</span>' + (sel >= 0 ? '<span><i class="ring"></i>gewählter Shot</span>' : '') + '</div>';
  }
  function tasteCard() {
    var pool = tasted(), list = pool.filter(function (s) { return isNum(s.balance); }), miss = pool.length - list.length, ok = function (l) { return l.filter(function (s) { return s.balance === 0; }).length; };
    var inn = list.filter(function (s) { return hitS(flowOf(s)); }), out = list.filter(function (s) { return !hitS(flowOf(s)); }), a = ok(inn), b = ok(out), t, p;
    if (!list.length) return '<section class="karte"><div class="klein">1. Was macht deinen Espresso gut?</div><p class="z antwort" style="margin-top:4px">Noch zu wenig Angaben</p><p>Gib beim Shot an, ob er sauer oder bitter schmeckt. Dann siehst du hier, welche Zeit dir schmeckt.</p></section>';
    if (inn.length < 3 || out.length < 3) { t = 'Noch zu wenig Shots'; p = 'Mit Geschmack erfasst: ' + inn.length + ' im Zielbereich, ' + out.length + ' außerhalb. Ab je 3 gibt es eine Antwort.'; }
    else { var w = a / inn.length - b / out.length, sure = L.fisher(a, inn.length, b, out.length) < .05; t = w > 0 && sure ? 'Dein Zielbereich lohnt sich' : 'Noch kein klarer Zusammenhang'; p = 'Im Zielbereich ' + (a === 1 ? 'war ' : 'waren ') + a + ' von ' + inn.length + ' Shots ausgewogen, außerhalb ' + (w > 0 && sure ? 'nur ' : '') + b + ' von ' + out.length + '.'; }
    var beans = unique(list.map(function (s) { return s.beanId; })).length;
    return '<section class="karte"><div class="klein">1. Was macht deinen Espresso gut?</div><p class="z antwort" style="margin-top:4px">' + t + '</p><p>' + p + '</p><div data-bildnr="geschmack">' + tasteDots(list) + '</div><p class="klein" style="margin-top:10px">Muster aus ' + count(list.length, 'Shot', 'Shots') + ' mit ' + count(beans, 'Bohne', 'Bohnen') + ', kein Beweis.' + (miss ? ' Bei ' + miss + (miss === 1 ? ' weiteren fehlt' : ' weiteren fehlt') + ' der Geschmack.' : '') + '</p></section>';
  }
  /* 2. Aromen: Unterschied zu den übrigen Bohnen mit Unsicherheit */
  function aromaDiffs(rated) {
    return NOTE_WORDS.map(function (w) {
      var yes = [], no = []; rated.forEach(function (b) { if (b.roasterNotes) (w[1].test(b.roasterNotes) ? yes : no).push(b.score); });
      return Object.assign({ label: w[0], n: yes.length }, yes.length >= 3 && no.length >= 3 ? L.diff(yes, no) : { d: null });
    }).filter(function (x) { return x.d !== null; }).sort(function (x, y) { return y.d - x.d; });
  }
  function aromaPic(items) {
    var sel = st.aroma ? items.filter(function (i) { return i.label === st.aroma; })[0] : null, R = Math.max(2, Math.ceil(items.reduce(function (m, i) { return Math.max(m, Math.abs(i.d) + i.e); }, 0))), H = items.length * 44, x = function (d) { return 208 + d / R * 108; };
    var sg = function (v) { return (v > 0 ? '+' : v < 0 ? '−' : '') + fixed(Math.abs(v), 1); };
    var ab = sel ? '<b>' + sel.label + '</b> Schnitt ' + fixed(sel.m, 1) + ', übrige ' + fixed(sel.o, 1) : '<b>Null</b> heißt: wie die übrigen Bohnen';
    return '<div class="ablese"><span role="status">' + ab + '</span></div><svg class="bild" viewBox="0 0 324 ' + (H + 34) + '" role="group" aria-label="Unterschied der Noten je Aroma"><text x="100" y="10">schmeckt weniger</text><text x="324" y="10" text-anchor="end">schmeckt besser</text><line x1="208" x2="208" y1="16" y2="' + (H + 16) + '" stroke="var(--mute)"/>' +
      items.map(function (i, n) {
        var y = 38 + n * 44, on = sel === i;
        return '<g data-action="aroma" data-v="' + i.label + '" role="button" tabindex="0" aria-label="' + i.label + ', ' + i.n + ' Bohnen, Unterschied ' + sg(i.d) + '" style="cursor:pointer"><rect x="0.75" y="' + (y - 21) + '" width="322.5" height="42" rx="8" fill="' + (on ? 'var(--s-neutral)' : 'transparent') + '"' + (on ? ' stroke="var(--ink)" stroke-width="1.5"' : '') + '/><text x="6" y="' + (y - 2) + '" class="stark">' + i.label + '</text><text x="6" y="' + (y + 13) + '">' + count(i.n, 'Bohne', 'Bohnen') + '</text>' +
          '<line x1="' + L.round(x(i.d - i.e), 1) + '" x2="' + L.round(x(i.d + i.e), 1) + '" y1="' + y + '" y2="' + y + '" stroke="var(' + (i.sure ? '--acc' : '--u') + ')" stroke-width="6" stroke-linecap="round" opacity=".45"/><circle cx="' + L.round(x(i.d), 1) + '" cy="' + y + '" r="6" class="p' + (i.sure ? ' an' : '') + '"/></g>';
      }).join('') + [-R, 0, R].map(function (v, i) { return '<text x="' + x(v) + '" y="' + (H + 30) + '" text-anchor="' + ['start', 'middle', 'end'][i] + '">' + (v ? (v > 0 ? '+' : '−') + Math.abs(v) + (v === R ? ' Punkte' : '') : '0') + '</text>'; }).join('') + '</svg>' +
      '<div class="legende">' + (items.some(function (i) { return i.sure; }) ? '<span><i></i>klarer Unterschied</span>' : '') + (items.some(function (i) { return !i.sure; }) ? '<span><i class="grau"></i>kann Zufall sein</span>' : '') + '<span><i class="spanne"></i>Unsicherheit</span></div>';
  }
  function aromaCard(items) {
    var t = 'Noch zu wenig Noten', p = 'Bewerte mehr Bohnen, dann siehst du hier, was dir schmeckt.', up = items.filter(function (i) { return i.sure && i.d > 0; })[0], down = items.filter(function (i) { return i.sure && i.d < 0; }).pop();
    if (up) { t = up.label + ' schmeckt dir besser'; p = 'Im Schnitt ' + fixed(up.d, 1) + ' Punkte mehr als bei den übrigen Bohnen.'; }
    else if (down) { t = down.label + ' schmeckt dir weniger'; p = 'Im Schnitt ' + fixed(-down.d, 1) + ' Punkte weniger als bei den übrigen Bohnen.'; }
    else if (items.length) { t = 'Noch keins klar vorn'; p = items[0].d > 0 ? items[0].label + ' liegt leicht vorn, der Abstand kann Zufall sein.' : 'Die Unterschiede können Zufall sein.'; }
    return '<section class="karte"><div class="klein">2. Welche Aromen liegen dir?</div><p class="z aussage" style="margin:4px 0 6px">' + t + '</p><p>' + p + '</p>' + (items.length ? '<div data-bildnr="aroma">' + aromaPic(items) + '</div><p class="klein" style="margin-top:10px">Aromen laut Rösterei, Noten von dir.</p>' : '') + '</section>';
  }
  function weekChart(shots) {
    var X = 26, W = 324, H = 140, B = 118, n = 12, now = weekStart(Date.now()), counts = [];
    for (var i = n - 1; i >= 0; i--) { var s = new Date(now); s.setDate(s.getDate() - 7 * i); counts.push({ start: s, c: 0 }); }
    shots.forEach(function (sh) { var t = weekStart(sh.createdAt).getTime(); counts.forEach(function (w) { if (w.start.getTime() === t) w.c++; }); });
    var max = Math.max(4, Math.max.apply(null, counts.map(function (w) { return w.c; }))), bw = (W - X) / n;
    var dm = function (d) { return d.getDate() + '.' + (d.getMonth() + 1) + '.'; };
    return '<svg class="bild" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Shots pro Woche, diese Woche ' + counts[n - 1].c + ', letzte Woche ' + counts[n - 2].c + '"><line x1="' + X + '" x2="' + W + '" y1="' + B + '" y2="' + B + '" stroke="var(--line)"/><text x="18" y="' + (B + 4) + '" text-anchor="end">0</text>' +
      counts.map(function (w, i) {
        var h = w.c / max * (B - 20), x = X + i * bw;
        return (w.c ? '<rect x="' + (x + 3) + '" y="' + (B - h) + '" width="' + (bw - 6) + '" height="' + h + '" rx="3" fill="var(' + (i === n - 1 ? '--acc' : '--wp') + ')"/><text x="' + (x + bw / 2) + '" y="' + (B - h - 5) + '" text-anchor="middle">' + w.c + '</text>' : '') +
          (i % 4 === 3 ? '<text x="' + (x + bw / 2) + '" y="' + (B + 16) + '" text-anchor="' + (i === n - 1 ? 'end' : 'middle') + '"' + (i === n - 1 ? ' dx="12"' : '') + '>ab ' + dm(w.start) + '</text>' : '');
      }).join('') + '</svg>';
  }
  function foldHead(t, sub) { return '<span><span class="block">' + esc(t) + '</span><span class="block klein">' + esc(sub) + '</span></span>'; }
  function fold(title, sub, inner, open) { return '<details data-k="' + esc(title) + '"' + (open ? ' open' : '') + '><summary>' + foldHead(title, sub) + '</summary><div class="innen">' + inner + '</div></details>'; }
  function viewReport() {
    var shots = all('Shots'), beans = all('Beans');
    if (!shots.length) return '<section class="karte"><p class="z aussage">Noch keine Shots</p><p style="margin-top:6px">Sobald du Shots erfasst, siehst du hier deine Auswertung.</p></section>';
    var rated = beans.map(function (b) { return Object.assign({}, b, { score: beanScore(b) }); }).filter(function (b) { return isNum(b.score) && b.score > 0; });
    var top = rated.slice().sort(function (a, b) { return b.score - a.score; }), desc = function (a, b) { return b.v - a.v; }, big = function (x) { return x.n >= 3; };
    var rl = groupAvg(rated, function (b) { return b.roastLevel ? ROAST[b.roastLevel] : null; }, ROAST.slice(1));
    var rb = groupAvg(rated, function (b) { var p = robustaPct(b.composition); return p == null ? null : p === 0 ? '100 % Arabica' : p <= 25 ? 'bis 25 % Robusta' : p < 50 ? '26–49 % Robusta' : 'ab 50 % Robusta'; }, ['100 % Arabica', 'bis 25 % Robusta', '26–49 % Robusta', 'ab 50 % Robusta']);
    var ro = groupAvg(rated, function (b) { return (b.roaster || '').replace(/ \(.*\)/, '') || null; }).filter(function (r) { return r.n > 1 || rated.length < 15; }).sort(desc);
    var bl = rl.filter(big).sort(desc)[0], bb = rb.filter(big).sort(desc)[0];
    var h = tasteCard() + aromaCard(aromaDiffs(rated)) + driftCard();
    var last30 = shots.filter(function (s) { return s.source !== 'import' && Date.now() - new Date(s.createdAt).getTime() < 30 * 864e5; }).length;
    var dr = shots.filter(function (s) { return s.drink && !imported(s); }).sort(byNew).slice(0, 12), best = top.length ? top.filter(function (b) { return b.score === top[0].score; }) : [], ro3 = ro.filter(big)[0] || ro[0];
    var wk = function (n) { var t = weekStart(Date.now()); t.setDate(t.getDate() - 7 * n); return shots.filter(function (s) { return s.source !== 'import' && weekStart(s.createdAt).getTime() === t.getTime(); }).length; };
    var sess = all('Sessions').filter(function (s) { return s.status === 'fertig'; }), spS = sess.map(function (s) { return shotsOfSession(s.id).length; }), flows = shots.map(flowOf).filter(isNum), ratios = shots.map(L.ratioOf).filter(isNum), step = sps();
    var pair = function (a, b) { return '<div class="paar weit"><span>' + a + '</span><span class="z">' + b + '</span></div>'; };
    h += '<section class="karte liste">' +
      fold(best.length > 1 ? 'Beste Bohnen' : 'Beste Bohne', best.length ? best.slice(0, 2).map(function (b) { return b.name; }).join(', ') + (best.length > 2 ? ' und ' + (best.length - 2) + ' weitere' : '') + ', Note ' + num(top[0].score, 1) : 'noch keine Note', '<div class="liste">' + top.slice(0, 10).map(function (b) { return '<button class="zeile" data-action="nav" data-to="#/bean/' + esc(b.id) + '">' + pic(b) + '<span class="wachs"><span class="block fett zweizeilig">' + esc(b.name) + '</span><span class="block klein kurz">' + esc((b.roaster || 'Rösterei fehlt').replace(/ \(.*\)/, '')) + '</span></span><span class="wert"><span class="z">' + num(b.score, 1) + '</span></span>' + ARROW + '</button>'; }).join('') + '</div>') +
      fold('Röstereien', ro3 ? ro3.label + ' ' + fixed(ro3.v, 1) + ' aus ' + count(ro3.n, 'Bohne', 'Bohnen') : 'noch zu wenig Bohnen', dotRows(ro.slice(0, 10)) + (rated.length >= 15 ? '<p class="klein" style="margin-top:8px">Nur Röstereien mit mindestens 2 bewerteten Bohnen.</p>' : '')) +
      fold('Röstgrad', gleich(rl, bl), dotRows(rl)) + fold('Mischung', gleich(rb, bb), dotRows(rb)) +
      fold('Shots pro Woche', 'diese Woche ' + wk(0) + ', letzte Woche ' + wk(1), weekChart(shots.filter(function (s) { return s.source !== 'import'; }))) +
      fold('Dial-In in Zahlen', spS.length ? 'im Schnitt ' + fixed(spS.reduce(function (a, b) { return a + b; }, 0) / spS.length, 1) + ' Shots bis zum Rezept' : 'noch kein Dial-In abgeschlossen', pair('Shots in den letzten 30 Tagen', last30) + pair('Bewertete Bohnen', rated.length + ' von ' + beans.length) + pair('Zuletzt mit Milch', dr.length ? dr.filter(function (s) { return s.drink === 'milk'; }).length + ' von ' + dr.length : '–') + pair('Abgeschlossene Dial-Ins', sess.length) + pair('Shots je Dial-In im Schnitt', spS.length ? fixed(spS.reduce(function (a, b) { return a + b; }, 0) / spS.length, 1) : '–') + pair('Übliche Zeit ab erstem Tropfen', flows.length ? num(L.median(flows), 1) + ' s' : '–') + pair('Übliches Verhältnis', ratios.length ? '1 zu ' + num(L.median(ratios), 1) : '–') + (step ? pair('Ein Schritt am Mahlgrad ändert etwa', num(step, 1) + ' s') : '')) + '</section>';
    return h;
  }

  /* ---------------- Fenster: Bohne bearbeiten ---------------- */
  function check(name, on, label, sub, extra) { return '<label class="haken"><span>' + label + (sub ? '<small>' + sub + '</small>' : '') + '</span><input type="checkbox"' + (name ? ' name="' + name + '"' : '') + (extra || '') + (on ? ' checked' : '') + '></label>'; }
  function viewBeanForm(b) {
    var isNew = !b; if (isNew) { st.notTwin = {}; st.twinHtml = ''; } b = b || { name: '', roastLevel: null };
    var inp = function (n, ph, x) { return '<input class="eingabe" name="' + n + '" value="' + esc(b[n]) + '" placeholder="' + esc(ph || '') + '"' + (x || '') + '>'; };
    var h = '<form id="form" data-submit="saveBean" data-voll="' + ['roaster', 'origin', 'process', 'roastLevel', 'composition', 'roasterNotes', 'roasterRecipe'].filter(function (k) { return b[k]; }).join(',') + '" style="display:flex;flex-direction:column;gap:12px"><input type="hidden" name="id" value="' + esc(b.id || '') + '"><section class="karte felder">' +
      field('Name', inp('name', 'Neunbar', ' required')) + field('Rösterei', inp('roaster', 'Elbgold', ' list="roasters"')) + '<datalist id="roasters">' + unique(all('Beans').map(function (x) { return x.roaster; })).map(function (r) { return '<option value="' + esc(r) + '">'; }).join('') + '</datalist>' + (isNew ? '<div id="dublette" role="status"></div>' : '') +
      field('Röstgrad', '<select class="eingabe" name="roastLevel">' + ROAST.map(function (r, i) { return opt(i || '', r || 'Keine Angabe', b.roastLevel || ''); }).join('') + '</select>') + field('Mischung', inp('composition', '80 % Arabica, 20 % Robusta')) + field('Geschmack laut Rösterei', inp('roasterNotes', 'Schokolade, Haselnuss')) + '</section>';
    if (isNew) h += '<section class="karte felder"><h3 class="titel">Packung</h3>' + field('Röstdatum', '<input class="eingabe" type="date" name="roastDate">') + field('Gewicht in g', '<input class="eingabe" type="number" inputmode="decimal" step="any" name="weightG" placeholder="250">') + '</section>';
    h += '<section class="karte liste">' + check('isDailyDriver', b.isDailyDriver, 'Hauptbohne', 'steht auf Start ganz oben') + check('inUse', b.inUse, 'Auch auf Start zeigen') + check('decaf', b.decaf, 'Entkoffeiniert') + (isNew ? '' : check('archived', b.archived, 'Archiviert', 'nicht mehr im Haus')) + '</section>';
    h += '<section class="karte liste"><details><summary><span>Mehr angeben</span></summary><div class="innen">' + field('Herkunft', inp('origin', 'Brasilien, Äthiopien')) + field('Aufbereitung', '<select class="eingabe" name="process">' + PROCESSES.map(function (p) { return opt(p[0], p[0] ? p[1] : 'Keine Angabe', b.process || ''); }).join('') + '</select>') +
      field('Rezept', inp('roasterRecipe', '18 g, 36 g Espresso, 27 s')) + field('Deine Notiz', '<textarea class="eingabe" name="notes" rows="3">' + esc(b.notes) + '</textarea>') + '</div></details></section>' +
      (isNew ? '' : '<button class="link rot" type="button" data-action="delBean" data-id="' + esc(b.id) + '">Bohne löschen</button>') + '</form>';
    return { title: isNew ? 'Bohne anlegen' : 'Bohne bearbeiten', sub: isNew ? '' : b.name, body: h, foot: '<button class="pille voll breit" type="submit" form="form">' + (isNew ? 'Bohne speichern' : 'Änderung speichern') + '</button>' };
  }

  function formTwin(f) { return f.id.value ? null : twinOf({ name: f.name.value, roaster: f.roaster.value, decaf: f.decaf.checked }, st.notTwin); }
  /* Läuft beim Tippen mit. Neu gezeichnet wird nur bei einer Änderung, damit nichts unter dem Finger springt. */
  function showTwin(f) {
    var el = $('#dublette'); if (!el) return;
    var twin = formTwin(f), html = twin ? twinCard(twin, 'twinYes', f.roastDate.value || f.weightG.value ? 'Ja, Packung dort anlegen' : 'Ja, vorhandene öffnen', 'twinNo', 'Nein, andere Sorte') : '';
    if (html !== st.twinHtml) { el.innerHTML = st.twinHtml = html; }
  }

  /* ---------------- Fenster: Shot erfassen ---------------- */
  var TASTE = [[-2, 'sehr', 'sehr sauer'], [-1, 'etwas', 'etwas sauer'], [0, 'genau', 'ausgewogen'], [1, 'etwas', 'etwas bitter'], [2, 'sehr', 'sehr bitter']];
  var NOTES = [[4, 'schlecht'], [6, 'geht so'], [7.5, 'gut'], [8.5, 'sehr gut'], [9.5, 'super']];
  /* Empfehlung in Worte fassen: Aussage, Grund, weitere Hinweise */
  function advice(sugg, last, v) {
    var n = sugg.change.grindSteps, f = flowOf(last), T = L.TARGET, dd = sugg.change.doseDelta, why;
    if (f === null) f = isNum(last.timeS) ? Math.max(0, L.round(last.timeS - (firstDrop() || 0), 1)) : null;
    var title = n ? count(Math.abs(n), 'Schritt', 'Schritte') + ' ' + (n > 0 ? 'feiner' : 'gröber') + ' mahlen: ' + gr(sugg.next.grind) : dd ? 'Bohnenmenge auf ' + num(sugg.next.doseIn, 1) + ' g setzen' : 'So lassen: ' + gr(sugg.next.grind);
    var bal = last.balance, taste = bal < 0 ? 'sauer' : bal > 0 ? 'bitter' : '';
    if (f !== null && (f < T.tMin || f > T.tMax)) why = 'Der letzte Shot war mit ' + num(f, 1) + ' Sekunden zu ' + (f < T.tMin ? 'schnell' : 'langsam') + (isNum(bal) && taste ? ' und schmeckte ' + taste : '') + '.';
    else if (f !== null && isNum(bal) && taste) why = 'Die Zeit passt, aber der letzte Shot war ' + taste + '.';
    else if (f !== null && !isNum(bal)) why = 'Die Zeit passt mit ' + num(f, 1) + ' Sekunden. Gib diesmal an, ob er sauer oder bitter schmeckt.';
    else if (f === null && !isNum(bal)) why = 'Beim letzten Shot fehlt die Zeit. Starte diesmal die Uhr, dann bekommst du eine Empfehlung.';
    else why = sugg.done ? 'Der letzte Shot war ausgewogen und gut bewertet.' : sugg.reasons[0].replace(/Ø/g, 'Schnitt');
    // Der Satz nennt den Grund für genau diesen Mahlgrad, auch wenn er aus früheren Shots kommt
    var more = sugg.reasons.slice(1), mid = more.filter(function (r) { return /^Bei .+ lief es zu schnell, bei /.test(r); })[0], stay = more.filter(function (r) { return /deshalb bleibt es hier/.test(r); })[0];
    if (mid) { more = [why].concat(more.filter(function (r) { return r !== mid && !/deshalb gleich auf/.test(r); })); why = mid.replace(/, deshalb .*$/, '.'); }
    else if (stay) { more = more.filter(function (r) { return r !== stay; }); why = 'Die Zeit passt, und einen Schritt ' + (bal > 0 ? 'gröber lief es schon zu schnell.' : 'feiner lief es schon zu langsam.'); }
    // Bohnenmenge als zweiter Hebel, siehe doseLever in logic.js
    if (sugg.lever) {
      var g = gr(sugg.next.grind), d = num(sugg.next.doseIn, 1) + ' g Bohnen';
      if (dd) title = n ? 'Mahlgrad ' + g + ' mit ' + d : d + ', Mahlgrad bleibt ' + g;
      why = sugg.lever.why; more = sugg.reasons.slice(1);
    }
    return { title: title, why: why, more: more };
  }
  function doseRange() { return num(L.DOSE.min, 1) + ' bis ' + num(L.DOSE.max, 1) + ' g'; }
  function comma(v, d) { return v.toFixed(d).replace('.', ','); }
  function stepper(label, sub, name, val, step, dec, extra) {
    if (isNum(val)) { var own = (String(L.round(val, 2)).split('.')[1] || '').length; dec = Math.max(dec, own); }
    var btn = function (d, w, p) { return '<button type="button" class="rund" data-action="step" data-f="' + name + '" data-d="' + d + '" data-p="' + dec + '" aria-label="' + esc(label) + ' ' + w + '">' + icon(p) + '</button>'; };
    return '<div class="regler"><label class="wachs" for="f-' + name + '"><span class="block fett">' + esc(label) + '</span><span class="block klein"' + (extra || '') + '>' + sub + '</span></label>' + btn(-step, 'weniger', 'M5 12h14') +
      '<input id="f-' + name + '" name="' + name + '" type="text" inputmode="decimal" autocomplete="off" value="' + (isNum(val) ? comma(val, dec) : '') + '" placeholder="–" data-input="' + name + '">' + btn(step, 'mehr', 'M5 12h14M12 5v14') + '</div>';
  }
  function seg(g, list, cur, cls) {
    return '<div class="wahl ' + (cls || '') + '" role="group">' + list.map(function (o) { return '<button type="button" data-action="seg" data-g="' + g + '" data-v="' + o[0] + '" aria-pressed="' + (cur === o[0]) + '"' + (o[2] ? ' aria-label="' + o[2] + '"' : '') + (cur === o[0] ? ' class="on"' : '') + '>' + o[1] + '</button>'; }).join('') + '</div>';
  }
  /* Herkunft steht am Ende in Klammern, etwa „(Forum)“. Ohne Klammer stammt das Rezept von der Rösterei, Unklares heißt nur „Rezept“. */
  function recipeSource(raw) {
    var notes = String(raw || '').match(/\([^()]*[a-zäöü]{3,}[^()]*\)/ig) || [];
    if (!notes.length) return { label: 'Rezept der Rösterei', text: String(raw || '') };
    var m = /^([^()]*(?:\([\d:.,\s–-]+\)[^()]*)*)\(\s*(Testbericht|Forum|Händler|Shop|Blog|Video|Rösterei)(?:\s*[,:]\s*([^()]+))?\s*\)\s*\.?$/i.exec(raw);
    if (notes.length > 1 || !m) return { label: 'Rezept', text: raw };
    var k = m[2].charAt(0).toUpperCase() + m[2].slice(1).toLowerCase();
    return { label: (k === 'Rösterei' ? 'Rezept der Rösterei' : 'Rezept laut ' + k) + (m[3] ? ', ' + m[3].trim() : ''), text: m[1].trim() };
  }
  /* Rezepttext in den Wörtern der App: keine Pfeile und Kürzel, Menge immer als Bohnen und Espresso */
  function recipeText(t) {
    return t.trim().replace(/^((?:ca\. )?[\d.,]+(?:\s*(?:–|-|bis)\s*[\d.,]+)?\s*g)(?=\s*,)/, '$1 Bohnen').replace(/\bErtrag\b/g, 'Espresso').replace(/\bmind\./gi, 'mindestens').replace(/\b(\d+)\s*(s|g|ml)\b/g, '$1 $2')
      .replace(/(\d\s*g)(?:\s+Bohnen)?\s*(?:→|->)\s*((?:ca\.\s*)?[\d.,]+(?:\s*(?:–|-|bis)\s*[\d.,]+)?\s*(?:g|ml))(?:\s+Espresso)?/g, '$1 Bohnen, $2 Espresso')
      .replace(/\s*\((1\s*:\s*[^()]+)\)/g, ', Verhältnis $1').replace(/\b(Ratio|Brew Ratio)\b/gi, 'Verhältnis')
      .replace(/\b1\s*:\s*(\d+(?:[.,]\d+)?)\s*(?:–|-|bis)\s*(?:1\s*:\s*)?(\d+(?:[.,]\d+)?)/g, '1 zu $1 bis $2').replace(/\b1\s*:\s*(\d)/g, '1 zu $1');
  }
  /* Rezept zur Sorte, ganz oben beim nächsten Shot. Weicht es von den festen Zielen ab, nennt ein Satz, was weiter gilt. */
  function recipeCard(b, small) {
    var raw = String(b.roasterRecipe || '').trim(); if (!raw) return '';
    var src = recipeSource(raw), text = recipeText(src.text), T = L.TARGET, keep = [];
    var d = /(\d+(?:[.,]\d+)?)(?:\s*(?:–|-|bis)\s*(\d+(?:[.,]\d+)?))?\s*g(?![a-zäöü])(?!\s*Espresso)/i.exec(text);
    if (d && (parseNum(d[1]) > L.DOSE.max || parseNum(d[2] || d[1]) < L.DOSE.min)) keep.push(doseRange() + ' Bohnen');
    if (/\d\s*(s|sek\.?|sekunden)(?![a-zäöü])/i.test(text)) keep.push(T.tMin + ' bis ' + T.tMax + ' s ab dem ersten Tropfen');
    var rule = keep.length ? '<p class="klein">Für dich gilt weiter: ' + keep.join(' und ') + '.</p>' : '';
    // Läuft schon eine Empfehlung, steht das Rezept klein in ihrer Karte, damit die Uhr ohne Scrollen erreichbar bleibt
    if (small) return { line: '<p class="klein zweizeilig" style="margin-top:4px">' + esc(src.label + ': ' + text) + '</p>', more: (text.length > 60 ? '<p class="klein">' + esc(src.label + ': ' + text) + '</p>' : '') + rule };
    return '<section class="karte rezept"><h3 class="klein">' + esc(src.label) + '</h3><p class="z ' + (text.length > 70 ? 'titel' : 'aussage') + '">' + esc(text) + '</p>' + rule + '</section>';
  }
  function viewShot(q, ed) {
    var beans = all('Beans').filter(function (b) { return !b.archived; }).sort(function (a, b) { return (b.isDailyDriver - a.isDailyDriver) || a.name.localeCompare(b.name, 'de'); });
    var bean = ed ? get('Beans', ed.beanId) : get('Beans', q.bean) || mainBeans()[0] || beans[0];
    if (bean && bean.archived) beans.push(bean);
    if (!bean) return { title: ed ? 'Shot bearbeiten' : 'Shot erfassen', body: '<section class="karte"><p>' + (ed ? 'Die Bohne zu diesem Shot ist gelöscht.' : 'Lege zuerst eine Bohne an.') + '</p>' + (ed ? '<button class="link rot" data-action="delShot" data-id="' + esc(ed.id) + '">Shot löschen</button>' : '') + '</section>', foot: ed ? '' : '<button class="pille breit" data-action="nav" data-to="#/new-bean">Bohne anlegen</button>' };
    var sess = ed ? get('Sessions', ed.sessionId) : openSession(bean.id);
    var sessShots = sess && !ed ? shotsOfSession(sess.id).reverse() : [];
    var lastSess = sessShots[sessShots.length - 1] || null;
    var from = ed || get('Shots', q.from) || lastSess;
    var base = from || refShot(bean);
    var sugg = null, start = null, planned = null;
    // Empfehlung: im laufenden Dial-In immer auf Basis des letzten Shots
    if (!ed && lastSess && !q.from) sugg = L.suggestNext(lastSess, { step: grindStep(), smallerIsFiner: settings.smallerIsFiner, secPerStep: sps(), useTemp: settings.showTemp, firstDropS: firstDrop(), history: sessShots });
    // Geplantes Startrezept an der Bohne (erster Shot im Dial-In oder ohne Historie)
    if (!ed && !from && (isNum(bean.nextDoseIn) || isNum(bean.nextYieldOut) || (sess && isNum(bean.nextGrind)))) planned = { doseIn: bean.nextDoseIn, yieldOut: bean.nextYieldOut, grind: bean.nextGrind };
    if (!base && !planned) start = L.startRecipe(bean, all('Beans'), shotsById(), settings.grinderId, { firstDropS: firstDrop(), step: grindStep(), smallerIsFiner: settings.smallerIsFiner, secPerStep: sps() });
    var v = {
      doseIn: planned && isNum(planned.doseIn) ? planned.doseIn : (base ? base.doseIn : (start ? start.doseIn : 18)),
      grind: isNum(bean.nextGrind) && !from ? bean.nextGrind : (base ? base.grind : (start ? start.grind : 3.7)),
      timeS: null,
      yieldOut: planned && isNum(planned.yieldOut) ? planned.yieldOut : (base ? base.yieldOut : (start ? start.yieldOut : 36)),
      tempC: base && isNum(base.tempC) ? base.tempC : 93,
      drink: sess && sess.goal === 'espresso' ? 'espresso' : 'milk',
      milkMl: base && base.milkMl ? base.milkMl : 150
    };
    if (ed) Object.assign(v, { grind: ed.grind, timeS: ed.timeS, tempC: ed.tempC, drink: ed.drink || '', milkMl: ed.milkMl });
    if (sugg) Object.assign(v, { doseIn: sugg.next.doseIn, grind: sugg.next.grind, yieldOut: sugg.next.yieldOut, tempC: isNum(sugg.next.tempC) ? sugg.next.tempC : v.tempC });
    var manualGrind = sugg && isNum(bean.nextGrind) && bean.nextGrind !== sugg.next.grind;
    if (manualGrind) { v.grind = bean.nextGrind; if (sugg.lever) v.doseIn = lastSess.doseIn; }
    st.form = { beanId: bean.id, sessionId: sess ? sess.id : '', balance: null, body: null, sweetness: null, flavors: [], drink: v.drink };
    // Vorlauf dieses Shots: vorgegeben aus der Maschine, beim Bearbeiten der gespeicherte Wert. preset gilt, wenn das Feld leer ist.
    st.form.preset = ed && imported(ed) ? null : firstDrop() || 0;
    st.form.pre = st.form.shown = ed && isNum(ed.firstDropS) ? ed.firstDropS : st.form.preset;
    if (ed) Object.assign(st.form, { editId: ed.id, balance: isNum(ed.balance) ? ed.balance : null, body: isNum(ed.body) ? ed.body : null, sweetness: isNum(ed.sweetness) ? ed.sweetness : null,
      flavors: String(ed.flavors || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean) });
    var bag = (ed && get('Bags', ed.bagId)) || currentBag(bean.id), bags = bagsOf(bean.id), rating = ed && ed.rating ? ed.rating : 0;

    var h = '<form id="form" data-submit="saveShot" style="display:flex;flex-direction:column;gap:12px" novalidate>' + (ed || sugg ? '' : recipeCard(bean)), rez = sugg && recipeCard(bean, true) || { line: '', more: '' };
    if (sugg) {
      var a = advice(sugg, lastSess, v), g0 = lastSess.grind, g1 = sugg.next.grind, d0 = lastSess.doseIn, d1 = sugg.next.doseIn, byDose = !!sugg.lever && d0 !== d1;
      h += '<section class="rat"><div class="klein">Empfehlung für diesen Shot</div><div class="z aussage" style="margin:2px 0 4px">' + esc(a.title) + '</div><p>' + esc(a.why) + '</p>' + rez.line + (manualGrind ? '<p>Eingetragen ist ' + gr(bean.nextGrind) + ', weil du das vorgemerkt hattest.</p>' : '') +
        ((g0 !== g1 || byDose) && isNum(g0) ? '<div class="wahl" role="group" aria-label="' + (byDose ? 'Mahlgrad und Bohnen' : 'Mahlgrad') + ' wählen">' + [[g1, d1, 'empfohlen'], [g0, d0, 'wie zuletzt']].map(function (o) {
          var on = v.grind === o[0] && (!byDose || v.doseIn === o[1]);
          return '<button type="button" data-action="useGrind" data-v="' + o[0] + '"' + (byDose ? ' data-dose="' + o[1] + '"' : '') + ' aria-pressed="' + on + '"' + (on ? ' class="on"' : '') + '>' + (byDose && g0 === g1 ? num(o[1], 1) + ' g' : gr(o[0])) + ' ' + o[2] + '</button>'; }).join('') + '</div>' : '') +
        (a.more.length || rez.more ? '<details><summary><span>Genauer</span></summary>' + a.more.map(function (r) { return '<p class="klein">' + esc(r) + '</p>'; }).join('') + rez.more + '</details>' : '') + '</section>';
    } else if (planned || start) {
      h += '<section class="rat"><div class="klein">Startrezept für diesen Shot</div><div class="z aussage" style="margin:2px 0 4px">Mahlgrad ' + gr(v.grind) + ', ' + num(v.doseIn, 1) + ' g, ' + num(v.yieldOut, 1) + ' g Espresso</div><p>' +
        (planned ? 'Das ist für diese Bohne geplant und schon eingetragen.' : (start.similar ? 'Abgeleitet aus ähnlichen Bohnen: ' : 'Abgeleitet aus deinen gut bewerteten Bohnen: ') + esc(start.basedOn.slice(0, 3).join(', ')) + (start.basedOn.length > 3 ? ' und ' + (start.basedOn.length - 3) + ' weitere' : '') + '.') + '</p></section>';
    }
    h += '<section class="karte eng"><label class="bohnenwahl">' + pic(bean) + '<span class="fett">Bohne</span><select name="beanId"' + (ed ? '' : ' data-change="shotBean"') + '>' + beans.map(function (b) { return opt(b.id, b.name, bean.id); }).join('') + '</select>' + ARROW + '</label>' +
      stepper('Mahlgrad', settings.smallerIsFiner ? 'kleiner ist feiner' : 'größer ist feiner', 'grind', v.grind, grindStep(), 1) + stepper('Bohnen', doseRange(), 'doseIn', v.doseIn, 0.1, 1) + stepper('Espresso', '', 'yieldOut', v.yieldOut, 0.5, 1, ' id="ratio"') +
      (settings.showTemp ? stepper('Temperatur', 'in °C', 'tempC', v.tempC, 0.5, 1) : '') + '</section>';
    h += '<section class="karte"><div class="reihe"><div class="wachs"><div class="klein" id="sw-name"></div><div class="z gross" id="sw-live">–</div></div><button type="button" id="sw-btn" class="pille" data-action="stopwatch">Uhr starten</button></div>' +
      '<div id="sw-skala">' + scale(null, 'sw-mark') + '</div><p class="klein" id="sw-phase" style="margin-top:8px" role="status"></p>' +
      '<div id="zeit-hand" class="trenn" style="margin:12px -6px 0 0;padding-top:4px">' + stepper('Gesamtzeit', 'in s, ab Start der Pumpe', 'timeS', v.timeS, 1, 0) + stepper('Erster Tropfen', st.form.preset === null ? 'in s, nicht bekannt' : 'Vorgabe ' + num(st.form.preset, 1) + ' s', 'firstDropS', st.form.pre, 0.5, 1) + '</div></section>';
    h += '<section class="karte"><h3 class="titel" style="margin-bottom:8px">Wie hat er geschmeckt?</h3>' + seg('balance', TASTE, st.form.balance) + '<div class="enden"><span>sauer</span><span>ausgewogen</span><span>bitter</span></div>' +
      '<h3 class="titel" style="margin:16px 0 8px">Deine Note<span id="rating-out" class="z"></span></h3><div class="wahl noten" id="noten" role="group" aria-label="Note">' + NOTES.map(function (n) { return '<button type="button" data-action="note" data-v="' + n[0] + '"><span class="z">' + num(n[0], 1) + '</span><small>' + n[1] + '</small></button>'; }).join('') + '</div></section>';
    h += seg('drink', [['milk', 'Mit Milch<span id="ml">' + (v.milkMl ? ', ' + num(v.milkMl, 0) + ' ml' : '') + '</span>'], ['espresso', 'Pur']], v.drink);
    h += '<section class="karte liste"><details><summary><span>Mehr angeben</span></summary><div class="innen">' +
      stepper('Genaue Note', '0 heißt ohne Note', 'rating', rating, 0.5, 1) + '<div id="milk-field"' + (v.drink === 'milk' ? '' : ' style="display:none"') + '>' + stepper('Milch', 'in ml', 'milkMl', v.milkMl, 10, 0) + '</div>' +
      '<div class="felder" style="margin-top:12px">' + field('Notiz', '<textarea class="eingabe" name="notes" rows="2" placeholder="Kanalbildung, Puck nass">' + esc(ed ? ed.notes : '') + '</textarea>') +
      '<div><div class="klein" style="margin-bottom:4px">Körper, dünn bis sirupig</div>' + seg('body', [1, 2, 3, 4, 5].map(function (i) { return [i, i]; }), st.form.body) + '</div><div><div class="klein" style="margin-bottom:4px">Süße, wenig bis viel</div>' + seg('sweetness', [1, 2, 3, 4, 5].map(function (i) { return [i, i]; }), st.form.sweetness) + '</div>' +
      '<div><div class="klein" style="margin-bottom:4px">Aromen</div><div class="wahl viele">' + FLAVORS.map(function (f) { var on = st.form.flavors.indexOf(f) !== -1; return '<button type="button" data-action="flavor" data-v="' + esc(f) + '" aria-pressed="' + on + '"' + (on ? ' class="on"' : '') + '>' + esc(f) + '</button>'; }).join('') + '</div></div>' +
      (ed ? field('Datum und Uhrzeit', '<input class="eingabe" type="datetime-local" name="createdAt" value="' + esc(localDT(ed.createdAt)) + '">') : '') +
      (bags.length > 1 ? field('Packung', '<select class="eingabe" name="bagId">' + bags.map(function (g) { return opt(g.id, (g.roastDate ? 'Röstung ' + new Date(g.roastDate + 'T00:00:00').toLocaleDateString('de-DE') : 'Ohne Röstdatum') + (g.status === 'leer' ? ', leer' : ''), bag && bag.id); }).join('') + '</select>') : '<input type="hidden" name="bagId" value="' + esc(bag ? bag.id : '') + '">') + '</div>' +
      check('makeRef', ed && bean.referenceShotId === ed.id, 'Als dein Rezept speichern', 'gilt als Vorgabe für diese Bohne') + '</div></details></section>';
    if (ed) h += '<section class="karte liste"><button type="button" class="link voll" data-action="nav" data-to="#/shot?bean=' + esc(bean.id) + '&from=' + esc(ed.id) + '">Shot mit diesen Werten wiederholen ›</button><button type="button" class="link voll rot" data-action="delShot" data-id="' + esc(ed.id) + '">Shot löschen</button></section>';
    return { title: ed ? 'Shot bearbeiten' : 'Shot erfassen', sub: ed ? bean.name + ', ' + dayText(ed.createdAt).replace('Heute', 'heute').replace('Gestern', 'gestern') + ', ' + clock(ed.createdAt) + ' Uhr' : bean.name + (sess ? ', Dial-In Shot ' + (sessShots.length + 1) : ''), body: h + '</form>',
      foot: '<button class="pille voll breit" type="submit" form="form">' + (ed ? 'Änderung speichern' : 'Shot speichern') + '</button>' };
  }
  function updateRatio() {
    var f = $('form[data-submit="saveShot"]'); if (!f) return;
    var d = parseNum(f.doseIn.value), y = parseNum(f.yieldOut.value), g = parseNum(f.grind.value), r = parseNum(f.rating.value), ml = parseNum(f.milkMl.value);
    $('#ratio').textContent = d && y ? 'Verhältnis 1 zu ' + num(y / d, 1) : 'in g';
    document.querySelectorAll('[data-action="useGrind"]').forEach(function (b) { press(b, Number(b.dataset.v) === g && (!b.dataset.dose || Number(b.dataset.dose) === d)); });
    var hit = false; document.querySelectorAll('#noten button').forEach(function (b) { var on = Number(b.dataset.v) === r; hit = hit || on; press(b, on); });
    $('#rating-out').textContent = r > 0 && !hit ? ': ' + num(r, 1) : '';
    $('#ml').textContent = ml ? ', ' + num(ml, 0) + ' ml' : '';
  }
  function press(b, on) { b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }

  /* Uhr (Zehntelsekunden, Bildschirm bleibt an). Gespeichert wird die Gesamtzeit ab Start der Pumpe. */
  function showTime() {
    var f = $('form[data-submit="saveShot"]'); if (!f) return;
    var t = parseNum(f.timeS.value), pre = st.form.pre, run = !!st.sw, fl = t === null ? null : L.round(t - (pre || 0), 1), T = L.TARGET, m = $('#sw-mark');
    var one = function (x) { return comma(x, 1); };
    $('#sw-name').textContent = pre === null ? 'Gesamtzeit' : 'Zeit ab dem ersten Tropfen'; $('#sw-skala').style.display = pre === null ? 'none' : '';
    $('#sw-live').textContent = fl === null || (!run && pre !== null && fl < 0) ? '–' : (run ? one(Math.max(0, fl)) : num(Math.max(0, fl), 1)) + ' s';
    if (m) { m.style.display = fl !== null && fl > 0 ? '' : 'none'; m.style.left = Math.max(3, Math.min(97, ((fl || 0) - 10) / 40 * 100)) + '%'; }
    $('#sw-phase').textContent = pre === null ? 'Importierter Shot, der erste Tropfen ist nicht bekannt.' :
      !run && fl !== null && fl < 0 ? 'Der erste Tropfen liegt nach dem Ende des Shots. Prüfe die beiden Zeiten.' :
      run ? (fl < 0 ? 'Noch ' + one(-fl) + ' s bis zum ersten Tropfen.' : fl < T.tMin ? 'Ab ' + T.tMin + ' Sekunden bist du im Zielbereich.' : fl <= T.tMax ? 'Im Zielbereich.' : 'Schon über dem Zielbereich.') :
      t === null ? 'Starte die Uhr zusammen mit der Pumpe.' + (pre ? ' Der erste Tropfen kommt nach etwa ' + num(pre, 1) + ' Sekunden.' : '') : 'Der Shot war ' + verdict(Math.max(0, fl)).word + '.';
    $('#sw-phase').classList.toggle('fehler', !run && pre !== null && fl !== null && fl < 0);
    $('#sw-btn').textContent = run ? 'Stoppen' : t === null ? 'Uhr starten' : 'Neu messen';
    $('#zeit-hand').style.display = run ? 'none' : '';
  }
  function setDrop() { var v = parseNum($('form[data-submit="saveShot"]').firstDropS.value); st.form.pre = v === null ? st.form.preset : Math.max(0, v); showTime(); }
  function toggleStopwatch() {
    if (st.sw) return stopStopwatch();
    var t0 = performance.now(), f = $('form[data-submit="saveShot"]');
    st.dirty = true; f.timeS.value = '0,0';
    st.sw = setInterval(function () { f.timeS.value = comma((performance.now() - t0) / 1000, 1); showTime(); }, 100);
    showTime();
    // Uhr und Skala ganz ins Bild holen, falls ein Teil verdeckt ist
    var card = $('#sw-btn').closest('.karte'), box = card.closest('.inhalt').getBoundingClientRect(), c = card.getBoundingClientRect();
    if (c.bottom > box.bottom || c.top < box.top) card.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (w) { if (st.sw) st.wake = w; else w.release(); }).catch(function () {});
  }
  function stopStopwatch() {
    if (st.sw) { clearInterval(st.sw); st.sw = null; showTime(); }
    if (st.wake) { st.wake.release().catch(function () {}); st.wake = null; }
  }

  /* ---------------- Ansicht: Einstellungen ---------------- */
  function row2(title, sub, val) { return '<span><span class="block">' + esc(title) + '</span><span class="block klein">' + esc(sub) + '</span></span>' + (val ? '<span class="z">' + esc(val) + '</span>' : ''); }
  function viewSettings() {
    var eq = function (t) { return all('Equipment').filter(function (e) { return e.type === t; }); }, ms = eq('machine'), gs = eq('grinder'), s = sps(), am = machine(), ag = grinder();
    var h = head('Maschine und Mühle') + '<section class="karte liste">' + ms.map(function (m) {
      return '<details><summary>' + row2(m.name, ms.length > 1 && m === am ? 'Aktive Maschine, erster Tropfen nach' : 'Erster Tropfen nach', isNum(m.firstDropS) ? num(m.firstDropS, 1) + ' s' : '–') + '</summary><div class="innen">' + field('Name', '<input class="eingabe" data-machine-name="' + esc(m.id) + '" value="' + esc(m.name) + '">') +
        field('Sekunden vom Start der Pumpe bis zum ersten Tropfen', '<input class="eingabe" type="number" inputmode="decimal" step="any" data-machine-drop="' + esc(m.id) + '" value="' + esc(isNum(m.firstDropS) ? m.firstDropS : '') + '">') +
        (ms.length > 1 ? '<label class="haken"><span>Diese Maschine benutze ich</span><input type="radio" name="activeMachine" value="' + esc(m.id) + '"' + (m === am ? ' checked' : '') + '></label>' : '') + '<button class="link" data-action="saveEquipment">Maschine speichern ›</button></div></details>';
    }).join('') + gs.map(function (g) {
      return '<details><summary>' + row2(g.name, gs.length > 1 && g === ag ? 'Aktive Mühle, Schritt am Mahlgrad' : 'Schritt am Mahlgrad', gr(g.grindStep || 0.05)) + '</summary><div class="innen">' + field('Name', '<input class="eingabe" data-grinder-name="' + esc(g.id) + '" value="' + esc(g.name) + '">') +
        field('Kleinster Schritt am Mahlgrad', '<input class="eingabe" type="number" inputmode="decimal" step="any" data-grinder-step="' + esc(g.id) + '" value="' + esc(g.grindStep || 0.05) + '">') +
        (gs.length > 1 ? '<label class="haken"><span>Diese Mühle benutze ich</span><input type="radio" name="activeGrinder" value="' + esc(g.id) + '"' + (g === ag ? ' checked' : '') + '></label>' : '') +
        (g === ag && s ? '<p class="klein" style="margin-top:12px">Ein Schritt ändert die Zeit um etwa ' + num(s, 1) + ' Sekunden, gelernt aus deinen Shots.</p>' : '') + '<button class="link" data-action="saveEquipment">Mühle speichern ›</button></div></details>';
    }).join('') + check('', settings.smallerIsFiner, 'Kleinere Zahl ist feiner', 'bei der Varia VS3 an', ' data-change="finer"') + check('', settings.showTemp, 'Temperatur erfassen', '', ' data-change="showTemp"') +
      '<button class="link voll" data-action="addMachine">Weitere Maschine anlegen ›</button><button class="link voll" data-action="addGrinder">Weitere Mühle anlegen ›</button></section>';
    h += head('Zielwerte') + '<section class="karte liste"><div class="zeile"><span class="wachs">' + row2('Zeit', 'ab dem ersten Tropfen').replace(/^<span>|<\/span>$/g, '') + '</span><span class="z" style="font-size:1.0625rem">' + L.TARGET.tMin + '–' + L.TARGET.tMax + ' s</span></div><div class="zeile"><span class="wachs">' + row2('Bohnenmenge', 'Grenzen beim Einstellen').replace(/^<span>|<\/span>$/g, '') + '</span><span class="z" style="font-size:1.0625rem">' + num(L.DOSE.min, 1) + '–' + num(L.DOSE.max, 1) + ' g</span></div></section>';
    h += head('Daten') + '<section class="karte liste"><details' + (configured() ? '' : ' open') + '><summary>' + row2('Google Sheet', (configured() ? (settings.lastSync ? 'Zuletzt gespeichert ' + dayText(new Date(settings.lastSync).toISOString()).replace('Heute', 'heute').replace('Gestern', 'gestern') + ' um ' + clock(settings.lastSync) + ' Uhr' : 'Verbunden, noch nichts gespeichert') : 'Noch nicht verbunden') + (outbox.length ? ', ' + outbox.length + ' offen' : '')) + '</summary><div class="innen">' +
      field('Adresse der Web-App, endet auf /exec', '<input id="set-url" class="eingabe" type="url" value="' + esc(settings.apiUrl || '') + '" placeholder="https://script.google.com/macros/s/…/exec">') + field('API-Token', '<input id="set-token" class="eingabe" type="password" value="' + esc(settings.token || '') + '" autocomplete="off">') +
      '<button class="link voll" data-action="saveConn">Verbindung speichern ›</button>' + (configured() ? '<button class="link voll trenn" data-action="syncNow">Jetzt abgleichen ›</button>' : '') + '</div></details>' +
      '<details><summary>' + row2('Sicherung', 'Als Datei auf dem iPhone ablegen') + '</summary><div class="innen"><button class="link voll" data-action="exportJson">Alle Daten sichern (JSON) ›</button><button class="link voll trenn" data-action="exportCsv">Shots als Tabelle sichern (CSV) ›</button></div></details>' +
      '<details><summary>' + row2('Import', 'Sicherung oder Backup der alten App') + '</summary><div class="innen">' + field('Datei auswählen', '<input type="file" class="eingabe" accept=".json,application/json" data-change="importFile">') + '<p class="klein" style="margin-top:8px">Gleiche Einträge werden überschrieben, nicht verdoppelt.</p></div></details></section>';
    return h + '<p class="klein" style="margin:0 4px">' + count(all('Beans').length, 'Bohne', 'Bohnen') + ', ' + count(all('Shots').length, 'Shot', 'Shots') + ', ' + count(all('Bags').length, 'Packung', 'Packungen') + '</p>';
  }

  /* ---------------- Aktionen ---------------- */
  /* Nur das eine Bild neu zeichnen, damit nichts springt */
  function redraw(k) {
    var el = $('[data-bildnr="' + k + '"]'), b = get('Beans', k.replace(/^(zeit|mahl|drift)-/, '')), l = b ? timed(b) : null; if (!el) return;
    if (k === 'geschmack') el.innerHTML = tasteDots(tasted().filter(function (s) { return isNum(s.balance); }));
    else if (k === 'aroma') el.innerHTML = aromaPic(aromaDiffs(all('Beans').map(function (x) { return Object.assign({}, x, { score: beanScore(x) }); }).filter(function (x) { return x.score > 0; })));
    else if (b && /^drift-/.test(k)) el.innerHTML = driftPic(b, driftOf(b).d);
    else if (l && /^zeit-/.test(k)) el.innerHTML = timeDots(b, l);
    else if (l) { var gs = grindGroups(l); el.innerHTML = grindDots(b, l, gs, bestGrind(gs)); }
  }
  var actions = {
    nav: function (d) { go(d.to); },
    syncNow: function () { syncNow(true); },
    quickShot: function () { go('#/shot'); },
    close: function () { go(st.back || '#/'); },
    closeOutside: function () { if (!st.dirty && !st.sw) go(st.back || '#/'); else toast('Du hast noch nicht gespeichert. Zum Verwerfen oben rechts schließen.', true); },
    chartSel: function (d) { var i = Number(d.i); if (i < 0) return; st.sel = i; $('#verlauf').innerHTML = chart(get('Beans', st.route.id)); },
    dotGo: function (d) { if (!d.i) return; st.dot = { k: d.k, i: d.i }; redraw(d.k); var el = $('[data-bildnr="' + d.k + '"]'), b = el && el.querySelectorAll('.ablese button'); if (b && d.dir) b[d.dir].focus(); },
    dotTap: function (d, el, e) {
      var p = [].map.call(el.querySelectorAll('circle[data-i]'), function (c) { var r = c.getBoundingClientRect(); return { i: c.dataset.i, d: Math.hypot(r.left + r.width / 2 - e.clientX, r.top + r.height / 2 - e.clientY) }; }).sort(function (a, b) { return a.d - b.d; })[0];
      if (!p || p.d > 44) st.dot = null; else st.dot = st.dot && st.dot.k === d.k && st.dot.i === p.i ? null : { k: d.k, i: p.i };
      redraw(d.k);
    },
    aroma: function (d) { st.aroma = st.aroma === d.v ? null : d.v; redraw('aroma'); var g = $('[data-action="aroma"][data-v="' + d.v + '"]'); if (g) g.focus({ preventScroll: true }); },
    refTake: function (d) { var b = get('Beans', d.id); st.refUndo = { id: b.id, old: b.referenceShotId }; put('Beans', { id: b.id, referenceShotId: d.shot }); render(); },
    refKeep: function (d) { settings.keepRef = settings.keepRef || {}; settings.keepRef[d.id] = d.shot; saveSettings(); st.refUndo = { id: d.id, kept: true }; render(); },
    refUndo: function () { var u = st.refUndo; st.refUndo = null; if (!u) return; if (u.kept) { delete settings.keepRef[u.id]; saveSettings(); } else put('Beans', { id: u.id, referenceShotId: u.old }); render(); },
    listSort: function (d) { st.listSort = d.v; render(); },
    useGrind: function (d) { var f = $('form[data-submit="saveShot"]'), el = f.grind; if (d.dose) f.doseIn.value = comma(Number(d.dose), 1); el.value = comma(Number(d.v), Math.max(1, (String(d.v).split('.')[1] || '').length)); st.dirty = true; updateRatio(); },
    undo: function () {
      var u = st.undo; if (!u) return; st.undo = null;
      put(u.table, { id: u.id, deleted: false });
      if (u.refBean && get('Beans', u.refBean)) put('Beans', { id: u.refBean, referenceShotId: u.id });
      render();
    },
    toggleArchived: function () { st.showArchived = !st.showArchived; render(); },
    place: function (d) {
      if (d.v === 'dd') all('Beans').forEach(function (b) { if (b.id !== d.id && b.isDailyDriver) put('Beans', { id: b.id, isDailyDriver: false, inUse: true }); });
      put('Beans', { id: d.id, isDailyDriver: d.v === 'dd', inUse: d.v === 'use' });
      render();
    },
    step: function (d) {
      var f = $('form[data-submit="saveShot"]'); var el = f[d.f];
      var cur = parseNum(el.value); if (cur === null) cur = d.f === 'timeS' ? L.TARGET.tMin + (st.form.pre || 0) - Number(d.d) : d.f === 'firstDropS' ? (firstDrop() || 0) - Number(d.d) : 0;
      var nv = Math.max(0, cur + Number(d.d));
      if (d.f === 'doseIn') nv = Math.min(L.DOSE.max, Math.max(L.DOSE.min, nv));
      if (d.f === 'rating') nv = Math.min(10, nv);
      var dec = Math.max(Number(d.p), (String(L.round(nv, 2)).split('.')[1] || '').length);
      el.value = comma(nv, dec);
      st.dirty = true; updateRatio(); if (d.f === 'timeS') showTime(); if (d.f === 'firstDropS') setDrop();
    },
    stopwatch: toggleStopwatch,
    note: function (d) { var el = $('form[data-submit="saveShot"]').rating; el.value = parseNum(el.value) === Number(d.v) ? '0,0' : comma(Number(d.v), 1); st.dirty = true; updateRatio(); },
    seg: function (d, el) {
      var g = d.g, v = g === 'drink' ? d.v : Number(d.v);
      st.form[g] = st.form[g] === v && g !== 'drink' ? null : v;
      el.parentNode.querySelectorAll('button').forEach(function (b) { press(b, b === el && st.form[g] !== null); });
      st.dirty = true;
      if (g === 'drink') $('#milk-field').style.display = v === 'milk' ? '' : 'none';
    },
    flavor: function (d, el) {
      var i = st.form.flavors.indexOf(d.v);
      if (i >= 0) st.form.flavors.splice(i, 1); else st.form.flavors.push(d.v);
      press(el, i < 0); st.dirty = true;
    },
    delShot: function (d) {
      var s = get('Shots', d.id), b = get('Beans', s.beanId), wasRef = !!b && b.referenceShotId === s.id;
      remove('Shots', s.id);
      if (wasRef) put('Beans', { id: b.id, referenceShotId: '' });
      offerUndo({ table: 'Shots', id: s.id, refBean: wasRef ? b.id : '' });
      go(st.back || '#/');
    },
    delBean: function (d) { remove('Beans', d.id); offerUndo({ table: 'Beans', id: d.id }); go('#/beans'); },
    addBag: function (d) {
      newBag(d.id, $('#newbag-date').value, parseNum($('#newbag-weight').value), parseNum($('#newbag-price').value));
      render(); toast('Packung angelegt.');
    },
    bagEmpty: function (d) { put('Bags', { id: d.id, status: 'leer' }); render(); },
    startSession: function (d) {
      var goal = 'milk';
      var bag = currentBag(d.id);
      var s = put('Sessions', { id: uid('ses'), beanId: d.id, bagId: bag ? bag.id : '', goal: goal, status: 'offen', startedAt: new Date().toISOString(), endedAt: '', bestShotId: '', summary: '' });
      go('#/bean/' + d.id);
    },
    finishSession: function (d) {
      var s = get('Sessions', d.id);
      var shots = all('Shots').filter(function (x) { return x.sessionId === s.id; });
      var best = shots.slice().sort(function (a, b) { return ((b.rating || 0) - (a.rating || 0)) || (a.createdAt < b.createdAt ? 1 : -1); })[0];
      if (!best) return;
      put('Sessions', { id: s.id, status: 'fertig', endedAt: new Date().toISOString(), bestShotId: best.id,
        summary: shots.length + ' Shots, bester: Mahlgrad ' + fixed(best.grind, 2) + ', ' + num(best.doseIn, 1) + '→' + num(best.yieldOut, 1) + ' g, ' + num(best.timeS, 1) + ' s, ' + (best.rating ? num(best.rating, 1) + '/10' : 'unbewertet') });
      put('Beans', { id: s.beanId, referenceShotId: best.id, nextGrind: null });
      toast('Der beste Shot ist jetzt dein Rezept.'); go('#/bean/' + s.beanId);
    },
    sessGoal: function (d) { put('Sessions', { id: d.id, goal: d.v }); render(); },
    cancelSession: function (d) { var s = get('Sessions', d.id); put('Sessions', { id: s.id, status: 'abgebrochen', endedAt: new Date().toISOString() }); go('#/bean/' + s.beanId); },
    saveConn: function () {
      settings.apiUrl = $('#set-url').value.trim(); settings.token = $('#set-token').value.trim(); saveSettings();
      // Alles einmal hochladen, damit das Sheet vollständig ist
      L.TABLES.forEach(function (t) { db[t].forEach(function (r) { if (!outbox.some(function (o) { return o.table === t && o.row.id === r.id; })) enqueue(t, r); }); });
      saveDb();
      syncNow(true).then(function () { render(); });
    },
    saveEquipment: function () {
      document.querySelectorAll('[data-machine-name]').forEach(function (el) {
        var id = el.getAttribute('data-machine-name'); var m = get('Equipment', id);
        var drop = parseNum($('[data-machine-drop="' + id + '"]').value);
        if (m && (m.name !== el.value.trim() || m.firstDropS !== drop)) put('Equipment', { id: id, name: el.value.trim(), firstDropS: drop });
      });
      var rm = $('input[name="activeMachine"]:checked'); if (rm) settings.machineId = rm.value;
      document.querySelectorAll('[data-grinder-name]').forEach(function (el) {
        var id = el.getAttribute('data-grinder-name'); var g = get('Equipment', id);
        var step = parseNum($('[data-grinder-step="' + id + '"]').value) || 0.05;
        if (g && (g.name !== el.value.trim() || g.grindStep !== step)) put('Equipment', { id: id, name: el.value.trim(), grindStep: step });
      });
      var r = $('input[name="activeGrinder"]:checked'); if (r) settings.grinderId = r.value;
      saveSettings(); toast('Gespeichert um ' + clock(Date.now()) + ' Uhr.'); render();
    },
    addMachine: function () {
      var m = put('Equipment', { id: uid('eq'), type: 'machine', name: 'Neue Maschine', grindStep: null, firstDropS: null, notes: '', active: true, createdAt: new Date().toISOString() });
      settings.machineId = m.id; saveSettings(); render();
    },
    addGrinder: function () {
      var g = put('Equipment', { id: uid('eq'), type: 'grinder', name: 'Neue Mühle', grindStep: 0.05, notes: '', active: true, createdAt: new Date().toISOString() });
      settings.grinderId = g.id; saveSettings(); render();
    },
    exportJson: function () {
      download('espresso-dialin-' + today() + '.json', JSON.stringify({ format: 'espresso-dialin', version: 1, exportedAt: new Date().toISOString(), tables: db }, null, 1), 'application/json');
    },
    exportCsv: function () {
      var cols = ['createdAt', 'bean', 'roaster', 'doseIn', 'grind', 'firstDropS', 'timeS', 'yieldOut', 'ratio', 'tempC', 'drink', 'milkMl', 'rating', 'balance', 'body', 'sweetness', 'flavors', 'notes'];
      var lines = [cols.join(';')];
      all('Shots').sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; }).forEach(function (s) {
        var b = get('Beans', s.beanId) || {}; var r = L.ratioOf(s);
        var o = Object.assign({}, s, { bean: b.name, roaster: b.roaster, ratio: r ? r.toFixed(2) : '' });
        lines.push(cols.map(function (c) { var v = o[c]; v = v == null ? '' : String(v); if (isNum(o[c])) v = v.replace('.', ','); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'));
      });
      download('espresso-shots-' + today() + '.csv', '\ufeff' + lines.join('\n'), 'text/csv');
    }
  };
  Object.assign(actions, {
    picToggle: function (d) { st.picOpen = st.picOpen === d.id ? false : d.id; st.picMsg = null; render(); },
    picRemove: function (d) { setPic(get('Beans', d.id), 'kein'); },
    picUndo: function () { var u = st.picUndo; st.picUndo = null; if (!u) return; put('Beans', { id: u.id, imageUrl: u.old }); loadPics(); render(); },
    picRetry: function (d) { var b = get('Beans', d.id); B.ensure([{ beanId: b.id, key: b.imageUrl }], true); st.picOpen = false; render(); },
    picLink: function (d) {
      var v = $('#pic-link').value.trim().replace(/^http:/i, 'https:'); st.picLink = v;
      if (!/^https:\/\/[^\s]+\.[^\s]+/i.test(v)) { st.picMsg = 'Füge einen Link ein, der mit https:// beginnt.'; return render(); }
      setPic(get('Beans', d.id), v);
    },
    search: function (d, el) {
      el.disabled = true; el.textContent = 'Suche wird gestartet';
      api({ action: 'search', beanId: d.id }).then(function (j) { saveSearch(j.search); render(); }, function (e) { render(); toast(e.offline ? 'Keine Verbindung. Versuch es noch einmal, sobald du Netz hast.' : 'Die Suche ist nicht gestartet: ' + e.message + '.', true); });
    }
  });
  Object.assign(actions, {
    /* Sorte mit den Angaben der Rösterei anlegen, dazu die Packung mit Gewicht und Preis */
    tipAdopt: function (d) {
      var t = get('Vorschlaege', d.id); if (!t || adopted(t)) return;
      var now = new Date().toISOString(), id = uid('bean');
      put('Beans', { id: id, name: t.name, roaster: t.roaster, origin: t.origin, process: t.process, roastLevel: t.roastLevel, composition: t.composition, roasterNotes: t.roasterNotes, roasterRecipe: '', infoSource: t.infoSource, imageUrl: t.imageUrl,
        notes: '', isDailyDriver: false, inUse: false, decaf: false, archived: false, referenceShotId: '', nextGrind: null, createdAt: now }, { noSync: true });
      put('Bags', { id: uid('bag'), beanId: id, roastDate: '', openedDate: '', weightG: t.weightG, priceEur: t.priceEur, status: 'offen', notes: '', createdAt: now }, { noSync: true });
      put('Vorschlaege', { id: t.id, status: 'uebernommen', beanId: id });
      loadPics(); render();
    },
    /* Sorte gibt es schon: nur die Packung anlegen und den Vorschlag damit verknüpfen */
    bagAdopt: function (d) {
      var t = get('Vorschlaege', d.id), b = get('Beans', d.bean); if (!t || !b || adopted(t)) return;
      var id = uid('bag');
      put('Bags', { id: id, beanId: b.id, roastDate: '', openedDate: '', weightG: t.weightG, priceEur: t.priceEur, status: 'offen', notes: '', createdAt: new Date().toISOString() }, { noSync: true });
      put('Vorschlaege', { id: t.id, status: 'uebernommen', beanId: b.id, bagId: id });
      render();
    },
    twinYes: function (d) {
      var f = $('form[data-submit="saveBean"]'), date = f.roastDate.value, weight = parseNum(f.weightG.value), bag = date || weight !== null;
      if (bag) { newBag(d.bean, date, weight, null); if (get('Beans', d.bean).archived) put('Beans', { id: d.bean, archived: false }); toast('Packung angelegt.'); }
      go('#/bean/' + d.bean);
    },
    twinNo: function () {
      var f = $('form[data-submit="saveBean"]'), t;
      while ((t = formTwin(f))) st.notTwin[t.bean.id] = true;
      $('#dublette').innerHTML = '<p class="klein">Gut, das wird eine eigene Sorte.</p>'; st.twinHtml = null; st.msg = null; showMsg();
    },
    tipUndo: function (d) {
      var t = get('Vorschlaege', d.id), b = t && adopted(t); if (!b) return render();
      if (t.bagId) { // Die Sorte gab es vorher schon, nur die Packung geht zurück
        remove('Bags', t.bagId); put('Vorschlaege', { id: t.id, status: 'neu', beanId: '', bagId: '' }); return render();
      }
      if (shotsOf(b.id).length) return render();
      all('Vorschlaege').forEach(function (x) { if (x.beanId === b.id) put('Vorschlaege', { id: x.id, status: 'neu', beanId: '', bagId: '' }); });
      bagsOf(b.id).forEach(function (g) { remove('Bags', g.id); });
      remove('Beans', b.id); render();
    },
    tipRemove: function (d) { remove('Vorschlaege', d.id); offerUndo({ table: 'Vorschlaege', id: d.id }); go('#/tips'); },
    tipSearch: function () {
      if (st.tipRun && st.tipRun.at) return;
      st.tipRun = { at: Date.now() }; render();
      var end = function (title, text) { st.tipRun = title ? { title: title, text: text } : null; if (st.route.name === 'tips') render(); };
      api({ action: 'suggest' }).then(function (j) {
        if (!j.added) return end('Gerade nichts Neues gefunden', 'Alles Passende hast du schon oder es stand schon in dieser Liste.');
        return syncNow().then(function () { end(); });
      }).catch(function (e) { end('Die Suche hat nicht geklappt', e.offline ? 'Keine Verbindung. Versuch es noch einmal, sobald du Netz hast.' : 'Versuch es später noch einmal. Deine bisherigen Vorschläge bleiben.'); });
    }
  });
  function picFile(input) {
    var id = input.dataset.id, file = input.files[0]; if (!file) return;
    B.photo(id, file).then(function (key) { setPic(get('Beans', id), key); loadPics(); }, function () { st.picMsg = 'Dieses Foto ließ sich nicht öffnen. Nimm ein anderes.'; render(); });
  }
  /* Angebrochene Packung anlegen, die davor gilt als leer */
  function newBag(beanId, date, weight, price) {
    put('Bags', { id: uid('bag'), beanId: beanId, roastDate: date, openedDate: today(), weightG: weight, priceEur: price, status: 'offen', notes: '', createdAt: new Date().toISOString() });
    bagsOf(beanId).slice(1).forEach(function (g) { if (g.status === 'offen') put('Bags', { id: g.id, status: 'leer' }); });
  }
  function offerUndo(u) {
    st.undo = u;
  }
  function download(name, content, type) {
    var url = URL.createObjectURL(new Blob([content], { type: type + ';charset=utf-8' }));
    var a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function saveBean(f) {
    var id = f.id.value;
    var row = {
      id: id || uid('bean'), name: f.name.value.trim(), roaster: f.roaster.value.trim(), origin: f.origin.value.trim(),
      process: f.process.value, roastLevel: parseNum(f.roastLevel.value), composition: f.composition.value.trim(),
      roasterNotes: f.roasterNotes.value.trim(), roasterRecipe: f.roasterRecipe.value.trim(), notes: f.notes.value.trim(), isDailyDriver: f.isDailyDriver.checked, inUse: f.inUse.checked,
      decaf: f.decaf.checked, archived: f.archived ? f.archived.checked : false
    };
    if (!row.name) return toast('Bitte gib einen Namen an.', true);
    if (!id && formTwin(f)) {
      showTwin(f); $('#dublette').scrollIntoView({ block: 'center' });
      return toast('Noch nicht gespeichert. Sag erst, ob es dieselbe Sorte ist.', true);
    }
    // Hat die Suche ein Feld gefüllt, während das Formular offen war, darf das leere Feld es nicht löschen
    if (id) { var cur = get('Beans', id) || {}; ['roaster', 'origin', 'process', 'roastLevel', 'composition', 'roasterNotes', 'roasterRecipe'].forEach(function (k) { if ((row[k] === '' || row[k] === null) && !(f.dataset.voll || '').split(',').includes(k)) row[k] = cur[k] === undefined ? row[k] : cur[k]; }); }
    if (row.isDailyDriver) all('Beans').forEach(function (b) { if (b.id !== row.id && b.isDailyDriver) put('Beans', { id: b.id, isDailyDriver: false, inUse: true }, { noSync: true }); });
    if (!id) {
      Object.assign(row, { referenceShotId: '', nextGrind: null, createdAt: new Date().toISOString() });
      put('Beans', row);
      if (f.roastDate.value || f.weightG.value) put('Bags', { id: uid('bag'), beanId: row.id, roastDate: f.roastDate.value, openedDate: today(), weightG: parseNum(f.weightG.value), priceEur: null, status: 'offen', notes: '', createdAt: new Date().toISOString() });
    } else put('Beans', row);
    toast('Gespeichert um ' + clock(Date.now()) + ' Uhr.'); go('#/bean/' + row.id);
  }

  function saveShot(f) {
    stopStopwatch();
    var beanId = f.beanId.value;
    var bagId = f.bagId ? f.bagId.value : '';
    var bag = get('Bags', bagId);
    var rating = parseNum(f.rating.value);
    var shot = {
      id: uid('shot'), beanId: beanId, bagId: bagId, sessionId: st.form.sessionId, grinderId: settings.grinderId || '', machineId: (machine() || {}).id || '', firstDropS: st.form.pre || (firstDrop() === null ? null : 0),
      createdAt: new Date().toISOString(), doseIn: parseNum(f.doseIn.value), grind: parseNum(f.grind.value),
      timeS: parseNum(f.timeS.value), yieldOut: parseNum(f.yieldOut.value),
      tempC: settings.showTemp && f.tempC ? parseNum(f.tempC.value) : null,
      drink: st.form.drink || '', milkMl: st.form.drink === 'milk' ? parseNum(f.milkMl.value) : null,
      rating: rating > 0 ? rating : null, balance: st.form.balance, body: st.form.body, sweetness: st.form.sweetness,
      flavors: st.form.flavors.join(', '), notes: f.notes.value.trim(),
      roastAgeDays: bag ? daysSince(bag.roastDate) : null, source: 'app'
    };
    if (st.form.editId) {
      var old = get('Shots', st.form.editId);
      var dt = f.createdAt && f.createdAt.value ? new Date(f.createdAt.value) : null;
      Object.assign(shot, { id: old.id, createdAt: dt && !isNaN(dt) ? dt.toISOString() : old.createdAt, grinderId: old.grinderId, machineId: old.machineId, firstDropS: st.form.pre === st.form.shown ? old.firstDropS : st.form.pre,
        source: old.source, roastAgeDays: bag ? daysSince(bag.roastDate) : old.roastAgeDays, sessionId: old.sessionId });
      if (!settings.showTemp) shot.tempC = old.tempC;
      put('Shots', shot);
      if (old.beanId !== beanId) { var ob = get('Beans', old.beanId); if (ob && ob.referenceShotId === old.id) put('Beans', { id: ob.id, referenceShotId: '' }); }
      var eb = get('Beans', beanId);
      if (f.makeRef.checked && eb.referenceShotId !== shot.id) put('Beans', { id: beanId, referenceShotId: shot.id });
      else if (!f.makeRef.checked && eb.referenceShotId === shot.id) put('Beans', { id: beanId, referenceShotId: '' });
      toast('Gespeichert um ' + clock(Date.now()) + ' Uhr.');
      return go(st.back || '#/');
    }
    put('Shots', shot);
    var b = get('Beans', beanId);
    var upd = { id: beanId, nextGrind: null, nextDoseIn: null, nextYieldOut: null };
    if (f.makeRef.checked || !b.referenceShotId || !get('Shots', b.referenceShotId)) upd.referenceShotId = shot.id;
    put('Beans', upd);
    toast('Gespeichert um ' + clock(shot.createdAt) + ' Uhr.');
    go(st.back || '#/');
  }

  function importFile(input) {
    var file = input.files[0]; if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(reader.result);
        var rows, n = 0;
        if (Array.isArray(data)) {
          rows = L.legacyToRows(data, { grinderId: settings.grinderId });
        } else if (data && data.format === 'espresso-dialin' && data.tables) {
          rows = data.tables;
        } else throw new Error('Unbekanntes Format');
        Object.keys(rows).forEach(function (t) {
          if (!db[t]) return;
          rows[t].forEach(function (r) {
            var i = db[t].findIndex(function (x) { return x.id === r.id; });
            if (i >= 0) db[t][i] = r; else db[t].push(r);
            enqueue(t, r); n++;
          });
        });
        // nur ein Daily Driver
        var dd = all('Beans').filter(function (b) { return b.isDailyDriver; });
        dd.slice(1).forEach(function (b) { b.isDailyDriver = false; b.updatedAt = Date.now(); enqueue('Beans', b); });
        saveDb(); scheduleSync();
        toast(n + ' Einträge importiert.'); go('#/beans');
      } catch (e) { toast('Import fehlgeschlagen: ' + e.message, true); }
    };
    reader.readAsText(file);
  }

  /* ---------------- Events ---------------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]'); if (!el) return;
    e.preventDefault(); e.stopPropagation();
    var fn = actions[el.getAttribute('data-action')]; if (fn) fn(el.dataset, el, e);
  });
  document.addEventListener('input', function (e) {
    var k = e.target.getAttribute('data-input'); if (!k) return;
    if (k === 'listQuery') { st.listQuery = e.target.value; $('#beanlist').innerHTML = beanRows(); return; }
    if (k === 'picLink') { st.picLink = e.target.value; return; }
    updateRatio(); if (k === 'timeS') showTime(); if (k === 'firstDropS') setDrop();
  });
  document.addEventListener('input', function (e) { var f = e.target.closest('#form'); if (f) { st.dirty = true; if (f.dataset.submit === 'saveBean') showTwin(f); } });
  document.addEventListener('keydown', function (e) { var t = e.target; if ((e.key === 'Enter' || e.key === ' ') && t.getAttribute && t.getAttribute('data-action') === 'aroma') { e.preventDefault(); actions.aroma(t.dataset); } });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && document.documentElement.classList.contains('offen')) actions.closeOutside(); });
  document.addEventListener('change', function (e) {
    if (e.target.name === 'beanId') { var pb = e.target.parentNode.querySelector('[data-bild]'), nb = get('Beans', e.target.value); if (pb && nb) pb.outerHTML = pic(nb); }
    var k = e.target.getAttribute('data-change'); if (!k) return;
    if (k === 'shotsBean') { go('#/shots' + (e.target.value ? '?bean=' + e.target.value : '')); return; }
    if (k === 'shotBean') go('#/shot?bean=' + e.target.value);
    if (k === 'showTemp') { settings.showTemp = e.target.checked; saveSettings(); }
    if (k === 'finer') { settings.smallerIsFiner = e.target.checked; saveSettings(); }
    if (k === 'importFile') importFile(e.target);
    if (k === 'picFile') picFile(e.target);
  });
  document.addEventListener('submit', function (e) {
    var f = e.target; var k = f.getAttribute('data-submit'); if (!k) return;
    e.preventDefault();
    if (k === 'saveBean') saveBean(f);
    if (k === 'saveShot') saveShot(f);
  });
  window.addEventListener('hashchange', render);
  window.addEventListener('online', function () { syncNow(); });
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') syncNow(); });

  /* ---------------- Textgröße des iPhones ---------------- */
  /* Alle Größen stehen in rem. Die iPhone-Schrift „Body“ hat normal 17 px, daraus ergibt sich der Faktor (100 bis 200 %). */
  function textSize() {
    var f = 1, root = document.documentElement;
    if (navigator.maxTouchPoints > 0 && window.CSS && CSS.supports('font', '-apple-system-body')) {
      var t = document.createElement('span'); t.style.cssText = 'font:-apple-system-body;position:absolute;visibility:hidden'; document.body.appendChild(t);
      f = Math.max(1, Math.min(2, (parseFloat(getComputedStyle(t).fontSize) || 17) / 17)); t.remove();
    }
    root.style.fontSize = f === 1 ? '' : f * 100 + '%';
    root.classList.toggle('weit', window.innerWidth / (parseFloat(getComputedStyle(root).fontSize) / 16) < 280);
  }
  window.addEventListener('resize', textSize);
  document.addEventListener('visibilitychange', textSize);

  /* ---------------- Start ---------------- */
  textSize();
  load(); loadSearch();
  render();
  B.init(api, refreshPics).then(loadPics);
  setStatus(configured() ? (outbox.length ? 'pending' : 'ok') : 'local');
  syncNow();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    // Neue Version übernommen: einmal neu laden, aber nie während einer Eingabe
    var hadWorker = !!navigator.serviceWorker.controller, reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (hadWorker && !reloaded && !isFormRoute() && !typing()) { reloaded = true; location.reload(); }
      hadWorker = true;
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(function () {});
  }
  window.__edi = { get db() { return db; }, get outbox() { return outbox; }, settings: function () { return settings; } };
})();
