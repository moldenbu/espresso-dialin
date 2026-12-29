# Espresso Dial-In – Einrichtung in 4 Schritten

Dauer: etwa 15 Minuten. Schritt 2 und 3 am Rechner, Schritt 1 und 4 am iPhone.

Am Ende hast du:
- die App unter **https://moldenbu.github.io/espresso-dialin/** auf dem iPhone-Homescreen,
- ein Google Sheet „Espresso DB“, in dem alle Bohnen und Shots stehen.

---

## Schritt 1: Alte Daten retten (iPhone, 1 Minute)

Deine Bohnen liegen bisher **nur auf dem iPhone**. Deshalb zuerst sichern:

1. Die **alte** Espresso-App vom Homescreen öffnen.
2. Unten auf **„Cloud & Backup“** tippen.
3. Auf **„📥 JSON-Backup“** tippen.
4. Im Fenster **„Laden“** bzw. **„In Dateien sichern“** wählen und z. B. in **iCloud Drive** speichern.
   Die Datei heißt `espresso-backup-2026-12-….json`.

⚠️ In der alten App **nicht** auf „Auf Start-Bohnen zurücksetzen“ tippen.

---

## Schritt 2: Webseite freischalten (Rechner, 2 Minuten)

GitHub zeigt die App nur an, wenn das Projekt öffentlich ist (im kostenlosen Konto). Im Code stehen **keine** Daten und **keine** Passwörter, das ist also unbedenklich.

1. Öffne **https://github.com/moldenbu/espresso-dialin/settings**
2. Ganz nach unten scrollen bis **„Danger Zone“** → **„Change visibility“** → **„Change to public“** → bestätigen.
3. Links im Menü auf **„Pages“** klicken.
4. Bei **„Source“**: **„Deploy from a branch“** auswählen.
5. Bei **„Branch“**: **`main`** und daneben den Ordner **`/docs`** wählen → **„Save“**.
6. 1–2 Minuten warten, Seite neu laden. Oben steht dann *„Your site is live at https://moldenbu.github.io/espresso-dialin/“*.

---

## Schritt 3: Google Sheet als Datenbank (Rechner, 5–7 Minuten)

### 3a. Sheet anlegen
1. Öffne **https://sheets.new** (legt ein leeres Google Sheet an).
2. Oben links auf „Unbenannte Tabelle“ klicken und **„Espresso DB“** nennen.

### 3b. Code einfügen
1. Im Sheet oben: **Erweiterungen → Apps Script**. Ein neuer Tab öffnet sich.
2. Dort steht etwas wie `function myFunction() { }`. **Alles markieren und löschen.**
3. In einem anderen Tab öffnen: **https://github.com/moldenbu/espresso-dialin/blob/main/backend/Code.gs**
   Rechts oben über dem Code auf das **Kopieren-Symbol** („Copy raw file“) klicken.
4. Zurück im Apps-Script-Tab: **einfügen** (Cmd+V / Strg+V) → oben auf das **Speichern-Symbol** 💾.

### 3c. Einmal einrichten
1. Oben in der Leiste, neben „Ausführen“, steht ein Auswahlfeld mit einem Funktionsnamen. Dort **`setup`** wählen.
2. Auf **„▷ Ausführen“** klicken.
3. Es kommt **„Autorisierung erforderlich“** → **„Berechtigungen überprüfen“** → dein Google-Konto wählen.
4. Es kommt die Warnung **„Google hat diese App nicht überprüft“**. Das ist normal, es ist dein eigenes Script:
   **„Erweitert“** → **„Zu Unbenanntes Projekt wechseln (unsicher)“** → **„Zulassen“**.
5. Unten erscheint das **Ausführungsprotokoll** mit einer Zeile
   `API-Token für die App: 3f9a…` → diesen langen Code **kopieren** und kurz z. B. in die Notizen-App legen.
6. Wechsle zurück zum Sheet-Tab: Unten sind jetzt die Blätter **Equipment, Beans, Bags, Sessions, Shots** angelegt.

### 3d. Als Web-App veröffentlichen
1. Im Apps-Script-Tab rechts oben: **„Bereitstellen“ → „Neue Bereitstellung“**.
2. Links beim Zahnrad ⚙️ **„Web-App“** auswählen.
3. Einstellen:
   - Beschreibung: `Espresso`
   - **Ausführen als: Ich**
   - **Zugriff: Jeder**
4. **„Bereitstellen“** klicken.
5. Es erscheint eine **Web-App-URL**, die auf **`/exec`** endet → **kopieren** und ebenfalls in die Notizen legen.

„Zugriff: Jeder“ heißt nicht, dass jeder deine Daten sieht: Ohne den Token aus 3c gibt das Script nichts heraus.

---

## Schritt 4: App aufs iPhone (3 Minuten)

### 4a. Installieren
1. Am iPhone in **Safari** öffnen: **https://moldenbu.github.io/espresso-dialin/**
2. Unten auf **Teilen** (Quadrat mit Pfeil) → **„Zum Home-Bildschirm“** → **„Hinzufügen“**.
3. Ab jetzt die App **immer über das neue Icon** starten (die Tasse auf dunklem Grund).

### 4b. Mit dem Sheet verbinden
1. In der App unten rechts auf **„Einstellungen“**.
2. **Web-App-URL**: die `/exec`-Adresse aus 3d einfügen.
3. **API-Token**: den Code aus 3c einfügen.
4. **„Verbindung speichern“** antippen. Oben rechts muss **„Im Sheet gespeichert“** stehen.

Tipp: URL und Token am Rechner in die Notizen-App schreiben, dann sind sie über iCloud direkt am iPhone zum Kopieren da.

### 4c. Alte Daten importieren
1. Weiter unten in den Einstellungen bei **„Import“** auf **„Datei auswählen“**.
2. Die Datei aus Schritt 1 wählen.
3. Es erscheint „… Einträge importiert“, die Bohnenliste ist wieder da.
4. Nach ein paar Sekunden stehen die Daten auch im Google Sheet.

### 4d. Mühle prüfen
Unter **Maschine und Mühle** ist **Varia VS3** mit Schrittweite **0,05** eingetragen, „Kleinere Zahl ist feiner“ ist aktiv. Passt das, musst du nichts tun.

**Fertig.** Das alte Homescreen-Icon kannst du löschen, sobald alles da ist.

---

## So benutzt du die App

- **Shot erfassen:** Auf Start oder Shots unten auf **„Shot erfassen“**. Die Werte stehen schon drin. Uhr zusammen mit der Pumpe starten, stoppen, Geschmack und Note antippen, speichern.
- **Neue Bohne einstellen:** Bohne öffnen, **„Dial-In starten“**. Die Empfehlung steht im Fenster, sobald du den nächsten Shot erfasst. Wenn es passt: **„Dial-In beenden, Rezept passt“**, dann wird der beste Shot dein Rezept.
- **Startseite:** Bohne öffnen und unter „Auf der Startseite“ wählen: Hauptbohne, auch zeigen oder nicht zeigen.
- **Shot ändern oder löschen:** Shot antippen. Gelöschtes lässt sich 10 Sekunden lang zurückholen.
- **Neue Packung:** Bohne öffnen, „Packungen“ aufklappen.
- Oben rechts siehst du den Stand: **„Im Sheet gespeichert“** = alles im Sheet, **„x noch offen“** = wird gleich gesendet, **„Offline“** = wird nachgeholt, sobald Netz da ist.
- Hell und dunkel folgt der Einstellung des iPhones. Das Design folgt der Coach-Guideline.

## Wenn etwas nicht klappt

| Anzeige | Ursache | Lösung |
|---|---|---|
| „Token falsch“ | Token nicht vollständig kopiert | In Apps Script erneut `setup` ausführen, Token neu kopieren |
| „Offline“ trotz Internet | URL falsch oder Zugriff nicht „Jeder“ | URL muss auf `/exec` enden; Bereitstellung prüfen (3d) |
| Seite zeigt 404 | Pages noch nicht aktiv | Schritt 2 prüfen, 2 Minuten warten |
| App zeigt alte Version | iPhone-Cache | App schließen und neu öffnen (zweimal) |

## Update: Zeit bis zum ersten Tropfen (18.12.2026)

Unter **Einstellungen → Maschine und Mühle** steht bei jeder Maschine **„Erster Tropfen nach“** (Profitec Go: 10 s voreingestellt). Die Stoppuhr zeigt damit erst den Vorlauf mit Countdown, dann die Fließzeit. Gespeichert wird die Gesamtzeit; in der App steht die Zeit ab dem ersten Tropfen.

Damit das Feld auch im Sheet landet, einmal den Code in Apps Script ersetzen (Code.gs wie in Schritt 3b neu kopieren und einfügen, speichern) und neu bereitstellen (siehe unten). Danach legt das Script neue Felder künftig selbst als Spalte an.

Wird `Code.gs` später geändert: **Bereitstellen → Bereitstellungen verwalten → ✏️ Bearbeiten → Version: „Neue Version“ → Bereitstellen.** Die URL bleibt gleich.

## Nächtliches Backup in Google Drive (25.12.2026)

Das Script kopiert jede Nacht zwischen 3 und 4 Uhr das ganze Sheet in den Drive-Ordner **„Espresso Backups“**. Die letzten 30 Tage bleiben vollständig erhalten, danach das Backup von jedem Monatsersten. Ältere landen im Papierkorb.

Einmalig einrichten (Rechner, etwa 5 Minuten):

1. Sheet „Espresso DB“ öffnen → **Erweiterungen → Apps Script**.
2. Den alten Code komplett löschen, den neuen aus [`backend/Code.gs`](https://github.com/moldenbu/espresso-dialin/blob/main/backend/Code.gs) einfügen, speichern.
3. Oben im Auswahlfeld **`setupBackup`** wählen → **„Ausführen“** → Berechtigungen bestätigen (alle Häkchen setzen). Im Protokoll steht danach **„Backup fertig: …“**.
4. **Bereitstellen → Bereitstellungen verwalten → ✏️ Bearbeiten → Version: „Neue Version“ → Bereitstellen.** Die URL bleibt gleich.
5. Auf dem iPhone die App ganz schließen und neu öffnen, dann in den Einstellungen bei der Google-Sheet-Verbindung einmal **„Verbindung speichern“** antippen. Damit gehen auch die Werte ins Sheet, die bisher nur auf dem iPhone lagen.

**Wiederherstellen:** Backup in Drive öffnen und die betroffenen Zeilen ins Sheet „Espresso DB“ kopieren. Dabei in der Spalte `updatedAt` einen höheren Wert als bisher eintragen, sonst überschreibt die App die Zeilen wieder.

## Wöchentliche Prüfung auf neue Sorten (29.12.2026)

Das Script prüft jeden Sonntag zwischen 18 und 19 Uhr, ob neue Sorten ohne Infoquelle im Sheet stehen. Nur dann kommt eine E-Mail an dich, jede Sorte wird einmal gemeldet. Die Prüfung läuft bei Google und verbraucht keine Claude-Usage. Auf die E-Mail hin schreibst du Claude im Projekt „Neue Sorten ergänzen“.

Einmalig einrichten (Rechner, etwa 3 Minuten):

1. Sheet „Espresso DB“ öffnen → **Erweiterungen → Apps Script**.
2. Den alten Code komplett löschen, den neuen aus [`backend/Code.gs`](https://github.com/moldenbu/espresso-dialin/blob/main/backend/Code.gs) einfügen, speichern.
3. Oben im Auswahlfeld **`setupBeanCheck`** wählen → **„Ausführen“** → Berechtigungen bestätigen (alle Häkchen setzen, neu ist das Senden von E-Mails). Im Protokoll steht danach **„Wöchentliche Prüfung ist eingerichtet.“**

Schritt 3 gleich nach dem Einfügen machen: Bis zur Bestätigung kann auch das nächtliche Backup an der neuen Berechtigung scheitern. Neu bereitstellen ist nicht nötig, in der App ändert sich nichts.

Anderer Zeitpunkt: oben im Code `BEAN_CHECK_DAY` und `BEAN_CHECK_HOUR` ändern, speichern und `setupBeanCheck` erneut ausführen.
