/**
 * „Fester Rhythmus“ (Goal.rhythm) – Hilfen für Oberfläche und Aktionen. Die Planung selbst steht in scheduler.ts
 * (pickRhythm: Plätze wählen; planCore: Blöcke aus den Plätzen legen; rhythmSkips: ausgefallene Plätze).
 *
 * Ablauf für den Nutzer:
 *  - Schalter „Fester Rhythmus“ am Ziel → beim nächsten Planen wählt der Planer die Plätze einmal (typische Woche)
 *    und speichert sie (Wochentag + Uhrzeit). Jede Woche liegen die Blöcke dann genau dort.
 *  - Ein Termin auf einem Platz verschiebt den Block nur innerhalb desselben Tages; passt nichts, fällt er aus.
 *  - Verpasstes verfällt immer (unabhängig von der Einstellung „Verpasstes“).
 *  - Block verschoben → im Popup „Als festen Platz übernehmen“ (sonst gilt die Verschiebung nur diese Woche).
 *  - Im Zielformular lassen sich die Plätze bearbeiten, hinzufügen, entfernen oder neu wählen lassen.
 */
import { Block, Data, Goal, RhythmSlot } from './types';
import { goalDays, rhythmSlots, sortSlots } from './scheduler';
import { fmtDuration, minToHm, uid, WEEKDAYS, weekdayOf } from './time';

/** „Di 18:00–19:00“ */
export const slotLabel = (s: Pick<RhythmSlot, 'weekday' | 'start' | 'end'>) => `${WEEKDAYS[s.weekday]} ${minToHm(s.start)}–${minToHm(s.end)}`;

/** Wie viele Plätze das Ziel braucht: Anzahl (sessions), erlaubte Tage (daily); bei Stunden-Zielen null (Summe zählt). */
export function slotsNeeded(g: Goal, freeDays: number[] = []): number | null {
  if (g.kind === 'sessions') return Math.max(0, Math.round(g.target));
  if (g.kind === 'daily') return new Set(goalDays(g, freeDays)).size;
  return null;
}

/**
 * Hinweis, wenn die Plätze nicht zum Ziel passen (z. B. „4 Plätze für 3× pro Woche“). Die Plätze bleiben trotzdem
 * maßgeblich – der Hinweis erklärt nur, warum mehr oder weniger geplant wird. null = passt.
 */
export function slotMismatch(g: Goal, slots: RhythmSlot[], freeDays: number[] = []): string | null {
  const n = slots.length;
  const plaetze = n === 1 ? '1 Platz' : `${n} Plätze`;
  if (g.kind === 'hours') {
    const total = slots.reduce((s, x) => s + x.end - x.start, 0);
    const want = Math.round(g.target * 60);
    return total === want ? null : `${plaetze} mit zusammen ${fmtDuration(total)} für ${fmtDuration(want)} pro Woche`;
  }
  const need = slotsNeeded(g, freeDays)!;
  if (n === need) return null;
  return g.kind === 'sessions' ? `${plaetze} für ${need}× pro Woche` : `${plaetze} für täglich (${need} Tage)`;
}

/** Platz eines Rhythmus-Blocks (null = kein Rhythmus-Block bzw. Platz existiert nicht mehr). */
export function slotOfBlock(d: Data, b: Block): { goal: Goal; slot: RhythmSlot } | null {
  if (b.source.type !== 'goal' || !b.slot) return null;
  const goal = d.goals.find(g => g.id === b.source.id);
  const slot = goal && rhythmSlots(goal)?.find(s => s.id === b.slot);
  return goal && slot ? { goal, slot } : null;
}

/** Liegt der Block nicht (mehr) auf seinem Platz (anderer Wochentag oder andere Uhrzeit)? */
export const offSlot = (b: Block, s: RhythmSlot) => weekdayOf(b.date) !== s.weekday || b.start !== s.start || b.end !== s.end;

/**
 * Knopf „Als festen Platz übernehmen“: für geplante Rhythmus-Blöcke, die selbst verschoben wurden (fixiert) und nicht
 * mehr auf ihrem Platz liegen.
 */
export function canAdopt(d: Data, b: Block): boolean {
  const x = slotOfBlock(d, b);
  return !!x && b.status === 'planned' && !!b.locked && offSlot(b, x.slot);
}

/**
 * „Als festen Platz übernehmen“: Der Platz des Blocks bekommt dessen Wochentag und Uhrzeit – ab jetzt jede Woche. Der
 * Block selbst bleibt, wie er ist. Der Fingerabdruck der Plätze bleibt (es wird nicht neu gewählt).
 */
export function adoptSlot(d: Data, blockId: string): Data {
  const b = d.blocks.find(x => x.id === blockId);
  const x = b && slotOfBlock(d, b);
  if (!b || !x) return d;
  const slots = sortSlots(x.goal.rhythm!.slots!.map(s => (s.id === x.slot.id ? { ...s, weekday: weekdayOf(b.date), start: b.start, end: b.end } : s)));
  return { ...d, goals: d.goals.map(g => (g.id === x.goal.id ? { ...g, rhythm: { ...g.rhythm!, slots } } : g)) };
}

/** Neuer Platz im Formular: erster erlaubter Tag ohne Platz (sonst Montag), 18:00, Länge einer Einheit. */
export function newSlot(g: Goal, slots: RhythmSlot[]): RhythmSlot {
  const days = g.days.length ? g.days : [0, 1, 2, 3, 4, 5, 6];
  const weekday = days.find(w => !slots.some(s => s.weekday === w)) ?? days[0];
  const len = Math.max(15, Math.round(g.sessionMinutes) || 60);
  const start = Math.min(18 * 60, 24 * 60 - len);
  return { id: uid(), weekday, start, end: start + len };
}
