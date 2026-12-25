/**
 * „Neu planen…“ (Menü in der Wochenansicht): geplante Blöcke zurücksetzen und neu verteilen bzw. Tage/Wochen leeren.
 *
 *  - Woche neu planen: In der angezeigten Woche fallen alle offenen Blöcke weg, die noch nicht begonnen haben (in der
 *    laufenden Woche also „ab jetzt“, in einer künftigen die ganze Woche) – auch selbst verschobene/fixierte
 *    (`locked`), verlängerte (`extra` entfällt), geteilte Teile und Fokusblöcke. Danach plant der Planer (über
 *    `update` → plan) frisch: Ohne die bisherigen Blöcke hat er keine Erinnerung an die alte Verteilung (keine
 *    bisherigen Uhrzeiten, keine wiederverwendeten ids), legt also neu wie beim ersten Planen der Woche ab jetzt.
 *    Die neuen Blöcke sind ab dann der „bisherige Plan“, den das normale Neuplanen (alle 30 s) stabil hält.
 *  - Ein Ziel neu planen: dasselbe nur für die Blöcke eines Ziels (auch der Fokuszeit) in dieser Woche.
 *  - Fester Rhythmus (Goal.rhythm): „Woche neu planen“ legt die Blöcke wieder aus den gespeicherten Plätzen (es wählt
 *    nicht neu); „Ein Ziel neu planen“ wählt bei einem Rhythmus-Ziel auch die Plätze neu (gelten dann jede Woche).
 *  - Nur leeren: Tag bzw. Woche leeren und pausieren (`data.pauses`, siehe Pause in types.ts). Der Planer legt dort
 *    nichts hin, bis die Pause aufgehoben wird (pauseOn in scheduler.ts).
 *
 * Immer: Erledigte, verpasste und schon begonnene Blöcke bleiben (Fortschritt und Verlauf stimmen weiter), feste
 * Termine, Apple-Termine und Fokus-Einheiten werden nie angefasst. Weil verpasste Blöcke bleiben, behandelt das anschließende
 * Neuplanen sie wie sonst auch nach der Einstellung „Verpasstes“ (Settings.missedMode: nachholen, sanft nachholen
 * oder verfallen lassen). Entfernte Blöcke verschwinden beim nächsten
 * Abgleich auch aus Apple Kalender (wie jeder gelöschte Block). Alle Aktionen sind normale Nutzeränderungen (`update`)
 * und damit mit ↶ rückgängig zu machen – auch das Pausieren (Blöcke und Pause kommen zusammen zurück).
 */
import { Block, Data, ID, Pause } from './types';
import { pauseOn, plannedGoals, rhythmOn, weekDays, weekPause } from './scheduler';
import { addDays, fmtDay, Now, weekStartOf } from './time';
import { archiveCutoff } from './archive';

/** Wird der Block beim Neu planen bzw. Leeren entfernt? Offen (geplant/verschoben) und noch nicht begonnen. */
export function resettable(b: Block, now: Now): boolean {
  if (b.status !== 'planned' && b.status !== 'skipped') return false;
  return b.date > now.date || (b.date === now.date && b.start > now.min);
}

/** Lässt sich die Woche noch ändern? Vergangene Wochen bleiben, wie sie sind. */
export const editableWeek = (ws: string, now: Now) => ws >= weekStartOf(now.date);

/** Was eine Aktion entfernen würde. */
export type ResetScope =
  | { kind: 'week'; ws: string }
  | { kind: 'goal'; ws: string; goalId: ID }
  | { kind: 'day'; date: string };

const inScope = (b: Block, s: ResetScope) =>
  s.kind === 'day' ? b.date === s.date
    : b.weekStart === s.ws && (s.kind === 'week' || (b.source.type === 'goal' && b.source.id === s.goalId));

/** Blöcke, die im Bereich entfernt würden. */
export function affected(d: Data, s: ResetScope, now: Now): Block[] {
  return d.blocks.filter(b => inScope(b, s) && resettable(b, now));
}

export interface ResetCount {
  /** entfernte Blöcke */
  n: number;
  /** davon selbst verschoben bzw. fixiert (auch geteilte Teile und Fortsetzungen), ohne verlängerte */
  locked: number;
  /** davon verlängert (zusätzliche Fokuszeit, `extra`) */
  extended: number;
}

export function countOf(bs: Block[]): ResetCount {
  const extended = bs.filter(b => (b.extra ?? 0) > 0).length;
  const locked = bs.filter(b => b.locked && !((b.extra ?? 0) > 0)).length;
  return { n: bs.length, locked, extended };
}

const blocks = (n: number) => (n === 1 ? '1 Block' : `${n} Blöcke`);

/** „12 Blöcke werden entfernt“ samt „(davon 2 selbst verschoben/fixiert, 1 verlängert)“. */
export function removedText(c: ResetCount, verb = 'entfernt und neu verteilt'): string {
  if (!c.n) return '';
  const of = [c.locked && `${c.locked} selbst verschoben/fixiert`, c.extended && `${c.extended} verlängert`].filter(Boolean).join(', ');
  return `${blocks(c.n)} ${c.n === 1 ? 'wird' : 'werden'} ${verb}${of ? ` (davon ${of})` : ''}.`;
}

/** Entfernt die Blöcke des Bereichs (ohne neu zu planen – das macht `update` mit plan). */
function remove(d: Data, s: ResetScope, now: Now): Data {
  const gone = new Set(affected(d, s, now).map(b => b.id));
  return gone.size ? { ...d, blocks: d.blocks.filter(b => !gone.has(b.id)) } : d;
}

/**
 * „Woche neu planen“ (ohne goalId) bzw. „Ein Ziel neu planen“: offene Blöcke entfernen. Gibt immer einen neuen Stand
 * zurück (auch ohne Blöcke), damit `update` neu plant und einen Rückgängig-Schritt anlegt.
 */
export function resetWeek(d: Data, ws: string, now: Now, goalId?: ID): Data {
  if (!editableWeek(ws, now)) return d;
  const out = remove(d, goalId ? { kind: 'goal', ws, goalId } : { kind: 'week', ws }, now);
  // Ein Rhythmus-Ziel neu planen: Plätze verwerfen, der Planer wählt sie neu
  if (goalId && d.goals.some(g => g.id === goalId && rhythmOn(g)))
    return { ...out, goals: out.goals.map(g => (g.id === goalId ? { ...g, rhythm: { on: true } } : g)) };
  return out === d ? { ...d } : out;
}

/** Pausen ohne veraltete (älter als der Verlauf mit einzelnen Blöcken, siehe archive.ts). */
const fresh = (ps: Pause[], now: Now) => ps.filter(p => p.date >= archiveCutoff(now.date));

/** „Tag leeren“: offene Blöcke des Tags entfernen und den Tag pausieren. Nur heute und künftige Tage. */
export function pauseDay(d: Data, date: string, now: Now): Data {
  if (date < now.date) return d;
  const id = `day:${date}`;
  const ps = fresh((d.pauses ?? []).filter(p => p.id !== id), now);
  return { ...remove(d, { kind: 'day', date }, now), pauses: [...ps, { id, kind: 'day', date }] };
}

/** „Woche pausieren“: offene Blöcke der Woche entfernen, die ganze Woche pausieren (Tagespausen darin entfallen). */
export function pauseWeek(d: Data, ws: string, now: Now): Data {
  if (!editableWeek(ws, now)) return d;
  const id = `week:${ws}`;
  const end = addDays(ws, 6);
  const ps = fresh((d.pauses ?? []).filter(p => p.id !== id && !(p.kind === 'day' && p.date >= ws && p.date <= end)), now);
  return { ...remove(d, { kind: 'week', ws }, now), pauses: [...ps, { id, kind: 'week', date: ws }] };
}

/** „Pause aufheben“: danach plant der Planer dort wieder normal. */
export function releasePause(d: Data, id: ID): Data {
  if (!(d.pauses ?? []).some(p => p.id === id)) return d;
  return { ...d, pauses: (d.pauses ?? []).filter(p => p.id !== id) };
}

/** Pausen, die die Woche ws betreffen (Wochenpause zuerst, dann Tage). */
export function pausesIn(d: Data, ws: string): Pause[] {
  const end = addDays(ws, 6);
  const w = weekPause(d, ws);
  return [...(w ? [w] : []), ...(d.pauses ?? []).filter(p => p.kind === 'day' && p.date >= ws && p.date <= end).sort((a, b) => a.date.localeCompare(b.date))];
}

/** Bezeichnung einer Pause, z. B. „Mi 23.12.“ bzw. „ganze Woche“. */
export const pauseLabel = (p: Pause) => (p.kind === 'week' ? 'ganze Woche' : fmtDay(p.date));

/** Tage der Woche, die sich leeren lassen: ab heute, nicht schon pausiert. */
export function pausableDays(d: Data, ws: string, now: Now): string[] {
  return weekDays(ws).filter(x => x >= now.date && !pauseOn(d, x));
}

/** Ziele mit eigenen Blöcken (inkl. Fokuszeit) für „Ein Ziel neu planen…“. */
export const resetGoals = (d: Data) => plannedGoals(d);

/** Aktionen des Menüs (für Vorschau, Bestätigung und Ausführung). */
export type ReplanAction =
  | { type: 'week' }
  | { type: 'goal'; goalId: ID }
  | { type: 'pauseDay'; date: string }
  | { type: 'pauseWeek' }
  | { type: 'release'; id: ID };

/** Führt eine Aktion für die Woche ws aus (Daten vor dem Neuplanen; `update` plant danach). */
export function applyAction(d: Data, a: ReplanAction, ws: string, now: Now): Data {
  switch (a.type) {
    case 'week': return resetWeek(d, ws, now);
    case 'goal': return resetWeek(d, ws, now, a.goalId);
    case 'pauseDay': return pauseDay(d, a.date, now);
    case 'pauseWeek': return pauseWeek(d, ws, now);
    case 'release': return releasePause(d, a.id);
  }
}

export interface Preview {
  title: string;
  /** Hauptsatz, z. B. „12 Blöcke werden entfernt und neu verteilt (davon 2 selbst verschoben/fixiert, 1 verlängert).“ */
  text: string;
  /** Zusatz (was bleibt, was danach passiert) */
  note: string;
  confirm: string;
  /** Kurze Meldung nach dem Ausführen */
  done: string;
  count: ResetCount;
}

/**
 * Vorschau für die Bestätigung. `plan` (optional): plant einen Stand (wie `update`), um zu zeigen, wie viele Blöcke
 * danach im Bereich liegen.
 */
export function preview(d: Data, a: ReplanAction, ws: string, now: Now, plan?: (x: Data) => Data): Preview {
  const current = ws === weekStartOf(now.date);
  const keep = 'Erledigte und vergangene Blöcke, Termine und Fokus-Einheiten bleiben.';
  const after = (scope: ResetScope) => {
    if (!plan) return '';
    const n = plan(applyAction(d, a, ws, now)).blocks.filter(b => inScope(b, scope) && b.status === 'planned' && resettable(b, now)).length;
    return ` Danach ${n === 1 ? 'ist' : 'sind'} ${blocks(n)} geplant.`;
  };
  if (a.type === 'week' || a.type === 'goal') {
    const g = a.type === 'goal' ? d.goals.find(x => x.id === a.goalId) : undefined;
    const scope: ResetScope = a.type === 'goal' ? { kind: 'goal', ws, goalId: a.goalId } : { kind: 'week', ws };
    const c = countOf(affected(d, scope, now));
    const when = current ? 'ab jetzt' : 'für die ganze Woche';
    const text = c.n ? removedText(c) : 'Keine offenen Blöcke – der Planer verteilt neu, was fehlt.';
    const rhythm = g ? rhythmOn(g) : d.goals.some(rhythmOn);
    const fixed = !rhythm ? '' : g
      ? ' Fester Rhythmus: Die Plätze werden neu gewählt und gelten ab dann jede Woche.'
      : ' Ziele mit festem Rhythmus kommen wieder auf ihre festen Plätze.';
    return {
      title: g ? `„${g.title}“ neu planen` : 'Woche neu planen',
      text: g ? `„${g.title}“: ${text}` : text,
      note: `Der Planer verteilt ${g ? 'das Ziel' : 'die Woche'} ${when} frisch, ohne die bisherige Verteilung.${fixed}${after(scope)} ${keep}`,
      confirm: 'Neu planen',
      done: g ? `„${g.title}“ neu geplant – ↶ macht es rückgängig.` : 'Woche neu geplant – ↶ macht es rückgängig.',
      count: c,
    };
  }
  if (a.type === 'pauseDay') {
    const c = countOf(affected(d, { kind: 'day', date: a.date }, now));
    const day = a.date === now.date ? 'Heute' : fmtDay(a.date);
    return {
      title: a.date === now.date ? 'Heute leeren' : `${fmtDay(a.date)} leeren`,
      text: c.n ? removedText(c, 'entfernt') : 'Keine offenen Blöcke an diesem Tag.',
      note: `${day} bleibt frei, bis du die Pause aufhebst. Die Zeit der Ziele verteilt sich auf die anderen freien Tage. ${keep}`,
      confirm: 'Leeren',
      done: `${day} pausiert – ↶ macht es rückgängig.`,
      count: c,
    };
  }
  if (a.type === 'pauseWeek') {
    const c = countOf(affected(d, { kind: 'week', ws }, now));
    return {
      title: 'Woche pausieren',
      text: c.n ? removedText(c, 'entfernt') : 'Keine offenen Blöcke in dieser Woche.',
      note: `In dieser Woche wird nichts mehr geplant, bis du die Pause aufhebst – und es gibt keine Warnungen zu offenen Zielen. ${keep}`,
      confirm: 'Pausieren',
      done: 'Woche pausiert – ↶ macht es rückgängig.',
      count: c,
    };
  }
  const p = (d.pauses ?? []).find(x => x.id === a.id);
  const what = p?.kind === 'week' ? 'die Woche' : p ? fmtDay(p.date) : 'den Tag';
  return {
    title: 'Pause aufheben',
    text: `Pause aufheben: ${p ? pauseLabel(p) : ''}`.trim(),
    note: `Der Planer plant ${what} danach wieder normal ein.`,
    confirm: 'Pause aufheben',
    done: 'Pause aufgehoben.',
    count: { n: 0, locked: 0, extended: 0 },
  };
}
