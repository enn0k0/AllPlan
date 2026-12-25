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
  Fehlversuche bzw. Rate-Limit (mit `Retry-After`), `500` Serverfehler.
- Alle Routen unter `/api/` außer `POST /api/login` und `GET /api/push/key` verlangen `Authorization: Bearer <token>` (App-Sitzung);
  Ausnahme `POST /api/reminders/sync` (API-Token mit Scope `reminders`). `/mcp` und `/oauth/*` siehe unten.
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
3. **Bei `409`** eine Drei-Wege-Zusammenführung je Eintrag (`id`) für `events`, `goals`, `tasks`, `blocks` (und
   die übrigen id-Listen wie `focusSessions`)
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

**Kanal der Erinnerungen (automatisch):** Solange der Apple-Abgleich eingerichtet (`APPLE_ID` +
`APPLE_APP_PASSWORD`) und eingeschaltet (`enabled`) ist, schreibt der Server die Erinnerungen immer als `VALARM`s
nach Apple und sendet **keine** Erinnerungen per Web Push (sonst doppelt); ist er es nicht, kommen sie per Web Push
(siehe unten). Eine Einstellung dafür gibt es nicht mehr: das frühere `settings.notify.channel`
(„Erinnerungen über“) wird ignoriert.

### Orte (`data.places`, ab Datenversion 3)

```ts
interface Place {
  id: string;
  name: string;
  color: string;                 // "#RRGGBB"
  address?: string;              // → LOCATION (sonst name)
  appleWindows?: unknown;        // veraltet (früher 'on' | 'off' je Ort): wird ignoriert
}
data.places: Place[];

interface CalendarExtras { /* … */ placeId?: string }  // verknüpfter Ort an Goal, Task, FixedEvent, Block
interface PlacePrefs { preferredPlaces?: string[]; excludedPlaces?: string[] } // an Goal und Task (nur Planung)
interface Settings { /* … */ appleWindows?: boolean }  // Zeitfenster aller Orte nach Apple übertragen, Standard false
```

LOCATION wird so bestimmt (Ort eines Orts = `address`, sonst `name`; ein `placeId` ohne passenden Ort zählt nicht):

- **Block:** ausdrückliches Block-`location` (auch `""` = kein Ort) > Ort von `block.placeId` (setzt die App, wenn der
  Block ganz in einem Zeitfenster dieses Orts liegt) > Ort der Quelle (`placeId` vor `location`).
- **Ziel, Aufgabe, fester Termin:** `placeId` vor `location`. Die App behält bei der Migration den freien Text in
  `location` (Rückfall für ältere Versionen); gleiche Texte werden zu einem Ort mit stabiler ID `pl-<hash>`
  zusammengefasst.

### Fokuszeit (ab Datenversion 4)

Aufgaben (`data.tasks`, Projektaufgaben, Aufgaben von Zielen mit `inFocus`) bekommen **keine eigenen Blöcke** mehr;
sie stehen in einer gemeinsamen **Fokus-Liste** und werden in der **Fokuszeit** erledigt.

- **Fokuszeit pro Woche:** ein Ziel mit `focusTime: true` (Standard-ID `focus-time`, `kind: "hours"`, `target` =
  Stunden pro Woche). Der Planer legt dafür Blöcke mit `source: { type: "goal", id: <Fokus-Ziel> }` an (Fokusblöcke,
  ohne Aufgabe). Feste Fokuszeiten der Woche werden vom Ziel abgezogen.
- **Feste Fokuszeit:** `FixedEvent` mit `kind: "focus"` (einmalig `date` oder wöchentlich `weekdays`, optional
  `placeId`). Blockiert wie ein Termin; nach Apple wie ein fester Termin.
- **`Goal.inFocus: true`** („Aufgaben in der Fokuszeit erledigen“): keine eigenen Blöcke; zugeordnete Aufgaben
  (`goalId`) stehen in der Fokus-Liste, ihre Fokus-Einheiten zählen fürs Ziel.
- **`Block.extra`** (Minuten): zusätzliche Fokus-/Zielzeit dieser Woche (Verlängern im Popup, „Fokuszeit
  hinzufügen“ im Assistenten), zählt zusätzlich zum Wochenziel.
- **`data.focusSessions`**: `[{ id, ref: { type: "task"|"project"|"goal", id }, title, goalId?, projectId?, date,
  start, end?, plan?, done?, blockId?, eventId? }]` – Minuten ab Mitternacht; `end` fehlt = läuft gerade (höchstens
  eine). Zusammengeführt je `id` wie die anderen Listen. Ein vergangener Fokusblock mit überlappender Einheit wird
  `done`, sonst `missed`.
- **`data.focus`**: `{ order?: string[] (eigene Reihenfolge, Schlüssel wie "project:<id>"), excludedProjects?:
  string[] }`.
- **Apple Kalender:** Beim Schreiben eines Fokusblocks bzw. einer festen Fokuszeit hängt der Server an die Notiz
  einen Abschnitt `In der Fokuszeit:` mit den Einheiten darin (`✓ Titel (45 min)` erledigt, `• Titel (20 min)`
  gestoppt, `▶ Titel (läuft)`). Beim Zurücklesen wird dieser Abschnitt entfernt (`stripFocusNotes`), damit er nicht
  in `notes` landet; die Prüfsummen schließen ihn ein (geänderte Einheiten → Termin wird neu geschrieben).
- **Migration 3 → 4** (Client, `src/store.ts`): Fokus-Ziel anlegen (Wochenstunden aus den bisherigen Aufgabenblöcken
  geschätzt), Blöcke mit `source.type` `task`/`project` und `projectTask` an Zielblöcken entfernen. Ältere Server-
  und Client-Stände ignorieren die neuen Felder.

### Pausen (`data.pauses`, optional, ohne Versionswechsel)

„Nur leeren“ im Menü **Neu planen…** der App (`src/reset.ts`): `[{ id, kind: "day" | "week", date }]` – `kind:
"day"` pausiert den Tag `date`, `kind: "week"` die Woche ab Montag `date`. Die `id` ist fest (`day:<date>` bzw.
`week:<Montag>`), damit zwei Geräte dieselbe Pause anlegen; zusammengeführt je `id` wie die anderen Listen (Aufheben
= Eintrag löschen).

- **App:** plant an pausierten Tagen nichts (die Zeit der Ziele wandert auf andere Tage, Ziele werden nicht gekürzt);
  in einer pausierten Woche keine Warnungen zu offenen Zielen; für pausierte Tage kein „Verpasst“. Beim Leeren werden
  die offenen, noch nicht begonnenen Blöcke gelöscht – wie jeder gelöschte Block verschwinden sie beim nächsten
  Abgleich aus Apple Kalender. Ein „Neu planen“ (Woche bzw. ein Ziel) löscht ebenso nur offene Blöcke; die neuen
  Blöcke haben neue `id`s.
- **Server:** keine „Block verpasst“-Push für pausierte Tage; das Morgen-Briefing nennt die Pause; keine Wochenbilanz
  für eine pausierte Woche. Sonst nur durchgereicht. Ältere App- und Server-Stände ignorieren das Feld (sie planen
  dort ggf. wieder; die neue App verteilt solche Blöcke beim nächsten Planen um).

### Zeitfenster an Orten (`FixedEvent.kind === "window"`)

Ein fester Termin mit `kind: "window"` und `placeId` ist ein **Zeitfenster an einem Ort** (einmalig oder wöchentlich,
Ausnahmen wie bei Terminen). Es blockiert in der App nichts; der Planer füllt es mit passenden Zielen/Aufgaben.

- Nach Apple nur, wenn `settings.appleWindows === true` (eine Einstellung für alle Orte; ein `place.appleWindows`
  älterer App-Versionen wird ignoriert); sonst – auch wenn der Ort fehlt – wird es nicht geschrieben, und bereits
  geschriebene Vorkommen werden gelöscht.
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
- **Ganztägige Termine** (`allDay: true`, App: Kontrollkästchen „Ganztägig“; einmalig, mehrtägig über `endDate` oder
  wöchentlich; `start` 0, `end` 1440, nie bei Zeitfenstern): `DTSTART;VALUE=DATE:<date>` und
  `DTEND;VALUE=DATE:<Tag nach endDate bzw. date>` (Ende exklusiv wie in Apple), `TRANSP:TRANSPARENT`; keine
  Standard-Erinnerung (`settings.defaultAlarms` gilt nicht), eigene `alarms` zählen ab 0:00. Wie ganztägige
  Apple-Termine blockieren sie die Planung nicht (App: Ganztagszeile). Der Fingerabdruck bekommt nur bei
  ganztägigen Terminen ein Zusatzfeld – bestehende Termine werden nach dem Update nicht neu geschrieben.
- `UID: allplan-ev-<eventId>-<YYYYMMDD>`, Datei `allplan-ev-<eventId>-<YYYYMMDD>.ics`, Kennzeichen
  `X-ALLPLAN-EVENT:<eventId>`; Titel, Ort, Notiz, Link, Erinnerungen vom Termin; Anfahrt/Rückweg nicht.
- **Nur Richtung AllPlan → Apple:** Wird ein solches Vorkommen in Apple Kalender verschoben oder geändert, stellt
  der nächste Abgleich die AllPlan-Fassung wieder her; wird es dort gelöscht, legt er es neu an. Feste Termine also
  in AllPlan ändern (absagen/verschieben über „Nur diesen Termin …“). Blöcke behalten ihre Rückrichtung (siehe oben).
  **Ausnahme ganztägige einmalige Termine:** Werden sie in Apple auf andere Tage gelegt oder verlängert (weiterhin
  ganztägig), übernimmt der Abgleich die neuen Tage (`date`/`endDate`, zählt als `movedFromApple`). Ändert sich der
  Beginntag, wird das Objekt unter der neuen UID neu angelegt und das alte gelöscht. Andere Änderungen (Titel, Uhrzeit
  statt ganztägig …) werden wie bei allen festen Terminen überschrieben.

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
Erinnerungen per Push nur, wenn der Apple-Abgleich nicht eingerichtet oder ausgeschaltet ist (sonst kommen sie über
Apple, siehe „Kanal der Erinnerungen“); ein `channel` älterer App-Versionen wird ignoriert.
Wann was gesendet wird: [server/README.md, „Web Push“](README.md#web-push).

### Einstellung „Verpasstes“: `data.settings.missedMode`

```ts
interface Settings { /* … */ missedMode?: 'catchup' | 'gentle' | 'drop' }  // fehlt = 'catchup'
```
Gehört dem Client (Planer-Dokument, wird synchronisiert): wie die App verpasste Zielblöcke behandelt – `'catchup'`
neu einplanen (Standard, wie ältere Stände ohne das Feld), `'gentle'` nur wo Platz ist (höchstens ein Block pro Tag,
Rest losgelassen), `'drop'` nicht nachholen. Der Server liest es nur für die Push-Mitteilung „verpasst“: bei `'drop'`
Titel „<Titel> HH:MM verpasst“ ohne „neu planen?“, sonst (auch bei unbekannten Werten) wie bisher „Block verpasst – neu
planen?“. Schlüssel (`m:<Block>:<Tag>:<Ende>`) und Tag (`missed:<Block-ID>`) bleiben gleich.

### „Fester Rhythmus“ je Ziel: `goal.rhythm`, `block.slot`

```ts
interface Goal { /* … */ rhythm?: { on: true; slots?: RhythmSlot[]; sig?: string } }  // fehlt = aus
interface RhythmSlot { id: string; weekday: number /* 0 = Mo */; start: number; end: number /* Minuten */ }
interface Block { /* … */ slot?: string }  // nur Blöcke von Rhythmus-Zielen: id des Platzes
```
Gehört dem Client (Planer-Dokument, ohne Versionswechsel; ältere App-Stände reichen die Felder unverändert durch):
Die App legt die Blöcke eines solchen Ziels jede Woche auf dieselben Plätze; `slots` fehlt = die App wählt sie beim
nächsten Planen, `sig` = Fingerabdruck der Ziel-Einstellungen bei der Wahl. Die Blöcke sind ganz normale Blöcke (Apple
Kalender, Erinnerungen, Briefing unverändert). Der Server liest nur `rhythm.on === true` für die Push-Mitteilung
„verpasst“: Bei Blöcken eines Rhythmus-Ziels verfällt Verpasstes immer – Text wie bei `missedMode: 'drop'` („<Titel>
HH:MM verpasst“, ohne „neu planen?“), unabhängig von `settings.missedMode`.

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

## Projekte (Projektmanager à la Trello/Notion, einfach)

Projekte und Aufgaben liegen **nicht** im Dokument `planner`, sondern als einzelne Zeilen (Migration `0006`), damit
Claude (MCP) und Kurzbefehle einzelne Aufgaben ändern können, ohne das ganze Dokument zu überschreiben. Die App
gleicht sie per **Delta** ab und schreibt per **Batch** mit **feldweisem Zusammenführen**.

> **Backup/Export:** Der Export/Import der App muss Projekte und Aufgaben mit umfassen (Client-Aufgabe): exportieren
> = Ergebnis von `GET /api/projects/changes?since=0` (alle Seiten); importieren = `POST /api/projects/batch` mit
> `base: 0` je Zeile (neue IDs nicht nötig, bestehende Zeilen werden feldweise überschrieben).

### Datenmodell

**Projekt**

| Feld | Typ | Regeln / Bedeutung |
| --- | --- | --- |
| `id` | Text | vom Client vergeben, `^[A-Za-z0-9_-]{1,64}$` (z. B. `crypto.randomUUID()`) |
| `name` | Text | 1–200 Zeichen, Pflicht beim Anlegen |
| `color` | Text \| null | `#rrggbb` |
| `columns` | Liste | 1–20 × `{ id, name, done }`; `id` `^[A-Za-z0-9_-]{1,32}$`, `name` 1–60; **genau eine** Spalte `done: true`. Standard: `ideas` „Ideen“, `todo` „To do“, `doing` „In Arbeit“, `done` „Erledigt“ (done) |
| `goalId` | Text \| null | **Standard-Ziel** der Aufgaben dieses Projekts (`planner.goals[].id`, ≤ 64 Zeichen); Aufgaben ohne eigenes `goalId` erben es. Der Server prüft die Existenz nicht |
| `weeklyMinutes` | Zahl \| null | Wochenziel in Minuten (0–10080) |
| `remindersList` | Text \| null | verknüpfte Liste in Apple Erinnerungen (Name, 1–200); eindeutig (ohne Groß/klein) unter nicht gelöschten Projekten |
| `archived` | bool | |
| `sort` | Zahl | Reihenfolge der Projekte (aufsteigend) |

**Aufgabe** (auch Unteraufgabe)

| Feld | Typ | Regeln / Bedeutung |
| --- | --- | --- |
| `id` | Text | wie oben |
| `projectId` | Text | Pflicht beim Anlegen; Projekt muss existieren (nicht gelöscht) |
| `parentId` | Text \| null | Unteraufgabe: übergeordnete Aufgabe im **selben** Projekt; **nur eine Ebene** (die übergeordnete hat selbst kein `parentId`, eine Aufgabe mit Unteraufgaben kann keine Unteraufgabe werden) |
| `title` | Text | 1–500, Pflicht beim Anlegen (wird getrimmt) |
| `status` | Text | Spalten-ID des Projekts; fehlt sie beim Anlegen → Standardspalte (`todo`, sonst erste nicht erledigte) |
| `priority` | 0–3 | 0 keine, 1 niedrig, 2 mittel, 3 hoch |
| `due` | Text \| null | `YYYY-MM-DD` |
| `dueTime` | Zahl \| null | Minuten ab Mitternacht (0–1439, Server-Zeitzone); ohne `due` automatisch `null` |
| `estimate` | Zahl \| null | geschätzte Dauer in Minuten (0–100000) |
| `noSchedule` | bool | `true` = nicht in der Fokuszeit (steht nicht in der Fokus-Liste) |
| `tags` | Text[] | ≤ 20 × 1–40 Zeichen, Doppelte entfernt |
| `notes` | Text | Markdown, ≤ 20 000 Bytes (UTF-8), wird nicht getrimmt |
| `checklist` | Liste | ≤ 100 × `{ id, text (1–300), done }`, IDs eindeutig |
| `places` | Objekt | `{ preferred: Ort-ID[], excluded: Ort-ID[] }` je ≤ 20; Orte gehören dem Client (Server prüft nur das Format) |
| `goalId` | Text \| null | Wochenziel (`planner.goals[].id`, ≤ 64 Zeichen, ab Migration 0008), für das die Fokus-Einheiten der Aufgabe zählen. `null` (Standard, auch bei älteren Zeilen) = wie Hauptaufgabe bzw. `project.goalId`; `""` = ausdrücklich kein Ziel. Existenz wird nicht geprüft (die App ignoriert unbekannte IDs) |
| `sort` | Zahl | Reihenfolge innerhalb von Projekt/Spalte bzw. unter Geschwistern |
| `reminder` | `{ id, list }` \| null | **nur lesen**: verknüpfte Apple-Erinnerung (setzt nur der Erinnerungen-Abgleich) |

Jede Zeile hat zusätzlich `version` (globale Änderungsnummer der letzten Änderung), `deleted`, `createdAt`,
`updatedAt` (ISO). Gelöschte Zeilen sind **Grabsteine** und enthalten nur `id`, `deleted: true`, `version`,
`updatedAt` (Aufgaben auch `projectId`). Steuerzeichen (außer Tab/Zeilenumbruch) werden in Texten abgelehnt.

Grenzen: 200 Projekte, 2000 Aufgaben je Projekt, 200 Operationen und 512 KB je Batch.

### `GET /api/projects/changes?since=<seq>&limit=<n>`

Liefert alle Projekte und Aufgaben, die sich seit `since` geändert haben (Standard `since=0`, `limit` 1–1000,
Standard 500):

```json
{ "next": 57, "more": false, "reset": false, "serverTime": "2026-12-11T09:00:00.000Z",
  "projects": [ { "id": "p1", "name": "Haushalt", "columns": [ … ], "version": 12, "deleted": false, … } ],
  "items":    [ { "id": "a1", "projectId": "p1", "title": "…", "version": 57, … }, { "id": "x", "projectId": "p1", "deleted": true, "version": 40, "updatedAt": "…" } ] }
```

- Den Wert `next` speichern und bei der nächsten Anfrage als `since` schicken. `more: true` → sofort weiter abfragen.
- `since=0` (Erstabgleich) liefert nur lebende Zeilen; danach kommen auch Grabsteine.
- Wird ein Projekt gelöscht, werden alle seine Aufgaben mit **derselben** Version zu Grabsteinen; eine Seite
  trennt Zeilen gleicher Version nie (eine Seite kann deshalb größer als `limit` sein).
- `reset: true`: `since` war älter als die Aufbewahrung der Grabsteine (180 Tage) → lokalen Stand **vollständig**
  durch die Antwort ersetzen (alle Seiten).
- Nebenläufigkeit: Versionen werden in der Schreib-Transaktion vergeben; ein Leser sieht nie eine Version, deren
  Zeilen noch fehlen. Mehrfach geliefert werden kann eine Zeile, verloren geht keine.

### `POST /api/projects/batch`

```json
{ "ops": [
  { "type": "project", "id": "p1", "base": 0, "set": { "name": "Haushalt" } },
  { "type": "item", "id": "a1", "base": 0, "set": { "projectId": "p1", "title": "Fenster putzen", "estimate": 60 } },
  { "type": "item", "id": "a2", "base": 41, "at": 1765443600000, "set": { "status": "done" } },
  { "type": "item", "id": "a3", "base": 41, "delete": true }
] }
```

- `base`: Version der Zeile, auf der die Änderung beruht (beim Anlegen oder unbekannt `0`).
- `at`: Zeitpunkt der Änderung beim Client in ms (für Offline-Änderungen wichtig; Standard = Ankunft, Werte in der
  Zukunft werden auf „jetzt“ begrenzt).
- `set`: **nur die geänderten Felder** (jedes Feld wird geprüft, unbekannte/serverseitige Felder → `400`).
- `delete: true` statt `set`: Grabstein. Projekt löschen löscht alle Aufgaben mit; Aufgabe löschen löscht ihre
  Unteraufgaben mit. Erneutes Löschen ist ok.
- `restore: true` (mit `set`, alle Felder): **Löschen rückgängig** – ein Grabstein wird wieder zur Zeile (gleiche ID,
  im Protokoll als `create`); ist die Zeile nicht gelöscht bzw. unbekannt, wirkt die Operation wie ein normales `set`.
  Ein gelöschtes Projekt kommt ohne seine Aufgaben zurück; die App schickt sie im selben Batch danach mit `restore`
  (Projekt → Hauptaufgaben → Unteraufgaben). Ohne `restore` wird `set` auf einer gelöschten Zeile abgelehnt.
- Operationen werden der Reihe nach angewendet (Projekt anlegen und im selben Batch Aufgaben darin anlegen geht)
  und gemeinsam in **einer** Transaktion gespeichert.

**Zusammenführen (je Feld):** Ein Feld aus `set` wird übernommen, wenn es sich auf dem Server seit `base` nicht
geändert hat. Hat es sich geändert (gleichzeitige Änderung auf einem anderen Gerät, durch Claude oder durch
Erinnerungen), gewinnt die **jüngere** Änderung: `at` des Clients gegen den Zeitpunkt der Server-Änderung (bei
Gleichstand bleibt der Serverwert). Nicht geschickte Felder bleiben unberührt. Es gibt also **keinen 409** – das
Ergebnis steht in der Antwort.

**Folgeänderungen des Servers:** Projektwechsel einer Aufgabe nimmt ihre Unteraufgaben mit; passt die Spalte
nicht zum neuen Projekt (und wurde `status` nicht mitgeschickt), kommt die Aufgabe in die Standardspalte.
Entfernte Spalten: Aufgaben dort wandern in die Standardspalte. `dueTime` ohne `due` wird `null`.

Antwort:

```json
{ "seq": 61, "results": [
  { "type": "project", "id": "p1", "ok": true,  "row": { …aktuelle Zeile… } },
  { "type": "item",    "id": "a2", "ok": false, "error": "Unbekannte Spalte: fertig", "row": { …aktuelle Serverzeile oder null… } }
] }
```

- `400` nur bei kaputter Struktur (dann wurde **nichts** gespeichert; der Fehlertext beginnt mit `ops[i]:`).
- Regelverstöße einer einzelnen Operation (Projekt fehlt/gelöscht, Spalte unbekannt, zweite Ebene, Grenzen,
  Erinnerungsliste doppelt, Zeile gelöscht …) → `ok: false` nur für diese Operation, sie hinterlässt nichts; die
  übrigen gelten. Der Client übernimmt `row` (Serverstand) und verwirft seine Änderung.
- Der Client übernimmt bei `ok: true` die zurückgegebene `row` (inkl. neuer `version`) als neuen Stand.

**Empfohlener Client-Ablauf:** lokale Änderungen je Zeile als `{ base, at, set }` sammeln (mehrere Änderungen
desselben Felds überschreiben sich, `base` bleibt die zuletzt vom Server bekannte Version) → bei Verbindung
`POST /api/projects/batch` (in Blöcken ≤ 200) → danach `GET /api/projects/changes?since=<next>` bis `more: false`.
Für die Sortierung reicht ein Zahlenwert zwischen den Nachbarn (z. B. Mittelwert).

### `GET /api/projects/log?before=<seq>&limit=<n>&id=<zeilen-id>`

Änderungsprotokoll (neueste zuerst, `limit` ≤ 200, 90 Tage aufbewahrt) – für „Verlauf“ und „Rückgängig“:

```json
{ "entries": [ { "seq": 61, "entity": "item", "id": "a2", "source": "claude", "actor": "tok_…", "at": "…",
  "diff": { "op": "update", "fields": { "status": ["todo", "done"] } } } ] }
```

`source`: `app` | `claude` | `shortcut`; `actor`: ID des Tokens (bei Claude/Kurzbefehl). `diff.op`: `create`,
`update`, `delete`; `fields`: `[alt, neu]` (lange Texte gekürzt). Rückgängig = Batch mit den alten Werten (gelöschte
Zeilen mit `restore`). Die App macht es so über ihren gemeinsamen Rückgängig-Verlauf (`src/undo.ts`,
`ProjectStore.undo` in `src/projects/store.ts`): jede Nutzeränderung merkt sich den Stand der geänderten Zeilen
vorher.

### Projektaufgaben im Planer (`data.projectTasks`)

Der Server liest für Apple Kalender, Push und `get_schedule_info` nur das Planer-Dokument. Damit Fokus-Einheiten an
Projektaufgaben dort einen Titel haben, pflegt die App einen **Spiegel** der Projektaufgaben in der Fokus-Liste:

```json
"projectTasks": [ { "id": "<Aufgaben-ID>", "projectId": "p1", "project": "Umzug", "title": "Kartons packen",
                    "minutes": 90, "priority": 2, "done": false, "deadline": "2026-12-20", "color": "#3366ff",
                    "preferredPlaces": ["…"], "excludedPlaces": ["…"], "goalId": "<Ziel-ID>", "order": 3,
                    "weekly": 240 } ]
```

Der Spiegel wird nur von der App geschrieben (abgeleitet aus Projekten/Aufgaben, siehe `src/projects/adapter.ts`):
alle offenen Aufgaben (auch ohne Schätzung, `minutes: 0`), nicht in der Erledigt-Spalte, nicht `noSchedule`, Projekt
nicht archiviert; eine Aufgabe mit offenen Unteraufgaben wird durch diese ersetzt. Nicht mehr offene Aufgaben
bleiben mit `done: true` drin, solange Blöcke oder Fokus-Einheiten auf sie verweisen. `goalId` = aufgelöstes Ziel
(Aufgabe → Hauptaufgabe → Projekt), nur wenn es das Ziel gibt; `weekly` = `project.weeklyMinutes` (Ausgleich in der
Liste); `order` = `sort`. Er wird wie alle id-Listen je id zusammengeführt. Blöcke mit `source.type: "project"` bzw.
`projectTask` an Zielblöcken (bis Datenversion 3) legt die App nicht mehr an; der Server kann sie weiterhin schreiben
(Titel `„<project>: <title>“`).

## API-Tokens (Claude, Kurzbefehle)

Nur mit App-Sitzung (nie mit einem Token selbst). Tokens beginnen mit `ap_`, Server speichert nur den SHA-256.

| Route | Body / Antwort |
| --- | --- |
| `GET /api/tokens` | `{ tokens: [TokenInfo], scopes: [...], mcpUrl, remindersUrl }` |
| `POST /api/tokens` | `{ name: "Claude Code", scopes: ["projects:read","projects:write"] }` → `201 { token: "ap_…", …TokenInfo }` – **Klartext nur dieses eine Mal** anzeigen (Kopieren-Knopf) |
| `POST /api/tokens/:id/revoke` | sofort ungültig (auch OAuth-Verbindungen inkl. Refresh-Token) → `{ ok: true }`, sonst `404` |
| `POST /api/tokens/:id/delete` | widerrufenes Token aus der Liste entfernen → `{ ok: true }`, sonst `404` |

`TokenInfo`: `{ id, name, kind: "api"|"oauth", scopes, prefix (erste Zeichen zum Wiedererkennen), clientId,
createdAt, lastUsedAt, revokedAt, expiresAt }`. OAuth-Verbindungen (claude.ai) erscheinen automatisch mit
`kind: "oauth"` und dem Namen des Clients. Scopes: `projects:read` (lesen über MCP), `projects:write`
(ändern über MCP), `reminders` (nur `POST /api/reminders/sync`). Höchstens 50 aktive Tokens.
Vorschlag für die UI: zwei Vorlagen „Claude (MCP)“ = `projects:read`+`projects:write` und „Kurzbefehl
Erinnerungen“ = `reminders`; `mcpUrl`/`remindersUrl` zum Kopieren anzeigen.

## MCP-Server (`/mcp`) für Claude

Streamable HTTP (JSON-RPC 2.0), Protokollversionen `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`.
Antworten immer als `application/json` (kein SSE; `GET`/`DELETE /mcp` → `405`), zustandslos (keine
`Mcp-Session-Id`). Notifications → `202`. Auth: `Authorization: Bearer <API-Token oder OAuth-Access-Token>` mit
Scope `projects:read`; Schreib-Werkzeuge brauchen zusätzlich `projects:write`. Fehlt/ungültig → `401` mit
`WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource/mcp"`; falscher Scope →
`403 insufficient_scope`. Rate-Limit je Token: 60 Anfragen/Minute, 2000/Tag → `429` mit `Retry-After`.
Browser-Ursprünge: nur `ALLOWED_ORIGINS`, `https://claude.ai`, `https://claude.com` (sonst `403`).

Werkzeuge: `list_projects` (inkl. Standard-Ziel `goalId`), `list_tasks` (Filter `project`, `status`, `dueBefore`, `text`, `includeDone`,
`includeSubtasks`, `limit`), `get_task`, `create_task`, `add_subtask`, `update_task` (inkl. `appendNotes`; alle drei
mit `goalId`: Text ≤ 64 Zeichen, `null` = erben, `""` = kein Ziel; Aufgaben liefern ihr eigenes `goalId` mit),
`move_task` (`status` | `done`, `project`, `parentId`, `position`), `search`, `get_schedule_info`
(Wochenziel, offene Aufgaben, Summe der Schätzungen, Aufgaben ohne Schätzung, überfällig, fällig in 7 Tagen,
`focusQueueMinutes`; dazu `focus` aus dem Planer-Dokument: `weeklyHours`, `fixedFocusTimes`,
`plannedNext7DaysMinutes`, `workedThisWeekMinutes`, `running`, `manualOrder`, `queue` (die ersten 20) und
`queueLength`). `noSchedule` heißt in den Werkzeugen „nicht in der Fokuszeit“. Projekte/Spalten dürfen per ID oder Name angegeben werden. Änderungen
laufen über dieselbe Zusammenführung wie die App und stehen im Protokoll mit `source: "claude"`.

## OAuth 2.1 (claude.ai „Custom Connector“)

| Route | Zweck |
| --- | --- |
| `GET /.well-known/oauth-protected-resource[/mcp]` | RFC 9728: `resource` = `<origin>/mcp`, `authorization_servers` = `[<origin>]` |
| `GET /.well-known/oauth-authorization-server` | RFC 8414 Metadaten |
| `POST /oauth/register` | RFC 7591 dynamische Registrierung: `redirect_uris` (1–5, nur `https://…` oder `http://127.0.0.1|localhost|[::1]…`), `client_name`, `token_endpoint_auth_method` (`none` Standard, `client_secret_post`/`_basic` → Secret). Hostname nur DNS-Zeichen (`a-z0-9.-`, IDN als Punycode) oder `[IPv6]`. Begrenzung: 10/h je IP, 50 gesamt (unbenutzte nach 1 Tag gelöscht, bei vollem Kontingent schon nach 10 min) |
| `GET /oauth/authorize` | Zustimmungsseite (HTML): Client-Name, Ziel-Host, Scopes, Passwortfeld (`APP_PASSWORD`). Ungültige Parameter → Fehlerseite (`400`), **keine** automatische Weiterleitung (DCR ist offen → sonst offene Weiterleitung); nach geprüfter `redirect_uri` mit Link zurück (`error`, `state`, `iss`) |
| `POST /oauth/authorize` | Formular; CSRF-Cookie + Origin-Prüfung; Fehlversuch-Limit wie `/api/login` (10/h je IP, gemeinsamer Zähler) |
| `POST /oauth/token` | `authorization_code` (+ `code_verifier`, PKCE **S256 Pflicht**, `redirect_uri` exakt) und `refresh_token` (rotierend; altes wird ungültig). Wird ein schon rotiertes Refresh-Token erneut benutzt oder ein Code zweimal eingelöst, wird die ganze Verbindung widerrufen. Body ≤ 8 KB |
| `POST /oauth/revoke` | RFC 7009 |

Access-Token `apo_…` gilt 1 Stunde, Refresh-Token `apr_…` 60 Tage; Scopes nur `projects:read projects:write`
(nie `reminders`). Codes gelten 5 Minuten und nur einmal. Diese Routen antworten mit
`Access-Control-Allow-Origin: *` (keine Cookies); die Zustimmungsseite verbietet Einbetten (`frame-ancestors
'none'`) und Skripte.

## Apple Erinnerungen (`POST /api/reminders/sync`)

Für einen iOS-Kurzbefehl (Anleitung: [docs/shortcuts.md](../docs/shortcuts.md)). Auth: API-Token mit Scope
`reminders`; Rate-Limit 30/Minute, 1000/Tag. Body ≤ 512 KB, ≤ 500 Erinnerungen.

```json
{ "reminders": [ { "id": "…", "title": "Milch", "list": "Einkauf", "due": "2026-12-12T09:00:00+01:00",
                   "notes": "", "priority": 1, "completed": false, "modified": "2026-12-11T08:00:00Z" } ],
  "created": [ { "itemId": "…", "reminderId": "…" } ],
  "config": { "createProjects": true } }
```

- `due`: `""` (keine), `YYYY-MM-DD` oder ISO 8601 (mit `Z`/`+01:00` → Server-Zeitzone; 00:00 = ganztägig);
  unlesbar → Fälligkeit bleibt unverändert. `priority`: Apple 0–9 oder `none|low|medium|high`/`niedrig|mittel|hoch`.
  `completed`: bool oder `true/false/ja/nein/1/0`. `modified` optional.
- Liste → Projekt mit `remindersList` gleichen Namens; unbekannt → neues Projekt (außer `createProjects: false`).
- Antwort (flach für Kurzbefehle):

```json
{ "ok": true,
  "complete": { "<reminderId>": "1" }, "reopen": { "<reminderId>": "1" },
  "update": { "<reminderId>": { "title": "…", "due": "…", "notes": "…", "list": "…", "priority": 1, "priorityText": "high" } },
  "create": [ { "itemId": "…", "title": "…", "list": "…", "due": "…", "notes": "…", "priority": 0, "priorityText": "none" } ],
  "editCount": 2, "createCount": 1,
  "counts": { "received": 4, "imported": 1, "changedInAllPlan": 2, "linked": 0, "offered": 1, "projectsCreated": 0 },
  "warnings": [], "summary": "4 Erinnerungen · 1 neu in AllPlan · …" }
```

`editCount` = Einträge in complete+reopen+update, `createCount` = Länge von `create` (für „Wenn > 0“ im
Kurzbefehl). Toleriert: `reminders`/`created` als einzelnes Objekt statt Liste oder als `""`.

Regeln: Zuordnung über die Erinnerungs-ID (keine Doppel). Drei-Wege-Vergleich je Feld (Titel, Notizen,
Priorität, Fälligkeit, erledigt, Liste) gegen den zuletzt abgeglichenen Stand: nur eine Seite geändert → diese
gewinnt; beide → jüngere Änderung (`modified` gegen Feldzeitpunkt in AllPlan; ohne `modified` gewinnt die
Erinnerung). Erledigt: eine Änderung gewinnt gegen keine Änderung, beim ersten Verknüpfen gewinnt „erledigt“;
erledigt in Erinnerungen → Aufgabe in die `done`-Spalte, wieder geöffnet → Standardspalte. Erledigte, nie
verknüpfte Erinnerungen werden nicht importiert. In AllPlan gelöschte Aufgabe → Erinnerung wird abgehakt (nie
gelöscht). Gelöschte Erinnerungen erkennt der Server nicht. `create` enthält offene Hauptaufgaben verknüpfter
Projekte ohne Erinnerung (≤ 50, erneut erst nach 10 Minuten); fehlt die Rückmeldung `created`, wird eine später
auftauchende Erinnerung gleichen Titels in derselben Liste verknüpft statt doppelt importiert.

## Stand im Client

Der Client (`src/sync.ts`, `src/Account.tsx`, `src/merge.ts`) setzt diesen Vertrag um: Anmeldung, benannte
Dokumente mit Drei-Wege-Zusammenführung bei `409`, Offline-Betrieb, Anzeige von `data.external` (🍎) und
gesperrten Blöcken (📌), Apple-Einstellungen (`enabled`, `mode`, `read`; `settings.appleWindows` im Datendokument) und „Jetzt mit Apple abgleichen“,
Auswahl „Apple-Kalender“ an Zielen, Aufgaben und Terminen samt Kalenderfarben (`src/appleCalendars.tsx`),
Web Push (`src/push.ts`, `src/notify.ts`, `src/Notifications.tsx`, `public/push-sw.js`).
Ende-zu-Ende geprüft mit `npm run e2e` in `server/` (siehe README, „Lokal testen“).

**Projekte im Client** (`src/projects/`): Offline-Kopie in IndexedDB (`kv.ts`), Delta-Abgleich und Warteschlange
mit `{ base, at, set }` je Zeile, Wiederholung mit exponentieller Wartezeit (`store.ts`), Board/Liste/Galerie und
Detailansicht (`ProjectsUI.tsx`, `ItemDetail.tsx`), Spiegel für den Planer (`adapter.ts`), Token-Verwaltung
(`TokensPanel.tsx`, Einstellungen → **Zugriffs-Tokens** → **Neues Token**, Berechtigungen **Projekte lesen**,
**Projekte bearbeiten**, **Apple Erinnerungen**, je Eintrag **Widerrufen**), Feld **Erinnerungsliste** in den
Projekt-Einstellungen, Projekte im Backup (Schlüssel `projectsBackup` in der Backup-Datei; Import = Batch mit
`base: 0`). Ende-zu-Ende geprüft im E2E-Schritt „Projekte (App)“.
