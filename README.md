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
- **Neue Bohne einstellen:** Bohne öffnen, **„Dial-In starten“**. Die Empfehlung steht im Fenster, sobald du den nächsten Shot erfasst. Sie steuert zuerst über den Mahlgrad. Liegt ein Mahlgrad unter und der nächste über der Zielzeit, kommt die Bohnenmenge dazu (17,5 bis 18,5 g). Wenn es passt: **„Dial-In beenden, Rezept passt“**, dann wird der beste Shot dein Rezept.
- **Startseite:** Bohne öffnen und ganz unten „Auf der Startseite“ aufklappen und wählen: Hauptbohne, auch zeigen oder nicht zeigen.
- **Shot ändern oder löschen:** Shot antippen. Gelöschtes bleibt mit „Rückgängig“ stehen, bis du die Ansicht verlässt.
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

Seit 29.12.2026 lässt sich der erste Tropfen auch **je Shot** anpassen: im Shot-Fenster unter der Uhr, vorgegeben ist der Wert der Maschine. Der angepasste Wert gilt nur für diesen Shot (Spalte `firstDropS`).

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

## Bilder und Suche nach neuen Sorten (29.12.2026)

**Bilder:** Die App zeigt zu jeder Sorte die Packung. Das Script holt jedes Bild einmal und legt es privat in deinem Drive-Ordner **„Espresso Bilder“** ab, danach liegt es auf dem iPhone und ist auch ohne Netz da. In der Bohne unter **„Bild ändern“** nimmst du ein eigenes Foto oder fügst den Link zur Produktseite ein.

**Suche:** Legst du eine neue Bohne an, startet das Script einmal eine kleine Claude-Aufgabe mit Haiku. Sie sucht Röster, Herkunft, Geschmack und Bild. Gefüllt werden nur leere Felder, deine Angaben bleiben stehen. Ohne neue Bohne läuft nichts.

### Teil 1: Script aktualisieren (Rechner, etwa 5 Minuten), danach kommen die Bilder

1. Sheet „Espresso DB“ öffnen → **Erweiterungen → Apps Script**.
2. Den alten Code komplett löschen, den neuen aus [`backend/Code.gs`](https://github.com/moldenbu/espresso-dialin/blob/main/backend/Code.gs) einfügen, speichern.
3. **Sofort** oben im Auswahlfeld **`setup`** wählen → **„Ausführen“** → Berechtigungen bestätigen (alle Häkchen, neu ist „Verbindung zu einem externen Dienst“). Ohne die Bestätigung kann das nächtliche Backup scheitern.
4. **Bereitstellen → Bereitstellungen verwalten → ✏️ Bearbeiten → Version: „Neue Version“ → Bereitstellen.** Die URL und der Token bleiben gleich.
5. App auf dem iPhone öffnen. Die Bilder kommen nach und nach, etwa eine Minute lang.

### Teil 2: Suchaufgabe anlegen (Rechner, etwa 5 Minuten)

1. [claude.ai/code/routines](https://claude.ai/code/routines) öffnen und eine neue Routine anlegen, Name zum Beispiel „Neue Kaffeesorte nachschlagen“.
2. Als Anweisung den Text aus [`backend/SUCHAUFGABE.md`](https://github.com/moldenbu/espresso-dialin/blob/main/backend/SUCHAUFGABE.md) einfügen. `DEINE_SHEET_ID` durch die Kennung deines Sheets ersetzen: Sie steht in der Adresse des Sheets zwischen `/d/` und `/edit`.
3. Modell: **Haiku**. Connectors: nur **Google Sheets** behalten. Kein Repository nötig.
4. Als Auslöser **API** wählen, speichern und den Token erzeugen. Er wird nur einmal angezeigt.
5. In Apps Script links **Projekteinstellungen** (Zahnrad) → **Script-Eigenschaften** → zwei Eigenschaften hinzufügen und speichern:
   - `SUCHE_URL`: die Adresse der Routine, endet auf `/fire`
   - `SUCHE_TOKEN`: der Token, beginnt mit `sk-ant-`
6. Im Editor **`testSearch`** ausführen. Im Protokoll steht **„Suche lässt sich starten.“**

Der Token gehört nur in die Script-Eigenschaften, nie in den Code oder in dieses öffentliche Repository.

## Vorschläge für neue Sorten (29.12.2026)

Geht dein Kaffee zur Neige (etwa 100 g Rest), sucht das Script nachts zwischen 5 und 6 Uhr bis zu drei neue Espressosorten aus **einem** Shop heraus, passend zu deinen Noten. Sie stehen dann auf Start unter der Hauptbohne, höchstens alle zwei Wochen neu. Alle Vorschläge bleiben in der Liste (Tab **Bohnen → „Vorschläge für neue Sorten“**), dort startest du mit **„Neue Sorten suchen“** auch selbst eine Suche. **„Übernehmen“** legt die Sorte mit den Angaben der Rösterei samt Packung an, danach kannst du gleich einen Shot erfassen. Das läuft ohne Claude.

Gelesen werden Kaffeehaus Lübeck, Kaffeemacher, Hanseatic Coffee Roasters und Alrighty. Weggelassen werden Zitrus und Blumiges, mehr als 50 % Robusta, entkoffeinierte und gemahlene Sorten, Packungen über 500 g und alles über 16 € je 250 g. Die Liste der Shops steht in `backend/Code.gs` unter `TIP_SHOPS`.

Einmalig einrichten (Rechner, etwa 5 Minuten):

1. Sheet „Espresso DB“ öffnen → **Erweiterungen → Apps Script**.
2. Den alten Code komplett löschen, den neuen aus [`backend/Code.gs`](https://github.com/moldenbu/espresso-dialin/blob/main/backend/Code.gs) einfügen, speichern.
3. Oben im Auswahlfeld **`setup`** wählen → **„Ausführen“**, Berechtigungen bestätigen, falls Google fragt.
4. **Bereitstellen → Bereitstellungen verwalten → ✏️ Bearbeiten → Version: „Neue Version“ → Bereitstellen.** Die URL und der Token bleiben gleich.
5. App auf dem iPhone öffnen, **Bohnen → „Vorschläge für neue Sorten“ → „Neue Sorten suchen“**.

## Dublettenprüfung beim Anlegen (29.12.2026)

Beim Anlegen einer Bohne und in den Vorschlägen fragt die App nach, wenn es die Sorte wohl schon gibt. Verglichen wird der Name ohne Rösterei und ohne Füllwörter, Tippfehler sind erlaubt. Mit „Ja“ öffnest du die vorhandene Sorte oder legst dort die neue Packung an, mit „Nein“ entsteht eine eigene Sorte. Die Regeln stehen in `docs/logic.js` (`findTwin`). Am Google-Script ändert sich nichts.
