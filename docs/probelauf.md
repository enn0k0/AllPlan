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
- **Bevorzugter Ort, gleichmäßig über alle Fenster:** Ziele mit bevorzugtem Ort bekommen je Fenster-Tag höchstens
  ihren Wochenanteil (Ziel ÷ Fenster-Tage der Woche, auf 15 min aufgerundet, mind. 60 min). Fällt ein Fenster aus
  (verpasst, Urlaub, voll), nehmen die übrigen Fenster dessen Anteil nur bis 2 h je Fenster mit auf
  (`WINDOW_SPREAD_MAX`), der Rest kommt gleichmäßig auf andere Tage. Beispiel Probelauf ohne erledigten Montag:
  Mittwoch höchstens 2 h an der Uni (der bisherige 1-h-45-Block bleibt) und der Rest an einem anderen Tag statt
  3,5 h am Stück; mit zwei übrigen Fenstern (Mi/Fr) je 2 h an der Uni.
- **Planung bleibt stabil:** Neuplanen räumt nicht mehr alles neu ein. Ziele/Aufgaben, deren Blöcke noch gültig
  sind und genau den Bedarf decken, bleiben liegen; kollidiert ein Block (Termin, Apple-Termin, darüber gezogener
  Block, Urlaub), wird nur dieser verlegt. Neu verteilt wird ein Eintrag, wenn sich sein Bedarf ändert (Block
  gekürzt, verlängert, von Hand hinzugefügt, entfernt/„Verschieben“, verpasst, Ziel geändert) oder die Verteilung
  nicht mehr passt (z. B. zwei Blöcke an einem Tag nach dem Ziehen, Tageszeit/Ort geändert). Der bearbeitete Block
  bleibt fixiert, wie der Nutzer ihn gesetzt hat. **Heute bleibt stabil:** Liegt heute schon ein Block des Ziels
  (geplant, fixiert oder erledigt), bleibt der heutige Tag unverändert und verteilt wird ab morgen; ohne Block heute
  darf heute einer dazukommen. Passt dadurch etwas nicht mehr, was ein Neuplanen von Grund auf unterbrächte (z. B.
  eine dringende Aufgabe), plant der Planer wie früher von Grund auf (`planWeek` in `src/scheduler.ts`).
- **Überschneidungen:** Ungefixte Blöcke unter einem gezogenen Block, einem neuen Apple-Termin (nach dem Abgleich)
  oder einem festen Termin werden automatisch verlegt; der Assistent zeigt dazu „Block „Sport“ verschoben (Do 17:45 →
  Fr 18:00), weil dort jetzt der Apple-Termin „Kino“ liegt.“ (bzw. eine Warnung, wenn er nicht mehr in die Woche
  passt; `src/relocate.ts`). Fixierte/erledigte Blöcke bleiben; liegen zwei davon übereinander, warnt der Assistent.
- **iPhone:** Der Griff zum Ändern der Länge nahm bei 30-min-Blöcken ~60 % der Höhe ein – Ziehen änderte meist die
  Länge statt den Block zu verschieben. Er ist jetzt höchstens 35 % der Eintragshöhe.

- **Ziel-Einstellungen sofort neu verteilen:** Ändern sich Einstellungen eines Ziels, die die Verteilung bestimmen
  (bevorzugte Wochentage, Tage, Tageszeit, früheste/späteste Uhrzeit, Orte, Mindest-/Höchstblock, Blöcke pro Tag,
  Abstand, Umfang), verteilt der Planer genau dieses Ziel sofort neu – auch wenn die bisherigen Blöcke noch alle Regeln
  erfüllen (vorher blieb z. B. eine geänderte Vorliebe für Wochentage ohne Wirkung). Andere Ziele bleiben liegen,
  „heute bleibt“ gilt weiter. Umsetzung: Fingerabdruck der Einstellungen (`goalSig` in `src/scheduler.ts`) an jedem
  geplanten Zielblock; Titel, Farbe, Notizen zählen nicht (`src/goalsig.test.ts`).
- **Rückgängig auch für Projekte:** Strg/Cmd+Z bzw. der Rückgängig-Knopf machen auch Änderungen an Projekten und
  Aufgaben rückgängig (anlegen, ändern, verschieben, löschen – auch ganze Projekte samt Aufgaben –, Erledigt, die beim
  Verlängern eines Blocks erhöhte Schätzung zusammen mit dem Verlängern). Planer und Projekte teilen einen Verlauf
  (`src/undo.ts`); Projekte werden über inverse Änderungen zurückgesetzt, die wie normale Änderungen zum Server gehen.
  Gelöschtes kommt mit derselben ID zurück (`restore` im Batch, siehe server/CLIENT_CONTRACT.md), damit Blöcke und
  Zuordnungen erhalten bleiben (`src/undo.test.ts`, `src/projects/store.test.ts`, `server/test/projects.test.ts`).
- **Anzeige aller Eintragsarten** (Testmatrix `src/display.test.tsx`, Woche der Zeitumstellung 23.–29.3.2026 in
  Europe/Berlin; Server `server/test/ics.test.ts`, `generate.test.ts`):
  - Monatsansicht wie Apple: mehrtägige Einträge (eigene mit Uhrzeit oder ganztägig, Apple-Termine) als ein
    durchgehender Balken je Wochenzeile, über Wochen- und Monatsgrenzen fortgesetzt; eintägige füllen die übrigen
    Zeilen, der Rest als „+n“ (zählt auch nicht gezeigte Balken). Vorher stand ein mehrtägiger Termin an jedem Tag als
    eigener Eintrag (bei vier Tagen viermal).
  - Mehrtägige Apple-Termine (vom Server je Tag zerlegt) werden wieder zusammengesetzt: verbundene Abschnitte in der
    Ganztagszeile und im Raster (mit „…“ an Folgetagen und dem ganzen Zeitraum im Tooltip); das Popup zeigt den ganzen
    Zeitraum statt „00:00–24:00“ des angetippten Tags, „In Apple Kalender öffnen“ springt zum Beginn.
  - Briefing im Assistenten: ganztägige Termine (eigene und Apple) stehen oben mit „ganztägig“; Apple-Termine fehlen
    an Urlaubstagen nicht mehr; Fortsetzungen mehrtägiger Termine zeigen „bis 10:00“ statt „00:00“. „Termine“ zählt
    alle Termine des Tages.
  - Assistent: Überschneidungen mit mehrtägigen Terminen (eigene oder Apple) und „Termin liegt im Urlaub“ werden
    einmal gemeldet statt an jedem gemeinsamen Tag.
  - Geprüft ohne Befund: Serien (auch ganztägig) inkl. Urlaub, Zeitfenster (auch mehrtägig über Mitternacht),
    Tagesränder (0:00, 24:00, Länge 0), Tag/Woche/Handy quer, Jahr und Wochenleiste, Datumsrechnung und
    calshow-Link über die Zeitumstellung; Server: Zerlegen über die Umstellung nach Wanduhr, Schreiben nach Apple
    (TZID bzw. UTC) am Umstellungstag.

## Offen / bewusst so belassen

- Bevorzugter Ort: Die Grenze, bis zu der übrige Fenster einen Ausfall auffangen (2 h je Fenster bzw. der
  Wochenanteil, wenn er größer ist), ist eine feste Annahme; wer längere Blöcke an der Uni will, setzt keinen
  „längsten Block“ und hat bei großen Zielen ohnehin den größeren Wochenanteil. Nicht einstellbar.
- Ein verpasster Block verteilt das ganze Ziel neu (außer heute), nicht nur den verpassten Teil.
- Ziel-Einstellungen werden über einen Fingerabdruck an den Blöcken erkannt (`Block.sig`). Blöcke, die vor dieser
  Änderung geplant wurden, haben keinen: Die erste Einstellungsänderung nach dem Update wirkt deshalb wie früher (nur
  über Regelverstöße der Blöcke); danach sofort. Globale Einstellungen (freie Tage, Tagesbeginn/-ende, Puffer) zählen
  nicht zum Fingerabdruck – sie wirken wie bisher über die Regeln der Blöcke.
- Rückgängig gibt es nur rückwärts (kein Wiederholen/Redo, wie bisher im Planer). Ein Rückgängig bei Projekten ist
  eine normale Änderung „jetzt“: Hat ein anderes Gerät bzw. Claude dasselbe Feld inzwischen geändert, gewinnt das
  Rückgängig (jüngerer Zeitpunkt). Schnelle Folgeänderungen desselben Felds (Tippen in der Schätzung) sind ein Schritt.
- Monatsansicht: Einträge im Monat lassen Klicks durch (Tippen öffnet den Tag, auch auf einem Balken); einzelne
  Einträge öffnen dort nicht direkt ihr Popup (wie bisher). Mehrtägige Termine mit Uhrzeit stehen in Woche/Tag weiter
  als verbundene Abschnitte im Raster (nicht als Banner in der Ganztagszeile).
- Weil der Plan jetzt vom bisherigen Plan abhängt, können zwei Geräte bis zum nächsten Abgleich kurz verschiedene
  Pläne zeigen (z. B. Mac plant eine neue Projektaufgabe, bevor der Stand vom iPhone da ist); nach dem Abgleich
  kommen beide zum selben Plan (Probelauf „iPhone und Mac planen identisch“).
- Der Hinweis „Block … verschoben“ steht 30 min im Assistenten und nur auf dem Gerät, auf dem das Verlegen bemerkt
  wurde (er wird nicht synchronisiert); es gibt keinen eigenen Toast.
- Sonntagabend zeigt der Assistent für die ablaufende Woche viele Warnungen („passen nicht mehr“) – korrekt, aber
  laut; denkbar wäre, sie ab dem letzten Planungstag als Wochenbilanz zusammenzufassen.
- Ein in die Vergangenheit gezogener Block wird „verpasst“, nicht „erledigt“ – wer nachträglich eintragen will, muss
  „✓ Erledigt“ im Popup wählen.
- Überfällige Aufgaben werden ab sofort eingeplant, auch in die Folgewoche; der Assistent meldet sie zusätzlich als
  Fehler. Eine Rückfrage „Deadline verschieben?“ gibt es nicht.
- Push und Erinnerungen-Kurzbefehl sind nur als Schnittstelle geprüft (ohne echtes Gerät).
- **Aufgaben im Ziel** (Projektaufgabe → Wochenziel) sind noch nicht Teil des Probelaufs, nur der Unit-Tests
  (`src/projects/goaltasks.test.ts`, `earlydone.test.ts`, `src/goalgroup.test.ts`) und eines E2E-Schritts („Projekte im
  Ziel“: Block im Block, früher erledigt, inneren Block verlängern). Bewusst so: Ob eine Aufgabe bis zur Fälligkeit in spätere Wochen passt, schätzt
  der Planer aus dem Wochenziel (gleichmäßig auf die erlaubten Tage verteilt), nicht aus einem echten Plan; Ziele mit
  Einheiten („3×“, täglich) werden nicht geteilt (ein Block = eine Aufgabe, damit die Einheiten stimmen); mehrere
  Aufgaben ohne Schätzung bekommen die übrige Zielzeit nacheinander (die erste nimmt alles, bis sie erledigt ist).
- **Früher erledigt** teilt einen laufenden Zielblock bei „jetzt“ des Geräts, das die Erledigung zuerst sieht (es gibt
  keinen Erledigt-Zeitpunkt der Aufgabe). Ein Gerät, das lange offline war, setzt den Schnitt also später; der Rest
  hat eine feste id (`<id>-n`), so führen zwei Geräte ihre Stände ohne Doppel zusammen (Zeiten: Server gewinnt).
- **Block im Block:** Ein über den Zielblock hinaus verlängerter innerer Block vergrößert den Zielblock (statt den
  Überlauf in den nächsten Zielblock zu schieben) – sichtbar und vorhersehbar; die Woche gleicht der Planer an
  anderen, nicht fixierten Blöcken aus (ein Rest unter dem Mindestblock wird wie immer aufgerundet). Kürzer ziehen
  lässt die Zielzeit stehen; der Planer gibt sie der ersten offenen Aufgabe (nach Schätzung ggf. derselben). Nach
  einer Handänderung sind alle Teile des Zielblocks fixiert; Beschriftungen freier Zeit vergibt der Planer weiter.
  Ziehen per Touch (Gedrückthalten) nutzt dieselbe Gestensteuerung wie andere Blöcke, ist aber nicht automatisiert
  geprüft (E2E zieht mit der Maus).
