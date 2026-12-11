# AllPlan-API – Vertrag für den Client

Basis-URL: die Worker-URL, z. B. `https://allplan-api.<dein-name>.workers.dev`. Alle Pfade beginnen mit `/api/`.

## Allgemeines

- Anfragen und Antworten sind JSON (`Content-Type: application/json`). Antworten tragen `Cache-Control: no-store`.
- **CORS:** Nur Ursprünge aus `ALLOWED_ORIGINS` (die Adresse der App, z. B. `https://<dein-name>.github.io` –
  beim Deploy per GitHub Actions automatisch eingetragen –, dazu `http://localhost:5173` und `http://localhost:4173`). Andere Browser-Ursprünge bekommen `403`. Erlaubte Kopfzeilen: `Authorization`,
  `Content-Type`; Methoden: `GET, POST, PUT, OPTIONS`.
- **Fehler** haben immer die Form `{ "error": "Text auf Deutsch" }` (bei 409 zusätzlich `version` und `data`).
- Statuscodes: `400` ungültige Eingabe, `401` nicht angemeldet/Token abgelaufen, `403` Ursprung nicht erlaubt,
  `404` unbekannte Route, `405` falsche Methode, `409` Versionskonflikt, `413` zu groß, `429` zu viele
  Fehlversuche, `500` Serverfehler.
- Alle Routen außer `POST /api/login` und `GET /api/push/key` verlangen `Authorization: Bearer <token>`.
- Zeiten sind **Minuten ab Mitternacht** in der Server-Zeitzone `TIMEZONE` (Standard `Europe/Berlin`),
  Daten sind `YYYY-MM-DD`, Wochentage `0 = Montag` – wie im bestehenden Datenmodell.

## Authentifizierung

### `POST /api/login`

```json
{ "password": "…" }
```

→ `200 { "token": "<43 Zeichen base64url>" }`, sonst `401` (falsch) bzw. `429` (mehr als 10 Fehlversuche je IP
in der letzten Stunde – auch das richtige Passwort wird dann abgelehnt).

Das Token gilt 90 Tage. Der Client speichert es (z. B. `localStorage`) und schickt es bei jeder Anfrage mit.
Auf `401` bei einer geschützten Route: Token verwerfen und Login-Maske zeigen.

### `POST /api/logout`

Löscht die Sitzung des mitgeschickten Tokens. → `200 { "ok": true }`.

## Datensynchronisation: benannte Dokumente

Der Server speichert beliebig viele **benannte Dokumente**, jedes ein JSON-Objekt mit eigener fortlaufender
Versionsnummer. Heute genutzt: **`planner`** (das gesamte `Data`-Objekt der App); vorgesehen: `rewards`, `finance`.
Erlaubte Namen: `^[a-z][a-z0-9-]{0,31}$` (sonst `400`). Ein Name muss nicht angelegt werden – ein noch nie
gespeichertes Dokument liefert Version 0.

> `/api/data` (ein einzelnes Dokument) wurde **entfernt** (→ `404`), nicht als Alias weitergeführt: Der Client
> verwendet ausschließlich `/api/docs/:name`, und ein zweiter Pfad auf dasselbe Dokument wäre nur eine weitere
> Stelle, an der sich Versionen und Regeln (z. B. `external`) unterscheiden könnten. Der bisherige Datenstand wird
> von Migration `0003` als Dokument `planner` übernommen (gleiche Version, gleicher Inhalt).

### `GET /api/docs/:name`

```json
{ "version": 7, "updatedAt": "2026-12-09T09:00:00.000Z", "data": { … } }
```

Noch nie gespeichert: `{ "version": 0, "updatedAt": null, "data": null }`.

### `PUT /api/docs/:name`

```json
{ "baseVersion": 7, "data": { … } }
```

- Erfolgreich, wenn `baseVersion` der aktuellen Serverversion entspricht (beim allerersten Speichern `0`).
  → `200 { "version": 8, "updatedAt": "…" }`
- Sonst `409 { "error": "Versionskonflikt", "version": 9, "data": { …Serverstand… } }`.
- Höchstens ca. 1 MB je Dokument (sonst `413`). `data` muss ein Objekt sein. Bei `planner` müssen zusätzlich
  `events`, `goals`, `tasks`, `blocks`, wenn vorhanden, Arrays sein. Unbekannte Felder werden unverändert gespeichert.
- **`planner`: `data.external` und `data.appleCalendars` gehören dem Server:** Was der Client dort schickt, wird
  ignoriert; der Server behält seine eigene Fassung (bzw. entfernt das Feld, solange er keine hat). Bei anderen
  Dokumenten haben diese Schlüssel keine Sonderrolle.

### Wann ändert der Server das Dokument selbst?

Nur das Dokument `planner`, und nur beim Apple-Abgleich (im Modus „automatisch“ alle 15 Minuten oder per
`POST /api/apple/sync`) – jeweils mit **Versionserhöhung**:

1. `data.external` wird ersetzt, wenn sich die gelesenen Termine geändert haben.
2. Blöcke, die in Apple Kalender **verschoben** wurden: `date`, `start`, `end`, `weekStart` neu, `locked: true`.
3. Blöcke, die in Apple Kalender **gelöscht** wurden: `status: "skipped"`.
4. Ort/Notiz/URL/Erinnerungen, die in Apple Kalender an einem AllPlan-Termin **geändert** wurden, landen als
   Block-Felder `location`, `notes`, `url`, `alarms` am Block.
5. `data.appleCalendars` wird ersetzt, wenn sich die beschreibbaren Kalender (Name, Farbe, Rechte) geändert haben.

Der Server ändert sonst nichts – insbesondere plant er nicht. Planen bleibt Aufgabe des Clients.

### Regeln zur Konfliktbehandlung (Client)

1. **Beim Start und bei Rückkehr in den Vordergrund** (`visibilitychange`) `GET /api/docs/planner`. Ist `version`
   größer als die lokal bekannte und gibt es keine ungespeicherten lokalen Änderungen, den Serverstand übernehmen.
2. **Nach jeder lokalen Änderung** (entprellt, z. B. 1–2 s) `PUT` mit der zuletzt bekannten `version` als
   `baseVersion`.
3. **Bei `409`** eine Drei-Wege-Zusammenführung je Eintrag (`id`) für `events`, `goals`, `tasks`, `blocks`
   machen, mit *Basis* = letzter gemeinsamer Stand, *lokal* und *Server* (aus der 409-Antwort):
   - nur lokal geändert → lokal; nur Server geändert → Server; beide geändert → **Server gewinnt** für die
     Felder `date`, `start`, `end`, `weekStart`, `locked`, `status`, `location`, `notes`, `url`, `alarms` von
     Blöcken (das sind Änderungen aus Apple Kalender), sonst lokal;
   - lokal gelöscht und auf dem Server unverändert → löschen; neu auf einer Seite → übernehmen;
   - `settings` lokal; `external` und `appleCalendars` immer vom Server.
   Danach erneut `PUT` mit der neuen `baseVersion`. Wem das zu aufwendig ist: Minimalvariante „Server gewinnt,
   lokale Änderungen der letzten Sekunden erneut anwenden“ – aber nie still verwerfen, ohne den Nutzer zu
   informieren.
4. Offline: lokal weiterarbeiten (wie bisher mit `localStorage`), beim nächsten Online-Sein wie in 3. abgleichen.
5. Blöcke mit `locked: true` darf `planWeek` nicht verschieben (das gilt schon heute) – so bleiben in Apple
   Kalender verschobene Termine an ihrem neuen Platz.

## Apple Kalender

Der Abgleich ist **standardmäßig ausgeschaltet** (`enabled: false`, `mode: "auto"`); die Einstellungen liegen in D1.

### `GET /api/apple/status`

```json
{
  "configured": true,
  "enabled": true,
  "mode": "manual",
  "lastSync": "2026-12-09T09:15:00.000Z",
  "lastError": null,
  "progress": { "done": 120, "total": 340 },
  "calendars": [
    { "id": "https://p42-caldav.icloud.com/123/calendars/home/", "name": "Privat", "color": "#1BADF8", "read": true, "writable": true },
    { "id": "https://p42-caldav.icloud.com/123/calendars/work/", "name": "Arbeit", "read": false, "writable": false }
  ]
}
```

- `configured`: Apple-Secrets (`APPLE_ID`, `APPLE_APP_PASSWORD`) sind gesetzt.
- `enabled`, `mode`: Einstellungen (siehe unten).
- `lastSync`: Beginn des letzten Abgleichs (auch eines fehlgeschlagenen), `null` = noch nie.
- `lastError`: verständliche Meldung des letzten Abgleichs, z. B. „iCloud hat die Anmeldung abgelehnt (401).
  Apple-ID oder app-spezifisches Passwort prüfen.“, sonst `null`.
- `progress`: `null` oder `{ done, total }`. Der Server wertet je Lauf nur eine begrenzte Menge Termine aus
  (CPU-Limit); der erste Abgleich großer Kalender verteilt sich deshalb auf mehrere Läufe. Der Fortschritt wird
  über Läufe hinweg gespeichert (auch ein fehlgeschlagener Lauf löscht ihn nicht) und ist `null`, sobald alles
  gelesen ist. Die schon ausgewerteten Termine stehen bereits in `data.external`; ein erneutes
  `POST /api/apple/sync` beschleunigt das.
- `calendars`: erst nach dem ersten Abgleich gefüllt; enthält **nur Kalender mit Terminen (VEVENT)** und **nie den
  eigenen Kalender „AllPlan“**. `color` fehlt, wenn der Kalender keine Farbe hat; `read`: wird als feste Termine
  gelesen; `writable`: `false`, wenn der Kalender laut iCloud nur lesbar ist (z. B. nur lesend geteilt) – solche
  Kalender kann man nicht zuweisen. Für die Zuweisung nutzt der Client `data.appleCalendars` (siehe unten), nicht
  diese Liste.

### `POST /api/apple/settings`

```json
{ "enabled": true, "mode": "manual", "read": ["<id>", "<id>"] }
```

Alle Felder optional; nur Mitgeschicktes wird geändert. → `200 { "enabled": true, "mode": "manual", "read": [...] }`.

- `enabled`: `true`/`false`. `mode`: `"auto"` (Cron alle 15 Minuten) oder `"manual"` (nur per
  `POST /api/apple/sync`). Andere Werte → `400`.
- `read`: welche Kalender als feste Termine gelesen werden. IDs müssen aus `calendars[].id` stammen (sonst `400`);
  der AllPlan-Kalender wird stillschweigend entfernt. Wirkt beim nächsten Abgleich.
- Ersetzt das frühere `POST /api/apple/calendars`.

### `POST /api/apple/sync`

Löst sofort einen Abgleich aus (in beiden Modi) und wartet auf das Ergebnis (einige Sekunden).
Antwort immer `200`, Erfolg in `ok`.

Ausgeschaltet (`enabled: false`) – iCloud wird nicht angefragt:

```json
{ "ok": false, "skipped": true, "error": "Apple-Abgleich ist ausgeschaltet." }
```

Sonst die Zusammenfassung:

```json
{
  "ok": true, "startedAt": "…", "finishedAt": "…",
  "created": 3, "updated": 1, "deleted": 0, "moved": 0, "movedFromApple": 1, "externalEvents": 31, "pending": 0,
  "calendarsRead": 2, "externalChanged": true, "forgotten": 0, "deletedInApple": 0, "extrasFromApple": 0,
  "docVersion": 12, "requests": 9, "warnings": [],
  "parsed": 3, "parseWork": 3, "parseBudget": 100, "readTotal": 340, "readPending": 0
}
```

- Für den Client wichtig: `ok`, `error?`, `skipped?`, `created`, `updated`, `deleted`, `moved`, `movedFromApple`,
  `externalEvents`, `pending`, `warnings`; die übrigen Felder dienen der Diagnose. `created`/`updated`/`deleted`
  zählen Blöcke und Vorkommen fester Termine; `moved`: in einen anderen Kalender umgezogen.
- `warnings` enthält u. a. „Kalender „…“ ist nicht beschreibbar (403) – AllPlan verwendet stattdessen „AllPlan“.“,
  wenn iCloud das Schreiben in einen zugewiesenen Kalender abgelehnt hat (die App zeigt diese Meldung an).
- `ok: false` → `error` enthält die Meldung (wie `lastError`).
- `skipped: true` (mit `ok: true`) → der Lauf hat nichts getan, der Grund steht in `message`, z. B. „Ein Abgleich
  läuft bereits.“ oder „Noch kein Datendokument gespeichert – die App muss zuerst einmal synchronisieren.“
- `pending > 0`: Das Anfragekontingent je Lauf (Workers Free: 50) war erschöpft; der Rest folgt beim nächsten Lauf.
- `progress` (nur solange das Lesen noch nicht vollständig ist): `{ done, total }` wie im Status.
  `readTotal`/`readPending`: Termine (CalDAV-Ressourcen) der gelesenen Kalender insgesamt bzw. noch nicht ausgewertet.
- Hat sich `docVersion` gegenüber der lokalen Version erhöht, danach `GET /api/docs/planner` (die Rückrichtung
  oder neue Termine haben das Dokument geändert). Der Client ruft nach jedem Abgleich ohnehin alle Dokumente ab.

### Cron

Alle 15 Minuten, aber **nur wenn** Apple eingerichtet (`configured`), eingeschaltet (`enabled`) und
`mode === "auto"` ist. Sonst wird iCloud nicht angefragt. Vorher sendet derselbe Lauf fällige Push-Mitteilungen
(siehe [Web Push](#web-push)); deren Anfragen gehen vom Unteranfragen-Budget des Abgleichs ab.

### Ablauf eines Abgleichs (zur Information)

1. Discovery: `current-user-principal` → `calendar-home-set` → Kalenderliste (wird zwischengespeichert).
2. Kalender **„AllPlan“** suchen bzw. anlegen: per `MKCALENDAR`; da die Workers-Laufzeit diese Methode nicht
   kennt, per erweitertem `MKCOL` (RFC 5689). Klappt beides nicht, meldet der Abgleich, dass man den Kalender
   „AllPlan“ in Apple Kalender selbst anlegen soll – er wird dann gefunden und benutzt.
3. **Rückrichtung** für alle bereits geschriebenen Blöcke (siehe oben) – je Kalender mit AllPlan-Objekten, zuerst
   nur ETags, vollständig geholt werden nur in Apple Kalender geänderte Termine (und gar nichts, solange sich der
   ctag des Kalenders seit einem Lauf ohne eigene Schreibzugriffe nicht geändert hat).
4. **Lesen** der ausgewählten Kalender (`read`) im Fenster *heute − 7* bis *heute + 56 Tage* → `data.external`.
   Inkrementell: nur neue/geänderte Termine werden geholt und ausgewertet (je Lauf begrenzt, siehe `progress`).
   `data.external` und `docVersion` ändern sich nur, wenn sich an den Terminen wirklich etwas geändert hat.
   Von AllPlan selbst geschriebene Termine (Dateiname bzw. UID beginnt mit `allplan-`) werden übersprungen – auch
   wenn sie in einem gelesenen Kalender liegen (keine Doppel).
5. **Schreiben** der Blöcke mit `status` `planned` oder `done` und der **Vorkommen fester Termine** im Fenster
   *heute − 7* bis *heute + 28 Tage* (nur Änderungen; Fingerabdruck/Hash je Eintrag) in den zugewiesenen Kalender
   (siehe „Apple-Kalender je Ziel, Aufgabe und Termin“). Einträge, die entfernt, `skipped`/`missed`, abgesagt oder
   in die ferne Zukunft verschoben wurden, werden in iCloud gelöscht. Einträge, die älter als *heute − 7* werden,
   bleiben als Verlauf im Kalender.

So sieht ein geschriebener Block aus:

- `UID: allplan-<blockId>`, Datei `allplan-<blockId>.ics` im zugewiesenen Kalender (Standard: „AllPlan“)
- Titel = Titel des Ziels bzw. der Aufgabe, bei `done` mit vorangestelltem „✓ “
- `DTSTART`/`DTEND` mit `TZID=Europe/Berlin` (+ `VTIMEZONE`), bei anderen Zeitzonen in UTC
- `LOCATION`, `DESCRIPTION`, `URL`, `VALARM` aus den Zusatzfeldern (siehe unten)
- Eigenschaften, die Apple oder der Nutzer ergänzt hat und die der Server nicht selbst verwaltet
  (z. B. `X-APPLE-STRUCTURED-LOCATION`, Teilnehmer, Erinnerungen mit festem Zeitpunkt), bleiben erhalten.
- Ein in Apple Kalender geänderter **Titel** wird nicht zurückübernommen (der Titel kommt immer vom Ziel bzw.
  der Aufgabe) und beim nächsten Schreiben dieses Blocks überschrieben.

## Datenformat: `data.external`

```ts
interface ExternalEvent {
  id: string;          // eindeutig je Vorkommen und Tag: "<uid>|<Vorkommen-Schlüssel>|<date>"
  uid: string;         // UID des Termins (bei Serien für alle Vorkommen gleich)
  calendar: string;    // Anzeigename des Kalenders, z. B. "Privat"
  calendarId: string;  // stabile Kalender-ID (= calendars[].id)
  color?: string;      // Kalenderfarbe "#RRGGBB"
  title: string;
  date: string;        // YYYY-MM-DD
  start: number;       // Minuten ab Mitternacht (TIMEZONE)
  end: number;         // Minuten ab Mitternacht, 1440 = bis Mitternacht
  allDay: boolean;     // ganztägig: start 0, end 1440
  location?: string;
  notes?: string;
  url?: string;
  alarms?: number[];   // Erinnerungen in Minuten vor Beginn (nur relative Erinnerungen)
}
```

- Ein Termin über Mitternacht erscheint als mehrere Einträge (einer je Tag, `end: 1440` bzw. `start: 0`);
  mehrtägige Ganztagstermine ebenso. Die App zeigt und plant sie so (je Tag ein Abschnitt, gleiche `uid`).
- Serien (RRULE, inkl. EXDATE und einzeln geänderter Vorkommen) sind bereits aufgelöst.
- Termine ohne Dauer haben `start === end`.
- Sortiert nach `date`, dann `start`.

## Zusatzfelder für Apple Kalender (Ort, Notizen, Link, Erinnerungen)

Diese optionalen Felder darf der Client an **`Goal`**, **`Task`**, **`FixedEvent`** und als Überschreibung an
einem einzelnen **`Block`** speichern:

```ts
interface CalendarExtras {
  location?: string;  // → LOCATION
  notes?: string;     // → DESCRIPTION (mehrzeilig erlaubt)
  url?: string;       // → URL
  alarms?: number[];  // Minuten vor Beginn, z. B. [10, 60] → je ein VALARM (ACTION:DISPLAY, TRIGGER:-PT10M)
}

interface Settings {
  // …
  defaultAlarms?: number[]; // „Standard-Erinnerung“: gilt, wenn weder Block noch Ziel/Aufgabe `alarms` haben
  remindMin?: number;       // nur ältere App-Versionen (In-App-Erinnerung); die App überführt ihn in defaultAlarms
}
```

Regeln, nach denen der Server den Wert für einen Block bestimmt:

1. **Block-Feld vor Feld der Quelle** (Ziel bzw. Aufgabe).
2. Ein Block-Feld gilt auch, wenn es **leer** ist: `location: ""` bzw. `alarms: []` bedeutet „ausdrücklich
   kein Ort / keine Erinnerung“, auch wenn das Ziel einen hat. Fehlt das Feld (`undefined`), gilt die Quelle.
3. `alarms` fehlt überall → `settings.defaultAlarms` (Standard-Erinnerung, `[]` = keine); fehlt das Feld (Daten
   einer älteren App-Version), gilt `[settings.remindMin]`; fehlt auch das → keine Erinnerung.
4. Ändert der Nutzer Ort/Notiz/URL/Erinnerungen in Apple Kalender, setzt der Server die entsprechenden
   **Block-Felder** (siehe oben) – die Quelle bleibt unverändert.

Für **`FixedEvent`s** gelten die Felder des Termins; `alarms` fehlt → Standard-Erinnerung wie oben (wie in der App).

**Ausnahme Kanal „nur Push“:** Ist `settings.notify.channel === "push"`, schreibt der Server **keine** `VALARM`s
(weder für Blöcke noch für feste Termine) und vergleicht in der Rückrichtung keine Erinnerungen – die Erinnerungen
kommen dann per Web Push (siehe unten). Die `alarms`-Felder bleiben unverändert und bestimmen die Vorlaufzeit.

### Orte (`data.places`, ab Datenversion 3)

```ts
interface Place {
  id: string;
  name: string;
  color: string;                 // "#RRGGBB"
  address?: string;              // → LOCATION (sonst name)
  appleWindows?: 'on' | 'off';   // Zeitfenster dieses Orts nach Apple: überschreibt settings.appleWindows
}
data.places: Place[];

interface CalendarExtras { /* … */ placeId?: string }  // verknüpfter Ort an Goal, Task, FixedEvent, Block
interface PlacePrefs { preferredPlaces?: string[]; excludedPlaces?: string[] } // an Goal und Task (nur Planung)
interface Settings { /* … */ appleWindows?: boolean }  // Zeitfenster nach Apple übertragen, Standard false
```

LOCATION wird so bestimmt (Ort eines Orts = `address`, sonst `name`; ein `placeId` ohne passenden Ort zählt nicht):

- **Block:** ausdrückliches Block-`location` (auch `""` = kein Ort) > Ort von `block.placeId` (setzt die App, wenn der
  Block ganz in einem Zeitfenster dieses Orts liegt) > Ort der Quelle (`placeId` vor `location`).
- **Ziel, Aufgabe, fester Termin:** `placeId` vor `location`. Die App behält bei der Migration den freien Text in
  `location` (Rückfall für ältere Versionen); gleiche Texte werden zu einem Ort mit stabiler ID `pl-<hash>`
  zusammengefasst.

### Zeitfenster an Orten (`FixedEvent.kind === "window"`)

Ein fester Termin mit `kind: "window"` und `placeId` ist ein **Zeitfenster an einem Ort** (einmalig oder wöchentlich,
Ausnahmen wie bei Terminen). Es blockiert in der App nichts; der Planer füllt es mit passenden Zielen/Aufgaben.

- Nach Apple nur, wenn `place.appleWindows === "on"` oder (ohne Angabe am Ort) `settings.appleWindows === true`;
  sonst – auch wenn der Ort fehlt – wird es nicht geschrieben, und bereits geschriebene Vorkommen werden gelöscht.
- Geschrieben wie ein fester Termin, aber mit `SUMMARY` = Name des Orts, `LOCATION` = Adresse bzw. Name und
  **`TRANSP:TRANSPARENT`** (belegt in Apple keine Zeit).

## Apple-Kalender je Ziel, Aufgabe und Termin

```ts
interface Goal / Task / FixedEvent {
  // …
  appleCalendar?: string;   // id aus data.appleCalendars; fehlt = Kalender „AllPlan“
}

// Vom Server gepflegt (wie external): beschreibbare Kalender mit Name und Farbe
interface AppleCalendarInfo {
  id: string;        // Kalender-URL (= calendars[].id im Status)
  name: string;
  color?: string;    // nur "#RRGGBB"
  allplan?: true;    // der Kalender „AllPlan“ (immer der erste Eintrag)
}
data.appleCalendars?: AppleCalendarInfo[];
```

- **Zuweisung** nur an Ziel, Aufgabe oder festem Termin, nicht an einzelnen Blöcken. Alle Blöcke eines Ziels bzw.
  einer Aufgabe und alle Vorkommen eines Termins landen im zugewiesenen Kalender.
- **Ausweichen auf „AllPlan“**, wenn nichts zugewiesen ist, der Kalender nicht mehr existiert, laut iCloud nur lesbar
  ist (`current-user-privilege-set` ohne Schreibrecht, abonniert) oder ein Schreiben mit **403** abgelehnt hat. Bei
  403 legt der Server den Eintrag im selben Lauf in „AllPlan“ an, meldet es in `warnings` und versucht den Kalender
  erst nach 24 Stunden wieder (so lange fehlt er auch in `data.appleCalendars`).
- **Zuweisung geändert** → der Eintrag zieht um: im alten Kalender gelöscht, im neuen angelegt (gleiche UID, daher
  erst löschen). Ort, Notizen und fremde Eigenschaften ziehen mit.
- **Farben:** Apple kennt eine Farbe je Kalender. Die App zeigt Blöcke und Termine mit Zuweisung in der Farbe des
  Kalenders aus `data.appleCalendars` (Woche, Tag, Dialoge); ohne Zuweisung bleiben die bisherigen Farben (Ziel-
  bzw. Terminfarbe). Weil die Liste im Datendokument steht, kennen alle Geräte dieselben Kalender und Farben; eine in
  Apple geänderte Farbe kommt mit dem nächsten Abgleich an. Nur `#RRGGBB` wird übernommen.
- Die App zeigt die Auswahl „Apple-Kalender“ nur angemeldet und wenn `data.appleCalendars` vorhanden ist; sonst
  bleibt ein gespeicherter Wert unverändert erhalten.

### Feste Termine in Apple Kalender

- Jedes Vorkommen im Schreibfenster wird ein eigener Termin (keine RRULE): einmalige am Datum, wöchentliche an den
  Wochentagen ohne `skipDates`, mit Uhrzeit aus `overrides`. Abwesenheiten spielen keine Rolle.
- **Mehrtägige einmalige Termine:** optional `endDate` (`YYYY-MM-DD`, nach `date`). Dann gilt `start` am Tag `date`
  und `end` (0–1440, darf vor `start` liegen) am Tag `endDate`, z. B.
  `{ "date": "2026-12-14", "start": 840, "endDate": "2026-12-15", "end": 600 }` = Mo 14:00 – Di 10:00.
  Fehlt `endDate` oder liegt es nicht nach `date`, ist der Termin eintägig (wie bisher, ältere Daten bleiben gültig).
  Wöchentliche Termine sind immer eintägig. Geschrieben wird **ein** Kalenderobjekt (Schlüssel und UID mit dem
  Beginntag) mit `DTSTART` am Beginn- und `DTEND` am Endtag, sobald der Termin das Schreibfenster berührt;
  höchstens 366 Tage lang (sonst wird er nicht geschrieben).
- `UID: allplan-ev-<eventId>-<YYYYMMDD>`, Datei `allplan-ev-<eventId>-<YYYYMMDD>.ics`, Kennzeichen
  `X-ALLPLAN-EVENT:<eventId>`; Titel, Ort, Notiz, Link, Erinnerungen vom Termin; Anfahrt/Rückweg nicht.
- **Nur Richtung AllPlan → Apple:** Wird ein solches Vorkommen in Apple Kalender verschoben oder geändert, stellt
  der nächste Abgleich die AllPlan-Fassung wieder her; wird es dort gelöscht, legt er es neu an. Feste Termine also
  in AllPlan ändern (absagen/verschieben über „Nur diesen Termin …“). Blöcke behalten ihre Rückrichtung (siehe oben).

### Schutz fremder Termine

- Der Server ändert oder löscht **nur Objekte, die er selbst angelegt hat**: Es muss eine gespeicherte Zuordnung
  geben **und** der Dateiname mit `allplan-` beginnen. Fremde Termine in Kalendern des Nutzers werden nie
  geschrieben oder gelöscht.
- Existiert beim Anlegen in einem Kalender des Nutzers schon ein Objekt mit demselben Dateinamen (Zuordnung
  verloren), wird es nur überschrieben, wenn seine UID die erwartete AllPlan-UID ist.
- Beim Lesen werden AllPlan-eigene Termine übersprungen (siehe „Ablauf“, Schritt 4).

Erinnerungen über Apple Kalender erscheinen auf dem iPhone als normale Mitteilungen, **auch wenn AllPlan
geschlossen ist** – die App nutzt dieselbe Standard-Erinnerung (`settings.defaultAlarms`) auch für ihre In-App-Mitteilungen.

## Web Push

Optional, nur wenn die Worker-Secrets `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (base64url, P-256) und
`VAPID_SUBJECT` (`mailto:…` oder `https://…`) gesetzt sind. Fehlen sie, antworten `subscribe` und `test` mit `503`
`{ "error": "Server nicht eingerichtet: …", "configured": false }`.

### `GET /api/push/key` (ohne Anmeldung)

```json
{ "configured": true, "publicKey": "BEl6…" }
```
`publicKey` (base64url, 65 Bytes) ist der `applicationServerKey` für `pushManager.subscribe`. Ohne Secrets
`{ "configured": false, "publicKey": null }`. Der private Schlüssel verlässt den Server nie.

### `GET /api/push/subscriptions`

```json
{ "configured": true, "subscriptions": [
  { "id": "9f2c…(24 Hex)", "label": "iPhone", "userAgent": "Mozilla/5.0 …", "host": "web.push.apple.com",
    "createdAt": 1796976000000, "lastSuccess": 1796976900000, "lastError": null }
] }
```
Ohne Schlüssel und ohne vollständigen Endpunkt.

### `POST /api/push/subscribe`

```json
{ "subscription": { "endpoint": "https://web.push.apple.com/…", "keys": { "p256dh": "…", "auth": "…" } }, "label": "iPhone" }
```
`subscription` = `PushSubscription.toJSON()`. Antwort `201 { "id", "created": true }` bzw. `200 { "id", "created": false }`
für einen schon bekannten Endpunkt (Schlüssel werden aktualisiert). Prüfungen: Body ≤ 4 kB; `endpoint` ≤ 1024
Zeichen, `https://`, ohne Zugangsdaten und Port, Host eines bekannten Push-Dienstes (`fcm.googleapis.com`,
`android.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`,
`*.push.apple.com`) → sonst `400`; `p256dh` = P-256-Punkt (65 Bytes), `auth` = 16 Bytes; `label` wird auf 60
Zeichen gekürzt, der User-Agent (aus der Kopfzeile) auf 200. Höchstens 10 Geräte → sonst `409`.

### `POST /api/push/unsubscribe`

`{ "id": "…" }` oder `{ "endpoint": "…" }` → `{ "ok": true, "removed": 0 | 1 }`. Widerruft ein Gerät (auch ein
anderes als das eigene).

### `POST /api/push/test`

`{}` (alle Geräte) oder `{ "id": "…" }` → `{ "sent": n, "results": [{ "id", "outcome": "ok" | "gone" | "failed", "status" }] }`;
unbekannte `id` → `404`. `gone` (Push-Dienst meldete 404/410) löscht das Gerät.

### Einstellungen: `data.settings.notify`

```ts
interface NotifySettings {
  channel?: 'push' | 'apple' | 'both'; // „Erinnerungen über“; fehlt = 'apple' (Verhalten vor Web Push)
  missed?: boolean;     // „Block verpasst – neu planen?“, Standard true
  briefing?: boolean;   // Morgen-Briefing, Standard false
  briefingAt?: number;  // Minuten ab Mitternacht (TIMEZONE), Standard 420 (07:00)
  weekly?: boolean;     // Wochenbilanz der Ziele, sonntags 18:00, Standard false
  quietFrom?: number;   // Ruhezeit [quietFrom, quietTo), darf über Mitternacht gehen; nur wenn beide gesetzt und verschieden
  quietTo?: number;
}
```
Gehört dem Client (normales Planer-Dokument, wird synchronisiert); der Server liest es nur und prüft jeden Wert.
Vorlaufzeit der Erinnerungen = `alarms` von Block/Quelle bzw. Termin, sonst `settings.defaultAlarms` (wie VALARM).
Wann was gesendet wird: [server/README.md, „Web Push“](README.md#web-push).

### Nachricht (verschlüsselter Inhalt, JSON)

```ts
interface PushMessage {
  title: string;
  body: string;
  tag: string;          // z. B. "reminder:<Block-ID>", "missed:<Block-ID>", "briefing", "weekly", "test", "batch"
  kind: 'reminder' | 'missed' | 'briefing' | 'weekly' | 'test';
  date?: string;        // Tag, den die App beim Antippen öffnet
  block?: string;       // Block-ID (oder event: ID des festen Termins)
  event?: string;
  count?: number;       // mehrere Mitteilungen in einer Nachricht zusammengefasst
}
```
Der Service Worker (`public/push-sw.js`) zeigt sie an; Antippen öffnet `<App>/?day=<date>&block=<id>` (bzw.
`&event=<id>`) oder schickt einer schon offenen App `{ type: "allplan-open", date, block, event }`.

## Stand im Client

Der Client (`src/sync.ts`, `src/Account.tsx`, `src/merge.ts`) setzt diesen Vertrag um: Anmeldung, benannte
Dokumente mit Drei-Wege-Zusammenführung bei `409`, Offline-Betrieb, Anzeige von `data.external` (🍎) und
gesperrten Blöcken (📌), Apple-Einstellungen (`enabled`, `mode`, `read`; `settings.appleWindows` im Datendokument) und „Jetzt mit Apple abgleichen“,
Auswahl „Apple-Kalender“ an Zielen, Aufgaben und Terminen samt Kalenderfarben (`src/appleCalendars.tsx`),
Web Push (`src/push.ts`, `src/notify.ts`, `src/Notifications.tsx`, `public/push-sw.js`).
Ende-zu-Ende geprüft mit `npm run e2e` in `server/` (siehe README, „Lokal testen“).
