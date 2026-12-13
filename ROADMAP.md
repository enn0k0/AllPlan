# AllPlan – Roadmap

Legende: ✅ fertig · 🚧 in Arbeit · ⬜ geplant

## Phase 0 – Grundversion ✅
- ✅ Wochenkalender mit festen Terminen (einmalig / wöchentlich)
- ✅ Wochenziele (Anzahl oder Stunden pro Woche, Tageszeit, erlaubte Tage)
- ✅ Aufgaben mit Aufwand, Deadline, Priorität
- ✅ Automatische, konfliktfreie Planung mit Puffer und Tageslimit
- ✅ Assistent: Tagesagenda, Fortschritt, Hinweise; verpasste Blöcke werden neu eingeplant
- ✅ Blöcke abhaken / verschieben / fixieren, Erinnerungen bei offenem Tab
- ✅ Lokale Speicherung, Backup per Export/Import
- ✅ Online über GitHub Pages (`https://<dein-name>.github.io/<repo>/`, Einrichtung siehe README)

## Phase 1 – Planung & Bedienung (ohne Server) ✅
**Bedienung**
- ✅ Blöcke und Termine per Maus/Finger ziehen und in der Länge ändern
- ✅ Klick in freie Stelle → Termin, Aufgabe oder Ziel-Einheit anlegen
- ✅ Tagesansicht fürs Handy (Umschalter Woche/Tag)
- ✅ Schnelleingabe in normaler Sprache („Zahnarzt Do 14 Uhr 1h“, „Sport 3x pro Woche abends“)
- ✅ Rückgängig (Knopf + Strg/Cmd+Z)
- ✅ Kopfzeile mit Symbolen (Neu, Verwalten, Einstellungen), Verwaltung und Einstellungen als Sheets
- ✅ Eintrags-Popup beim Antippen (Uhrzeit per Drehrad), Anlegen per Ziehen mit Länge, „Heute“ springt zur aktuellen Stunde
- ✅ Einheitlicher Stil für alle Einträge mit Typ-Symbolen; Einstellung „Apple-Termine hervorheben“

**Schlauerer Assistent**
- ✅ Regeln pro Ziel: nie zwei Tage hintereinander, frühestens/spätestens, Lieblingstage, max. pro Tag
- ✅ Tägliche Routinen (z. B. 10 min Meditieren)
- ✅ Fahrtzeiten vor/nach Terminen
- ✅ Verpasstes in die nächste Woche übertragen
- ✅ Freie Tage (an denen nichts automatisch geplant wird)
- ✅ Wochenrückblick mit Serien und Vorschlägen zur Zielanpassung
- ✅ Tagesbriefing am Morgen

## Phase 1b – Alltagstauglichkeit ✅
- ✅ Aufgaben über mehrere Tage verteilen (Blocklänge, Tageszeit, „am Stück“ optional), möglichst vor dem Deadline-Tag
- ✅ Ausnahmen bei Serien: einzelnes Vorkommen absagen oder verschieben
- ✅ Urlaub/Abwesenheit: keine automatische Planung, wöchentliche Termine entfallen, Ziele anteilig gekürzt
- ✅ Handy: kein Zoomen, Wischen zwischen Tagen
- ✅ Ansichten Tag/Woche/Monat/Jahr; Wochenleiste über der Tagesansicht; Handy quer zeigt die Woche; ganzer Tag (0–24 Uhr) scrollbar, Start beim Tagesbeginn

## Phase 2 – Server, Sync & Apple Kalender 🚧
Geplante Technik: Cloudflare Workers + D1 (für eine Person voraussichtlich kostenlos).
- ✅ Login und Abgleich zwischen iPhone und Mac (Server läuft auf Cloudflare)
- 🚧 Apple Kalender in beide Richtungen (fertig, gegen Nachbau getestet – eingerichtet, erster Abgleich mit echter iCloud steht aus) über iCloud-CalDAV (app-spezifisches Passwort, verschlüsselt gespeichert)
  - feste Termine aus Apple Kalender lesen
  - geplante Blöcke in eigenen Kalender „AllPlan“ schreiben
  - Verschiebungen in Apple Kalender übernehmen
- ✅ Apple-Kalender je Ziel, Aufgabe und festem Termin („Variante A“): Blöcke und Termine landen im gewählten
  iCloud-Kalender (Standard „AllPlan“, Ausweichen bei fehlenden Rechten), ziehen bei Änderung um und erscheinen in
  AllPlan in dessen Farbe; feste Termine werden nach Apple geschrieben (nur AllPlan → Apple); AllPlan ändert nur
  eigene Termine
- 🚧 Push-Mitteilungen auch bei geschlossener App (Web Push, fertig und gegen einen nachgebauten Push-Dienst getestet –
  Test mit echten Geräten/VAPID-Secrets steht aus): Erinnerungen, verpasste Blöcke, Morgen-Briefing, Wochenbilanz,
  Ruhezeit, Geräteliste; Kanal „Erinnerungen über: Push / Apple-Kalender / beides“
- ✅ Installierbare App (PWA): Home-Bildschirm, offline, Update-Hinweis

## Phase 2b – Projekte ✅
- ✅ Server: Projekte und Aufgaben als einzelne Zeilen mit Delta-Abgleich und feldweisem Zusammenführen, API-Tokens,
  MCP-Server für Claude (inkl. OAuth für claude.ai), Abgleich mit Apple Erinnerungen per Kurzbefehl
- ✅ App: Bereich „Projekte“ mit Board (Ziehen, am iPhone lange drücken), Liste (Filter/Sortierung/Gruppen) und
  Galerie; Detailansicht mit Markdown-Notizen, Checkliste, Unteraufgaben, Orten und Verlauf; offline (IndexedDB)
- ✅ Projektaufgaben mit Dauer werden automatisch eingeplant („Projekt: Aufgabe“, Projektfarbe), Fortschritt aus
  erledigten Blöcken, Vorschlag „Erledigt“, Wochenziel je Projekt (Anzeige)
- ✅ Einstellungen → „Zugriffs-Tokens“; Projekte im Backup
- ⬜ Wochenziel eines Projekts als echtes Stunden-Ziel im Planer (heute nur Anzeige; die Aufgaben selbst werden eingeplant)
- ⬜ Rückgängig für Projektänderungen (Protokoll ist da: `GET /api/projects/log`)

## Phase 3 – Erweiterungen ⬜
Werden als eigene Dokumente auf dem Server gespeichert (getrennt vom Planer: keine Sync-Konflikte, Finanzen separat schützbar).
- ⬜ Belohnungssystem: Regeln wie „10 h Projekt → Film“, Punktestand, Belohnung einlösen und einplanen (Basis: dauerhafter Verlauf erledigter Stunden)
- ⬜ Finanzplaner: Budget, Ausgaben, Sparziele
- ⬜ Navigation zwischen den Bereichen (Planer, Belohnungen, Finanzen)

## Offene Fragen
- Soll Apple Kalender die Hauptquelle für feste Termine sein?
- Feste Regeln für den Assistenten (z. B. „nach 21 Uhr nichts Anstrengendes“, „Sonntag frei“)?
