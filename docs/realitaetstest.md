# Realitätstest der Planungslogik

Frage: Verteilt der Planer die Dinge so, dass es für einen Menschen Sinn ergibt – und bleibt der Plan ruhig, wenn sich
nichts ändert? Getestet mit dem echten Planer (`src/scheduler.ts`, `focus.ts`, `extend.ts`, `relocate.ts`) und in der
gebauten App im Browser (iPhone 13 und Desktop 1440×900, Playwright mit fester Uhr, Europe/Berlin).

Wiederholbar: `npm test` führt `src/realism.test.ts` aus (Szenarien in `src/realism.fixtures.ts`, alles erfunden).

## Szenarien

| Szenario | Inhalt |
|---|---|
| **Berufstätige** (`arbeit`) | Arbeit Mo–Fr 9–17 (+30 min Weg), Chor Mi 19–20:30; Sport 3× 60 min abends, nie an Folgetagen, bevorzugt Di/Do/Sa; Lesen 3 h (30–60 min, abends); Meditieren täglich 10 min morgens; Fokuszeit 6 h (Mo–Fr); Projektaufgaben und eine Aufgabe mit Fristen |
| **Überfüllt** (`ueberfuellt`) | Arbeit Mo–Fr 8–18 (+30 min Weg); Sport 5× 90 min (nie an Folgetagen – geht gar nicht), Lesen 6 h, Nebenprojekt 12 h, Meditieren täglich, Fokuszeit 10 h |
| **Urlaub** (`urlaub`) | wie Berufstätige, dazu Urlaub Mi–Do, ganztägiger Geburtstag Mo, Wochenendtrip Sa 10:00 – So 18:00, Zahnarzt mit Fahrtzeit, Bericht (4 h) fällig Fr |
| **Studium** (`studium`) | Vorlesungen/Seminare, Zeitfenster Gym (Mo/Mi/Fr abends, Sa vormittags) und Bibliothek (Mo/Mi/Fr 13–18); Sport nur im Gym (bevorzugt), Lesen nie im Gym, Vokabeln täglich, Fokuszeit 10 h bevorzugt in der Bibliothek; Fristen morgen/übermorgen |
| **Fester Rhythmus** (`rhythmus`) | wie Berufstätige (ohne Projekte), aber Sport 3× und Lesen 3 h mit „Fester Rhythmus“; in der Folgewoche ein einmaliger Zahnarzt Di 17:30–19:00. Geprüft: zwei Wochen hintereinander dieselben Plätze, nur der Dienstag weicht am selben Tag aus; wer nichts abhakt, bekommt keine Ersatzblöcke und keine Warnung |

Dazu je Szenario die ganze Woche im Halbstundentakt „durchlebt“ – einmal mit jemandem, der alles erledigt, einmal mit
jemandem, der nichts abhakt (alles verfällt) –, und spontane Änderungen: neuer Termin über einem Block, früher fertig,
Fokusblock verlängert, krank (Abwesenheit), Block „verschieben“, App den ganzen Tag offen ohne Abhaken, Samstag (nächste
Woche wird mitgeplant) und die Wochen mit Zeitumstellung (28.3. und 31.10.2027).

## Ergebnis: was Sinn ergibt

- Keine Überschneidungen, nichts über Terminen (inkl. Fahrtzeit und Puffer), nichts außerhalb 7–22 Uhr, nichts im
  Urlaub oder auf dem Trip; ganztägige Termine blockieren nicht.
- Regeln werden eingehalten: Mindest-/Höchstlängen, eine Einheit pro Tag, „nie an Folgetagen“, „Max. geplant pro
  Tag“, erlaubte Tage; Sport landet an den bevorzugten Tagen (Di/Do/Sa), abends.
- Lesen 3 h verteilt sich auf drei Tage, Fokuszeit 6 h als ein Block je Arbeitstag.
- Urlaub kürzt die Ziele anteilig (Fokuszeit 6 h → 3,5 h, Sport 3 → 2, Lesen 3 h → 2 h).
- Frist in Gefahr (Bericht 4 h, nur 3,5 h Fokuszeit bis Freitag) wird gemeldet, mit Knöpfen („+30 min Fokuszeit bis
  Fr“, „Fokuszeit auf 7 h pro Woche“); die Fokus-Liste stellt Fristen von morgen/übermorgen nach oben, danach die
  Ausgewogenheit.
- Überfüllte Woche: kein Unsinn, sondern klare Warnungen („Sport: 1× passen nicht mehr“, „Fokuszeit: 10 h passen
  nicht mehr“); das Tageslimit (5 h) wird eingehalten.
- Wer alles erledigt: Der Plan bewegt sich die ganze Woche nicht. Vergangenes bleibt unverändert, Samstag steht die
  nächste Woche schon und bleibt am Montag liegen. Die Zeitumstellung ändert nichts (Uhrzeiten sind Wandzeit).
- Neuer Termin über Sport am Samstag: nur dieser Block rutscht am selben Tag nach hinten, mit Meldung. Passt ein Ziel
  wegen eines Termins sonst nicht mehr (Kino Do über Sport und Lesen), räumt der Planer den Donnerstagabend und den
  Freitag um, statt eine Sport-Einheit zu verlieren – und meldet die verschobenen Blöcke.
- Fokusblock verlängert: zusätzliche Fokuszeit, die übrigen Fokusblöcke bleiben.
- Im Browser (iPhone und Desktop): Plan nach dem Laden unverändert, Schnelleingabe „Kino heute 17:30-19:15 Uhr“ führt
  zu genau den erwarteten Verschiebungen und Hinweisen, keine Fehler in der Konsole.

## Gefunden und behoben (src/scheduler.ts)

1. **Plan sprang ohne Anlass um.** Erneutes Planen ohne jede Änderung verteilte manche Ziele jedes Mal anders (in der
   App alle 30 s). Ursachen und Abhilfe:
   - Zwei Blöcke eines Stunden-Ziels an einem Tag galten beim Prüfen immer als „unschön“ – auch wenn der Planer sie
     selbst so gelegt hatte, weil kein anderer Tag frei war. Jetzt nur, wenn es noch einen Tag ohne Block mit Platz gibt.
   - Ein Block außerhalb der Tageszeit (z. B. Lesen am Samstagmorgen, weil abends der Trip ist) galt immer als
     verbesserungswürdig. Jetzt nur, wenn die Tageszeit an einem passenden Tag noch Platz hat.
   - In Wochen, in denen nicht alles passt (bzw. ein Rest auf einen Mindestblock aufgerundet wurde), verteilte jeder
     Durchlauf neu, ohne besser zu werden. Jetzt bleibt der bisherige Plan liegen (`keep`), wenn Neuverteilen nicht
     mehr unterbringt.
2. **Gestapelte Blöcke statt Verteilung.** Fiel ein Fokusblock weg, landeten zwei lange Fokusblöcke am Freitag,
   während der Mittwoch (mit bestehendem Platz) leer wurde. Jetzt lieber ein kürzerer Block an einem Tag ohne Block
   dieses Ziels als ein zweiter am selben Tag.
3. **Rest unter dem Mindestblock / Überplanen.** Passte in eine Lücke nur fast der Wunschblock, blieb ein kleiner Rest
   (z. B. 15 min), der auf einen ganzen Mindestblock aufgerundet wurde (45 min zu viel geplant) oder ganz verloren ging.
   Jetzt wird der Block so gekürzt, dass der Rest ein ganzer Mindestblock bleibt, bzw. ein Rest an einen gerade gelegten
   Block angehängt, wenn direkt danach Platz ist.
4. **Bevorzugter Ort halb genutzt, Hinweis falsch.** Fokuszeit 10 h, Bibliothek 3 × 5 h: Der Planer legte 3 × 2,5 h in
   die Bibliothek und 2 Blöcke woanders – mit dem Hinweis „weil die Zeitfenster dort voll sind“, obwohl dort noch 7,5 h
   frei waren. Jetzt 3 × 3 h (längster Block) in der Bibliothek, nur 1 h woanders; der Hinweis sagt ehrlich „in den
   Zeitfenstern dort ist je Tag schon ein Block eingeplant“, wenn sie nicht voll sind.
5. **Verpasst, Ersatz, verpasst, Ersatz …** Bei offener App bekam ein nie abgehakter Block sofort einen Ersatz, der
   wieder verfiel – den ganzen Tag lang (6× „Meditieren verpasst“ an einem Tag, jedes Mal eine Push-Mitteilung).
   Jetzt: ein Ersatz am selben Tag; ist auch der verpasst, geht es erst an den Folgetagen weiter (tägliche Routinen:
   heute nicht mehr, ohne Warnung „passt nicht mehr“).

## Verpasstes: drei Einstellungen (`settings.missedMode`)

Wer nie etwas abhakt, je Szenario die ganze Woche durchlebt (`realism.test.ts`, „Verpasstes“):

- **Nachholen** (Standard, fehlt das Feld): genau wie vorher (gleiche Blöcke zu jedem Zeitpunkt). Berufstätige: am
  Sonntag zwei Lese-Blöcke, dazu Warnungen „passen diese Woche nicht mehr“.
- **Sanft nachholen:** nie mehr Blöcke eines Ziels an einem Tag als ohne Nachholen, kein Stau am Sonntag (höchstens ein
  längster Block je Ziel), Plan stabil (nichts bewegt sich ohne Anlass, erneutes Planen ändert nichts). Statt Warnungen
  zum Verpassten eine Zeile je Ziel („„Fokuszeit“: 4 h 45 min diese Woche losgelassen (verpasst).“); was auch ohne das
  Verpasste nicht passt (überfüllte Woche), wird weiter gewarnt.
- **Verfällt:** kein einziger Ersatzblock – am Ende der Woche liegen genau die Blöcke des ersten Plans, alle verpasst;
  keine Warnungen dazu, nur „Verpasst: … – verfällt, wird nicht nachgeholt.“

Umsetzung (`planCore`): Der Planer plant mit einem verringerten Wochenbedarf; Fortschritt und Statistik zählen
Verpasstes weiter als nicht erledigt. Bei „Sanft nachholen“ ist der Bedarf ab jetzt min(offen, max(Grundbedarf ohne
das Verpasste, Platz für je einen Block an den restlichen Tagen ohne Block des Ziels)); der Platz hängt nur von Terminen,
behaltenen Blöcken und dem Tag ab (nicht von der Uhrzeit), und das Nachholen ist „nach Kräften“ – was am Ende doch
nicht passt, löst kein Umräumen aus und wird als losgelassen gemeldet.

## Offene Ermessensfragen (nicht geändert)

- **Alles fängt früh an.** Ziele ohne Tageszeit nehmen die früheste freie Zeit ab Planungsbeginn (7:00) – auch am
  Wochenende (z. B. Nebenprojekt Sa 7:30). Abhilfe heute: „Planungsfenster“ oder Tageszeit/früheste Uhrzeit setzen.
  Eine weichere „menschliche“ Startzeit wäre eine neue Regel.
- **Fokuszeit kommt zuletzt.** Sie füllt, was übrig bleibt: bei Berufstätigen oft spät abends (Mi nach dem Chor
  20:45–22:00); in der überfüllten Woche bekommt sie gar nichts (mit Warnung). Gewollt („Ziele zuerst“), aber
  diskussionswürdig.
- **Zwei Blöcke desselben Ziels direkt hintereinander** (15 min Puffer), wenn ein Tag zwei braucht (überfüllte Woche,
  Nebenprojekt Sa 7:30–9:30 und 9:45–11:30). „Längster Block“ gilt je Block; eine Mindestpause zwischen zwei Blöcken
  desselben Ziels gibt es nicht.
- **Zeitfenster ziehen auch Ziele ohne Ortswunsch an** (Vokabeln Sa 11:45 im Gym-Fenster). So beschrieben („innerhalb
  eines Tages zuerst in Zeitfenster“), bei einem Gym aber merkwürdig; Abhilfe: Ort ausschließen.
- **Nachholen drängt sich am Wochenende** (wer nichts abhakt, hat am Sonntag 3 h Lesen am Stück). Ohne „Blöcke pro Tag“
  ist das die Folge des Wochenziels. → Inzwischen wählbar: Einstellungen → Planung → **„Verpasstes“** (siehe unten).
- **Überfüllte Woche, nichts abgehakt:** Findet Neuplanen von Grund auf mehr Platz, räumt der Planer um („lieber mehr
  vom Ziel als stabil“, so dokumentiert). Das kann bei jedem verfallenen Block passieren.
- **Tägliche Routinen im Maß „fehlt“** zählen einen Tag nur, solange er noch freie Zeit hat – ein voller Tag „fehlt“
  nicht. Nebensache für die Wahl zwischen Varianten.
- Anzeige: Bei vergangenen Fokusblöcken überlagert der Titel der Fokus-Einheit („Website: Angebot schreiben“) den
  Blocktitel „Fokuszeit“ (Desktop, Wochenansicht) – optisch unruhig, kein Planungsfehler.
