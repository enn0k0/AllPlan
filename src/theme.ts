import type { Data, Settings, ThemeMode } from './types';

/**
 * Erscheinungsbild: Hell/Dunkel/Automatisch und EINE Akzentfarbe. Beides liegt in data.settings (wird zwischen
 * Geräten synchronisiert):
 *   theme   'auto' | 'light' | 'dark'
 *   accent  eigene Akzentfarbe „#RRGGBB“ (fehlt = DEFAULT_ACCENT)
 *
 * Frühere Farbprofile (colorProfile, customProfiles, remapColors, Hintergrund-Tönung) entfallen: normalizeAppearance()
 * übernimmt die Akzentfarbe des zuletzt aktiven Profils als `accent` und verwirft den Rest. Eintragsfarben bleiben,
 * wie sie gespeichert sind; neue Einträge bekommen Farben aus PALETTE.
 *
 * Farben gelangen als CSS-Werte in die Seite – deshalb gilt überall nur „#RRGGBB“ (isHex), alles andere wird verworfen.
 */

const HEX = /^#[0-9a-f]{6}$/i;
/** Nur „#RRGGBB“ (keine Kurzform, keine Namen, kein url(…)/var(…)). */
export const isHex = (x: unknown): x is string => typeof x === 'string' && HEX.test(x);
/** Gültige Farbe in Kleinschreibung, sonst undefined. */
export const hexOr = (x: unknown): string | undefined => (isHex(x) ? x.toLowerCase() : undefined);

export const THEMES: [ThemeMode, string][] = [['auto', 'Automatisch'], ['light', 'Hell'], ['dark', 'Dunkel']];

/** Standard-Akzentfarbe (weißer Text darauf erreicht WCAG AA). */
export const DEFAULT_ACCENT = '#2870d4';

/** Farben für neue Einträge (Ziele, Orte, Schnelleingabe): die bisherige Standardpalette + Umbra. */
export const PALETTE: readonly string[] = ['#2f7de1', '#e0663a', '#2a9d6f', '#9b5de5', '#d4a017', '#d6457a', '#1a9bb0', '#8c6d4f'];

/** Akzentfarben der früheren eingebauten Farbprofile (nur für die Migration). */
export const LEGACY_PROFILE_ACCENTS: Readonly<Record<string, string>> = {
  ozean: '#2870d4', wald: '#2e7d4f', sonne: '#c4472d', lavendel: '#7a4fd0', graphit: '#0e7c86',
};

/**
 * Akzentfarbe aus alten Einstellungen: eigene Akzentfarbe vor der des aktiven (eingebauten oder eigenen) Profils.
 * undefined = Standard.
 */
function legacyAccent(s: Record<string, unknown>): string | undefined {
  const own = hexOr(s.accent);
  if (own) return own;
  const id = s.colorProfile;
  if (typeof id !== 'string') return undefined;
  if (Array.isArray(s.customProfiles)) {
    const p = s.customProfiles.find(x => !!x && typeof x === 'object' && (x as { id?: unknown }).id === id) as { accent?: unknown } | undefined;
    if (p) return hexOr(p.accent);
  }
  return LEGACY_PROFILE_ACCENTS[id];
}

/** Erscheinungsbild-Felder der Einstellungen normalisieren (für normalize() in store.ts). */
export function normalizeAppearance(s: Record<string, unknown>): Pick<Settings, 'theme' | 'accent'> {
  const accent = legacyAccent(s);
  return {
    theme: THEMES.some(([k]) => k === s.theme) ? (s.theme as ThemeMode) : 'auto',
    ...(accent && accent !== DEFAULT_ACCENT ? { accent } : {}),
  };
}

/** Felder früherer Farbprofile, die normalize() aus den Einstellungen entfernt. */
export const LEGACY_APPEARANCE_KEYS = ['colorProfile', 'customProfiles', 'remapColors'] as const;

type Look = Partial<Pick<Settings, 'accent'>>;

/** Wirksame Akzentfarbe. */
export const accentOf = (s: Look): string => hexOr(s.accent) ?? DEFAULT_ACCENT;

/** Farbe eines Ziels (undefined, wenn es das Ziel nicht gibt). */
export const goalColor = (data: Pick<Data, 'goals'>, id: string): string | undefined => data.goals.find(g => g.id === id)?.color;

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

/** CSS-Variablen für die Akzentfarbe im Hell- bzw. Dunkelmodus. Reine Funktion (getestet). */
export function themeVars(s: Look, dark: boolean): ThemeVars {
  const accent = accentOf(s);
  const base = dark ? BASE.dark : BASE.light;
  // Text in Akzentfarbe steht auf Fläche und Hintergrund – gegen den ungünstigeren von beiden prüfen
  const worst = dark ? (luminance(base.surface) > luminance(base.bg) ? base.surface : base.bg) : (luminance(base.surface) < luminance(base.bg) ? base.surface : base.bg);
  return {
    vars: { '--accent': accent, '--on-accent': onAccent(accent), '--accent-text': accentText(accent, worst, dark) },
    header: base.surface,
  };
}

/** Wirksamer Modus. */
export const isDark = (theme: ThemeMode | undefined, systemDark: boolean) => (theme === 'dark' ? true : theme === 'light' ? false : systemDark);

/** Gesetzte Variablen; --bg/--surface/--line stammen von früheren getönten Profilen und werden nur noch entfernt. */
const VAR_NAMES = ['--accent', '--on-accent', '--accent-text', '--bg', '--surface', '--line'];

/** Wendet Modus und Akzentfarbe auf das Dokument an: data-theme an <html>, CSS-Variablen, <meta name="theme-color">. */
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
