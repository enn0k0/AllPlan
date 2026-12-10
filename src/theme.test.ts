import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  accentOf, accentText, activeProfile, applyTheme, BASE, BUILTIN_PROFILES, cleanProfiles, contrast, displayColor, goalColor, isHex,
  normalizeAppearance, onAccent, paletteOf, themeVars,
} from './theme';
import { emptyData, migrate, normalize } from './store';
import { applyQuick } from './quickadd';
import { colorOf } from './DayColumn';
import { AppearanceSettings } from './Appearance';
import { COLORS, Data, Goal, Settings } from './types';

const settings = (x: Record<string, unknown>) => normalize({ settings: x } as unknown as Partial<Data>).settings;
const goal = (color: string, id = 'g'): Goal => ({ id, title: 'Z', kind: 'sessions', target: 1, sessionMinutes: 30, window: 'any', days: [0], color });

describe('Farben prüfen', () => {
  it('nur #RRGGBB gilt als Farbe', () => {
    for (const ok of ['#2f7de1', '#ABCDEF', '#000000']) expect(isHex(ok)).toBe(true);
    for (const bad of ['red', '#fff', '#12345g', '#1234567', ' #123456', '#123456 ', 'url(https://x)', 'var(--accent)', '#123456;color:red', 7, null, undefined])
      expect(isHex(bad)).toBe(false);
  });
});

describe('eingebaute Farbprofile', () => {
  it('fünf Profile, eindeutige IDs, je 8 gültige Eintragsfarben, Paletten überschneiden sich nicht', () => {
    expect(BUILTIN_PROFILES.map(p => p.name)).toEqual(['Ozean', 'Wald', 'Sonnenuntergang', 'Lavendel', 'Graphit']);
    expect(new Set(BUILTIN_PROFILES.map(p => p.id)).size).toBe(5);
    const all = BUILTIN_PROFILES.flatMap(p => p.palette);
    for (const p of BUILTIN_PROFILES) {
      expect(p.palette).toHaveLength(8);
      for (const c of [p.accent, ...p.palette, ...(p.tint ? [p.tint] : [])]) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(new Set(all).size).toBe(all.length);
  });

  it('Ozean ist der bisherige Look: alte Palette in gleicher Reihenfolge, keine Tönung', () => {
    const o = BUILTIN_PROFILES[0];
    expect(o.palette.slice(0, COLORS.length)).toEqual(COLORS);
    expect(o.tint).toBeUndefined();
    expect(themeVars({}, false).vars['--bg']).toBeUndefined();
  });

  it('WCAG AA: weißer Text auf jeder Akzentfarbe, Akzent als Text auf Hintergrund und Fläche – hell und dunkel', () => {
    for (const p of BUILTIN_PROFILES) {
      expect(onAccent(p.accent)).toBe('#ffffff');
      expect(contrast(p.accent, '#ffffff')).toBeGreaterThanOrEqual(4.5);
      for (const dark of [false, true]) {
        const { vars } = themeVars({ colorProfile: p.id }, dark);
        const base = dark ? BASE.dark : BASE.light;
        const bg = vars['--bg'] ?? base.bg, surface = vars['--surface'] ?? base.surface;
        expect(contrast(vars['--accent-text'], bg), `${p.id} ${dark}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars['--accent-text'], surface), `${p.id} ${dark}`).toBeGreaterThanOrEqual(4.5);
        // normaler Text bleibt auf getönten Flächen gut lesbar
        expect(contrast(dark ? '#e6e9ef' : '#1d2330', bg)).toBeGreaterThanOrEqual(7);
      }
    }
  });
});

describe('Einstellungen normalisieren', () => {
  it('Standardwerte für alte Daten', () => {
    const s = settings({ dayStart: 480 });
    expect(s).toMatchObject({ dayStart: 480, theme: 'auto', colorProfile: 'ozean', customProfiles: [], remapColors: false });
    expect(s).not.toHaveProperty('accent');
    expect(migrate({ version: 1, settings: { dayStart: 480 } }).settings.theme).toBe('auto');
    expect(emptyData().settings).toMatchObject({ theme: 'auto', colorProfile: 'ozean', customProfiles: [] });
  });

  it('ungültige Werte werden ersetzt bzw. verworfen', () => {
    const s = settings({ theme: 'neon', colorProfile: 'gibtsnicht', accent: 'red;background:url(x)', remapColors: 'ja' });
    expect(s).toMatchObject({ theme: 'auto', colorProfile: 'ozean', remapColors: false });
    expect(s).not.toHaveProperty('accent');
    expect(settings({ theme: 'dark', colorProfile: 'wald', accent: '#AABBCC' })).toMatchObject({ theme: 'dark', colorProfile: 'wald', accent: '#aabbcc' });
  });

  it('eigene Profile: nur gültige Farben, keine fremden/doppelten IDs, begrenzte Länge', () => {
    const list = cleanProfiles([
      { id: 'c-1', name: '  Meins  ', accent: '#112233', palette: ['#aaaaaa', 'url(evil)', '#AAAAAA', '#bbbbbb'], tint: 'expression(x)' },
      { id: 'c-1', name: 'doppelt', accent: '#112233', palette: [] },
      { id: 'ozean', name: 'Fälschung', accent: '#112233', palette: [] },
      { id: 'c-2', name: 'ohne Akzent', accent: 'blue', palette: [] },
      { id: 'c 3"><script>', name: 'böse ID', accent: '#112233', palette: [] },
      { id: 'c-4', name: 'x'.repeat(100), accent: '#445566', palette: 'nein', tint: '#778899' },
      'Unsinn', null,
    ]);
    expect(list).toEqual([
      { id: 'c-1', name: 'Meins', accent: '#112233', palette: ['#aaaaaa', '#bbbbbb'] },
      { id: 'c-4', name: 'x'.repeat(40), accent: '#445566', palette: BUILTIN_PROFILES[0].palette, tint: '#778899' },
    ]);
    expect(cleanProfiles(Array.from({ length: 30 }, (_, i) => ({ id: `c-${i}`, name: 'p', accent: '#123456', palette: ['#123456'] })))).toHaveLength(20);
    expect(cleanProfiles('x')).toEqual([]);
  });

  it('eigenes Profil bleibt aktiv, gelöschtes fällt auf Ozean zurück', () => {
    const p = { id: 'c-x', name: 'X', accent: '#7a1f5c', palette: ['#111111'] };
    expect(normalizeAppearance({ colorProfile: 'c-x', customProfiles: [p] }).colorProfile).toBe('c-x');
    expect(normalizeAppearance({ colorProfile: 'c-x', customProfiles: [] }).colorProfile).toBe('ozean');
  });
});

describe('Profil anwenden', () => {
  const custom = { id: 'c-x', name: 'X', accent: '#7a1f5c', palette: ['#111111', '#222222'], tint: '#ff0000' };

  it('Akzent: eigene Akzentfarbe vor Profil; Palette des aktiven Profils', () => {
    expect(accentOf({})).toBe('#2870d4');
    expect(accentOf({ colorProfile: 'wald' })).toBe('#2e7d4f');
    expect(accentOf({ colorProfile: 'wald', accent: '#123456' })).toBe('#123456');
    expect(accentOf({ colorProfile: 'wald', accent: 'bad' })).toBe('#2e7d4f');
    expect(activeProfile({ colorProfile: 'c-x', customProfiles: [custom] }).name).toBe('X');
    expect(paletteOf({ colorProfile: 'c-x', customProfiles: [custom] })).toEqual(['#111111', '#222222']);
    expect(paletteOf({ colorProfile: 'c-x', customProfiles: [{ ...custom, palette: [] }] })).toEqual(BUILTIN_PROFILES[0].palette);
  });

  it('Textfarbe auf hellen eigenen Akzentfarben wird dunkel', () => {
    expect(onAccent('#ffd60a')).toBe('#111827');
    expect(onAccent('#2870d4')).toBe('#ffffff');
    expect(contrast(accentText('#ffd60a', '#ffffff', false), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(accentText('#1a1a8a', '#1b1f27', true), '#1b1f27')).toBeGreaterThanOrEqual(4.5);
  });

  it('getöntes Profil setzt Hintergrund, Fläche und Linien; Kopfzeile = Fläche', () => {
    const t = themeVars({ colorProfile: 'c-x', customProfiles: [custom] }, false);
    expect(t.vars['--bg']).toMatch(/^#[0-9a-f]{6}$/);
    expect(t.vars['--bg']).not.toBe(BASE.light.bg);
    expect(t.header).toBe(t.vars['--surface']);
    expect(themeVars({}, true).header).toBe(BASE.dark.surface);
    expect(themeVars({}, false).header).toBe('#ffffff');
  });

  it('applyTheme setzt data-theme, Variablen und genau ein theme-color', () => {
    const attrs: Record<string, string> = {};
    const style: Record<string, string> = {};
    const metas: { content: string; attrs: Record<string, string>; removed?: boolean }[] = [];
    const meta = () => {
      const m = { content: '', attrs: {} as Record<string, string>, removed: false, name: '',
        removeAttribute(k: string) { delete m.attrs[k]; }, remove() { m.removed = true; metas.splice(metas.indexOf(m), 1); } };
      return m;
    };
    metas.push(Object.assign(meta(), { attrs: { media: '(prefers-color-scheme: light)' } }), meta());
    const doc = {
      documentElement: {
        setAttribute: (k: string, v: string) => { attrs[k] = v; }, removeAttribute: (k: string) => { delete attrs[k]; },
        style: { setProperty: (k: string, v: string) => { style[k] = v; }, removeProperty: (k: string) => { delete style[k]; } },
      },
      querySelectorAll: () => [...metas],
      createElement: () => meta(),
      head: { appendChild: (m: ReturnType<typeof meta>) => metas.push(m) },
    } as unknown as Document;

    applyTheme({ theme: 'dark', colorProfile: 'sonne' }, false, doc);
    expect(attrs['data-theme']).toBe('dark');
    expect(style['--accent']).toBe('#c4472d');
    expect(style['--bg']).toBeDefined();
    expect(metas).toHaveLength(1);
    expect(metas[0].attrs.media).toBeUndefined();
    expect(metas[0].content).toBe(themeVars({ colorProfile: 'sonne' }, true).header);

    applyTheme({ theme: 'auto', colorProfile: 'ozean' }, false, doc);
    expect(attrs['data-theme']).toBeUndefined();
    expect(style['--bg']).toBeUndefined();
    expect(metas[0].content).toBe('#ffffff');
    applyTheme({ theme: 'auto' }, true, doc);
    expect(metas[0].content).toBe(BASE.dark.surface);
    applyTheme({ theme: 'light' }, true, doc);
    expect(attrs['data-theme']).toBe('light');
    expect(metas[0].content).toBe('#ffffff');
  });
});

describe('Eintragsfarben', () => {
  it('ohne „an Profil anpassen“ behalten Ziele ihre Farbe', () => {
    const s = settings({ colorProfile: 'wald' });
    expect(displayColor(s, '#2f7de1')).toBe('#2f7de1');
  });

  it('mit „an Profil anpassen“: Palettenfarbe i → Farbe i des aktiven Profils; eigene Farben bleiben', () => {
    const s = settings({ colorProfile: 'wald', remapColors: true });
    const wald = BUILTIN_PROFILES[1].palette;
    expect(displayColor(s, '#2f7de1')).toBe(wald[0]);
    expect(displayColor(s, '#E0663A')).toBe(wald[1]);
    expect(displayColor(s, BUILTIN_PROFILES[3].palette[5])).toBe(wald[5]);
    expect(displayColor(s, wald[2])).toBe(wald[2]);
    expect(displayColor(s, '#123456')).toBe('#123456');
    expect(displayColor(s, 'var(--x)')).toBe('var(--x)');
    // kürzere eigene Palette: reihum
    const c = settings({ colorProfile: 'c-x', remapColors: true, customProfiles: [{ id: 'c-x', name: 'X', accent: '#123456', palette: ['#010101', '#020202'] }] });
    expect(displayColor(c, '#2a9d6f')).toBe('#010101');
  });

  it('Kalender und Briefing nutzen die Anzeigefarbe; neue Ziele bekommen die Profil-Palette', () => {
    const d = { ...emptyData(), goals: [goal('#2f7de1')] };
    d.settings = settings({ colorProfile: 'lavendel', remapColors: true });
    const b = { id: 'b', weekStart: '2026-12-07', date: '2026-12-10', start: 600, end: 660, source: { type: 'goal' as const, id: 'g' }, status: 'planned' as const };
    expect(colorOf(d, b)).toBe(BUILTIN_PROFILES[3].palette[0]);
    expect(goalColor(d, 'g')).toBe(BUILTIN_PROFILES[3].palette[0]);
    expect(goalColor(d, 'fehlt')).toBeUndefined();
    const added = applyQuick(d, { kind: 'goal', item: { title: 'Lesen', kind: 'sessions', target: 2, sessionMinutes: 30, window: 'any', days: [0] } } as never);
    expect(added.goals[1].color).toBe(BUILTIN_PROFILES[3].palette[1]);
  });
});

describe('Einstellungen → Darstellung', () => {
  const html = (s: Partial<Settings>) => renderToStaticMarkup(createElement(AppearanceSettings, { settings: { ...emptyData().settings, ...s }, update: () => {} }));

  it('zeigt Modus, alle Profile mit Vorschau und die Farbwahl', () => {
    const h = html({ theme: 'dark', colorProfile: 'graphit' });
    expect(h).toContain('Automatisch');
    expect(h).toMatch(/aria-checked="true"[^>]*>Dunkel/);
    for (const p of BUILTIN_PROFILES) expect(h).toContain(`>${p.name}<`);
    expect(h).toContain('type="color"');
    expect(h).toContain('Eintragsfarben an Profil anpassen');
    expect(h).toContain('Eigenes Profil daraus');
    expect(h).not.toContain('Löschen');
  });

  it('eigenes Profil: bearbeiten, duplizieren, löschen', () => {
    const h = html({ colorProfile: 'c-x', customProfiles: [{ id: 'c-x', name: 'Mein Profil', accent: '#7a1f5c', palette: ['#111111'] }] });
    expect(h).toContain('Mein Profil');
    for (const t of ['Bearbeiten', 'Duplizieren', 'Löschen']) expect(h).toContain(t);
  });
});
