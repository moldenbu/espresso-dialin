/* Espresso Dial-In – reine Logik ohne DOM (Migration, Abgleich, Dial-In-Regeln).
   Läuft im Browser als globales `Logic` und in Node für Tests. */
(function (root) {
  'use strict';

  var TABLES = ['Equipment', 'Beans', 'Bags', 'Sessions', 'Shots', 'Vorschlaege'];
  var NUMERIC = ['grindStep', 'roastLevel', 'weightG', 'priceEur', 'doseIn', 'grind', 'timeS',
    'yieldOut', 'tempC', 'milkMl', 'rating', 'balance', 'body', 'sweetness', 'roastAgeDays',
    'updatedAt', 'nextGrind', 'nextDoseIn', 'nextYieldOut', 'firstDropS', 'shipEur', 'freeFromEur'];
  // Spalten, die das Script weglässt, solange sie im Sheet leer sind (LATE_COLUMNS in backend/Code.gs, ohne Bild und Suche)
  var LATE = ['firstDropS', 'machineId', 'inUse'];
  var BOOL = ['active', 'decaf', 'isDailyDriver', 'archived', 'inUse', 'experiment', 'deleted'];

  // Zielkorridor für die Bezugszeit
  var TARGET = { tMin: 25, tMax: 32, tMid: 28.5 };
  // Erlaubte Bohnenmenge. secPerG ist eine Annahme für den ersten Versuch, danach zählen die gemessenen Zeiten.
  var DOSE = { min: 17.5, max: 18.5, secPerG: 8 };

  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  function median(arr) {
    if (!arr.length) return null;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function mean(a) { return a.reduce(function (s, x) { return s + x; }, 0) / a.length; }
  function vari(a) { var m = mean(a); return a.length < 2 ? 0 : a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / (a.length - 1); }
  /** Unterschied zweier Gruppen: d = Abstand, e = Unsicherheit (zwei Standardfehler), sure = Null liegt außerhalb. */
  function diff(yes, no) {
    var m = mean(yes), o = mean(no), e = 2 * Math.max(.2, Math.sqrt(vari(yes) / yes.length + vari(no) / no.length));
    return { d: m - o, e: e, m: m, o: o, sure: Math.abs(m - o) > e };
  }
  /** Wie wahrscheinlich sind a von n gegen b von m Treffer (oder mehr) durch Zufall? Exakter Test nach Fisher, einseitig. */
  function fisher(a, n, b, m) {
    var lf = [0]; for (var i = 1; i <= n + m; i++) lf[i] = lf[i - 1] + Math.log(i);
    var ch = function (x, y) { return lf[x] - lf[y] - lf[x - y]; }, k = a + b, p = 0;
    for (var j = a; j <= Math.min(n, k); j++) if (k - j <= m) p += Math.exp(ch(n, j) + ch(m, k - j) - ch(n + m, k));
    return p;
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function isBlank(v) { return v === null || v === undefined || v === false || String(v) === ''; }
  function de(n) { return String(round(n, 1)).replace('.', ','); }

  /** Server-Zeile in saubere Typen bringen ('' → null, Zahlen, Booleans). */
  function normalizeRow(row) {
    var o = {};
    Object.keys(row).forEach(function (k) {
      var v = row[k];
      if (NUMERIC.indexOf(k) !== -1) {
        v = (v === '' || v === null || v === undefined) ? null : Number(v);
        if (v !== null && !isFinite(v)) v = null;
      } else if (BOOL.indexOf(k) !== -1) {
        v = v === true || v === 'TRUE' || v === 'true';
      } else if (v === null || v === undefined) {
        v = '';
      } else {
        v = String(v);
      }
      o[k] = v;
    });
    return o;
  }

  /**
   * Serverdaten mit lokalem Stand zusammenführen.
   * - Zeilen mit offener lokaler Änderung bleiben lokal.
   * - Sonst gewinnt der neuere Stand (updatedAt).
   * - Lokale Zeilen, die dem Server fehlen, werden zurückgegeben, damit sie erneut gesendet werden.
   */
  function mergeServer(localDb, serverData, pending) {
    var requeue = [];
    var out = {};
    TABLES.forEach(function (t) {
      var local = localDb[t] || [];
      var server = (serverData && serverData[t]) || [];
      var pend = pending[t] || {};
      var map = {};
      local.forEach(function (r) { map[r.id] = r; });
      var seen = {};
      server.forEach(function (raw) {
        var r = normalizeRow(raw);
        if (!r.id) return;
        seen[r.id] = true;
        if (pend[r.id]) return;
        var l = map[r.id];
        // Felder, die der Server (noch) nicht kennt, bleiben erhalten
        if (!l || (r.updatedAt || 0) >= (l.updatedAt || 0)) {
          map[r.id] = l ? Object.assign({}, l, r) : r;
          // Gleicher Stand, aber Server-Feld leer (z. B. gerade neu angelegte Spalte): lokalen Wert behalten und nachsenden
          if (l && r.updatedAt === l.updatedAt) {
            var lost = Object.keys(r).concat(LATE.filter(function (k) { return !(k in r); }))
              .filter(function (k) { return isBlank(r[k]) && !isBlank(l[k]); });
            if (lost.length) {
              lost.forEach(function (k) { map[r.id][k] = l[k]; });
              requeue.push({ table: t, row: map[r.id] });
            }
          }
        }
        else requeue.push({ table: t, row: l }); // lokal neuer, aber nicht gesendet → nachsenden
      });
      Object.keys(map).forEach(function (id) {
        if (!seen[id] && !pend[id]) requeue.push({ table: t, row: map[id] });
      });
      out[t] = Object.keys(map).map(function (id) { return map[id]; });
    });
    return { db: out, requeue: requeue };
  }

  /**
   * Geschätzter Rest der Packungen, die gerade in Gebrauch sind: Gramm und Shots.
   * null, wenn keine offene Packung in Gebrauch ist. Gleich gerechnet wie tipStock_ in backend/Code.gs.
   */
  function stock(db, now) {
    var live = {}, day = 86400000, grams = 0, found = false;
    db.Beans.forEach(function (b) { if (!b.deleted && !b.archived) live[b.id] = true; });
    var shots = db.Shots.filter(function (s) { return !s.deleted; });
    db.Bags.forEach(function (g) {
      if (g.deleted || g.status === 'leer' || !live[g.beanId]) return;
      var used = 0, last = 0, made = new Date(g.createdAt).getTime() || 0;
      shots.forEach(function (s) {
        var t = new Date(s.createdAt).getTime() || 0;
        if (s.beanId !== g.beanId || (s.bagId ? s.bagId !== g.id : t < made)) return;
        used += s.doseIn || 0; last = Math.max(last, t);
      });
      if (last ? now - last > 14 * day : now - made > 30 * day) return;
      found = true; grams += Math.max(0, (g.weightG || 250) - used);
    });
    if (!found) return null;
    var doses = shots.filter(function (s) { return s.doseIn > 0; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; })
      .slice(0, 10).map(function (s) { return s.doseIn; }).sort(function (a, b) { return a - b; });
    return { grams: Math.round(grams), shots: Math.floor(grams / (doses.length ? doses[Math.floor(doses.length / 2)] : 18)) };
  }

  /* ---------------- Dubletten beim Anlegen erkennen ---------------- */
  /* Verglichen wird der Kern des Namens: ohne Rösterei, ohne Füllwörter („Espresso“, „Kaffee“), Tippfehler sind erlaubt. */

  // Sagen nichts über die Sorte aus
  var FILLER = words('espresso espressi espressobohnen caffe cafe kaffee coffee kaffeebohnen bohne bohnen bean beans ganze whole bio organic biologisch ' +
    'rosterei kaffeerosterei roaster roasters roastery roasting torrefazione mischung blend der die das the il la di e und and gmbh co');
  // Unterscheiden zwei Sorten derselben Rösterei: „House“ und „House Crema“ sind nicht dasselbe
  var VARIANT = words('crema forte classico classic intenso gran grande bar robusta arabica dark light hell dunkel mild strong extra doppio filter lungo');
  // Herkunft allein macht noch keine gleiche Sorte
  var ORIGIN = words('brasil brasilien brazil athiopien ethiopia kolumbien colombia honduras guatemala peru indien india mexiko mexico costa rica nicaragua uganda kenia kenya ruanda rwanda burundi tansania tanzania sumatra indonesien salvador bolivien panama');
  var DECAF = /^(decaf|decaff|entkoffeiniert\w*|koffeinfrei\w*|decaffeinated)$/;

  function words(s) { var o = {}; s.split(' ').forEach(function (w) { o[w] = true; }); return o; }
  function tokens(s) {
    return String(s || '').toLowerCase().replace(/ß/g, 'ss').replace(/[äöü]/g, function (c) { return { 'ä': 'a', 'ö': 'o', 'ü': 'u' }[c]; })
      .normalize('NFD').replace(/[\u0300-\u036f'’`´]/g, '').replace(/ae/g, 'a').replace(/oe/g, 'o').replace(/ue/g, 'u')
      .replace(/\(\d+\)/g, ' ').split(/[^a-z0-9]+/).filter(Boolean);
  }
  function editDistance(a, b) {
    var prev = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      var cur = [i];
      for (j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[b.length];
  }
  /** Gleiches Wort trotz Tippfehler. Kurze Wörter und Ziffern müssen genau stimmen. */
  function alike(a, b) {
    if (a === b) return true;
    if (a.replace(/\D/g, '') !== b.replace(/\D/g, '')) return false;
    var n = Math.min(a.length, b.length);
    return n >= 5 && editDistance(a, b) <= (n >= 9 ? 2 : 1);
  }
  function brandWords(roaster) { return tokens(String(roaster || '').replace(/\(.*?\)/g, ' ')).filter(function (w) { return !FILLER[w]; }); }
  /** Name ohne Rösterei. Auch „Schwarz Mond“ = „Schwarzmond“ und „Speicherstadtkaffee“ = „Speicherstadt“. */
  function splitName(name, brand) {
    var t = tokens(name), rest = [], hit = false, i;
    var is = function (w) { return brand.some(function (b) { return VARIANT[w] ? w === b : w + 's' === b || alike(w, b) || alike(w.replace(/(kaffee|coffee|caffe)$/, ''), b); }) || (brand.length > 1 && alike(w, brand.join(''))); };
    for (i = 0; i < t.length; i++) {
      if (is(t[i])) { hit = true; continue; }
      if (t[i + 1] && is(t[i] + t[i + 1])) { hit = true; i++; continue; }
      rest.push(t[i]);
    }
    rest = rest.map(function (w) { return w.replace(/^(.{3,})(espresso|kaffee|coffee)$/, '$1'); });
    return { hit: hit, decaf: rest.some(function (w) { return DECAF.test(w); }), core: rest.filter(function (w) { return !FILLER[w] && !DECAF.test(w); }) };
  }
  function shopUrl(u) {
    var m = /^https?:\/\/(?:www\.)?([^?#]+)/i.exec(u || '');
    return m && /\/products?\//.test(m[1]) ? m[1].toLowerCase().replace(/\/(de|en)(-[a-z]{2})?\//, '/').replace(/\/$/, '') : '';
  }
  /** Was von `big` übrig bleibt, wenn `small` darin steckt („Startupper“ in „Start upper Brazil“), sonst null. */
  function restOf(small, big) {
    var whole = small.join(''), i, k;
    for (i = 0; i < big.length; i++) for (k = i + 1; k <= big.length; k++) if (alike(big.slice(i, k).join(''), whole)) return big.slice(0, i).concat(big.slice(k));
    var extra = big.filter(function (w) { return !small.some(function (x) { return alike(w, x); }); });
    return big.length - extra.length >= small.length ? extra : null;
  }
  /** 'same' = dieselbe Sorte, 'similar' = könnte dieselbe sein, '' = andere Sorte */
  function sameBean(a, b) {
    var url = shopUrl(a.infoSource);
    if (url && url === shopUrl(b.infoSource)) return 'same';
    var ba = brandWords(a.roaster), bb = brandWords(b.roaster), sellers = tokens((/\((.*?)\)/.exec(b.roaster || '') || [])[1]), brand = ba.concat(bb);
    var na = splitName(a.name, brand), nb = splitName(b.name, brand);
    // Rösterei: beide bekannt und verschieden → andere Sorte
    var shared = ba.some(function (x) { return bb.some(function (y) { return alike(x, y); }); }) || (ba.length && bb.length && alike(ba.join(''), bb.join(''))) ||
      (ba.length && ba.every(function (x) { return sellers.indexOf(x) >= 0; })) || // „Schwarzmond (roastmarket)“, eingetippt als „roastmarket“
      (bb.length && splitName(a.name, bb).hit) || (ba.length && splitName(b.name, ba).hit);
    if (!shared && ba.length && bb.length) return '';
    var ca = na.core, cb = nb.core, ja = ca.join(''), jb = cb.join('');
    if (!shared && (!ja || !jb || ca.every(function (w) { return VARIANT[w] || ORIGIN[w]; }))) return '';
    var level = '';
    if (!ja && !jb) level = 'same'; // Name besteht nur aus der Rösterei
    else if (ja && jb && (alike(ja, jb) || alike(ca.slice().sort().join(''), cb.slice().sort().join('')))) level = 'same';
    else if (shared && ja && jb) {
      // Der eine Name steckt im anderen, und das Übrige ist kein Unterscheidungswort
      var small = ca.length <= cb.length ? ca : cb, big = small === ca ? cb : ca;
      var extra = restOf(small, big);
      if (extra && small.some(function (w) { return !VARIANT[w] && !ORIGIN[w] && w.length > 2; }) &&
        !extra.some(function (w) { return VARIANT[w] || /\d/.test(w); })) level = 'similar';
    }
    if (level === 'same' && !!(a.decaf || na.decaf) !== !!(b.decaf || nb.decaf)) level = 'similar';
    return level;
  }
  /** Beste schon vorhandene Sorte zu einer neuen, oder null. `skip` = Ids, die Michael als andere Sorte bestätigt hat. */
  function findTwin(bean, beans, skip) {
    if (!tokens(bean.name).length) return null;
    var best = null;
    beans.forEach(function (b) {
      if (b.deleted || b.id === bean.id || (skip && skip[b.id])) return;
      var level = sameBean(bean, b);
      if (level && (!best || (level === 'same' && best.level !== 'same'))) best = { bean: b, level: level };
    });
    return best;
  }

  /* ---------------- Migration aus der alten App ---------------- */

  function legacyToRows(legacy, opts) {
    opts = opts || {};
    var grinderId = opts.grinderId || 'eq_grinder1';
    var nowMs = opts.now || Date.now();
    var rows = { Beans: [], Bags: [], Shots: [] };
    legacy.forEach(function (b, idx) {
      if (!b || !b.name) return;
      var beanId = 'legacy_' + b.id;
      // Die Start-Bohnen der alten App hatten künstliche Zeitstempel (1000, 2000, …)
      var realTs = Number(b.updatedAt) > 1e12 ? Number(b.updatedAt) : null;
      var curTs = realTs || (nowMs - (legacy.length - idx) * 1000);
      var bagId = '';
      if (b.roastDate) {
        bagId = 'legacy_bag_' + b.id;
        rows.Bags.push({ id: bagId, beanId: beanId, roastDate: b.roastDate, openedDate: '', weightG: null,
          priceEur: null, status: 'offen', notes: '', createdAt: new Date(curTs).toISOString(),
          updatedAt: nowMs, deleted: false });
      }
      var curShotId = 'legacy_' + b.id + '_cur';
      var mkShot = function (src, id, ts, source) {
        var notes = src.notes || '';
        return {
          id: id, beanId: beanId, bagId: bagId, sessionId: '', grinderId: grinderId,
          createdAt: new Date(ts).toISOString(),
          doseIn: isNum(Number(src.doseIn)) && Number(src.doseIn) > 0 ? Number(src.doseIn) : null,
          grind: isNum(Number(src.grind)) ? Number(src.grind) : null,
          timeS: Number(src.timer) > 0 ? Number(src.timer) : null,
          yieldOut: Number(src.yieldOut) > 0 ? Number(src.yieldOut) : null,
          // 93 °C war nur der Standardwert, die Temperatur wurde nie genutzt
          tempC: Number(src.temp) > 0 && Number(src.temp) !== 93 ? Number(src.temp) : null,
          drink: /milch/i.test(notes) ? 'milk' : '',
          milkMl: (function () { var m = /(\d+)\s*ml/i.exec(notes); return m ? Number(m[1]) : null; })(),
          rating: Number(src.taste) > 0 ? Number(src.taste) : null,
          balance: /sauer|essig/i.test(notes) ? -1 : (/bitter/i.test(notes) ? 1 : null),
          body: null, sweetness: null,
          flavors: /schoko/i.test(notes) ? 'Schokolade' : '',
          notes: notes, roastAgeDays: null, source: source, updatedAt: nowMs, deleted: false
        };
      };
      (b.history || []).forEach(function (h, i) {
        var ts = Number(h.timestamp) > 1e12 ? Number(h.timestamp) : curTs - (i + 1) * 60000;
        rows.Shots.push(mkShot(h, 'legacy_' + b.id + '_h' + (h.timestamp || i), ts, 'import-historie'));
      });
      rows.Shots.push(mkShot(b, curShotId, curTs, 'import'));
      rows.Beans.push({
        id: beanId, roaster: '', name: String(b.name).trim(), origin: '', process: '', roastLevel: null,
        composition: '', decaf: /decaf|entkoff/i.test(b.name), roasterNotes: '', notes: '',
        isDailyDriver: !!b.isDailyDriver, referenceShotId: curShotId, nextGrind: null, archived: false,
        createdAt: new Date(curTs).toISOString(), updatedAt: nowMs, deleted: false
      });
    });
    return rows;
  }

  /* ---------------- Dial-In-Regeln ---------------- */

  /**
   * Gelernte Mühlen-Kennzahl: wie viele Sekunden ändert ein Mahlgrad-Schritt die Bezugszeit?
   * Aus aufeinanderfolgenden Shots derselben Bohne mit gleicher Dosis und kleiner Mahlgradänderung.
   * Ergebnis: Sekunden pro Schritt in Richtung „feiner“ (positiv) oder null bei zu wenig Daten.
   */
  function secondsPerStep(shots, grinderId, step, smallerIsFiner) {
    var byBean = {};
    shots.forEach(function (s) {
      if (s.deleted || s.grinderId !== grinderId || !isNum(s.timeS) || !isNum(s.grind)) return;
      (byBean[s.beanId] = byBean[s.beanId] || []).push(s);
    });
    var vals = [];
    Object.keys(byBean).forEach(function (k) {
      var list = byBean[k].sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; });
      for (var i = 1; i < list.length; i++) {
        var a = list[i - 1], b = list[i];
        var dg = b.grind - a.grind;
        if (Math.abs(dg) < 1e-6 || Math.abs(dg) > step * 6) continue;
        if (isNum(a.doseIn) && isNum(b.doseIn) && Math.abs(a.doseIn - b.doseIn) > 0.15) continue;
        var stepsFiner = (smallerIsFiner ? -dg : dg) / step;
        // Erster Tropfen je Shot kann abweichen: Fließzeiten vergleichen, wenn er bei beiden bekannt ist
        var drop = isNum(a.firstDropS) && isNum(b.firstDropS) ? b.firstDropS - a.firstDropS : 0;
        vals.push((b.timeS - a.timeS - drop) / stepsFiner);
      }
    });
    if (vals.length < 3) return null;
    var m = median(vals);
    return m > 0.2 ? round(m, 1) : null;
  }

  function ratioOf(s) { return isNum(s.doseIn) && isNum(s.yieldOut) && s.doseIn > 0 ? s.yieldOut / s.doseIn : null; }

  /**
   * Zweiter Hebel: Bohnenmenge. Greift nur, wenn der Mahlgrad allein nicht reicht, also der Nachbar-Mahlgrad
   * schon auf der anderen Seite des Ziels lag. Mehr Bohnen = langsamer, weniger = schneller.
   * cur und hist: { g, d, f } (Mahlgrad, Bohnen, Fließzeit), hist vom ältesten zum neuesten.
   * Ergebnis: { grind, dose, kind, why } oder null, dann gilt die normale Mahlgrad-Regel.
   */
  function doseLever(cur, hist, step, finerDir) {
    var T = TARGET, fast = cur.f < T.tMin, dir = fast ? 1 : -1;
    var side = function (f) { return f < T.tMin ? 1 : f > T.tMax ? -1 : 0; }; // 1 = zu schnell, -1 = zu langsam
    var z = function (n) { return String(round(n, 2)).replace('.', ','); };
    var at = function (g) { return hist.filter(function (h) { return Math.abs(h.g - g) < step / 2; }); };
    var word = function (d) { return d > 0 ? 'zu schnell' : 'zu langsam'; };

    // Gleicher Mahlgrad, andere Menge lag auf der anderen Seite: die Menge dazwischen nehmen
    var other = at(cur.g).filter(function (h) { return side(h.f) === -dir && (h.d - cur.d) * dir > 0.05; })
      .sort(function (a, b) { return Math.abs(a.d - cur.d) - Math.abs(b.d - cur.d); })[0];
    if (other) {
      var gap = Math.round(Math.abs(other.d - cur.d) * 10);
      var part = (T.tMid - cur.f) / (other.f - cur.f) * gap;
      var off = gap > 1 ? clamp(Math.round(part), 1, gap - 1) : Math.round(part);
      return { grind: cur.g, dose: clamp(round(cur.d + dir * off / 10, 1), DOSE.min, DOSE.max), kind: 'dose',
        why: 'Bei Mahlgrad ' + z(cur.g) + ' lief es mit ' + z(cur.d) + ' g ' + word(dir) + ' und mit ' + z(other.d) + ' g ' + word(-dir) + '.' };
    }

    var g1 = round(cur.g + finerDir * dir * step, 2), n = at(g1).pop();
    if (!n) return null;
    if (side(n.f) === 0) return { grind: g1, dose: clamp(n.d, DOSE.min, DOSE.max), kind: 'known', why: 'Bei Mahlgrad ' + z(g1) + ' lag die Zeit schon im Zielbereich.' };
    // Lag der Nachbar nur wegen seiner anderen Menge daneben? Dann reicht der Mahlgrad.
    if (side(n.f) === dir || side(n.f + (cur.d - n.d) * DOSE.secPerG) !== -dir) return null;

    // Beide Nachbarn liegen daneben. Vom näheren aus die Menge ändern, solange dort noch Spielraum ist.
    var base = function (list, d) { return list.filter(function (h) { return side(h.f) === d; }).sort(function (a, b) { return (b.d - a.d) * d; })[0]; };
    var near = function (o) { return Math.abs(o.f - T.tMid); };
    var opts = [{ s: base([cur].concat(at(cur.g).reverse()), dir), d: dir }, { s: base(at(g1).reverse(), -dir), d: -dir }]
      .sort(function (a, b) { return near(a.s) - near(b.s); });
    var why = 'Bei Mahlgrad ' + z(cur.g) + ' lief es ' + word(dir) + ', bei ' + z(g1) + ' ' + word(-dir) + '.';
    for (var i = 0; i < opts.length; i++) {
      var o = opts[i], room = o.d > 0 ? DOSE.max - o.s.d : o.s.d - DOSE.min;
      if (room < 0.05) continue;
      var dose = clamp(round(o.s.d + o.d * clamp(near(o.s) / DOSE.secPerG, 0.2, 0.5), 1), DOSE.min, DOSE.max);
      return { grind: o.s.g, dose: dose, kind: 'dose', why: why + ' Dazwischen hilft die Bohnenmenge: ' + (o.d > 0 ? 'mehr Bohnen bremsen den Fluss.' : 'mit weniger Bohnen läuft es schneller.') };
    }
    var best = opts[0].s;
    return { grind: best.g, dose: clamp(best.d, DOSE.min, DOSE.max), kind: 'end', why: why + ' Auch die Bohnenmenge ist ausgereizt. So warst du dem Ziel am nächsten.' };
  }

  /**
   * Nächster Shot aus dem letzten Shot ableiten. Ändert bewusst nur eine Hauptgröße.
   * opts: { step, smallerIsFiner, secPerStep, useTemp }
   */
  function suggestNext(shot, opts) {
    opts = opts || {};
    var step = opts.step || 0.05;
    var finerDir = opts.smallerIsFiner === false ? 1 : -1;
    var sps = opts.secPerStep || null;
    // Zielzeit gilt ab dem ersten Tropfen: Vorlauf der Maschine abziehen
    var pre = isNum(shot.firstDropS) ? shot.firstDropS : (isNum(opts.firstDropS) ? opts.firstDropS : 0);
    var t = isNum(shot.timeS) ? Math.max(0, round(shot.timeS - pre, 1)) : null;
    var tl = function (x) { return pre ? 'Fluss ' + de(x) + ' s, gesamt ' + de(round(x + pre, 1)) + ' s' : de(x) + ' s'; };
    var b = isNum(shot.balance) ? shot.balance : null;
    var ratio = ratioOf(shot);
    var reasons = [];
    var grindSteps = 0, yieldDelta = 0, doseDelta = 0, tempDelta = 0, done = false;

    function stepsFor(dt) {
      if (sps) return clamp(Math.round(Math.abs(dt) / sps), 1, 2);
      return clamp(Math.round(Math.abs(dt) / 4), 1, 2); // Annahme ca. 4 s pro Schritt
    }
    var fast = t !== null && t < TARGET.tMin;
    var slow = t !== null && t > TARGET.tMax;

    var dMin = isNum(opts.doseMin) ? opts.doseMin : DOSE.min, dMax = isNum(opts.doseMax) ? opts.doseMax : DOSE.max;
    var dose = isNum(shot.doseIn) ? shot.doseIn : null;
    var taste = b === null ? '' : b <= -2 ? 'Deutlich sauer' : b < 0 ? 'Sauer' : b >= 2 ? 'Deutlich bitter' : b > 0 ? 'Bitter' : 'Ausgewogen';
    // Mahlgrad ist der Haupthebel. Ertrag bleibt, Dosis nur im erlaubten Bereich.
    if (fast) {
      grindSteps = stepsFor(TARGET.tMid - t);
      reasons.push((taste ? taste + ' und zu schnell' : 'Zu schnell') + ' (' + tl(t) + '): ' + grindSteps + ' Schritt' + (grindSteps > 1 ? 'e' : '') + ' feiner.');
      if (b !== null && b > 0) reasons.push('Bitter trotz kurzer Zeit kann auf Channeling hindeuten: Puck gleichmäßig verteilen und tampen.');
    } else if (slow) {
      grindSteps = -stepsFor(t - TARGET.tMid);
      reasons.push((taste ? taste + ' und zu langsam' : 'Zu langsam') + ' (' + tl(t) + '): ' + (-grindSteps) + ' Schritt' + (grindSteps < -1 ? 'e' : '') + ' gröber.');
      if (b !== null && b < 0) reasons.push('Sauer trotz langer Zeit ist oft ungleichmäßige Extraktion. Erst die Zeit ins Ziel bringen, dann den Geschmack neu bewerten.');
    } else if (b !== null && b < 0) {
      grindSteps = 1; reasons.push(taste + ' bei passender Zeit (' + tl(t) + '): einen Schritt feiner für mehr Extraktion.');
    } else if (b !== null && b > 0) {
      grindSteps = -1; reasons.push(taste + ' bei passender Zeit (' + tl(t) + '): einen Schritt gröber.');
    } else if (b === 0) {
      if ((shot.rating || 0) >= 8) {
        done = true;
        reasons.push('Ausgewogen und gut bewertet. Das kann dein Referenzrezept werden.');
      } else if (isNum(shot.body) && shot.body <= 2 && dose !== null && dose < dMax) {
        doseDelta = Math.min(0.5, dMax - dose); reasons.push('Ausgewogen, aber dünn: +' + de(doseDelta) + ' g Bohnen für mehr Körper (max. ' + de(dMax) + ' g).');
      } else {
        grindSteps = 1; reasons.push('Zeit und Geschmack passen. Für mehr Süße einen Schritt feiner probieren, sonst als Referenz speichern.');
      }
    } else if (t !== null) {
      reasons.push('Zeit passt (' + tl(t) + '). Gib an, ob es sauer oder bitter schmeckt, dann kann ich gezielt nachjustieren.');
    } else {
      reasons.push('Keine Zeit erfasst. Stoppe den nächsten Shot, dann kann ich den Mahlgrad empfehlen.');
    }
    var hist = (opts.history || []).filter(function (h) { return h !== shot && isNum(h.grind) && isNum(h.timeS); });
    var flowOf = function (h) { return h.timeS - (isNum(h.firstDropS) ? h.firstDropS : (isNum(opts.firstDropS) ? opts.firstDropS : 0)); };
    var lever = null;
    if ((fast || slow) && dose !== null && isNum(shot.grind)) {
      lever = doseLever({ g: shot.grind, d: dose, f: t }, hist.filter(function (h) { return isNum(h.doseIn); })
        .map(function (h) { return { g: h.grind, d: h.doseIn, f: flowOf(h) }; }), step, finerDir);
    }
    if (lever) {
      grindSteps = Math.round((lever.grind - shot.grind) / (finerDir * step));
      doseDelta = round(lever.dose - dose, 1);
      reasons = [lever.why].concat(reasons.slice(1));
    } else if (dose !== null && (dose < dMin || dose > dMax)) { doseDelta = (dose < dMin ? dMin : dMax) - dose; reasons.push('Bohnenmenge auf ' + de(dose + doseDelta) + ' g gesetzt (erlaubt ' + de(dMin) + '–' + de(dMax) + ' g).'); }

    // Dial-In-Verlauf berücksichtigen: nicht zu einem Mahlgrad zurück, der schon zu langsam/zu schnell war
    if (!lever && grindSteps && isNum(shot.grind) && hist.length) {
      var fineness = function (g) { return finerDir * g; }; // größer = feiner
      var prop = shot.grind + finerDir * grindSteps * step;
      var slowG = hist.filter(function (h) { return flowOf(h) > TARGET.tMax; }).map(function (h) { return h.grind; });
      var fastG = hist.filter(function (h) { return flowOf(h) < TARGET.tMin; }).map(function (h) { return h.grind; });
      if (grindSteps < 0 && slowG.length) {
        var coarsestSlow = slowG.sort(function (a, c) { return fineness(a) - fineness(c); })[0];
        if (fineness(prop) >= fineness(coarsestSlow)) { prop = coarsestSlow - finerDir * step; reasons.push('Bei ' + String(round(coarsestSlow, 2)).replace('.', ',') + ' lief es schon zu langsam, deshalb gleich auf ' + String(round(prop, 2)).replace('.', ',') + '.'); }
      }
      if (grindSteps > 0 && fastG.length) {
        var finestFast = fastG.sort(function (a, c) { return fineness(c) - fineness(a); })[0];
        if (fineness(prop) <= fineness(finestFast)) { prop = finestFast + finerDir * step; reasons.push('Bei ' + String(round(finestFast, 2)).replace('.', ',') + ' lief es schon zu schnell, deshalb gleich auf ' + String(round(prop, 2)).replace('.', ',') + '.'); }
      }
      // Schon ein zu schneller und ein zu langsamer Mahlgrad bekannt: Ziel liegt dazwischen
      var known = hist.concat([shot]).filter(function (h) { return isNum(h.grind) && isNum(h.timeS); });
      var pick = function (test, dir) { return known.filter(function (h) { return test(flowOf(h)); }).sort(function (a, c) { return dir * (fineness(a.grind) - fineness(c.grind)); })[0]; };
      var tooFast = pick(function (f) { return f < TARGET.tMin; }, -1), tooSlow = pick(function (f) { return f > TARGET.tMax; }, 1);
      if ((fast || slow) && tooFast && tooSlow && fineness(tooFast.grind) < fineness(tooSlow.grind)) {
        var gap = Math.round(Math.abs(tooSlow.grind - tooFast.grind) / step);
        var part = (TARGET.tMid - flowOf(tooFast)) / (flowOf(tooSlow) - flowOf(tooFast)) * gap;
        var off = gap > 1 ? clamp(Math.round(part), 1, gap - 1) : Math.round(part);
        prop = tooFast.grind + finerDir * off * step;
        var gz = function (g) { return String(round(g, 2)).replace('.', ','); };
        reasons.push('Bei ' + gz(tooFast.grind) + ' lief es zu schnell, bei ' + gz(tooSlow.grind) + ' zu langsam, deshalb ' + gz(prop) + '.');
      }
      // Shot im Ziel, aber der Nachbarwert ist schon als zu schnell/zu langsam bekannt: nicht dorthin zurück
      if (!fast && !slow && ((grindSteps < 0 && tooFast && fineness(prop) <= fineness(tooFast.grind)) || (grindSteps > 0 && tooSlow && fineness(prop) >= fineness(tooSlow.grind)))) {
        reasons.push('Der nächste Mahlgrad war schon außerhalb der Zielzeit, deshalb bleibt es hier.');
        prop = shot.grind;
      }
      grindSteps = Math.round((prop - shot.grind) / (finerDir * step));
    }

    var next = {
      doseIn: isNum(shot.doseIn) ? round(shot.doseIn + doseDelta, 1) : shot.doseIn,
      grind: isNum(shot.grind) ? round(shot.grind + finerDir * grindSteps * step, 2) : shot.grind,
      yieldOut: isNum(shot.yieldOut) ? round(shot.yieldOut + yieldDelta + (ratio && !lever ? doseDelta * ratio : 0), 1) : shot.yieldOut,
      tempC: isNum(shot.tempC) ? round(shot.tempC + tempDelta, 1) : shot.tempC
    };
    if (sps && grindSteps) reasons.push('Deine Mühle: etwa ' + String(sps).replace('.', ',') + ' s pro Schritt (aus deiner Historie gelernt).');
    return { next: next, reasons: reasons, done: done, lever: lever, change: { grindSteps: grindSteps, yieldDelta: yieldDelta, doseDelta: doseDelta, tempDelta: tempDelta } };
  }

  /**
   * Startrezept für eine Bohne ohne Shots: Median der Referenz-Shots ähnlicher, gut bewerteter Bohnen.
   */
  function startRecipe(bean, beans, shotsById, grinderId, opts) {
    opts = opts || {};
    function refOf(b) { var s = shotsById[b.referenceShotId]; return s && !s.deleted ? s : null; }
    var cands = beans.filter(function (b) {
      var r = refOf(b);
      return b.id !== bean.id && !b.deleted && r && (r.rating || 0) >= 7.5 && (!grinderId || r.grinderId === grinderId) && isNum(r.grind);
    });
    var similar = cands.filter(function (b) {
      var score = 0;
      if (bean.roastLevel && b.roastLevel) score += Math.abs(bean.roastLevel - b.roastLevel) <= 1 ? 1 : -1;
      if (bean.process && b.process) score += bean.process === b.process ? 1 : 0;
      if (bean.roaster && b.roaster) score += bean.roaster.toLowerCase() === b.roaster.toLowerCase() ? 2 : 0;
      return score > 0;
    });
    var basis = similar.length >= 2 ? similar : cands;
    if (!basis.length) return null;
    var refs = basis.map(refOf);
    function med(k) { var v = refs.map(function (r) { return r[k]; }).filter(isNum); return v.length ? median(v) : null; }
    var dose = clamp(med('doseIn') || 18, DOSE.min, DOSE.max);
    var ratio = median(refs.map(ratioOf).filter(isNum)) || 2;
    var grind = med('grind');
    // Referenzen auf das Ziel (Fließzeit ab erstem Tropfen) korrigieren
    var pre = isNum(opts.firstDropS) ? opts.firstDropS : 0;
    var flows = refs.map(function (r) { return isNum(r.timeS) ? r.timeS - (isNum(r.firstDropS) ? r.firstDropS : pre) : null; }).filter(isNum);
    var corr = 0;
    if (flows.length && isNum(grind) && opts.step) {
      var dt = TARGET.tMid - median(flows);
      if (Math.abs(dt) >= 3) {
        var stp = opts.secPerStep ? clamp(Math.round(Math.abs(dt) / opts.secPerStep), 1, 4) : (Math.abs(dt) > 6 ? 2 : 1);
        corr = (dt > 0 ? 1 : -1) * stp * (opts.smallerIsFiner === false ? 1 : -1) * opts.step;
      }
    }
    return {
      doseIn: round(dose * 2, 0) / 2,
      grind: round(grind + corr, 2),
      corrected: corr !== 0,
      yieldOut: round(dose * ratio * 2, 0) / 2,
      timeS: TARGET.tMid,
      basedOn: basis.map(function (b) { return b.name; }),
      similar: similar.length >= 2
    };
  }

  /* ---------------- Drift: läuft derselbe Mahlgrad schneller, je länger die Packung offen ist? ---------------- */

  /** Kleines lineares Gleichungssystem: Kehrmatrix nach Gauß-Jordan. */
  function inverse(m) {
    var n = m.length, a = m.map(function (r, i) { return r.concat(r.map(function (_, j) { return i === j ? 1 : 0; })); });
    for (var i = 0; i < n; i++) {
      var p = i; for (var k = i + 1; k < n; k++) if (Math.abs(a[k][i]) > Math.abs(a[p][i])) p = k;
      var t = a[i]; a[i] = a[p]; a[p] = t;
      var d = a[i][i]; a[i] = a[i].map(function (v) { return v / d; });
      for (k = 0; k < n; k++) if (k !== i) { var f = a[k][i]; a[k] = a[k].map(function (v, j) { return v - f * a[i][j]; }); }
    }
    return a.map(function (r) { return r.slice(n); });
  }

  // noise = übliche Streuung zweier gleicher Shots in Sekunden, secPerStep = Annahme, solange die Mühle nicht gelernt ist
  var DRIFT = { noise: 3.5, secPerStep: 6, minShots: 6, minDays: 5, flat: 0.3 };

  /**
   * Eine Packung: Fließzeit = Grundwert + Wirkung des Mahlgrads + Sekunden pro Tag seit dem Öffnen.
   * So zählen auch Shots mit verschiedenem Mahlgrad. Espresso- und Bohnenmenge werden herausgerechnet.
   * opts: { step, smallerIsFiner, secPerStep, openedDate }
   * Ergebnis: perDay (negativ = läuft mit der Zeit schneller), err (zwei Standardfehler),
   * state: 'wenig' | 'feiner' | 'groeber' | 'offen' (Streuung größer als die Änderung) | 'gleich' (Änderung sicher klein), pts mit passendem Mahlgrad je Shot; null ohne brauchbare Shots.
   */
  function drift(shots, opts) {
    var step = opts.step || 0.05, finer = opts.smallerIsFiner === false ? 1 : -1, sps = opts.secPerStep || DRIFT.secPerStep;
    var all = shots.filter(function (s) { return !s.deleted && isNum(s.timeS) && isNum(s.firstDropS) && isNum(s.grind) && isNum(s.yieldOut) && s.yieldOut > 0 && isNum(s.doseIn); })
      .sort(function (a, b) { return a.createdAt < b.createdAt ? -1 : 1; });
    if (all.length < 2) return null;
    var med = function (k) { return median(all.map(function (s) { return s[k]; })); }, y0 = med('yieldOut'), d0 = med('doseIn'), g0 = med('grind');
    var first = new Date(all[0].createdAt), start = new Date(first); start.setHours(0, 0, 0, 0);
    var known = opts.openedDate ? new Date(String(opts.openedDate).slice(0, 10) + 'T00:00:00') : null;
    if (known && known <= first) start = known;
    var pts = all.map(function (s) {
      var f = (s.timeS - s.firstDropS) * y0 / s.yieldOut + (d0 - s.doseIn) * DOSE.secPerG;
      return { s: s, day: (new Date(s.createdAt) - start) / 864e5, f: f, n: finer * (s.grind - g0) / step };
    });
    // Weit neben dem Ziel stimmt die Umrechnung nicht mehr, solche Shots zählen nicht mit
    var use = pts.filter(function (p) { p.use = Math.abs(p.f - TARGET.tMid) <= 15 && Math.abs(p.n) <= 2.5; return p.use; });
    if (use.length < 2) return null;
    var span = use[use.length - 1].day - use[0].day, c = mean(use.map(function (p) { return p.day; }));
    var X = use.map(function (p) { return [1, p.n, p.day - c]; }), s2 = DRIFT.noise * DRIFT.noise, b, cov;
    for (var round2 = 0; round2 < 2; round2++) {
      var A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], v = [0, 0, 0];
      X.forEach(function (r, i) { for (var j = 0; j < 3; j++) { v[j] += r[j] * use[i].f; for (var k = 0; k < 3; k++) A[j][k] += r[j] * r[k]; } });
      // Vorwissen: Ein Schritt wirkt etwa wie bei den anderen Bohnen (± die Hälfte)
      var pr = s2 / Math.pow(sps / 2, 2); A[1][1] += pr; v[1] += pr * sps; A[2][2] += s2 / 1e4;
      cov = inverse(A); b = cov.map(function (r) { return r[0] * v[0] + r[1] * v[1] + r[2] * v[2]; });
      var ssr = 0; X.forEach(function (r, i) { ssr += Math.pow(use[i].f - r[0] * b[0] - r[1] * b[1] - r[2] * b[2], 2); });
      s2 = (ssr + 4 * DRIFT.noise * DRIFT.noise) / (Math.max(0, use.length - 3) + 4);
    }
    var eff = Math.max(b[1], sps / 3), err = 2 * Math.sqrt(s2 * cov[2][2]);
    var need = function (f) { return finer * (TARGET.tMid - f) / eff * step; }; // wie weit der Mahlgrad vom Ziel weg war
    pts.forEach(function (p) { p.g = p.s.grind + need(p.f); });
    var line = function (day) { return g0 + need(b[0] + b[2] * (day - c)); };
    var state = use.length < DRIFT.minShots || span < DRIFT.minDays ? 'wenig' : Math.abs(b[2]) <= err ? (err > DRIFT.flat ? 'offen' : 'gleich') : b[2] < 0 ? 'feiner' : 'groeber';
    return { perDay: b[2], err: err, state: state, n: use.length, skipped: pts.length - use.length, days: span, secPerStep: eff, pts: pts, line: line, from: use[0].day, to: use[use.length - 1].day, opened: !!(known && known <= first) };
  }

  /** Alle Packungen zusammen: genaue zählen mehr, und Unterschiede zwischen Packungen machen das Ergebnis unsicherer. */
  function driftAll(list) {
    var l = list.filter(function (d) { return d && d.n >= 4 && d.days >= 2; }); if (!l.length) return null;
    var sum = function (f) { return l.reduce(function (s, d) { return s + f(d); }, 0); }, v = function (d) { return Math.pow(d.err / 2, 2); };
    var W = sum(function (d) { return 1 / v(d); }), m = sum(function (d) { return d.perDay / v(d); }) / W;
    var Q = sum(function (d) { return Math.pow(d.perDay - m, 2) / v(d); }), C = W - sum(function (d) { return 1 / (v(d) * v(d)); }) / W;
    var tau = C > 0 ? Math.max(0, (Q - l.length + 1) / C) : 0, w = function (d) { return 1 / (v(d) + tau); };
    W = sum(w); m = sum(function (d) { return d.perDay * w(d); }) / W;
    var err = 2 * Math.sqrt(1 / W);
    return { perDay: m, err: err, bags: l.length, n: sum(function (d) { return d.n; }), state: l.length < 3 ? 'wenig' : Math.abs(m) <= err ? (err > DRIFT.flat ? 'offen' : 'gleich') : m < 0 ? 'feiner' : 'groeber' };
  }

  var api = {
    drift: drift, driftAll: driftAll, DRIFT: DRIFT,
    diff: diff, fisher: fisher,
    TABLES: TABLES, TARGET: TARGET, DOSE: DOSE, normalizeRow: normalizeRow, mergeServer: mergeServer, stock: stock, findTwin: findTwin,
    legacyToRows: legacyToRows, secondsPerStep: secondsPerStep, suggestNext: suggestNext,
    startRecipe: startRecipe, median: median, round: round, ratioOf: ratioOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(this);
