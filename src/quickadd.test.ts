import { describe, expect, it } from 'vitest';
import { applyQuick, describeQuick, parseQuick, QuickResult } from './quickadd';
import { emptyData } from './store';
import { COLORS } from './types';

// Dienstag, 8.12.2026, 10:00
const NOW = { date: '2026-12-08', min: 600 };
const p = (s: string) => parseQuick(s, NOW);
const ev = (s: string) => {
  const r = p(s);
  expect(r?.kind, s).toBe('event');
  return (r as Extract<QuickResult, { kind: 'event' }>).item;
};
const goal = (s: string) => {
  const r = p(s);
  expect(r?.kind, s).toBe('goal');
  return (r as Extract<QuickResult, { kind: 'goal' }>).item;
};
const task = (s: string) => {
  const r = p(s);
  expect(r?.kind, s).toBe('task');
  return (r as Extract<QuickResult, { kind: 'task' }>).item;
};

describe('Einmalige Termine', () => {
  it('Wochentag + Uhrzeit + Dauer', () => {
    expect(ev('Zahnarzt Do 14 Uhr 1h')).toEqual({ title: 'Zahnarzt', start: 840, end: 900, date: '2026-12-10' });
  });
  it('morgen mit Zeitspanne', () => {
    expect(ev('Zahnarzt morgen 14:30-15:15')).toEqual({ title: 'Zahnarzt', start: 870, end: 915, date: '2026-12-09' });
  });
  it('Datum mit Minuten-Dauer', () => {
    expect(ev('Meeting 12.12. 10 Uhr 90min')).toEqual({ title: 'Meeting', start: 600, end: 690, date: '2026-12-12' });
  });
  it('heute mit Standarddauer 60 min', () => {
    expect(ev('Friseur heute 17 Uhr')).toEqual({ title: 'Friseur', start: 1020, end: 1080, date: '2026-12-08' });
  });
  it('übermorgen', () => {
    expect(ev('Kino übermorgen 20 Uhr').date).toBe('2026-12-10');
  });
  it('Wochentag heute zählt mit (heute eingeschlossen)', () => {
    expect(ev('Yoga Di 18 Uhr').date).toBe('2026-12-08');
    expect(ev('Yoga Dienstag 18 Uhr').date).toBe('2026-12-08');
  });
  it('Wochentag vor heute → nächste Woche', () => {
    expect(ev('Arzt Mo 9 Uhr').date).toBe('2026-12-14');
  });
  it('„nächsten Dienstag“ springt eine Woche weiter', () => {
    expect(ev('Arzt nächsten Dienstag 9 Uhr').date).toBe('2026-12-15');
  });
  it('volle Wochentagsnamen und Groß-/Kleinschreibung', () => {
    expect(ev('ZAHNARZT DONNERSTAG 14 UHR').date).toBe('2026-12-10');
    expect(ev('zahnarzt freitag um 9:15').start).toBe(555);
    expect(ev('Party sa. 19 Uhr').date).toBe('2026-12-12');
    expect(ev('Brunch so 11 Uhr').date).toBe('2026-12-13');
  });
  it('Füllwörter „am“ / „um“ verschwinden aus dem Titel', () => {
    expect(ev('Zahnarzt am Do um 14 Uhr')).toEqual({ title: 'Zahnarzt', start: 840, end: 900, date: '2026-12-10' });
  });
  it('Titel darf hinten stehen und mehrere Wörter haben', () => {
    expect(ev('morgen 9 Uhr Treffen mit Anna').title).toBe('Treffen mit Anna');
  });
  it('Datum in der Vergangenheit → nächstes Jahr', () => {
    expect(ev('Geburtstag 3.1. 18 Uhr').date).toBe('2027-01-03');
    expect(ev('Rückblick 1.12. 10 Uhr').date).toBe('2027-12-01');
  });
  it('Datum mit Jahr', () => {
    expect(ev('Prüfung 15.02.2027 8:30 2h')).toEqual({ title: 'Prüfung', start: 510, end: 630, date: '2027-02-15' });
  });
  it('„von … bis … Uhr“', () => {
    expect(ev('Workshop morgen von 9 bis 12 Uhr')).toMatchObject({ start: 540, end: 720, title: 'Workshop' });
  });
  it('„abends 8 Uhr“ wird 20:00', () => {
    expect(ev('Essen morgen abends 8 Uhr').start).toBe(1200);
  });
  it('nur Uhrzeit → heute', () => {
    expect(ev('Anruf 16 Uhr').date).toBe('2026-12-08');
  });
  it('Dauer in Stunden mit Komma und kombiniert', () => {
    expect(ev('Kurs Fr 10 Uhr 1,5h').end).toBe(690);
    expect(ev('Kurs Fr 10 Uhr 1h 30min').end).toBe(690);
  });
});

describe('Wöchentliche Termine', () => {
  it('jeden Mo und Mi', () => {
    expect(ev('jeden Mo und Mi 18-19 Uhr Chor')).toEqual({ title: 'Chor', start: 1080, end: 1140, weekdays: [0, 2] });
  });
  it('Chor jeden Dienstag', () => {
    expect(ev('Chor jeden Dienstag 19:00-20:30')).toEqual({ title: 'Chor', start: 1140, end: 1230, weekdays: [1] });
  });
  it('Liste mit Komma', () => {
    expect(ev('Training jeden Mo, Mi, Fr 7 Uhr').weekdays).toEqual([0, 2, 4]);
  });
  it('Wochentags-Bereich', () => {
    expect(ev('Arbeit Mo-Fr 9-17 Uhr')).toEqual({ title: 'Arbeit', start: 540, end: 1020, weekdays: [0, 1, 2, 3, 4] });
    expect(ev('Arbeit Montag bis Freitag 9-17 Uhr').weekdays).toEqual([0, 1, 2, 3, 4]);
  });
  it('Plural „dienstags“', () => {
    expect(ev('Band dienstags 20 Uhr')).toEqual({ title: 'Band', start: 1200, end: 1260, weekdays: [1] });
  });
  it('werktags / täglich', () => {
    expect(ev('Standup werktags 9:30 15min')).toEqual({ title: 'Standup', start: 570, end: 585, weekdays: [0, 1, 2, 3, 4] });
    expect(ev('Gassi täglich 7 Uhr').weekdays).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });
});

describe('Ziele', () => {
  it('Sitzungen mit Zeitfenster', () => {
    expect(goal('Sport 3x pro Woche abends 60min')).toEqual({
      title: 'Sport', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'evening', days: [0, 1, 2, 3, 4, 5, 6],
    });
  });
  it('„4 mal die Woche 30 min“', () => {
    expect(goal('Lesen 4 mal die Woche 30 min')).toMatchObject({ title: 'Lesen', kind: 'sessions', target: 4, sessionMinutes: 30, window: 'any' });
  });
  it('morgens / nachmittags', () => {
    expect(goal('Joggen 2× pro Woche morgens').window).toBe('morning');
    expect(goal('Gitarre 2x wöchentlich nachmittags 45 min')).toMatchObject({ window: 'afternoon', sessionMinutes: 45, target: 2 });
  });
  it('Stunden pro Woche', () => {
    expect(goal('Projekt 4h pro Woche')).toEqual({
      title: 'Projekt', kind: 'hours', target: 4, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6],
    });
  });
  it('Minuten pro Woche → Stunden', () => {
    expect(goal('Spanisch 90 min pro Woche')).toMatchObject({ title: 'Spanisch', kind: 'hours', target: 1.5, sessionMinutes: 60 });
  });
  it('„jeden Abend 30 min“ → tägliches Sitzungsziel', () => {
    expect(goal('Lesen jeden Abend 30 min')).toMatchObject({ kind: 'sessions', target: 7, sessionMinutes: 30, window: 'evening' });
  });
});

describe('Aufgaben', () => {
  it('bis Wochentag mit Dauer', () => {
    expect(task('Steuererklärung bis Fr 2h')).toEqual({ title: 'Steuererklärung', minutes: 120, deadline: '2026-12-11', priority: 2, done: false });
  });
  it('bis Datum, wichtig', () => {
    expect(task('Bericht bis 15.12. 90min wichtig')).toEqual({ title: 'Bericht', minutes: 90, deadline: '2026-12-15', priority: 1, done: false });
  });
  it('ohne Dauer → 60 min', () => {
    expect(task('Geschenk kaufen bis morgen')).toMatchObject({ title: 'Geschenk kaufen', minutes: 60, deadline: '2026-12-09' });
  });
  it('Deadline-Wochentag heute bleibt heute', () => {
    expect(task('Abgabe bis Dienstag').deadline).toBe('2026-12-08');
  });
  it('dringend und WICHTIG (Großschreibung)', () => {
    expect(task('Antrag bis Do dringend').priority).toBe(1);
    expect(task('Antrag WICHTIG bis Do').priority).toBe(1);
  });
  it('nur Titel + Dauer → Aufgabe ohne Deadline', () => {
    expect(task('Einkaufen 45min')).toEqual({ title: 'Einkaufen', minutes: 45, priority: 2, done: false });
  });
});

describe('Nicht verstanden', () => {
  it.each(['', '   ', 'Hallo', 'morgen', '14 Uhr', 'Zahnarzt morgen', 'Termin 25 Uhr', 'Test 31.02. 10 Uhr', 'X 15-14 Uhr'])('„%s“ → null', s => {
    expect(p(s)).toBeNull();
  });
});

describe('Vorschau und Übernehmen', () => {
  it('beschreibt Termine, Ziele und Aufgaben', () => {
    expect(describeQuick(p('Zahnarzt Do 14 Uhr 1h')!)).toBe('Termin: Zahnarzt · Do 10.12. 14:00–15:00');
    expect(describeQuick(p('jeden Mo und Mi 18-19 Uhr Chor')!)).toBe('Wöchentlicher Termin: Chor · Mo, Mi 18:00–19:00');
    expect(describeQuick(p('Arbeit Mo-Fr 9-17 Uhr')!)).toBe('Wöchentlicher Termin: Arbeit · Mo–Fr 09:00–17:00');
    expect(describeQuick(p('Sport 3x pro Woche abends 60min')!)).toBe('Ziel: Sport · 3× pro Woche à 1 h · abends');
    expect(describeQuick(p('Spanisch 90 min pro Woche')!)).toBe('Ziel: Spanisch · 1 h 30 min pro Woche');
    expect(describeQuick(p('Bericht bis 15.12. 90min wichtig')!)).toBe('Aufgabe: Bericht · 1 h 30 min · bis Di 15.12. · wichtig');
  });
  it('übernimmt Einträge und vergibt Zielfarben reihum', () => {
    let d = emptyData();
    d = applyQuick(d, p('Sport 3x pro Woche')!, 'g1');
    d = applyQuick(d, p('Lesen 2x pro Woche')!, 'g2');
    d = applyQuick(d, p('Zahnarzt Do 14 Uhr')!, 'e1');
    d = applyQuick(d, p('Bericht bis Fr')!, 't1');
    expect(d.goals.map(g => [g.id, g.color])).toEqual([['g1', COLORS[0]], ['g2', COLORS[1]]]);
    expect(d.events[0]).toMatchObject({ id: 'e1', title: 'Zahnarzt' });
    expect(d.tasks[0]).toMatchObject({ id: 't1', title: 'Bericht' });
  });
});

describe('Urlaub', () => {
  const abs = (s: string) => {
    const r = p(s);
    expect(r?.kind, s).toBe('absence');
    return (r as Extract<QuickResult, { kind: 'absence' }>).item;
  };
  it('Zeitraum mit Bindestrich über den Jahreswechsel', () => {
    expect(abs('Urlaub 20.12.-3.1.')).toEqual({ title: 'Urlaub', from: '2026-12-20', to: '2027-01-03' });
    expect(abs('Urlaub 20.12. – 3.1.').to).toBe('2027-01-03');
  });
  it('„vom … bis …“', () => {
    expect(abs('Urlaub vom 20.12. bis 3.1.')).toEqual({ title: 'Urlaub', from: '2026-12-20', to: '2027-01-03' });
    expect(abs('Skiurlaub vom 2.2.2027 bis zum 9.2.2027')).toEqual({ title: 'Skiurlaub', from: '2027-02-02', to: '2027-02-09' });
    expect(abs('Messe vom 14.12. bis 16.12.')).toEqual({ title: 'Messe', from: '2026-12-14', to: '2026-12-16' });
    expect(abs('vom 14.12. bis 16.12.')).toEqual({ title: 'Urlaub', from: '2026-12-14', to: '2026-12-16' });
  });
  it('einzelne Tage', () => {
    expect(abs('Krank heute')).toEqual({ title: 'Krank', from: '2026-12-08', to: '2026-12-08' });
    expect(abs('krank morgen')).toEqual({ title: 'Krank', from: '2026-12-09', to: '2026-12-09' });
    expect(abs('Urlaub am Fr')).toEqual({ title: 'Urlaub', from: '2026-12-11', to: '2026-12-11' });
  });
  it('relativ und Wochentag', () => {
    expect(abs('abwesend morgen bis Fr')).toEqual({ title: 'Abwesend', from: '2026-12-09', to: '2026-12-11' });
    expect(abs('Urlaub Mo-Fr')).toEqual({ title: 'Urlaub', from: '2026-12-14', to: '2026-12-18' });
    expect(abs('Ferien ab heute bis Do')).toEqual({ title: 'Ferien', from: '2026-12-08', to: '2026-12-10' });
  });
  it('ungültig oder kein Urlaub', () => {
    expect(p('Urlaub morgen bis heute')).toBeNull(); // Ende vor Beginn
    expect(p('Urlaub')).toBeNull();
    expect(p('Bericht bis 15.12. 90min')?.kind).toBe('task');
    expect(p('Arzt wegen krank morgen 9 Uhr')?.kind).toBe('event'); // mit Uhrzeit → Termin
  });
  it('Vorschau und Übernehmen', () => {
    expect(describeQuick(p('Urlaub 20.12.-3.1.')!)).toBe('Urlaub · So 20.12. – So 3.1. · wöchentliche Termine entfallen');
    expect(describeQuick(p('Krank heute')!)).toBe('Urlaub: Krank · Di 8.12. · wöchentliche Termine entfallen');
    const d = applyQuick(emptyData(), p('Urlaub 20.12.-3.1.')!, 'a1');
    expect(d.absences).toEqual([{ id: 'a1', title: 'Urlaub', from: '2026-12-20', to: '2027-01-03' }]);
  });
});
