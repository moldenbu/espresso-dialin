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
              'nextGrind', 'archived', 'createdAt', 'updatedAt', 'deleted',
              'roasterRecipe', 'infoSource', 'imageUrl', 'infoAt'],
  Bags:      ['id', 'beanId', 'roastDate', 'openedDate', 'weightG', 'priceEur', 'status',
              'notes', 'createdAt', 'updatedAt', 'deleted'],
  Sessions:  ['id', 'beanId', 'bagId', 'goal', 'status', 'startedAt', 'endedAt',
              'bestShotId', 'summary', 'updatedAt', 'deleted'],
  Shots:     ['id', 'beanId', 'bagId', 'sessionId', 'grinderId', 'machineId', 'firstDropS', 'createdAt',
              'doseIn', 'grind', 'timeS', 'yieldOut', 'tempC', 'drink', 'milkMl',
              'rating', 'balance', 'body', 'sweetness', 'flavors', 'notes',
              'roastAgeDays', 'source', 'updatedAt', 'deleted'],
  Vorschlaege: ['id', 'round', 'shop', 'roaster', 'name', 'origin', 'process', 'roastLevel', 'composition',
              'roasterNotes', 'infoSource', 'imageUrl', 'priceEur', 'weightG', 'shipEur', 'freeFromEur',
              'reason', 'experiment', 'status', 'beanId', 'createdAt', 'updatedAt', 'deleted']
};

// Spalten, die Google Sheets nicht in Datum/Zahl umwandeln darf.
var TEXT_COLUMNS = ['id', 'beanId', 'bagId', 'sessionId', 'grinderId', 'machineId', 'referenceShotId',
                    'bestShotId', 'roastDate', 'openedDate', 'createdAt', 'startedAt',
                    'endedAt', 'flavors', 'name', 'roaster', 'notes', 'round', 'reason'];

var BOOL_COLUMNS = ['active', 'decaf', 'isDailyDriver', 'archived', 'inUse', 'experiment', 'deleted'];

// Später ergänzte Spalten: Leere Zellen heißen hier „noch nicht übertragen“, nicht „gelöscht“.
var LATE_COLUMNS = ['firstDropS', 'machineId', 'inUse', 'imageUrl', 'infoAt'];

// Nächtliches Backup in Google Drive
var BACKUP_FOLDER = 'Espresso Backups';
var BACKUP_PREFIX = 'Espresso DB Backup ';
var BACKUP_HOUR = 3;        // zwischen 3 und 4 Uhr
var BACKUP_KEEP_DAYS = 30;  // danach bleibt nur das Backup vom Monatsersten

// Bilder der Packungen, privat in Google Drive
var IMAGE_FOLDER = 'Espresso Bilder';
var IMAGE_MAX_BYTES = 8 * 1024 * 1024;

// Suche nach Angaben zu neuen Sorten. Adresse und Schlüssel der Suchaufgabe stehen NUR in den
// Script-Eigenschaften SUCHE_URL und SUCHE_TOKEN, nie hier im Code.
var SEARCH_SHEET = 'Recherche';
var SEARCH_COLUMNS = ['beanId', 'roaster', 'origin', 'process', 'roastLevel', 'composition',
                      'roasterNotes', 'roasterRecipe', 'infoSource', 'imageUrl', 'status', 'uebernommen'];
var SEARCH_FIELDS = ['roaster', 'origin', 'process', 'roastLevel', 'composition',
                     'roasterNotes', 'roasterRecipe', 'infoSource', 'imageUrl'];
var SEARCH_TRIES = 3;               // Startversuche je Sorte
var SEARCH_PER_SYNC = 3;            // höchstens so viele Suchen auf einmal
var SEARCH_RETRY_MS = 10 * 60000;   // Pause nach einem gescheiterten Start

/* ------------------------------------------------------------------ */
/* Einrichtung                                                          */
/* ------------------------------------------------------------------ */

function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(TABLES).forEach(function (name) { ensureSheet_(ss, name); });

  searchSheet_(ss);
  imageFolder_();
  suggestTrigger_();
  try { UrlFetchApp.fetch('https://www.google.com/generate_204', { muteHttpExceptions: true }); } catch (err) { /* nur zum Bestätigen der Berechtigung */ }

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

  // Bilder brauchen keine Sperre, sonst würden sie den Abgleich aufhalten
  try {
    if (req.action === 'image') return json_(image_(req));
    if (req.action === 'saveImage') return json_(saveImage_(req));
    if (req.action === 'suggest') return json_(suggest_(true)); // sperrt selbst, aber nur beim Schreiben
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'Server beschäftigt, bitte erneut versuchen' });
  try {
    switch (req.action) {
      case 'ping':
        return json_({ ok: true, serverTime: Date.now() });
      case 'sync':
        return json_(sync_(req.changes || []));
      case 'search':
        return json_(searchAgain_(String(req.beanId || '')));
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

  // Ein Fehler bei der Suche darf den Abgleich nie aufhalten
  try { applySearchResults_(ss); } catch (err) { console.error('Recherche übernehmen: ' + err); }

  var data = {};
  Object.keys(TABLES).forEach(function (table) {
    data[table] = readTable_(ensureSheetFast_(ss, table));
  });
  var search = {};
  try { search = startSearches_(data.Beans); } catch (err) { console.error('Suche starten: ' + err); }
  return { ok: true, applied: applied, serverTime: Date.now(), data: data,
           features: { images: true, tips: true, search: searchReady_() }, search: search };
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
      if (headers.indexOf('infoAt') !== -1) row = keepFound_(headers, row, existing[i]);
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

/**
 * Hat die Suche Angaben ergänzt, die das iPhone noch nicht kennt, dürfen dessen leere Felder
 * sie nicht wieder löschen. infoAt sagt, welchen Stand das iPhone gesehen hat.
 */
function keepFound_(headers, row, base) {
  var at = Number(base[headers.indexOf('infoAt')]) || 0;
  if (!at || (Number(row.infoAt) || 0) >= at) return row;
  var out = {};
  Object.keys(row).forEach(function (k) {
    if (k === 'infoAt') return;
    if (SEARCH_FIELDS.indexOf(k) !== -1 && (row[k] === '' || row[k] === null || row[k] === undefined)) return;
    out[k] = row[k];
  });
  return out;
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
/* Bilder der Packungen. Jedes Bild wird einmal geholt und dann privat  */
/* im Drive-Ordner „Espresso Bilder“ aufbewahrt.                        */
/* key ist der Inhalt der Spalte imageUrl: eine Adresse (https…) oder   */
/* „foto:…“ für ein eigenes Foto.                                       */
/* ------------------------------------------------------------------ */

function image_(req) {
  var key = String(req.key || '');
  var name = imageName_(req.beanId, key);
  var found = imageFolder_().getFilesByName(name);
  if (found.hasNext()) return imageAnswer_(found.next().getBlob());
  if (!/^https:\/\//i.test(key)) return { ok: false, error: 'Bild nicht gefunden' };

  var blob = fetchImage_(key, true);
  imageFolder_().createFile(blob.setName(name));
  return imageAnswer_(blob);
}

function saveImage_(req) {
  var key = String(req.key || '');
  if (!/^foto:/.test(key)) return { ok: false, error: 'Unbekannte Bildart' };
  var bytes = Utilities.base64Decode(String(req.data || ''));
  if (!bytes.length || bytes.length > IMAGE_MAX_BYTES) return { ok: false, error: 'Bild leer oder zu groß' };
  var name = imageName_(req.beanId, key);
  if (!imageFolder_().getFilesByName(name).hasNext()) {
    imageFolder_().createFile(Utilities.newBlob(bytes, 'image/jpeg', name));
  }
  return { ok: true };
}

function imageAnswer_(blob) {
  return { ok: true, type: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
}

function imageName_(beanId, key) {
  if (!beanId || !key) throw new Error('Angaben zum Bild fehlen');
  var md5 = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, key, Utilities.Charset.UTF_8);
  return String(beanId).replace(/[^\w-]/g, '_') + '__' +
    md5.map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('').slice(0, 12);
}

/** Holt ein Bild. Ist die Adresse eine Produktseite, wird das dort hinterlegte Bild genommen. */
function fetchImage_(url, pageAllowed) {
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true, validateHttpsCertificates: true });
  if (res.getResponseCode() !== 200) throw new Error('Bild nicht erreichbar (' + res.getResponseCode() + ')');
  var blob = res.getBlob();
  var type = String(blob.getContentType() || '').toLowerCase();
  if (/^image\//.test(type) && type.indexOf('svg') === -1) {
    if (blob.getBytes().length > IMAGE_MAX_BYTES) throw new Error('Bild zu groß');
    return blob;
  }
  if (pageAllowed && type.indexOf('html') !== -1) {
    var found = pageImage_(res.getContentText(), url);
    if (found) return fetchImage_(found, false);
  }
  throw new Error('Unter der Adresse liegt kein Bild');
}

/** Liest das Vorschaubild einer Seite (og:image, sonst twitter:image). */
function pageImage_(html, pageUrl) {
  var metas = html.match(/<meta\b[^>]*>/gi) || [];
  var hit = { og: '', tw: '' };
  metas.forEach(function (m) {
    var c = /\bcontent\s*=\s*("([^"]*)"|'([^']*)')/i.exec(m);
    if (!c) return;
    var v = (c[2] || c[3] || '').trim();
    if (!hit.og && /(property|name)\s*=\s*["']?og:image(:secure_url|:url)?["'\s>]/i.test(m)) hit.og = v;
    if (!hit.tw && /(property|name)\s*=\s*["']?twitter:image(:src)?["'\s>]/i.test(m)) hit.tw = v;
  });
  var u = (hit.og || hit.tw).replace(/&amp;/g, '&').replace(/ /g, '%20');
  if (!u) return '';
  var origin = /^https:\/\/[^\/?#]+/i.exec(pageUrl)[0];
  if (/^\/\//.test(u)) u = 'https:' + u;
  else if (/^\//.test(u)) u = origin + u;
  u = u.replace(/^http:/i, 'https:');
  return /^https:\/\//i.test(u) ? u : '';
}

function imageFolder_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('IMAGE_FOLDER_ID');
  if (id) {
    try {
      var known = DriveApp.getFolderById(id);
      if (!known.isTrashed()) return known;
    } catch (err) { /* Ordner gelöscht: unten neu suchen oder anlegen */ }
  }
  var it = DriveApp.getRootFolder().getFoldersByName(IMAGE_FOLDER);
  var folder = null;
  while (it.hasNext() && !folder) { var f = it.next(); if (!f.isTrashed()) folder = f; }
  if (!folder) folder = DriveApp.createFolder(IMAGE_FOLDER);
  props.setProperty('IMAGE_FOLDER_ID', folder.getId());
  return folder;
}

/* ------------------------------------------------------------------ */
/* Suche nach Angaben: Kommt eine neue Sorte ohne Quelle an, startet    */
/* dieses Script einmal die Suchaufgabe. Sie schreibt ihr Ergebnis ins  */
/* Blatt „Recherche“, der nächste Abgleich übernimmt es. Gefüllt werden */
/* nur leere Felder, eigene Angaben bleiben immer stehen.               */
/* ------------------------------------------------------------------ */

/** Zum Ausprobieren: prüft Adresse und Schlüssel, ohne eine Sorte zu ändern. */
function testSearch() {
  if (!searchReady_()) { Logger.log('SUCHE_URL oder SUCHE_TOKEN fehlt in den Script-Eigenschaften.'); return; }
  Logger.log(fireSearch_({ id: 'test', name: 'Testlauf, bitte nichts suchen und nichts eintragen' }) ? 'Suche lässt sich starten.' : 'Start abgelehnt. Adresse und Schlüssel prüfen.');
}

function searchReady_() {
  var props = PropertiesService.getScriptProperties();
  return /^https:\/\/api\.anthropic\.com\//.test(props.getProperty('SUCHE_URL') || '') && !!props.getProperty('SUCHE_TOKEN');
}

/* Stand je Sorte: { at: Startzeit, n: Versuche, s: 'laeuft' | 'nichts' | 'fehler' } */
function searchState_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('SUCHE_STAND') || '{}'); }
function saveSearchState_(st) { PropertiesService.getScriptProperties().setProperty('SUCHE_STAND', JSON.stringify(st)); }

/** Sorten mit „legacy_“ stammen aus dem alten Import und werden nur auf Wunsch gesucht. */
function needsSearch_(b) {
  return !b.deleted && !b.archived && String(b.name || '').trim() !== '' &&
    !String(b.infoSource || '').trim() && String(b.id).indexOf('legacy_') !== 0;
}

function startSearches_(beans) {
  var st = searchState_(), before = JSON.stringify(st), byId = {}, started = 0;
  beans.forEach(function (b) { byId[b.id] = b; });
  Object.keys(st).forEach(function (id) {
    if (!byId[id] || byId[id].deleted || String(byId[id].infoSource || '').trim()) delete st[id];
  });
  if (searchReady_()) {
    beans.filter(needsSearch_).forEach(function (b) {
      var old = st[b.id];
      if (started >= SEARCH_PER_SYNC) return;
      if (old && !(old.s === 'fehler' && old.n < SEARCH_TRIES && Date.now() - old.at > SEARCH_RETRY_MS)) return;
      started++;
      st[b.id] = { at: Date.now(), n: (old ? old.n : 0) + 1, s: fireSearch_(b) ? 'laeuft' : 'fehler' };
    });
  }
  if (JSON.stringify(st) !== before) saveSearchState_(st);
  return st;
}

function searchAgain_(beanId) {
  if (!searchReady_()) return { ok: false, error: 'Die Suche ist noch nicht eingerichtet' };
  var bean = readTable_(ensureSheetFast_(SpreadsheetApp.getActiveSpreadsheet(), 'Beans'))
    .filter(function (b) { return b.id === beanId && !b.deleted; })[0];
  if (!bean) return { ok: false, error: 'Bohne nicht gefunden' };
  var st = searchState_();
  if (st[beanId] && st[beanId].s === 'laeuft' && Date.now() - st[beanId].at < SEARCH_RETRY_MS) return { ok: true, search: st };
  st[beanId] = { at: Date.now(), n: 1, s: fireSearch_(bean) ? 'laeuft' : 'fehler' };
  saveSearchState_(st);
  return { ok: true, search: st };
}

function fireSearch_(bean) {
  var props = PropertiesService.getScriptProperties();
  var known = { beanId: bean.id, name: String(bean.name || '').slice(0, 120), roaster: String(bean.roaster || '').slice(0, 120) };
  try {
    var res = UrlFetchApp.fetch(props.getProperty('SUCHE_URL'), {
      method: 'post', contentType: 'application/json', muteHttpExceptions: true,
      headers: { Authorization: 'Bearer ' + props.getProperty('SUCHE_TOKEN'), 'anthropic-version': '2023-06-01',
                 'anthropic-beta': 'experimental-cc-routine-2026-04-01' },
      payload: JSON.stringify({ text: JSON.stringify(known) })
    });
    if (res.getResponseCode() === 200) return true;
    console.error('Suche nicht gestartet: ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 300));
  } catch (err) { console.error('Suche nicht gestartet: ' + err); }
  return false;
}

function searchSheet_(ss) {
  var sh = ss.getSheetByName(SEARCH_SHEET);
  if (!sh) {
    sh = ss.insertSheet(SEARCH_SHEET);
    sh.getRange(1, 1, 1, SEARCH_COLUMNS.length).setValues([SEARCH_COLUMNS]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

/**
 * Übernimmt fertige Ergebnisse. updatedAt bleibt absichtlich gleich: So gewinnt eine Änderung,
 * die gleichzeitig auf dem iPhone entsteht, und die App holt sich die neuen Felder trotzdem.
 */
function applySearchResults_(ss) {
  var sh = ss.getSheetByName(SEARCH_SHEET);
  if (!sh || sh.getLastRow() < 2) return;
  var head = headers_(sh), doneCol = head.indexOf('uebernommen');
  if (doneCol === -1) return;
  var rows = sh.getRange(2, 1, sh.getLastRow() - 1, head.length).getValues();
  if (!rows.some(function (r) { return r[0] !== '' && r[doneCol] === ''; })) return;

  var beans = ensureSheetFast_(ss, 'Beans'), h = headers_(beans), n = beans.getLastRow() - 1;
  var table = n > 0 ? beans.getRange(2, 1, n, h.length).getValues() : [], st = searchState_();
  rows.forEach(function (raw, i) {
    if (raw[0] === '' || raw[doneCol] !== '') return;
    var res = {}; head.forEach(function (k, c) { res[k] = raw[c]; });
    var id = String(res.beanId).trim(), at = -1, note = 'keine passende Sorte';
    table.forEach(function (b, j) { if (String(b[h.indexOf('id')]) === id) at = j; });
    if (at >= 0) {
      var found = cleanResult_(res), filled = 0;
      if (found.infoSource) {
        SEARCH_FIELDS.forEach(function (k) {
          var c = h.indexOf(k);
          if (c === -1 || found[k] === '' || table[at][c] !== '') return;
          table[at][c] = found[k]; filled++;
          var cell = beans.getRange(at + 2, c + 1);
          if (typeof found[k] === 'string') cell.setNumberFormat('@');
          cell.setValue(found[k]);
        });
        if (filled) { table[at][h.indexOf('infoAt')] = Date.now(); beans.getRange(at + 2, h.indexOf('infoAt') + 1).setValue(table[at][h.indexOf('infoAt')]); }
        delete st[id];
        note = 'ja, ' + filled + ' Felder';
      } else {
        st[id] = { at: Date.now(), n: SEARCH_TRIES, s: 'nichts' };
        note = 'nichts gefunden';
      }
    }
    sh.getRange(i + 2, doneCol + 1).setValue(note);
  });
  saveSearchState_(st);
}

/** Ergebnisse kommen aus dem Netz: nur erwartete Werte durchlassen, keine Formeln. */
function cleanResult_(res) {
  var out = {};
  SEARCH_FIELDS.forEach(function (k) {
    out[k] = String(res[k] === null || res[k] === undefined ? '' : res[k]).replace(/\s+/g, ' ').trim().replace(/^[=+@\-–]+\s*/, '').slice(0, 300);
  });
  if (['washed', 'natural', 'honey', 'anaerob', 'mix'].indexOf(out.process) === -1) out.process = '';
  var level = Math.round(Number(out.roastLevel));
  out.roastLevel = level >= 1 && level <= 5 ? level : '';
  ['infoSource', 'imageUrl'].forEach(function (k) {
    var u = String(res[k] || '').trim();
    out[k] = /^https:\/\/[^\s"'<>]{4,1500}$/i.test(u) ? u : '';
  });
  if (String(res.status || '').trim().toLowerCase() === 'nichts') out.infoSource = '';
  // Ohne Bildadresse reicht die Produktseite, image_ liest das Bild dort aus
  if (out.infoSource && !out.imageUrl) out.imageUrl = out.infoSource;
  return out;
}

/* ------------------------------------------------------------------ */
/* Vorschläge für neue Sorten. Jede Nacht wird geprüft, ob die offenen  */
/* Packungen zur Neige gehen. Nur dann liest das Script die Sorten-     */
/* listen der Shops, vergleicht sie mit deinen Noten und legt eine      */
/* Runde aus EINEM Shop ins Blatt „Vorschlaege“. Ganz ohne Claude.      */
/* ------------------------------------------------------------------ */

var TIP_TABLE = 'Vorschlaege';
var TIP_LOW_G = 100;          // ab so wenig Rest kommt eine neue Runde
var TIP_PAUSE_DAYS = 14;      // höchstens alle zwei Wochen von selbst
var TIP_MAX_EUR = 16;         // Obergrenze, umgerechnet auf 250 g
var TIP_HOUR = 5;
// ship: Versand in Euro, free: ab diesem Bestellwert versandfrei (Stand 29.12.2026)
var TIP_SHOPS = [
  { name: 'Kaffeehaus Lübeck', url: 'https://kaffeehaus-luebeck.de', ship: 4.9, free: 50 },
  { name: 'Kaffeemacher', url: 'https://kaffeemacher.de', ship: 4.9, free: 75 },
  { name: 'Hanseatic Coffee Roasters', url: 'https://hanseatic-coffee.com', ship: 3.95, free: 39 },
  { name: 'Alrighty', url: 'https://alrighty.coffee', ship: 4.9, free: 49 }
];

// Wort in der Beschreibung → Anzeige und Geschmacksrichtung
var TIP_WORDS = [
  [/nuss-?nougat/i, 'Nuss-Nougat', 'suess'], [/nougat/i, 'Nougat', 'suess'], [/karamell?|caramel/i, 'Karamell', 'suess'], [/toffee/i, 'Toffee', 'suess'],
  [/marzipan/i, 'Marzipan', 'suess'], [/vanill/i, 'Vanille', 'suess'], [/honig|honey(?! process)/i, 'Honig', 'suess'], [/kandis/i, 'Kandis', 'suess'],
  [/milchschoko|milk chocolate/i, 'Milchschokolade', 'schoko'], [/(zartbitter|bitter|dunkle )schoko|dark chocolate/i, 'dunkle Schokolade', 'schoko'], [/schoko|chocolat|marmorkuchen/i, 'Schokolade', 'schoko'], [/kakao|cocoa/i, 'Kakao', 'schoko'],
  [/haselnuss|hazelnut/i, 'Haselnuss', 'nuss'], [/walnuss|walnut/i, 'Walnuss', 'nuss'], [/mandel|almond/i, 'Mandel', 'nuss'], [/n[uü]ss(?!-?nougat)|\bnuts?\b|nutty|macadamia|maroni|kastanie/i, 'Nuss', 'nuss'],
  [/kirsch(?!e?n? geschält)|cherry/i, 'Kirsche', 'frucht'], [/beere|\bberr/i, 'Beeren', 'frucht'], [/steinfr[uü]cht|pflaume|plum/i, 'Steinfrucht', 'frucht'], [/pfirsich|aprikose|traube|apfel|tamarinde|peach|apricot/i, 'helle Früchte', 'frucht'], [/trockenfr|dattel|dried fruit/i, 'Trockenfrüchte', 'frucht'], [/fruchtig|fruchtnote|fruity|fresh fruit/i, 'fruchtig', 'frucht'],
  [/zitr|citrus|limon|limette|orange|grapefruit|bergamot|lemon/i, 'Zitrus', 'zitrus'], [/bl[uü]te|floral|flower|jasmin|veilchen|blumig/i, 'blumig', 'zitrus'],
  [/rauch|smoky/i, 'rauchig', 'wuerzig'], [/w[uü]rz|spic[ey]|zimt|erdig|earthy/i, 'würzig', 'wuerzig'], [/malz|malt/i, 'Malz', 'wuerzig']
];
var TIP_TRAIT_TEXT = { suess: 'Süße Noten', nuss: 'Nussige Noten', schoko: 'Schokolade', frucht: 'Fruchtige Noten', wuerzig: 'Würzige Noten',
                       natural: 'Natural aufbereitete Sorten', washed: 'Gewaschene Sorten' };
var TIP_COUNTRIES = ['Äthiopien', 'Brasilien', 'Burundi', 'China', 'Costa Rica', 'Ecuador', 'El Salvador', 'Guatemala', 'Honduras', 'Indien', 'Indonesien', 'Jamaika',
                     'Kamerun', 'Kenia', 'Kolumbien', 'Kongo', 'Kuba', 'Mexiko', 'Nepal', 'Nicaragua', 'Panama', 'Papua-Neuguinea', 'Peru', 'Ruanda', 'Sumatra', 'Tansania', 'Uganda', 'Vietnam'];

/** Läuft jede Nacht über den Auslöser, den `setup` anlegt. */
function nightlySuggest() { suggest_(false); }

/** Zum Ausprobieren im Editor: sucht sofort eine neue Runde. */
function testSuggest() { Logger.log(JSON.stringify(suggest_(true))); }

function suggestTrigger_() {
  var there = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'nightlySuggest'; });
  if (!there) ScriptApp.newTrigger('nightlySuggest').timeBased().everyDays(1).atHour(TIP_HOUR).inTimezone('Europe/Berlin').create();
}

function tipState_() { return JSON.parse(PropertiesService.getScriptProperties().getProperty('TIPPS_STAND') || '{}'); }

function suggest_(byHand) {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), now = Date.now(), state = tipState_();
  if (byHand && state.running && now - state.running < 5 * 60000) return { ok: false, error: 'Die Suche läuft schon' };
  var beans = readTable_(ensureSheetFast_(ss, 'Beans')), shots = readTable_(ensureSheetFast_(ss, 'Shots'));
  if (!byHand) {
    var rest = tipStock_(beans, readTable_(ensureSheetFast_(ss, 'Bags')), shots, now);
    if (!rest || rest.grams > TIP_LOW_G || (state.at && now - state.at < TIP_PAUSE_DAYS * 86400000)) return { ok: true, added: 0 };
  }
  var props = PropertiesService.getScriptProperties();
  state.running = now; props.setProperty('TIPPS_STAND', JSON.stringify(state));
  try {
    // Shops ohne Sperre lesen, damit die App währenddessen abgleichen kann
    var lists = [], failed = 0;
    TIP_SHOPS.forEach(function (shop) {
      try { lists.push({ shop: shop, products: tipProducts_(shop) }); } catch (err) { failed++; console.error('Shop ' + shop.name + ': ' + err); }
    });
    if (!lists.length) return { ok: false, error: 'Die Shops sind gerade nicht erreichbar' };
    var old = readTable_(ensureSheetFast_(ss, TIP_TABLE));
    var rows = tipRound_(lists, beans, shots, old, state.shop, now);
    if (rows.length) {
      var lock = LockService.getScriptLock();
      lock.waitLock(30000);
      try { upsertRows_(ensureSheetFast_(ss, TIP_TABLE), rows); SpreadsheetApp.flush(); } finally { lock.releaseLock(); }
      state.at = now; state.shop = rows[0].shop;
    }
    return { ok: true, added: rows.length, failed: failed };
  } finally {
    delete state.running; props.setProperty('TIPPS_STAND', JSON.stringify(state));
  }
}

function tipProducts_(shop) {
  var all = [];
  for (var page = 1; page <= 6; page++) {
    var res = UrlFetchApp.fetch(shop.url + '/products.json?limit=250&page=' + page, { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('Antwort ' + res.getResponseCode());
    var list = JSON.parse(res.getContentText()).products || [];
    all = all.concat(list);
    if (list.length < 250) break;
  }
  return all;
}

/** Geschätzter Rest der Packungen, die gerade in Gebrauch sind. Gleich gerechnet wie Logic.stock in der App. */
function tipStock_(beans, bags, shots, now) {
  var live = {}, day = 86400000, grams = 0, found = false;
  beans.forEach(function (b) { if (!b.deleted && !b.archived) live[b.id] = true; });
  shots = shots.filter(function (s) { return !s.deleted; });
  bags.forEach(function (g) {
    if (g.deleted || g.status === 'leer' || !live[g.beanId]) return;
    var used = 0, last = 0, made = new Date(g.createdAt).getTime() || 0;
    shots.forEach(function (s) {
      var t = new Date(s.createdAt).getTime() || 0;
      if (s.beanId !== g.beanId || (s.bagId ? s.bagId !== g.id : t < made)) return;
      used += Number(s.doseIn) || 0; last = Math.max(last, t);
    });
    if (last ? now - last > 14 * day : now - made > 30 * day) return;
    found = true; grams += Math.max(0, (Number(g.weightG) || 250) - used);
  });
  if (!found) return null;
  var doses = shots.filter(function (s) { return Number(s.doseIn) > 0; }).sort(function (a, b) { return a.createdAt < b.createdAt ? 1 : -1; })
    .slice(0, 10).map(function (s) { return Number(s.doseIn); }).sort(function (a, b) { return a - b; });
  return { grams: Math.round(grams), shots: Math.floor(grams / (doses.length ? doses[Math.floor(doses.length / 2)] : 18)) };
}

/* ---- Geschmack: Wie weit hebt oder senkt ein Merkmal deine Note? ---- */

function tipRobusta_(text) {
  var t = String(text || ''), m = t.match(/(\d+)\s*%\s*(?:\w+\s+)?(robusta|conilon|canephora)/i);
  if (m) return +m[1];
  m = t.match(/(\d+)\s*%\s*(?:\w+\s+)?arabica/i); if (m) return 100 - m[1];
  if (/überwiegend robusta|hoher robusta/i.test(t)) return 70;
  if (/1\/3 robusta/i.test(t)) return 33;
  if (/robusta|canephora/i.test(t) && !/arabica/i.test(t)) return 100;
  return /arabica/i.test(t) && !/robusta/i.test(t) ? 0 : null;
}

function tipWords_(text) {
  var rest = String(text || ''), out = [];
  TIP_WORDS.forEach(function (w) {
    var at = rest.search(w[0]); if (at < 0) return;
    // Oberbegriff nicht zusätzlich nennen, wenn schon die genaue Art da ist
    if ((w[1] === 'Schokolade' || w[1] === 'Nuss' || w[1] === 'Nougat') && out.some(function (o) { return o.t === w[2] && /schoko|nuss|nougat|mandel/i.test(o.w); })) return;
    out.push({ at: at, w: w[1], t: w[2] });
  });
  return out.sort(function (a, b) { return a.at - b.at; });
}

function tipTraits_(words, process, robusta) {
  var t = {};
  words.forEach(function (w) { t[w.t] = true; });
  if (process === 'natural' || process === 'washed') t[process] = true;
  if (robusta !== null) t[robusta > 50 ? 'rob3' : robusta > 25 ? 'rob2' : robusta > 0 ? 'rob1' : 'rob0'] = true;
  return Object.keys(t);
}

function tipProfile_(beans, shots) {
  var best = {}, rated = [], sum = 0, g = {};
  shots.forEach(function (s) { var r = Number(s.rating); if (!s.deleted && r > 0) best[s.beanId] = Math.max(best[s.beanId] || 0, r); });
  beans.forEach(function (b) {
    if (b.deleted || !best[b.id]) return;
    rated.push({ name: String(b.name), score: best[b.id], traits: tipTraits_(tipWords_(b.roasterNotes), b.process, tipRobusta_(b.composition)) });
    sum += best[b.id];
  });
  var mean = rated.length ? sum / rated.length : 0;
  rated.forEach(function (r) { r.traits.forEach(function (t) { (g[t] = g[t] || []).push(r.score - mean); }); });
  var effect = {};
  // Wenige Sorten zählen weniger: +5 im Nenner dämpft Zufallstreffer
  Object.keys(g).forEach(function (t) { effect[t] = g[t].reduce(function (a, b) { return a + b; }, 0) / (g[t].length + 5); });
  return { mean: mean, effect: effect, rated: rated };
}

/* ---- Produkte der Shops lesen ---- */

function tipPlain_(html) {
  return String(html || '').replace(/<(style|script)[\s\S]*?<\/\1>/gi, ' ').replace(/<(br|\/p|\/li|\/div|\/h\d|\/tr|\/td|\/strong)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&[a-z]+;|&#\d+;/gi, ' ')
    .replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}

function tipClean_(s, max) { return String(s || '').replace(/\s+/g, ' ').trim().replace(/^[=+@\-–]+\s*/, '').slice(0, max || 200); }

function tipKey_(s) {
  return String(s || '').toLowerCase().replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/kaffeeroesterei|kaffeerosterei|kaffeehaus|espresso|kaffee|caffe|cafe|coffee|roasters?|bohnen?|blend|organic|\bbio\b|drago/g, '').replace(/[^a-z0-9]/g, '').replace(/(.)\1+/g, '$1');
}
function tipSame_(a, b) {
  if (!a || !b) return false;
  var s = a.length < b.length ? a : b, l = s === a ? b : a;
  if (a === b || (s.length >= 4 && l.indexOf(s) !== -1)) return true;
  if (s.length < 8 || l.length - s.length > 1) return false;
  for (var i = 0, j = 0, miss = 0; i < s.length && j < l.length; i++, j++) if (s[i] !== l[j]) { if (++miss > 1) return false; if (l.length > s.length) i--; }
  return true;
}

function tipVariant_(p) {
  var hits = (p.variants || []).map(function (v) {
    var t = String(v.title || ''), one = /^default title$/i.test(t);
    if (!v.available || /gemahlen|ground|siebtr|herdkocher|bialetti|chemex|filter|french|stempel|moka|vollautomat|aeropress/i.test(t.replace(/ganze bohnen?|bohnen?/i, ''))) return null;
    var m = /(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i.exec(one ? p.title + ' ' + String(p.handle).replace(/-/g, ' ') : t) || /(\d+(?:[.,]\d+)?)\s*(kg|g)\b/i.exec(p.title);
    var g = m ? parseFloat(m[1].replace(',', '.')) * (m[2].toLowerCase() === 'kg' ? 1000 : 1) : 0, price = Number(v.price);
    return g >= 200 && g <= 500 && price > 0 ? { g: g, price: price } : null;
  }).filter(Boolean).sort(function (a, b) { return Math.abs(a.g - 250) - Math.abs(b.g - 250); });
  return hits[0] || null;
}

function tipParse_(p, shop) {
  var tags = [].concat(p.tags || []).join(' '), title = String(p.title || ''), kind = title + ' ' + (p.product_type || '') + ' ' + tags;
  if (/decaf|entkoff|low ?caf|koffeinfrei|filterkaffee|\bsets?\b|paket|\babo\b|gutschein|kapsel|capsule|\bpads?\b|\bpods\b|gemahlen|\bground\b|tasse|instant|geschenkset|rohkaffee|probier|t-shirt|\bkurs\b|waage|m[uü]hle|zubeh/i.test(title + ' ' + (p.product_type || '') + ' ' + p.handle)) return null;
  if (!/espresso/i.test(kind)) return null;
  var text = tipPlain_(p.body_html), v = tipVariant_(p);
  if (!v || v.price / v.g * 250 > TIP_MAX_EUR) return null;

  var label = /(?:^|\n)(?:geschmack|aroma|aromen)\s*:?\s*\n?\s*([^\n]{3,120})/i.exec(text), words = tipWords_(label && label[1]);
  if (!words.length) words = tipWords_(text.slice(0, 700));
  var comp = /(\d+\s*%\s*(?:\w+\s+)?arabica)[^\n%\d]{0,12}(\d+\s*%\s*(?:\w+\s+)?robusta)/i.exec(text) || /()(100\s*%\s*(?:arabica|robusta))/i.exec(text), robusta = tipRobusta_(comp ? comp[0] : text.slice(0, 900));
  // Mischung nur in Worten beschrieben, z. B. „und einem Hauch Robusta“
  var some = !comp && /arabica/i.test(text) && /(hauch|dezente[rnm]?|etwas|wenig|klein\w*)( anteil)?( an)? robusta/i.test(text);
  if (some) robusta = 15;
  if (!words.length || (robusta === null && words.length < 2)) return null;
  var nat = /\bnaturals?\b|trocken aufbereitet/i.test(text), wash = /gewaschen|\bwashed\b/i.test(text);
  var from = /(?:^|\n)herkunft[^\n:]*:?\s*\n?([^\n]+)/i.exec(text), where = from ? from[1] : text.slice(0, 900);
  var origin = TIP_COUNTRIES.filter(function (c) { return where.indexOf(c) !== -1 || title.indexOf(c) !== -1; });
  var head = text.slice(0, 400);
  var roast = /hell-?\s?mittlere r/i.test(head) ? 2 : /mittel-?\s?(kräftige|dunkle) r/i.test(head) ? 4 : /mittlere r[öo]st/i.test(head) ? 3 : /(dunkle|dunkleren?|kräftige) r[öo]st/i.test(head) ? 5 : /helle r[öo]st/i.test(head) ? 1 : '';
  var quoted = /["„“»]([^"“”«]{3,60})["“”«]/.exec(title), name = quoted ? quoted[1] : title.split(/,| \| | [-–] /)[0];
  name = name.trim().replace(/^espresso\s+(?=\S)|(\S)\s+espresso$/i, '$1');
  name = name.charAt(0).toUpperCase() + name.slice(1);
  var img = p.images && p.images[0] && String(p.images[0].src || '');
  return {
    name: tipClean_(name, 80), roaster: shop.name, origin: origin.join(', '),
    process: nat && wash ? 'mix' : nat ? 'natural' : wash ? 'washed' : '', roastLevel: roast,
    composition: comp ? tipClean_((comp[1] ? comp[1] + ', ' : '') + comp[2]).replace(/(\d)\s*%/g, '$1 %') : some ? 'Arabica mit etwas Robusta' : robusta === 0 ? 'Arabica' : robusta === 100 ? 'Robusta' : '',
    roasterNotes: words.slice(0, 5).map(function (w) { return w.w; }).join(', '), infoSource: shop.url + '/products/' + encodeURIComponent(p.handle),
    imageUrl: /^https:\/\/[^\s"'<>]+$/.test(img) ? img + (img.indexOf('?') === -1 ? '?' : '&') + 'width=600' : '',
    weightG: v.g, priceEur: v.price, words: words, robusta: robusta
  };
}

/** Wählt den Shop mit den besten Treffern: zwei passende Sorten, dazu höchstens ein Experiment. */
function tipRound_(lists, beans, shots, old, lastShop, now) {
  var prof = tipProfile_(beans, shots), seen = [], urls = {};
  if (prof.rated.length < 5) return [];
  beans.filter(function (b) { return !b.deleted; }).concat(old).forEach(function (b) {
    // Mit und ohne Rösterei vergleichen, die Namen in der App sind mal so, mal so
    var full = tipKey_(b.name), r = tipKey_(b.roaster);
    if (full) seen.push({ k: full, r: r });
    if (b.infoSource) urls[String(b.infoSource).replace(/^https:\/\/(www\.)?/, '').replace(/\/(de|en)\//, '/').split('?')[0]] = true;
  });
  var known = function (t) {
    if (urls[t.infoSource.replace(/^https:\/\/(www\.)?/, '')]) return true;
    var k = tipKey_(t.name), r = tipKey_(t.roaster);
    return seen.some(function (s) {
      var sameRoaster = !s.r || !r || tipSame_(s.r, r) || s.k.indexOf(r) !== -1;
      return sameRoaster && (tipSame_(s.k, k) || (!!r && k.replace(r, '') && tipSame_(s.k.replace(r, ''), k.replace(r, ''))));
    });
  };
  var rounds = lists.map(function (l) {
    var names = {};
    var c = l.products.map(function (p) { try { return tipParse_(p, l.shop); } catch (err) { return null; } }).filter(function (t) {
      if (!t || (t.robusta !== null && t.robusta > 50) || t.roastLevel === 1 || t.words.some(function (w) { return w.t === 'zitrus'; }) || known(t)) return false;
      var k = tipKey_(t.roaster + t.name); if (names[k]) return false; return (names[k] = true);
    });
    c.forEach(function (t) {
      t.traits = tipTraits_(t.words, t.process, t.robusta);
      t.score = prof.mean + t.traits.reduce(function (s, x) { return s + (prof.effect[x] || 0); }, 0);
    });
    c.sort(function (a, b) { return b.score - a.score; });
    // Nicht zwei Sorten mit genau demselben Geschmack in einer Runde
    var pick = [], fresh = function (t) { return !pick.some(function (x) { return x.roasterNotes === t.roasterNotes; }); };
    c.forEach(function (t) { if (pick.length < 2 && t.score >= prof.mean && fresh(t)) pick.push(t); });
    var tryOut = c.filter(function (t) { return fresh(t) && t.score >= prof.mean - 0.6; })[0];
    if (pick.length && tryOut) { tryOut.experiment = true; pick.push(tryOut); }
    var top = pick.filter(function (t) { return !t.experiment; });
    return { shop: l.shop, pick: pick, value: top.length ? top.reduce(function (s, t) { return s + t.score; }, 0) / top.length + (pick.length > 1 ? 0.5 : 0) - (l.shop.name === lastShop ? 1 : 0) : -99 };
  }).filter(function (r) { return r.pick.length; }).sort(function (a, b) { return b.value - a.value; });
  if (!rounds.length) return [];
  var win = rounds[0], iso = new Date(now).toISOString();
  return win.pick.map(function (t, i) {
    return { id: 'tip_' + now.toString(36) + '_' + i, round: iso, shop: win.shop.name, roaster: t.roaster, name: t.name, origin: t.origin, process: t.process, roastLevel: t.roastLevel,
      composition: t.composition, roasterNotes: t.roasterNotes, infoSource: t.infoSource, imageUrl: t.imageUrl, priceEur: t.priceEur, weightG: t.weightG,
      shipEur: win.shop.ship === undefined ? '' : win.shop.ship, freeFromEur: win.shop.free === undefined ? '' : win.shop.free, reason: tipReason_(t, prof), experiment: !!t.experiment,
      status: 'neu', beanId: '', createdAt: iso, updatedAt: now, deleted: false };
  });
}

function tipReason_(t, prof) {
  var ups = t.traits.filter(function (x) { return TIP_TRAIT_TEXT[x] && prof.effect[x] > 0; }).sort(function (a, b) { return prof.effect[b] - prof.effect[a]; });
  if (!ups.length) return 'Eher ein Experiment: Diese Richtung hast du noch selten bewertet.';
  var like = prof.rated.filter(function (r) { return r.traits.indexOf(ups[0]) !== -1; }).sort(function (a, b) {
    var common = function (r) { return r.traits.filter(function (x) { return t.traits.indexOf(x) !== -1; }).length; };
    return (b.score + common(b) * 0.5) - (a.score + common(a) * 0.5);
  })[0];
  var many = ups[0] !== 'schoko', s = TIP_TRAIT_TEXT[ups[0]] + (many ? ' liegen dir.' : ' liegt dir.');
  if (like && like.score >= 8) s += ' Ähnlich ist ' + like.name + ', deine Note ' + String(like.score).replace('.', ',') + '.';
  return s + (t.experiment ? ' Insgesamt weicht die Sorte von deinen Favoriten ab, also eher ein Experiment.' : '');
}
