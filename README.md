# AllPlan

Ein flexibler Wochenplaner mit persönlichem Assistenten. Statt starrer Termine legst du fest,
**was** du pro Woche schaffen willst – AllPlan verteilt es automatisch in deine freie Zeit.

## Funktionen
- **Feste Termine** (einmalig oder wöchentlich) – z. B. Arbeit, Arzt.
- **Wochenziele** – „3× Sport à 60 min, abends“ oder „3 h Projekt in 90‑min‑Blöcken“.
- **Aufgaben** mit Aufwand, Deadline und Priorität – werden vor der Deadline eingeplant.
- **Automatische Planung** ohne Überschneidungen, mit Puffer und Tageslimit; Sitzungen werden über die Woche verteilt.
- **Assistent**: Tagesagenda, Fortschritt der Wochenziele, Warnungen bei Überschneidungen,
  gefährdeten Deadlines und verpassten Blöcken. Verpasstes wird automatisch neu eingeplant.
- Blöcke **abhaken**, **verschieben** (Assistent sucht neuen Platz) oder **fixieren**.
- **Erinnerungen** im Browser (solange der Tab offen ist).
- Daten liegen lokal im Browser; Backup per JSON-Export/-Import.

## Entwicklung
```bash
npm install
npm run dev      # lokaler Server
npm test         # Tests der Planungslogik
npm run build    # Produktions-Build nach dist/
```

Kernlogik: `src/scheduler.ts` (Planung + Analyse), UI: `src/App.tsx`, `src/WeekView.tsx`, `src/Panels.tsx`.

## Online-Version
Jeder Push auf den Standard-Branch baut und veröffentlicht die App automatisch über GitHub Pages
(`.github/workflows/pages.yml`): https://enn0k0.github.io/AllPlan/
