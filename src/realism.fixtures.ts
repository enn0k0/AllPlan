/**
 * Realitätstest des Planers (siehe realism.test.ts und docs/realitaetstest.md): typische Wochen als Planer-Dokumente,
 * relativ zu einem Montag `ws`. Alles erfunden, keine personenbezogenen Daten.
 */
import { emptyData } from './store';
import { Block, Data, FixedEvent, Goal, ProjectTask } from './types';
import { addDays, fmtDay, minToHm, Now } from './time';
import { activeEvents, titleOf } from './scheduler';

export const h = (hh: number, mm = 0) => hh * 60 + mm;
const ALL = [0, 1, 2, 3, 4, 5, 6];
const WORKDAYS = [0, 1, 2, 3, 4];

export const goal = (p: Partial<Goal> & { id: string }): Goal =>
  ({ title: p.id, kind: 'hours', target: 3, sessionMinutes: 60, window: 'any', days: ALL, color: '#2f7de1', ...p });
/** Die gemeinsame Fokuszeit wie in der App angelegt (FOCUS_DEFAULTS: 60–180 min, Mo–Fr). */
export const focus = (target: number, p: Partial<Goal> = {}): Goal =>
  goal({ id: 'focus-time', title: 'Fokuszeit', target, sessionMinutes: 60, maxBlock: 180, days: WORKDAYS, color: '#1a9bb0', focusTime: true, ...p });
const ptask = (p: Partial<ProjectTask> & { id: string; title: string; projectId: string; project: string }): ProjectTask =>
  ({ minutes: 60, priority: 2, done: false, order: 0, ...p });

export interface Persona {
  key: string;
  title: string;
  build: (ws: string) => Data;
}

/** Berufstätige: Arbeit Mo–Fr 9–17 mit 30 min Weg, Sport, Lesen, Meditieren, 6 h Fokuszeit, Projekt mit Fristen. */
export const arbeit: Persona = {
  key: 'arbeit',
  title: 'Berufstätige, normale Woche',
  build: ws => ({
    ...emptyData(),
    events: [
      { id: 'ev-arbeit', title: 'Arbeit', start: h(9), end: h(17), weekdays: WORKDAYS, travelBefore: 30, travelAfter: 30 },
      { id: 'ev-chor', title: 'Chor', start: h(19), end: h(20, 30), weekdays: [2] },
    ],
    goals: [
      goal({ id: 'g-sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', noConsecutive: true, preferredDays: [1, 3, 5], color: '#e0663a' }),
      goal({ id: 'g-lesen', title: 'Lesen', kind: 'hours', target: 3, sessionMinutes: 30, maxBlock: 60, window: 'evening', color: '#2a9d6f' }),
      goal({ id: 'g-medit', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', color: '#9b5de5' }),
      focus(6),
    ],
    projectTasks: [
      ptask({ id: 'p-angebot', title: 'Angebot schreiben', projectId: 'pr-web', project: 'Website', minutes: 120, deadline: addDays(ws, 2), priority: 1, weekly: 180, order: 0 }),
      ptask({ id: 'p-texte', title: 'Texte', projectId: 'pr-web', project: 'Website', minutes: 180, deadline: addDays(ws, 9), weekly: 180, order: 1 }),
      ptask({ id: 'p-umzug', title: 'Kisten packen', projectId: 'pr-umzug', project: 'Umzug', minutes: 90, weekly: 120, order: 0 }),
    ],
    tasks: [{ id: 't-steuer', title: 'Steuer', minutes: 60, deadline: addDays(ws, 1), priority: 1, done: false }],
  }),
};

/** Überfüllte Woche: 10 h Arbeit plus Ziele, die zusammen nicht hineinpassen. */
export const ueberfuellt: Persona = {
  key: 'ueberfuellt',
  title: 'Überfüllte Woche',
  build: () => ({
    ...emptyData(),
    events: [{ id: 'ev-arbeit', title: 'Arbeit', start: h(8), end: h(18), weekdays: WORKDAYS, travelBefore: 30, travelAfter: 30 }],
    goals: [
      goal({ id: 'g-sport', title: 'Sport', kind: 'sessions', target: 5, sessionMinutes: 90, window: 'evening', noConsecutive: true, color: '#e0663a' }),
      goal({ id: 'g-lesen', title: 'Lesen', kind: 'hours', target: 6, sessionMinutes: 30, maxBlock: 60, window: 'evening', color: '#2a9d6f' }),
      goal({ id: 'g-neben', title: 'Nebenprojekt', kind: 'hours', target: 12, sessionMinutes: 60, maxBlock: 120, color: '#d4a017' }),
      goal({ id: 'g-medit', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 15, window: 'morning', color: '#9b5de5' }),
      focus(10),
    ],
  }),
};

/** Urlaub Mi–Do, ganztägiger Termin Mo, Wochenendtrip Sa 10:00 – So 18:00, Zahnarzt mit Fahrtzeit, Frist Fr. */
export const urlaub: Persona = {
  key: 'urlaub',
  title: 'Urlaub, Ganztägiges, Mehrtägiges, Frist',
  build: ws => {
    const d = arbeit.build(ws);
    const ev: FixedEvent[] = [
      { id: 'ev-geb', title: 'Geburtstag Oma', start: 0, end: 1440, date: ws, allDay: true },
      { id: 'ev-trip', title: 'Wochenendtrip', start: h(10), end: h(18), date: addDays(ws, 5), endDate: addDays(ws, 6) },
      { id: 'ev-zahn', title: 'Zahnarzt', start: h(18), end: h(19), date: addDays(ws, 1), travelBefore: 20, travelAfter: 20 },
    ];
    return {
      ...d,
      events: [...d.events, ...ev],
      absences: [{ id: 'abs', title: 'Urlaub', from: addDays(ws, 2), to: addDays(ws, 3) }],
      projectTasks: [],
      tasks: [
        { id: 't-bericht', title: 'Bericht', minutes: 240, deadline: addDays(ws, 4), priority: 1, done: false },
        { id: 't-keller', title: 'Keller aufräumen', minutes: 60, priority: 3, done: false },
      ],
    };
  },
};

/** Studium: Vorlesungen, Zeitfenster Gym (Sport nur dort) und Bibliothek (Fokuszeit bevorzugt dort). */
export const studium: Persona = {
  key: 'studium',
  title: 'Studium mit Orten und Zeitfenstern',
  build: ws => ({
    ...emptyData(),
    places: [{ id: 'pl-gym', name: 'Gym', color: '#e0663a' }, { id: 'pl-bib', name: 'Bibliothek', color: '#2f7de1' }],
    events: [
      { id: 'ev-vl', title: 'Vorlesung', start: h(10), end: h(12), weekdays: [0, 2, 4] },
      { id: 'ev-sem', title: 'Seminar', start: h(14), end: h(16), weekdays: [1, 3] },
      { id: 'win-gym', kind: 'window', placeId: 'pl-gym', title: 'Gym', start: h(18), end: h(20), weekdays: [0, 2, 4] },
      { id: 'win-gym-sa', kind: 'window', placeId: 'pl-gym', title: 'Gym', start: h(10), end: h(12), weekdays: [5] },
      { id: 'win-bib', kind: 'window', placeId: 'pl-bib', title: 'Bibliothek', start: h(13), end: h(18), weekdays: [0, 2, 4] },
    ],
    goals: [
      goal({ id: 'g-sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 90, preferredPlaces: ['pl-gym'], color: '#e0663a' }),
      goal({ id: 'g-lesen', title: 'Lesen', kind: 'hours', target: 3, sessionMinutes: 30, maxBlock: 60, window: 'evening', excludedPlaces: ['pl-gym'], color: '#2a9d6f' }),
      goal({ id: 'g-vok', title: 'Vokabeln', kind: 'daily', target: 7, sessionMinutes: 15, window: 'morning', color: '#9b5de5' }),
      focus(10, { preferredPlaces: ['pl-bib'] }),
    ],
    projectTasks: [
      ptask({ id: 'p-kap2', title: 'Kapitel 2', projectId: 'pr-ba', project: 'Bachelorarbeit', minutes: 300, deadline: addDays(ws, 11), weekly: 360, order: 1 }),
      ptask({ id: 'p-lit', title: 'Literatur', projectId: 'pr-ba', project: 'Bachelorarbeit', minutes: 120, weekly: 360, order: 0 }),
      ptask({ id: 'p-glied', title: 'Gliederung', projectId: 'pr-ha', project: 'Hausarbeit', minutes: 90, deadline: addDays(ws, 2), priority: 1, weekly: 120 }),
    ],
    tasks: [{ id: 't-kuend', title: 'Wohnung kündigen', minutes: 30, deadline: addDays(ws, 1), priority: 1, done: false }],
  }),
};

/**
 * Gewohnheitsmensch mit „Fester Rhythmus“ für Sport und Lesen (Goal.rhythm): Arbeit Mo–Fr, Chor Mi abends,
 * Meditieren und Fokuszeit normal. In der Folgewoche liegt ein einmaliger Zahnarzttermin Di abends (Kollision).
 */
export const rhythmus: Persona = {
  key: 'rhythmus',
  title: 'Fester Rhythmus für Sport und Lesen',
  build: ws => ({
    ...emptyData(),
    events: [
      { id: 'ev-arbeit', title: 'Arbeit', start: h(9), end: h(17), weekdays: WORKDAYS, travelBefore: 30, travelAfter: 30 },
      { id: 'ev-chor', title: 'Chor', start: h(19), end: h(20, 30), weekdays: [2] },
      { id: 'ev-zahnarzt', title: 'Zahnarzt', start: h(17, 30), end: h(19), date: addDays(ws, 8) },
    ],
    goals: [
      goal({ id: 'g-sport', title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', noConsecutive: true, preferredDays: [1, 3, 5], color: '#e0663a', rhythm: { on: true } }),
      goal({ id: 'g-lesen', title: 'Lesen', kind: 'hours', target: 3, sessionMinutes: 30, maxBlock: 60, window: 'evening', color: '#2a9d6f', rhythm: { on: true } }),
      goal({ id: 'g-medit', title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', color: '#9b5de5' }),
      focus(5),
    ],
  }),
};

export const PERSONAS: Persona[] = [arbeit, ueberfuellt, urlaub, studium, rhythmus];

/** Woche als Text (Termine in [], Blöcke mit Status) – zum Nachlesen in Fehlermeldungen und im Bericht. */
export function weekText(d: Data, ws: string): string {
  const out: string[] = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(ws, i);
    const rows: [number, string][] = activeEvents(d, date).map(e => [e.start, `  [${minToHm(e.start)}–${minToHm(e.end)}] ${e.title}`]);
    for (const b of d.blocks.filter((x: Block) => x.date === date))
      rows.push([b.start, `   ${minToHm(b.start)}–${minToHm(b.end)} ${titleOf(d, b)} (${b.status}${b.locked ? ', fixiert' : ''}${b.placeId ? `, @${b.placeId}` : ''})`]);
    out.push(fmtDay(date), ...rows.sort((a, b) => a[0] - b[0]).map(r => r[1]));
  }
  return out.join('\n');
}

export const at = (date: string, min: number): Now => ({ date, min });
