# Probelauf: eine typische Woche

Wiederholbar mit `cd server && npm run trial` (Skript `server/test/e2e/trial.cjs`, Szenario
`server/test/e2e/trialScenario.cjs`). Läuft wie der e2e-Test gegen Worker, D1 und nachgebautes iCloud, im Browser
als iPhone 15 (393×852, Touch) und Mac (1440×900). Die Uhr im Browser ist festgelegt (Montag 07:00 → Montag 15:00
→ Mittwoch 10:30 → Sonntag 21:00 der Woche mit dem nächsten Mittwoch), dadurch ist der Ablauf an jedem Wochentag
gleich. Ergebnis: `server/trial-out/report.txt` und Screenshots (nicht eingecheckt). Stand: 51/51 Prüfungen ok.

**Szenario** (erfunden): Arbeit Mo–Fr 9–13 und Chor Mo (Serien, Chor mit Fahrtzeit), Zahnarzt Do mit Fahrtzeit,
Elternabend und Teamessen am Di (überschneiden sich absichtlich), Physio per Schnelleingabe, Urlaub am Freitag,
Orte „Uni“ (Zeitfenster-Serie Mo/Mi/Fr 14–18) und „Coworking“ (spontanes Fenster Do). Ziele: Thesis 4 h/Woche
(Mindestblock 30 min, bevorzugt Uni), Spanisch 2 h (Uni ausgeschlossen), Sport 3× abends (nie zwei Tage
hintereinander), Lesen 3×, Meditieren täglich. Aufgaben mit Deadlines, ein Projekt „Umzug“ mit geschätzten
Aufgaben (App-API und per MCP `create_task`), ein Apple-Termin aus „Privat“, ein mehrtägiger Termin Sa–So.

## Was gut funktioniert

- Keine automatisch geplanten Blöcke über festen Terminen (inkl. Fahrtzeit und Puffer), Apple-Terminen oder
  anderen Blöcken – auch nach jedem Umplanen, nach dem Zeitsprung und mit Projektblöcken.
- Urlaubstag bleibt frei, Serien entfallen dort; Wochenziele werden anteilig gekürzt (4 h × 6/7 → 3,5 h).
- Zeitfenster: Ziele mit bevorzugtem Ort landen zuerst in dessen Fenstern, danach Einträge ohne Ort; ausgeschlossene
  Orte werden nie belegt; Fenster werden nur so weit gefüllt wie nötig.
- Aufgaben und Projektaufgaben liegen vor ihrer Deadline bzw. Fälligkeit; Aufgaben ohne Schätzung und importierte
  Erinnerungen ohne Dauer werden nicht eingeplant. Eine per MCP angelegte Aufgabe mit Schätzung erscheint nach dem
  Abgleich im Kalender; „Erledigt“ am Block zeigt sich als Fortschritt der Projektaufgabe.
- Überschneidung zweier fester Termine (auch mit dem mehrtägigen Termin) meldet der Assistent als Fehler; ein auf
  einen Termin gezogener Block bleibt fixiert dort (Nutzerentscheidung) mit Warnung, „Lösen“ plant ihn heraus.
- Neuer Apple-Termin über einem Block: Block weicht beim nächsten Abgleich aus; die Änderung (inkl. Notiz aus dem
  Popup) landet in Apple Kalender. iPhone und Mac kommen zum identischen Plan.
- Vergangenheit: nicht erledigte Blöcke werden „verpasst“ und – soweit Platz ist – ab jetzt neu eingeplant; ein in die
  Vergangenheit gezogener Block wird verpasst (mit Ersatz), zurückgezogen wieder geplant, ohne Doppel.

## Was verbessert wurde

- **Wochenende:** Ab Samstag plant die App die nächste Woche mit (`planWeeks` in `src/scheduler.ts`). Vorher stand
  sonntags kein Plan für Montag (kein Apple-Termin, keine Erinnerung, Briefing leer) – und der e2e-Test scheiterte
  sonntags. Der e2e-Test ist jetzt vom Wochentag unabhängig.
- **Doppelte Blöcke nach gleichzeitigem Planen auf zwei Geräten:** Ein Ersatzblock, der „jetzt“ beginnt, galt nach dem
  Zusammenführen auf beiden Geräten als begonnen und blieb doppelt stehen. Gleiche, nicht fixierte Blöcke werden jetzt
  zusammengelegt (es bleibt die kleinste id).
- **Stunden-Ziele:** kein kurzer Rest-Block mehr (1,5 h → ein Block à 90 statt 60 + 30; gleich lange Blöcke); ein
  Rest unter dem Mindestblock wird auf den Mindestblock aufgerundet (vorher z. B. ein 15-min-Block trotz Mindestblock
  30). Wird ein Block im bevorzugten Zeitfenster gekürzt, kommt der Rest nicht direkt dahinter, sondern auf andere Tage.
- **Assistent:** verpasste Blöcke als eine Zeile je Ziel/Aufgabe mit tatsächlichem Ergebnis („neu eingeplant“,
  „nicht mehr alles passt in diese Woche“, „tägliche Routine, vergangene Tage werden nicht nachgeholt“) statt einer
  Zeile je Block mit „wird, wenn möglich, neu eingeplant“. Tägliche Routinen warnen nicht mehr wegen vergangener Tage.
- **iPhone:** Der Griff zum Ändern der Länge nahm bei 30-min-Blöcken ~60 % der Höhe ein – Ziehen änderte meist die
  Länge statt den Block zu verschieben. Er ist jetzt höchstens 35 % der Eintragshöhe.

## Offen / bewusst so belassen

- Bevorzugter Ort hat Vorrang vor gleichmäßiger Verteilung: Nach einem verpassten Uni-Tag landet der ganze Rest der
  Thesis im nächsten Uni-Fenster (z. B. 3,5 h am Stück), solange das Fenster reicht. Ggf. „längster Block“ setzen.
- Sonntagabend zeigt der Assistent für die ablaufende Woche viele Warnungen („passen nicht mehr“) – korrekt, aber
  laut; denkbar wäre, sie ab dem letzten Planungstag als Wochenbilanz zusammenzufassen.
- Ein in die Vergangenheit gezogener Block wird „verpasst“, nicht „erledigt“ – wer nachträglich eintragen will, muss
  „✓ Erledigt“ im Popup wählen.
- Überfällige Aufgaben werden ab sofort eingeplant, auch in die Folgewoche; der Assistent meldet sie zusätzlich als
  Fehler. Eine Rückfrage „Deadline verschieben?“ gibt es nicht.
- Push und Erinnerungen-Kurzbefehl sind nur als Schnittstelle geprüft (ohne echtes Gerät).
