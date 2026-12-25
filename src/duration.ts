/**
 * Dauer-Eingaben: überall dort, wo eine Dauer eingetippt wird, sind mehrere Schreibweisen erlaubt.
 *
 * Minutenfeld (unit 'min'):  „90“ = 90 min · „1,5“ / „1.5“ = 1½ h · „1:30“ = 1 h 30 · „1h30“, „1 h 30 min“, „2h“, „45 min“
 * Stundenfeld (unit 'h'):    „6“ / „1,5“ / „1.5“ = Stunden · „1:30“ = 1 h 30 · „90 min“ = 1½ h · „1h30“
 *
 * Ganze Zahlen ohne Einheit zählen also in der Einheit des Feldes; Kommazahlen und „h:mm“ sind in einem
 * Minutenfeld immer Stunden (90 Minuten als „1,5“ zu schreiben ist eindeutig, 1,5 Minuten gibt es nicht).
 */
export type DurationUnit = 'min' | 'h';

/** Eingabe → Minuten (gerundet auf ganze Minuten); null = leer oder nicht lesbar. */
export function parseDuration(text: string, unit: DurationUnit): number | null {
  const s = text.trim().toLowerCase().replace(/,/g, '.').replace(/\s+/g, ' ');
  if (!s) return null;
  const num = '(\\d+(?:\\.\\d+)?|\\.\\d+)';
  let m: RegExpMatchArray | null;
  // h:mm
  if ((m = s.match(/^(\d+):(\d{1,2})$/))) {
    const min = Number(m[2]);
    if (min >= 60) return null;
    return Number(m[1]) * 60 + min;
  }
  // 1h30, 1 h 30 min, 1,5h, 2 std, 1 stunde 15
  if ((m = s.match(new RegExp(`^${num} ?(?:h|std|stunden?)\\.? ?(?:(\\d+) ?(?:m|min|minuten?)?\\.?)?$`)))) {
    const h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    if (min >= 60 && m[2]) return null;
    return Math.round(h * 60 + min);
  }
  // 45 min, 90m
  if ((m = s.match(new RegExp(`^${num} ?(?:m|min|minuten?)\\.?$`)))) return Math.round(Number(m[1]));
  // nackte Zahl
  if ((m = s.match(new RegExp(`^${num}$`)))) {
    const n = Number(m[1]);
    if (unit === 'h') return Math.round(n * 60);
    return m[1].includes('.') ? Math.round(n * 60) : n;
  }
  return null;
}

/** Minuten → Text für das Feld: Minutenfeld „90“, Stundenfeld „1,5“ (bzw. „1:20“, wenn es keine glatte Kommazahl ist). */
export function formatDuration(minutes: number | null | undefined, unit: DurationUnit): string {
  if (minutes == null || !Number.isFinite(minutes)) return '';
  if (unit === 'min') return String(Math.round(minutes));
  const h = minutes / 60;
  const r = Math.round(h * 100) / 100;
  if (Math.abs(r * 60 - minutes) < 0.01) return String(r).replace('.', ',');
  return `${Math.floor(minutes / 60)}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;
}
