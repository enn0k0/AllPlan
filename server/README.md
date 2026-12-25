# AllPlan-Server (Cloudflare Workers + D1)

Dieser Ordner enthält das Backend für AllPlan. Es

1. synchronisiert deine Planer-Daten zwischen Geräten (iPhone, Mac, …),
2. verbindet AllPlan in beide Richtungen mit **Apple Kalender (iCloud)**:
   - deine geplanten Blöcke und festen Termine erscheinen in einem eigenen Kalender **„AllPlan“** – inklusive Ort,
     Notizen und Erinnerungen – oder, wenn du einem Ziel, einer Aufgabe oder einem Termin einen deiner
     iCloud-Kalender zuweist („Apple-Kalender“), in diesem Kalender (siehe unten),
   - Termine aus deinen ausgewählten iCloud-Kalendern werden als feste Termine in AllPlan sichtbar,
   - verschiebst oder löschst du einen AllPlan-Termin in Apple Kalender, übernimmt AllPlan das,
3. gleicht sich – wenn du es in der App einschaltest – alle 15 Minuten automatisch (oder nur auf Knopfdruck) mit
   iCloud ab,
4. schickt – wenn eingerichtet – **Web-Push-Mitteilungen** an angemeldete Geräte: Erinnerungen, verpasste Blöcke,
   Morgen-Briefing, Wochenbilanz (siehe [Web Push](#web-push)).
5. speichert **Projekte** (Kanban-Spalten, Aufgaben mit Unteraufgaben, Checklisten, Notizen) mit feldweisem
   Abgleich zwischen Geräten,
6. gibt **Claude** über einen MCP-Server (`/mcp`) Zugriff auf diese Projekte – per API-Token (Claude Code) oder
   OAuth (claude.ai „Connector“), siehe [Claude/KI-Zugriff](../README.md#de-mcp),
7. gleicht Projekte mit **Apple Erinnerungen** über einen iOS-Kurzbefehl ab, siehe [docs/shortcuts.md](../docs/shortcuts.md).

Es läuft im **kostenlosen Tarif** von Cloudflare und ist für **eine Person** gedacht.

> **Tipp:** Erinnerungen, die über Apple Kalender laufen, kommen als ganz normale iPhone-Mitteilungen an –
> auch wenn AllPlan geschlossen ist. Dafür reicht es, an einem Ziel, einer Aufgabe oder einem Block Erinnerungen
> (z. B. „10 Minuten vorher“) einzustellen; alles ohne eigene Erinnerung bekommt die **Standard-Erinnerung** aus den
> Einstellungen (dieselbe gilt für die Mitteilungen in der App).

> **Einrichtung ohne Terminal:** Die Schritt-für-Schritt-Anleitung für eine eigene Installation (Fork, Cloudflare
> im Browser, automatischer Deploy über GitHub Actions) steht in der [Haupt-README](../README.md#teil-b-eigenen-sync-server-einrichten-optional).
> Dieser Text beschreibt den Weg per Terminal (`wrangler`) und die technischen Details.

---

## Was du brauchst

- Einen Computer mit [Node.js](https://nodejs.org/) (Version 20 oder neuer) und einem Terminal.
- Eine E-Mail-Adresse für ein kostenloses Cloudflare-Konto.
- Deine Apple-ID (mit aktivierter Zwei-Faktor-Authentifizierung – das ist heute Standard).

Alle Befehle unten werden im Ordner `server/` ausgeführt:

```bash
cd server
npm install
```

---

## Schritt 1: Cloudflare-Konto anlegen

1. Öffne <https://dash.cloudflare.com/sign-up> und registriere dich (kostenlos, keine Kreditkarte nötig).
2. Bestätige deine E-Mail-Adresse.

## Schritt 2: Wrangler mit deinem Konto verbinden

**Variante A – Browser-Login (am einfachsten):**

```bash
npx wrangler login
```

Es öffnet sich ein Browserfenster, dort auf „Allow“ klicken. Prüfen mit:

```bash
npx wrangler whoami
```

**Variante B – API-Token (z. B. für GitHub Actions oder wenn kein Browser verfügbar ist):**

1. Im Cloudflare-Dashboard oben rechts auf dein Profil → **My Profile** → **API Tokens** → **Create Token**.
2. Vorlage **„Edit Cloudflare Workers“** wählen. Unter „Permissions“ zusätzlich **Account → D1 → Edit** hinzufügen.
3. Token erstellen und kopieren (wird nur einmal angezeigt).
4. Im Terminal setzen:
   ```bash
   export CLOUDFLARE_API_TOKEN=dein-token
   export CLOUDFLARE_ACCOUNT_ID=deine-account-id   # steht im Dashboard rechts unter „Account ID“
   ```

## Schritt 3: Datenbank anlegen

```bash
npx wrangler d1 create allplan
```

Die Ausgabe enthält eine Zeile wie `database_id = "1234abcd-…"`. Öffne `wrangler.toml` und ersetze dort

```toml
database_id = "00000000-0000-0000-0000-000000000000"
```

durch deine ID. (Die ID ist kein Geheimnis und darf ins Repository. Wer über GitHub Actions deployt, lässt den
Platzhalter stehen und setzt stattdessen die Repository-Variable `D1_DATABASE_ID`, siehe unten.)

Trage außerdem in `wrangler.toml` unter `ALLOWED_ORIGINS` die Adresse deiner App ein (ohne Pfad, ohne `/` am
Ende), z. B.

```toml
ALLOWED_ORIGINS = "https://<dein-name>.github.io"
```

Sonst lehnt der Server Anfragen der App ab (CORS). Die `localhost`-Adressen, die dort standardmäßig stehen, sind nur
für die lokale Entwicklung (`wrangler dev`) gedacht und gehören nicht in den Produktivbetrieb. Beim Deploy über
GitHub Actions passiert beides automatisch.

Dann die Tabellen anlegen:

```bash
npx wrangler d1 migrations apply allplan --remote
```

## Schritt 4: App-spezifisches Passwort bei Apple erstellen

AllPlan bekommt **nicht** dein normales Apple-Passwort, sondern ein eigenes „app-spezifisches Passwort“, das nur
für Kalender/Kontakte/Mail-Protokolle gilt und das du jederzeit einzeln widerrufen kannst.

1. Öffne <https://account.apple.com> und melde dich an.
2. **Anmeldung und Sicherheit** → **App-spezifische Passwörter** → **+** (bzw. „Passwort erstellen“).
3. Als Namen z. B. `AllPlan` eingeben.
4. Apple zeigt ein Passwort im Format `abcd-efgh-ijkl-mnop`. Kopieren – es wird nur einmal angezeigt.

## Schritt 5: Geheimnisse (Secrets) setzen

Jeder Befehl fragt nach dem Wert; der Wert wird verschlüsselt bei Cloudflare gespeichert und taucht nirgends im Code auf.
(Gleichwertig im Dashboard: Workers & Pages → allplan-api → Settings → Variables and Secrets → Add, Type „Secret“.)

```bash
npx wrangler secret put APP_PASSWORD        # ein selbst gewähltes, langes Passwort für die AllPlan-Anmeldung
npx wrangler secret put APPLE_ID            # deine Apple-ID (E-Mail-Adresse)
npx wrangler secret put APPLE_APP_PASSWORD  # das app-spezifische Passwort aus Schritt 4
# optional, für Push-Mitteilungen (Werte von `node scripts/vapid-keys.mjs`, siehe „Web Push“):
npx wrangler secret put VAPID_PUBLIC_KEY
npx wrangler secret put VAPID_PRIVATE_KEY
npx wrangler secret put VAPID_SUBJECT       # z. B. mailto:du@example.org
```

> Falls der Worker noch nicht existiert, fragt Wrangler, ob er ihn anlegen soll – mit „Yes“ bestätigen.

> **Wichtig – `APP_PASSWORD` stark wählen:** Die Worker-Adresse ist öffentlich erreichbar, und das Passwort ist der
> einzige Schutz deiner Daten (und indirekt deines Kalenders). Das Rate-Limit bremst Rateversuche nur je Anschluss
> (IPv4-Adresse bzw. IPv6-/64-Netz); wer viele Adressen hat, kann es umgehen. Nimm deshalb **mindestens 20 zufällige
> Zeichen** – am einfachsten erzeugt mit `openssl rand -base64 24` – und speichere es in deinem Passwort-Manager.
> Ein Wort, ein Name oder ein Passwort, das du anderswo benutzt, ist nicht geeignet.

## Schritt 6: Deployen

```bash
npx wrangler deploy
```

Am Ende steht eine Adresse wie

```
https://allplan-api.<dein-name>.workers.dev
```

**Diese Worker-URL notieren** – die App braucht sie später als Server-Adresse.

> **Bei späteren Updates** (ohne GitHub Actions) vor `npx wrangler deploy` neue Tabellen anlegen:
> `npx wrangler d1 migrations apply allplan --remote` (bereits angewendete Migrationen werden übersprungen).

Kurzer Test (sollte `{"error":"Nicht angemeldet."}` liefern):

```bash
curl https://allplan-api.<dein-name>.workers.dev/api/docs/planner
```

## Schritt 7: Erster Abgleich

1. In der App mit `APP_PASSWORD` anmelden und einmal synchronisieren (damit ein Datendokument auf dem Server liegt).
2. In der App unter „Apple Kalender“ **„Mit Apple Kalender abgleichen“** einschalten (Standard: aus) und
   „Automatisch (alle 15 min)“ oder „Nur auf Knopfdruck“ wählen.
3. „Jetzt mit Apple abgleichen“ – dabei wird der Kalender **„AllPlan“** in iCloud angelegt.
4. Auswählen, welche deiner iCloud-Kalender als feste Termine gelesen werden sollen, und erneut abgleichen.

Im Modus „automatisch“ läuft der Abgleich ab dann alle 15 Minuten; ausgeschaltet fragt der Server iCloud gar nicht an.

> Lässt sich der Kalender „AllPlan“ nicht anlegen (Meldung „… konnte nicht angelegt werden“), lege ihn in Apple
> Kalender selbst an (iCloud, Name genau `AllPlan`) – der Abgleich findet und benutzt ihn dann.

Ohne fertige App kannst du den Server auch per `curl` bedienen – siehe [CLIENT_CONTRACT.md](CLIENT_CONTRACT.md).

### Eigene Kalender für Ziele, Aufgaben und Termine

Nach dem ersten Abgleich gibt es beim Anlegen und Bearbeiten von Zielen, Aufgaben und festen Terminen das Feld
**„Apple-Kalender“**. Standard ist „AllPlan (Standard)“ (wie bisher). Wählst du z. B. „Arbeit“, landen alle Blöcke
des Ziels bzw. alle Vorkommen des Termins in deinem Kalender „Arbeit“ und erscheinen in AllPlan in dessen Farbe –
auf allen Geräten gleich (die Kalenderliste mit Farben schreibt der Server ins Datendokument). Änderst du die
Zuweisung, ziehen die Termine beim nächsten Abgleich um. Angeboten werden nur Kalender, in die du schreiben darfst;
lehnt iCloud das Schreiben trotzdem ab (403), landen die Termine in „AllPlan“ und der Abgleich meldet es.

- **Feste Termine** aus AllPlan werden ebenfalls nach Apple geschrieben (jedes Vorkommen der nächsten 4 Wochen
  einzeln). Das gilt **nur in Richtung AllPlan → Apple**: Änderst oder löschst du so einen Termin in Apple Kalender,
  stellt der nächste Abgleich die AllPlan-Fassung wieder her. Bitte feste Termine in AllPlan ändern.
- **Sicherheit:** AllPlan ändert oder löscht nur Termine, die es selbst angelegt hat (gespeicherte Zuordnung und
  Dateiname `allplan-…`). Deine übrigen Termine in diesen Kalendern bleiben unberührt. Liest AllPlan einen Kalender,
  in den es auch schreibt, werden die eigenen Termine dabei übersprungen (keine Doppel).
- Erster Abgleich nach dem Update: Die festen Termine werden einmalig angelegt (bei vielen wöchentlichen Terminen
  verteilt auf ein paar Läufe, siehe Anfragekontingent). Bestehende Blöcke bleiben unverändert im Kalender „AllPlan“.

### Ganztägige Termine

Ganztägige Termine aus den gelesenen Kalendern (`DTSTART;VALUE=DATE`, auch mehrtägig – das Ende ist wie in
iCalendar exklusiv – und wiederkehrend, z. B. Geburtstage als jährliche Serie) erscheinen in AllPlan in der
Ganztagszeile über dem Zeitraster (Tag und Woche), als ganztägiger Eintrag im Monat und als Punkt in Jahr und
Wochenleiste. Termine nach Outlook-Art (00:00 bis 00:00 mit `X-MICROSOFT-CDO-ALLDAYEVENT:TRUE`, z. B. Einladungen
aus Outlook) gelten ebenfalls als ganztägig.

- **Planung:** Ganztägige Termine blockieren die automatische Planung **nicht** (ein Geburtstag oder „Messe“ heißt
  nicht, dass den ganzen Tag keine Zeit ist). Soll an einem Tag nichts geplant werden, trage in AllPlan **Urlaub**
  ein. Ein Termin mit Uhrzeit von 0 bis 24 Uhr ohne Outlook-Kennzeichen bleibt ein Termin mit Uhrzeit und blockiert.
- **Nicht sichtbar** sind ganztägige Termine, wenn ihr Kalender nicht zum Lesen ausgewählt ist, außerhalb des
  Lesefensters (heute − 7 bis heute + 56 Tage – der Monat bzw. das Jahr weiter in der Zukunft zeigt daher keine
  Apple-Termine), im Kalender „AllPlan“ selbst (er wird nie gelesen) sowie aus Kalendern, die iCloud nicht als
  CalDAV-Kalender anbietet: den automatischen **Geburtstagen** (kommen aus den Kontakten) und **abonnierten
  Kalendern** wie Feiertagen. Wer Feiertage in AllPlan sehen möchte, legt sie in einem normalen iCloud-Kalender an.

---

## Automatisch deployen mit GitHub Actions (optional)

Die Datei `.github/workflows/deploy-server.yml` testet den Server bei jedem Push, der `server/` ändert, und
deployt ihn – nur von `main` und vom Standard-Branch des Repositorys (dieselben Branches wie für die App in
`pages.yml`), nie von anderen Branches – **wenn** folgende Werte gesetzt sind
(GitHub → Repository → Settings → Secrets and variables → Actions). Manuell starten: Actions →
„Server testen und deployen“ → Run workflow.

| Name | Art | Inhalt |
| --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Secret | API-Token aus Schritt 2, Variante B |
| `CLOUDFLARE_ACCOUNT_ID` | Secret | deine Cloudflare-Account-ID |
| `D1_DATABASE_ID` | Variable | Database ID (nicht der Name!); nur entbehrlich, wenn die ID in `wrangler.toml` steht |
| `ALLOWED_ORIGINS` | Variable (optional) | Adresse(n) der App, kommagetrennt, z. B. für eine eigene Domain |

Vor dem Deploy trägt der Workflow in `wrangler.toml` ein:

- die `D1_DATABASE_ID` anstelle des Platzhalters `00000000-0000-0000-0000-000000000000` (wird auf das UUID-Format
  geprüft, damit nicht versehentlich der Name eingetragen wird),
- als `ALLOWED_ORIGINS` **nur** die Adresse(n) der App: den Inhalt der Variable `ALLOWED_ORIGINS` oder, wenn sie
  fehlt, `https://<besitzer>.github.io` (aus `github.repository_owner`, kleingeschrieben). Die lokalen
  Entwicklungsadressen (`http://localhost:…`) aus `wrangler.toml` werden dabei ersetzt – im Repository bleiben sie
  für `wrangler dev` stehen; lokale Adressen in der Variable werden ebenfalls entfernt. Der Lauf gibt die Zeile
  „Erlaubte Ursprünge: …“ aus.

Ohne `CLOUDFLARE_API_TOKEN` laufen nur die Tests, der Job bleibt grün. Die Secrets aus Schritt 5 (`APP_PASSWORD`,
`APPLE_ID`, `APPLE_APP_PASSWORD`) setzt du einmalig mit `wrangler secret put` oder im Cloudflare-Dashboard – sie bleiben bei
späteren Deploys erhalten.

---

## Was der kostenlose Tarif abdeckt

| Grenze (Workers Free / D1 Free) | AllPlan-Bedarf |
| --- | --- |
| 100 000 Anfragen pro Tag | ein paar hundert (App + 96 Cron-Läufe) |
| 50 Unteranfragen (z. B. an iCloud) pro Aufruf | der Server nutzt höchstens 45; ist mehr zu übertragen (z. B. beim allerersten Abgleich mit vielen Blöcken), folgt der Rest beim nächsten Lauf |
| 10 ms CPU-Zeit pro Aufruf | ausgewertet wird nur, was sich geändert hat, und höchstens `PARSE_BUDGET` je Lauf (siehe unten); Wartezeit auf iCloud zählt nicht mit |
| D1: 5 GB Speicher, 5 Mio. gelesene / 100 000 geschriebene Zeilen pro Tag | weit darunter |
| Cron-Trigger | einer wird benutzt (alle 15 Minuten: Web Push, danach Apple-Abgleich) |

### CPU-Limit: wie der Server unter 10 ms bleibt

Teuer ist vor allem das **Auswerten** von Terminen (iCalendar lesen, Zeitzonen, Wiederholungen auflösen) – grob
20–50 µs je Termin bzw. je Vorkommen einer Serie. Ein ganzer privater Kalender auf einmal würde das Limit schnell
sprengen. Deshalb arbeitet der Abgleich **inkrementell**:

- Jeder gelesene Termin (genauer: jede CalDAV-Ressource, also eine Serie samt ihrer geänderten Vorkommen) wird
  einzeln in D1 zwischengespeichert – mit ETag und den bereits aufgelösten Vorkommen für *heute − 7* bis
  *heute + 120 Tage* (das Lesefenster reicht nur bis *heute + 56*).
- Hat sich ein Kalender geändert (ctag), holt der Server zuerst nur die Liste „Termin + ETag“ (klein und billig)
  und lädt und wertet dann **nur neue oder geänderte Termine** aus. Gelöschte verschwinden aus dem Cache.
  Hat sich nichts geändert, wird iCloud für diesen Kalender gar nicht gefragt.
- Pro Lauf wird höchstens das **Rechenbudget `PARSE_BUDGET`** (in `wrangler.toml`, Standard `100`) verbraucht.
  Gezählt wird nach Gewicht, nicht nach Zeit (die Uhr steht in Workers während der Ausführung still): ein
  Einzeltermin wiegt 1, eine Serie so viel wie ihre Vorkommen im Horizont (wöchentlich ≈ 18, werktäglich ≈ 90).
  100 entspricht etwa 2–4 ms und lässt Puffer für Datendokument, Vergleich und das Schreiben der Blöcke.
- Was nicht drankommt, folgt beim nächsten Lauf. **Der allererste Abgleich** (oder das erste Lesen eines neu
  ausgewählten großen Kalenders) **verteilt sich daher auf mehrere Läufe** – bei 300 Terminen und 40 Serien etwa
  10–15 Läufe, mit dem Cron (alle 15 Minuten) also ein paar Stunden; mit „Jetzt abgleichen“ in der App geht es
  schneller. Bis dahin zeigt der Status „Abgleich läuft noch (x von y)“, und die schon ausgewerteten Termine sind
  bereits sichtbar (`progress: { done, total }` in `GET /api/apple/status`).
- Serien werden etwa alle zwei Monate aus der gespeicherten (gekürzten) Fassung nachgerechnet, wenn das
  Lesefenster über ihren Horizont hinauswandert – ohne erneuten Download, aber ebenfalls im Budget.
- Auch die Gegenrichtung ist sparsam: Für jeden Kalender mit AllPlan-Terminen werden zuerst nur ETags geprüft (und
  gar nichts, solange sich sein ctag nicht geändert hat); ICS für Blöcke und feste Termine wird nur erzeugt, wenn
  sich Block bzw. Termin, Ziel/Aufgabe, Zusatzfelder oder der zugewiesene Kalender geändert haben. Ein Umzug in einen
  anderen Kalender kostet zwei Anfragen (löschen + anlegen).

Im eingeschwungenen Zustand (ein paar geänderte Termine je Viertelstunde) braucht ein Lauf damit nur einen
Bruchteil des Limits. **Der bezahlte Tarif (5 $/Monat, 30 s CPU, 1000 Unteranfragen) wäre trotzdem nötig**, wenn
schon das Grundgerüst eines Laufs zu viel kostet – etwa bei einem sehr großen Datendokument (viele tausend Blöcke
oder Termine im Lesefenster, deren JSON bei jeder Änderung gelesen und geschrieben wird) – oder wenn einzelne
Ressourcen extrem schwer sind (z. B. eine tägliche Serie mit Hunderten geänderter Vorkommen; eine Ressource wird
immer am Stück ausgewertet). Anzeichen: „Exceeded CPU Limit“ im Cloudflare-Dashboard trotz kleinem
`PARSE_BUDGET`. Dann im bezahlten Tarif `PARSE_BUDGET` z. B. auf `5000` und `SUBREQUEST_BUDGET` z. B. auf `500`
setzen; ohne Bezahltarif hilft ein kleineres `PARSE_BUDGET` (z. B. `50`) oder weniger gelesene Kalender.

---

## Web Push

Optional: Der Server schickt Mitteilungen über die Push-Dienste der Browser (Apple, Google, Mozilla, Microsoft) –
auch wenn AllPlan geschlossen ist. Umgesetzt ohne Fremdbibliothek mit WebCrypto: **VAPID** (RFC 8292, ES256-JWT
je Push-Dienst) und **Verschlüsselung** nach RFC 8291 (`Content-Encoding: aes128gcm`). Die Tests prüfen die
Testvektoren aus RFC 8291, Anhang A.

### Einrichten

1. Schlüsselpaar **lokal** erzeugen (nur Node.js nötig, nichts wird hochgeladen):
   ```bash
   node scripts/vapid-keys.mjs mailto:du@example.org
   ```
2. Die drei ausgegebenen Werte als **Secrets** beim Worker eintragen – Dashboard: **Workers & Pages → allplan-api →
   Settings → Variables and Secrets → Add**, Type **Secret** (nicht „Text“, sonst entfernt sie der nächste Deploy),
   danach **Deploy** – oder per `npx wrangler secret put VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`.
   **Nie committen.**
3. Migration `0005_push.sql` anwenden (der GitHub-Workflow macht das beim Deploy; von Hand:
   `npm run migrate:remote`).
4. In der App: Zahnrad → **Benachrichtigungen** → „Auf diesem Gerät aktivieren“ (iPhone/iPad: nur als App vom
   Home-Bildschirm, ab iOS/iPadOS 16.4).

Ohne die Secrets bleibt alles beim Alten: `GET /api/push/key` meldet `configured: false`, die App zeigt „Server nicht
eingerichtet“, der Cron sendet nichts. Ein Tausch der Schlüssel macht alle Abonnements wertlos – danach auf jedem
Gerät neu aktivieren (alte Einträge verschwinden, sobald der Push-Dienst 404/410 meldet, oder per „Entfernen“).

### Was wann gesendet wird

Einstellungen in `data.settings.notify` (siehe [CLIENT_CONTRACT.md](CLIENT_CONTRACT.md#web-push)), Zeiten in der
Zeitzone `TIMEZONE` (Standard Europe/Berlin). Der Cron läuft alle 15 Minuten; eine Mitteilung geht bis zu 7½ min vor
ihrem Zeitpunkt raus (im Mittel also pünktlich).

| Art | Wann | Bedingung |
| --- | --- | --- |
| Erinnerung | Beginn − Vorlaufzeit (Erinnerungen des Blocks/der Quelle bzw. Termins, sonst Standard-Erinnerung); je Eintrag nur die nächste fällige; nicht mehr nach Beginn + 5 min | Apple-Abgleich nicht eingerichtet oder ausgeschaltet (sonst kommen Erinnerungen über Apple); geplanter Block oder fester Termin (wöchentliche nicht im Urlaub) |
| Block verpasst – neu planen? (bei `settings.missedMode` `'drop'`, „Verpasstes: Verfällt“ in der App: „<Titel> HH:MM verpasst“, ohne „neu planen?“) | nach dem Ende eines geplanten (oder von der App als verpasst markierten) Blocks, bis 2 h danach | `missed` (Standard an) |
| Morgen-Briefing | täglich um `briefingAt`, bis 2 h danach | `briefing` (nennt Urlaub bzw. Pause) |
| Wochenbilanz | sonntags 18:00, bis 3 h danach | `weekly`; nicht für eine pausierte Woche |

- **Ruhezeit** (`quietFrom`–`quietTo`): keine Erinnerungen und keine Meldungen zu verpassten Blöcken (sie werden
  nicht nachgeholt); Briefing und Wochenbilanz kommen trotzdem (ausdrücklich zu dieser Zeit gewünscht).
- **Keine Doppel:** Jede Mitteilung hat einen Schlüssel (Tabelle `push_sent`, 7 Tage aufbewahrt) und kommt einmal.
  Gesendet wird an alle angemeldeten Geräte; als gesendet gilt sie, sobald ein Gerät sie angenommen hat (bei
  vorübergehenden Fehlern wird es im nächsten Lauf erneut versucht).
- **Apple Kalender:** Ist der Apple-Abgleich eingerichtet und eingeschaltet, stehen Erinnerungen als `VALARM` in den
  Kalenderobjekten und kommen **nicht** zusätzlich per Push (keine Doppel). Eine Auswahl „Erinnerungen über“ gibt es
  nicht mehr (`settings.notify.channel` wird ignoriert).
- **Gebündelt:** Je Lauf höchstens eine Nachricht je Gerät; mehrere fällige Mitteilungen werden zusammengefasst
  („AllPlan – 3 Mitteilungen“).
- **Antippen** öffnet die App am richtigen Tag und den Block bzw. Termin (`?day=YYYY-MM-DD&block=<id>` bzw.
  `&event=<id>`; ist die App schon offen, per Nachricht des Service Workers ohne Neuladen).
- Geräte, für die der Push-Dienst **404/410** meldet, werden gelöscht; andere Fehler stehen in der Geräteliste.

### Sparsam im kostenlosen Tarif

- Ohne Secrets oder ohne angemeldetes Gerät: eine einzige Abfrage je Lauf.
- Das Planer-Dokument wird nur gelesen und ausgewertet, wenn sich seine **Version** geändert hat, der Tag
  wechselt oder 6 h vergangen sind; sonst reichen die zwischengespeicherten Kandidaten (`kv` „push:cache“,
  berechnet für die nächsten 30 h).
- Geschrieben wird nur, wenn etwas gesendet wurde (Schlüssel in `push_sent`, Status des Geräts) bzw. der
  Zwischenspeicher neu berechnet wurde – höchstens ein paar hundert Schreibvorgänge am Tag.
- Höchstens 10 Geräte; die Anfragen an Push-Dienste gehen vom Unteranfragen-Budget des Apple-Abgleichs im selben
  Lauf ab (Push läuft zuerst). VAPID-JWTs werden je Push-Dienst einmal je Lauf signiert.
- Die Adresse eines Abonnements muss `https://` sein und zu einem bekannten Push-Dienst gehören
  (`fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com`, `web.push.apple.com`/`*.push.apple.com`)
  – der Server schickt also keine Anfragen an beliebige Adressen. Größen sind begrenzt (Body 4 kB, Endpunkt 1 kB).
## Projekte, Claude (MCP) und Apple Erinnerungen

Migration `0006` (`npm run migrate:remote` bzw. automatisch über GitHub Actions) legt die Tabellen an. Die Formate
stehen in [CLIENT_CONTRACT.md](CLIENT_CONTRACT.md#projekte-projektmanager-à-la-trellonotion-einfach); hier die
Betriebsseite:

- **Tokens** für Claude Code und Kurzbefehle erstellst du in der App (Einstellungen → Tokens; Klartext wird nur
  einmal angezeigt). Ohne App-Oberfläche geht es auch per Terminal mit einer App-Sitzung:

  ```bash
  S=$(curl -s -X POST https://allplan-api.<dein-name>.workers.dev/api/login -H 'Content-Type: application/json' \
        -d '{"password":"<APP_PASSWORD>"}' | sed 's/.*"token":"\([^"]*\)".*/\1/')
  curl -s -X POST https://allplan-api.<dein-name>.workers.dev/api/tokens -H "Authorization: Bearer $S" \
       -H 'Content-Type: application/json' -d '{"name":"Claude Code","scopes":["projects:read","projects:write"]}'
  ```

- **Claude Code:** `claude mcp add --transport http allplan https://allplan-api.<dein-name>.workers.dev/mcp --header "Authorization: Bearer ap_…"`
- **claude.ai:** Einstellungen → Connectors → „Custom Connector hinzufügen“ → URL `https://allplan-api.<dein-name>.workers.dev/mcp`;
  claude.ai registriert sich selbst (OAuth 2.1 mit PKCE), du bestätigst auf der AllPlan-Seite mit deinem
  `APP_PASSWORD`. Die Verbindung erscheint danach in der Token-Liste und ist dort widerrufbar.
- **Apple Erinnerungen:** Kurzbefehl nach [docs/shortcuts.md](../docs/shortcuts.md), Token mit Scope `reminders`.
- **Grenzen je Token:** MCP 60 Anfragen/Minute und 2000/Tag, Erinnerungen 30/Minute und 1000/Tag (`429` mit
  `Retry-After`).
- **Schreibkosten (Free: 100 000 Zeilen/Tag):** eine geänderte Aufgabe ≈ 3–4 geschriebene Zeilen (Zeile, Index,
  Protokoll, Zähler je Anfrage); jede Token-Anfrage 1 Zeile (Rate-Limit-Zähler). Ein Kurzbefehl-Lauf ohne
  Änderungen schreibt nur diese eine Zeile. Der Cron räumt Protokoll (> 90 Tage), Grabsteine (> 180 Tage) und
  abgelaufene OAuth-Daten auf.

---

## Datenschutz und Sicherheit

- **Apple-Zugangsdaten** (`APPLE_ID`, `APPLE_APP_PASSWORD`) liegen ausschließlich als **Cloudflare-Secrets**
  vor: verschlüsselt gespeichert, nach dem Setzen weder im Dashboard noch über Wrangler wieder lesbar, nur für
  deinen Worker zur Laufzeit sichtbar. Sie stehen nicht im Code, nicht in der Datenbank und nicht in der App.
- Das **app-spezifische Passwort** erlaubt nur Zugriff auf Kalender (CalDAV) und ähnliche Protokolle – nicht auf
  dein Apple-Konto, deine Zahlungsdaten oder iCloud Drive.
- Das **AllPlan-Passwort** wird nie gespeichert; die App erhält nach der Anmeldung ein zufälliges Token, von dem
  der Server nur einen SHA-256-Hash speichert. Tokens laufen nach 90 Tagen ab. Nach 10 Fehlversuchen pro Stunde
  wird eine IP-Adresse (bei IPv6 das ganze /64-Netz) für die Anmeldung gesperrt. Die App speichert das Token im
  `localStorage` des Browsers; eine Content-Security-Policy (meta-Tag im Build, siehe `vite.config.ts`) verhindert,
  dass eingeschleuste Skripte laufen und es auslesen könnten.
- Die Apple-Zugangsdaten schickt der Server **nur an iCloud** (`https://*.icloud.com`) – auch wenn eine Antwort
  per Weiterleitung oder absoluter Adresse auf einen anderen Host verweist (die Anfrage wird dann abgebrochen).
  `APPLE_CALDAV_URL` ist nur für lokale Tests gedacht und akzeptiert ausschließlich iCloud oder localhost.
- Fremde Termine (z. B. Einladungen mit manipuliertem Inhalt) werden mit festen Obergrenzen ausgewertet
  (Verschachtelung, Wiederholungsregeln, Einträge je Termin), damit ein einzelner Termin den Abgleich nicht
  lahmlegen kann; Titel, Ort und Notiz zeigt die App nur als Text, Links nur mit `http(s)://`.
- **API-Tokens/OAuth:** gespeichert wird nur der SHA-256-Hash; Prüfung per Hash-Suche (kein Klartextvergleich).
  Scopes trennen Claude (`projects:read`/`projects:write`) und Kurzbefehle (`reminders`); Tokens verwalten kann
  nur eine App-Sitzung. App-Sitzungen gelten nicht für `/mcp`, Tokens nicht für die App-Routen. OAuth: nur
  `authorization_code` mit PKCE S256, exakte Redirect-URIs (nur `https` oder Loopback), Codes einmalig (5 min),
  Refresh-Tokens rotieren (Wiederverwendung eines alten Refresh-Tokens oder doppelt eingelöster Code → Verbindung
  widerrufen), Fehler werden nie automatisch an die Redirect-URI weitergeleitet; die Zustimmungsseite verlangt das `APP_PASSWORD` (gleiches Fehlversuch-Limit wie die
  Anmeldung), ist gegen CSRF (Cookie + Origin) und Einbetten geschützt. Claude sieht **nur Projektdaten** – nicht
  Planer-Dokument, Kalender oder Apple-Zugangsdaten. Falsche Tokens kosten keine Schreibvorgänge (nur eine
  Leseanfrage); erraten lassen sich 256-Bit-Tokens nicht.
- Deine **Planer-Daten** und die gelesenen Kalendertermine liegen in deiner D1-Datenbank bei Cloudflare
  (verschlüsselt auf dem Datenträger). Nur Anfragen mit gültigem Token dürfen sie lesen; Browser-Anfragen sind
  nur von den in `ALLOWED_ORIGINS` eingetragenen Adressen erlaubt.

### Zugriff widerrufen

- **Apple-Zugriff sofort sperren:** <https://account.apple.com> → Anmeldung und Sicherheit →
  App-spezifische Passwörter → beim Eintrag „AllPlan“ auf **Widerrufen**. Der Server kann danach nicht mehr auf
  iCloud zugreifen (im Status erscheint „401“).
- **Secrets löschen:** `npx wrangler secret delete APPLE_APP_PASSWORD` (und ggf. `APPLE_ID`).
- **Push-Mitteilungen abschalten:** in der App das Gerät „Entfernen“ oder die Secrets `VAPID_*` löschen (dann
  sendet der Server nichts mehr). Gespeichert sind je Gerät nur die Push-Adresse, deren Schlüssel, ein Name und der
  User-Agent.
- **Claude-/Kurzbefehl-Zugriff sperren:** in der App unter Tokens widerrufen (wirkt sofort, auch für claude.ai);
  per Terminal `npx wrangler d1 execute allplan --remote --command "UPDATE api_tokens SET revoked_at = 1, refresh_hash = NULL"`.
- **Alle App-Sitzungen beenden:** `APP_PASSWORD` neu setzen genügt nicht, weil vorhandene Tokens weiter gelten.
  Stattdessen: `npx wrangler d1 execute allplan --remote --command "DELETE FROM sessions"`.
- **Alles entfernen:** `npx wrangler delete` (Worker) und `npx wrangler d1 delete allplan` (Datenbank).
  Den Kalender „AllPlan“ kannst du in Apple Kalender wie jeden anderen löschen.

---

## Für Entwickler

```bash
npm test            # vitest (ICS, RRULE, XML, Diff, Rückrichtung, Auth, Versionierung, Ablauf gegen nachgebautes iCloud,
                    #   inkrementeller Abgleich inkl. Benchmark – Zeiten erscheinen in der Ausgabe; Projekte/Delta/
                    #   Zusammenführen, Tokens/Scopes/Rate-Limit, MCP, OAuth inkl. PKCE/Redirects, Erinnerungen)
npm run typecheck   # tsc für src/ und test/
npx wrangler dev    # lokal; Secrets dafür in server/.dev.vars (nicht einchecken!)
npm run migrate:local
npm run e2e         # Ende-zu-Ende-Test mit Browser und nachgebautem iCloud (siehe „Lokal testen“)
```

### Lokal testen

**Alles automatisch** (frische lokale Datenbanken, Nachbau, zwei Worker, App, Playwright):

```bash
cd server
npm run e2e                       # baut die App, startet alles, führt test/e2e/e2e.cjs aus, beendet alles
SHOTS=/tmp/shots npm run e2e      # zusätzlich Screenshots
E2E_SERVE=1 npm run e2e           # nur starten und laufen lassen (zum Ausprobieren im Browser), Strg+C beendet
npm run trial                     # Probelauf einer typischen Woche (test/e2e/trial.cjs), Bericht + Screenshots in trial-out/ (siehe docs/probelauf.md)
```

Voraussetzung: `npm install` im Hauptordner und in `server/`, Playwright mit Chromium (`require('playwright')`).
Der Ablauf meldet je Schritt PASS/FAIL: zwei Geräte („iPhone“ und „Mac“) anmelden und Daten übernehmen,
Ziel anlegen, gleichzeitige Änderungen (409 + Zusammenführung), offline ändern, falsches Passwort, Apple ohne
Secrets; dann gegen den Nachbau: ausgeschaltet passiert nichts, einschalten + manuell, Kalender wählen, externe
Termine (🍎) und Ausweichen der Planung, Blöcke mit `LOCATION`/`VALARM` im Kalender „AllPlan“, in Apple
verschobener Block wird verschoben und fixiert (📌), Kalender „Arbeit“ an Ziel und neuem festen Termin (Auswahl,
Schreiben, Farbe auf beiden Geräten), Umzug nach „Privat“ ohne Doppel und ohne fremde Termine anzufassen, Cron im
Modus „automatisch“; Web Push gegen einen nachgebauten Push-Dienst auf 127.0.0.1:8792 (Testnachricht
verschlüsselt und mit gültigem VAPID-JWT, Geräteliste und Testknopf in der App, Gerät entfernen, 410 → gelöscht,
Antippen-Link öffnet Tag und Block, Worker ohne VAPID → „Server nicht eingerichtet“).
Modus „automatisch“; zuletzt Projekte/Tokens/MCP (initialize, tools/list, tools/call), Erinnerungen-Abgleich und
der komplette OAuth-Ablauf (Registrierung, Zustimmung, Code + PKCE, Refresh) gegen das lokale D1 von wrangler.

MCP lokal ausprobieren: `npx @modelcontextprotocol/inspector` mit URL `http://127.0.0.1:8787/mcp` und Header
`Authorization: Bearer ap_…`, oder `claude mcp add --transport http allplan-dev http://127.0.0.1:8787/mcp --header "Authorization: Bearer ap_…"`.

**Von Hand**, in vier Terminals:

```bash
# 1) Nachgebautes iCloud auf 127.0.0.1:8790 (Einstieg) und :8791 (Partition)
cd server && npm run e2e:icloud

# 2) Worker: server/.dev.vars anlegen (steht in .gitignore, nur lokal!)
cat > server/.dev.vars <<'EOF'
APP_PASSWORD=lokal-geheim
APPLE_ID=nutzer@icloud.com
APPLE_APP_PASSWORD=abcd-efgh-ijkl-mnop
APPLE_CALDAV_URL=http://127.0.0.1:8790/
EOF
cd server && npx wrangler d1 migrations apply allplan --local && npx wrangler dev --local

# 3) App
npm run build && npx vite preview          # http://localhost:4173 (steht in ALLOWED_ORIGINS)

# 4) Im Browser: Zahnrad (Einstellungen) → Konto & Sync → Server-Adresse http://127.0.0.1:8787, Passwort lokal-geheim
```

`APPLE_CALDAV_URL` ist **nur für die Entwicklung** gedacht (Standard `https://caldav.icloud.com/`) und darf in
Produktion nicht gesetzt werden. Der Nachbau lässt sich steuern: `GET /__fake/calendars` (alle Kalender und
Termine), `PUT /__fake/object?cal=Privat&name=x.ics` mit ICS im Body (Termin anlegen/ändern wie in Apple
Kalender), `DELETE /__fake/object?…`, `GET /__fake/log`. Einen Cron-Lauf löst
`curl http://127.0.0.1:8787/cdn-cgi/local/scheduled` aus. Ohne Apple-Zeilen in `.dev.vars` zeigt die App
„Eingerichtet: nein“. Für Web Push lokal: `VAPID_*` (aus `node scripts/vapid-keys.mjs`) in `.dev.vars`;
`PUSH_ALLOW_LOOPBACK=1` erlaubt Push-Adressen auf localhost (nur für Tests mit einem Nachbau, **nie in Produktion**).

Aufbau:

| Datei | Inhalt |
| --- | --- |
| `src/index.ts` | Router, CORS, API-Routen, Cron-Handler |
| `src/auth.ts` | Passwortvergleich, Sitzungen, Rate-Limit |
| `src/doc.ts` | benannte Dokumente mit Version (optimistische Sperre) |
| `src/caldav/xml.ts` | XML-Parser mit Namespaces, Multistatus |
| `src/caldav/client.ts` | CalDAV-Client (Discovery, REPORT, PUT, DELETE, MKCALENDAR bzw. erweitertes MKCOL) hinter austauschbarem `HttpFn` |
| `src/ics/parse.ts` | iCalendar-Parser |
| `src/ics/events.ts` | Zeitzonen, RRULE, EXDATE, Overrides → `ExternalEvent` |
| `src/ics/generate.ts` | VEVENT-Erzeugung für Blöcke und feste Termine (VTIMEZONE, VALARM, Faltung) |
| `src/apple/plan.ts` | reine Logik: Zielkalender, Vorkommen fester Termine, Diff (inkl. Umzug), Rückrichtung |
| `src/apple/read.ts` | inkrementelles Lesen: Cache je Termin, ETag-Liste, Rechenbudget, Horizont |
| `src/apple/sync.ts` | Ablauf eines Abgleichs |
| `src/push/crypto.ts` | Web Push: VAPID-JWT (RFC 8292), Verschlüsselung aes128gcm (RFC 8291), base64url |
| `src/push/plan.ts` | reine Logik: Einstellungen, Kandidaten (Erinnerungen, verpasst, Briefing, Wochenbilanz), Auswahl, Bündeln |
| `src/push/send.ts` | Abonnements (D1), Versand, Cron-Schritt mit Zwischenspeicher |
| `src/push/api.ts` | Routen `/api/push/…` |
| `scripts/vapid-keys.mjs` | erzeugt lokal ein VAPID-Schlüsselpaar |
| `src/projects/model.ts` | Projekte/Aufgaben: Felder, Prüfung, Zeile ↔ API |
| `src/projects/store.ts` | feldweises Zusammenführen, Transaktion mit Versionsprüfung, Delta, Protokoll, Aufräumen |
| `src/tokens.ts` | API-Tokens, Scopes, Rate-Limit (Zähler in `api_tokens`) |
| `src/oauth.ts` | OAuth 2.1: Metadaten, DCR, Zustimmungsseite, Token, Refresh, Widerruf |
| `src/mcp/server.ts`, `src/mcp/tools.ts` | MCP (JSON-RPC über HTTP) und die Werkzeuge |
| `src/reminders.ts` | Apple-Erinnerungen-Abgleich für Kurzbefehle |
| `migrations/` | D1-Schema (`0003`: Tabelle `docs`, bisheriger Datenstand → `planner`; `0004`: Spalte `apple_blocks.calendar`, bestehende Zeilen = „AllPlan“; `0005`: Tabellen `push_subscriptions` und `push_sent`; `0006`: Projekte, Protokoll, Tokens, OAuth; `0007`: OAuth-Missbrauchserkennung) |
| `test/e2e/` | Ende-zu-Ende-Test: Nachbau als HTTP-Server, Start-Skript, Playwright-Ablauf |

Die Tests verwenden als D1-Ersatz echtes SQLite (`node:sqlite`) mit denselben Migrationen und einen
nachgebauten iCloud-CalDAV-Server (`test/helpers/fakeICloud.ts`).
