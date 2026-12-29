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
              'roastAgeDays', 'source', 'updatedAt', 'deleted']
};

// Spalten, die Google Sheets nicht in Datum/Zahl umwandeln darf.
var TEXT_COLUMNS = ['id', 'beanId', 'bagId', 'sessionId', 'grinderId', 'machineId', 'referenceShotId',
                    'bestShotId', 'roastDate', 'openedDate', 'createdAt', 'startedAt',
                    'endedAt', 'flavors', 'name', 'roaster', 'notes'];

var BOOL_COLUMNS = ['active', 'decaf', 'isDailyDriver', 'archived', 'inUse', 'deleted'];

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
           features: { images: true, search: searchReady_() }, search: search };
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
