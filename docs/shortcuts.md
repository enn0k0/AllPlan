<a id="top"></a>

# AllPlan ↔ Apple Erinnerungen (Kurzbefehl) · AllPlan ↔ Apple Reminders (Shortcut)

**Sprache / Language:** [🇩🇪 Deutsch](#deutsch) · [🇬🇧 English](#english)

<table>
<tr>
<td valign="top">

**[🇩🇪 Deutsch](#deutsch)**

- [Was der Kurzbefehl macht](#de-ueberblick)
- [Voraussetzungen](#de-voraussetzungen)
- [Schritt 1: Token erstellen](#de-token)
- [Schritt 2: Kurzbefehl bauen](#de-bauen)
- [Schritt 3: Automatisch ausführen](#de-automation)
- [Schritt 4: Testen](#de-testen)
- [Regeln und Grenzen](#de-regeln)
- [Fehlerbehebung](#de-fehler)
- [Technische Referenz](#de-referenz)

</td>
<td valign="top">

**[🇬🇧 English](#english)**

- [What the Shortcut does](#en-overview)
- [Requirements](#en-requirements)
- [Step 1: Create a token](#en-token)
- [Step 2: Build the Shortcut](#en-build)
- [Step 3: Run it automatically](#en-automation)
- [Step 4: Test](#en-test)
- [Rules and limits](#en-rules)
- [Troubleshooting](#en-troubleshooting)
- [Technical reference](#en-reference)

</td>
</tr>
</table>

> **Hinweis / Note:** Die Namen der Aktionen in der Kurzbefehle-App ändern sich zwischen iOS-Versionen leicht.
> Diese Anleitung nennt den deutschen und den englischen Namen; such im Zweifel im Aktionen-Suchfeld nach einem
> Teil davon. Getestet wurde die Server-Seite automatisch; den Kurzbefehl selbst bitte einmal mit einer Testliste
> prüfen (siehe Schritt 4). · Action names in the Shortcuts app vary slightly between iOS versions. This guide
> gives the German and English names; if in doubt, search for part of the name. The server side is covered by
> automated tests; please check the Shortcut itself once with a test list (see step 4).

---

<a id="deutsch"></a>

# 🇩🇪 Deutsch

<a id="de-ueberblick"></a>

## Was der Kurzbefehl macht

AllPlan hat **Projekte** (Kanban-Boards mit Aufgaben). Ein Kurzbefehl auf iPhone, iPad oder Mac gleicht sie mit
**Apple Erinnerungen** ab. Apple bietet dafür keine Server-Schnittstelle an – deshalb übernimmt der Kurzbefehl auf
deinem Gerät das Lesen und Schreiben der Erinnerungen, und der AllPlan-Server entscheidet, was sich wo ändert.

Ein Durchlauf:

1. Der Kurzbefehl liest die Erinnerungen aus den Listen, die du abgleichen willst.
2. Er schickt sie an `https://allplan-api.<dein-name>.workers.dev/api/reminders/sync`.
3. Der Server gleicht ab und antwortet mit vier Arbeitsaufträgen:
   - **`complete`** – diese Erinnerungen abhaken (in AllPlan erledigt oder gelöscht),
   - **`reopen`** – diese wieder öffnen (in AllPlan wieder geöffnet),
   - **`update`** – bei diesen Titel, Fälligkeit, Notizen, Priorität oder Liste ändern,
   - **`create`** – diese Aufgaben aus AllPlan als neue Erinnerung anlegen.
4. Der Kurzbefehl führt die Aufträge aus und meldet die IDs der neu angelegten Erinnerungen zurück (`created`).

**Zuordnung:** Jede Erinnerungsliste gehört zu einem AllPlan-Projekt mit demselben Namen (im Projekt als
„Erinnerungsliste“ hinterlegt). Gibt es noch kein Projekt für eine Liste, legt der Server eines an. Erledigte
Erinnerungen landen in der Spalte „Erledigt“, offene in der Standardspalte („To do“).

<a id="de-voraussetzungen"></a>

## Voraussetzungen

- Eigener AllPlan-Server (Teil B der [Haupt-Anleitung](../README.md#de-teil-b)) – Adresse
  `https://allplan-api.<dein-name>.workers.dev`.
- iPhone/iPad mit iOS/iPadOS 17 oder neuer bzw. Mac mit macOS 14 oder neuer, App **Kurzbefehle** (vorinstalliert).
- Eine oder mehrere Erinnerungslisten, die du abgleichen willst. Tipp: fang mit einer **neuen Testliste**
  „AllPlan Test“ an.

<a id="de-token"></a>

## Schritt 1: Token erstellen

Der Kurzbefehl meldet sich mit einem **API-Token** an, nicht mit deinem Passwort. Das Token darf nur Erinnerungen
abgleichen (Berechtigung `reminders`) – es kann weder die übrigen Daten lesen noch den MCP-Zugang nutzen.

**In der App:** Zahnrad (Einstellungen) → **Zugriffs-Tokens** → **Neues Token** → Name „Kurzbefehl iPhone“,
Berechtigung **Apple Erinnerungen** → **Erstellen**. Das Token (beginnt mit `ap_`) wird **nur einmal** angezeigt –
kopieren und gleich in Schritt 2 einfügen.

**Ohne App-Oberfläche (Terminal):**

```bash
SERVER=https://allplan-api.<dein-name>.workers.dev
# 1. Anmelden (Passwort = APP_PASSWORD)
SESSION=$(curl -s -X POST "$SERVER/api/login" -H 'content-type: application/json' \
  -d '{"password":"DEIN_APP_PASSWORD"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
# 2. Token erstellen
curl -s -X POST "$SERVER/api/tokens" -H "authorization: Bearer $SESSION" \
  -H 'content-type: application/json' -d '{"name":"Kurzbefehl iPhone","scopes":["reminders"]}'
```

Ein Token pro Gerät ist sinnvoll: dann kannst du ein verlorenes Gerät einzeln sperren (Einstellungen →
Zugriffs-Tokens → **Widerrufen**).

> Das Token ist ein Passwort. Nicht in Chats, Issues oder geteilte Kurzbefehle kopieren. Teilst du den
> Kurzbefehl, lösche vorher das Token aus der Aktion „Text“ (Teil A).

<a id="de-bauen"></a>

## Schritt 2: Kurzbefehl bauen

Kurzbefehle-App öffnen → **+** → Name **„AllPlan Erinnerungen“**. Die Aktionen fügst du über das Suchfeld unten
hinzu. „Variable“ meint im Folgenden eine **magische Variable** (antippen und „Variable auswählen“) oder eine mit
„Variable festlegen“ benannte Variable.

### Teil A – Einstellungen

1. **Text** („Text“) – Inhalt: dein Token `ap_…`.
2. **Variable festlegen** („Set Variable“) – Name `Token`, Eingabe: Text aus 1.
3. **Text** – Inhalt: `https://allplan-api.<dein-name>.workers.dev/api/reminders/sync`
4. **Variable festlegen** – Name `URL`.

### Teil B – Erinnerungen einsammeln

5. **Erinnerungen suchen** („Find Reminders“). Filter hinzufügen, oben **„Beliebige“** („Any of the following“)
   wählen:
   - „Ist erledigt“ ist **nicht** aktiviert („Is Not Completed“),
   - „Erledigt am“ ist in den **letzten 14 Tagen** („Completion Date is in the last 14 days“).

   So kommen offene Erinnerungen und kürzlich abgehakte an – Letztere braucht der Server, um „abgehakt“ zu
   erkennen. Begrenzung ausschalten.
6. **Erinnerungen suchen** ein zweites Mal – diesmal mit der Ausgabe von 5 als Eingabe (das Feld „Erinnerungen“
   in der Aktion antippen → magische Variable „Erinnerungen“ aus 5). Filter **„Liste“ ist „AllPlan Test“**. Für
   mehrere Listen weitere Filter „Liste ist …“ hinzufügen und **„Beliebige“** wählen. *(Ohne diesen Schritt werden
   alle Listen abgeglichen – für jede entsteht ein Projekt.)*
7. **Variable festlegen** – Name `Gefunden`, Eingabe: Erinnerungen aus 6.
8. **Wiederholen mit jedem** („Repeat with Each“) – Eingabe: `Gefunden`. Innerhalb der Schleife:
   1. **Datum formatieren** („Format Date“) – Datum: *Wiederholungsobjekt → Fälligkeitsdatum* („Due Date“);
      Datumsformat **ISO 8601**, „Uhrzeit einbeziehen“ an. *(Hat eine Erinnerung keine Fälligkeit, bleibt das
      Ergebnis leer – das ist richtig.)*
   2. **Wörterbuch** („Dictionary“) mit diesen Einträgen (Typ jeweils **Text**, außer `completed`):

      | Schlüssel | Wert |
      | --- | --- |
      | `id` | Wiederholungsobjekt → **Kennung** („Identifier“) – siehe [Hinweis zur ID](#de-id) |
      | `title` | Wiederholungsobjekt → **Titel** |
      | `list` | Wiederholungsobjekt → **Liste** (Name der Liste) |
      | `due` | formatiertes Datum aus 8.1 |
      | `notes` | Wiederholungsobjekt → **Notizen** |
      | `priority` | Wiederholungsobjekt → **Priorität** (Text wie „Hoch“/„High“ wird verstanden) |
      | `completed` | Typ **Boolesch** oder Text: Wiederholungsobjekt → **Ist erledigt** („Is Completed“) |
      | `modified` | *optional:* Wiederholungsobjekt → Änderungsdatum, falls angeboten, als ISO 8601 |

   3. **Zu Variable hinzufügen** („Add to Variable“) – Variable `Liste`, Eingabe: Wörterbuch aus 8.2.

   **Ende der Wiederholung**.

<a id="de-id"></a>

> **Hinweis zur ID:** Der Server braucht für jede Erinnerung eine **dauerhafte, eindeutige** Kennung. Bietet dein
> iOS bei „Wiederholungsobjekt“ die Eigenschaft **„Kennung“/„Identifier“** an, nimm sie. Fehlt sie, nimm das
> **Erstellungsdatum** („Creation Date“) über *Datum formatieren* → ISO 8601 mit Uhrzeit (ändert sich nie, auch
> nicht beim Umbenennen oder Verschieben). Wichtig: **Überall** im Kurzbefehl muss die ID genau gleich gebildet
> werden (Teil B, D und E). Wechselst du die Methode später, hält der Server alle Erinnerungen für neu – dann
> die verknüpften Projekte vorher leeren oder in einer neuen Liste starten.

### Teil C – An AllPlan senden

9. **Wörterbuch** – ein Eintrag: Schlüssel `reminders`, Typ **Array**/„Liste“, Wert: Variable `Liste`.
   *(Liegt nur eine Erinnerung oder keine vor, ist das auch in Ordnung.)*
10. **Inhalte von URL abrufen** („Get Contents of URL“) – URL: Variable `URL`. „Mehr anzeigen“:
    - Methode **POST**,
    - Header: `Authorization` = `Bearer ` + Variable `Token` (mit Leerzeichen nach „Bearer“),
    - Anfragetext **Datei** („File“) → Wörterbuch aus 9. Das Wörterbuch wird so als JSON gesendet.
      *(Bei Anfragetext „JSON“ müsstest du die Felder hier noch einmal eintragen.)*
    - zusätzlicher Header `Content-Type` = `application/json`.
11. **Variable festlegen** – Name `Antwort`, Eingabe: Inhalt der URL.
12. *(optional)* **Mitteilung anzeigen** („Show Notification“) – Text: **Wörterbuchwert** `summary` aus `Antwort`.

### Teil D – Änderungen auf vorhandene Erinnerungen anwenden

13. **Wörterbuchwert abrufen** („Get Dictionary Value“) – Schlüssel `editCount` aus `Antwort`.
14. **Wenn** („If“) – Ergebnis aus 13 **ist größer als 0**. Innerhalb:
    1. **Wörterbuchwert abrufen** `complete` aus `Antwort` → **Variable festlegen** `Abhaken`.
    2. **Wörterbuchwert abrufen** `reopen` aus `Antwort` → **Variable festlegen** `Öffnen`.
    3. **Wörterbuchwert abrufen** `update` aus `Antwort` → **Variable festlegen** `Ändern`.
    4. **Wiederholen mit jedem** – Eingabe `Gefunden`. Innerhalb:
       1. Die **ID** dieses Wiederholungsobjekts genauso bilden wie in 8.2 (z. B. Kennung, oder Erstellungsdatum
          über *Datum formatieren*).
       2. **Wörterbuchwert abrufen** – Schlüssel: die ID, Wörterbuch: `Abhaken`.
          **Wenn** Ergebnis **hat einen Wert** („has any value“) → **Erinnerung bearbeiten** („Edit Reminder“ /
          „Set … of Reminder“): Wiederholungsobjekt, **Ist erledigt** = an. **Ende Wenn**.
       3. Dasselbe mit `Öffnen` → **Ist erledigt** = aus.
       4. **Wörterbuchwert abrufen** – Schlüssel: die ID, Wörterbuch: `Ändern` → **Variable festlegen** `Neu`.
          **Wenn** `Neu` **hat einen Wert**:
          - **Wörterbuchwert abrufen** `title` aus `Neu`; **Wenn** hat einen Wert → *Erinnerung bearbeiten*:
            **Titel** = dieser Wert.
          - genauso für `notes` → **Notizen**, `due` → **Fälligkeitsdatum** (der Text wird als Datum
            erkannt; ein leerer Wert `""` heißt „keine Fälligkeit“ – dann Fälligkeitsdatum entfernen),
            `priorityText` → **Priorität** (`none`/`low`/`medium`/`high` → Keine/Niedrig/Mittel/Hoch),
            `list` → **Liste** (in die Liste dieses Namens verschieben).

          **Ende Wenn**.
    5. **Ende der Wiederholung**.

    **Ende Wenn**.

> Warum über `Gefunden` statt direkt über die IDs? Kurzbefehle kann eine Erinnerung nicht direkt per ID öffnen.
> Deshalb läuft die Schleife über die eingesammelten Erinnerungen und schlägt jede ID in den Aufträgen nach.

### Teil E – Neue Erinnerungen anlegen und zurückmelden

15. **Wörterbuchwert abrufen** `createCount` aus `Antwort`.
16. **Wenn** Ergebnis **ist größer als 0**. Innerhalb:
    1. **Wörterbuchwert abrufen** `create` aus `Antwort`.
    2. **Wiederholen mit jedem** – Eingabe: Ergebnis aus 16.1. Innerhalb:
       1. **Wörterbuchwert abrufen** `title`, `list`, `due`, `notes` aus *Wiederholungsobjekt* (vier Aktionen).
       2. **Neue Erinnerung hinzufügen** („Add New Reminder“) – Titel: `title`; Liste: `list` (die Liste muss
          existieren); „Mehr anzeigen“: Notizen `notes`, Fälligkeit `due` (wenn nicht leer).
       3. Die **ID** der neuen Erinnerung genauso bilden wie in 8.2 (Kennung bzw. Erstellungsdatum der
          Erinnerung aus 16.2.2).
       4. **Wörterbuch** – `itemId` = Wörterbuchwert `itemId` aus Wiederholungsobjekt, `reminderId` = die ID.
       5. **Zu Variable hinzufügen** – Variable `Angelegt`.
       6. *Nur bei der Erstellungsdatum-Methode:* **Warten** („Wait“) **1 Sekunde**, damit zwei neue Erinnerungen
          nicht dieselbe ID bekommen.

       **Ende der Wiederholung**.
    3. **Wörterbuch** – `created` (Typ Array) = Variable `Angelegt`.
    4. **Inhalte von URL abrufen** – wie in 10, Anfragetext: Wörterbuch aus 16.3.

    **Ende Wenn**.

Fertig. Fehlt die Rückmeldung einmal (z. B. Funkloch), ist das nicht schlimm: Taucht beim nächsten Lauf eine
Erinnerung gleichen Titels in derselben Liste auf, verknüpft der Server sie mit der Aufgabe statt sie doppelt zu
importieren.

<a id="de-automation"></a>

## Schritt 3: Automatisch ausführen

Kurzbefehle-App → **Automation** → **+** (bzw. „Neue Automation“):

- **Tageszeit** („Time of Day“) – z. B. 7:00, Wiederholung täglich. Für mehrere Läufe pro Tag mehrere
  Automationen anlegen (z. B. 7:00, 12:00, 18:00).
- und/oder **App** → **„Ist geöffnet“** → App **Erinnerungen** (oder Safari bzw. die AllPlan-Web-App auf dem
  Home-Bildschirm, falls in der Liste).

Jeweils Kurzbefehl **„AllPlan Erinnerungen“** auswählen und **„Sofort ausführen“** („Run Immediately“) wählen,
„Bei Ausführung mitteilen“ aus. Grenze: 30 Aufrufe pro Minute, 1000 pro Tag und Token – das reicht für
stündliche Läufe locker.

<a id="de-testen"></a>

## Schritt 4: Testen

1. In Erinnerungen in „AllPlan Test“ zwei Erinnerungen anlegen, eine davon mit Fälligkeit.
2. Kurzbefehl starten. Die Mitteilung meldet z. B. „2 Erinnerungen · 2 neu in AllPlan“. In AllPlan gibt es jetzt
   ein Projekt „AllPlan Test“ mit zwei Aufgaben.
3. In AllPlan eine Aufgabe nach „Erledigt“ ziehen und eine neue Aufgabe anlegen. Kurzbefehl erneut starten: die
   Erinnerung ist abgehakt, die neue Aufgabe ist als Erinnerung angelegt.
4. In Erinnerungen einen Titel ändern, Kurzbefehl starten → der Titel ist in AllPlan geändert.
5. Kurzbefehl ein drittes Mal starten: Die Mitteilung meldet keine Änderungen – dann passen IDs und Abgleich.

<a id="de-regeln"></a>

## Regeln und Grenzen

- **Konflikte:** Für jedes Feld (Titel, Notizen, Priorität, Fälligkeit, erledigt, Liste) vergleicht der Server
  mit dem Stand des letzten Abgleichs. Nur eine Seite geändert → diese gewinnt. Beide geändert → die jüngere
  Änderung gewinnt (mit `modified`; ohne gewinnt die Erinnerung).
- **Löschen:** In AllPlan gelöschte Aufgaben werden in Erinnerungen nur **abgehakt**, nie gelöscht. Gelöschte
  Erinnerungen erkennt der Server nicht – lösch die Aufgabe dann auch in AllPlan (oder hak die Erinnerung ab
  statt sie zu löschen).
- **Erledigte Erinnerungen**, die AllPlan noch nie gesehen hat, werden nicht importiert.
- **Unteraufgaben** von AllPlan-Aufgaben und Unter-Erinnerungen werden nicht abgeglichen; nur Hauptaufgaben.
- **Fälligkeit:** Uhrzeit 00:00 gilt als „ganztägig“. Zeitzone ist die des Servers (Standard Europe/Berlin).
- **Mengen:** höchstens 500 Erinnerungen pro Aufruf, 50 neue Erinnerungen pro Lauf; dieselbe Aufgabe wird erst
  nach 10 Minuten erneut zum Anlegen angeboten.
- **Neue Projekte:** Willst du nicht, dass für unbekannte Listen Projekte entstehen, ergänze in Schritt 9 den
  Eintrag `config` (Wörterbuch) mit `createProjects` = `false`. Verknüpfe Listen dann in AllPlan beim Projekt
  („Erinnerungsliste“).
- **Datenschutz:** Übertragen werden nur die Felder aus 8.2, an deinen eigenen Server.

<a id="de-fehler"></a>

## Fehlerbehebung

| Meldung / Problem | Ursache und Lösung |
| --- | --- |
| `{"error":"Token fehlt oder ist ungültig."}` (401) | Token falsch kopiert, widerrufen oder Header falsch. Header-Name `Authorization`, Wert `Bearer ap_…` (ein Leerzeichen). |
| 403 „Dem Token fehlt die Berechtigung „reminders““ | Token ohne Berechtigung **Apple Erinnerungen** – neues Token mit `reminders` erstellen. |
| 429 „Zu viele Anfragen“ | Mehr als 30 Läufe pro Minute oder 1000 pro Tag. Automationen seltener auslösen; das Limit setzt sich von selbst zurück. |
| 400 „reminders[3].id fehlt …“ | Für eine Erinnerung war die ID leer. Prüfen, ob die gewählte ID-Eigenschaft existiert ([Hinweis zur ID](#de-id)). |
| 400 „… muss true oder false sein“ | `completed` enthält einen unerwarteten Text. Typ **Boolesch** im Wörterbuch wählen. |
| Jede Erinnerung wird bei jedem Lauf neu importiert | Die ID ändert sich zwischen den Läufen (z. B. Titel als ID benutzt). Eine dauerhafte ID wählen. |
| Neue Erinnerungen entstehen doppelt | Rückmeldung (Teil E) fehlt oder die dort gebildete ID unterscheidet sich von Teil B. |
| „Server nicht erreichbar“ / Zeitüberschreitung | Server-Adresse in Teil A prüfen (`https://…/api/reminders/sync`). |

<a id="de-referenz"></a>

## Technische Referenz

`POST /api/reminders/sync`, Header `Authorization: Bearer ap_…`, Body (JSON, ≤ 512 KB):

```json
{ "reminders": [ { "id": "…", "title": "Milch", "list": "Einkauf", "due": "2026-12-12T09:00:00+01:00",
                   "notes": "", "priority": "Hoch", "completed": false } ],
  "created": [ { "itemId": "…", "reminderId": "…" } ],
  "config": { "createProjects": true } }
```

Antwort:

```json
{ "ok": true,
  "complete": { "<id>": "1" }, "reopen": { "<id>": "1" },
  "update": { "<id>": { "title": "…", "due": "2026-12-12", "priorityText": "high" } },
  "create": [ { "itemId": "…", "title": "…", "list": "…", "due": "", "notes": "", "priority": 0, "priorityText": "none" } ],
  "editCount": 2, "createCount": 1,
  "counts": { "received": 4, "imported": 1, "changedInAllPlan": 2, "linked": 0, "offered": 1, "projectsCreated": 0 },
  "warnings": [], "summary": "…" }
```

Kurzbefehle-Eigenheiten werden toleriert: ein einzelnes Wörterbuch statt einer Liste, leere Variablen als `""`,
`completed` als „Ja“/„Nein“/„Yes“/„No“, Priorität als Text oder Apple-Zahl 0–9. Details:
[server/CLIENT_CONTRACT.md](../server/CLIENT_CONTRACT.md#apple-erinnerungen-post-apiremindersync).

[↑ nach oben](#top)

---

<a id="english"></a>

# 🇬🇧 English

<a id="en-overview"></a>

## What the Shortcut does

AllPlan has **projects** (Kanban boards with tasks). A Shortcut on iPhone, iPad or Mac syncs them with **Apple
Reminders**. Apple offers no server API for this – so the Shortcut reads and writes the reminders on your device,
and the AllPlan server decides what changes where.

One run:

1. The Shortcut reads the reminders from the lists you want to sync.
2. It sends them to `https://allplan-api.<your-name>.workers.dev/api/reminders/sync`.
3. The server merges and replies with four work orders:
   - **`complete`** – mark these reminders completed (done or deleted in AllPlan),
   - **`reopen`** – reopen these (reopened in AllPlan),
   - **`update`** – change title, due date, notes, priority or list of these,
   - **`create`** – create these AllPlan tasks as new reminders.
4. The Shortcut carries out the orders and reports the IDs of newly created reminders back (`created`).

**Mapping:** Each reminders list belongs to an AllPlan project with the same name (stored in the project as its
„Erinnerungsliste“, reminders list). If there is no project for a list yet, the server creates one. Completed
reminders go to the „Erledigt“ (done) column, open ones to the default column („To do“).

<a id="en-requirements"></a>

## Requirements

- Your own AllPlan server (Part B of the [main guide](../README.md#en-part-b)) – address
  `https://allplan-api.<your-name>.workers.dev`.
- iPhone/iPad with iOS/iPadOS 17 or later, or a Mac with macOS 14 or later, and the **Shortcuts** app
  (preinstalled).
- One or more reminders lists you want to sync. Tip: start with a **new test list** “AllPlan Test”.

<a id="en-token"></a>

## Step 1: Create a token

The Shortcut signs in with an **API token**, not your password. The token may only sync reminders (scope
`reminders`) – it can neither read the rest of your data nor use the MCP access.

**In the app:** gear icon („Einstellungen“) → **„Zugriffs-Tokens“** (access tokens) → **„Neues Token“** (new
token) → name “Shortcut iPhone”, permission **„Apple Erinnerungen“** → **„Erstellen“** (create). The token
(starts with `ap_`) is shown **only once** – copy it and paste it right away in step 2.

**Without the app UI (terminal):**

```bash
SERVER=https://allplan-api.<your-name>.workers.dev
# 1. Sign in (password = APP_PASSWORD)
SESSION=$(curl -s -X POST "$SERVER/api/login" -H 'content-type: application/json' \
  -d '{"password":"YOUR_APP_PASSWORD"}' | sed -E 's/.*"token":"([^"]+)".*/\1/')
# 2. Create the token
curl -s -X POST "$SERVER/api/tokens" -H "authorization: Bearer $SESSION" \
  -H 'content-type: application/json' -d '{"name":"Shortcut iPhone","scopes":["reminders"]}'
```

Use one token per device: you can then block a lost device on its own (settings → „Zugriffs-Tokens“ →
**„Widerrufen“**, revoke).

> The token is a password. Don't paste it into chats, issues or shared Shortcuts. If you share the Shortcut,
> remove the token from the “Text” action (part A) first.

<a id="en-build"></a>

## Step 2: Build the Shortcut

Open Shortcuts → **+** → name **“AllPlan Reminders”**. Add actions using the search field at the bottom.
“Variable” below means a **magic variable** (tap, then “Select Variable”) or a variable named with “Set Variable”.

### Part A – Settings

1. **Text** – content: your token `ap_…`.
2. **Set Variable** („Variable festlegen“) – name `Token`, input: the text from 1.
3. **Text** – content: `https://allplan-api.<your-name>.workers.dev/api/reminders/sync`
4. **Set Variable** – name `URL`.

### Part B – Collect reminders

5. **Find Reminders** („Erinnerungen suchen“). Add filters and choose **“Any of the following”** at the top:
   - “Is Completed” is **off** (“Is Not Completed”),
   - “Completion Date” is in the **last 14 days**.

   This returns open reminders and recently completed ones – the server needs the latter to notice
   completions. Turn the limit off.
6. **Find Reminders** a second time – this time with the output of 5 as input (tap the “Reminders” field in the
   action → magic variable “Reminders” from 5). Filter **“List” is “AllPlan Test”**. For several lists add more
   “List is …” filters and choose **“Any”**. *(Without this step all lists are synced – each gets a project.)*
7. **Set Variable** – name `Found`, input: reminders from 6.
8. **Repeat with Each** („Wiederholen mit jedem“) – input: `Found`. Inside the loop:
   1. **Format Date** („Datum formatieren“) – date: *Repeat Item → Due Date*; date format **ISO 8601**,
      “Include Time” on. *(If a reminder has no due date, the result is empty – that is correct.)*
   2. **Dictionary** („Wörterbuch“) with these entries (type **Text** each, except `completed`):

      | Key | Value |
      | --- | --- |
      | `id` | Repeat Item → **Identifier** – see [note on the ID](#en-id) |
      | `title` | Repeat Item → **Title** |
      | `list` | Repeat Item → **List** (name of the list) |
      | `due` | formatted date from 8.1 |
      | `notes` | Repeat Item → **Notes** |
      | `priority` | Repeat Item → **Priority** (text such as “High”/„Hoch“ is understood) |
      | `completed` | type **Boolean** or text: Repeat Item → **Is Completed** |
      | `modified` | *optional:* Repeat Item → modification date if offered, as ISO 8601 |

   3. **Add to Variable** („Zu Variable hinzufügen“) – variable `List`, input: dictionary from 8.2.

   **End Repeat**.

<a id="en-id"></a>

> **Note on the ID:** The server needs a **permanent, unique** identifier for every reminder. If your iOS offers
> the property **“Identifier”** on the repeat item, use it. If it is missing, use the **Creation Date** via
> *Format Date* → ISO 8601 with time (it never changes, not even when renaming or moving). Important: the ID must
> be built **exactly the same way everywhere** in the Shortcut (parts B, D and E). If you change the method later,
> the server treats all reminders as new – empty the linked projects first or start with a new list.

### Part C – Send to AllPlan

9. **Dictionary** – one entry: key `reminders`, type **Array**, value: variable `List`.
   *(One reminder or none is fine too.)*
10. **Get Contents of URL** („Inhalte von URL abrufen“) – URL: variable `URL`. “Show More”:
    - Method **POST**,
    - Header: `Authorization` = `Bearer ` + variable `Token` (with a space after “Bearer”),
    - Request Body **File** → dictionary from 9. The dictionary is then sent as JSON. *(With request body
      “JSON” you would have to enter the fields again here.)*
    - additional header `Content-Type` = `application/json`.
11. **Set Variable** – name `Response`, input: contents of URL.
12. *(optional)* **Show Notification** – text: **Get Dictionary Value** `summary` from `Response`.

### Part D – Apply changes to existing reminders

13. **Get Dictionary Value** („Wörterbuchwert abrufen“) – key `editCount` from `Response`.
14. **If** („Wenn“) – result of 13 **is greater than 0**. Inside:
    1. **Get Dictionary Value** `complete` from `Response` → **Set Variable** `ToComplete`.
    2. **Get Dictionary Value** `reopen` from `Response` → **Set Variable** `ToReopen`.
    3. **Get Dictionary Value** `update` from `Response` → **Set Variable** `ToUpdate`.
    4. **Repeat with Each** – input `Found`. Inside:
       1. Build the **ID** of this repeat item exactly as in 8.2 (e.g. Identifier, or Creation Date via
          *Format Date*).
       2. **Get Dictionary Value** – key: the ID, dictionary: `ToComplete`.
          **If** result **has any value** → **Edit Reminder** („Erinnerung bearbeiten“ / “Set … of Reminder”):
          repeat item, **Is Completed** = on. **End If**.
       3. The same with `ToReopen` → **Is Completed** = off.
       4. **Get Dictionary Value** – key: the ID, dictionary: `ToUpdate` → **Set Variable** `New`.
          **If** `New` **has any value**:
          - **Get Dictionary Value** `title` from `New`; **If** it has any value → *Edit Reminder*: **Title** =
            that value.
          - likewise `notes` → **Notes**, `due` → **Due Date** (the text is recognized as a date; an empty value
            `""` means “no due date” – then remove the due date), `priorityText` → **Priority**
            (`none`/`low`/`medium`/`high`), `list` → **List** (move into the list with that name).

          **End If**.
    5. **End Repeat**.

    **End If**.

> Why loop over `Found` instead of the IDs? Shortcuts cannot open a reminder by ID directly. So the loop runs over
> the collected reminders and looks up each ID in the work orders.

### Part E – Create new reminders and report back

15. **Get Dictionary Value** `createCount` from `Response`.
16. **If** result **is greater than 0**. Inside:
    1. **Get Dictionary Value** `create` from `Response`.
    2. **Repeat with Each** – input: result of 16.1. Inside:
       1. **Get Dictionary Value** `title`, `list`, `due`, `notes` from *Repeat Item* (four actions).
       2. **Add New Reminder** („Neue Erinnerung hinzufügen“) – title: `title`; list: `list` (the list must
          exist); “Show More”: notes `notes`, due date `due` (if not empty).
       3. Build the **ID** of the new reminder exactly as in 8.2 (Identifier or Creation Date of the reminder from
          16.2.2).
       4. **Dictionary** – `itemId` = Get Dictionary Value `itemId` from the repeat item, `reminderId` = the ID.
       5. **Add to Variable** – variable `Created`.
       6. *Only with the Creation Date method:* **Wait** **1 second**, so that two new reminders don't get the same
          ID.

       **End Repeat**.
    3. **Dictionary** – `created` (type Array) = variable `Created`.
    4. **Get Contents of URL** – as in 10, request body: dictionary from 16.3.

    **End If**.

Done. If the report-back is lost once (e.g. no signal), no harm done: if a reminder with the same title appears
in the same list on the next run, the server links it to the task instead of importing it twice.

<a id="en-automation"></a>

## Step 3: Run it automatically

Shortcuts → **Automation** → **+** (or “New Automation”):

- **Time of Day** – e.g. 7:00, repeat daily. For several runs a day, add several automations (e.g. 7:00, 12:00,
  18:00).
- and/or **App** → **“Is Opened”** → app **Reminders** (or Safari / the AllPlan web app on the home screen, if
  listed).

Pick the Shortcut **“AllPlan Reminders”** each time and choose **“Run Immediately”**, with “Notify When Run” off.
Limit: 30 calls per minute and 1000 per day per token – plenty for hourly runs.

<a id="en-test"></a>

## Step 4: Test

1. In Reminders, create two reminders in “AllPlan Test”, one with a due date.
2. Run the Shortcut. The notification says e.g. „2 Erinnerungen · 2 neu in AllPlan“ (2 reminders, 2 new in
   AllPlan). AllPlan now has a project “AllPlan Test” with two tasks.
3. In AllPlan, drag one task to „Erledigt“ (done) and create a new task. Run the Shortcut again: the reminder is
   completed, and the new task has been created as a reminder.
4. Change a title in Reminders, run the Shortcut → the title has changed in AllPlan.
5. Run the Shortcut a third time: the notification reports no changes – then IDs and sync are working.

<a id="en-rules"></a>

## Rules and limits

- **Conflicts:** For each field (title, notes, priority, due date, completed, list) the server compares with the
  state of the last sync. Only one side changed → it wins. Both changed → the newer change wins (with
  `modified`; without it, the reminder wins).
- **Deleting:** Tasks deleted in AllPlan are only **completed** in Reminders, never deleted. The server cannot
  detect deleted reminders – delete the task in AllPlan too (or complete the reminder instead of deleting it).
- **Completed reminders** that AllPlan has never seen are not imported.
- **Subtasks** of AllPlan tasks and sub-reminders are not synced; only top-level tasks.
- **Due dates:** a time of 00:00 counts as “all day”. The time zone is the server's (default Europe/Berlin).
- **Amounts:** at most 500 reminders per call, 50 new reminders per run; the same task is offered for creation
  again only after 10 minutes.
- **New projects:** If you don't want projects to be created for unknown lists, add the entry `config`
  (dictionary) with `createProjects` = `false` in step 9. Then link lists to projects in AllPlan
  („Erinnerungsliste“).
- **Privacy:** only the fields from 8.2 are sent, to your own server.

<a id="en-troubleshooting"></a>

## Troubleshooting

| Message / problem | Cause and solution |
| --- | --- |
| `{"error":"Token fehlt oder ist ungültig."}` (401, token missing or invalid) | Token copied wrongly, revoked, or wrong header. Header name `Authorization`, value `Bearer ap_…` (one space). |
| 403 „Dem Token fehlt die Berechtigung „reminders““ (token lacks permission) | Token without the **„Apple Erinnerungen“** permission – create a new token with `reminders`. |
| 429 „Zu viele Anfragen“ (too many requests) | More than 30 runs per minute or 1000 per day. Trigger automations less often; the limit resets by itself. |
| 400 „reminders[3].id fehlt …“ (id missing) | The ID was empty for one reminder. Check that the chosen ID property exists ([note on the ID](#en-id)). |
| 400 „… muss true oder false sein“ (must be true or false) | `completed` contains unexpected text. Choose type **Boolean** in the dictionary. |
| Every reminder is imported again on every run | The ID changes between runs (e.g. title used as ID). Use a permanent ID. |
| New reminders are created twice | The report-back (part E) is missing, or the ID built there differs from part B. |
| Server unreachable / timeout | Check the address in part A (`https://…/api/reminders/sync`). |

<a id="en-reference"></a>

## Technical reference

`POST /api/reminders/sync`, header `Authorization: Bearer ap_…`, body (JSON, ≤ 512 KB):

```json
{ "reminders": [ { "id": "…", "title": "Milk", "list": "Groceries", "due": "2026-12-12T09:00:00+01:00",
                   "notes": "", "priority": "High", "completed": false } ],
  "created": [ { "itemId": "…", "reminderId": "…" } ],
  "config": { "createProjects": true } }
```

Response:

```json
{ "ok": true,
  "complete": { "<id>": "1" }, "reopen": { "<id>": "1" },
  "update": { "<id>": { "title": "…", "due": "2026-12-12", "priorityText": "high" } },
  "create": [ { "itemId": "…", "title": "…", "list": "…", "due": "", "notes": "", "priority": 0, "priorityText": "none" } ],
  "editCount": 2, "createCount": 1,
  "counts": { "received": 4, "imported": 1, "changedInAllPlan": 2, "linked": 0, "offered": 1, "projectsCreated": 0 },
  "warnings": [], "summary": "…" }
```

Shortcuts quirks are tolerated: a single dictionary instead of a list, empty variables as `""`, `completed` as
“Yes”/“No”/„Ja“/„Nein“, priority as text or Apple number 0–9. Details (in German):
[server/CLIENT_CONTRACT.md](../server/CLIENT_CONTRACT.md#apple-erinnerungen-post-apiremindersync).

[↑ back to top](#top)
