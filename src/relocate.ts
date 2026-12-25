import { absenceOn, activeEvents, blockSource, CalEvent, eventSpan, Issue, titleOf } from './scheduler';
import { Block, Data } from './types';
import { fmtDay, minToHm, Now } from './time';

/** Wie lange ein Hinweis „Block … verschoben“ im Assistenten steht (ms). */
export const MOVE_HINT_MS = 30 * 60_000;

const at = (b: Pick<Block, 'date' | 'start'>) => `${fmtDay(b.date)} ${minToHm(b.start)}`;
const sameTime = (a: Block, b: Block) => a.date === b.date && a.start === b.start && a.end === b.end;
const sameSrc = (a: Block, b: Block) => a.source.type === b.source.type && a.source.id === b.source.id;
const live = (b: Block) => b.status === 'planned' || b.status === 'done';

/** Grund in zwei Fällen: „weil dort jetzt … liegt“ (nom) bzw. „musste … weichen“ (dat). */
type Reason = { nom: string; dat: string } | { away: true };

/**
 * Welche automatisch geplanten Blöcke mussten zwischen `before` und `after` weichen – und warum? Ein Block „musste
 * weichen“, wenn er (nicht fixiert, noch nicht begonnen) in `after` nicht mehr an seiner Stelle liegt und dort jetzt
 * etwas Neues liegt: ein (neuer oder verschobener) Apple-Termin oder fester Termin, ein dorthin gezogener bzw. neu
 * angelegter Block oder Urlaub. Neu verteilte Blöcke ohne solchen Grund (z. B. nach dem Kürzen eines Blocks desselben
 * Ziels) werden nicht gemeldet. Ergebnis: je Block eine Zeile für den Assistenten.
 */
export function relocations(before: Data, after: Data, now: Now): Issue[] {
  const out: Issue[] = [];
  const buf = after.settings.buffer;
  const afterById = new Map(after.blocks.map(b => [b.id, b]));
  const beforeById = new Map(before.blocks.map(b => [b.id, b]));
  const evKey = (e: CalEvent) => { const s = eventSpan(e); return `${e.id}|${s.start}|${s.end}`; };
  const evBefore = new Map<string, Set<string>>();
  const eventsBefore = (date: string) => {
    if (!evBefore.has(date)) evBefore.set(date, new Set(activeEvents(before, date).map(evKey)));
    return evBefore.get(date)!;
  };
  const hits = (a: { start: number; end: number }, b: Block) => a.start < b.end + buf && b.start - buf < a.end;
  const usedDest = new Set<string>();

  for (const b of before.blocks) {
    if (b.status !== 'planned' || b.locked) continue;
    if (b.date < now.date || (b.date === now.date && b.start <= now.min)) continue;
    if (!blockSource(after, b)) continue;
    const same = afterById.get(b.id);
    if (same && same.status === 'planned' && sameTime(same, b)) continue;
    if (after.blocks.some(x => x.status === 'planned' && sameSrc(x, b) && sameTime(x, b))) continue;

    let reason: Reason | null = null;
    if (absenceOn(after, b.date) && !absenceOn(before, b.date)) reason = { away: true };
    if (!reason) {
      const e = activeEvents(after, b.date).find(e => hits(eventSpan(e), b) && !eventsBefore(b.date).has(evKey(e)));
      if (e) reason = e.ext
        ? { nom: `der Apple-Termin „${e.title}“`, dat: `dem Apple-Termin „${e.title}“` }
        : { nom: `der Termin „${e.title}“`, dat: `dem Termin „${e.title}“` };
    }
    if (!reason) {
      const x = after.blocks.find(x => x.id !== b.id && x.date === b.date && live(x) && hits(x, b)
        && (x.locked || x.status === 'done') && (() => { const o = beforeById.get(x.id); return !o || !sameTime(o, x); })());
      if (x) { const t = `„${titleOf(after, x)}“`; reason = { nom: t, dat: `dem Block ${t}` }; }
    }
    if (!reason) continue;

    // Wohin? Bevorzugt derselbe Block (gleiche id), sonst ein neuer Block derselben Quelle.
    let dest: Block | undefined = same && same.status === 'planned' && sameSrc(same, b) && !sameTime(same, b) ? same : undefined;
    if (!dest) dest = after.blocks.find(x => x.status === 'planned' && sameSrc(x, b) && !usedDest.has(x.id)
      && !before.blocks.some(o => o.id === x.id && sameTime(o, x)));
    const title = titleOf(after, b);
    if (dest) {
      usedDest.add(dest.id);
      const why = 'away' in reason ? 'dort jetzt Urlaub ist' : `dort jetzt ${reason.nom} liegt`;
      out.push({ level: 'info', text: `Block „${title}“ verschoben (${at(b)} → ${at(dest)}), weil ${why}.` });
    } else if (b.slot) {
      // Fester Rhythmus: fällt diese Woche aus – das sagt die ruhige Zeile „…-Platz fällt diese Woche aus“ (analyze)
      continue;
    } else {
      const why = 'away' in reason ? 'wegen Urlaub weichen' : `${reason.dat} weichen`;
      out.push({ level: 'warn', text: `Block „${title}“ (${at(b)}) musste ${why} und passt diese Woche nicht mehr in den Plan.` });
    }
  }
  return out.filter((x, i) => out.findIndex(y => y.text === x.text) === i);
}
