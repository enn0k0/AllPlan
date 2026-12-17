import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  accentOf, accentText, applyTheme, BASE, contrast, DEFAULT_ACCENT, goalColor, isHex, LEGACY_PROFILE_ACCENTS, normalizeAppearance, onAccent,
  PALETTE, themeVars,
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

  it('Palette für neue Einträge: bisherige Standardfarben in gleicher Reihenfolge, alle gültig und verschieden', () => {
    expect(PALETTE.slice(0, COLORS.length)).toEqual(COLORS);
    for (const c of PALETTE) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    expect(new Set(PALETTE).size).toBe(PALETTE.length);
  });

  it('WCAG AA: weißer Text auf der Standard-Akzentfarbe, Akzent als Text auf Hintergrund und Fläche – hell und dunkel', () => {
    expect(onAccent(DEFAULT_ACCENT)).toBe('#ffffff');
    for (const accent of [DEFAULT_ACCENT, ...Object.values(LEGACY_PROFILE_ACCENTS), '#ffd60a', '#1a1a8a']) {
      for (const dark of [false, true]) {
        const { vars } = themeVars({ accent }, dark);
        const base = dark ? BASE.dark : BASE.light;
        expect(contrast(vars['--accent-text'], base.bg), `${accent} ${dark}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(vars['--accent-text'], base.surface), `${accent} ${dark}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('Einstellungen normalisieren', () => {
  it('Standardwerte für alte Daten: automatisch, Standard-Akzent', () => {
    const s = settings({ dayStart: 480 });
    expect(s).toMatchObject({ dayStart: 480, theme: 'auto' });
    expect(s).not.toHaveProperty('accent');
    expect(migrate({ version: 1, settings: { dayStart: 480 } }).settings.theme).toBe('auto');
    expect(emptyData().settings).toMatchObject({ theme: 'auto' });
    expect(emptyData().settings).not.toHaveProperty('colorProfile');
  });

  it('ungültige Werte werden ersetzt bzw. verworfen', () => {
    const s = settings({ theme: 'neon', accent: 'red;background:url(x)' });
    expect(s).toMatchObject({ theme: 'auto' });
    expect(s).not.toHaveProperty('accent');
    expect(settings({ theme: 'dark', accent: '#AABBCC' })).toMatchObject({ theme: 'dark', accent: '#aabbcc' });
  });

  it('Migration der Farbprofile: Akzent des aktiven Profils bleibt, Profile, Paletten und Tönung entfallen', () => {
    const keys = ['colorProfile', 'customProfiles', 'remapColors'];
    // eingebautes Profil ohne eigene Akzentfarbe → dessen Akzent
    const wald = settings({ colorProfile: 'wald', customProfiles: [], remapColors: true });
    expect(wald.accent).toBe('#2e7d4f');
    for (const k of keys) expect(wald).not.toHaveProperty(k);
    // eigene Akzentfarbe hatte Vorrang vor dem Profil
    expect(settings({ colorProfile: 'wald', accent: '#123456' }).accent).toBe('#123456');
    // eigenes Profil
    const custom = settings({ colorProfile: 'c-x', customProfiles: [{ id: 'c-x', name: 'X', accent: '#7A1F5C', palette: ['#111111'], tint: '#ff0000' }] });
    expect(custom.accent).toBe('#7a1f5c');
    for (const k of keys) expect(custom).not.toHaveProperty(k);
    // Ozean (= Standard), unbekanntes Profil, bösartige Werte → Standard
    expect(settings({ colorProfile: 'ozean' })).not.toHaveProperty('accent');
    expect(settings({ colorProfile: 'gibtsnicht' })).not.toHaveProperty('accent');
    expect(settings({ colorProfile: 'c-y', customProfiles: [{ id: 'c-y', accent: 'url(evil)' }] })).not.toHaveProperty('accent');
    expect(normalizeAppearance({ colorProfile: 'sonne' })).toEqual({ theme: 'auto', accent: '#c4472d' });
  });

  it('Eintragsfarben bleiben wie gespeichert', () => {
    const d = { ...emptyData(), goals: [goal('#2f7de1')] };
    d.settings = settings({ colorProfile: 'lavendel', remapColors: true });
    const b = { id: 'b', weekStart: '2026-12-07', date: '2026-12-10', start: 600, end: 660, source: { type: 'goal' as const, id: 'g' }, status: 'planned' as const };
    expect(colorOf(d, b)).toBe('#2f7de1');
    expect(goalColor(d, 'g')).toBe('#2f7de1');
    expect(goalColor(d, 'fehlt')).toBeUndefined();
    const added = applyQuick(d, { kind: 'goal', item: { title: 'Lesen', kind: 'sessions', target: 2, sessionMinutes: 30, window: 'any', days: [0] } } as never);
    expect(added.goals[1].color).toBe(PALETTE[1]);
  });
});

describe('Akzentfarbe anwenden', () => {
  it('eigene Akzentfarbe vor Standard; ungültige wird ignoriert', () => {
    expect(accentOf({})).toBe(DEFAULT_ACCENT);
    expect(accentOf({ accent: '#123456' })).toBe('#123456');
    expect(accentOf({ accent: 'bad' })).toBe(DEFAULT_ACCENT);
  });

  it('Textfarbe auf hellen eigenen Akzentfarben wird dunkel', () => {
    expect(onAccent('#ffd60a')).toBe('#111827');
    expect(onAccent('#2870d4')).toBe('#ffffff');
    expect(contrast(accentText('#ffd60a', '#ffffff', false), '#ffffff')).toBeGreaterThanOrEqual(4.5);
    expect(contrast(accentText('#1a1a8a', '#1b1f27', true), '#1b1f27')).toBeGreaterThanOrEqual(4.5);
  });

  it('keine Tönung mehr: nur Akzent-Variablen; Kopfzeile = Fläche', () => {
    const t = themeVars({ accent: '#7a1f5c' }, false);
    expect(Object.keys(t.vars).sort()).toEqual(['--accent', '--accent-text', '--on-accent']);
    expect(t.header).toBe('#ffffff');
    expect(themeVars({}, true).header).toBe(BASE.dark.surface);
  });

  it('applyTheme setzt data-theme, Variablen, entfernt alte Tönung und lässt genau ein theme-color', () => {
    const attrs: Record<string, string> = {};
    const style: Record<string, string> = { '--bg': '#000000' };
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

    applyTheme({ theme: 'dark', accent: '#c4472d' }, false, doc);
    expect(attrs['data-theme']).toBe('dark');
    expect(style['--accent']).toBe('#c4472d');
    expect(style['--bg']).toBeUndefined();
    expect(metas).toHaveLength(1);
    expect(metas[0].attrs.media).toBeUndefined();
    expect(metas[0].content).toBe(BASE.dark.surface);

    applyTheme({ theme: 'auto' }, false, doc);
    expect(attrs['data-theme']).toBeUndefined();
    expect(style['--accent']).toBe(DEFAULT_ACCENT);
    expect(metas[0].content).toBe('#ffffff');
    applyTheme({ theme: 'auto' }, true, doc);
    expect(metas[0].content).toBe(BASE.dark.surface);
    applyTheme({ theme: 'light' }, true, doc);
    expect(attrs['data-theme']).toBe('light');
    expect(metas[0].content).toBe('#ffffff');
  });
});

describe('Einstellungen → Darstellung', () => {
  const html = (s: Partial<Settings>) => renderToStaticMarkup(createElement(AppearanceSettings, { settings: { ...emptyData().settings, ...s }, update: () => {} }));

  it('zeigt Modus und genau einen Farbwähler für die Akzentfarbe, keine Profile', () => {
    const h = html({ theme: 'dark' });
    expect(h).toContain('Automatisch');
    expect(h).toMatch(/aria-checked="true"[^>]*>Dunkel/);
    expect(h.match(/type="color"/g)).toHaveLength(1);
    expect(h).toContain(`value="${DEFAULT_ACCENT}"`);
    for (const gone of ['Farbprofil', 'Ozean', 'Eintragsfarben an Profil anpassen', 'Eigenes Profil', 'tönen']) expect(h).not.toContain(gone);
    expect(h).not.toContain('>Standard<');
  });

  it('eigene Akzentfarbe: Farbpunkt zeigt sie, „Standard“ setzt zurück', () => {
    const h = html({ accent: '#7a1f5c' });
    expect(h).toContain('value="#7a1f5c"');
    expect(h).toContain('>Standard<');
  });
});
