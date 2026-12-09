import { Data, Settings } from './types';
import { addDays, nowInfo, uid } from './time';

const KEY = 'allplan:v1';

export const defaultSettings: Settings = { dayStart: 7 * 60, dayEnd: 22 * 60, buffer: 15, maxPerDay: 300, remindMin: 10, freeDays: [] };

export const emptyData = (): Data => ({ version: 1, events: [], goals: [], tasks: [], blocks: [], absences: [], settings: { ...defaultSettings, freeDays: [] } });

export function loadData(): Data {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch { /* ignorieren */ }
  return emptyData();
}

export function normalize(d: Partial<Data>): Data {
  const e = emptyData();
  const settings = { ...defaultSettings, ...d.settings };
  if (!Array.isArray(settings.freeDays)) settings.freeDays = [];
  const absences = Array.isArray(d.absences) ? d.absences : [];
  return { ...e, ...d, version: 1, absences, settings };
}

export function saveData(d: Data) {
  try { localStorage.setItem(KEY, JSON.stringify(d)); } catch { /* ignorieren */ }
}

export function sampleData(): Data {
  const today = nowInfo().date;
  return {
    ...emptyData(),
    events: [
      { id: uid(), title: 'Arbeit', start: 9 * 60, end: 17 * 60, weekdays: [0, 1, 2, 3, 4] },
      { id: uid(), title: 'Zahnarzt', start: 16 * 60 + 30, end: 17 * 60 + 30, date: addDays(today, 2), travelBefore: 20, travelAfter: 20 },
    ],
    goals: [
      { id: uid(), title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#e0663a', noConsecutive: true },
      { id: uid(), title: 'Projekt', kind: 'hours', target: 3, sessionMinutes: 90, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: '#2f7de1' },
      { id: uid(), title: 'Lesen', kind: 'sessions', target: 4, sessionMinutes: 30, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6], color: '#2a9d6f' },
      { id: uid(), title: 'Meditieren', kind: 'daily', target: 7, sessionMinutes: 10, window: 'morning', days: [0, 1, 2, 3, 4, 5, 6], color: '#9b5de5' },
    ],
    tasks: [
      { id: uid(), title: 'Steuererklärung', minutes: 120, deadline: addDays(today, 4), priority: 1, done: false },
      { id: uid(), title: 'Einkaufen', minutes: 45, priority: 2, done: false },
    ],
  };
}
