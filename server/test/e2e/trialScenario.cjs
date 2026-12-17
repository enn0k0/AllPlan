/**
 * Probelauf: eine typische Woche als Planer-Dokument (Data, siehe src/types.ts), relativ zum Montag `ws`.
 * Wird von trial.cjs in die App geladen (und von src/trial.test.ts direkt mit dem Planer geprüft).
 * Keine personenbezogenen Daten – alles erfunden.
 */
const addDays = (s, n) => { const d = new Date(`${s}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const h = (hh, mm = 0) => hh * 60 + mm;
const ALL = [0, 1, 2, 3, 4, 5, 6];

function buildScenario(ws) {
  const day = i => addDays(ws, i); // 0 = Mo … 6 = So
  return {
    // Datenversion 3 (vor der Fokuszeit): die App migriert beim Laden – Aufgaben ohne feste Blöcke, Fokuszeit angelegt
    version: 3,
    settings: { dayStart: h(7), dayEnd: h(22), buffer: 15, maxPerDay: 300, defaultAlarms: [10], freeDays: [], highlightApple: false },
    places: [
      { id: 'pl-uni', name: 'Uni', color: '#2f7de1', address: 'Campus 1' },
      { id: 'pl-cowork', name: 'Coworking', color: '#e0663a' },
    ],
    events: [
      // Wöchentliche Serien
      { id: 'ev-arbeit', title: 'Arbeit', start: h(9), end: h(13), weekdays: [0, 1, 2, 3, 4] },
      { id: 'ev-chor', title: 'Chor', start: h(19), end: h(20, 30), weekdays: [0], travelBefore: 15, travelAfter: 15 },
      // Einmalige Termine: Zahnarzt mit Fahrtzeit; Elternabend und Teamessen überschneiden sich absichtlich (Di)
      { id: 'ev-zahnarzt', title: 'Zahnarzt', start: h(16), end: h(17), date: day(3), travelBefore: 20, travelAfter: 20 },
      { id: 'ev-eltern', title: 'Elternabend', start: h(18), end: h(19, 30), date: day(1) },
      { id: 'ev-teamessen', title: 'Teamessen', start: h(19), end: h(21), date: day(1) },
      // Zeitfenster an Orten: Serie (Uni Mo/Mi/Fr 14–18) und spontan (Coworking Do 14–16)
      { id: 'win-uni', kind: 'window', placeId: 'pl-uni', title: 'Uni', start: h(14), end: h(18), weekdays: [0, 2, 4] },
      { id: 'win-cowork', kind: 'window', placeId: 'pl-cowork', title: 'Coworking', start: h(13, 30), end: h(15, 30), date: day(3) },
    ],
    goals: [
      // Stunden-Ziel mit Mindestblock 30 min, bevorzugt an der Uni
      { id: 'g-thesis', title: 'Thesis', kind: 'hours', target: 4, sessionMinutes: 30, window: 'any', days: ALL, color: '#2f7de1', preferredPlaces: ['pl-uni'] },
      { id: 'g-sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: ALL, color: '#e0663a', noConsecutive: true },
      { id: 'g-lesen', title: 'Lesen', kind: 'sessions', target: 3, sessionMinutes: 30, window: 'evening', days: ALL, color: '#2a9d6f' },
      { id: 'g-medit', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: ALL, color: '#9b5de5' },
      // Nie an der Uni (ausgeschlossen gilt nur innerhalb der Uni-Fenster)
      { id: 'g-spanisch', title: 'Spanisch', kind: 'hours', target: 2, sessionMinutes: 30, window: 'any', days: ALL, color: '#f4a261', excludedPlaces: ['pl-uni'] },
    ],
    tasks: [
      { id: 't-steuer', title: 'Steuererklärung', minutes: 180, deadline: day(3), priority: 1, done: false },
      { id: 't-bewerbung', title: 'Bewerbung schreiben', minutes: 90, deadline: day(8), priority: 2, done: false },
      { id: 't-einkauf', title: 'Einkaufen', minutes: 45, priority: 3, done: false },
    ],
    // Urlaub am Freitag (wöchentliche Termine entfallen)
    absences: [{ id: 'abs-fr', title: 'Urlaub', from: day(4), to: day(4) }],
    blocks: [], history: [], external: [],
  };
}

module.exports = { buildScenario, addDays, h };
