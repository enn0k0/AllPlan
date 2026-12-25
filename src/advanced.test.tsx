import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readAdvanced, writeAdvanced } from './Advanced';
import { EventsPanel, GoalsPanel, SettingsPanel, TasksPanel } from './Panels';
import { PlacesPanel } from './PlacesUI';
import { emptyData } from './store';

/** Einfacher Ersatz für localStorage (Tests laufen ohne Browser). */
function fakeStorage() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

afterEach(() => vi.unstubAllGlobals());

/** Inhalt nach dem (eingeklappten) Abschnitt „Erweitert“ bzw. davor. */
const split = (html: string) => {
  const i = html.indexOf('<details class="extras advanced"');
  return { simple: i < 0 ? html : html.slice(0, i), advanced: i < 0 ? '' : html.slice(i) };
};

describe('„Erweitert“ merkt sich offen/zu je Formular', () => {
  it('Standard zu; je Formulartyp gespeichert; ohne Speicher kein Fehler', () => {
    const st = fakeStorage();
    vi.stubGlobal('localStorage', st);
    expect(readAdvanced('goal')).toBe(false);
    writeAdvanced('goal', true);
    expect(readAdvanced('goal')).toBe(true);
    expect(readAdvanced('task')).toBe(false);
    writeAdvanced('goal', false);
    expect(readAdvanced('goal')).toBe(false);
    st.setItem('allplan:advanced', 'kaputt');
    expect(readAdvanced('goal')).toBe(false);
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blockiert'); }, setItem: () => { throw new Error('blockiert'); } });
    expect(readAdvanced('goal')).toBe(false);
    expect(() => writeAdvanced('goal', true)).not.toThrow();
  });

  it('gemerkt offen → Abschnitt wird offen gezeichnet', () => {
    vi.stubGlobal('localStorage', fakeStorage());
    writeAdvanced('goal', true);
    const html = renderToStaticMarkup(<GoalsPanel data={emptyData()} update={() => {}} />);
    expect(html).toMatch(/<details class="extras advanced" data-form="goal" open/);
  });
});

describe('Einfache Ansicht: seltene Felder stehen unter „Erweitert“', () => {
  it('Ziel: Regeln, Orte, Apple und Details unten; Tageszeit bleibt sichtbar; kein „Verpasstes übertragen“', () => {
    const d = emptyData();
    d.places = [{ id: 'p', name: 'Uni', color: '#2f7de1' }];
    const html = renderToStaticMarkup(<GoalsPanel data={d} update={() => {}} />);
    const { simple, advanced } = split(html);
    for (const t of ['Name', 'Tageszeit', 'Erlaubte Tage', 'Farbe']) expect(simple).toContain(t);
    for (const t of ['Frühestens', 'Spätestens', 'Nie an aufeinanderfolgenden Tagen', 'Bevorzugte Orte', 'Notiz', 'Erinnerungen']) {
      expect(simple).not.toContain(t);
      expect(advanced).toContain(t);
    }
    expect(html).not.toContain('Verpasstes übertragen');
    // Fester Rhythmus: Schalter mit einzeiligem Hinweis in der einfachen Ansicht
    expect(simple).toContain('Fester Rhythmus');
    expect(simple).toContain('Jede Woche dieselben Plätze – gut für Gewohnheiten; Verpasstes verfällt');
    // Fokuszeit: eigener Abschnitt, nicht unter „Erweitert“
    expect(simple).toContain('Aufgaben in der Fokuszeit erledigen');
    expect(advanced).toContain('<summary>Erweitert');
  });

  it('Aufgabe, Termin, Ort und Einstellungen', () => {
    const d = emptyData();
    const task = split(renderToStaticMarkup(<TasksPanel data={d} update={() => {}} />));
    expect(task.simple).toContain('Deadline');
    // Aufgaben stehen in der Fokus-Liste: keine Blocklänge/Verteilung mehr
    expect(task.simple).toContain('Fokus-Liste');
    expect(task.simple + task.advanced).not.toContain('Blocklänge');
    expect(task.advanced).toContain('Notiz');
    const ev = split(renderToStaticMarkup(<EventsPanel data={d} update={() => {}} today="2026-12-16" />));
    expect(ev.simple).toContain('Endet am (mehrtägig)');
    expect(ev.advanced).toContain('Anfahrt');
    expect(ev.advanced).toContain('Link');
    const place = split(renderToStaticMarkup(<PlacesPanel data={d} update={() => {}} />));
    expect(place.advanced).toContain('Adresse');
    expect(place.simple + place.advanced).not.toContain('wie Einstellung');
    const set = renderToStaticMarkup(<SettingsPanel data={d} update={() => {}} />);
    expect(set).toContain('Apple-Termine hervorheben');
    expect(split(set).simple).toContain('Tag beginnt');
    expect(split(set).advanced).toContain('Puffer zwischen Blöcken');
    // „Verpasstes“ steht in der einfachen Ansicht, mit den drei Möglichkeiten und je einer Erklärung
    for (const t of ['Verpasstes', 'Nachholen', 'Sanft nachholen', 'Verfällt', 'wird in der restlichen Woche neu eingeplant',
      'nur wo Platz ist, höchstens ein Block pro Tag; der Rest wird losgelassen', 'wird nicht nachgeholt; die Woche plant ohne'])
      expect(split(set).simple).toContain(t);
    expect(set).toMatch(/aria-checked="true"[^>]*>Nachholen</);
    const drop = renderToStaticMarkup(<SettingsPanel data={{ ...d, settings: { ...d.settings, missedMode: 'drop' } }} update={() => {}} />);
    expect(drop).toMatch(/aria-checked="true"[^>]*>Verfällt</);
  });
});
