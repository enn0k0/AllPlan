# AllPlan-API – Vertrag für den Client

Basis-URL: die Worker-URL, z. B. `https://allplan-api.<name>.workers.dev`. Alle Pfade beginnen mit `/api/`.

## Allgemeines

- Anfragen und Antworten sind JSON (`Content-Type: application/json`). Antworten tragen `Cache-Control: no-store`.
- **CORS:** Nur Ursprünge aus `ALLOWED_ORIGINS` (`https://enn0k0.github.io`, `http://localhost:5173`,
  `http://localhost:4173`). Andere Browser-Ursprünge bekommen `403`. Erlaubte Kopfzeilen: `Authorization`,
  `Content-Type`; Methoden: `GET, POST, PUT, OPTIONS`.
- **Fehler** haben immer die Form `{ "error": "Text auf Deutsch" }` (bei 409 zusätzlich `version` und `data`).
- Statuscodes: `400` ungültige Eingabe, `401` nicht angemeldet/Token abgelaufen, `403` Ursprung nicht erlaubt,
  `404` unbekannte Route, `405` falsche Methode, `409` Versionskonflikt, `413` zu groß, `429` zu viele
  Fehlversuche, `500` Serverfehler.
- Alle Routen außer `POST /api/login` verlangen `Authorization: Bearer <token>`.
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

## Datensynchronisation

Der Server speichert **ein** Datendokument (das gesamte `Data`-Objekt der App) mit einer fortlaufenden
Versionsnummer.

### `GET /api/data`

```json
{ "version": 7, "updatedAt": "2026-12-09T09:00:00.000Z", "data": { …Data… } }
```

Noch nie gespeichert: `{ "version": 0, "updatedAt": null, "data": null }`.

### `PUT /api/data`

```json
{ "baseVersion": 7, "data": { …Data… } }
```

- Erfolgreich, wenn `baseVersion` der aktuellen Serverversion entspricht (beim allerersten Speichern `0`).
  → `200 { "version": 8, "updatedAt": "…" }`
- Sonst `409 { "error": "Versionskonflikt", "version": 9, "data": { …Serverstand… } }`.
- Höchstens ca. 1 MB (sonst `413`). `data` muss ein Objekt sein; `events`, `goals`, `tasks`, `blocks` müssen,
  wenn vorhanden, Arrays sein. Unbekannte Felder werden unverändert gespeichert.
- **`data.external` gehört dem Server:** Was der Client dort schickt, wird ignoriert; der Server behält seine
  eigene Fassung.

### Wann ändert der Server das Dokument selbst?

Beim Apple-Abgleich (alle 15 Minuten oder per `POST /api/apple/sync`) – jeweils mit **Versionserhöhung**:

1. `data.external` wird ersetzt, wenn sich die gelesenen Termine geändert haben.
2. Blöcke, die in Apple Kalender **verschoben** wurden: `date`, `start`, `end`, `weekStart` neu, `locked: true`.
3. Blöcke, die in Apple Kalender **gelöscht** wurden: `status: "skipped"`.
4. Ort/Notiz/URL/Erinnerungen, die in Apple Kalender an einem AllPlan-Termin **geändert** wurden, landen als
   Block-Felder `location`, `notes`, `url`, `alarms` am Block.

Der Server ändert sonst nichts – insbesondere plant er nicht. Planen bleibt Aufgabe des Clients.

### Regeln zur Konfliktbehandlung (Client)

1. **Beim Start und bei Rückkehr in den Vordergrund** (`visibilitychange`) `GET /api/data`. Ist `version`
   größer als die lokal bekannte und gibt es keine ungespeicherten lokalen Änderungen, den Serverstand übernehmen.
2. **Nach jeder lokalen Änderung** (entprellt, z. B. 1–2 s) `PUT` mit der zuletzt bekannten `version` als
   `baseVersion`.
3. **Bei `409`** eine Drei-Wege-Zusammenführung je Eintrag (`id`) für `events`, `goals`, `tasks`, `blocks`
   machen, mit *Basis* = letzter gemeinsamer Stand, *lokal* und *Server* (aus der 409-Antwort):
   - nur lokal geändert → lokal; nur Server geändert → Server; beide geändert → **Server gewinnt** für die
     Felder `date`, `start`, `end`, `weekStart`, `locked`, `status`, `location`, `notes`, `url`, `alarms` von
     Blöcken (das sind Änderungen aus Apple Kalender), sonst lokal;
   - lokal gelöscht und auf dem Server unverändert → löschen; neu auf einer Seite → übernehmen;
   - `settings` lokal; `external` immer vom Server.
   Danach erneut `PUT` mit der neuen `baseVersion`. Wem das zu aufwendig ist: Minimalvariante „Server gewinnt,
   lokale Änderungen der letzten Sekunden erneut anwenden“ – aber nie still verwerfen, ohne den Nutzer zu
   informieren.
4. Offline: lokal weiterarbeiten (wie bisher mit `localStorage`), beim nächsten Online-Sein wie in 3. abgleichen.
5. Blöcke mit `locked: true` darf `planWeek` nicht verschieben (das gilt schon heute) – so bleiben in Apple
   Kalender verschobene Termine an ihrem neuen Platz.

## Apple Kalender

### `GET /api/apple/status`

```json
{
  "configured": true,
  "connected": true,
  "lastSync": "2026-12-09T09:15:00.000Z",
  "lastSuccess": "2026-12-09T09:15:00.000Z",
  "lastError": null,
  "summary": { …letzte Zusammenfassung, siehe unten… },
  "progress": null,
  "timezone": "Europe/Berlin",
  "allplanCalendar": "https://p42-caldav.icloud.com/123/calendars/allplan-…/",
  "read": ["https://p42-caldav.icloud.com/123/calendars/home/"],
  "calendars": [
    { "id": "https://p42-caldav.icloud.com/123/calendars/home/", "name": "Privat", "color": "#1BADF8",
      "components": ["VEVENT"], "isAllPlan": false, "read": true },
    { "id": "https://p42-caldav.icloud.com/123/calendars/tasks/", "name": "Erinnerungen", "color": null,
      "components": ["VTODO"], "isAllPlan": false, "read": false }
  ]
}
```

- `configured`: Apple-Secrets sind gesetzt. `connected`: letzter Abgleich erfolgreich.
- `progress`: `null` oder z. B. `"Abgleich läuft noch (120 von 340)"`. Der Server wertet je Lauf nur eine begrenzte
  Menge Termine aus (CPU-Limit); der erste Abgleich großer Kalender verteilt sich deshalb auf mehrere Läufe. So
  lange diesen Text anzeigen (z. B. unter „Apple Kalender“). Die schon ausgewerteten Termine stehen bereits in
  `data.external`; weitere kommen mit den nächsten Läufen dazu. Ein erneutes `POST /api/apple/sync` beschleunigt das.
- `lastError`: verständliche Meldung, z. B. „iCloud hat die Anmeldung abgelehnt (401). Apple-ID oder
  app-spezifisches Passwort prüfen.“
- `calendars` ist erst nach dem ersten Abgleich gefüllt. Zur Auswahl nur Kalender mit `"VEVENT"` in
  `components` und `isAllPlan: false` anbieten.

### `POST /api/apple/calendars`

```json
{ "read": ["<id>", "<id>"] }
```

Legt fest, welche Kalender als feste Termine gelesen werden. IDs müssen aus `calendars[].id` stammen (sonst
`400`); der AllPlan-Kalender wird stillschweigend entfernt. → `200 { "read": [...] }`. Wirkt beim nächsten
Abgleich – der Client sollte danach `POST /api/apple/sync` aufrufen.

### `POST /api/apple/sync`

Löst sofort einen Abgleich aus und wartet auf das Ergebnis (einige Sekunden). Antwort (immer `200`, Erfolg in `ok`):

```json
{
  "ok": true, "startedAt": "…", "finishedAt": "…",
  "calendarsRead": 2, "externalEvents": 31, "externalChanged": true,
  "created": 3, "updated": 1, "deleted": 0, "forgotten": 0,
  "movedFromApple": 1, "deletedInApple": 0, "extrasFromApple": 0,
  "pending": 0, "docVersion": 12, "requests": 9, "warnings": [],
  "parsed": 3, "parseWork": 3, "parseBudget": 100, "readTotal": 340, "readPending": 0
}
```

- `error` (nur bei `ok: false`): Fehlermeldung. `skipped` (optional): z. B. „Noch kein Datendokument gespeichert …“ oder „Ein Abgleich läuft bereits.“
- `pending > 0`: Das Anfragekontingent je Lauf (Workers Free: 50) war erschöpft; der Rest folgt beim nächsten
  Lauf.
- `progress` (nur solange das Lesen noch nicht vollständig ist): z. B. „Abgleich läuft noch (120 von 340)“ – siehe
  `GET /api/apple/status`. `readTotal`/`readPending`: Termine (CalDAV-Ressourcen) der gelesenen Kalender insgesamt
  bzw. noch nicht ausgewertet. `parsed`: in diesem Lauf ausgewertete Termine, `parseWork`/`parseBudget`:
  verbrauchtes bzw. verfügbares Rechenbudget (nur zur Diagnose).
- Hat sich `docVersion` gegenüber der lokalen Version erhöht, danach `GET /api/data` (die Rückrichtung oder neue
  Termine haben das Dokument geändert).

### Ablauf eines Abgleichs (zur Information)

1. Discovery: `current-user-principal` → `calendar-home-set` → Kalenderliste (wird zwischengespeichert).
2. Kalender **„AllPlan“** suchen bzw. per `MKCALENDAR` anlegen.
3. **Rückrichtung** für alle bereits geschriebenen Blöcke (siehe oben) – zuerst nur ETags, vollständig geholt
   werden nur in Apple Kalender geänderte Termine.
4. **Lesen** der ausgewählten Kalender im Fenster *heute − 7* bis *heute + 56 Tage* → `data.external`.
   Inkrementell: nur neue/geänderte Termine werden geholt und ausgewertet (je Lauf begrenzt, siehe `progress`).
   `data.external` und `docVersion` ändern sich nur, wenn sich an den Terminen wirklich etwas geändert hat.
5. **Schreiben** der Blöcke mit `status` `planned` oder `done` im Fenster *heute − 7* bis *heute + 28 Tage*
   (nur Änderungen; Hash je Block). Blöcke, die entfernt, `skipped`/`missed` oder in die ferne Zukunft verschoben
   wurden, werden in iCloud gelöscht. Blöcke, die älter als *heute − 7* werden, bleiben als Verlauf im Kalender.

So sieht ein geschriebener Block aus:

- `UID: allplan-<blockId>`, Datei `allplan-<blockId>.ics` im Kalender „AllPlan“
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
  mehrtägige Ganztagstermine ebenso.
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
  defaultAlarms?: number[]; // gilt, wenn weder Block noch Ziel/Aufgabe `alarms` haben
}
```

Regeln, nach denen der Server den Wert für einen Block bestimmt:

1. **Block-Feld vor Feld der Quelle** (Ziel bzw. Aufgabe).
2. Ein Block-Feld gilt auch, wenn es **leer** ist: `location: ""` bzw. `alarms: []` bedeutet „ausdrücklich
   kein Ort / keine Erinnerung“, auch wenn das Ziel einen hat. Fehlt das Feld (`undefined`), gilt die Quelle.
3. `alarms` fehlt überall → `settings.defaultAlarms`; fehlt auch das → keine Erinnerung.
4. Ändert der Nutzer Ort/Notiz/URL/Erinnerungen in Apple Kalender, setzt der Server die entsprechenden
   **Block-Felder** (siehe oben) – die Quelle bleibt unverändert.

`FixedEvent`s werden (noch) nicht nach Apple geschrieben; die Felder dort sind für die Anzeige in der App und
eine spätere Erweiterung gedacht.

Erinnerungen über Apple Kalender erscheinen auf dem iPhone als normale Mitteilungen, **auch wenn AllPlan
geschlossen ist** – eine gute Ergänzung zu den bisherigen In-App-Erinnerungen (`remindMin`).

## Was der Client noch einbauen muss

1. **Server-Einstellungen + Login-Maske**
   - Feld „Server-Adresse“ (Worker-URL) und „Passwort“; `POST /api/login`; Token speichern; „Abmelden“
     (`POST /api/logout`, Token löschen).
   - Ohne Server-Adresse funktioniert die App weiter rein lokal wie bisher.
2. **Synchronisation** (`src/store.ts` erweitern)
   - Lokale Kopie in `localStorage` bleibt (offline, schneller Start); zusätzlich `serverVersion` und die
     Basis-Kopie für die Zusammenführung speichern.
   - Laden/Speichern/Konflikte wie unter „Regeln zur Konfliktbehandlung“.
   - `normalize()` muss das neue Feld `external` (Array, Standard `[]`) und die Zusatzfelder durchreichen.
   - Anzeige des Sync-Zustands (gespeichert / wird gespeichert / offline / Konflikt gelöst).
3. **Anzeige und Planung um `data.external`**
   - Externe Termine in Wochen- und Tagesansicht wie feste Termine anzeigen (Farbe des Kalenders, nicht
     verschiebbar, Hinweis „aus Apple Kalender: <calendar>“), ganztägige oben in einer Leiste.
   - **Planung:** `planWeek` muss `data.external` wie feste Termine als belegt behandeln (nicht ganztägige
     Einträge mit `start`/`end`; Ganztägiges standardmäßig *nicht* blockierend, optional pro Kalender
     einstellbar). Puffer (`settings.buffer`) gilt auch um externe Termine.
   - Den Kalender „AllPlan“ nie als externen Kalender behandeln (der Server liest ihn ohnehin nicht).
4. **Apple-Kalender-Einstellungen**
   - `GET /api/apple/status` anzeigen: verbunden?, letzter Abgleich, Fehlermeldung.
   - Liste der Kalender (nur `VEVENT`, nicht `isAllPlan`) mit Häkchen → `POST /api/apple/calendars`, danach
     `POST /api/apple/sync` und `GET /api/data`.
   - Knopf „Jetzt abgleichen“ → `POST /api/apple/sync`, Zusammenfassung anzeigen, danach `GET /api/data`, wenn
     `docVersion` höher ist.
5. **Zusatzfelder**: Eingabefelder für Ort, Notizen, Link und Erinnerungen (Mehrfachauswahl: 0, 5, 10, 15,
   30, 60 Minuten, 1 Tag) an Terminen, Zielen, Aufgaben und – als Überschreibung – an einzelnen Blöcken;
   `settings.defaultAlarms` in den Einstellungen.
6. **Gesperrte Blöcke** (`locked: true`) kennzeichnen, z. B. mit Hinweis „in Apple Kalender verschoben“.
