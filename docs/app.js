/* Espresso Dial-In – App (UI, lokale Datenhaltung, Sync mit Google Sheets) */
(function () {
  'use strict';

  var K = { db: 'edi1_db', out: 'edi1_outbox', set: 'edi1_settings' };
  var L = window.Logic;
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
  function num(v, d) { if (!isNum(v)) return '—'; var s = v.toFixed(d); return d ? s.replace(/\.?0+$/, '').replace('.', ',') : s; }
  function fixed(v, d) { return isNum(v) ? v.toFixed(d).replace('.', ',') : '—'; }
  function today() { var d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function daysSince(iso) { if (!iso) return null; var t = new Date(iso.slice(0, 10) + 'T00:00:00'); var d = Math.floor((Date.now() - t.getTime()) / 864e5); return d >= 0 ? d : null; }
  function ageText(days) { if (days === null) return ''; if (days < 14) return days + ' Tage'; return num(days / 7, 1) + ' Wo.'; }
  function dateText(iso) { if (!iso) return ''; var d = new Date(iso); return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit' }) + ' ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); }
  function ratingCls(r) { if (!isNum(r) || r <= 0) return ''; return r >= 8.5 ? 'good' : r >= 7 ? 'mid' : 'bad'; }
  function targetText() { var fd = firstDrop(); return L.TARGET.tMin + '–' + L.TARGET.tMax + ' s ab erstem Tropfen' + (fd ? ' (= ' + num(L.TARGET.tMin + fd, 1) + '–' + num(L.TARGET.tMax + fd, 1) + ' s ab Start)' : ''); }
  function localDT(iso) { var d = new Date(iso); if (isNaN(d)) return ''; return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); }
  function parseNum(v) { if (v === '' || v == null) return null; var n = parseFloat(String(v).replace(',', '.')); return isFinite(n) ? n : null; }

  function toast(msg, err) {
    var t = $('#toast'); t.textContent = msg; t.className = err ? 'err' : '';
    clearTimeout(toast.h); toast.h = setTimeout(function () { t.className = 'hidden'; }, err ? 3500 : 1800);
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

  /* ---------------- Sync ---------------- */
  function setStatus(kind, text) {
    var el = $('#sync-status');
    var pend = outbox.length;
    var map = { local: ['', 'Lokal' + (pend ? ' · ' + pend : '')], busy: ['busy', 'Sync …'], ok: ['ok', '✓ Synchron'], pending: ['busy', pend + ' offen'], err: ['err', '⚠︎ ' + (text || 'Offline')] };
    var m = map[kind] || map.local;
    el.className = 'pill ' + m[0]; el.textContent = m[1];
  }
  function configured() { return !!(settings.apiUrl && settings.token); }
  function scheduleSync() {
    if (!configured()) { setStatus('local'); return; }
    setStatus('pending');
    clearTimeout(st.timer); st.timer = setTimeout(syncNow, 1200);
  }
  function syncNow(manual) {
    if (!configured()) { setStatus('local'); if (manual === true) toast('Noch kein Google-Sheet verbunden (Einstellungen)', true); return Promise.resolve(); }
    if (st.syncing) { st.again = true; return Promise.resolve(); }
    st.syncing = true; setStatus('busy');
    var batch = outbox.slice();
    var sent = {}; batch.forEach(function (o) { sent[o.seq] = true; });
    return fetch(settings.apiUrl, {
      method: 'POST', redirect: 'follow',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ token: settings.token, action: 'sync', changes: batch.map(function (o) { return { table: o.table, row: o.row }; }) })
    }).then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(function (j) {
        if (!j.ok) throw new Error(j.error || 'Fehler');
        outbox = outbox.filter(function (o) { return !sent[o.seq]; });
        var pending = {};
        outbox.forEach(function (o) { (pending[o.table] = pending[o.table] || {})[o.row.id] = true; });
        var res = L.mergeServer(db, j.data, pending);
        db = res.db;
        res.requeue.forEach(function (q) { enqueue(q.table, q.row); });
        saveDb();
        settings.lastSync = Date.now(); saveSettings();
        st.syncing = false;
        if (outbox.length) { setStatus('pending'); if (res.requeue.length && !st.requeued) { st.requeued = true; return syncNow(); } }
        else setStatus('ok');
        st.requeued = false;
        if (manual === true) toast('Mit Google Sheet synchronisiert');
        if (!isFormRoute()) render();
        if (st.again) { st.again = false; return syncNow(); }
      })
      .catch(function (e) {
        st.syncing = false;
        var msg = /autorisiert/.test(e.message) ? 'Token falsch' : 'Offline';
        setStatus('err', msg);
        if (manual === true) toast('Sync fehlgeschlagen: ' + e.message, true);
      });
  }
  function isFormRoute() { return st.route && /^(shot|brew|beanEdit|beanNew)$/.test(st.route.name); }

  /* ---------------- Routing ---------------- */
  function parseRoute() {
    var h = location.hash.replace(/^#\/?/, '');
    var parts = h.split('?'); var path = parts[0].split('/'); var q = {};
    (parts[1] || '').split('&').forEach(function (kv) { if (kv) { var p = kv.split('='); q[p[0]] = decodeURIComponent(p[1] || ''); } });
    if (path[0] === 'bean' && path[2] === 'edit') return { name: 'beanEdit', id: path[1], q: q };
    if (path[0] === 'bean' && path[1]) return { name: 'bean', id: path[1], q: q };
    if (path[0] === 'new-bean') return { name: 'beanNew', q: q };
    if (path[0] === 'shot') return { name: 'shot', q: q };
    if (path[0] === 'session' && path[1]) return { name: 'session', id: path[1], q: q };
    if (path[0] === 'settings') return { name: 'settings', q: q };
    if (path[0] === 'shots') return { name: 'shots', q: q };
    if (path[0] === 'brew') return { name: 'brew', q: q };
    if (path[0] === 'beans') return { name: 'list', q: q };
    if (path[0] === 'report') return { name: 'report', q: q };
    return { name: 'home', q: q };
  }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }

  function render() {
    stopStopwatch();
    st.route = parseRoute();
    var r = st.route, html = '', title = 'Espresso Dial-In', back = '';
    if (r.name === 'home' || r.name === 'list') st.fromList = r.name === 'list';
    if (r.name === 'home') html = viewHome();
    else if (r.name === 'list') { html = viewList(); title = 'Alle Bohnen'; back = '#/'; }
    else if (r.name === 'bean') { var b = get('Beans', r.id); if (!b) return go('#/'); html = viewBean(b); title = b.name; back = st.fromList ? '#/beans' : '#/'; }
    else if (r.name === 'beanEdit') { var be = get('Beans', r.id); if (!be) return go('#/'); html = viewBeanForm(be); title = 'Bohne bearbeiten'; back = '#/bean/' + be.id; }
    else if (r.name === 'beanNew') { html = viewBeanForm(null); title = 'Neue Bohne'; back = '#/'; }
    else if (r.name === 'shot') { html = viewShot(r.q); title = r.q.edit ? 'Shot bearbeiten' : 'Shot erfassen'; var es = r.q.edit && get('Shots', r.q.edit); back = es ? (es.sessionId && get('Sessions', es.sessionId) ? '#/session/' + es.sessionId : '#/bean/' + es.beanId) : r.q.session ? '#/session/' + r.q.session : (r.q.bean ? '#/bean/' + r.q.bean : '#/'); }
    else if (r.name === 'session') { var s = get('Sessions', r.id); if (!s) return go('#/'); html = viewSession(s); title = 'Dial-In'; back = '#/bean/' + s.beanId; }
    else if (r.name === 'settings') { html = viewSettings(); title = 'Einstellungen'; }
    else if (r.name === 'shots') { html = viewShots(r.q); title = 'Alle Shots'; back = '#/'; }
    else if (r.name === 'brew') { html = viewBrew(r.q); var bb = get('Beans', r.q.bean); title = bb ? bb.name : 'Bezug'; back = '#/'; }
    else if (r.name === 'report') { html = viewReport(); title = 'Report'; }
    $('#title').innerHTML = (back ? '<button class="back" data-action="nav" data-to="' + back + '">‹</button>' : '<span>☕</span>') + '<span>' + esc(title.length > 26 ? title.slice(0, 25) + '…' : title) + '</span>';
    $('#view').innerHTML = html;
    $('#nav-list').classList.toggle('on', /^(home|list|bean|shots)$/.test(r.name));
    $('#nav-settings').classList.toggle('on', r.name === 'settings');
    $('#nav-report').classList.toggle('on', r.name === 'report');
    if (r.name === 'shot' || r.name === 'brew') afterShotRender();
    if (r.name === 'brew' && r.q.go) { history.replaceState(null, '', location.hash.replace(/&?go=1/, '')); toggleStopwatch(); }
    if (st.scrollTop !== false) window.scrollTo(0, 0);
    st.scrollTop = true;
  }

  /* ---------------- Ansicht: Start ---------------- */
  function rotation() {
    var beans = all('Beans').filter(function (b) { return !b.archived; });
    var dd = beans.find(function (b) { return b.isDailyDriver; }) || null;
    var others = beans.filter(function (b) { return b !== dd && b.inUse; });
    others.sort(function (a, b) { return lastActivity(b) - lastActivity(a); });
    return { dd: dd, others: others };
  }
  function viewHome() {
    var all0 = all('Beans');
    if (!all0.length) return '<div class="empty">Noch keine Bohnen.<br><br><button class="btn" data-action="nav" data-to="#/new-bean">＋ Bohne anlegen</button> <button class="btn ghost" data-action="nav" data-to="#/settings">Alte Daten importieren</button></div>';
    var r = rotation(), h = '<div class="stack">';
    var running = all('Sessions').filter(function (s) { return s.status === 'offen'; });
    running.forEach(function (s) { var b = get('Beans', s.beanId); if (b) h += '<button class="banner" data-action="nav" data-to="#/session/' + esc(s.id) + '">🎯 Dial-In läuft: <b>' + esc(b.name) + '</b> · ' + all('Shots').filter(function (x) { return x.sessionId === s.id; }).length + ' Shots <span>›</span></button>'; });
    if (r.dd) h += beanCard(r.dd, refShot(r.dd));
    else h += '<div class="card small muted">Noch kein Daily Driver. Öffne <a href="#/beans" style="color:var(--p300)">Alle Bohnen</a> und tippe bei deiner Hauptbohne auf 📌.</div>';
    if (r.others.length) {
      h += '<h3>Außerdem im Einsatz</h3>';
      h += r.others.map(function (b) { return compactCard(b, refShot(b)); }).join('');
    }
    var rest = all0.filter(function (b) { return !b.archived; }).length;
    h += '<div class="grid2" style="margin-top:.4rem"><button class="btn" data-action="nav" data-to="#/beans">Alle Bohnen (' + rest + ')</button>' +
      '<button class="btn ghost" data-action="nav" data-to="#/new-bean">＋ Neue Bohne</button></div>';
    if (!r.others.length) h += '<div class="tiny muted" style="text-align:center">Zweite Sorte hier anzeigen: in „Alle Bohnen“ bei der Bohne auf „Auf Start“ tippen.</div>';
    var recent = all('Shots').filter(function (x) { return x.source !== 'import'; }).sort(function (a, c) { return a.createdAt < c.createdAt ? 1 : -1; });
    h += '<div class="row between" style="margin-top:.6rem"><h3 style="margin:0">Letzte Shots</h3>' + (recent.length ? '<button class="btn sm ghost" data-action="nav" data-to="#/shots">Alle Shots ›</button>' : '') + '</div>';
    h += recent.length ? '<div class="stack">' + recent.slice(0, 6).map(shotLine).join('') + '</div>' : '<div class="card small muted">Noch keine Shots in der neuen App. Tippe beim Daily Driver auf „Shot loggen“.</div>';
    return h + '</div>';
  }
  /* Eine Zeile je Shot, ganze Zeile öffnet das Bearbeiten */
  function shotLine(s) {
    var b = get('Beans', s.beanId) || { name: '?' };
    var bits = [fixed(s.grind, 2), num(s.doseIn, 1) + '→' + (isNum(s.yieldOut) ? num(s.yieldOut, 1) : '—') + ' g', isNum(s.timeS) ? num(s.timeS, 1) + ' s' : '', s.drink === 'milk' ? '🥛' : ''].filter(Boolean).join(' · ');
    var bal = BALANCE.filter(function (x) { return x[0] === s.balance; }).map(function (x) { return x[1]; })[0];
    return '<button class="shotline" data-action="nav" data-to="#/shot?edit=' + esc(s.id) + '">' +
      '<span class="badge ' + ratingCls(s.rating) + '">' + (s.rating ? num(s.rating, 1) : '—') + '</span>' +
      '<span class="sl-main"><b>' + esc(b.name) + '</b><span class="tiny muted">' + esc(dateText(s.createdAt)) + ' · ' + esc(bits) + (bal ? ' · ' + esc(bal) : '') + '</span></span>' +
      '<span class="sl-edit">Bearbeiten ›</span></button>';
  }
  function viewShots(q) {
    var beanId = q.bean || '';
    var shots = all('Shots').filter(function (x) { return !beanId || x.beanId === beanId; }).sort(function (a, c) { return a.createdAt < c.createdAt ? 1 : -1; });
    var used = unique(all('Shots').map(function (x) { return x.beanId; })).map(function (id) { return get('Beans', id); }).filter(Boolean).sort(function (a, c) { return a.name.localeCompare(c.name, 'de'); });
    var h = '<div class="stack"><select class="input" data-change="shotsBean"><option value="">Alle Bohnen (' + all('Shots').length + ' Shots)</option>' +
      used.map(function (b) { return opt(b.id, b.name, beanId); }).join('') + '</select>';
    if (!shots.length) return h + '<div class="empty">Keine Shots.</div></div>';
    var day = '';
    shots.slice(0, 300).forEach(function (s) {
      var d = new Date(s.createdAt).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
      if (d !== day) { h += '<div class="tiny muted" style="margin-top:.4rem">' + esc(d) + '</div>'; day = d; }
      h += shotLine(s);
    });
    return h + '<div class="tiny muted" style="text-align:center">Tippe auf einen Shot, um ihn zu bearbeiten oder zu löschen.</div></div>';
  }
  function compactCard(b, s) {
    var grindShown = isNum(b.nextGrind) ? b.nextGrind : (s ? s.grind : null);
    var line = s ? [num(s.doseIn, 1) + ' → ' + num(s.yieldOut, 1) + ' g', isNum(s.timeS) ? num(s.timeS, 1) + ' s' : ''].filter(Boolean).join(' · ') : 'noch kein Shot';
    return '<div class="card compact" data-action="nav" data-to="#/bean/' + esc(b.id) + '"><div class="row between" style="gap:.6rem">' +
      '<div style="min-width:0"><p class="bean-title" style="font-size:1rem">' + esc(b.name) + '</p><div class="tiny muted">' + esc(line) + '</div></div>' +
      '<div class="row" data-stop="1"><span class="mono amber" style="font-weight:700">' + fixed(grindShown, 2) + '</span>' +
      '<span class="badge ' + ratingCls(s && s.rating) + '">' + (s && s.rating ? num(s.rating, 1) : '—') + '</span>' +
      '<button class="btn sm amber" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '">☕ Shot</button></div></div></div>';
  }

  /* ---------------- Ansicht: Liste ---------------- */
  function viewList() {
    var q = (st.listQuery || '').toLowerCase();
    var sort = st.listSort || 'rating';
    var showArchived = !!st.showArchived;
    var beans = all('Beans').filter(function (b) {
      if (!!b.archived !== showArchived) return false;
      if (!q) return true;
      return [b.name, b.roaster, b.origin, b.notes, b.roasterNotes, b.composition].join(' ').toLowerCase().indexOf(q) !== -1;
    });
    var info = {};
    beans.forEach(function (b) { info[b.id] = { ref: refShot(b), act: lastActivity(b) }; });
    beans.sort(function (a, b) {
      if (a.isDailyDriver !== b.isDailyDriver) return a.isDailyDriver ? -1 : 1;
      if (sort === 'name') return a.name.localeCompare(b.name, 'de');
      if (sort === 'recent') return info[b.id].act - info[a.id].act;
      return ((info[b.id].ref && info[b.id].ref.rating) || 0) - ((info[a.id].ref && info[a.id].ref.rating) || 0);
    });
    var html = '<div class="row">' +
      '<div class="search"><svg fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path stroke-linecap="round" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/></svg>' +
      '<input id="q" class="input" type="search" placeholder="Bohne, Röster, Notiz…" value="' + esc(st.listQuery || '') + '" data-input="listQuery"></div>' +
      '<select class="input" style="width:auto" data-change="listSort">' +
      opt('rating', '★ Beste', sort) + opt('recent', 'Zuletzt', sort) + opt('name', 'A–Z', sort) + '</select></div>' +
      '<div class="row between" style="margin:.7rem 0"><span class="small muted">' + beans.length + ' ' + (showArchived ? 'archiviert' : 'Bohnen') + '</span>' +
      '<div class="row"><button class="btn sm ghost" data-action="toggleArchived">' + (showArchived ? 'Aktive zeigen' : 'Archiv') + '</button>' +
      '<button class="btn sm" data-action="nav" data-to="#/new-bean">＋ Bohne</button></div></div>';
    if (!beans.length) {
      html += '<div class="empty">' + (all('Beans').length ? 'Keine Bohne gefunden.' : 'Noch keine Bohnen.<br><br><button class="btn" data-action="nav" data-to="#/settings">Alte Daten importieren</button>') + '</div>';
      return html;
    }
    html += '<div class="stack" id="beanlist">' + beans.map(function (b) { return beanCard(b, info[b.id].ref); }).join('') + '</div>';
    return html;
  }
  function opt(v, label, cur) { return '<option value="' + esc(v) + '"' + (String(v) === String(cur) ? ' selected' : '') + '>' + esc(label) + '</option>'; }

  function beanCard(b, s) {
    var bag = currentBag(b.id);
    var age = bag ? daysSince(bag.roastDate) : null;
    var ratio = s ? L.ratioOf(s) : null;
    var grindShown = isNum(b.nextGrind) ? b.nextGrind : (s ? s.grind : null);
    var sess = openSession(b.id);
    var sub = [b.roaster, ROAST[b.roastLevel || 0], age !== null ? '📅 ' + ageText(age) : ''].filter(Boolean).join(' · ');
    var milk = s && s.drink === 'milk' ? '🥛' + (s.milkMl ? ' ' + s.milkMl + ' ml' : '') : '';
    return '<div class="card' + (b.isDailyDriver ? ' dd' : '') + '" data-action="nav" data-to="#/bean/' + esc(b.id) + '">' +
      (b.isDailyDriver ? '<div class="ribbon">📌 Daily Driver</div>' : '') +
      '<div class="row between" style="align-items:flex-start;margin-bottom:.6rem"><div style="min-width:0">' +
      '<p class="bean-title">' + esc(b.name) + '</p>' +
      (sub ? '<div class="tiny muted" style="margin-top:.15rem">' + esc(sub) + '</div>' : '') +
      (sess ? '<div class="tiny amber" style="margin-top:.15rem">● Dial-In läuft</div>' : '') +
      '</div><div class="row">' + (!b.isDailyDriver ? '<button class="iconbtn" data-action="inUse" data-id="' + esc(b.id) + '" style="' + (b.inUse ? 'color:#fff;background:var(--p600)' : '') + '">' + (b.inUse ? '✓ Auf Start' : 'Auf Start') + '</button>' : '') + (b.isDailyDriver ? '' : '<button class="iconbtn" data-action="pin" data-id="' + esc(b.id) + '">📌 Daily</button>') +
      '<span class="badge ' + ratingCls(s && s.rating) + '">' + (s && s.rating ? num(s.rating, 1) : '—') + '/10</span></div></div>' +
      '<div class="grid4 stats">' +
      stat('In', s ? num(s.doseIn, 1) + 'g' : '—') + stat('Zeit', s && isNum(s.timeS) ? num(s.timeS, 1) + 's' : '—') +
      stat('Out' + (ratio ? ' 1:' + num(ratio, 1) : ''), s && isNum(s.yieldOut) ? num(s.yieldOut, 1) + 'g' : '—') +
      (settings.showTemp ? stat('Temp', s && isNum(s.tempC) ? num(s.tempC, 1) + '°' : '—') : stat('Getränk', milk || (s && s.drink === 'espresso' ? 'pur' : '—'))) +
      '</div>' +
      '<div class="row between divider" data-stop="1"><div class="row"><span class="small" style="color:var(--p300)">Mahlgrad' + (isNum(b.nextGrind) ? ' (nächster)' : '') + '</span>' +
      '<span class="mono amber" style="font-weight:700">' + fixed(grindShown, 2) + '</span></div>' +
      '<div class="row"><button class="btn sm" data-action="nudge" data-id="' + esc(b.id) + '" data-d="-1">−</button>' +
      '<button class="btn sm" data-action="nudge" data-id="' + esc(b.id) + '" data-d="1">＋</button>' +
      '<button class="btn sm amber" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '">☕ Shot loggen</button></div></div>' +
      (b.notes || (s && s.notes) ? '<div class="small muted" style="margin-top:.45rem;font-style:italic;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">💬 ' + esc(b.notes || s.notes) + '</div>' : '') +
      '</div>';
  }
  function stat(k, v) { return '<div><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>'; }

  /* ---------------- Ansicht: Bohne ---------------- */
  function viewBean(b) {
    var shots = shotsOf(b.id);
    var ref = refShot(b);
    var bags = bagsOf(b.id);
    var sess = openSession(b.id);
    var meta = [b.roaster, b.origin, PROCESSES.filter(function (p) { return p[0] === b.process; }).map(function (p) { return p[1]; })[0], ROAST[b.roastLevel || 0], b.composition, b.decaf ? 'entkoffeiniert' : ''].filter(function (x) { return x && x !== '–'; });
    var h = '<div class="stack">';
    h += '<div class="card"><div class="row between"><div>' +
      (meta.length ? '<div class="small muted">' + esc(meta.join(' · ')) + '</div>' : '<div class="small muted">Keine Details. <a href="#/bean/' + esc(b.id) + '/edit" style="color:var(--p300)">Röster, Herkunft, Röstgrad ergänzen</a></div>') +
      (b.roasterNotes ? '<div class="small" style="margin-top:.3rem">Röster: ' + esc(b.roasterNotes) + '</div>' : '') +
      (b.roasterRecipe ? '<div class="small" style="margin-top:.3rem">📋 Röster-Rezept: ' + esc(b.roasterRecipe) + '</div>' : '') +
      (b.notes ? '<div class="small" style="margin-top:.3rem">💬 ' + esc(b.notes) + '</div>' : '') +
      (/^https?:\/\//.test(b.infoSource || '') ? '<div class="tiny" style="margin-top:.3rem"><a href="' + esc(b.infoSource) + '" target="_blank" rel="noopener" style="color:var(--p300)">Quelle: ' + esc(b.infoSource.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]) + '</a></div>' : '') +
      '</div><button class="btn sm" data-action="nav" data-to="#/bean/' + esc(b.id) + '/edit">Bearbeiten</button></div></div>';

    h += '<h3>Referenzrezept</h3>';
    if (ref) h += shotRow(ref, b, true);
    else h += '<div class="card small muted">Noch kein Shot. Starte ein Dial-In, ich schlage dir ein Startrezept vor.</div>';

    h += '<div class="grid2"><button class="btn amber" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '">☕ Shot loggen</button>' +
      (sess ? '<button class="btn primary" data-action="nav" data-to="#/session/' + esc(sess.id) + '">Dial-In fortsetzen</button>'
            : '<button class="btn primary" data-action="startSession" data-id="' + esc(b.id) + '">🎯 Dial-In starten</button>') + '</div>';

    if (shots.length >= 2) h += '<h3>Verlauf</h3><div class="card">' + chart(shots.slice(0, 25).reverse()) + '</div>';

    h += '<h3>Packungen</h3>';
    h += bags.map(function (g) {
      var a = daysSince(g.roastDate);
      return '<div class="shot row between"><div><b>' + (g.roastDate ? 'Röstung ' + new Date(g.roastDate).toLocaleDateString('de-DE') : 'Ohne Röstdatum') + '</b>' +
        '<div class="meta">' + [a !== null ? ageText(a) + ' alt' : '', g.weightG ? g.weightG + ' g' : '', g.priceEur ? num(g.priceEur, 2) + ' €' : '', g.status].filter(Boolean).join(' · ') + '</div></div>' +
        '<div class="row">' + (g.status !== 'leer' ? '<button class="btn sm" data-action="bagEmpty" data-id="' + esc(g.id) + '">leer</button>' : '') + '</div></div>';
    }).join('');
    h += '<div class="field"><label>Neue Packung</label><div style="display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1fr) auto;gap:.4rem"><input id="newbag-date" class="input" type="date" value="" style="min-width:0">' +
      '<input id="newbag-weight" class="input" type="number" inputmode="decimal" placeholder="g" style="min-width:0">' +
      '<input id="newbag-price" class="input" type="number" inputmode="decimal" placeholder="€" style="min-width:0">' +
      '<button class="btn" data-action="addBag" data-id="' + esc(b.id) + '">＋</button></div><div class="tiny muted" style="margin-top:.3rem">Röstdatum · Gewicht · Preis</div></div>';

    h += '<h3>Alle Shots (' + shots.length + ')</h3>';
    var sessions = {};
    all('Sessions').forEach(function (s) { sessions[s.id] = s; });
    h += shots.map(function (s) {
      var tag = s.sessionId && sessions[s.sessionId] ? '<span class="tiny" style="color:var(--p300)">Dial-In · </span>' : '';
      return shotRow(s, b, false, tag);
    }).join('') || '<div class="small muted">Keine Shots.</div>';
    h += '</div>';
    return h;
  }

  function shotRow(s, b, big, tag) {
    var ratio = L.ratioOf(s);
    var isRef = b.referenceShotId === s.id;
    var bal = BALANCE.filter(function (x) { return x[0] === s.balance; }).map(function (x) { return x[1]; })[0];
    var bits = [
      '<span class="amber mono">' + fixed(s.grind, 2) + '</span>',
      num(s.doseIn, 1) + ' g → ' + (isNum(s.yieldOut) ? num(s.yieldOut, 1) + ' g' : '—') + (ratio ? ' (1:' + num(ratio, 1) + ')' : ''),
      isNum(s.timeS) ? num(s.timeS, 1) + ' s' + (isNum(s.firstDropS) && s.timeS > s.firstDropS ? ' (' + num(s.timeS - s.firstDropS, 1) + ' s Fluss)' : '') : '',
      settings.showTemp && isNum(s.tempC) ? num(s.tempC, 1) + ' °C' : '',
      s.drink === 'milk' ? '🥛' + (s.milkMl ? s.milkMl + ' ml' : '') : ''
    ].filter(Boolean).join(' · ');
    var taste = [bal, s.flavors].filter(Boolean).join(' · ');
    return '<div class="shot' + (isRef ? ' ref' : '') + '"' + (big ? ' style="font-size:14px"' : '') + '>' +
      '<div class="row between"><span class="meta">' + (tag || '') + dateText(s.createdAt) + (s.source && s.source.indexOf('import') === 0 ? ' · importiert' : '') + (isRef ? ' · <span class="green">Referenz</span>' : '') + '</span>' +
      '<span class="badge ' + ratingCls(s.rating) + '">' + (s.rating ? num(s.rating, 1) : '—') + '</span></div>' +
      '<div style="margin-top:.25rem">' + bits + '</div>' +
      (taste ? '<div class="meta" style="margin-top:.2rem">' + esc(taste) + '</div>' : '') +
      (s.notes ? '<div class="meta" style="margin-top:.2rem;font-style:italic">' + esc(s.notes) + '</div>' : '') +
      '<div class="row" style="margin-top:.45rem;gap:.35rem">' +
      '<button class="btn sm" data-action="nav" data-to="#/shot?edit=' + esc(s.id) + '">✏️ Bearbeiten</button>' +
      '<button class="btn sm" data-action="nav" data-to="#/shot?bean=' + esc(b.id) + '&from=' + esc(s.id) + '">Wiederholen</button>' +
      (!isRef ? '<button class="btn sm" data-action="setRef" data-id="' + esc(s.id) + '">Als Referenz</button>' : '') +
      '<button class="btn sm ghost" data-action="delShot" data-id="' + esc(s.id) + '" style="margin-left:auto;color:var(--rose)">Löschen</button></div></div>';
  }

  function chart(shots) {
    var W = 320, H = 120, P = 18, PL = 34;
    var g = shots.map(function (s) { return s.grind; }).filter(isNum);
    if (g.length < 2) return '<div class="small muted">Zu wenig Daten.</div>';
    var min = Math.min.apply(null, g), max = Math.max.apply(null, g);
    if (max - min < 0.1) { min -= 0.05; max += 0.05; }
    var n = shots.length;
    function x(i) { return PL + (n === 1 ? 0 : i * (W - PL - P) / (n - 1)); }
    function y(v) { return H - P - (v - min) / (max - min) * (H - 2 * P); }
    var pts = shots.map(function (s, i) { return isNum(s.grind) ? x(i) + ',' + y(s.grind) : null; }).filter(Boolean).join(' ');
    var dots = shots.map(function (s, i) {
      if (!isNum(s.grind)) return '';
      var c = !s.rating ? '#64748b' : s.rating >= 8.5 ? '#34d399' : s.rating >= 7 ? '#fbbf24' : '#fb7185';
      return '<circle cx="' + x(i) + '" cy="' + y(s.grind) + '" r="4" fill="' + c + '"/>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none">' +
      '<polyline points="' + pts + '" fill="none" stroke="#5ca0c4" stroke-width="1.5"/>' + dots +
      '<text x="2" y="' + (y(max) + 4) + '" fill="#94a3b8" font-size="9">' + fixed(max, 2) + '</text>' +
      '<text x="2" y="' + (y(min) + 4) + '" fill="#94a3b8" font-size="9">' + fixed(min, 2) + '</text></svg>' +
      '<div class="tiny muted">Mahlgrad je Shot (alt → neu), Punktfarbe = Bewertung</div>';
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
  function hbars(items, opts) {
    opts = opts || {};
    if (!items.length) return '<div class="small muted">Noch zu wenig Daten.</div>';
    var max = opts.max || Math.max.apply(null, items.map(function (i) { return i.v; }));
    return '<div class="hbars">' + items.map(function (i) {
      var w = Math.max(2, Math.round(i.v / max * 100));
      return '<div class="hb" title="' + esc(i.label + ': ' + i.text) + '"><div class="hb-l">' + (i.href ? '<a href="' + esc(i.href) + '">' + esc(i.label) + '</a>' : esc(i.label)) +
        (i.sub ? '<span class="tiny muted"> ' + esc(i.sub) + '</span>' : '') + '</div>' +
        '<div class="hb-t"><div class="hb-f" style="width:' + w + '%"></div></div><div class="hb-v">' + esc(i.text) + '</div></div>';
    }).join('') + '</div>';
  }
  function groupAvg(beans, keyFn, order) {
    var g = {};
    beans.forEach(function (b) { var k = keyFn(b); if (k == null || k === '') return; (g[k] = g[k] || []).push(b.score); });
    var keys = order ? order.filter(function (k) { return g[k]; }) : Object.keys(g);
    return keys.map(function (k) { var a = g[k]; var m = a.reduce(function (s, x) { return s + x; }, 0) / a.length; return { label: k, v: m, text: fixed(m, 1), sub: '(' + a.length + ')' }; });
  }
  var NOTE_WORDS = [['Schokolade', /schoko|kakao|bitterschok|zartbitter/i], ['Nuss', /nuss|mandel|walnuss|macadamia|nougat|marzipan/i], ['Karamell', /karamell|toffee|kandis|honig|dattel/i],
    ['Beere/Frucht', /beere|kirsche|frucht|apfel|grapefruit/i], ['Zitrus', /zitrus|zitron|grapefruit/i], ['Würzig/Rauch', /würz|rauch|gewürz|süßholz|erdig|herb/i], ['Säurearm', /wenig säure|säurearm|sehr wenig säure/i]];
  function weekStart(d) { var x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x; }
  function weekChart(shots) {
    var W = 320, H = 110, P = 16, n = 12, now = weekStart(Date.now()), counts = [];
    for (var i = n - 1; i >= 0; i--) { var s = new Date(now); s.setDate(s.getDate() - 7 * i); counts.push({ start: s, c: 0 }); }
    shots.forEach(function (sh) { var t = weekStart(sh.createdAt).getTime(); counts.forEach(function (w) { if (w.start.getTime() === t) w.c++; }); });
    var max = Math.max(1, Math.max.apply(null, counts.map(function (w) { return w.c; })));
    var bw = (W - 2 * P) / n;
    var bars = counts.map(function (w, i) {
      var h = w.c ? Math.max(3, w.c / max * (H - 2 * P)) : 0, x = P + i * bw + 2, y = H - P - h;
      var lab = 'KW ab ' + w.start.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }) + ': ' + w.c + ' Shots';
      return '<g><title>' + esc(lab) + '</title><rect x="' + (P + i * bw) + '" y="0" width="' + bw + '" height="' + H + '" fill="transparent"/>' +
        (h ? '<path d="M' + x + ',' + (H - P) + 'v' + (-(h - 4)) + 'q0,-4 4,-4h' + (bw - 12) + 'q4,0 4,4v' + (h - 4) + 'z" fill="#5ca0c4"/>' : '') +
        (w.c ? '<text x="' + (x + (bw - 4) / 2) + '" y="' + (y - 3) + '" fill="#cbd5e1" font-size="9" text-anchor="middle">' + w.c + '</text>' : '') + '</g>';
    }).join('');
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '">' + '<line x1="' + P + '" x2="' + (W - P) + '" y1="' + (H - P) + '" y2="' + (H - P) + '" stroke="#255068"/>' + bars +
      '<text x="' + P + '" y="' + (H - 3) + '" fill="#94a3b8" font-size="9">vor 12 Wo.</text><text x="' + (W - P) + '" y="' + (H - 3) + '" fill="#94a3b8" font-size="9" text-anchor="end">diese Woche</text></svg>';
  }
  function viewReport() {
    var shots = all('Shots'), beans = all('Beans');
    if (!shots.length) return '<div class="empty">Noch keine Shots. Sobald du Shots loggst, siehst du hier deine Auswertung.</div>';
    var rated = beans.map(function (b) { return Object.assign({}, b, { score: beanScore(b) }); }).filter(function (b) { return isNum(b.score) && b.score > 0; });
    var ratedShots = shots.filter(function (s) { return isNum(s.rating) && s.rating > 0; });
    var avg = ratedShots.length ? ratedShots.reduce(function (s, x) { return s + x.rating; }, 0) / ratedShots.length : null;
    var last30 = shots.filter(function (s) { return s.source !== 'import' && Date.now() - new Date(s.createdAt).getTime() < 30 * 864e5; }).length;
    var sess = all('Sessions').filter(function (s) { return s.status !== 'offen'; });
    var spS = sess.length ? sess.map(function (s) { return shots.filter(function (x) { return x.sessionId === s.id; }).length; }) : [];
    var h = '<div class="stack">';
    h += '<div class="kpis">' + kpi('Shots', shots.length) + kpi('Bohnen', rated.length + ' / ' + beans.length, 'bewertet') + kpi('Ø Note', fixed(avg, 1)) + kpi('30 Tage', last30, 'Shots') + '</div>';

    // Geschmacksprofil
    var top = rated.slice().sort(function (a, b) { return b.score - a.score; });
    var good = top.filter(function (b) { return b.score >= 8; });
    var words0 = NOTE_WORDS.map(function (w) {
      var withW = rated.filter(function (b) { return w[1].test(b.roasterNotes || ''); });
      var gw = good.filter(function (b) { return w[1].test(b.roasterNotes || ''); });
      return { label: w[0], v: withW.length ? withW.reduce(function (s, b) { return s + b.score; }, 0) / withW.length : 0, n: withW.length, g: gw.length };
    }).filter(function (w) { return w.n >= 2; }).sort(function (a, b) { return b.v - a.v; });
    var words = words0;
    var rb = groupAvg(rated, function (b) { var p = robustaPct(b.composition); return p == null ? null : p === 0 ? '100 % Arabica' : p <= 25 ? 'bis 25 % Robusta' : p < 50 ? '26–49 % Robusta' : 'ab 50 % Robusta'; }, ['100 % Arabica', 'bis 25 % Robusta', '26–49 % Robusta', 'ab 50 % Robusta']);
    var rl = groupAvg(rated, function (b) { return b.roastLevel ? ROAST[b.roastLevel] : null; }, ROAST.slice(1));
    var big = function (x) { return +x.sub.replace(/\D/g, '') >= 3; };
    var bestRb = rb.filter(big).sort(function (a, b) { return b.v - a.v; })[0], bestRl = rl.filter(big).sort(function (a, b) { return b.v - a.v; })[0];
    var milk = shots.filter(function (s) { return s.drink === 'milk'; }).length;
    var prof = [];
    var wTop = words.filter(function (w) { return w.n >= 3; });
    if (wTop[0]) prof.push('Am besten schneiden Bohnen mit <b>' + esc(wTop.slice(0, 2).map(function (w) { return w.label; }).join(' und ')) + '</b> in den Röster-Notizen ab');
    if (bestRl) prof.push('Röstgrad <b>' + esc(bestRl.label) + '</b> liegt vorn (Ø ' + bestRl.text + ')');
    if (bestRb) prof.push('Bei der Mischung gewinnt <b>' + esc(bestRb.label) + '</b> (Ø ' + bestRb.text + ')');
    var withDrink = shots.filter(function (s) { return s.drink; }).length;
    if (withDrink >= 3) prof.push('Bei ' + milk + ' von ' + withDrink + ' Shots mit Angabe trinkst du mit Milch');
    h += '<h3>Dein Geschmacksprofil</h3><div class="card"><ul class="prof">' + prof.map(function (p) { return '<li>' + p + '</li>'; }).join('') + '</ul>' +
      '<div class="tiny muted">Abgeleitet aus deinen Bewertungen und den Röster-Angaben. Je mehr Bohnen Details haben, desto genauer.</div></div>';
    h += '<h3>Aromen der Röster vs. deine Note</h3><div class="card">' + hbars(words.map(function (w) { return { label: w.label, v: w.v, text: fixed(w.v, 1), sub: '(' + w.n + ')' }; }), { max: 10 }) + '</div>';
    h += '<div class="grid2r"><div><h3>Nach Röstgrad</h3><div class="card">' + hbars(rl, { max: 10 }) + '</div></div>' +
      '<div><h3>Nach Robusta-Anteil</h3><div class="card">' + hbars(rb, { max: 10 }) + '</div></div></div>';

    h += '<h3>Top 10 Bohnen</h3><div class="card">' + hbars(top.slice(0, 10).map(function (b) { return { label: b.name, sub: b.roaster ? '· ' + b.roaster.replace(/ \(.*\)/, '') : '', v: b.score, text: fixed(b.score, 1), href: '#/bean/' + b.id }; }), { max: 10 }) + '</div>';
    var ro = groupAvg(rated, function (b) { return (b.roaster || '').replace(/ \(.*\)/, '') || null; }).filter(function (r) { return r.sub !== '(1)' || rated.length < 15; }).sort(function (a, b) { return b.v - a.v; });
    h += '<h3>Röster-Ranking</h3><div class="card">' + hbars(ro.slice(0, 10), { max: 10 }) + '<div class="tiny muted" style="margin-top:.4rem">Ø beste Note je Bohne, in Klammern Anzahl Bohnen' + (rated.length >= 15 ? ', nur Röster mit mindestens 2 Bohnen' : '') + '.</div></div>';

    h += '<h3>Shots pro Woche</h3><div class="card">' + weekChart(shots.filter(function (s) { return s.source !== 'import'; })) + '<div class="tiny muted">Ohne die beim Import angelegten Referenzrezepte (die haben kein echtes Datum).</div></div>';
    var times = shots.map(function (s) { return s.timeS; }).filter(isNum), ratios = shots.map(function (s) { return L.ratioOf(s); }).filter(isNum);
    h += '<h3>Dial-In</h3><div class="kpis">' + kpi('Ø Shots', spS.length ? fixed(spS.reduce(function (a, b) { return a + b; }, 0) / spS.length, 1) : '—', 'pro Dial-In') +
      kpi('Dial-Ins', sess.length, 'abgeschlossen') + kpi('Median Zeit', times.length ? num(L.median(times), 1) + ' s' : '—') + kpi('Median Ratio', ratios.length ? '1:' + fixed(L.median(ratios), 1) : '—') + '</div>';
    return h + '</div>';
  }
  function kpi(k, v, sub) { return '<div class="kpi"><div class="kpi-v">' + esc(v) + '</div><div class="kpi-k">' + esc(k) + (sub ? ' <span>' + esc(sub) + '</span>' : '') + '</div></div>'; }

  /* ---------------- Ansicht: Bohne bearbeiten ---------------- */
  function viewBeanForm(b) {
    var isNew = !b; b = b || { name: '', roaster: '', origin: '', process: '', roastLevel: null, composition: '', decaf: false, roasterNotes: '', notes: '', isDailyDriver: false, archived: false };
    var h = '<form class="stack" data-submit="saveBean"><input type="hidden" name="id" value="' + esc(b.id || '') + '">';
    h += field('Name', '<input class="input" name="name" required value="' + esc(b.name) + '" placeholder="z. B. Neunbar">');
    h += field('Röster', '<input class="input" name="roaster" value="' + esc(b.roaster) + '" placeholder="z. B. Elbgold" list="roasters"><datalist id="roasters">' +
      unique(all('Beans').map(function (x) { return x.roaster; })).map(function (r) { return '<option value="' + esc(r) + '">'; }).join('') + '</datalist>');
    h += '<div class="grid2">' + field('Herkunft', '<input class="input" name="origin" value="' + esc(b.origin) + '" placeholder="Brasilien, Blend …">') +
      field('Aufbereitung', '<select class="input" name="process">' + PROCESSES.map(function (p) { return opt(p[0], p[1], b.process); }).join('') + '</select>') + '</div>';
    h += '<div class="grid2">' + field('Röstgrad', '<select class="input" name="roastLevel">' + ROAST.map(function (r, i) { return opt(i || '', r || '–', b.roastLevel || ''); }).join('') + '</select>') +
      field('Zusammensetzung', '<input class="input" name="composition" value="' + esc(b.composition) + '" placeholder="100 % Arabica">') + '</div>';
    h += field('Geschmacksnotizen des Rösters', '<input class="input" name="roasterNotes" value="' + esc(b.roasterNotes) + '" placeholder="Schokolade, Haselnuss">');
    h += field('Rezept-Empfehlung des Rösters', '<input class="input" name="roasterRecipe" value="' + esc(b.roasterRecipe) + '" placeholder="18 g → 36 g, 27 s">');
    h += field('Eigene Notizen', '<textarea class="input" name="notes" rows="2">' + esc(b.notes) + '</textarea>');
    if (isNew) h += '<div class="grid2">' + field('Röstdatum', '<input class="input" type="date" name="roastDate">') + field('Packung (g)', '<input class="input" type="number" inputmode="decimal" name="weightG" placeholder="1000">') + '</div>';
    h += '<div class="field stack">' +
      '<label class="check"><input type="checkbox" name="isDailyDriver"' + (b.isDailyDriver ? ' checked' : '') + '> 📌 Daily Driver</label>' +
      '<label class="check"><input type="checkbox" name="inUse"' + (b.inUse ? ' checked' : '') + '> 🔁 Im Einsatz (auf der Startseite zeigen)</label>' +
      '<label class="check"><input type="checkbox" name="decaf"' + (b.decaf ? ' checked' : '') + '> Entkoffeiniert</label>' +
      (!isNew ? '<label class="check"><input type="checkbox" name="archived"' + (b.archived ? ' checked' : '') + '> Archiviert (nicht mehr im Haus)</label>' : '') + '</div>';
    h += '<button class="btn primary block" type="submit">Speichern</button>';
    if (!isNew) h += '<button class="btn danger block" type="button" data-action="delBean" data-id="' + esc(b.id) + '">Bohne löschen</button>';
    return h + '</form>';
  }
  function field(label, inner) { return '<div class="field"><label>' + esc(label) + '</label>' + inner + '</div>'; }
  function unique(a) { var s = {}; return a.filter(function (x) { if (!x || s[x]) return false; s[x] = 1; return true; }).sort(); }

  /* ---------------- Ansicht: Schnell-Bezug ---------------- */
  var FACES = [[4, '😖'], [6, '😕'], [7.5, '🙂'], [8.5, '😋'], [9.5, '🤩']];
  function balanceText(v) { return v === null || v === undefined ? 'nicht angegeben' : BALANCE.filter(function (x) { return x[0] === v; })[0][1]; }
  function balanceSlider(val) {
    var has = isNum(val);
    return '<div class="field"><div class="row between"><label style="margin:0">Geschmack</label><span id="bal-out" class="small muted">' + balanceText(has ? val : null) + '</span></div>' +
      '<input type="range" min="-2" max="2" step="1" value="' + (has ? val : 0) + '" data-input="balance" class="bal' + (has ? ' set' : '') + '">' +
      '<div class="row between tiny muted"><span>sauer</span><span>ausgewogen</span><span>bitter</span></div></div>';
  }
  function faceRow(submit, cur) {
    return '<div class="faces">' + FACES.map(function (f) { return '<button type="button" data-action="face" data-v="' + f[0] + '"' + (submit ? ' data-save="1"' : '') + (cur === f[0] ? ' class="on"' : '') + '><span>' + f[1] + '</span><small>' + num(f[0], 1) + '</small></button>'; }).join('') + '</div>';
  }
  function viewBrew(q) {
    var bean = get('Beans', q.bean) || rotation().dd;
    if (!bean) return '<div class="empty">Lege zuerst einen Daily Driver fest.</div>';
    var sess = openSession(bean.id), base = refShot(bean), bag = currentBag(bean.id), m = machine();
    var drink = sess && sess.goal === 'espresso' ? 'espresso' : 'milk';
    var v = { doseIn: base ? base.doseIn : 18, grind: isNum(bean.nextGrind) ? bean.nextGrind : (base ? base.grind : 3.7), yieldOut: base ? base.yieldOut : 36, milkMl: base && base.milkMl ? base.milkMl : 150 };
    st.form = { beanId: bean.id, sessionId: sess ? sess.id : '', balance: null, body: null, sweetness: null, flavors: [], drink: drink };
    var h = '<form class="stack brew" data-submit="saveShot">' +
      '<input type="hidden" name="beanId" value="' + esc(bean.id) + '"><input type="hidden" name="bagId" value="' + esc(bag ? bag.id : '') + '">' +
      '<input type="hidden" name="rating" value="0"><input type="hidden" name="notes" value=""><input type="checkbox" name="makeRef" hidden>' +
      (settings.showTemp ? '<input type="hidden" name="tempC" value="' + esc(base && isNum(base.tempC) ? base.tempC : '') + '">' : '');
    if (sess) h += '<div class="tiny amber" style="text-align:center">● Shot zählt zum laufenden Dial-In</div>';
    h += '<div class="brew-time"><span id="sw-live" class="mono">0,0 s</span><div id="sw-phase" class="small muted">Ziel: ' + targetText() + '</div></div>';
    h += '<button type="button" id="sw-btn" class="btn amber brew-btn" data-action="stopwatch">▶ Start</button>';
    h += '<input type="hidden" name="timeS" value="">';
    h += '<div class="grid3">' + stepper('In (g)', 'doseIn', v.doseIn, 0.1, 1) + stepper('Mahlgrad', 'grind', v.grind, grindStep(), 2, 'amber') + stepper('Out (g)', 'yieldOut', v.yieldOut, 0.5, 1, '', '<span id="ratio" class="tiny mono muted"></span>') + '</div>';
    h += '<div class="row between"><div class="seg" style="flex:1">' +
      '<button type="button" data-action="seg" data-g="drink" data-v="milk"' + (drink === 'milk' ? ' class="on"' : '') + '>🥛 Milch</button>' +
      '<button type="button" data-action="seg" data-g="drink" data-v="espresso"' + (drink === 'espresso' ? ' class="on"' : '') + '>Pur</button></div>' +
      '<div id="milk-field"' + (drink === 'milk' ? '' : ' style="display:none"') + '><input class="input" name="milkMl" type="number" inputmode="numeric" value="' + esc(v.milkMl) + '" style="width:5.5rem;margin-left:.4rem" aria-label="Milch ml"></div></div>';
    h += balanceSlider();
    h += '<div class="field"><label>Wie war er? Tippen speichert.</label>' + faceRow(true) + '</div>';
    h += '<button type="button" class="btn ghost block" data-action="nav" data-to="#/shot?bean=' + esc(bean.id) + (sess ? '&session=' + esc(sess.id) : '') + '">Ausführlich erfassen</button>';
    return h + '</form>';
  }

  /* ---------------- Ansicht: Shot erfassen ---------------- */
  function viewShot(q) {
    var beans = all('Beans').filter(function (b) { return !b.archived; }).sort(function (a, b) { return (b.isDailyDriver - a.isDailyDriver) || a.name.localeCompare(b.name, 'de'); });
    var ed = q.edit ? get('Shots', q.edit) : null;
    var bean = (ed && get('Beans', ed.beanId)) || get('Beans', q.bean) || beans.find(function (b) { return b.isDailyDriver; }) || beans[0];
    if (ed && bean && bean.archived) beans.push(bean);
    if (!bean) return '<div class="empty">Lege zuerst eine Bohne an.<br><br><button class="btn" data-action="nav" data-to="#/new-bean">＋ Bohne</button></div>';
    var sess = ed ? get('Sessions', ed.sessionId) : (get('Sessions', q.session) || openSession(bean.id));
    if (sess && sess.status !== 'offen' && !ed) sess = null;
    var sessShots = sess && !ed ? all('Shots').filter(function (x) { return x.sessionId === sess.id; }).sort(function (a, c) { return a.createdAt < c.createdAt ? -1 : 1; }) : [];
    var lastSess = sessShots[sessShots.length - 1] || null;
    var from = ed || get('Shots', q.from) || lastSess;
    var base = from || refShot(bean);
    var sugg = null, start = null, planned = null;
    // Empfehlung: im laufenden Dial-In immer auf Basis des letzten Shots, sonst nur auf Wunsch
    if (!ed && base && ((lastSess && !q.from) || q.suggest)) { sugg = L.suggestNext(lastSess || base, { step: grindStep(), smallerIsFiner: settings.smallerIsFiner, secPerStep: sps(), useTemp: settings.showTemp, firstDropS: firstDrop(), history: sessShots }); }
    // Geplantes Startrezept an der Bohne (erster Shot im Dial-In oder ohne Historie)
    if (!ed && !from && (isNum(bean.nextDoseIn) || isNum(bean.nextYieldOut) || (sess && isNum(bean.nextGrind)))) planned = { doseIn: bean.nextDoseIn, yieldOut: bean.nextYieldOut, grind: bean.nextGrind };
    if (!base && !planned) start = L.startRecipe(bean, all('Beans'), shotsById(), settings.grinderId, { firstDropS: firstDrop(), step: grindStep(), smallerIsFiner: settings.smallerIsFiner, secPerStep: sps() });
    var v = {
      doseIn: planned && isNum(planned.doseIn) ? planned.doseIn : (base ? base.doseIn : (start ? start.doseIn : 18)),
      grind: isNum(bean.nextGrind) && !from && !q.suggest ? bean.nextGrind : (base ? base.grind : (start ? start.grind : 3.7)),
      timeS: null,
      yieldOut: planned && isNum(planned.yieldOut) ? planned.yieldOut : (base ? base.yieldOut : (start ? start.yieldOut : 36)),
      tempC: base && isNum(base.tempC) ? base.tempC : 93,
      drink: sess && sess.goal === 'espresso' ? 'espresso' : 'milk',
      milkMl: base && base.milkMl ? base.milkMl : 150
    };
    if (ed) Object.assign(v, { grind: ed.grind, timeS: ed.timeS, tempC: ed.tempC, drink: ed.drink || '', milkMl: ed.milkMl });
    if (sugg) Object.assign(v, { doseIn: sugg.next.doseIn, grind: sugg.next.grind, yieldOut: sugg.next.yieldOut, tempC: isNum(sugg.next.tempC) ? sugg.next.tempC : v.tempC });
    var manualGrind = sugg && isNum(bean.nextGrind) && bean.nextGrind !== sugg.next.grind;
    if (manualGrind) v.grind = bean.nextGrind;
    st.form = { beanId: bean.id, sessionId: sess ? sess.id : '', balance: null, body: null, sweetness: null, flavors: [], drink: v.drink };
    if (ed) Object.assign(st.form, { editId: ed.id, balance: isNum(ed.balance) ? ed.balance : null, body: isNum(ed.body) ? ed.body : null, sweetness: isNum(ed.sweetness) ? ed.sweetness : null,
      flavors: String(ed.flavors || '').split(',').map(function (x) { return x.trim(); }).filter(Boolean) });
    var bag = (ed && get('Bags', ed.bagId)) || currentBag(bean.id);
    var bags = bagsOf(bean.id);

    var h = '<form class="stack" data-submit="saveShot">';
    if (ed) h += '<div class="card small muted">✏️ Du bearbeitest den Shot vom ' + esc(dateText(ed.createdAt)) + '.</div>' +
      field('Datum und Uhrzeit', '<input class="input" type="datetime-local" name="createdAt" value="' + esc(localDT(ed.createdAt)) + '">');
    if (sugg) h += '<div class="card suggest"><b>' + (sugg.done ? '✓ Letzter Shot passte: gleiches Rezept' : '🎯 Empfehlung für diesen Shot') + '</b>' +
      (lastSess ? '<div class="tiny muted" style="margin-top:.2rem">Dial-In Shot ' + (sessShots.length + 1) + ' · letzter: ' + fixed(lastSess.grind, 2) + ', ' + num(lastSess.doseIn, 1) + '→' + num(lastSess.yieldOut, 1) + ' g, ' + num(lastSess.timeS, 1) + ' s' + (lastSess.rating ? ', ' + num(lastSess.rating, 1) + '/10' : '') + '</div>' : '') +
      '<ul>' + sugg.reasons.map(function (r) { return '<li>' + esc(r) + '</li>'; }).join('') + '</ul>' +
      (!sugg.done ? '<div class="small mono">→ Mahlgrad <span class="amber">' + fixed(v.grind, 2) + '</span> · ' + num(v.doseIn, 1) + ' g → ' + num(v.yieldOut, 1) + ' g (schon eingetragen)</div>' : '') + (manualGrind ? '<div class="tiny muted">Mahlgrad von dir auf der Startseite gesetzt (Empfehlung wäre ' + fixed(sugg.next.grind, 2) + ').</div>' : '') + '</div>';
    else if (planned) h += '<div class="card suggest"><b>🎯 Startrezept' + (sess ? ' für dein Dial-In' : '') + '</b><div class="small" style="margin-top:.3rem">Mahlgrad ' + fixed(v.grind, 2) + ' · ' + num(v.doseIn, 1) + ' g → ' + num(v.yieldOut, 1) + ' g. Ziel: ' + targetText() + '. Schon eingetragen.</div></div>';
    if (start) h += '<div class="card suggest"><b>🎯 Startrezept</b><div class="small" style="margin-top:.3rem">' + num(start.doseIn, 1) + ' g → ' + num(start.yieldOut, 1) + ' g, Mahlgrad ' + fixed(start.grind, 2) + (start.corrected ? ' (auf dein Ziel angepasst)' : '') + '. Ziel: ' + targetText() + '.</div>' +
      '<div class="tiny muted" style="margin-top:.3rem">' + (start.similar ? 'Aus ähnlichen Bohnen: ' : 'Median deiner gut bewerteten Bohnen (für bessere Vorschläge Röstgrad und Röster pflegen): ') + esc(start.basedOn.slice(0, 4).join(', ')) + (start.basedOn.length > 4 ? ' …' : '') + '</div></div>';
    h += field('Bohne', '<select class="input" name="beanId" data-change="shotBean">' + beans.map(function (b) { return opt(b.id, (b.isDailyDriver ? '📌 ' : '') + b.name, bean.id); }).join('') + '</select>' +
      (bags.length > 1 ? '<select class="input" name="bagId" style="margin-top:.4rem">' + bags.map(function (g) { return opt(g.id, 'Packung ' + (g.roastDate || 'ohne Datum') + (g.status === 'leer' ? ' (leer)' : ''), bag && bag.id); }).join('') + '</select>' : '<input type="hidden" name="bagId" value="' + esc(bag ? bag.id : '') + '">') +
      (bag && daysSince(bag.roastDate) !== null ? '<div class="tiny muted" style="margin-top:.3rem">Röstung ' + ageText(daysSince(bag.roastDate)) + ' alt</div>' : ''));
    h += '<div class="grid2">' + stepper('Bohnen In (g)', 'doseIn', v.doseIn, 0.1, 1) + stepper('Mahlgrad', 'grind', v.grind, grindStep(), 2, 'amber') + '</div>';
    h += '<div class="field"><div class="row between"><label style="margin:0">Bezugszeit (s)</label><span id="sw-live" class="mono amber small hidden">0,0 s</span></div>' +
      '<div class="row" style="margin-top:.35rem"><div class="stepper" style="flex:1"><button type="button" data-action="step" data-f="timeS" data-d="-1" data-p="1">−</button>' +
      '<input name="timeS" type="number" inputmode="decimal" step="0.1" value="' + (isNum(v.timeS) ? v.timeS.toFixed(1) : '') + '" placeholder="—"><button type="button" data-action="step" data-f="timeS" data-d="1" data-p="1">+</button></div>' +
      '<button type="button" id="sw-btn" class="btn amber" data-action="stopwatch" style="min-width:6rem">▶ Start</button></div>' +
      (firstDrop() ? '<div class="tiny muted" style="margin-top:.3rem">Stoppuhr ab Bezugsstart. ' + esc(machine().name) + ': erster Tropfen nach ' + num(firstDrop(), 1) + ' s. Ziel: ' + targetText() + '.</div>' : '') + '</div>';
    h += '<div class="grid2">' + stepper('Out (g)', 'yieldOut', v.yieldOut, 0.5, 1, '', '<span id="ratio" class="tiny mono muted"></span>') +
      (settings.showTemp ? stepper('Temp (°C)', 'tempC', v.tempC, 0.5, 1) : '<div class="field"><label>Getränk</label><div class="seg" data-group="drink">' +
        '<button type="button" data-action="seg" data-g="drink" data-v="espresso"' + (v.drink === 'espresso' ? ' class="on"' : '') + '>Pur</button>' +
        '<button type="button" data-action="seg" data-g="drink" data-v="milk"' + (v.drink === 'milk' ? ' class="on"' : '') + '>Milch</button></div></div>') + '</div>';
    if (settings.showTemp) h += '<div class="field"><label>Getränk</label><div class="seg" data-group="drink">' +
      '<button type="button" data-action="seg" data-g="drink" data-v="espresso"' + (v.drink === 'espresso' ? ' class="on"' : '') + '>Pur</button>' +
      '<button type="button" data-action="seg" data-g="drink" data-v="milk"' + (v.drink === 'milk' ? ' class="on"' : '') + '>Milch</button></div></div>';
    h += '<div class="field" id="milk-field"' + (v.drink === 'milk' ? '' : ' style="display:none"') + '><label>Milch (ml)</label><input class="input" name="milkMl" type="number" inputmode="numeric" value="' + esc(v.milkMl || '') + '"></div>';
    h += balanceSlider(st.form.balance);
    h += '<details class="more"' + (ed && (st.form.body || st.form.sweetness || st.form.flavors.length) ? ' open' : '') + '><summary>Mehr Details (Körper, Süße, Aromen)</summary>';
    h += '<div class="grid2"><div class="field"><label>Körper</label><div class="seg">' + [1, 2, 3, 4, 5].map(function (i) { return '<button type="button" data-action="seg" data-g="body" data-v="' + i + '"' + (st.form.body === i ? ' class="on"' : '') + '>' + i + '</button>'; }).join('') + '</div><div class="tiny muted" style="margin-top:.2rem">dünn → sirupig</div></div>' +
      '<div class="field"><label>Süße</label><div class="seg">' + [1, 2, 3, 4, 5].map(function (i) { return '<button type="button" data-action="seg" data-g="sweetness" data-v="' + i + '"' + (st.form.sweetness === i ? ' class="on"' : '') + '>' + i + '</button>'; }).join('') + '</div><div class="tiny muted" style="margin-top:.2rem">wenig → viel</div></div></div>';
    h += '<div class="field"><label>Aromen</label><div class="chips">' + FLAVORS.map(function (f) { return '<button type="button" data-action="flavor" data-v="' + esc(f) + '"' + (st.form.flavors.indexOf(f) !== -1 ? ' class="on"' : '') + '>' + esc(f) + '</button>'; }).join('') + '</div></div>';
    h += '</details>';
    h += '<div class="field"><div class="row between"><label style="margin:0">Bewertung</label><span id="rating-out" class="green" style="font-weight:700">' + (ed && ed.rating ? num(ed.rating, 1) : '—') + ' / 10</span></div>' +
      faceRow(false, ed ? ed.rating : null) + '<input type="range" name="rating" min="0" max="10" step="0.5" value="' + (ed && ed.rating ? ed.rating : 0) + '" data-input="rating" style="margin-top:.5rem"><div class="tiny muted">0 = noch nicht bewertet</div></div>';
    h += field('Notiz', '<textarea class="input" name="notes" rows="2" placeholder="z. B. Kanalbildung, Puck nass …">' + esc(ed ? ed.notes : '') + '</textarea>');
    h += '<label class="check field"><input type="checkbox" name="makeRef"' + (ed && bean.referenceShotId === ed.id ? ' checked' : '') + '> Als Referenzrezept für diese Bohne setzen</label>';
    h += '<button class="btn primary block" type="submit">' + (ed ? 'Änderungen speichern' : 'Shot speichern') + '</button>';
    if (ed) h += '<button class="btn danger block" type="button" data-action="delShot" data-id="' + esc(ed.id) + '">Shot löschen</button>';
    h += '</form>';
    return h;
  }
  function stepper(label, name, val, step, dec, cls, extra) {
    return '<div class="field"><div class="row between"><label style="margin:0 0 .35rem">' + esc(label) + '</label>' + (extra || '') + '</div><div class="stepper">' +
      '<button type="button" data-action="step" data-f="' + name + '" data-d="' + (-step) + '" data-p="' + dec + '">−</button>' +
      '<input name="' + name + '" type="number" inputmode="decimal" step="' + step + '" value="' + (isNum(val) ? val.toFixed(dec) : '') + '"' + (cls ? ' class="' + cls + '"' : '') + ' data-input="ratio">' +
      '<button type="button" data-action="step" data-f="' + name + '" data-d="' + step + '" data-p="' + dec + '">+</button></div></div>';
  }
  function afterShotRender() { updateRatio(); }
  function updateRatio() {
    var f = $('form[data-submit="saveShot"]'); if (!f) return;
    var d = parseNum(f.doseIn.value), y = parseNum(f.yieldOut.value), el = $('#ratio');
    if (el) el.textContent = d && y ? '1:' + (y / d).toFixed(2).replace('.', ',') : '';
  }

  /* Stoppuhr (Zehntelsekunden, Bildschirm bleibt an) */
  function toggleStopwatch() {
    var btn = $('#sw-btn'), live = $('#sw-live'), f = $('form[data-submit="saveShot"]');
    if (!st.sw) {
      var t0 = performance.now();
      live.classList.remove('hidden'); btn.textContent = '■ Stopp'; btn.classList.remove('amber'); btn.classList.add('danger');
      var fd = firstDrop();
      st.sw = setInterval(function () {
        var s = (performance.now() - t0) / 1000;
        var de = function (x) { return x.toFixed(1).replace('.', ','); };
        var ph = $('#sw-phase');
        if (ph) { live.textContent = de(s) + ' s'; ph.textContent = fd ? (s < fd ? 'Vorlauf · Tropfen in ' + de(fd - s) + ' s' : '💧 Fluss ' + de(s - fd) + ' s') : ''; ph.className = 'small ' + (fd && s >= fd ? 'amber' : 'muted'); }
        else if (fd && s < fd) { live.textContent = 'Vorlauf ' + de(s) + ' s · Tropfen in ' + de(fd - s) + ' s'; live.className = 'mono small muted'; }
        else if (fd) { live.textContent = '💧 Fluss ' + de(s - fd) + ' s · gesamt ' + de(s) + ' s'; live.className = 'mono small amber'; }
        else live.textContent = de(s) + ' s';
        f.timeS.value = s.toFixed(1);
      }, 100);
      if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (w) { st.wake = w; }).catch(function () {});
    } else { stopStopwatch(); var fc = $('.brew .faces'); if (fc) fc.scrollIntoView({ behavior: 'smooth', block: 'center' }); else toast('Zeit übernommen'); }
  }
  function stopStopwatch() {
    if (st.sw) { clearInterval(st.sw); st.sw = null; var btn = $('#sw-btn'); if (btn) { btn.textContent = btn.classList.contains('brew-btn') ? '↻ Neu starten' : '▶ Start'; btn.classList.add('amber'); btn.classList.remove('danger'); } }
    if (st.wake) { st.wake.release().catch(function () {}); st.wake = null; }
  }

  /* ---------------- Ansicht: Dial-In-Session ---------------- */
  function viewSession(s) {
    var b = get('Beans', s.beanId);
    var shots = all('Shots').filter(function (x) { return x.sessionId === s.id; }).sort(function (a, c) { return a.createdAt < c.createdAt ? -1 : 1; });
    var last = shots[shots.length - 1];
    var h = '<div class="stack"><div class="card"><div class="small muted">' + esc(b ? b.name : '') + '</div>' +
      '<div class="row between" style="margin-top:.4rem"><div class="seg" style="flex:1">' +
      '<button type="button" data-action="sessGoal" data-id="' + esc(s.id) + '" data-v="milk"' + (s.goal !== 'espresso' ? ' class="on"' : '') + '>Ziel: mit Milch</button>' +
      '<button type="button" data-action="sessGoal" data-id="' + esc(s.id) + '" data-v="espresso"' + (s.goal === 'espresso' ? ' class="on"' : '') + '>Ziel: pur</button></div></div>' +
      '<div class="tiny muted" style="margin-top:.3rem">gestartet ' + new Date(s.startedAt).toLocaleDateString('de-DE') + '</div>' +
      '<div class="tiny muted" style="margin-top:.3rem">Ziel: ' + targetText() + '. Pro Shot nur eine Größe ändern.</div></div>';
    if (!last) {
      h += '<button class="btn amber block" data-action="nav" data-to="#/shot?bean=' + esc(s.beanId) + '&session=' + esc(s.id) + '">☕ Ersten Shot ziehen</button>';
    } else {
      h += '<div class="grid2"><button class="btn amber" data-action="nav" data-to="#/shot?bean=' + esc(s.beanId) + '&session=' + esc(s.id) + '">☕ Nächster Shot</button>' +
        '<button class="btn primary" data-action="finishSession" data-id="' + esc(s.id) + '">✓ Gefunden</button></div>' +
        '<div class="tiny muted" style="text-align:center">Die Empfehlung siehst du, wenn du den nächsten Shot öffnest.</div>';
    }
    h += '<h3>Shots in diesem Dial-In (' + shots.length + ')</h3>';
    h += shots.slice().reverse().map(function (x, i) { return shotRow(x, b, false, '<b>#' + (shots.length - i) + '</b> '); }).join('') || '<div class="small muted">Noch keine.</div>';
    h += '<button class="btn ghost block" data-action="cancelSession" data-id="' + esc(s.id) + '" style="margin-top:1rem">Dial-In beenden ohne Ergebnis</button></div>';
    return h;
  }

  /* ---------------- Ansicht: Einstellungen ---------------- */
  function viewSettings() {
    var grinders = all('Equipment').filter(function (e) { return e.type === 'grinder'; });
    var machines = all('Equipment').filter(function (e) { return e.type === 'machine'; });
    var s = sps();
    var h = '<div class="stack">';
    h += '<h3 style="margin-top:0">Google Sheet</h3><div class="field stack">' +
      '<div><label class="lbl">Web-App-URL (…/exec)</label><input id="set-url" class="input" type="url" value="' + esc(settings.apiUrl || '') + '" placeholder="https://script.google.com/macros/s/…/exec"></div>' +
      '<div><label class="lbl">API-Token</label><input id="set-token" class="input" type="password" value="' + esc(settings.token || '') + '" autocomplete="off"></div>' +
      '<div class="grid2"><button class="btn" data-action="saveConn">Speichern & testen</button><button class="btn primary" data-action="syncNow">Jetzt synchronisieren</button></div>' +
      '<div class="tiny muted">' + (settings.lastSync ? 'Letzter Sync: ' + dateText(new Date(settings.lastSync).toISOString()) : 'Noch nie synchronisiert') + ' · ' + outbox.length + ' Änderungen offen</div></div>';

    h += '<h3>Equipment</h3><div class="field stack">' +
      machines.map(function (m) {
        return '<div class="row"><div style="flex:1"><label class="lbl">Maschine</label><input class="input" data-machine-name="' + esc(m.id) + '" value="' + esc(m.name) + '"></div>' +
          '<div style="width:6rem"><label class="lbl">1. Tropfen (s)</label><input class="input" type="number" inputmode="decimal" step="0.5" data-machine-drop="' + esc(m.id) + '" value="' + esc(isNum(m.firstDropS) ? m.firstDropS : '') + '"></div>' +
          '<div style="padding-top:1.3rem"><input type="radio" name="activeMachine" value="' + esc(m.id) + '"' + ((settings.machineId === m.id || machines.length === 1) ? ' checked' : '') + ' title="aktive Maschine"></div></div>';
      }).join('') +
      '<button class="btn sm ghost" data-action="addMachine">＋ Maschine</button>' +
      '<div class="tiny muted">„1. Tropfen“ = Sekunden vom Bezugsstart bis der erste Tropfen kommt. Die Stoppuhr zeigt damit Vorlauf und Fließzeit getrennt.</div>';
    grinders.forEach(function (g) {
      h += '<div class="row"><div style="flex:1"><label class="lbl">Mühle</label><input class="input" data-grinder-name="' + esc(g.id) + '" value="' + esc(g.name) + '"></div>' +
        '<div style="width:6rem"><label class="lbl">Schritt</label><input class="input" type="number" inputmode="decimal" step="0.01" data-grinder-step="' + esc(g.id) + '" value="' + esc(g.grindStep || 0.05) + '"></div>' +
        '<div style="padding-top:1.3rem"><input type="radio" name="activeGrinder" value="' + esc(g.id) + '"' + (settings.grinderId === g.id ? ' checked' : '') + ' title="aktive Mühle"></div></div>';
    });
    h += '<div class="grid2"><button class="btn" data-action="saveEquipment">Speichern</button><button class="btn ghost" data-action="addGrinder">＋ Mühle</button></div>' +
      '<label class="check"><input type="checkbox" id="set-finer"' + (settings.smallerIsFiner ? ' checked' : '') + ' data-change="finer"> Kleinere Zahl = feiner (bei der Varia VS3 richtig: an)</label>' +
      '<div class="tiny muted">Der Radio-Knopf markiert die aktive Mühle. Neue Shots werden ihr zugeordnet; ein Mühlenwechsel bleibt so in der Historie sichtbar.' +
      (s ? ' Gelernt: ca. ' + num(s, 1) + ' s Bezugszeit pro Schritt.' : '') + '</div></div>';

    h += '<h3>Anzeige</h3><div class="field stack"><label class="check"><input type="checkbox" data-change="showTemp"' + (settings.showTemp ? ' checked' : '') + '> Temperatur erfassen (Profitec Go PID)</label></div>';

    h += '<h3>Daten</h3><div class="field stack">' +
      '<div><label class="lbl">Backup aus alter App importieren (espresso-backup-….json)</label><input type="file" accept=".json,application/json" data-change="importFile" class="small"></div>' +
      '<div class="tiny muted">In der alten App: „Cloud &amp; Backup“ → „JSON-Backup“. Doppelter Import ist unschädlich, gleiche Einträge werden überschrieben statt verdoppelt.</div>' +
      '<div class="grid2"><button class="btn" data-action="exportJson">📥 JSON-Backup</button><button class="btn" data-action="exportCsv">📊 Shots als CSV</button></div></div>';
    h += '<div class="tiny muted" style="text-align:center;margin-top:1rem">' + all('Beans').length + ' Bohnen · ' + all('Shots').length + ' Shots · ' + all('Bags').length + ' Packungen</div>';
    return h + '</div>';
  }

  /* ---------------- Aktionen ---------------- */
  var actions = {
    nav: function (d) { go(d.to); },
    syncNow: function () { syncNow(true); },
    quickShot: function () { var r = st.route; go('#/shot' + (r && r.name === 'bean' ? '?bean=' + r.id : '')); },
    inUse: function (d) { var b = get('Beans', d.id); var on = !b.inUse; put('Beans', { id: b.id, inUse: on }); st.scrollTop = false; render(); toast(on ? 'Auf der Startseite' : 'Von der Startseite entfernt'); },
    toggleArchived: function () { st.showArchived = !st.showArchived; render(); },
    pin: function (d) {
      all('Beans').forEach(function (b) {
        if (b.id === d.id) put('Beans', { id: b.id, isDailyDriver: !b.isDailyDriver });
        else if (b.isDailyDriver) put('Beans', { id: b.id, isDailyDriver: false, inUse: true });
      });
      st.scrollTop = false; render();
    },
    nudge: function (d) {
      var b = get('Beans', d.id); var s = refShot(b);
      var base = isNum(b.nextGrind) ? b.nextGrind : (s ? s.grind : 3.7);
      var next = L.round(base + Number(d.d) * grindStep(), 2);
      put('Beans', { id: b.id, nextGrind: next });
      st.scrollTop = false; render(); toast('Nächster Mahlgrad: ' + fixed(next, 2));
    },
    step: function (d) {
      var f = $('form[data-submit="saveShot"]'); var el = f[d.f];
      var cur = parseNum(el.value); if (cur === null) cur = d.f === 'timeS' ? 25 : 0;
      var nv = Math.max(0, cur + Number(d.d));
      if (d.f === 'doseIn') nv = Math.min(18, Math.max(17, nv));
      el.value = nv.toFixed(Number(d.p));
      updateRatio();
    },
    stopwatch: toggleStopwatch,
    face: function (d, el) {
      var f = $('form[data-submit="saveShot"]'); f.rating.value = d.v;
      el.parentNode.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === el); });
      var o = $('#rating-out'); if (o) o.textContent = num(Number(d.v), 1) + ' / 10';
      if (d.save) { if (!parseNum(f.timeS.value)) { if (st.sw) stopStopwatch(); else return toast('Erst Start drücken', true); } saveShot(f); }
    },
    seg: function (d, el) {
      var g = d.g, v = g === 'drink' ? d.v : Number(d.v);
      st.form[g] = st.form[g] === v && g !== 'drink' ? null : v;
      el.parentNode.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === el && st.form[g] !== null); });
      if (g === 'drink') $('#milk-field').style.display = v === 'milk' ? '' : 'none';
    },
    flavor: function (d, el) {
      var i = st.form.flavors.indexOf(d.v);
      if (i >= 0) st.form.flavors.splice(i, 1); else st.form.flavors.push(d.v);
      el.classList.toggle('on', i < 0);
    },
    setRef: function (d) { var s = get('Shots', d.id); put('Beans', { id: s.beanId, referenceShotId: s.id, nextGrind: null }); st.scrollTop = false; render(); toast('Referenzrezept gesetzt'); },
    delShot: function (d) {
      if (!confirm('Diesen Shot löschen?')) return;
      var s = get('Shots', d.id); remove('Shots', d.id);
      var b = get('Beans', s.beanId); if (b && b.referenceShotId === s.id) put('Beans', { id: b.id, referenceShotId: '' });
      if (st.route && st.route.name === 'shot') { toast('Shot gelöscht'); return go('#/bean/' + s.beanId); }
      st.scrollTop = false; render();
    },
    delBean: function (d) { if (!confirm('Bohne mit allen Shots löschen?')) return; remove('Beans', d.id); go('#/'); toast('Bohne gelöscht'); },
    addBag: function (d) {
      var date = $('#newbag-date').value;
      put('Bags', { id: uid('bag'), beanId: d.id, roastDate: date, openedDate: today(), weightG: parseNum($('#newbag-weight').value), priceEur: parseNum($('#newbag-price').value), status: 'offen', notes: '', createdAt: new Date().toISOString() });
      bagsOf(d.id).slice(1).forEach(function (g) { if (g.status === 'offen') put('Bags', { id: g.id, status: 'leer' }); });
      st.scrollTop = false; render(); toast('Packung angelegt');
    },
    bagEmpty: function (d) { put('Bags', { id: d.id, status: 'leer' }); st.scrollTop = false; render(); },
    startSession: function (d) {
      var goal = 'milk';
      var bag = currentBag(d.id);
      var s = put('Sessions', { id: uid('ses'), beanId: d.id, bagId: bag ? bag.id : '', goal: goal, status: 'offen', startedAt: new Date().toISOString(), endedAt: '', bestShotId: '', summary: '' });
      go('#/session/' + s.id);
    },
    finishSession: function (d) {
      var s = get('Sessions', d.id);
      var shots = all('Shots').filter(function (x) { return x.sessionId === s.id; });
      var best = shots.slice().sort(function (a, b) { return ((b.rating || 0) - (a.rating || 0)) || (a.createdAt < b.createdAt ? 1 : -1); })[0];
      if (!best) return;
      put('Sessions', { id: s.id, status: 'fertig', endedAt: new Date().toISOString(), bestShotId: best.id,
        summary: shots.length + ' Shots, bester: Mahlgrad ' + fixed(best.grind, 2) + ', ' + num(best.doseIn, 1) + '→' + num(best.yieldOut, 1) + ' g, ' + num(best.timeS, 1) + ' s, ' + (best.rating ? num(best.rating, 1) + '/10' : 'unbewertet') });
      put('Beans', { id: s.beanId, referenceShotId: best.id, nextGrind: null });
      go('#/bean/' + s.beanId); toast('Referenzrezept gespeichert');
    },
    sessGoal: function (d) { put('Sessions', { id: d.id, goal: d.v }); st.scrollTop = false; render(); },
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
      saveSettings(); toast('Equipment gespeichert'); render();
    },
    addMachine: function () {
      var m = put('Equipment', { id: uid('eq'), type: 'machine', name: 'Neue Maschine', grindStep: null, firstDropS: null, notes: '', active: true, createdAt: new Date().toISOString() });
      settings.machineId = m.id; saveSettings(); st.scrollTop = false; render();
    },
    addGrinder: function () {
      var g = put('Equipment', { id: uid('eq'), type: 'grinder', name: 'Neue Mühle', grindStep: 0.05, notes: '', active: true, createdAt: new Date().toISOString() });
      settings.grinderId = g.id; saveSettings(); st.scrollTop = false; render();
    },
    exportJson: function () {
      download('espresso-dialin-' + today() + '.json', JSON.stringify({ format: 'espresso-dialin', version: 1, exportedAt: new Date().toISOString(), tables: db }, null, 1), 'application/json');
    },
    exportCsv: function () {
      var cols = ['createdAt', 'bean', 'roaster', 'doseIn', 'grind', 'timeS', 'yieldOut', 'ratio', 'tempC', 'drink', 'milkMl', 'rating', 'balance', 'body', 'sweetness', 'flavors', 'notes'];
      var lines = [cols.join(';')];
      all('Shots').sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; }).forEach(function (s) {
        var b = get('Beans', s.beanId) || {}; var r = L.ratioOf(s);
        var o = Object.assign({}, s, { bean: b.name, roaster: b.roaster, ratio: r ? r.toFixed(2) : '' });
        lines.push(cols.map(function (c) { var v = o[c]; v = v == null ? '' : String(v); if (isNum(o[c])) v = v.replace('.', ','); return /[;"\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(';'));
      });
      download('espresso-shots-' + today() + '.csv', '\ufeff' + lines.join('\n'), 'text/csv');
    }
  };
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
    if (!row.name) return toast('Name fehlt', true);
    if (row.isDailyDriver) all('Beans').forEach(function (b) { if (b.id !== row.id && b.isDailyDriver) put('Beans', { id: b.id, isDailyDriver: false }, { noSync: true }); });
    if (!id) {
      Object.assign(row, { referenceShotId: '', nextGrind: null, createdAt: new Date().toISOString() });
      put('Beans', row);
      if (f.roastDate.value || f.weightG.value) put('Bags', { id: uid('bag'), beanId: row.id, roastDate: f.roastDate.value, openedDate: today(), weightG: parseNum(f.weightG.value), priceEur: null, status: 'offen', notes: '', createdAt: new Date().toISOString() });
    } else put('Beans', row);
    toast('Bohne gespeichert'); go('#/bean/' + row.id);
  }

  function saveShot(f) {
    stopStopwatch();
    var beanId = f.beanId.value;
    var bagId = f.bagId ? f.bagId.value : '';
    var bag = get('Bags', bagId);
    var rating = parseNum(f.rating.value);
    var shot = {
      id: uid('shot'), beanId: beanId, bagId: bagId, sessionId: st.form.sessionId, grinderId: settings.grinderId || '', machineId: (machine() || {}).id || '', firstDropS: firstDrop(),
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
      Object.assign(shot, { id: old.id, createdAt: dt && !isNaN(dt) ? dt.toISOString() : old.createdAt, grinderId: old.grinderId, machineId: old.machineId, firstDropS: old.firstDropS,
        source: old.source, roastAgeDays: bag ? daysSince(bag.roastDate) : old.roastAgeDays, sessionId: old.sessionId });
      if (!settings.showTemp) shot.tempC = old.tempC;
      put('Shots', shot);
      if (old.beanId !== beanId) { var ob = get('Beans', old.beanId); if (ob && ob.referenceShotId === old.id) put('Beans', { id: ob.id, referenceShotId: '' }); }
      var eb = get('Beans', beanId);
      if (f.makeRef.checked && eb.referenceShotId !== shot.id) put('Beans', { id: beanId, referenceShotId: shot.id });
      else if (!f.makeRef.checked && eb.referenceShotId === shot.id) put('Beans', { id: beanId, referenceShotId: '' });
      toast('Shot aktualisiert');
      return go(shot.sessionId && get('Sessions', shot.sessionId) ? '#/session/' + shot.sessionId : '#/bean/' + beanId);
    }
    put('Shots', shot);
    var b = get('Beans', beanId);
    var upd = { id: beanId, nextGrind: null, nextDoseIn: null, nextYieldOut: null };
    if (f.makeRef.checked || !b.referenceShotId || !get('Shots', b.referenceShotId)) upd.referenceShotId = shot.id;
    put('Beans', upd);
    toast('Shot gespeichert');
    go(st.form.sessionId ? '#/session/' + st.form.sessionId : (st.route && st.route.name === 'brew' ? '#/' : '#/bean/' + beanId));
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
        toast(n + ' Einträge importiert'); go('#/beans');
      } catch (e) { toast('Import fehlgeschlagen: ' + e.message, true); }
    };
    reader.readAsText(file);
  }

  /* ---------------- Events ---------------- */
  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]'); if (!el) return;
    // Buttons innerhalb einer klickbaren Karte sollen die Karte nicht öffnen
    if (el.tagName !== 'BUTTON' && e.target.closest('[data-stop]') && !e.target.closest('button')) return;
    e.preventDefault(); e.stopPropagation();
    var fn = actions[el.getAttribute('data-action')]; if (fn) fn(el.dataset, el);
  });
  document.addEventListener('input', function (e) {
    var k = e.target.getAttribute('data-input'); if (!k) return;
    if (k === 'listQuery') { st.listQuery = e.target.value; var pos = e.target.selectionStart; st.scrollTop = false; render(); var q = $('#q'); q.focus(); try { q.setSelectionRange(pos, pos); } catch (x) {} }
    if (k === 'ratio') updateRatio();
    if (k === 'balance') { st.form.balance = Number(e.target.value); e.target.classList.add('set'); $('#bal-out').textContent = balanceText(st.form.balance); return; }
    if (k === 'rating') { var v = parseNum(e.target.value); var o = $('#rating-out'); o.textContent = v > 0 ? num(v, 1) + ' / 10' : '— / 10'; }
  });
  document.addEventListener('change', function (e) {
    var k = e.target.getAttribute('data-change'); if (!k) return;
    if (k === 'shotsBean') { go('#/shots' + (e.target.value ? '?bean=' + e.target.value : '')); return; }
    if (k === 'listSort') { st.listSort = e.target.value; render(); }
    if (k === 'shotBean') go('#/shot?bean=' + e.target.value);
    if (k === 'showTemp') { settings.showTemp = e.target.checked; saveSettings(); }
    if (k === 'finer') { settings.smallerIsFiner = e.target.checked; saveSettings(); }
    if (k === 'importFile') importFile(e.target);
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

  /* ---------------- Start ---------------- */
  load();
  render();
  setStatus(configured() ? (outbox.length ? 'pending' : 'ok') : 'local');
  syncNow();
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(function () {});
  window.__edi = { get db() { return db; }, get outbox() { return outbox; }, settings: function () { return settings; } };
})();
