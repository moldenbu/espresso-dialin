/**
 * Espresso Dial-In – Backend (Google Apps Script, an ein Google Sheet gebunden)
 *
 * Das Sheet ist die Datenbank. Jede Tabelle ist ein Tabellenblatt mit Kopfzeile.
 * Die App spricht über eine kleine JSON-API mit diesem Script; jeder Aufruf braucht
 * den geheimen API-Token aus den Script-Eigenschaften.
 *
 * Einrichtung (einmalig):
 *   1. Neues Google Sheet anlegen → Erweiterungen → Apps Script → diesen Code einfügen.
 *   2. Funktion `setup` ausführen (Berechtigungen bestätigen). Sie legt alle Blätter an
 *      und schreibt den API-Token ins Protokoll (Ausführungsprotokoll anzeigen).
 *   3. Bereitstellen → Neue Bereitstellung → Web-App:
 *        Ausführen als: Ich · Zugriff: Jeder
 *      Die /exec-URL und den Token in der App unter „Einstellungen“ eintragen.
 */

var SCHEMA_VERSION = 2;

var TABLES = {
  Equipment: ['id', 'type', 'name', 'grindStep', 'firstDropS', 'notes', 'active',
              'createdAt', 'updatedAt', 'deleted'],
  Beans:     ['id', 'roaster', 'name', 'origin', 'process', 'roastLevel', 'composition',
              'decaf', 'roasterNotes', 'notes', 'isDailyDriver', 'referenceShotId',
              'nextGrind', 'archived', 'createdAt', 'updatedAt', 'deleted'],
  Bags:      ['id', 'beanId', 'roastDate', 'openedDate', 'weightG', 'priceEur', 'status',
              'notes', 'createdAt', 'updatedAt', 'deleted'],
  Sessions:  ['id', 'beanId', 'bagId', 'goal', 'status', 'startedAt', 'endedAt',
              'bestShotId', 'summary', 'updatedAt', 'deleted'],
  Shots:     ['id', 'beanId', 'bagId', 'sessionId', 'grinderId', 'machineId', 'firstDropS', 'createdAt',
              'doseIn', 'grind', 'timeS', 'yieldOut', 'tempC', 'drink', 'milkMl',
              'rating', 'balance', 'body', 'sweetness', 'flavors', 'notes',
              'roastAgeDays', 'source', 'updatedAt', 'deleted']
};

// Spalten, die Google Sheets nicht in Datum/Zahl umwandeln darf.
var TEXT_COLUMNS = ['id', 'beanId', 'bagId', 'sessionId', 'grinderId', 'machineId', 'referenceShotId',
                    'bestShotId', 'roastDate', 'openedDate', 'createdAt', 'startedAt',
                    'endedAt', 'flavors', 'name', 'roaster', 'notes'];

var BOOL_COLUMNS = ['active', 'decaf', 'isDailyDriver', 'archived', 'inUse', 'deleted'];

// Später ergänzte Spalten: Leere Zellen heißen hier „noch nicht übertragen“, nicht „gelöscht“.
var LATE_COLUMNS = ['firstDropS', 'machineId', 'inUse'];

// Nächtliches Backup in Google Drive
var BACKUP_FOLDER = 'Espresso Backups';
var BACKUP_PREFIX = 'Espresso DB Backup ';
var BACKUP_HOUR = 3;        // zwischen 3 und 4 Uhr
var BACKUP_KEEP_DAYS = 30;  // danach bleibt nur das Backup vom Monatsersten

// Wöchentliche Prüfung auf neue Sorten (zwischen 18 und 19 Uhr)
var BEAN_CHECK_DAY = 'SUNDAY';
var BEAN_CHECK_HOUR = 18;

/* ------------------------------------------------------------------ */
/* Einrichtung                                                          */
/* ------------------------------------------------------------------ */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABLES).forEach(function (name) { ensureSheet_(ss, name); });

  var def = ss.getSheetByName('Tabelle1') || ss.getSheetByName('Sheet1');
  if (def && def.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(def);

  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('API_TOKEN');
  if (!token) {
    token = Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
    props.setProperty('API_TOKEN', token);
  }
  props.setProperty('SCHEMA_VERSION', String(SCHEMA_VERSION));
  Logger.log('API-Token für die App: ' + token);
  return token;
}

/** Erzeugt einen neuen Token (alter wird ungültig). */
function rotateToken() {
  PropertiesService.getScriptProperties().deleteProperty('API_TOKEN');
  return setup();
}

function ensureSheet_(ss, name) {
  var headers = TABLES[name];
  var sh = ss.getSheetByName(name) || ss.insertSheet(name);
  var lastCol = sh.getLastColumn();
  var existing = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0] : [];
  // Fehlende Spalten hinten anhängen (Schema-Erweiterung ohne Datenverlust)
  var missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
  if (missing.length) {
    sh.getRange(1, existing.length + 1, 1, missing.length).setValues([missing]);
  }
  var all = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  sh.setFrozenRows(1);
  sh.getRange(1, 1, 1, all.length)
    .setFontWeight('bold').setBackground('#132a38').setFontColor('#ffffff');
  all.forEach(function (h, i) {
    if (TEXT_COLUMNS.indexOf(h) !== -1) {
      sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).setNumberFormat('@');
    }
  });
  return sh;
}

/* ------------------------------------------------------------------ */
/* HTTP                                                                 */
/* ------------------------------------------------------------------ */

function doGet(e) {
  return json_({ ok: true, app: 'espresso-dial-in', schema: SCHEMA_VERSION,
                 hint: 'API erwartet POST mit Token.' });
}

function doPost(e) {
  var req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Ungültiges JSON' });
  }
  var token = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!token || req.token !== token) {
    return json_({ ok: false, error: 'Nicht autorisiert' });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Server beschäftigt, bitte erneut versuchen' });
  try {
    switch (req.action) {
      case 'ping':
        return json_({ ok: true, serverTime: Date.now() });
      case 'sync':
        return json_(sync_(req.changes || []));
      default:
        return json_({ ok: false, error: 'Unbekannte Aktion: ' + req.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ------------------------------------------------------------------ */
/* Sync: Änderungen anwenden (Last-Write-Wins je Zeile), dann alles     */
/* zurückgeben. Die Datenmenge einer Person ist klein genug dafür.      */
/* ------------------------------------------------------------------ */

function sync_(changes) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var byTable = {};
  changes.forEach(function (c) {
    if (!TABLES[c.table] || !c.row || !c.row.id) return;
    (byTable[c.table] = byTable[c.table] || []).push(c.row);
  });

  var applied = 0;
  Object.keys(byTable).forEach(function (table) {
    applied += upsertRows_(ensureSheetFast_(ss, table), byTable[table]);
  });

  var data = {};
  Object.keys(TABLES).forEach(function (table) {
    data[table] = readTable_(ensureSheetFast_(ss, table));
  });
  return { ok: true, applied: applied, serverTime: Date.now(), data: data };
}

function ensureSheetFast_(ss, name) {
  var sh = ss.getSheetByName(name);
  if (!sh) return ensureSheet_(ss, name);
  var h = headers_(sh);
  if (TABLES[name].some(function (c) { return h.indexOf(c) === -1; })) sh = ensureSheet_(ss, name);
  return sh;
}

function headers_(sh) {
  return sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
}

function upsertRows_(sh, rows) {
  // Neue Felder der App automatisch als Spalte anlegen (kein Redeploy nötig für künftige Felder)
  var known = headers_(sh);
  var extra = [];
  rows.forEach(function (row) {
    Object.keys(row).forEach(function (k) {
      if (known.indexOf(k) === -1 && extra.indexOf(k) === -1 && /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(k)) extra.push(k);
    });
  });
  if (extra.length) sh.getRange(1, known.length + 1, 1, extra.length).setValues([extra]);
  var headers = headers_(sh);
  var idCol = headers.indexOf('id');
  var updCol = headers.indexOf('updatedAt');
  var lastRow = sh.getLastRow();
  var existing = lastRow > 1 ? sh.getRange(2, 1, lastRow - 1, headers.length).getValues() : [];
  var index = {};
  existing.forEach(function (r, i) { index[String(r[idCol])] = i; });

  var appends = [];
  var changed = 0;
  rows.forEach(function (row) {
    var i = index[String(row.id)];
    if (i !== undefined) {
      var serverUpd = Number(existing[i][updCol]) || 0;
      if ((Number(row.updatedAt) || 0) < serverUpd) return; // Server ist neuer
      existing[i] = toSheetRow_(headers, row, existing[i]);
      sh.getRange(i + 2, 1, 1, headers.length).setValues([existing[i]]);
      changed++;
    } else {
      var newRow = toSheetRow_(headers, row, null);
      index[String(row.id)] = existing.length + appends.length;
      appends.push(newRow);
      changed++;
    }
  });
  if (appends.length) {
    sh.getRange(lastRow + 1, 1, appends.length, headers.length).setValues(appends);
  }
  return changed;
}

function toSheetRow_(headers, row, base) {
  return headers.map(function (h, i) {
    if (!(h in row)) return base ? base[i] : '';
    var v = row[h];
    if (v === null || v === undefined) return '';
    if (typeof v === 'boolean') return v;
    if (Array.isArray(v)) return v.join(', ');
    return v;
  });
}

function readTable_(sh) {
  var lastRow = sh.getLastRow();
  if (lastRow < 2) return [];
  var headers = headers_(sh);
  var tz = Session.getScriptTimeZone();
  return sh.getRange(2, 1, lastRow - 1, headers.length).getValues()
    .filter(function (r) { return r[0] !== ''; })
    .map(function (r) {
      var o = {};
      headers.forEach(function (h, i) {
        var v = r[i];
        // Noch nie befüllte Zelle: Feld weglassen, damit die App ihren lokalen Wert behält
        if (v === '' && LATE_COLUMNS.indexOf(h) !== -1) return;
        if (v instanceof Date) v = Utilities.formatDate(v, tz, 'yyyy-MM-dd');
        if (BOOL_COLUMNS.indexOf(h) !== -1) v = (v === true || v === 'TRUE' || v === 'true');
        o[h] = v;
      });
      return o;
    });
}

/* ------------------------------------------------------------------ */
/* Optional: altes espresso_data.json aus Drive einmalig übernehmen.     */
/* (Hinweis: Die alte App hatte kein doPost, die Datei ist vermutlich    */
/* leer. Der bessere Weg ist der JSON-Import in der neuen App.)          */
/* ------------------------------------------------------------------ */

function importLegacyDriveJson() {
  var files = DriveApp.getFilesByName('espresso_data.json');
  if (!files.hasNext()) { Logger.log('Keine espresso_data.json gefunden.'); return; }
  var legacy = JSON.parse(files.next().getBlob().getDataAsString());
  if (!Array.isArray(legacy) || !legacy.length) { Logger.log('Datei ist leer.'); return; }
  Logger.log('Gefunden: ' + legacy.length + ' Bohnen. Bitte stattdessen in der App importieren, ' +
             'damit die Umwandlung identisch läuft.');
}

/* ------------------------------------------------------------------ */
/* Direkte Bearbeitung im Sheet: updatedAt automatisch setzen, damit    */
/* die Änderung beim nächsten Abgleich in der App ankommt.              */
/* ------------------------------------------------------------------ */

function onEdit(e) {
  var sh = e.range.getSheet();
  if (!TABLES[sh.getName()] || e.range.getRow() < 2) return;
  var headers = headers_(sh);
  var col = headers.indexOf('updatedAt') + 1;
  if (!col || (e.range.getColumn() <= col && e.range.getLastColumn() >= col)) return;
  var n = e.range.getNumRows();
  var stamp = [];
  for (var i = 0; i < n; i++) stamp.push([Date.now()]);
  sh.getRange(e.range.getRow(), col, n, 1).setValues(stamp);
}

/* ------------------------------------------------------------------ */
/* Nächtliches Backup: Kopie des ganzen Sheets in den Drive-Ordner      */
/* „Espresso Backups“. Einmal `setupBackup` ausführen, danach läuft es  */
/* jede Nacht von selbst. Schlägt ein Lauf fehl, meldet Google das per  */
/* E-Mail.                                                              */
/* ------------------------------------------------------------------ */

/** Einmal ausführen: richtet den nächtlichen Lauf ein und legt sofort ein Backup an. */
function setupBackup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'nightlyBackup') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('nightlyBackup').timeBased().everyDays(1).atHour(BACKUP_HOUR)
    .inTimezone('Europe/Berlin').create();
  nightlyBackup();
}

function nightlyBackup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var folder = backupFolder_();
  var name = BACKUP_PREFIX + Utilities.formatDate(new Date(), 'Europe/Berlin', 'yyyy-MM-dd HHmm');

  // Sperre, damit während der Kopie kein Abgleich der App dazwischenschreibt
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  var copy;
  try {
    SpreadsheetApp.flush();
    copy = DriveApp.getFileById(ss.getId()).makeCopy(name, folder);
    checkBackup_(ss, SpreadsheetApp.openById(copy.getId()));
  } finally {
    lock.releaseLock();
  }
  pruneBackups_(folder); // erst aufräumen, wenn das neue Backup geprüft ist
  Logger.log('Backup fertig: ' + name + ' · ' + copy.getUrl());
}

function backupFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('BACKUP_FOLDER_ID');
  if (id) {
    try {
      var known = DriveApp.getFolderById(id);
      if (!known.isTrashed()) return known;
    } catch (err) { /* Ordner gelöscht: unten neu suchen oder anlegen */ }
  }
  var it = DriveApp.getRootFolder().getFoldersByName(BACKUP_FOLDER);
  var folder = null;
  while (it.hasNext() && !folder) { var f = it.next(); if (!f.isTrashed()) folder = f; }
  if (!folder) folder = DriveApp.createFolder(BACKUP_FOLDER);
  props.setProperty('BACKUP_FOLDER_ID', folder.getId());
  return folder;
}

function checkBackup_(source, copy) {
  Object.keys(TABLES).forEach(function (name) {
    var a = source.getSheetByName(name);
    var b = copy.getSheetByName(name);
    if (a && (!b || a.getLastRow() !== b.getLastRow())) {
      throw new Error('Backup unvollständig: Blatt ' + name);
    }
  });
}

/** Legt nur eigene, alte Backups in den Papierkorb (dort noch 30 Tage wiederherstellbar). */
function pruneBackups_(folder) {
  var limit = Utilities.formatDate(new Date(Date.now() - BACKUP_KEEP_DAYS * 86400000), 'Europe/Berlin', 'yyyy-MM-dd');
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    var m = /^Espresso DB Backup (\d{4}-\d{2}-(\d{2})) \d{4}$/.exec(f.getName());
    if (m && m[1] < limit && m[2] !== '01') f.setTrashed(true);
  }
}

/* ------------------------------------------------------------------ */
/* Wöchentliche Prüfung: Gibt es neue Sorten ohne Infoquelle, kommt     */
/* eine E-Mail an dich selbst, sonst passiert nichts. Jede Sorte wird   */
/* nur einmal gemeldet. Einmal `setupBeanCheck` ausführen.              */
/* ------------------------------------------------------------------ */

/** Einmal ausführen: richtet den wöchentlichen Lauf ein und prüft sofort einmal. */
function setupBeanCheck() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'weeklyBeanCheck') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('weeklyBeanCheck').timeBased().onWeekDay(ScriptApp.WeekDay[BEAN_CHECK_DAY])
    .atHour(BEAN_CHECK_HOUR).inTimezone('Europe/Berlin').create();
  Logger.log('Wöchentliche Prüfung ist eingerichtet.');
  weeklyBeanCheck();
}

function weeklyBeanCheck() {
  var props = PropertiesService.getScriptProperties();
  var reported = JSON.parse(props.getProperty('BEANS_REPORTED') || '[]');
  var open = beansWithoutSource_(readTable_(SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Beans')));
  var fresh = open.filter(function (b) { return reported.indexOf(String(b.id)) === -1; });
  if (!fresh.length) { Logger.log('Keine neuen Sorten.'); return; }

  var mail = beanMail_(fresh);
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), mail.subject, mail.body, { name: 'Espresso DB' });
  // Erst nach dem Senden merken. Sorten, die inzwischen eine Quelle haben, fallen aus der Liste.
  props.setProperty('BEANS_REPORTED', JSON.stringify(open.map(function (b) { return String(b.id); })));
  Logger.log('E-Mail gesendet, neue Sorten: ' + fresh.length);
}

/** Sorten mit „legacy_“ stammen aus dem alten Import und wurden am 18.12.2026 schon recherchiert. */
function beansWithoutSource_(beans) {
  return beans.filter(function (b) {
    return !b.deleted && !b.archived && String(b.name || '').trim() &&
      !String(b.infoSource || '').trim() && String(b.id).indexOf('legacy_') !== 0;
  });
}

function beanMail_(beans) {
  var one = beans.length === 1;
  return {
    subject: one ? 'Neue Sorte ohne Infos' : beans.length + ' neue Sorten ohne Infos',
    body: (one ? 'Bei dieser Sorte fehlen' : 'Bei diesen Sorten fehlen') + ' noch Angaben vom Röster:\n\n' +
      beans.map(function (b) {
        var roaster = String(b.roaster || '').trim();
        return '- ' + String(b.name).trim() + (roaster ? ' (' + roaster + ')' : '');
      }).join('\n') +
      '\n\nSchreib Claude im Projekt Kaffeedatenbank: „Neue Sorten ergänzen“. ' +
      'Dann sucht Claude online und trägt die Angaben ein.\n'
  };
}
