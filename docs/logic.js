/* Espresso Dial-In – reine Logik ohne DOM (Migration, Abgleich, Dial-In-Regeln).
   Läuft im Browser als globales `Logic` und in Node für Tests. */
(function (root) {
  'use strict';

  var TABLES = ['Equipment', 'Beans', 'Bags', 'Sessions', 'Shots'];
  var NUMERIC = ['grindStep', 'roastLevel', 'weightG', 'priceEur', 'doseIn', 'grind', 'timeS',
    'yieldOut', 'tempC', 'milkMl', 'rating', 'balance', 'body', 'sweetness', 'roastAgeDays',
    'updatedAt', 'nextGrind', 'nextDoseIn', 'nextYieldOut', 'firstDropS'];
  var BOOL = ['active', 'decaf', 'isDailyDriver', 'archived', 'inUse', 'deleted'];

  // Zielkorridor für die Bezugszeit
  var TARGET = { tMin: 25, tMax: 32, tMid: 28.5 };

  function round(n, d) { var f = Math.pow(10, d); return Math.round(n * f) / f; }
  function median(arr) {
    if (!arr.length) return null;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  function clamp(n, a, b) { return Math.max(a, Math.min(b, n)); }
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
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
        if (!l || (r.updatedAt || 0) >= (l.updatedAt || 0)) map[r.id] = l ? Object.assign({}, l, r) : r;
        else requeue.push({ table: t, row: l }); // lokal neuer, aber nicht gesendet → nachsenden
      });
      Object.keys(map).forEach(function (id) {
        if (!seen[id] && !pend[id]) requeue.push({ table: t, row: map[id] });
      });
      out[t] = Object.keys(map).map(function (id) { return map[id]; });
    });
    return { db: out, requeue: requeue };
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
        if (isNum(a.doseIn) && isNum(b.doseIn) && Math.abs(a.doseIn - b.doseIn) > 0.3) continue;
        var stepsFiner = (smallerIsFiner ? -dg : dg) / step;
        vals.push((b.timeS - a.timeS) / stepsFiner);
      }
    });
    if (vals.length < 3) return null;
    var m = median(vals);
    return m > 0.2 ? round(m, 1) : null;
  }

  function ratioOf(s) { return isNum(s.doseIn) && isNum(s.yieldOut) && s.doseIn > 0 ? s.yieldOut / s.doseIn : null; }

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
      if (sps) return clamp(Math.round(Math.abs(dt) / sps), 1, 4);
      return Math.abs(dt) > 6 ? 2 : 1;
    }
    var fast = t !== null && t < TARGET.tMin;
    var slow = t !== null && t > TARGET.tMax;

    if (b !== null && b < 0) {
      if (fast) { grindSteps = stepsFor(TARGET.tMid - t); reasons.push('Sauer und schnell (' + tl(t) + '): feiner mahlen, damit mehr extrahiert wird.'); }
      else if (slow) { yieldDelta = 2; reasons.push('Sauer trotz langer Zeit: Ratio verlängern (+2 g Ertrag) statt noch feiner.'); }
      else if (b <= -2) { grindSteps = 1; reasons.push('Deutlich sauer bei passender Zeit: einen Schritt feiner.'); }
      else if (opts.useTemp && isNum(shot.tempC)) { tempDelta = 1; reasons.push('Leicht sauer bei passender Zeit: Temperatur +1 °C.'); }
      else { yieldDelta = 2; reasons.push('Leicht sauer bei passender Zeit: +2 g Ertrag für mehr Extraktion.'); }
    } else if (b !== null && b > 0) {
      if (slow) { grindSteps = -stepsFor(t - TARGET.tMid); reasons.push('Bitter und langsam (' + tl(t) + '): gröber mahlen.'); }
      else if (fast) { yieldDelta = -2; reasons.push('Bitter trotz kurzer Zeit: Ratio verkürzen (−2 g), typisch für dunkle Röstungen.'); }
      else if (b >= 2) { grindSteps = -1; reasons.push('Deutlich bitter bei passender Zeit: einen Schritt gröber.'); }
      else if (opts.useTemp && isNum(shot.tempC)) { tempDelta = -1; reasons.push('Leicht bitter: Temperatur −1 °C.'); }
      else { yieldDelta = -2; reasons.push('Leicht bitter: −2 g Ertrag.'); }
    } else if (b === 0) {
      if ((shot.rating || 0) >= 8) {
        done = true;
        reasons.push('Ausgewogen und gut bewertet. Das kann dein Referenzrezept werden.');
      } else if (isNum(shot.body) && shot.body <= 2) {
        doseDelta = 0.5; reasons.push('Ausgewogen, aber dünn: +0,5 g Dosis für mehr Körper.');
      } else if (fast || slow) {
        grindSteps = fast ? stepsFor(TARGET.tMid - t) : -stepsFor(t - TARGET.tMid);
        reasons.push('Geschmack ausgewogen, Zeit außerhalb ' + TARGET.tMin + '–' + TARGET.tMax + ' s ab erstem Tropfen (' + tl(t) + '): Mahlgrad leicht korrigieren.');
      } else {
        reasons.push('Ausgewogen. Für mehr Süße probiere +1 g Ertrag, sonst als Referenz speichern.');
        yieldDelta = 1;
      }
    } else {
      // Kein Geschmacksurteil: nur nach Zeit
      if (fast) { grindSteps = stepsFor(TARGET.tMid - t); reasons.push('Zu schnell (' + tl(t) + '): feiner mahlen. Tipp: Balance (sauer/bitter) angeben, dann wird der Vorschlag genauer.'); }
      else if (slow) { grindSteps = -stepsFor(t - TARGET.tMid); reasons.push('Zu langsam (' + tl(t) + '): gröber mahlen.'); }
      else { reasons.push('Zeit passt (' + tl(t) + '). Gib an, ob es sauer oder bitter schmeckt, dann kann ich gezielt nachjustieren.'); }
    }

    var next = {
      doseIn: isNum(shot.doseIn) ? round(shot.doseIn + doseDelta, 1) : shot.doseIn,
      grind: isNum(shot.grind) ? round(shot.grind + finerDir * grindSteps * step, 2) : shot.grind,
      yieldOut: isNum(shot.yieldOut) ? round(shot.yieldOut + yieldDelta + (ratio ? doseDelta * ratio : 0), 1) : shot.yieldOut,
      tempC: isNum(shot.tempC) ? round(shot.tempC + tempDelta, 1) : shot.tempC
    };
    if (sps && grindSteps) reasons.push('Deine Mühle: etwa ' + String(sps).replace('.', ',') + ' s pro Schritt (aus deiner Historie gelernt).');
    return { next: next, reasons: reasons, done: done, change: { grindSteps: grindSteps, yieldDelta: yieldDelta, doseDelta: doseDelta, tempDelta: tempDelta } };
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
    var dose = med('doseIn') || 18;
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

  var api = {
    TABLES: TABLES, TARGET: TARGET, normalizeRow: normalizeRow, mergeServer: mergeServer,
    legacyToRows: legacyToRows, secondsPerStep: secondsPerStep, suggestNext: suggestNext,
    startRecipe: startRecipe, median: median, round: round, ratioOf: ratioOf
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Logic = api;
})(this);
