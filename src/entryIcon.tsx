import { Block, ExternalEvent, FixedEvent } from './types';

/**
 * Kleine Typ-Symbole für Kalendereinträge (Woche, Tag, Monat, Jahr …). Alle Einträge sehen gleich aus und
 * unterscheiden sich nur in der Farbe; das Symbol vor dem Titel zeigt die Art.
 */
export type EntryIconKind = 'series' | 'goal' | 'rhythm' | 'task' | 'task-done' | 'project' | 'apple';

export interface EntryIconInfo {
  kind: EntryIconKind;
  glyph: string;
  /** Vorlesetext (aria-label/title) */
  label: string;
}

export const ENTRY_ICONS: Record<EntryIconKind, EntryIconInfo> = {
  series: { kind: 'series', glyph: '↻', label: 'Wiederkehrender Termin' },
  goal: { kind: 'goal', glyph: '◎', label: 'Ziel' },
  // Block eines Ziels mit „Fester Rhythmus“ (fester Platz, jede Woche gleich; Block.slot)
  rhythm: { kind: 'rhythm', glyph: '↻', label: 'Fester Rhythmus' },
  task: { kind: 'task', glyph: '☐', label: 'Aufgabe' },
  'task-done': { kind: 'task-done', glyph: '☑', label: 'Aufgabe erledigt' },
  project: { kind: 'project', glyph: '▤', label: 'Projektaufgabe' },
  apple: { kind: 'apple', glyph: '🍎', label: 'Apple Kalender' },
};

/** Was ein Eintrag mindestens mitbringen muss (passt zu `Item` aus DayColumn). */
export type EntryLike =
  | { kind: 'event'; ev: FixedEvent }
  | { kind: 'block'; b: Pick<Block, 'source' | 'status'> & Partial<Pick<Block, 'slot'>> }
  | { kind: 'external'; x: ExternalEvent };

export interface EntryIconOptions {
  /** Einstellung „Apple-Termine hervorheben“ (settings.highlightApple) */
  highlightApple?: boolean;
  /** UIDs wiederkehrender Apple-Termine, siehe recurringExternal() */
  recurringExternal?: ReadonlySet<string>;
}

/** Typ-Symbole eines Eintrags in Anzeigereihenfolge (leer = keins, z. B. einmaliger Termin). */
export function entryIcons(e: EntryLike, opts: EntryIconOptions = {}): EntryIconInfo[] {
  switch (e.kind) {
    case 'event':
      return e.ev.date || !e.ev.weekdays?.length ? [] : [ENTRY_ICONS.series];
    case 'block':
      if (e.b.source.type === 'goal') return e.b.slot ? [ENTRY_ICONS.goal, ENTRY_ICONS.rhythm] : [ENTRY_ICONS.goal];
      if (e.b.source.type === 'project' && e.b.status !== 'done') return [ENTRY_ICONS.project];
      return [e.b.status === 'done' ? ENTRY_ICONS['task-done'] : ENTRY_ICONS.task];
    case 'external': {
      const out: EntryIconInfo[] = [];
      if (opts.recurringExternal?.has(e.x.uid)) out.push(ENTRY_ICONS.series);
      if (opts.highlightApple) out.push(ENTRY_ICONS.apple);
      return out;
    }
  }
}

/**
 * Apple-Termine, die zu einer Serie gehören: dieselbe UID mit mindestens zwei verschiedenen Vorkommen
 * (id = "<uid>|<Vorkommen-Schlüssel>|<date>"). Ein mehrtägiger Einzeltermin hat nur einen Vorkommen-Schlüssel.
 */
export function recurringExternal(external: readonly ExternalEvent[] = []): Set<string> {
  const keys = new Map<string, string>();
  const out = new Set<string>();
  for (const x of external) {
    const parts = x.id.split('|');
    const key = parts.length >= 3 ? parts.slice(1, -1).join('|') : x.id;
    const seen = keys.get(x.uid);
    if (seen === undefined) keys.set(x.uid, key);
    else if (seen !== key) out.add(x.uid);
  }
  return out;
}

/** Kleines Symbol vor dem Titel; mehrere Symbole hintereinander. */
export function EntryIcon({ icons }: { icons: readonly EntryIconInfo[] }) {
  if (!icons.length) return null;
  return (
    <>
      {icons.map(i => (
        <i key={i.kind} className={`ei ei-${i.kind}`} role="img" aria-label={i.label} title={i.label}>{i.glyph}</i>
      ))}
    </>
  );
}
