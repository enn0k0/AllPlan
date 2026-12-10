# AllPlan

Ein flexibler Wochenplaner mit persönlichem Assistenten. Statt starrer Termine legst du fest,
**was** du pro Woche schaffen willst – AllPlan verteilt es automatisch in deine freie Zeit.

AllPlan ist eine Web-App (PWA): Sie läuft im Browser, lässt sich auf dem iPhone wie eine normale App auf den
Home-Bildschirm legen und funktioniert auch offline. Optional gibt es einen kleinen eigenen Server, der deine Daten
zwischen mehreren Geräten abgleicht und AllPlan mit **Apple Kalender (iCloud)** verbindet.

Dieses Repository kannst du kopieren („forken“) und damit deine **eigene** AllPlan-Installation betreiben. Die
Anleitung unten führt Schritt für Schritt durch die Einrichtung – ganz ohne Terminal, nur im Browser.

## Funktionen
- **Feste Termine** (einmalig oder wöchentlich) – z. B. Arbeit, Arzt.
- **Wochenziele** – „3× Sport à 60 min, abends“ oder „3 h Projekt in 90‑min‑Blöcken“.
- **Aufgaben** mit Aufwand, Deadline und Priorität – werden vor der Deadline eingeplant.
- **Automatische Planung** ohne Überschneidungen, mit Puffer und Tageslimit; Sitzungen werden über die Woche verteilt.
- **Assistent**: Tagesagenda, Fortschritt der Wochenziele, Warnungen bei Überschneidungen,
  gefährdeten Deadlines und verpassten Blöcken. Verpasstes wird automatisch neu eingeplant.
- Ansichten **Tag, Woche, Monat, Jahr**; Einträge antippen öffnet ein Popup (Uhrzeit per Drehrad ändern),
  freie Stelle antippen oder aufziehen legt einen Eintrag an, Blöcke und Termine lassen sich ziehen.
- Blöcke **abhaken**, **verschieben** (Assistent sucht neuen Platz) oder **fixieren**.
- **Erinnerungen** im Browser (solange der Tab offen ist) bzw. über Apple Kalender als iPhone-Mitteilung.
- Daten liegen lokal im Browser; Backup per JSON-Export/-Import.
- Optional: **Sync** zwischen Geräten und **Apple Kalender** in beide Richtungen (eigener Server, siehe Teil B/C).

---

## Was du brauchst

| | Wofür | Pflicht? |
| --- | --- | --- |
| **GitHub-Konto** (kostenlos, <https://github.com/signup>) | Kopie des Codes und Veröffentlichung der App über GitHub Pages | ja |
| **Cloudflare-Konto** (kostenlos, <https://dash.cloudflare.com/sign-up>, keine Kreditkarte nötig) | Sync-Server (Teil B) | nur für Sync/Apple |
| **Apple-ID mit Zwei-Faktor-Authentifizierung** | Abgleich mit Apple Kalender (Teil C) | nur für Apple Kalender |

**Kosten:** keine. GitHub Pages ist für öffentliche Repositorys kostenlos, der Server läuft im kostenlosen Tarif
von Cloudflare (Workers Free + D1 Free) – AllPlan braucht nur einen Bruchteil davon (Details in
[server/README.md](server/README.md#was-der-kostenlose-tarif-abdeckt)).

Die Einrichtung hat vier Teile. **Nur Teil A ist Pflicht** – danach kannst du AllPlan schon benutzen (Daten bleiben
dann im Browser des jeweiligen Geräts).

- **Teil A:** App kopieren und online stellen (ca. 10 Minuten)
- **Teil B:** eigenen Sync-Server einrichten (optional, ca. 20 Minuten)
- **Teil C:** Apple Kalender verbinden (optional, braucht Teil B)
- **Teil D:** in der App anmelden, weitere Geräte verbinden

In den Beispielen steht `<dein-name>` für deinen GitHub-Benutzernamen (bzw. deine Cloudflare-Subdomain) und
`<repo>` für den Namen deiner Kopie (normalerweise `AllPlan`). Spitze Klammern nie mit eintippen.

---

## Teil A: App kopieren und online stellen

### A1. Repository forken
1. Melde dich bei GitHub an und öffne die Seite dieses Repositorys.
2. Klicke oben rechts auf **Fork** → **Create fork**. Den Namen kannst du lassen.
3. Du landest in deiner Kopie unter `https://github.com/<dein-name>/<repo>`. Alle weiteren Schritte passieren dort.

### A2. GitHub Actions einschalten
In Forks sind die automatischen Abläufe („Workflows“) anfangs ausgeschaltet.
1. Öffne in deiner Kopie den Reiter **Actions**.
2. Klicke auf **I understand my workflows, go ahead and enable them**.

### A3. GitHub Pages einschalten
1. Reiter **Settings** → links **Pages**.
2. Unter **Build and deployment** → **Source** den Eintrag **GitHub Actions** wählen. (Mehr ist hier nicht einzustellen.)

### A4. App zum ersten Mal veröffentlichen
1. Reiter **Actions** → links **Deploy to GitHub Pages** → rechts **Run workflow**.
2. Bei „Use workflow from“ den vorausgewählten Standard-Branch lassen und auf den grünen Knopf **Run workflow** klicken.
3. Nach 1–2 Minuten erscheint ein grüner Haken. Danach wird die App bei jeder Änderung auf dem Standard-Branch
   (oder `main`) automatisch neu veröffentlicht.

> Erscheint ein roter Fehler „Pages … not enabled“ oder Ähnliches, prüfe Schritt A3 und starte den Workflow erneut.

### A5. App öffnen
Deine App liegt jetzt unter

```
https://<dein-name>.github.io/<repo>/
```

(Den genauen Link zeigt auch **Settings → Pages** oder der Workflow-Lauf unter „deploy“.) Der GitHub-Name wird
dabei kleingeschrieben.

Du kannst AllPlan ab sofort **ohne Server** benutzen: Alles wird im Browser gespeichert. Sichere deine Daten ab und
zu über den Export (JSON-Backup), denn Browser-Daten können z. B. beim Löschen des Verlaufs verloren gehen.

### A6. Auf den iPhone-Home-Bildschirm legen
1. Den App-Link in **Safari** öffnen.
2. Unten auf **Teilen** (Quadrat mit Pfeil) tippen → **Zum Home-Bildschirm** → **Hinzufügen**.
3. AllPlan startet ab dann im Vollbild wie eine normale App und funktioniert auch ohne Internet.

---

## Teil B: Eigenen Sync-Server einrichten (optional)

Der Server ist ein Cloudflare Worker mit einer kleinen Datenbank (D1). Er wird **automatisch von GitHub aus**
installiert – du musst nur ein paar Werte von Cloudflare nach GitHub kopieren.

> **Notiere dir die folgenden Werte** in einer Notiz oder besser in deinem Passwort-Manager. Die Übersicht
> [„Welches Passwort gehört wohin“](#welches-passwort-gehört-wohin) fasst alles zusammen.

### B1. Cloudflare-Konto anlegen
1. <https://dash.cloudflare.com/sign-up> öffnen, registrieren, E-Mail-Adresse bestätigen.
2. Fragt Cloudflare nach einer Website/Domain, kannst du das überspringen – AllPlan braucht keine eigene Domain.

### B2. Workers-Subdomain festlegen
1. Im Cloudflare-Dashboard links **Workers & Pages** (bzw. **Compute (Workers)**) öffnen.
2. Beim ersten Besuch fragt Cloudflare nach deiner **workers.dev-Subdomain** – wähle einen Namen, z. B. deinen
   Benutzernamen. Deine Server-Adresse wird später `https://allplan-api.<dein-name>.workers.dev` lauten.
   (Wurdest du nicht gefragt, steht die Subdomain auf der Übersichtsseite von Workers & Pages rechts.)

### B3. Account ID kopieren
Auf der Übersichtsseite von **Workers & Pages** steht rechts **Account ID** (alternativ: auf der Startseite deines
Kontos beim Kontonamen „⋯“ → **Copy account ID**). Das ist eine 32-stellige Zeichenfolge aus Ziffern und Buchstaben
a–f. → Wert **`CLOUDFLARE_ACCOUNT_ID`**.

### B4. Datenbank anlegen
1. Links **Storage & Databases** → **D1 SQL Database** → **Create** (bzw. „Create Database“).
2. Als Namen **genau `allplan`** eingeben (kleingeschrieben), Ort/Location kannst du lassen → **Create**.
3. Auf der Seite der neuen Datenbank steht die **Database ID** – eine Zeichenfolge im Format
   `1a2b3c4d-1234-5678-9abc-1234567890ab`. → Wert **`D1_DATABASE_ID`**.

> Achtung: Gebraucht wird die **ID**, nicht der Name `allplan`.

Tabellen musst du nicht anlegen – das erledigt der Deploy automatisch.

### B5. API-Token erstellen
Mit diesem Token darf GitHub den Server bei Cloudflare installieren.
1. Oben rechts auf das Personen-Symbol → **My Profile** (bzw. **Profile**) → links **API Tokens** → **Create Token**.
2. Bei der Vorlage **„Edit Cloudflare Workers“** auf **Use template** klicken.
3. Unter **Permissions** auf **+ Add more** klicken und eine Zeile **Account** → **D1** → **Edit** hinzufügen.
4. Unter **Account Resources**: **Include** → dein Konto. Unter **Zone Resources**: **Include** → **All zones**
   (lassen wie vorgegeben).
5. **Continue to summary** → **Create Token**.
6. Das angezeigte Token **sofort kopieren** – es wird nur einmal angezeigt. → Wert **`CLOUDFLARE_API_TOKEN`**.
   Das Token ist geheim: nur in GitHub eintragen (nächster Schritt), nirgends sonst.

### B6. Werte in GitHub eintragen
In deiner Kopie auf GitHub: **Settings** → links **Secrets and variables** → **Actions**.

Im Reiter **Secrets** zweimal **New repository secret**:

| Name | Wert |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | das Token aus B5 |
| `CLOUDFLARE_ACCOUNT_ID` | die Account ID aus B3 |

Im Reiter **Variables** auf **New repository variable**:

| Name | Wert |
| --- | --- |
| `D1_DATABASE_ID` | die Database ID aus B4 (die lange ID, **nicht** `allplan`) |
| `ALLOWED_ORIGINS` | **optional**, normalerweise weglassen (siehe unten) |

Die Namen müssen genau so geschrieben werden (Großbuchstaben, Unterstriche).

**Zu `ALLOWED_ORIGINS`:** Der Server nimmt aus Sicherheitsgründen nur Anfragen von der Adresse deiner App an. Diese
Adresse (`https://<dein-name>.github.io`) trägt der Deploy **automatisch** ein – aus deinem GitHub-Namen. Die
Variable brauchst du nur, wenn die App woanders läuft (z. B. unter einer eigenen Domain). Dann trägst du dort die
Adresse(n) ein, ohne Pfad und ohne `/` am Ende, mehrere durch Komma getrennt, z. B.
`https://plan.example.org,https://<dein-name>.github.io`.

### B7. Server installieren (deployen)
1. Reiter **Actions** → links **Server testen und deployen** → **Run workflow** → Standard-Branch lassen →
   **Run workflow**.
2. Nach 1–3 Minuten sollte ein grüner Haken erscheinen. Ein Klick auf den Lauf zeigt bei Problemen die
   Fehlermeldung (siehe [Fehlerbehebung](#fehlerbehebung)).

Künftig wird der Server bei jeder Änderung im Ordner `server/` auf dem Standard-Branch (oder `main`) automatisch
neu installiert.

### B8. Server-Adresse herausfinden
Im Cloudflare-Dashboard unter **Workers & Pages** steht jetzt ein Worker **allplan-api**. Seine Adresse lautet

```
https://allplan-api.<dein-name>.workers.dev
```

(steht auch auf der Seite des Workers unter **Domains & Routes** bzw. „Visit“). Zum Testen im Browser
`https://allplan-api.<dein-name>.workers.dev/api/docs/planner` öffnen – die Antwort
`{"error":"Nicht angemeldet."}` bedeutet: Der Server läuft.

### B9. Geheimnisse beim Worker hinterlegen
Diese Werte bekommt nur der Server – nicht GitHub.
1. Cloudflare-Dashboard → **Workers & Pages** → **allplan-api** → **Settings** → **Variables and Secrets** → **+ Add**.
2. Für jeden Eintrag: **Type: Secret** wählen (nicht „Text“!), Name und Wert eintragen. Gibt es eine Auswahl
   **Environment**, dort **Production** lassen.
3. Zum Schluss **Deploy** (bzw. „Save and deploy“) klicken.

| Name | Wert | Wann? |
| --- | --- | --- |
| `APP_PASSWORD` | ein **selbst ausgedachtes, langes Zufallspasswort** (mindestens 20 Zeichen) – damit meldest du dich in der App an | jetzt |
| `APPLE_ID` | deine Apple-ID (die E-Mail-Adresse deines Apple-Kontos) | erst in Teil C |
| `APPLE_APP_PASSWORD` | das app-spezifische Passwort von Apple | erst in Teil C |

> **`APP_PASSWORD` gut wählen:** Die Server-Adresse ist öffentlich erreichbar, und dieses Passwort ist der einzige
> Schutz deiner Daten. Nimm **mindestens 20 zufällige Zeichen** – am einfachsten lässt du es von deinem
> Passwort-Manager erzeugen (oder im Terminal mit `openssl rand -base64 24`) und speicherst es dort. Kein Wort, kein
> Name, kein Passwort, das du anderswo benutzt.

Secrets bleiben bei späteren automatischen Deploys erhalten; du setzt sie nur einmal.

Weiter mit **Teil D**, wenn du Apple Kalender nicht brauchst – sonst zuerst Teil C.

---

## Teil C: Apple Kalender verbinden (optional)

### C1. App-spezifisches Passwort bei Apple erstellen
AllPlan bekommt **nicht** dein normales Apple-Passwort, sondern ein eigenes „app-spezifisches Passwort“. Es gilt nur
für Kalender und ähnliche Protokolle (nicht für Zahlungen, iCloud Drive usw.) und lässt sich jederzeit einzeln
widerrufen. Voraussetzung ist die Zwei-Faktor-Authentifizierung (heute bei Apple-IDs Standard).
1. <https://account.apple.com> öffnen und anmelden.
2. **Anmeldung und Sicherheit** → **App-spezifische Passwörter** → **+** bzw. **Passwort erstellen**.
3. Als Bezeichnung `AllPlan` eingeben.
4. Apple zeigt ein Passwort im Format `abcd-efgh-ijkl-mnop` – **sofort kopieren**, es wird nur einmal angezeigt.

### C2. Apple-Daten beim Worker hinterlegen
Wie in B9 (Cloudflare → allplan-api → Settings → Variables and Secrets → **+ Add**, **Type: Secret**):
- `APPLE_ID` = deine Apple-ID (E-Mail-Adresse)
- `APPLE_APP_PASSWORD` = das Passwort aus C1 (mit Bindestrichen, so wie angezeigt)

Dann **Deploy** klicken.

### C3. Abgleich in der App einschalten
Voraussetzung: Du bist in der App angemeldet (Teil D1).
1. In AllPlan oben rechts auf das **Zahnrad** (Einstellungen) tippen → Abschnitt **Konto & Sync**. Im Abschnitt **Apple Kalender** muss jetzt **„Eingerichtet: ja“** stehen.
2. **„Mit Apple Kalender abgleichen“** einschalten.
3. Für den Anfang **„Nur auf Knopfdruck“** wählen und auf **„Jetzt mit Apple abgleichen“** tippen. Dabei legt AllPlan
   in iCloud den Kalender **„AllPlan“** an, in dem deine geplanten Blöcke erscheinen.
4. Unter **„Diese Kalender als feste Termine lesen“** ankreuzen, welche deiner Kalender AllPlan berücksichtigen soll
   (z. B. „Arbeit“, „Privat“). Erneut abgleichen.
5. Läuft alles wie gewünscht, auf **„Automatisch (alle 15 min)“** umstellen.

Der allererste Abgleich großer Kalender kann sich über mehrere Läufe verteilen; die App zeigt dann „Abgleich läuft
noch (x von y)“.

### C4. Gut zu wissen
- **Eigener Kalender je Ziel, Aufgabe oder Termin:** Nach dem ersten Abgleich gibt es beim Bearbeiten von Zielen,
  Aufgaben und festen Terminen das Feld **„Apple-Kalender“**. Standard ist „AllPlan“; wählst du z. B. „Arbeit“,
  landen die Einträge dort und erscheinen in AllPlan in dessen Farbe.
- **Keine Doppel:** Liest AllPlan einen Kalender, in den es auch selbst schreibt, werden die eigenen Einträge beim
  Lesen übersprungen. AllPlan ändert oder löscht nur Termine, die es selbst angelegt hat.
- **Feste Termine nur in eine Richtung:** Feste Termine aus AllPlan werden nach Apple geschrieben. Änderst oder
  löschst du so einen Termin in Apple Kalender, stellt der nächste Abgleich die AllPlan-Fassung wieder her – feste
  Termine also bitte in AllPlan ändern. (Geplante **Blöcke** dagegen darfst du in Apple verschieben oder löschen;
  AllPlan übernimmt das.)
- **Erinnerungen** an Blöcken kommen über Apple Kalender als normale iPhone-Mitteilungen – auch wenn AllPlan
  geschlossen ist.
- Lässt sich der Kalender „AllPlan“ nicht anlegen, lege ihn in Apple Kalender selbst an (iCloud, Name genau `AllPlan`).
- **Zugriff widerrufen:** auf account.apple.com beim app-spezifischen Passwort „AllPlan“ auf **Widerrufen**.

---

## Teil D: In der App anmelden und Geräte verbinden

### D1. Erstes Gerät
1. AllPlan öffnen → oben rechts auf das **Zahnrad** (Einstellungen) tippen → Abschnitt **Konto & Sync**.
2. **Server-Adresse:** `https://allplan-api.<dein-name>.workers.dev` (aus B8).
3. **Passwort:** dein `APP_PASSWORD` (aus B9).
4. **Anmelden.** Hast du vorher schon ohne Server geplant, werden diese Daten hochgeladen.

### D2. Weitere Geräte (z. B. Mac und iPhone)
1. Auf dem zweiten Gerät die App öffnen (gleicher Link wie in A5) und genauso anmelden.
2. Fragt die App „Auf dem Server und auf diesem Gerät gibt es schon Daten. Was soll gelten?“, wähle auf einem neuen
   Gerät **„Server-Daten übernehmen“**. („Zusammenführen“ behält Einträge von beiden Seiten; „Lokale Daten
   hochladen“ **überschreibt** den Server – nur wählen, wenn du das wirklich willst.)
3. Ab dann gleichen sich die Geräte automatisch ab. Offline gemachte Änderungen werden später übertragen.

### D3. Sicherheit
- Dein `APP_PASSWORD` gibst du **nur** in der App bei der Anmeldung ein. Das Cloudflare-Token, die Account ID und
  die Apple-Daten trägst du **nur** an den in dieser Anleitung genannten Stellen ein – niemals in die App, in eine
  Datei des Repositorys, in ein Issue, einen Chat oder eine E-Mail.
- Im Repository selbst stehen keine Geheimnisse. Die Database ID und der GitHub-/Subdomain-Name sind nicht geheim.
- Hast du ein Geheimnis versehentlich veröffentlicht: das Cloudflare-Token unter My Profile → API Tokens
  löschen/neu erstellen, das Apple-Passwort widerrufen und neu erstellen, `APP_PASSWORD` neu setzen (alle
  App-Sitzungen beenden: siehe [server/README.md](server/README.md#zugriff-widerrufen)).

---

## Welches Passwort gehört wohin

| Name | Was ist das? | Wo eintragen? | Geheim? |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Token, mit dem GitHub den Server installieren darf (B5) | GitHub → Settings → Secrets and variables → Actions → **Secrets** | **ja** |
| `CLOUDFLARE_ACCOUNT_ID` | ID deines Cloudflare-Kontos (B3) | GitHub → … → Actions → **Secrets** | nein (aber dort gut aufgehoben) |
| `D1_DATABASE_ID` | ID der Datenbank `allplan` (B4) | GitHub → … → Actions → **Variables** | nein |
| `ALLOWED_ORIGINS` | Adresse(n) der App, optional (B6) | GitHub → … → Actions → **Variables** | nein |
| `APP_PASSWORD` | selbst gewähltes Passwort für die Anmeldung in der App (B9) | Cloudflare → allplan-api → Settings → Variables and Secrets (**Secret**) – und beim Anmelden in der App | **ja** |
| `APPLE_ID` | deine Apple-ID (E-Mail-Adresse) (C2) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | ja (persönlich) |
| `APPLE_APP_PASSWORD` | app-spezifisches Passwort von account.apple.com (C1) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | **ja** |
| Server-Adresse | `https://allplan-api.<dein-name>.workers.dev` (B8) | in der App: Zahnrad (Einstellungen) → Konto & Sync | nein |

---

## Fehlerbehebung

| Problem | Ursache und Lösung |
| --- | --- |
| Workflow „Server testen und deployen“ endet grün, aber es gibt keinen Worker | `CLOUDFLARE_API_TOKEN` fehlt oder ist falsch benannt (Hinweis im Lauf: „Deploy wird übersprungen“). Secret anlegen (B6), Workflow erneut starten. |
| „D1_DATABASE_ID ist keine gültige Database ID“ oder **„Invalid uuid“** | In der Variable steht der **Name** (`allplan`) statt der **ID**. Die lange ID aus B4 eintragen. |
| „In server/wrangler.toml steht noch die Platzhalter-database_id“ | Variable `D1_DATABASE_ID` fehlt oder ist falsch benannt (Reiter **Variables**, nicht Secrets). |
| Fehler „Authentication error“ / „not authorized“ beim Deploy | Token ohne die nötigen Rechte (B5: Vorlage „Edit Cloudflare Workers“ **plus** Account → D1 → Edit) oder falsche `CLOUDFLARE_ACCOUNT_ID`. Neues Token erstellen und Secret ersetzen. |
| Fehler „Couldn't find a D1 DB with the name … allplan“ | Die Datenbank heißt anders. In Cloudflare eine Datenbank mit genau dem Namen `allplan` anlegen und deren ID verwenden. |
| App meldet beim Anmelden **„Falsches Passwort.“** (401) | Eingegebenes Passwort ≠ `APP_PASSWORD` beim Worker. Auf Tippfehler, Leerzeichen am Ende und Groß-/Kleinschreibung achten; ggf. `APP_PASSWORD` neu setzen (B9). Nach 10 Fehlversuchen pro Stunde ist die Anmeldung vorübergehend gesperrt. |
| App meldet **„Server nicht erreichbar“**, obwohl die Adresse im Browser `{"error":"Nicht angemeldet."}` zeigt | Die Adresse der App ist beim Server nicht freigegeben (CORS). Prüfe im letzten Deploy-Lauf die Zeile „Erlaubte Ursprünge“. Läuft die App nicht unter `https://<dein-name>.github.io`, die Variable `ALLOWED_ORIGINS` setzen (B6) und den Server-Workflow neu starten. |
| „Server nicht erreichbar“ und auch im Browser kommt keine Antwort | Server-Adresse falsch (Subdomain prüfen, B8) oder Deploy fehlgeschlagen (Reiter Actions). Die Adresse muss mit `https://` beginnen. |
| Apple Kalender: **„Eingerichtet: nein“** | `APPLE_ID` und/oder `APPLE_APP_PASSWORD` fehlen beim Worker oder wurden als „Text“ statt „Secret“ angelegt bzw. nicht mit **Deploy** gespeichert (C2). |
| Apple-Abgleich meldet „401“ | Apple lehnt die Zugangsdaten ab: Apple-ID falsch geschrieben oder app-spezifisches Passwort widerrufen/falsch. Neues Passwort erstellen (C1) und Secret ersetzen. |
| Unten erscheint **„Neue Version verfügbar“** | Es gibt ein Update der App. Auf **„Neu laden“** tippen. Auf dem iPhone ggf. die App ganz schließen und neu öffnen. |
| App-Link zeigt „404 – There isn't a GitHub Pages site here“ | Pages-Quelle nicht auf „GitHub Actions“ gestellt (A3) oder der Pages-Workflow ist noch nicht gelaufen (A4). |

---

## Updates aus dem Original übernehmen
Auf der GitHub-Seite deiner Kopie zeigt GitHub an, wenn das Original neuere Änderungen hat. Mit **Sync fork** →
**Update branch** übernimmst du sie; App und Server werden danach automatisch neu installiert.

---

## Entwicklung
```bash
npm install
npm run dev      # lokaler Entwicklungsserver (http://localhost:5173)
npm test         # Tests der Planungslogik
npm run build    # Produktions-Build nach dist/
```

Kernlogik: `src/scheduler.ts` (Planung + Analyse), UI: `src/App.tsx`, `src/WeekView.tsx`, `src/Popup.tsx`, `src/Panels.tsx`,
Sync: `src/sync.ts`, `src/Account.tsx`.

Server, Einrichtung per Terminal (`wrangler`), API, lokale Tests und technische Details:
[server/README.md](server/README.md) und [server/CLIENT_CONTRACT.md](server/CLIENT_CONTRACT.md).

Automatische Abläufe (`.github/workflows/`): `pages.yml` veröffentlicht die App, `deploy-server.yml` testet den
Server bei jedem Push und installiert ihn – beide nur vom Standard-Branch des Repositorys oder von `main`.
