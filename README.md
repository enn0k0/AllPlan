<a id="top"></a>

# AllPlan

Flexibler Wochenplaner mit persönlichem Assistenten · A flexible weekly planner with a personal assistant.

**Sprache / Language:** [🇩🇪 Deutsch](#deutsch) · [🇬🇧 English](#english)

<table>
<tr>
<td valign="top">

**[🇩🇪 Deutsch](#deutsch)**

- [Funktionen](#de-funktionen)
- [Orte & Zeitfenster](#de-orte)
- [Fokuszeit](#de-fokuszeit)
- [Neu planen & Pausen](#de-neuplanen)
- [Verpasstes](#de-verpasstes)
- [Fester Rhythmus](#de-rhythmus)
- [Projekte](#de-projekte)
- [Was du brauchst](#de-voraussetzungen)
- [Teil A: App kopieren und online stellen](#de-teil-a)
- [Teil B: Eigenen Sync-Server einrichten](#de-teil-b)
- [Teil C: Apple Kalender verbinden](#de-teil-c)
- [Teil D: In der App anmelden und Geräte verbinden](#de-teil-d)
- [Teil E: Push-Mitteilungen einrichten](#de-teil-e)
- [Claude/KI-Zugriff (MCP)](#de-mcp)
- [Apple Erinnerungen abgleichen](#de-erinnerungen)
- [Welches Passwort gehört wohin](#de-passwoerter)
- [Fehlerbehebung](#de-fehlerbehebung)
- [Updates aus dem Original übernehmen](#de-updates)
- [Entwicklung](#de-entwicklung)

</td>
<td valign="top">

**[🇬🇧 English](#english)**

- [Features](#en-features)
- [Places & time windows](#en-places)
- [Focus time](#en-focus)
- [Re-plan & pauses](#en-replan)
- [Missed blocks](#en-missed)
- [Fixed rhythm](#en-rhythm)
- [Projects](#en-projects)
- [What you need](#en-requirements)
- [Part A: Copy the app and put it online](#en-part-a)
- [Part B: Set up your own sync server](#en-part-b)
- [Part C: Connect Apple Calendar](#en-part-c)
- [Part D: Sign in to the app and connect devices](#en-part-d)
- [Part E: Set up push notifications](#en-part-e)
- [Claude/AI access (MCP)](#en-mcp)
- [Sync with Apple Reminders](#en-reminders)
- [Which password goes where](#en-passwords)
- [Troubleshooting](#en-troubleshooting)
- [Pulling in updates from the original](#en-updates)
- [Development](#en-development)

</td>
</tr>
</table>

---

<a id="deutsch"></a>

# 🇩🇪 Deutsch

Ein flexibler Wochenplaner mit persönlichem Assistenten. Statt starrer Termine legst du fest,
**was** du pro Woche schaffen willst – AllPlan verteilt es automatisch in deine freie Zeit.

AllPlan ist eine Web-App (PWA): Sie läuft im Browser, lässt sich auf dem iPhone wie eine normale App auf den
Home-Bildschirm legen und funktioniert auch offline. Optional gibt es einen kleinen eigenen Server, der deine Daten
zwischen mehreren Geräten abgleicht und AllPlan mit **Apple Kalender (iCloud)** verbindet.

Dieses Repository kannst du kopieren („forken“) und damit deine **eigene** AllPlan-Installation betreiben. Die
Anleitung unten führt Schritt für Schritt durch die Einrichtung – ganz ohne Terminal, nur im Browser.

<a id="de-funktionen"></a>

## Funktionen
- **Feste Termine** (einmalig, mehrtägig oder wöchentlich) – z. B. Arbeit, Arzt. Mit **„Ganztägig“** (wie in Apple
  Kalender) stehen sie in der Ganztagszeile, lassen sich dort über Tage ziehen und am rechten Rand verlängern und
  **blockieren die Planung nicht** (wie ganztägige Apple-Termine; für freie Tage gibt es „Urlaub“). Tippen auf eine
  freie Stelle der Ganztagszeile legt einen ganztägigen Termin an. Nach Apple gehen sie als ganztägige Termine;
  dort auf andere Tage verschobene kommen zurück.
- **Apple-Termine** antippen → **„In Apple Kalender öffnen“** (iPhone/iPad/Mac: öffnet die Kalender-App an dem Tag;
  andere Geräte: iCloud Kalender im Browser).
- **Wochenziele** – „3× Sport à 60 min, abends“ oder „3 h Projekt in 90‑min‑Blöcken“.
- **Fester Rhythmus** je Ziel – jede Woche dieselben Plätze (z. B. Sport Di/Do 18:00), gut für Gewohnheiten;
  Verpasstes verfällt ([unten](#de-rhythmus)).
- **Aufgaben** mit Aufwand, Deadline und Priorität – stehen in der **Fokus-Liste** und werden in der **Fokuszeit**
  erledigt ([unten](#de-fokuszeit)); der Assistent warnt, wenn die Fokuszeit bis zu einer Frist nicht reicht.
- **Urlaub und Abwesenheiten** – an diesen Tagen plant der Assistent nichts ein, Wochenziele werden anteilig
  gekürzt, wöchentliche Termine können entfallen.
- **Automatische Planung** ohne Überschneidungen, mit Puffer und Tageslimit; Sitzungen werden über die Woche verteilt.
- **Assistent**: Tagesagenda, Fortschritt der Wochenziele, Warnungen bei Überschneidungen,
  gefährdeten Deadlines und verpassten Blöcken. Was mit Verpasstem passiert, stellst du unter Einstellungen → Planung
  → **„Verpasstes“** ein ([unten](#de-verpasstes)); Standard: automatisch neu einplanen.
- Ansichten **Tag, Woche, Monat, Jahr**; Einträge antippen öffnet ein Popup (Uhrzeit per Drehrad ändern),
  freie Stelle antippen oder aufziehen legt einen Eintrag an, Blöcke und Termine lassen sich ziehen.
- Blöcke **abhaken**, **verschieben** (Assistent sucht neuen Platz) oder **fixieren**; im Popup **verlängern**
  („+15/+30/+60 Min.“ – liegt ein Termin im Weg, geht es als fixierte Fortsetzung danach weiter) und **„✂︎ Teilen“**
  (optional mit Pause). Bei Stunden-Zielen und der Fokuszeit kommt die Verlängerung zur Wochenzeit dazu.
- **„Neu planen…“** in der Wochenansicht: die Woche oder ein Ziel frisch verteilen lassen, einen Tag oder die
  Woche leeren und pausieren ([unten](#de-neuplanen)).
- **Bedienung:** Das **Listen-Symbol** oben rechts öffnet **„Verwalten“** mit den Reitern „Assistent“, „Ziele“,
  „Aufgaben“, „Termine“, „Orte“ und „Urlaub“; das **Zahnrad** öffnet die **„Einstellungen“** (u. a. „Konto & Sync“).
- **Erinnerungen** kommen automatisch auf dem passenden Weg: Ist der Apple-Abgleich eingeschaltet, über Apple
  Kalender als iPhone-Mitteilung; sonst als **Push-Mitteilung** vom eigenen Server (auch bei geschlossener App) bzw. im
  Browser, solange der Tab offen ist. Dazu per Push: verpasste Blöcke, Morgen-Briefing, Wochenbilanz (Teil E).
- **Einfache Ansicht:** Jedes Formular (Ziel, Aufgabe, Termin, Ort, „＋“) und jeder Einstellungs-Abschnitt zeigt nur
  das Wichtigste. Selten Gebrauchtes – z. B. Frühestens/Spätestens, Maximalblock, Max. Blöcke pro Tag, „nie an
  aufeinanderfolgenden Tagen“, Orte, Apple-Kalender, Anfahrt/Rückweg, Notiz, Link, Erinnerungen, Adresse – steht
  ganz unten unter **„Erweitert“** (zum Aufklappen; eingeklappt zeigt die Zeile, was darin gesetzt ist). Ob
  „Erweitert“ offen ist, merkt sich der Browser je Formular.
- **Dauern eintippen, wie man will:** In allen Dauer-Feldern (Mindestblock, Maximalblock, Aufwand, Anfahrt,
  Puffer, Dauer einer Projektaufgabe, Stunden pro Woche …) gehen `90`, `1,5`, `1.5`, `1:30`, `1h30` oder `45 min`.
  In Minuten-Feldern ist eine ganze Zahl Minuten und eine Kommazahl Stunden (`1,5` = 90 min); in Stunden-Feldern
  zählt jede Zahl als Stunden (`90 min` geht auch). Die Schnelleingabe versteht zusätzlich `1:30h`.
- **Darstellung:** Hell, Dunkel oder Automatisch und eine **Akzentfarbe** (Farbpunkt antippen → eigene Farbe wählen).
  „Apple-Termine hervorheben“ zeigt Termine aus Apple Kalender gestrichelt mit 🍎.
- Daten liegen lokal im Browser; Backup per JSON-Export/-Import (Zahnrad → „Backup exportieren“).
- Optional: **Sync** zwischen Geräten und **Apple Kalender** in beide Richtungen (eigener Server, siehe Teil B/C).
- **Projekte** ([unten](#de-projekte)) als Board, Liste oder Galerie – ihre offenen Aufgaben landen automatisch
  in der Fokus-Liste. Mit eigenem Server abgeglichen zwischen Geräten, bearbeitbar auch von **Claude**
  ([MCP](#de-mcp)) und abgeglichen mit **Apple Erinnerungen** ([Kurzbefehl](#de-erinnerungen)).

[↑ nach oben](#top)

---

<a id="de-orte"></a>

## Orte & Zeitfenster
- **Orte** (Verwalten → „Orte“): Name, Farbe, optional Adresse (unter „Erweitert“) – z. B. „Uni“, „Coworking“, „Zuhause“. An Zielen,
  Aufgaben und Terminen wählst du den Ort unter „Erweitert“ per Chip (freier Text geht weiterhin). Nach Apple Kalender
  geht die Adresse des Orts (sonst sein Name). Bisherige Ortstexte werden beim ersten Start automatisch zu Orten
  zusammengefasst (gleiche Schreibweise ohne Groß-/Kleinschreibung und Leerzeichen).
- **Zeitfenster an einem Ort**: fest (wöchentlich, z. B. Coworking Di + Do 9–17) unter „Termine“ → Art
  „Zeitfenster an einem Ort“, spontan im Kalender über „＋“ oder per Schnelleingabe, z. B. „Uni morgen 13–18“
  (bekannte Ortsnamen werden erkannt). Ein Zeitfenster **blockiert nichts** – es erscheint als farbiger Streifen im
  Hintergrund von Tag und Woche (dezent im Monat); feste Termine darin blockieren weiterhin. **Ziehen wie ein
  Termin:** am Namen verschieben (in der Woche auch auf andere Tage), am unteren Rand die Länge ändern; Tippen auf
  den Namen öffnet das Popup, Tippen in die Fläche legt dort einen Eintrag an. Zeitfenster dürfen mehrtägig sein.
- **Bevorzugte / ausgeschlossene Orte** an Zielen und Aufgaben: Der Assistent füllt Zeitfenster zuerst mit Einträgen,
  die diesen Ort bevorzugen, dann mit Einträgen ohne Ort – nur so viel, wie sie brauchen; der Rest bleibt frei. Sind
  die Fenster voll, wird Bevorzugtes auch anderswo geplant. Ausgeschlossene Orte sind tabu, aber nur innerhalb ihrer
  Zeitfenster. Blöcke in einem Fenster bekommen dessen Ort (auch in Apple Kalender).
- **Hinweise** im Assistenten: freie Zeit in den Fenstern heute und diese Woche, „außerhalb des bevorzugten Orts
  geplant“ und „kein passendes Zeitfenster mehr“.
- **Apple Kalender:** Zeitfenster selbst werden nur übertragen, wenn du es einschaltest (Zahnrad → Apple Kalender →
  „Erweitert“ → „Zeitfenster an Orten auch nach Apple übertragen“, gilt für alle Orte); dann als „frei“, sie blockieren
  dort nichts.

[↑ nach oben](#top)

---

<a id="de-fokuszeit"></a>

## Fokuszeit
Aufgaben bekommen **keine festen Kalenderblöcke** mehr. Stattdessen gibt es **eine gemeinsame Fokuszeit** und
**eine Fokus-Liste**: In der Fokuszeit arbeitest du die Liste von oben ab.

- **Fokuszeit festlegen** (Fokus-Knopf ◎ oben, Abschnitt „Fokuszeit pro Woche“): **„X Stunden pro Woche“** – der
  Planer legt dafür **Fokusblöcke** (ohne Aufgabe) in deine freie Zeit, wie bei einem Stunden-Ziel (Tageszeit, Tage,
  Mindest-/Maximalblock). Zusätzlich oder stattdessen **feste Fokuszeiten**: wöchentlich
  (z. B. Di + Do 9–12) oder einmalig, optional an einem Ort (Abschnitt „Feste Fokuszeiten“); auch über „＋“ im
  Kalender (Art „Fokuszeit“). Beides
  zusammen: feste Fokuszeiten zählen auf die Wochenstunden, der Rest wird als Fokusblöcke geplant.
- **Fokus-Liste** (Fokus-Knopf oben): alle offenen **Projektaufgaben** (außer „nicht in Fokuszeit“ an der Aufgabe oder
  das Projekt ist ausgeschlossen), die **Aufgaben** aus „Verwalten → Aufgaben“ und die Aufgaben von Zielen mit
  **„Aufgaben in der Fokuszeit erledigen“** (solche Ziele haben keine eigenen Blöcke; die Zeit zählt fürs Ziel).
  Vorgeschlagene Reihenfolge: **dringende Fristen** zuerst („Frist!“), dann Ausgleich zwischen Projekten/Zielen nach
  ihrem Anteil (Wochenziel), Priorität, eigene Reihenfolge. **Selbst ordnen:** ziehen (am iPhone lange drücken) oder
  ▲/▼, bei Frist-Gefahr „nach oben“; „Vorschlag übernehmen“ setzt zurück. Unter „Projekte in der Fokuszeit“ lassen
  sich ganze Projekte ausschließen.
- **In der Fokuszeit** (Popup eines Fokusblocks bzw. einer festen Fokuszeit, oder oben in der Fokus-Ansicht):
  AllPlan schlägt den nächsten Punkt vor; **„Andere wählen“** zeigt alle Punkte, „Überspringen“ den nächsten.
  **„Wie lange?“** (15/30/45/60/90 Minuten oder „bis“ zum Ende der Fokuszeit) → **„▶ Start“**. Während die Einheit läuft, zeigt der
  Kopf einen grünen Punkt am Fokus-Knopf und der Kalender die Einheit im Block. **„✓ Erledigt“** hakt den Punkt ab
  (Projektaufgaben wandern in die Erledigt-Spalte) und schlägt direkt den nächsten vor; **„■ Stopp“** speichert die
  Zeit ohne abzuhaken; „+15 Min.“ verlängert. Ist die geplante Zeit um, meldet die App das und beendet die Einheit.
- **Zeit zählt:** Jede Einheit wird gespeichert (Aufgabe, Beginn, Ende) und zählt für die **Aufgabe**, ihr **Projekt**
  (Wochenziel) und ein zugeordnetes **Ziel**. Vergangene Fokusblöcke mit Einheit gelten als erledigt, ohne als
  verpasst. Im Popup eines Fokusblocks steht, was darin erledigt wurde; in Apple Kalender steht es in der Notiz
  („In der Fokuszeit: ✓ Kartons packen (45 min)“).
- **Mehr Fokuszeit:** „+15/+30/+60 Min.“ im Popup eines Fokusblocks gibt dieser Woche zusätzliche Fokuszeit (auch
  „✂︎ Teilen“ geht). Der **Assistent warnt**, wenn eine Frist mit der geplanten Fokuszeit nicht zu schaffen ist, mit
  Knöpfen wie **„+2 h Fokuszeit bis Do“** (plant zusätzliche Fokusblöcke vor der Frist) und **„Fokuszeit auf 8 h pro
  Woche“**.
- **Claude (MCP):** `get_schedule_info` liefert einen Fokus-Bericht (Wochenstunden, feste Fokuszeiten, geplant,
  diese Woche gearbeitet, laufende Einheit, Liste).

[↑ nach oben](#top)

---

<a id="de-neuplanen"></a>

## Neu planen & Pausen
In der **Wochenansicht** sitzt neben „Heute“ und den Pfeilen der Knopf **„Neu planen…“** (zwei Pfeile im Kreis).
Er bezieht sich immer auf die angezeigte Woche:

- **Woche neu planen** – entfernt alle offenen Blöcke der Woche, die noch nicht begonnen haben (laufende Woche: ab
  jetzt, künftige Woche: die ganze Woche) und lässt den Planer frisch verteilen, als würde er die Woche zum ersten Mal
  planen. Das gilt auch für **selbst verschobene oder fixierte**, **verlängerte** (die zusätzliche Fokuszeit
  entfällt), **geteilte** Blöcke und Fokusblöcke. Danach bleibt die neue Verteilung beim normalen Neuplanen stabil.
- **Ein Ziel neu planen…** – dasselbe nur für die Blöcke eines Ziels (auch der Fokuszeit); alles andere bleibt.
- **Nur leeren:**
  - **Heute leeren** bzw. **Tag leeren…** (ein Tag dieser Woche) – die offenen Blöcke des Tags verschwinden, der Tag
    ist **pausiert**: Der Planer legt dort nichts hin, die Zeit der Ziele wandert (wie bei einem freien Tag) auf die
    anderen Tage, und es gibt kein „verpasst“ für diesen Tag.
  - **Woche pausieren** – die Woche bleibt leer: nichts wird geplant, keine Warnungen zu offenen Zielen, keine
    Wochenbilanz per Push.
  - Pausierte Tage sind dezent **schraffiert** und tragen **„⏸ Pause“** im Tageskopf. Antippen (oder im Menü
    **„Pause aufheben“**) gibt sie frei; danach plant der Planer dort wieder normal.

Jede Aktion zeigt erst eine **Bestätigung mit Vorschau** (z. B. „12 Blöcke werden entfernt und neu verteilt (davon 2
selbst verschoben/fixiert, 1 verlängert)“) und lässt sich mit **↶** rückgängig machen – auch das Pausieren (Blöcke
und Pause kommen zurück). **Immer** bleiben erledigte, verpasste und schon begonnene Blöcke (Fortschritt und Verlauf
stimmen), feste Termine, Apple-Termine und Fokus-Einheiten. Entfernte Blöcke verschwinden beim nächsten Abgleich auch
aus Apple Kalender; Pausen werden zwischen Geräten abgeglichen. Vergangene Wochen lassen sich nicht ändern.
Verpasste Blöcke behandelt das anschließende Neuplanen wie überall nach der Einstellung **„Verpasstes“** (unten).

[↑ nach oben](#top)

---
<a id="de-verpasstes"></a>
## Verpasstes
Ein Zielblock, der vorbei ist und nicht abgehakt wurde, gilt als **verpasst** (Fokusblöcke mit Fokus-Einheiten darin
zählen als erledigt; an pausierten Tagen gibt es kein „verpasst“). Was dann passiert, stellst du unter
**Einstellungen → Planung → „Verpasstes“** ein (gilt für alle Geräte):

- **Nachholen** (Standard) – wird in der restlichen Woche neu eingeplant. Heute gibt es höchstens einen Ersatz; ist
  auch der verpasst, geht es erst an den Folgetagen weiter. Wer viel verpasst, hat dadurch gegen Ende der Woche viel
  nachzuholen (z. B. zwei Lese-Blöcke am Sonntag).
- **Sanft nachholen** – nur wo Platz ist, höchstens ein Block pro Tag; der Rest wird losgelassen. Nachgeholt wird an
  den restlichen Tagen ohne Block dieses Ziels (die mit dem meisten Platz zuerst), je Tag höchstens ein Block bis zur
  längsten Blocklänge, im Rahmen von „Max. geplant pro Tag“ und früheste/späteste Uhrzeit; ein Ersatz am selben Tag
  entfällt. Was so nicht passt, wird für diese Woche **losgelassen**: keine Warnung „passt nicht mehr“, sondern eine
  ruhige Zeile im Assistenten, z. B. „„Lesen“: 45 min diese Woche losgelassen (verpasst).“
- **Verfällt** – wird nicht nachgeholt; die Woche plant ohne. Der Bedarf des Ziels sinkt um die verpasste Zeit, der
  Assistent listet sie nur als „verpasst – verfällt“, und die Push-Mitteilung fragt nicht „neu planen?“, sondern sagt
  z. B. „Lesen 18:00 verpasst“.

Tägliche Routinen: Ein verpasster vergangener Tag ist immer vorbei; bei „Sanft nachholen“ und „Verfällt“ auch ein
heute verpasster (kein Ersatz am selben Tag). In allen drei Fällen zählt Verpasstes in **Fortschritt und
Wochenbilanz** weiter als **nicht erledigt** – die Einstellung ändert nur, was geplant (und gewarnt) wird.

[↑ nach oben](#top)

---

<a id="de-rhythmus"></a>
## Fester Rhythmus
Für Gewohnheiten wie Sport, Lesen oder Meditieren: Im Ziel (**Verwalten → Ziele**) den Schalter **„Fester
Rhythmus“** einschalten – jede Woche dieselben Plätze. Gilt für „Anzahl pro Woche“, „Stunden pro Woche“ und tägliche
Routinen, nicht für die Fokuszeit (die ist ein Topf) und nicht für Ziele „in der Fokuszeit“.

- **Plätze wählen:** Beim Speichern sucht der Planer die Plätze einmal aus – wie sonst auch (Tageszeit, bevorzugte
  Tage, früheste/späteste Uhrzeit, Orte, nie an Folgetagen), aber in einer **typischen Woche**: nur wöchentliche
  Termine, Zeitfenster und Apple-Serien zählen, einmalige Termine nicht. Er merkt sich Wochentag und Uhrzeit, z. B.
  „Di 18:00–19:00“, „Do 18:00–19:00“. Ändern sich Umfang, Dauer, Tage, Tageszeit, Zeitgrenzen oder Orte, wählt er neu.
- **Jede Woche** liegen die Blöcke genau dort (↻ am Block, im Popup „Fester Platz …“) – auch in der nächsten Woche,
  die ab Samstag mitgeplant wird. Andere Ziele planen drumherum.
- **Termin auf einem Platz:** Der Block weicht auf die nächste freie Zeit **am selben Tag** aus (gleich lang, sonst
  kürzer bis zum Mindestblock). Passt an dem Tag nichts (oder Urlaub), fällt er diese Woche aus – der Assistent sagt
  es in einer Zeile, z. B. „Sport: Di-Platz fällt diese Woche aus (Termin)“. Er wandert nie auf einen anderen Tag.
- **Verpasst** verfällt immer (unabhängig von der Einstellung „Verpasstes“): kein Ersatz, keine Warnung; nächste
  Woche ist der Platz wieder da. In Fortschritt und Statistik zählt es als nicht erledigt.
- **Verschieben:** Ziehst du einen Block woandershin, gilt das nur für diese Woche. Im Popup macht **„Als festen
  Platz übernehmen“** daraus den neuen Platz für alle folgenden Wochen. **„Auslassen“** lässt den Platz diese Woche frei.
- **Plätze bearbeiten:** Im Ziel stehen die Plätze als Liste – Wochentag, Beginn und Dauer (auch „1:30“ oder „1,5“)
  ändern, **„+ Platz“**, **✕** entfernen, **„Plätze neu wählen“**. Passt die Zahl nicht zum Ziel, gilt trotzdem die Liste
  (Hinweis z. B. „4 Plätze für 3× pro Woche“).
- **Neu planen…:** „Woche neu planen“ legt die Blöcke wieder auf die gespeicherten Plätze; „Ein Ziel neu planen…“ wählt
  bei einem Rhythmus-Ziel die Plätze neu (die Vorschau sagt es).

[↑ nach oben](#top)

---

<a id="de-projekte"></a>

## Projekte
Ein einfacher Projektmanager (wie Trello/Notion) – und er **füttert die Fokuszeit**: offene Projektaufgaben stehen
in der [Fokus-Liste](#de-fokuszeit).

- **Öffnen:** Symbol mit den drei Spalten oben rechts (neben „Verwalten“). Projekt anlegen (Name eingeben →
  „Anlegen“), über **⚙︎** im Projekt: Name, Farbe, Spalten (umbenennen, ↑/↓, löschen, neue Spalte, genau eine
  „erledigt“-Spalte), **Wochenziel** in Stunden, **Erinnerungsliste** (Apple Erinnerungen), Archivieren/Löschen.
- **Ansichten:** **Board** (Karten ziehen; am iPhone **lange drücken**, dann ziehen – normales Wischen scrollt),
  **Liste** (suchen, nach Spalte/Tag/Fälligkeit filtern, sortieren, nach Status oder Priorität gruppieren) und
  **Galerie**. Karte antippen öffnet die Details: Status, Priorität, fällig (+ Uhrzeit), **Dauer**, „nicht in Fokuszeit“,
  Tags, Notizen (Markdown: `**fett**`, `*kursiv*`, Listen, Links), Checkliste, Orte, Unteraufgaben, Verlauf.
- **Fokuszeit statt Kalenderblöcke:** Jede offene Aufgabe steht in der Fokus-Liste – auch ohne Dauer; hat sie
  offene Unteraufgaben, stehen diese dort. Die Zeit aus Fokus-Einheiten zählt ab („1 h von 3 h erledigt“); das Detail
  zeigt die letzten Einheiten. Das **Wochenziel** eines Projekts zählt die Fokuszeit dieser Woche und steuert den
  Ausgleich in der Liste. „Nicht in Fokuszeit“ nimmt eine Aufgabe heraus.
- **Aufgaben einem Ziel zuordnen:** **„Zeit zählt für Ziel“** in den Details einer Aufgabe wählt eines deiner
  Wochenziele („wie Projekt“ = das **Standard-Ziel** aus den Projekt-Einstellungen ⚙︎ bzw. das der Hauptaufgabe,
  „kein Ziel“ = ausdrücklich keins). Die Zeit ihrer Fokus-Einheiten zählt dann auch fürs Ziel. Hat das Ziel
  „Aufgaben in der Fokuszeit erledigen“, bekommt es keine eigenen Blöcke.
- **Offline & Sync:** Projekte liegen auf dem Gerät (IndexedDB) und gehen auch ohne Anmeldung. Angemeldet werden
  Änderungen einzeln abgeglichen (gleichzeitige Änderungen auf mehreren Geräten oder durch Claude werden je Feld
  zusammengeführt); beim ersten Anmelden wird alles Lokale hochgeladen. Das Backup (Einstellungen → „Backup
  exportieren“) enthält die Projekte.
- **Zugriffs-Tokens** für Claude und den Erinnerungen-Kurzbefehl: Einstellungen → „Zugriffs-Tokens“ → „Neues Token“.

[↑ nach oben](#top)

---

<a id="de-voraussetzungen"></a>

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

- **[Teil A](#de-teil-a):** App kopieren und online stellen (ca. 10 Minuten)
- **[Teil B](#de-teil-b):** eigenen Sync-Server einrichten (optional, ca. 20 Minuten)
- **[Teil C](#de-teil-c):** Apple Kalender verbinden (optional, braucht Teil B)
- **[Teil D](#de-teil-d):** in der App anmelden, weitere Geräte verbinden

In den Beispielen steht `<dein-name>` für deinen GitHub-Benutzernamen (bzw. deine Cloudflare-Subdomain) und
`<repo>` für den Namen deiner Kopie (normalerweise `AllPlan`). Spitze Klammern nie mit eintippen.

[↑ nach oben](#top)

---

<a id="de-teil-a"></a>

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
2. Bei „Use workflow from“ den vorausgewählten Branch **`main`** lassen und auf den grünen Knopf **Run workflow** klicken.
3. Nach 1–2 Minuten erscheint ein grüner Haken. Danach wird die App bei jeder Änderung auf `main` automatisch neu
   veröffentlicht.

> Erscheint ein roter Fehler „Pages … not enabled“ oder Ähnliches, prüfe Schritt A3 und starte den Workflow erneut.

### A5. App öffnen
Deine App liegt jetzt unter

```
https://<dein-name>.github.io/<repo>/
```

(Den genauen Link zeigt auch **Settings → Pages** oder der Workflow-Lauf unter „deploy“.) Der GitHub-Name wird
dabei kleingeschrieben.

Du kannst AllPlan ab sofort **ohne Server** benutzen: Alles wird im Browser gespeichert. Sichere deine Daten ab und
zu über den Export (Zahnrad → „Backup exportieren“), denn Browser-Daten können z. B. beim Löschen des Verlaufs
verloren gehen.

### A6. Auf den iPhone-Home-Bildschirm legen
1. Den App-Link in **Safari** öffnen.
2. Unten auf **Teilen** (Quadrat mit Pfeil) tippen → **Zum Home-Bildschirm** → **Hinzufügen**.
3. AllPlan startet ab dann im Vollbild wie eine normale App und funktioniert auch ohne Internet.

[↑ nach oben](#top)

---

<a id="de-teil-b"></a>

## Teil B: Eigenen Sync-Server einrichten (optional)

Der Server ist ein Cloudflare Worker mit einer kleinen Datenbank (D1). Er wird **automatisch von GitHub aus**
installiert – du musst nur ein paar Werte von Cloudflare nach GitHub kopieren.

> **Notiere dir die folgenden Werte** in einer Notiz oder besser in deinem Passwort-Manager. Die Übersicht
> [„Welches Passwort gehört wohin“](#de-passwoerter) fasst alles zusammen.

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
1. Reiter **Actions** → links **Server testen und deployen** → **Run workflow** → Branch **`main`** lassen →
   **Run workflow**.
2. Nach 1–3 Minuten sollte ein grüner Haken erscheinen. Ein Klick auf den Lauf zeigt bei Problemen die
   Fehlermeldung (siehe [Fehlerbehebung](#de-fehlerbehebung)).

Künftig wird der Server bei jeder Änderung im Ordner `server/` auf `main` automatisch neu installiert.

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

Weiter mit **[Teil D](#de-teil-d)**, wenn du Apple Kalender nicht brauchst – sonst zuerst [Teil C](#de-teil-c).

[↑ nach oben](#top)

---

<a id="de-teil-c"></a>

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
Voraussetzung: Du bist in der App angemeldet ([Teil D1](#de-teil-d)).
1. In AllPlan oben rechts auf das **Zahnrad** (Einstellungen) tippen → Abschnitt **Konto & Sync**. Im Abschnitt
   **Apple Kalender** muss jetzt **„Eingerichtet: ja“** stehen.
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
  Aufgaben und festen Terminen (Listen-Symbol → „Verwalten“) das Feld **„Apple-Kalender“**. Standard ist „AllPlan“;
  wählst du z. B. „Arbeit“, landen die Einträge dort und erscheinen in AllPlan in dessen Farbe.
- **Keine Doppel:** Liest AllPlan einen Kalender, in den es auch selbst schreibt, werden die eigenen Einträge beim
  Lesen übersprungen. AllPlan ändert oder löscht nur Termine, die es selbst angelegt hat.
- **Feste Termine nur in eine Richtung:** Feste Termine aus AllPlan werden nach Apple geschrieben. Änderst oder
  löschst du so einen Termin in Apple Kalender, stellt der nächste Abgleich die AllPlan-Fassung wieder her – feste
  Termine also bitte in AllPlan ändern. (Geplante **Blöcke** dagegen darfst du in Apple verschieben oder löschen;
  AllPlan übernimmt das.)
- **Erinnerungen** an Blöcken und Terminen kommen, solange der Abgleich eingeschaltet ist, automatisch über Apple
  Kalender als normale iPhone-Mitteilungen – auch wenn AllPlan geschlossen ist – und nicht zusätzlich per Push.
  Schaltest du den Abgleich aus, kommen sie per Push (Teil E).
- Lässt sich der Kalender „AllPlan“ nicht anlegen, lege ihn in Apple Kalender selbst an (iCloud, Name genau `AllPlan`).
- **Zugriff widerrufen:** auf account.apple.com beim app-spezifischen Passwort „AllPlan“ auf **Widerrufen**.

[↑ nach oben](#top)

---

<a id="de-teil-d"></a>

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

[↑ nach oben](#top)

---

<a id="de-teil-e"></a>

## Teil E: Push-Mitteilungen einrichten (optional)
Mit Web Push schickt dein Server Mitteilungen aufs Handy oder an den Mac – auch wenn AllPlan geschlossen ist:
**Erinnerungen** vor Blöcken und Terminen, **„Block verpasst – neu planen?“** (bei „Verpasstes: Verfällt“ nur „… verpasst“), auf Wunsch ein **Morgen-Briefing**
zur gewählten Uhrzeit und eine **Wochenbilanz** der Ziele (sonntags 18:00). Der Server prüft alle 15 Minuten.
Voraussetzung: Teil B und D.

### E1. Schlüssel erzeugen (einmalig, auf deinem Rechner)
Push-Dienste (Apple, Google, Mozilla, Microsoft) verlangen ein Schlüsselpaar („VAPID“). Im Ordner des Repositorys:
```bash
node server/scripts/vapid-keys.mjs mailto:deine@adresse.de
```
Das Skript braucht nur Node.js (ab Version 18) und gibt drei Werte aus: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`
und `VAPID_SUBJECT`. Die Schlüssel entstehen nur auf deinem Rechner. **Nie** in eine Datei des Repositorys, ein
Issue oder einen Chat kopieren.

### E2. Schlüssel beim Worker hinterlegen
Wie in B9: Cloudflare → **Workers & Pages** → **allplan-api** → **Settings** → **Variables and Secrets** →
**+ Add**, für alle drei Werte **Type: Secret**, dann **Deploy**. (Alternativ im Ordner `server/`:
`npx wrangler secret put VAPID_PUBLIC_KEY` usw.)

### E3. In der App einschalten
1. Auf dem iPhone/iPad: AllPlan zuerst **zum Home-Bildschirm hinzufügen** (A6) und von dort öffnen –
   Mitteilungen gehen auf iOS/iPadOS nur so und erst ab Version 16.4. Auf dem Mac/PC reicht der Browser.
2. Zahnrad (Einstellungen) → **Benachrichtigungen** → **„Auf diesem Gerät aktivieren“** und die Nachfrage des
   Systems erlauben. Mit **„Testnachricht senden“** prüfen.
3. Einstellen: verpasste Blöcke, Morgen-Briefing, Wochenbilanz; unter „Erweitert“ die Ruhezeit. **Erinnerungen**
   brauchen keine Einstellung: Ist der Apple-Abgleich eingerichtet und eingeschaltet, kommen sie über Apple Kalender
   (keine doppelten Mitteilungen), sonst per Push. Die Vorlaufzeit ist die **Standard-Erinnerung** (Einstellungen →
   Planung) bzw. die Erinnerung am Eintrag. Diese Einstellungen gelten für alle Geräte.
4. Jedes Gerät wird einzeln aktiviert; in der Geräteliste (unter „Erweitert“) lässt sich jedes Gerät wieder
   **entfernen**.

Steht dort **„Server nicht eingerichtet“**, fehlen die Secrets aus E2. Werden die Schlüssel später ausgetauscht,
müssen alle Geräte Mitteilungen neu aktivieren.

<a id="de-mcp"></a>

## Claude/KI-Zugriff (MCP)

Mit eigenem Server (Teil B) kann **Claude** deine **Projekte** lesen und bearbeiten – z. B. „Leg im Projekt
Umzug drei Aufgaben für die Küche an“ oder „Was steht im Projekt Website noch offen?“. Dafür hat der Server einen
**MCP-Zugang** unter `https://allplan-api.<dein-name>.workers.dev/mcp`. Claude sieht nur Projekte und deren
Aufgaben, nicht deine Termine oder Wochenziele, nicht dein Passwort.

Zwei Wege, je nachdem, welches Claude du benutzt:

### Weg 1: Claude Code (Terminal) – mit Token

1. **Token erstellen:** AllPlan → Zahnrad (Einstellungen) → **Zugriffs-Tokens** → **Neues Token** → Name z. B.
   „Claude Code“, Berechtigungen **Projekte lesen** und – wenn Claude auch ändern soll – **Projekte bearbeiten**
   → **Erstellen**. Das Token (`ap_…`) wird **nur einmal** angezeigt; gleich kopieren.
   *Ohne App-Oberfläche:* siehe [docs/shortcuts.md, Schritt 1](docs/shortcuts.md#de-token), dort mit
   `"scopes":["projects:read","projects:write"]`.
2. **In Claude Code eintragen** (Terminal, eine Zeile):

   ```bash
   claude mcp add --transport http allplan https://allplan-api.<dein-name>.workers.dev/mcp \
     --header "Authorization: Bearer ap_DEIN_TOKEN"
   ```

3. Claude Code starten und `/mcp` eingeben – „allplan“ sollte als verbunden erscheinen. Dann z. B. fragen:
   „Liste meine AllPlan-Projekte auf.“

*Alternative ohne Token:* den Befehl ohne `--header` ausführen und in Claude Code bei `/mcp` → „allplan“ →
**Authenticate** wählen; es öffnet sich die Anmeldeseite deines Servers (siehe Weg 2, Schritt 3).

### Weg 2: claude.ai (Browser, Desktop- und Handy-App) – als Connector

1. claude.ai öffnen → **Einstellungen** („Settings“) → **Connectors** → **Benutzerdefinierten Connector
   hinzufügen** („Add custom connector“). *(Je nach Tarif darf das nur der Organisations-Admin.)*
2. Name `AllPlan`, URL `https://allplan-api.<dein-name>.workers.dev/mcp` → **Hinzufügen** → **Verbinden**
   („Connect“).
3. Es öffnet sich die Seite **„Zugriff erlauben“** deines Servers. Sie zeigt, wer zugreifen will
   (z. B. „Claude“) und mit welchen Rechten. Dein **`APP_PASSWORD`** eingeben → **Erlauben**. Ein Token musst du
   hier nicht anlegen – das erledigt der Server (OAuth).
4. Im Chat über das Werkzeug-Menü den Connector „AllPlan“ einschalten und loslegen.

### Was Claude kann

| Werkzeug | Zweck |
| --- | --- |
| `list_projects`, `list_tasks`, `get_task`, `search` | Projekte, Spalten und Aufgaben lesen und durchsuchen |
| `create_task`, `update_task`, `move_task`, `add_subtask` | Aufgaben anlegen, ändern (auch `goalId`: Wochenziel zuordnen), verschieben/abhaken, Unteraufgaben (nur mit „Projekte bearbeiten“) |
| `get_schedule_info` | Planungsüberblick je Projekt: Wochen-Zeitbudget, offene Aufgaben, geschätzter Restaufwand, überfällig/bald fällig, dazu `focus`: Fokuszeit (Wochenstunden, feste Fokuszeiten, geplant, gearbeitet, laufende Einheit, Fokus-Liste) |

Claude **löscht nichts** (es gibt kein Lösch-Werkzeug). Alle Änderungen sind in AllPlan sofort sichtbar und im
Änderungsprotokoll mit der Quelle „Claude“ markiert. Grenze: 60 Aufrufe pro Minute und 2000 pro Tag je Zugang.

### Zugriff widerrufen

AllPlan → Einstellungen → **Zugriffs-Tokens** → beim Eintrag **Widerrufen**. Das gilt sofort – auch für den
claude.ai-Connector (er steht dort mit dem Namen, den claude.ai bei der Anmeldung angibt, z. B. „Claude“). In claude.ai den Connector zusätzlich entfernen.
Ein neues `APP_PASSWORD` widerruft Tokens **nicht**; dafür immer diese Liste benutzen.

[↑ nach oben](#top)

---

<a id="de-erinnerungen"></a>

## Apple Erinnerungen abgleichen

Projekte lassen sich mit **Apple Erinnerungen** abgleichen: Jede Erinnerungsliste wird zu einem Projekt, abgehakte
Erinnerungen landen in „Erledigt“, neue Aufgaben aus AllPlan erscheinen als Erinnerung. Weil Apple dafür keine
Server-Schnittstelle bietet, übernimmt ein **Kurzbefehl** auf iPhone/iPad/Mac den Abgleich (automatisch, z. B.
stündlich oder beim Öffnen der Erinnerungen-App).

Schritt-für-Schritt-Anleitung zum Bauen des Kurzbefehls: **[docs/shortcuts.md](docs/shortcuts.md)**. Du brauchst
dafür ein Token mit der Berechtigung **Apple Erinnerungen** (Einstellungen → Zugriffs-Tokens).

[↑ nach oben](#top)

---

<a id="de-passwoerter"></a>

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
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Schlüssel für Push-Mitteilungen, erzeugt mit `node server/scripts/vapid-keys.mjs` (E1) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | `VAPID_PRIVATE_KEY`: **ja** |
| Server-Adresse | `https://allplan-api.<dein-name>.workers.dev` (B8) | in der App: Zahnrad (Einstellungen) → Konto & Sync | nein |
| Zugriffs-Token `ap_…` | Zugang für Claude (MCP) oder den Erinnerungen-Kurzbefehl, wird nur einmal angezeigt | in Claude Code bzw. im Kurzbefehl; widerrufen unter Einstellungen → Zugriffs-Tokens | **ja** |

[↑ nach oben](#top)

---

<a id="de-fehlerbehebung"></a>

## Fehlerbehebung

| Problem | Ursache und Lösung |
| --- | --- |
| Workflow „Server testen und deployen“ endet grün, aber es gibt keinen Worker | `CLOUDFLARE_API_TOKEN` fehlt oder ist falsch benannt (Hinweis im Lauf: „Deploy wird übersprungen“). Secret anlegen (B6), Workflow erneut starten. |
| „D1_DATABASE_ID ist keine gültige Database ID“ oder **„Invalid uuid“** | In der Variable steht der **Name** (`allplan`) statt der **ID**. Die lange ID aus B4 eintragen. |
| „In server/wrangler.toml steht noch die Platzhalter-database_id“ | Variable `D1_DATABASE_ID` fehlt oder ist falsch benannt (Reiter **Variables**, nicht Secrets). |
| Fehler „Authentication error“ / „not authorized“ beim Deploy | Token ohne die nötigen Rechte (B5: Vorlage „Edit Cloudflare Workers“ **plus** Account → D1 → Edit) oder falsche `CLOUDFLARE_ACCOUNT_ID`. Neues Token erstellen und Secret ersetzen. |
| Fehler „Couldn't find a D1 DB with the name … allplan“ | Die Datenbank heißt anders. In Cloudflare eine Datenbank mit genau dem Namen `allplan` anlegen und deren ID verwenden. |
| Workflow läuft nach einem Push nicht oder deployt nicht | App und Server werden nur von `main` (bzw. dem Standard-Branch des Repositorys) veröffentlicht. Auf anderen Branches wird nichts veröffentlicht; der Server-Workflow führt dort nur die Tests aus. |
| App meldet beim Anmelden **„Falsches Passwort.“** (401) | Eingegebenes Passwort ≠ `APP_PASSWORD` beim Worker. Auf Tippfehler, Leerzeichen am Ende und Groß-/Kleinschreibung achten; ggf. `APP_PASSWORD` neu setzen (B9). Nach 10 Fehlversuchen pro Stunde ist die Anmeldung vorübergehend gesperrt. |
| App meldet **„Server nicht erreichbar“**, obwohl die Adresse im Browser `{"error":"Nicht angemeldet."}` zeigt | Die Adresse der App ist beim Server nicht freigegeben (CORS). Prüfe im letzten Deploy-Lauf die Zeile „Erlaubte Ursprünge“. Läuft die App nicht unter `https://<dein-name>.github.io`, die Variable `ALLOWED_ORIGINS` setzen (B6) und den Server-Workflow neu starten. |
| „Server nicht erreichbar“ und auch im Browser kommt keine Antwort | Server-Adresse falsch (Subdomain prüfen, B8) oder Deploy fehlgeschlagen (Reiter Actions). Die Adresse muss mit `https://` beginnen. |
| Apple Kalender: **„Eingerichtet: nein“** | `APPLE_ID` und/oder `APPLE_APP_PASSWORD` fehlen beim Worker oder wurden als „Text“ statt „Secret“ angelegt bzw. nicht mit **Deploy** gespeichert (C2). |
| Apple-Abgleich meldet „401“ | Apple lehnt die Zugangsdaten ab: Apple-ID falsch geschrieben oder app-spezifisches Passwort widerrufen/falsch. Neues Passwort erstellen (C1) und Secret ersetzen. |
| Benachrichtigungen: **„Server nicht eingerichtet“** | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` oder `VAPID_SUBJECT` fehlen, sind als „Text“ statt „Secret“ angelegt oder falsch kopiert (E1/E2). |
| Benachrichtigungen: Knopf „Aktivieren“ fehlt bzw. Hinweis „nur vom Home-Bildschirm“ | iPhone/iPad: AllPlan muss vom Home-Bildschirm geöffnet werden (iOS/iPadOS 16.4+). Wurden Mitteilungen einmal abgelehnt: Einstellungen → Mitteilungen → AllPlan bzw. Website-Einstellungen des Browsers. |
| Unten erscheint **„Neue Version verfügbar“** | Es gibt ein Update der App. Auf **„Neu laden“** tippen. Auf dem iPhone ggf. die App ganz schließen und neu öffnen. |
| App-Link zeigt „404 – There isn't a GitHub Pages site here“ | Pages-Quelle nicht auf „GitHub Actions“ gestellt (A3) oder der Pages-Workflow ist noch nicht gelaufen (A4). |

[↑ nach oben](#top)

---

<a id="de-updates"></a>

## Updates aus dem Original übernehmen
Auf der GitHub-Seite deiner Kopie zeigt GitHub an, wenn das Original neuere Änderungen hat. Mit **Sync fork** →
**Update branch** übernimmst du sie auf deinen Branch `main`; App und Server werden danach automatisch neu
installiert.

[↑ nach oben](#top)

---

<a id="de-entwicklung"></a>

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
Server bei jedem Push und installiert ihn – veröffentlicht wird beides nur von `main` (bzw. dem Standard-Branch des
Repositorys).

[↑ nach oben](#top)

---

<a id="english"></a>

# 🇬🇧 English

A flexible weekly planner with a personal assistant. Instead of rigid appointments, you decide
**what** you want to get done each week – AllPlan automatically fits it into your free time.

AllPlan is a web app (PWA): it runs in the browser, can be added to the iPhone home screen like a regular app, and
also works offline. Optionally there is a small server of your own that syncs your data across several devices and
connects AllPlan to **Apple Calendar (iCloud)**.

You can copy (“fork”) this repository and run your **own** AllPlan installation with it. The guide below walks you
through the setup step by step – no terminal needed, everything happens in the browser.

> **Note on language:** the app's user interface is in German. This guide quotes the German labels as they appear
> in the app, usually followed by an English translation in parentheses.

<a id="en-features"></a>

## Features
- **Fixed appointments** (one-off, multi-day or weekly) – e.g. work, doctor. With **„Ganztägig“** (all-day, as in
  Apple Calendar) they sit in the all-day row, can be dragged across days there and extended at the right edge, and
  **do not block scheduling** (like Apple all-day events; use „Urlaub“ for days off). Tapping an empty spot of the
  all-day row creates an all-day appointment. They go to Apple as all-day events; moving them to other days there
  comes back.
- Tap an **Apple event** → **„In Apple Kalender öffnen“** (iPhone/iPad/Mac: opens the Calendar app at that day;
  other devices: iCloud Calendar in the browser).
- **Weekly goals** – “3× workout, 60 min each, in the evening” or “3 h of project work in 90-min blocks”.
- **Fixed rhythm** per goal – the same slots every week (e.g. workout Tue/Thu 18:00), good for habits; missed
  blocks are dropped ([below](#en-rhythm)).
- **Tasks** with effort, deadline and priority – they sit in the **focus list** and get done during **focus time**
  ([below](#en-focus)); the assistant warns when focus time before a deadline is not enough.
- **Vacation and absences** – on those days the assistant schedules nothing, weekly goals are reduced
  proportionally, and weekly appointments can be skipped.
- **Automatic scheduling** without overlaps, with buffers and a daily limit; sessions are spread across the week.
- **Assistant**: daily agenda, progress on weekly goals, warnings about overlaps, deadlines at risk and missed
  blocks. What happens to missed blocks is set under Einstellungen → Planung → **„Verpasstes“**
  ([below](#en-missed)); default: rescheduled automatically.
- **Day, week, month and year** views; tapping an entry opens a popup (change the time with a scroll wheel),
  tapping or dragging across an empty spot creates an entry, blocks and appointments can be dragged.
- **Check off**, **reschedule** (the assistant finds a new slot) or **pin** blocks; in the popup **extend** them
  („+15/+30/+60 Min.“ – if an appointment is in the way, a pinned continuation follows after it) and **„✂︎ Teilen“**
  (split, optionally with a break). For hour goals and focus time the extension is added to the week's time.
- **„Neu planen…“** (re-plan) in the week view: have the week or one goal distributed afresh, clear and pause a day
  or the whole week ([below](#en-replan)).
- **Navigation:** the **list icon** at the top right opens **„Verwalten“** (Manage) with the tabs „Assistent“
  (Assistant), „Ziele“ (Goals), „Aufgaben“ (Tasks), „Termine“ (Appointments), „Orte“ (Places) and „Urlaub“ (Vacation); the **gear
  icon** opens **„Einstellungen“** (Settings), including „Konto & Sync“ (Account & sync).
- **Reminders** automatically take the right route: with Apple Calendar sync switched on, via Apple Calendar as
  iPhone notifications; otherwise as **push notifications** from your own server (even when the app is closed) or in
  the browser while the tab is open. Also via push: missed blocks, morning briefing, weekly summary (Part E).
- **Simple view:** every form (goal, task, appointment, place, „＋“) and every settings section shows only the
  essentials. Rarely used fields – e.g. earliest/latest, maximum block, max. blocks per day, “never on consecutive
  days”, places, Apple calendar, travel time, note, link, reminders, address – are at the very bottom under
  **„Erweitert“** (Advanced; collapsible, when collapsed the line shows what is set inside). The browser remembers per
  form whether „Erweitert“ is open.
- **Type durations any way you like:** every duration field accepts `90`, `1,5`, `1.5`, `1:30`, `1h30` or
  `45 min`. In minute fields a whole number means minutes and a decimal means hours (`1,5` = 90 min); in hour fields
  every number means hours. Quick entry also understands `1:30h`.
- **Appearance:** light, dark or automatic and one **accent colour** (tap the colour dot → pick your own colour).
  „Apple-Termine hervorheben“ (highlight Apple events) shows events from Apple Calendar dashed with 🍎.
- Data is stored locally in the browser; backup via JSON export/import (gear icon → „Backup exportieren“).
- Optional: **sync** between devices and two-way **Apple Calendar** integration (your own server, see Parts B/C).
- **Projects** ([below](#en-projects)) as board, list or gallery – their open tasks appear in the focus list
  automatically. With your own server they sync between devices, can be edited by **Claude**
  ([MCP](#en-mcp)) and synced with **Apple Reminders** ([Shortcut](#en-reminders)).

[↑ back to top](#top)

---

<a id="en-places"></a>

## Places & time windows
- **Places** (Manage → „Orte“): name, colour, optional address (under „Erweitert“) – e.g. “University”, “Coworking”, “Home”. On goals,
  tasks and appointments you pick the place under „Erweitert“ (Advanced) with a chip (free text still works). Apple Calendar
  receives the place's address (or its name). Existing location texts are merged into places automatically on first
  start (same text ignoring case and extra spaces).
- **Time window at a place**: fixed (weekly, e.g. coworking Tue + Thu 9–17) under „Termine“ → type „Zeitfenster an
  einem Ort“, spontaneous via „＋“ in the calendar or the quick entry, e.g. „Uni morgen 13–18“ (known place names are
  recognised). A time window **does not block anything** – it shows as a coloured background stripe in the day and
  week views (subtle in the month view); fixed appointments inside it still block. **Drag it like an appointment:**
  move it by its name (in the week view to other days, too), change the length at the bottom edge; tapping the name
  opens the popup, tapping inside the window creates an entry there. Windows may span several days.
- **Preferred / excluded places** on goals and tasks: the assistant fills windows first with entries preferring that
  place, then with entries without a place – only as much as they need; the rest stays free. When the windows are
  full, preferred entries may be planned elsewhere. Excluded places are off limits, but only inside their windows.
  Blocks inside a window get its place (in Apple Calendar too).
- **Hints** in the assistant: free time left in windows today and this week, “planned outside the preferred place”
  and “no matching window left”.
- **Apple Calendar:** the windows themselves are only transferred if you enable it (gear → Apple Kalender →
  „Erweitert“ → „Zeitfenster an Orten auch nach Apple übertragen“, applies to all places); they are then marked as
  free.

[↑ back to top](#top)

---

<a id="en-focus"></a>

## Focus time
Tasks no longer get **fixed calendar blocks**. Instead there is **one shared focus time** and **one focus list**:
during focus time you work through the list from the top.

- **Set up focus time** (focus button ◎ at the top, section „Fokuszeit pro Woche“): **“X hours per week”** – the
  planner places **focus blocks** (without a task) into your free time, like an hour goal (time of day, days,
  min/max block). In addition or instead, **fixed focus times** („Feste Fokuszeiten“): weekly (e.g. Tue + Thu 9–12)
  or one-off, optionally at a place; also via „＋“ in the calendar (type „Fokuszeit“). Both together: fixed focus
  times count towards the weekly hours, the rest is planned as focus blocks.
- **Focus list** (focus button): all open **project tasks** (unless the task is marked „nicht in Fokuszeit“ or the
  project is excluded), the **tasks** from Manage → „Aufgaben“, and the tasks of goals with **„Aufgaben in der
  Fokuszeit erledigen“** (such goals have no blocks of their own; the time counts for the goal). Suggested order:
  **urgent deadlines** first („Frist!“), then balance between projects/goals by their share (weekly goal), priority,
  your own order. **Reorder:** drag (long-press on the iPhone) or ▲/▼, „nach oben“ for deadline risks; „Vorschlag
  übernehmen“ resets. „Projekte in der Fokuszeit“ excludes whole projects.
- **During focus time** (popup of a focus block or a fixed focus time, or at the top of the focus view): AllPlan
  suggests the next item; **„Andere wählen“** lists all items, „Überspringen“ skips. **„Wie lange?“** (15/30/45/60/90
  minutes or until the end of the focus time) → **„▶ Start“**. While a session runs, a green dot marks the focus
  button and the calendar shows the session inside the block. **„✓ Erledigt“** checks the item off (project tasks
  move to the done column) and suggests the next one right away; **„■ Stopp“** saves the time without checking off;
  „+15 Min.“ extends. When the planned time is up, the app says so and ends the session.
- **Time counts:** every session is stored (item, start, end) and counts for the **task**, its **project** (weekly
  goal) and an assigned **goal**. Past focus blocks with a session count as done, otherwise as missed. The popup of
  a focus block lists what was done in it; in Apple Calendar it is in the notes („In der Fokuszeit: ✓ Kartons packen
  (45 min)“).
- **More focus time:** „+15/+30/+60 Min.“ in a focus block's popup adds focus time to this week („✂︎ Teilen“ works,
  too). The **assistant warns** when a deadline cannot be met with the planned focus time, with buttons such as
  **„+2 h Fokuszeit bis Do“** (adds focus blocks before the deadline) and **„Fokuszeit auf 8 h pro Woche“**.
- **Claude (MCP):** `get_schedule_info` includes a focus report (weekly hours, fixed focus times, planned, worked
  this week, running session, list).

[↑ back to top](#top)

---

<a id="en-replan"></a>

## Re-plan & pauses
In the **week view**, next to „Heute“ and the arrows, there is the **„Neu planen…“** button (two circular arrows).
It always applies to the week shown:

- **„Woche neu planen“** (re-plan week) – removes every open block of the week that has not started yet (current
  week: from now on, future week: the whole week) and lets the planner distribute afresh, as if planning the week
  for the first time. This includes blocks you **moved or pinned**, **extended** ones (the extra focus time is
  dropped), **split** pieces and focus blocks. Afterwards the new distribution stays stable during normal re-planning.
- **„Ein Ziel neu planen…“** (re-plan one goal) – the same for one goal's blocks only (focus time included).
- **„Nur leeren“** (clear only):
  - **„Heute leeren“** / **„Tag leeren…“** (clear today / a day of this week) – the day's open blocks disappear and
    the day is **paused**: the planner places nothing there, goal time moves to the other days (like a day off),
    and there is no “missed” for that day.
  - **„Woche pausieren“** (pause week) – the week stays empty: nothing is planned, no warnings about unmet goals, no
    weekly push summary.
  - Paused days are subtly **hatched** and show **„⏸ Pause“** in the day header. Tapping it (or **„Pause aufheben“**
    in the menu) releases the pause; the planner then plans there normally again.

Every action first shows a **confirmation with a preview** (e.g. “12 blocks will be removed and redistributed (2 of
them moved/pinned by you, 1 extended)”) and can be undone with **↶** – pausing too (blocks and pause come back).
Done, missed and already started blocks **always** stay (progress and history remain correct), as do fixed
appointments, Apple events and focus sessions. Removed blocks also disappear from Apple Calendar on the next sync;
pauses sync between devices. Past weeks cannot be changed. The re-planning that follows treats missed blocks
according to the **„Verpasstes“** setting, like everywhere else (below).

[↑ back to top](#top)

---
<a id="en-missed"></a>
## Missed blocks
A goal block that is over and was not checked off counts as **missed** (focus blocks with a focus session in them
count as done; paused days have no “missed”). What happens next is set under **Einstellungen → Planung →
„Verpasstes“** (applies to all devices):

- **„Nachholen“** (catch up, default) – rescheduled in the rest of the week. Today there is at most one replacement;
  if that is missed too, it continues on the following days. If you miss a lot, a lot piles up towards the end of
  the week (e.g. two reading blocks on Sunday).
- **„Sanft nachholen“** (catch up gently) – only where there is room, at most one block per day; the rest is let go.
  Catch-up goes on the remaining days without a block of that goal (the roomiest first), at most one block per day up
  to the longest block length, within „Max. geplant pro Tag“ (daily limit) and earliest/latest time; there is no
  replacement on the same day. Whatever does not fit like that is **let go** for this week: no “does not fit any
  more” warning, just a calm line in the assistant, e.g. „„Lesen“: 45 min diese Woche losgelassen (verpasst).“
- **„Verfällt“** (drop) – not caught up; the week plans without it. The goal's need shrinks by the missed time, the
  assistant only lists it as “missed – dropped”, and the push notification does not ask “reschedule?” but says e.g.
  „Lesen 18:00 verpasst“.

Daily routines: a missed past day is always gone; with „Sanft nachholen“ and „Verfällt“ a day missed today is too
(no replacement on the same day). In all three modes, missed time still counts as **not done** in **progress and
the weekly summary** – the setting only changes what gets planned (and warned about).

[↑ back to top](#top)

---

<a id="en-rhythm"></a>
## Fixed rhythm
For habits like workouts, reading or meditation: in the goal (**Verwalten → Ziele**) switch on **„Fester
Rhythmus“** – the same slots every week. Works for sessions, hours and daily routines, not for focus time (a pool) and
not for goals done „in der Fokuszeit“.

- **Picking slots:** when you save, the planner picks the slots once – with the usual rules (time of day, preferred
  days, earliest/latest, places, never on consecutive days), but in a **typical week**: only weekly appointments,
  time windows and Apple series count, one-off appointments don't. It stores weekday and time, e.g. “Tue
  18:00–19:00”. If target, duration, days, time of day, time limits or places change, it picks again.
- **Every week** the blocks sit exactly there (↻ on the block, „Fester Platz …“ in the popup) – also next week, which
  is planned from Saturday on. Other goals plan around them.
- **Appointment on a slot:** the block moves to the nearest free time **on the same day** (same length, otherwise
  shorter down to the minimum block). If nothing fits that day (or vacation), it is skipped this week with one calm
  line, e.g. „Sport: Di-Platz fällt diese Woche aus (Termin)“. It never moves to another day.
- **Missed** blocks are always dropped (regardless of „Verpasstes“): no replacement, no warning; next week the slot is
  back. Progress and stats count them as not done.
- **Moving:** dragging a block only affects this week. In the popup, **„Als festen Platz übernehmen“** makes it the
  new slot for all following weeks. **„Auslassen“** leaves the slot empty this week.
- **Editing slots:** the goal shows the slots as a list – change weekday, start and duration (also “1:30” or “1,5”),
  **„+ Platz“**, **✕** to remove, **„Plätze neu wählen“**. If the count doesn't match the goal, the list still wins
  (hint e.g. „4 Plätze für 3× pro Woche“).
- **„Neu planen…“:** „Woche neu planen“ puts the blocks back on the stored slots; „Ein Ziel neu planen…“ re-picks the
  slots of a rhythm goal (the preview says so).

[↑ back to top](#top)

---

<a id="en-projects"></a>

## Projects
A simple project manager (like Trello/Notion) – and it **feeds focus time**: open project tasks appear in the
[focus list](#en-focus).

- **Open:** the icon with three columns at the top right (next to „Verwalten“). Create a project (type a name →
  „Anlegen“); **⚙︎** inside a project: name, colour, columns (rename, ↑/↓, delete, add, exactly one „erledigt“ (done)
  column), **weekly goal** in hours, **„Erinnerungsliste“** (Apple Reminders list), archive/delete.
- **Views:** **Board** (drag cards; on the iPhone **long-press**, then drag – a normal swipe scrolls), **List**
  („Liste“: search, filter by column/tag/due date, sort, group by status or priority) and **Gallery** („Galerie“).
  Tapping a card opens its details: status, priority, due date (+ time), **duration** („Dauer“), „nicht in Fokuszeit“
  (not in focus time), tags, notes (Markdown: `**bold**`, `*italic*`, lists, links), checklist, places, subtasks, history.
- **Focus time instead of calendar blocks:** every open task is in the focus list – also without a duration; if it
  has open subtasks, those are listed instead. Time from focus sessions is subtracted („1 h von 3 h erledigt“); the
  details show the latest sessions. A project's **weekly goal** counts this week's focus time and drives the balance
  in the list. „Nicht in Fokuszeit“ takes a task out.
- **Assigning tasks to a goal:** **„Zeit zählt für Ziel“** in a task's details picks one of your weekly goals („wie
  Projekt“ = the project's **default goal** (settings ⚙︎) or the parent task's goal, „kein Ziel“ = explicitly none).
  The time of its focus sessions then counts for the goal, too. If the goal has „Aufgaben in der Fokuszeit
  erledigen“, it gets no blocks of its own.
- **Offline & sync:** projects are stored on the device (IndexedDB) and work without signing in. When signed in,
  changes are synced one by one (simultaneous edits on several devices or by Claude are merged per field); on the
  first sign-in everything local is uploaded. The backup (settings → „Backup exportieren“) includes the projects.
- **Access tokens** for Claude and the Reminders shortcut: settings → „Zugriffs-Tokens“ → „Neues Token“.

[↑ back to top](#top)

---

<a id="en-requirements"></a>

## What you need

| | What for | Required? |
| --- | --- | --- |
| **GitHub account** (free, <https://github.com/signup>) | Copy of the code and publishing the app via GitHub Pages | yes |
| **Cloudflare account** (free, <https://dash.cloudflare.com/sign-up>, no credit card needed) | Sync server (Part B) | only for sync/Apple |
| **Apple ID with two-factor authentication** | Syncing with Apple Calendar (Part C) | only for Apple Calendar |

**Cost:** none. GitHub Pages is free for public repositories, and the server runs on Cloudflare's free plan
(Workers Free + D1 Free) – AllPlan only needs a fraction of it (details, in German, in
[server/README.md](server/README.md#was-der-kostenlose-tarif-abdeckt)).

The setup has four parts. **Only Part A is required** – after that you can already use AllPlan (your data then stays
in the browser of each device).

- **[Part A](#en-part-a):** copy the app and put it online (about 10 minutes)
- **[Part B](#en-part-b):** set up your own sync server (optional, about 20 minutes)
- **[Part C](#en-part-c):** connect Apple Calendar (optional, requires Part B)
- **[Part D](#en-part-d):** sign in to the app, connect more devices

In the examples, `<your-name>` stands for your GitHub username (or your Cloudflare subdomain) and `<repo>` for the
name of your copy (usually `AllPlan`). Never type the angle brackets.

[↑ back to top](#top)

---

<a id="en-part-a"></a>

## Part A: Copy the app and put it online

### A1. Fork the repository
1. Sign in to GitHub and open this repository's page.
2. Click **Fork** at the top right → **Create fork**. You can keep the name.
3. You end up in your copy at `https://github.com/<your-name>/<repo>`. All further steps happen there.

### A2. Enable GitHub Actions
In forks, the automated runs (“workflows”) are disabled at first.
1. Open the **Actions** tab in your copy.
2. Click **I understand my workflows, go ahead and enable them**.

### A3. Enable GitHub Pages
1. **Settings** tab → **Pages** on the left.
2. Under **Build and deployment** → **Source**, choose **GitHub Actions**. (There is nothing else to configure here.)

### A4. Publish the app for the first time
1. **Actions** tab → **Deploy to GitHub Pages** on the left → **Run workflow** on the right.
2. Under “Use workflow from”, keep the preselected branch **`main`** and click the green **Run workflow** button.
3. After 1–2 minutes a green check mark appears. From then on, the app is republished automatically on every change
   to `main`.

> If you see a red error like “Pages … not enabled”, check step A3 and run the workflow again.

### A5. Open the app
Your app now lives at

```
https://<your-name>.github.io/<repo>/
```

(The exact link is also shown under **Settings → Pages** or in the workflow run under “deploy”.) The GitHub name is
written in lowercase there.

You can start using AllPlan **without a server** right away: everything is stored in the browser. Back up your data
now and then using the export (gear icon → „Backup exportieren“, i.e. export backup), because browser data can be
lost, e.g. when clearing your history.

### A6. Add it to the iPhone home screen
1. Open the app link in **Safari**.
2. Tap **Share** at the bottom (square with an arrow) → **Add to Home Screen** → **Add**.
3. From then on, AllPlan starts full-screen like a regular app and also works without internet.

[↑ back to top](#top)

---

<a id="en-part-b"></a>

## Part B: Set up your own sync server (optional)

The server is a Cloudflare Worker with a small database (D1). It is **installed automatically from GitHub** – you
only need to copy a few values from Cloudflare to GitHub.

> **Write down the following values** in a note, or better, in your password manager. The overview
> [“Which password goes where”](#en-passwords) sums everything up.

### B1. Create a Cloudflare account
1. Open <https://dash.cloudflare.com/sign-up>, register and confirm your email address.
2. If Cloudflare asks for a website/domain, you can skip that – AllPlan doesn't need a domain of its own.

### B2. Choose your Workers subdomain
1. In the Cloudflare dashboard, open **Workers & Pages** (or **Compute (Workers)**) on the left.
2. On your first visit, Cloudflare asks for your **workers.dev subdomain** – pick a name, e.g. your username. Your
   server address will later be `https://allplan-api.<your-name>.workers.dev`.
   (If you weren't asked, the subdomain is shown on the right of the Workers & Pages overview page.)

### B3. Copy the Account ID
On the **Workers & Pages** overview page, the **Account ID** is shown on the right (alternatively: on your account's
home page, click “⋯” next to the account name → **Copy account ID**). It is a 32-character string of digits and the
letters a–f. → value **`CLOUDFLARE_ACCOUNT_ID`**.

### B4. Create the database
1. On the left, **Storage & Databases** → **D1 SQL Database** → **Create** (or “Create Database”).
2. Enter **exactly `allplan`** as the name (lowercase); you can leave the location as it is → **Create**.
3. The new database's page shows the **Database ID** – a string in the format
   `1a2b3c4d-1234-5678-9abc-1234567890ab`. → value **`D1_DATABASE_ID`**.

> Careful: you need the **ID**, not the name `allplan`.

You don't need to create any tables – the deploy takes care of that automatically.

### B5. Create an API token
This token allows GitHub to install the server on Cloudflare.
1. Top right, click the person icon → **My Profile** (or **Profile**) → **API Tokens** on the left → **Create Token**.
2. Next to the **“Edit Cloudflare Workers”** template, click **Use template**.
3. Under **Permissions**, click **+ Add more** and add a row **Account** → **D1** → **Edit**.
4. Under **Account Resources**: **Include** → your account. Under **Zone Resources**: **Include** → **All zones**
   (leave as preset).
5. **Continue to summary** → **Create Token**.
6. **Copy the token right away** – it is shown only once. → value **`CLOUDFLARE_API_TOKEN`**.
   The token is secret: enter it only in GitHub (next step), nowhere else.

### B6. Enter the values in GitHub
In your copy on GitHub: **Settings** → **Secrets and variables** on the left → **Actions**.

On the **Secrets** tab, click **New repository secret** twice:

| Name | Value |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | the token from B5 |
| `CLOUDFLARE_ACCOUNT_ID` | the Account ID from B3 |

On the **Variables** tab, click **New repository variable**:

| Name | Value |
| --- | --- |
| `D1_DATABASE_ID` | the Database ID from B4 (the long ID, **not** `allplan`) |
| `ALLOWED_ORIGINS` | **optional**, usually leave it out (see below) |

The names must be spelled exactly like this (capital letters, underscores).

**About `ALLOWED_ORIGINS`:** for security reasons, the server only accepts requests from your app's address. The
deploy enters this address (`https://<your-name>.github.io`) **automatically**, derived from your GitHub name. You
only need the variable if the app runs somewhere else (e.g. on a custom domain). In that case, enter the
address(es) there, without a path and without a trailing `/`, separated by commas, e.g.
`https://plan.example.org,https://<your-name>.github.io`.

### B7. Install (deploy) the server
1. **Actions** tab → **Server testen und deployen** (test and deploy server) on the left → **Run workflow** → keep
   the branch **`main`** → **Run workflow**.
2. After 1–3 minutes a green check mark should appear. If something goes wrong, clicking the run shows the error
   message (see [Troubleshooting](#en-troubleshooting)).

From now on, the server is reinstalled automatically whenever something changes in the `server/` folder on `main`.

### B8. Find your server address
In the Cloudflare dashboard, **Workers & Pages** now lists a worker called **allplan-api**. Its address is

```
https://allplan-api.<your-name>.workers.dev
```

(it is also shown on the worker's page under **Domains & Routes** or “Visit”). To test it, open
`https://allplan-api.<your-name>.workers.dev/api/docs/planner` in your browser – the response
`{"error":"Nicht angemeldet."}` (“not signed in”) means the server is running.

### B9. Store secrets in the worker
Only the server gets these values – not GitHub.
1. Cloudflare dashboard → **Workers & Pages** → **allplan-api** → **Settings** → **Variables and Secrets** → **+ Add**.
2. For each entry, choose **Type: Secret** (not “Text”!) and enter the name and value. If there is an
   **Environment** selection, leave it at **Production**.
3. Finally, click **Deploy** (or “Save and deploy”).

| Name | Value | When? |
| --- | --- | --- |
| `APP_PASSWORD` | a **long random password you make up yourself** (at least 20 characters) – you use it to sign in to the app | now |
| `APPLE_ID` | your Apple ID (the email address of your Apple account) | only in Part C |
| `APPLE_APP_PASSWORD` | the app-specific password from Apple | only in Part C |

> **Choose `APP_PASSWORD` carefully:** the server address is publicly reachable, and this password is the only
> thing protecting your data. Use **at least 20 random characters** – the easiest way is to let your password
> manager generate it (or run `openssl rand -base64 24` in a terminal) and store it there. No words, no names, no
> password you use anywhere else.

Secrets are kept across later automatic deploys; you only set them once.

Continue with **[Part D](#en-part-d)** if you don't need Apple Calendar – otherwise do [Part C](#en-part-c) first.

[↑ back to top](#top)

---

<a id="en-part-c"></a>

## Part C: Connect Apple Calendar (optional)

### C1. Create an app-specific password at Apple
AllPlan does **not** get your normal Apple password but a separate “app-specific password”. It only works for
calendars and similar protocols (not for payments, iCloud Drive, etc.) and can be revoked individually at any time.
Two-factor authentication is required (standard for Apple IDs today).
1. Open <https://account.apple.com> and sign in.
2. **Sign-In and Security** → **App-Specific Passwords** → **+** or **Generate password**.
3. Enter `AllPlan` as the label.
4. Apple shows a password in the format `abcd-efgh-ijkl-mnop` – **copy it right away**, it is shown only once.

### C2. Store your Apple credentials in the worker
As in B9 (Cloudflare → allplan-api → Settings → Variables and Secrets → **+ Add**, **Type: Secret**):
- `APPLE_ID` = your Apple ID (email address)
- `APPLE_APP_PASSWORD` = the password from C1 (with hyphens, exactly as shown)

Then click **Deploy**.

### C3. Turn on syncing in the app
Prerequisite: you are signed in to the app ([Part D1](#en-part-d)).
1. In AllPlan, tap the **gear icon** at the top right („Einstellungen“, Settings) → section **„Konto & Sync“**
   (Account & sync). In the **„Apple Kalender“** section, it must now say **„Eingerichtet: ja“** (set up: yes).
2. Turn on **„Mit Apple Kalender abgleichen“** (sync with Apple Calendar).
3. To start with, choose **„Nur auf Knopfdruck“** (only on demand) and tap **„Jetzt mit Apple abgleichen“** (sync
   with Apple now). AllPlan then creates the calendar **“AllPlan”** in iCloud, where your scheduled blocks appear.
4. Under **„Diese Kalender als feste Termine lesen“** (read these calendars as fixed appointments), tick which of
   your calendars AllPlan should take into account (e.g. “Work”, “Personal”). Sync again.
5. Once everything works as you want, switch to **„Automatisch (alle 15 min)“** (automatic, every 15 min).

The very first sync of large calendars may be spread over several runs; the app then shows „Abgleich läuft noch
(x von y)“ (sync still running, x of y).

### C4. Good to know
- **A separate calendar per goal, task or appointment:** after the first sync, editing goals, tasks and fixed
  appointments (list icon → „Verwalten“) offers a **„Apple-Kalender“** field. The default is “AllPlan”; if you choose
  e.g. “Work”, the entries end up there and appear in AllPlan in that calendar's color.
- **No duplicates:** if AllPlan reads a calendar it also writes to, its own entries are skipped when reading.
  AllPlan only changes or deletes events it created itself.
- **Fixed appointments are one-way only:** fixed appointments from AllPlan are written to Apple. If you change or
  delete such an appointment in Apple Calendar, the next sync restores the AllPlan version – so please change fixed
  appointments in AllPlan. (Scheduled **blocks**, on the other hand, may be moved or deleted in Apple; AllPlan picks
  that up.)
- **Reminders** for blocks and appointments automatically arrive via Apple Calendar as normal iPhone notifications
  while the sync is switched on – even when AllPlan is closed – and not additionally via push. If you switch the
  sync off, they arrive via push (Part E).
- If the “AllPlan” calendar cannot be created, create it yourself in Apple Calendar (iCloud, name exactly `AllPlan`).
- **Revoke access:** on account.apple.com, click **Revoke** next to the app-specific password “AllPlan”.

[↑ back to top](#top)

---

<a id="en-part-d"></a>

## Part D: Sign in to the app and connect devices

### D1. First device
1. Open AllPlan → tap the **gear icon** at the top right („Einstellungen“, Settings) → section **„Konto & Sync“**
   (Account & sync).
2. **„Server-Adresse“** (server address): `https://allplan-api.<your-name>.workers.dev` (from B8).
3. **„Passwort“** (password): your `APP_PASSWORD` (from B9).
4. **„Anmelden“** (sign in). If you have already planned without a server, that data is uploaded.

### D2. More devices (e.g. Mac and iPhone)
1. On the second device, open the app (same link as in A5) and sign in the same way.
2. If the app asks „Auf dem Server und auf diesem Gerät gibt es schon Daten. Was soll gelten?“ (there is already
   data on the server and on this device – which should apply?), choose **„Server-Daten übernehmen“** (use server
   data) on a new device. („Zusammenführen“ (merge) keeps entries from both sides; „Lokale Daten hochladen“ (upload
   local data) **overwrites** the server – only choose it if you really mean it.)
3. From then on, the devices sync automatically. Changes made offline are transferred later.

### D3. Security
- Enter your `APP_PASSWORD` **only** in the app when signing in. Enter the Cloudflare token, the Account ID and
  your Apple credentials **only** in the places named in this guide – never in the app, in a file in the
  repository, in an issue, a chat or an email.
- The repository itself contains no secrets. The Database ID and the GitHub/subdomain name are not secret.
- If you accidentally published a secret: delete/recreate the Cloudflare token under My Profile → API Tokens,
  revoke and recreate the Apple password, set a new `APP_PASSWORD` (to end all app sessions, see
  [server/README.md](server/README.md#zugriff-widerrufen), in German).

[↑ back to top](#top)

---

<a id="en-part-e"></a>

## Part E: Set up push notifications (optional)
With Web Push your server sends notifications to your phone or Mac – even when AllPlan is closed: **reminders**
before blocks and appointments, **„Block verpasst – neu planen?“** (block missed – reschedule?; with „Verpasstes:
Verfällt“ just “… verpasst”), optionally a
**morning briefing** at a time of your choice and a **weekly summary** of your goals (Sundays 18:00). The server
checks every 15 minutes. Requires Parts B and D.

### E1. Generate keys (once, on your computer)
Push services (Apple, Google, Mozilla, Microsoft) require a key pair (“VAPID”). In the repository folder:
```bash
node server/scripts/vapid-keys.mjs mailto:your@address.com
```
The script only needs Node.js (18 or later) and prints three values: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and
`VAPID_SUBJECT`. The keys are created only on your computer. **Never** copy them into a file in the repository, an
issue or a chat.

### E2. Store the keys in the worker
As in B9: Cloudflare → **Workers & Pages** → **allplan-api** → **Settings** → **Variables and Secrets** → **+ Add**,
**Type: Secret** for all three values, then **Deploy**. (Alternatively, in the `server/` folder:
`npx wrangler secret put VAPID_PUBLIC_KEY` etc.)

### E3. Turn it on in the app
1. On iPhone/iPad: first **add AllPlan to the home screen** (A6) and open it from there – on iOS/iPadOS
   notifications only work this way and only from version 16.4. On a Mac/PC the browser is enough.
2. Gear icon („Einstellungen“) → **„Benachrichtigungen“** (notifications) → **„Auf diesem Gerät aktivieren“**
   (enable on this device) and allow the system prompt. Check with **„Testnachricht senden“** (send test message).
3. Choose missed blocks, morning briefing, weekly summary; quiet hours are under „Erweitert“ (Advanced).
   **Reminders** need no setting: if Apple Calendar sync is set up and switched on they arrive via Apple Calendar (no
   duplicates), otherwise via push. The lead time is the **default reminder** (Settings → „Planung“) or the entry's
   own reminder. These settings apply to all devices.
4. Each device is enabled separately; any device can be **removed** („Entfernen“) from the device list (under
   „Erweitert“).

If it says **„Server nicht eingerichtet“** (server not set up), the secrets from E2 are missing. If you replace the
keys later, all devices have to enable notifications again.

<a id="en-mcp"></a>

## Claude/AI access (MCP)

With your own server (Part B), **Claude** can read and edit your **projects** – e.g. “Add three kitchen tasks to
the Moving project” or “What's still open in the Website project?”. For this the server has an **MCP endpoint** at
`https://allplan-api.<your-name>.workers.dev/mcp`. Claude only sees projects and their tasks (plus your weekly
goals for context), not your appointments and not your password.

Two ways, depending on which Claude you use:

### Way 1: Claude Code (terminal) – with a token

1. **Create a token:** AllPlan → gear icon („Einstellungen“) → **„Zugriffs-Tokens“** (access tokens) →
   **„Neues Token“** (new token) → name e.g. “Claude Code”, permissions **„Projekte lesen“** (read projects) and –
   if Claude should also make changes – **„Projekte bearbeiten“** (edit projects) → **„Erstellen“** (create). The
   token (`ap_…`) is shown **only once**; copy it right away.
   *Without the app UI:* see [docs/shortcuts.md, step 1](docs/shortcuts.md#en-token), using
   `"scopes":["projects:read","projects:write"]`.
2. **Add it to Claude Code** (terminal, one line):

   ```bash
   claude mcp add --transport http allplan https://allplan-api.<your-name>.workers.dev/mcp \
     --header "Authorization: Bearer ap_YOUR_TOKEN"
   ```

3. Start Claude Code and type `/mcp` – “allplan” should show as connected. Then ask e.g. “List my AllPlan
   projects.”

*Alternative without a token:* run the command without `--header`, then in Claude Code choose `/mcp` → “allplan”
→ **Authenticate**; your server's sign-in page opens (see way 2, step 3).

### Way 2: claude.ai (browser, desktop and mobile app) – as a connector

1. Open claude.ai → **Settings** → **Connectors** → **Add custom connector**. *(Depending on your plan, only the
   organization admin may do this.)*
2. Name `AllPlan`, URL `https://allplan-api.<your-name>.workers.dev/mcp` → **Add** → **Connect**.
3. Your server's **„Zugriff erlauben“** (allow access) page opens. It shows who wants access (e.g. “Claude”) and
   with which permissions. Enter your **`APP_PASSWORD`** → **„Erlauben“** (allow). You don't need to create a
   token here – the server does that (OAuth).
4. In a chat, enable the “AllPlan” connector in the tools menu and get started.

### What Claude can do

| Tool | Purpose |
| --- | --- |
| `list_projects`, `list_tasks`, `get_task`, `search` | Read and search projects, columns and tasks |
| `create_task`, `update_task`, `move_task`, `add_subtask` | Create, change (also `goalId`: assign a weekly goal), move/complete tasks, subtasks (only with “edit projects”) |
| `get_schedule_info` | Planning overview per project: weekly time budget, open tasks, estimated remaining effort, overdue/due soon, plus `focus`: focus time (weekly hours, fixed focus times, planned, worked, running session, focus list) |

Claude **deletes nothing** (there is no delete tool). All changes appear in AllPlan immediately and are marked
with the source “Claude” in the change log. Limit: 60 calls per minute and 2000 per day per access.

### Revoking access

AllPlan → settings → **„Zugriffs-Tokens“** → **„Widerrufen“** (revoke) next to the entry. This takes effect
immediately – also for the claude.ai connector (listed under the name claude.ai gives when connecting, e.g. “Claude”). Also remove the connector in
claude.ai. A new `APP_PASSWORD` does **not** revoke tokens; always use this list.

[↑ back to top](#top)

---

<a id="en-reminders"></a>

## Sync with Apple Reminders

Projects can be synced with **Apple Reminders**: each reminders list becomes a project, completed reminders go to
„Erledigt“ (done), new tasks from AllPlan appear as reminders. Because Apple offers no server API for this, a
**Shortcut** on iPhone/iPad/Mac does the syncing (automatically, e.g. hourly or when the Reminders app opens).

Step-by-step guide to building the Shortcut: **[docs/shortcuts.md](docs/shortcuts.md#english)**. You need a token
with the **„Apple Erinnerungen“** (Apple Reminders) permission (settings → „Zugriffs-Tokens“).

[↑ back to top](#top)

---

<a id="en-passwords"></a>

## Which password goes where

| Name | What is it? | Where to enter it? | Secret? |
| --- | --- | --- | --- |
| `CLOUDFLARE_API_TOKEN` | Token that allows GitHub to install the server (B5) | GitHub → Settings → Secrets and variables → Actions → **Secrets** | **yes** |
| `CLOUDFLARE_ACCOUNT_ID` | ID of your Cloudflare account (B3) | GitHub → … → Actions → **Secrets** | no (but well kept there) |
| `D1_DATABASE_ID` | ID of the `allplan` database (B4) | GitHub → … → Actions → **Variables** | no |
| `ALLOWED_ORIGINS` | Address(es) of the app, optional (B6) | GitHub → … → Actions → **Variables** | no |
| `APP_PASSWORD` | Password of your choice for signing in to the app (B9) | Cloudflare → allplan-api → Settings → Variables and Secrets (**Secret**) – and when signing in to the app | **yes** |
| `APPLE_ID` | Your Apple ID (email address) (C2) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | yes (personal) |
| `APPLE_APP_PASSWORD` | App-specific password from account.apple.com (C1) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | **yes** |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Keys for push notifications, generated with `node server/scripts/vapid-keys.mjs` (E1) | Cloudflare → allplan-api → Variables and Secrets (**Secret**) | `VAPID_PRIVATE_KEY`: **yes** |
| Server address | `https://allplan-api.<your-name>.workers.dev` (B8) | In the app: gear icon („Einstellungen“) → „Konto & Sync“ | no |
| Access token `ap_…` | Access for Claude (MCP) or the Reminders Shortcut, shown only once | In Claude Code or the Shortcut; revoke under settings → „Zugriffs-Tokens“ | **yes** |

[↑ back to top](#top)

---

<a id="en-troubleshooting"></a>

## Troubleshooting

| Problem | Cause and solution |
| --- | --- |
| Workflow „Server testen und deployen“ finishes green, but there is no worker | `CLOUDFLARE_API_TOKEN` is missing or misnamed (the run says „Deploy wird übersprungen“, deploy skipped). Create the secret (B6) and run the workflow again. |
| „D1_DATABASE_ID ist keine gültige Database ID“ (not a valid Database ID) or **“Invalid uuid”** | The variable contains the **name** (`allplan`) instead of the **ID**. Enter the long ID from B4. |
| „In server/wrangler.toml steht noch die Platzhalter-database_id“ (placeholder database_id still in wrangler.toml) | Variable `D1_DATABASE_ID` is missing or misnamed (**Variables** tab, not Secrets). |
| Error “Authentication error” / “not authorized” during deploy | Token lacks the required permissions (B5: template “Edit Cloudflare Workers” **plus** Account → D1 → Edit) or wrong `CLOUDFLARE_ACCOUNT_ID`. Create a new token and replace the secret. |
| Error “Couldn't find a D1 DB with the name … allplan” | The database has a different name. Create a database named exactly `allplan` in Cloudflare and use its ID. |
| Workflow doesn't run or doesn't deploy after a push | App and server are only published from `main` (or the repository's default branch). Nothing is published from other branches; there, the server workflow only runs the tests. |
| The app says **„Falsches Passwort.“** (wrong password, 401) when signing in | The password you entered ≠ `APP_PASSWORD` in the worker. Watch out for typos, trailing spaces and upper/lower case; if necessary, set `APP_PASSWORD` again (B9). After 10 failed attempts per hour, sign-in is temporarily blocked. |
| The app says **„Server nicht erreichbar“** (server unreachable), although the address shows `{"error":"Nicht angemeldet."}` in the browser | The app's address is not allowed by the server (CORS). Check the line „Erlaubte Ursprünge“ (allowed origins) in the last deploy run. If the app doesn't run at `https://<your-name>.github.io`, set the `ALLOWED_ORIGINS` variable (B6) and rerun the server workflow. |
| „Server nicht erreichbar“ and the browser gets no response either | Wrong server address (check the subdomain, B8) or the deploy failed (Actions tab). The address must start with `https://`. |
| Apple Calendar: **„Eingerichtet: nein“** (set up: no) | `APPLE_ID` and/or `APPLE_APP_PASSWORD` are missing in the worker, were created as “Text” instead of “Secret”, or were not saved with **Deploy** (C2). |
| Apple sync reports “401” | Apple rejects the credentials: Apple ID misspelled or app-specific password revoked/wrong. Create a new password (C1) and replace the secret. |
| Notifications: **„Server nicht eingerichtet“** (server not set up) | `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` or `VAPID_SUBJECT` are missing, were created as “Text” instead of “Secret”, or were copied incorrectly (E1/E2). |
| Notifications: no “enable” button or hint “only from the home screen” | iPhone/iPad: AllPlan must be opened from the home screen (iOS/iPadOS 16.4+). If notifications were denied once: Settings → Notifications → AllPlan, or the browser's site settings. |
| **„Neue Version verfügbar“** (new version available) appears at the bottom | There is an app update. Tap **„Neu laden“** (reload). On the iPhone, you may need to close the app completely and reopen it. |
| The app link shows “404 – There isn't a GitHub Pages site here” | Pages source not set to “GitHub Actions” (A3) or the Pages workflow hasn't run yet (A4). |

[↑ back to top](#top)

---

<a id="en-updates"></a>

## Pulling in updates from the original
On your copy's GitHub page, GitHub tells you when the original has newer changes. Use **Sync fork** →
**Update branch** to pull them into your `main` branch; the app and server are then reinstalled automatically.

[↑ back to top](#top)

---

<a id="en-development"></a>

## Development
```bash
npm install
npm run dev      # local development server (http://localhost:5173)
npm test         # tests for the scheduling logic
npm run build    # production build into dist/
```

Core logic: `src/scheduler.ts` (scheduling + analysis), UI: `src/App.tsx`, `src/WeekView.tsx`, `src/Popup.tsx`,
`src/Panels.tsx`, sync: `src/sync.ts`, `src/Account.tsx`.

Server, setup via terminal (`wrangler`), API, local tests and technical details (in German):
[server/README.md](server/README.md) and [server/CLIENT_CONTRACT.md](server/CLIENT_CONTRACT.md).

Automated workflows (`.github/workflows/`): `pages.yml` publishes the app, `deploy-server.yml` tests the server on
every push and installs it – both are only published from `main` (or the repository's default branch).

[↑ back to top](#top)
