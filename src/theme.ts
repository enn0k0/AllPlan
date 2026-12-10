import type { ColorProfile, Data, Settings, ThemeMode } from './types';

/**
 * Erscheinungsbild (Hell/Dunkel/Automatisch) und Farbprofile.
 *
 * Ein Farbprofil besteht aus Akzentfarbe, Palette für Eintragsfarben (Farben, die neue Ziele angeboten bekommen) und
 * optional einer Tönung des Hintergrunds. Alles liegt in data.settings (wird zwischen Geräten synchronisiert):
 *   theme          'auto' | 'light' | 'dark'
 *   colorProfile   ID des aktiven Profils (eingebaut oder eigenes)
 *   accent         eigene Akzentfarbe, überschreibt die des (eingebauten) Profils
 *   customProfiles eigene Profile
 *   remapColors    gespeicherte Ziel-Farben aus einer Profil-Palette beim Anzeigen auf das aktive Profil abbilden
 *
 * Farben gelangen als CSS-Werte in die Seite – deshalb gilt überall nur „#RRGGBB“ (isHex), alles andere wird verworfen.
 */

const HEX = /^#[0-9a-f]{6}$/i;
/** Nur „#RRGGBB“ (keine Kurzform, keine Namen, kein url(…)/var(…)). */
export const isHex = (x: unknown): x is string => typeof x === 'string' && HEX.test(x);
/** Gültige Farbe in Kleinschreibung, sonst undefined. */
export const hexOr = (x: unknown): string | undefined => (isHex(x) ? x.toLowerCase() : undefined);

export const THEMES: [ThemeMode, string][] = [['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']];

/**
 * Eingebaute Profile. Jede Akzentfarbe trägt weißen Text mit mindestens 4,5:1 (WCAG AA, hell wie dunkel – die
 * Knöpfe haben in beiden Modi dieselbe Farbe). Als Textfarbe auf dem Hintergrund wird die Akzentfarbe je Modus
 * nachgeschärft (accentText). Die Paletten überschneiden sich nicht, damit das Abbilden per Index eindeutig ist.
 */
export const BUILTIN_PROFILES: readonly ColorProfile[] = [
  {
    id: 'ozean', name: 'Ozean', accent: '#2870d4',
    // die bisherigen Farben (Reihenfolge unverändert) + Umbra
    palette: ['#2f7de1', '#e0663a', '#2a9d6f', '#9b5de5', '#d4a017', '#d6457a', '#1a9bb0', '#8c6d4f'],
  },
  {
    id: 'wald', name: 'Wald', accent: '#2e7d4f', tint: '#6f8f5e',
    palette: ['#3f8f5a', '#7f9a35', '#c08a2e', '#8b5e3c', '#2f8a87', '#c0603e', '#5f7d9c', '#a78a5a'],
  },
  {
    id: 'sonne', name: 'Sonnenuntergang', accent: '#c4472d', tint: '#e8956b',
    palette: ['#e2604a', '#ef8a3c', '#d9a21b', '#c8416e', '#8e3b76', '#5d4397', '#2f6f8f', '#b46a4c'],
  },
  {
    id: 'lavendel', name: 'Lavendel', accent: '#7a4fd0', tint: '#a48fe0',
    palette: ['#8e6fd8', '#c176cc', '#e07aa5', '#6f93e0', '#45ad9f', '#df9c50', '#9a85a8', '#5c6bc0'],
  },
  {
    id: 'graphit', name: 'Graphit', accent: '#0e7c86', tint: '#64748b',
    palette: ['#0e8a95', '#5b6b84', '#8190a6', '#a6b0bf', '#77749a', '#66807a', '#8f7e6c', '#b07f45'],
  },
];
export const DEFAULT_PROFILE = 'ozean';

/** Vorschläge für die Akzentfarbe (Reihe unter dem Farbwähler). */
export const ACCENT_SWATCHES = ['#2870d4', '#0e7c86', '#2e7d4f', '#c4472d', '#b5338a', '#7a4fd0', '#4f5bd5', '#475569'];

const LIMIT = { profiles: 20, palette: 12, name: 40 };

/** Eigene Profile absichern: nur gültige Farben, eindeutige IDs, begrenzte Anzahl und Länge. */
export function cleanProfiles(raw: unknown): ColorProfile[] {
  if (!Array.isArray(raw)) return [];
  const out: ColorProfile[] = [];
  const ids = new Set(BUILTIN_PROFILES.map(p => p.id));
  for (const x of raw) {
    if (out.length >= LIMIT.profiles) break;
    if (!x || typeof x !== 'object') continue;
    const p = x as Record<string, unknown>;
    if (typeof p.id !== 'string' || !/^[\w-]{1,40}$/.test(p.id) || ids.has(p.id)) continue;
    const accent = hexOr(p.accent);
    if (!accent) continue;
    const palette = Array.isArray(p.palette) ? [...new Set(p.palette.map(hexOr).filter((c): c is string => !!c))].slice(0, LIMIT.palette) : [];
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, LIMIT.name) : 'Eigenes Profil';
    const tint = hexOr(p.tint);
    ids.add(p.id);
    out.push({ id: p.id, name, accent, palette: palette.length ? palette : [...BUILTIN_PROFILES[0].palette], ...(tint ? { tint } : {}) });
  }
  return out;
}

/** Erscheinungsbild-Felder der Einstellungen normalisieren (für normalize() in store.ts). */
export function normalizeAppearance(s: Record<string, unknown>): Pick<Settings, 'theme' | 'colorProfile' | 'accent' | 'customProfiles' | 'remapColors'> {
  const customProfiles = cleanProfiles(s.customProfiles);
  const known = (id: unknown) => typeof id === 'string' && [...BUILTIN_PROFILES, ...customProfiles].some(p => p.id === id);
  return {
    theme: THEMES.some(([k]) => k === s.theme) ? (s.theme as ThemeMode) : 'auto',
    colorProfile: known(s.colorProfile) ? (s.colorProfile as string) : DEFAULT_PROFILE,
    accent: hexOr(s.accent),
    customProfiles,
    remapColors: s.remapColors === true,
  };
}

type Look = Partial<Pick<Settings, 'colorProfile' | 'customProfiles' | 'accent' | 'remapColors'>>;

export const allProfiles = (s: Look): ColorProfile[] => [...BUILTIN_PROFILES, ...(s.customProfiles ?? [])];
export const isBuiltin = (id: string) => BUILTIN_PROFILES.some(p => p.id === id);

/** Aktives Profil (unbekannte ID → Ozean). */
export function activeProfile(s: Look): ColorProfile {
  return allProfiles(s).find(p => p.id === s.colorProfile) ?? BUILTIN_PROFILES[0];
}

/** Wirksame Akzentfarbe: eigene Akzentfarbe vor der des Profils. */
export const accentOf = (s: Look): string => hexOr(s.accent) ?? hexOr(activeProfile(s).accent) ?? BUILTIN_PROFILES[0].accent;

/** Palette für neue Einträge (Ziele, Schnelleingabe). */
export const paletteOf = (s: Look): string[] => {
  const p = activeProfile(s).palette.filter(isHex);
  return p.length ? p : [...BUILTIN_PROFILES[0].palette];
};

/**
 * Anzeigefarbe einer gespeicherten Ziel-Farbe. Mit „Eintragsfarben an Profil anpassen“ (remapColors) wird eine Farbe,
 * die in einer Profil-Palette an Stelle i steht, als Farbe i der aktiven Palette angezeigt. Gespeichert bleibt die
 * ursprüngliche Farbe – abschalten stellt alles wieder her; eigene Farben außerhalb jeder Palette bleiben, wie sie sind.
 */
export function displayColor(s: Look | undefined, color: string): string {
  if (!s?.remapColors || !isHex(color)) return color;
  const active = paletteOf(s);
  const c = color.toLowerCase();
  if (active.includes(c)) return color;
  for (const p of allProfiles(s)) {
    const i = p.palette.indexOf(c);
    if (i >= 0) return active[i % active.length];
  }
  return color;
}

/** Anzeigefarbe eines Ziels (undefined, wenn es das Ziel nicht gibt). */
export const goalColor = (data: Pick<Data, 'goals' | 'settings'>, id: string): string | undefined => {
  const c = data.goals.find(g => g.id === id)?.color;
  return c ? displayColor(data.settings, c) : undefined;
};

/* ---------- Farbrechnung ---------- */

const rgb = (h: string): [number, number, number] => { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
const hex = (c: number[]) => '#' + c.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('');
/** a und b mischen: t = Anteil von b (0…1). */
export const mix = (a: string, b: string, t: number) => { const x = rgb(a), y = rgb(b); return hex(x.map((v, i) => v + (y[i] - v) * t)); };
const lin = (v: number) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
export const luminance = (h: string) => { const [r, g, b] = rgb(h); return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b); };
/** Kontrastverhältnis nach WCAG (1…21). */
export const contrast = (a: string, b: string) => { const x = luminance(a), y = luminance(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

const DARK_TEXT = '#111827';
/** Textfarbe auf der Akzentfarbe: Weiß, wenn es AA erreicht, sonst die kontrastreichere von Weiß und Dunkel. */
export const onAccent = (accent: string) =>
  contrast(accent, '#ffffff') >= 4.5 || contrast(accent, '#ffffff') >= contrast(accent, DARK_TEXT) ? '#ffffff' : DARK_TEXT;

/** Akzentfarbe als Text auf `bg`: so wenig wie nötig aufhellen (dunkel) bzw. abdunkeln (hell), bis 4,5:1 erreicht sind. */
export function accentText(accent: string, bg: string, dark: boolean): string {
  const to = dark ? '#ffffff' : '#000000';
  for (let t = 0; t <= 1.0001; t += 0.04) {
    const c = mix(accent, to, t);
    if (contrast(c, bg) >= 4.5) return c;
  }
  return to;
}

/** Grundfarben (müssen zu :root in styles.css passen). */
export const BASE = {
  light: { bg: '#f6f7f9', surface: '#ffffff', line: '#e3e6ec' },
  dark: { bg: '#12151b', surface: '#1b1f27', line: '#2b313c' },
} as const;

export interface ThemeVars {
  /** CSS-Variablen für :root (style-Attribut) */
  vars: Record<string, string>;
  /** Farbe der Kopfzeile (für <meta name="theme-color">) */
  header: string;
}

/** CSS-Variablen für Profil + Akzent im Hell- bzw. Dunkelmodus. Reine Funktion (getestet). */
export function themeVars(s: Look, dark: boolean): ThemeVars {
  const accent = accentOf(s);
  const tint = hexOr(activeProfile(s).tint);
  const base = dark ? BASE.dark : BASE.light;
  const bg = tint ? mix(base.bg, tint, dark ? 0.07 : 0.08) : base.bg;
  const surface = tint ? mix(base.surface, tint, dark ? 0.06 : 0.025) : base.surface;
  const line = tint ? mix(base.line, tint, dark ? 0.12 : 0.14) : base.line;
  // Text in Akzentfarbe steht auf Fläche und Hintergrund – gegen den ungünstigeren von beiden prüfen
  const worst = dark ? (luminance(surface) > luminance(bg) ? surface : bg) : (luminance(surface) < luminance(bg) ? surface : bg);
  const vars: Record<string, string> = {
    '--accent': accent,
    '--on-accent': onAccent(accent),
    '--accent-text': accentText(accent, worst, dark),
  };
  if (tint) Object.assign(vars, { '--bg': bg, '--surface': surface, '--line': line });
  return { vars, header: surface };
}

/** Wirksamer Modus. */
export const isDark = (theme: ThemeMode | undefined, systemDark: boolean) => (theme === 'dark' ? true : theme === 'light' ? false : systemDark);

const VAR_NAMES = ['--accent', '--on-accent', '--accent-text', '--bg', '--surface', '--line'];

/** Wendet Modus und Profil auf das Dokument an: data-theme an <html>, CSS-Variablen, <meta name="theme-color">. */
export function applyTheme(s: Look & Pick<Settings, 'theme'>, systemDark: boolean, doc: Document = document) {
  const root = doc.documentElement;
  const theme = s.theme ?? 'auto';
  if (theme === 'auto') root.removeAttribute('data-theme'); else root.setAttribute('data-theme', theme);
  const { vars, header } = themeVars(s, isDark(theme, systemDark));
  for (const k of VAR_NAMES) {
    if (vars[k]) root.style.setProperty(k, vars[k]); else root.style.removeProperty(k);
  }
  // Statusleiste (iPhone) und Fensterleiste in der Farbe der Kopfzeile: genau ein meta-Tag ohne media
  const metas = [...doc.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')];
  let meta = metas.shift();
  metas.forEach(m => m.remove());
  if (!meta) { meta = doc.createElement('meta'); meta.name = 'theme-color'; doc.head.appendChild(meta); }
  meta.removeAttribute('media');
  meta.content = header;
}
