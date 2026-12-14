import { Block, Data } from './types';
import { Now } from './time';
import { groupOf, reflowGroup } from './goalgroup';

/**
 * Darf ein Block per Ziehen, Länge ändern oder Drehrad verschoben werden? Geplante und verpasste Blöcke ja –
 * auch in der Vergangenheit: Ein in die Vergangenheit gezogener Block wird beim Neuplanen „verpasst“ und muss sich
 * trotzdem zurückziehen bzw. in der Länge ändern lassen. Erledigte und verschobene Blöcke bleiben unverändert.
 */
export const reschedulable = (b: Pick<Block, 'status'>) => b.status === 'planned' || b.status === 'missed';

/** Verpasst → wieder geplant, wenn der Block jetzt in der Zukunft endet. */
const revive = (b: Block, now: Now): Block => {
  const future = b.date > now.date || (b.date === now.date && b.end > now.min);
  return b.status === 'missed' && future ? { ...b, status: 'planned' } : b;
};

/**
 * Block an eine neue Zeit legen (fixiert). Ein verpasster Block, der wieder in der Zukunft endet, gilt wieder als
 * geplant; einer, der in der Vergangenheit endet, wird beim Neuplanen (planWeek) als verpasst markiert.
 * Teil eines Zielblocks mit Aufgaben („Block im Block“): die anderen Teile ordnen sich neu (siehe goalgroup.ts).
 */
export function rescheduleBlock(d: Data, id: string, at: { date: string; start: number; end: number }, now: Now): Data {
  const flow = reflowGroup(d.blocks, id, at);
  if (flow) {
    // alle alten Teile der Gruppe ersetzen (auch zusammengefasste, deren id wegfällt)
    const grpIds = new Set((groupOf(d.blocks, id) ?? []).map(b => b.id));
    return { ...d, blocks: [...d.blocks.filter(b => !grpIds.has(b.id)), ...flow.map(b => revive(b, now))] };
  }
  return { ...d, blocks: d.blocks.map(b => (b.id !== id ? b : revive({ ...b, ...at, locked: true }, now))) };
}
