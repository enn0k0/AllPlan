import { weekStartOf } from './time';
import { Block, Data, ID } from './types';

/**
 * Auswertungen über den gesamten Verlauf: archivierte Wochen (data.history) plus aktuelle Blöcke.
 * Grundlage z. B. für ein künftiges Belohnungssystem („10 h Projekt → Film“).
 */

const isDone = (b: Block, id: ID) => b.status === 'done' && b.source.id === id;

/**
 * Erledigte Minuten einer Quelle (Ziel oder Aufgabe, per id) im Zeitraum [fromDate, toDate] (beide optional, inklusive).
 * Blöcke zählen nach ihrem Datum. Archivierte Wochen haben nur Wochenauflösung: Sie zählen, wenn ihr Montag
 * in [Montag von fromDate, toDate] liegt.
 */
export function doneMinutes(data: Pick<Data, 'blocks' | 'history'>, sourceId: ID, fromDate?: string, toDate?: string): number {
  let sum = 0;
  const fromWs = fromDate ? weekStartOf(fromDate) : undefined;
  for (const w of data.history ?? []) {
    if (fromWs && w.weekStart < fromWs) continue;
    if (toDate && w.weekStart > toDate) continue;
    sum += w.goals[sourceId]?.minutes ?? 0;
    sum += w.tasks[sourceId] ?? 0;
  }
  for (const b of data.blocks) {
    if (!isDone(b, sourceId)) continue;
    if (fromDate && b.date < fromDate) continue;
    if (toDate && b.date > toDate) continue;
    sum += b.end - b.start;
  }
  return sum;
}

/** Erledigte Minuten je Quelle (gesamter Verlauf). */
export function doneMinutesBySource(data: Pick<Data, 'blocks' | 'history'>): Record<ID, number> {
  const out: Record<ID, number> = {};
  const add = (id: ID, m: number) => { if (m) out[id] = (out[id] ?? 0) + m; };
  for (const w of data.history ?? []) {
    for (const [id, g] of Object.entries(w.goals)) add(id, g.minutes);
    for (const [id, m] of Object.entries(w.tasks)) add(id, m);
  }
  for (const b of data.blocks) if (b.status === 'done') add(b.source.id, b.end - b.start);
  return out;
}
