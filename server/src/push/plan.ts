/**
 * Reine Logik der Push-Mitteilungen (ohne Netzwerk/DB): welche Mitteilungen wann fällig sind.
 *
 * Aus dem Planer-Dokument werden „Kandidaten“ mit Zeitpunkt (`at`) und Ablauf (`until`) berechnet. Das ist der
 * teure Teil (Dokument lesen und auswerten) und wird je Dokumentversion zwischengespeichert (siehe send.ts); jeder
 * Cron-Lauf filtert danach nur noch die fälligen Kandidaten.
 */
import type { Block, Data, Source } from '../types';
import { addDays, parseIso, todayIn, wallToUtc, weekdayOf, weekStartOf } from '../time';
import { blockAlarms, eventAlarms, sourceOf, sourceTitle } from '../ics/generate';
import { eventOccurrences, isWritableBlock } from '../apple/plan';

export type PushKind = 'reminder' | 'missed' | 'briefing' | 'weekly' | 'test';

/**
 * Kanal der Erinnerungen – automatisch, nicht einstellbar: Ist der Apple-Abgleich eingerichtet (APPLE_ID +
 * APPLE_APP_PASSWORD) und eingeschaltet, kommen Erinnerungen als VALARM über Apple Kalender und nicht per Push
 * (sonst doppelt). Andernfalls kommen sie per Push (auf Geräten mit aktivem Push) bzw. in der App.
 * Das frühere `settings.notify.channel` wird ignoriert.
 */
export type ReminderChannel = 'push' | 'apple';
export const reminderChannel = (appleActive: boolean): ReminderChannel => (appleActive ? 'apple' : 'push');

export interface NotifySettings {
  /** Erinnerungen über Push oder Apple Kalender (siehe reminderChannel). */
  channel: ReminderChannel;
  /** „Block verpasst – neu planen?“ (Standard an). */
  missed: boolean;
  /** Morgen-Briefing (Standard aus) um `briefingAt` (Minuten ab Mitternacht, Zeitzone des Servers). */
  briefing: boolean;
  briefingAt: number;
  /** Wochenhinweis zu den Zielen (Standard aus), sonntags um WEEKLY_AT. */
  weekly: boolean;
  /** Ruhezeit [quietFrom, quietTo) in Minuten; gleich oder fehlend = keine. Darf über Mitternacht gehen. */
  quietFrom?: number;
  quietTo?: number;
}

export const DEFAULT_BRIEFING_AT = 7 * 60;
/** Wochenhinweis: Sonntag 18:00. */
export const WEEKLY_DAY = 6;
export const WEEKLY_AT = 18 * 60;

const minute = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 1440 ? v : undefined;

/**
 * Einstellungen aus `data.settings.notify` (vom Client, daher streng geprüft). `appleActive`: Apple-Abgleich
 * eingerichtet und eingeschaltet (bestimmt den Kanal der Erinnerungen).
 */
export function notifySettings(settings: Data['settings'] | undefined, appleActive = false): NotifySettings {
  const raw = settings?.notify;
  const n = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const out: NotifySettings = {
    channel: reminderChannel(appleActive),
    missed: n.missed !== false,
    briefing: n.briefing === true,
    briefingAt: minute(n.briefingAt) ?? DEFAULT_BRIEFING_AT,
    weekly: n.weekly === true,
  };
  const qf = minute(n.quietFrom), qt = minute(n.quietTo);
  if (qf !== undefined && qt !== undefined && qf !== qt) { out.quietFrom = qf; out.quietTo = qt; }
  return out;
}

/** Liegt die Uhrzeit (Minuten) in der Ruhezeit? */
export function inQuietHours(s: NotifySettings, min: number): boolean {
  if (s.quietFrom === undefined || s.quietTo === undefined) return false;
  return s.quietFrom < s.quietTo ? min >= s.quietFrom && min < s.quietTo : min >= s.quietFrom || min < s.quietTo;
}

export interface Candidate {
  /** Schlüssel zum Entdoppeln (Tabelle push_sent). */
  key: string;
  /** Mehrere fällige Erinnerungen derselben Gruppe (gleicher Eintrag) → nur die nächste senden. */
  group?: string;
  /** Erinnerung: Minuten vorher (kleinste gewinnt in der Gruppe). */
  alarm?: number;
  kind: PushKind;
  /** Zeitpunkt (UTC-ms), ab dem die Mitteilung fällig ist. */
  at: number;
  /** Danach nicht mehr senden (veraltet). */
  until: number;
  /** Bei Erinnerungen: Beginn (UTC-ms), für „in 10 min“. */
  startsAt?: number;
  title: string;
  body: string;
  /** Tag, den die App beim Antippen öffnet. */
  date: string;
  ref?: { type: 'block' | 'event'; id: string };
  /** Auch in der Ruhezeit senden (Briefing und Wochenhinweis: ausdrücklich zu dieser Zeit gewünscht). */
  quietExempt?: boolean;
}

const MIN = 60_000;
/** Mitteilungen bis zu so viel früher senden (Cron alle 15 min → höchstens 7½ min zu früh oder zu spät). */
export const EARLY_MS = 7.5 * MIN;
/** Neu berechnen spätestens nach dieser Zeit; Kandidaten werden so weit im Voraus berechnet. */
export const REBUILD_MS = 6 * 3600_000;
export const HORIZON_MS = 30 * 3600_000;

export const hm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Datum + Minute (auch 1440 = Mitternacht des Folgetags) in der Zeitzone → UTC-ms. */
export function atUtc(date: string, min: number, tz: string): number {
  const { y, m, d } = parseIso(date);
  return wallToUtc({ y, m, d, h: Math.floor(min / 60), mi: min % 60, s: 0 }, tz);
}

const title = (s: unknown, fallback: string) => {
  const t = typeof s === 'string' ? s.replace(/[\x00-\x1f\x7f]+/g, ' ').trim() : '';
  return (t || fallback).slice(0, 120);
};

/** Abwesenheit an diesem Tag (wie absenceOn/activeEvents in der App). */
function absencesOn(data: Data, date: string): Array<Record<string, unknown>> {
  const list = Array.isArray(data.absences) ? (data.absences as Array<Record<string, unknown>>) : [];
  return list.filter(a => a && typeof a.from === 'string' && typeof a.to === 'string' && a.from <= date && date <= a.to);
}

/** Pause an diesem Tag (Tag selbst oder seine Woche, wie pauseOn in der App). */
export function pausedOn(data: Data, date: string): 'day' | 'week' | undefined {
  const list = Array.isArray(data.pauses) ? data.pauses : [];
  const ws = weekStartOf(date);
  const hit = (kind: string, d: string) => list.some(p => p && typeof p === 'object' && p.kind === kind && p.date === d);
  return hit('day', date) ? 'day' : hit('week', ws) ? 'week' : undefined;
}

interface Occ { event: Source; date: string; start: number; end: number; allDay?: boolean }

/** Feste Termine an einem Tag wie in der App: wöchentliche entfallen bei Urlaub (außer skipRecurring: false). */
function eventsOn(data: Data, occs: Occ[], date: string): Occ[] {
  const skipWeekly = absencesOn(data, date).some(a => a.skipRecurring !== false);
  return occs.filter(o => o.date === date && (!skipWeekly || typeof o.event.date === 'string')).sort((a, b) => a.start - b.start);
}

const plannedOn = (data: Data, date: string) =>
  (Array.isArray(data.blocks) ? data.blocks : []).filter(b => isWritableBlock(b) && b.date === date && b.status === 'planned');

const blockTitle = (data: Data, b: Block) => title(sourceOf(data, b) ? sourceTitle(data, b) : undefined, '(gelöscht)');

function plural(n: number, one: string, many: string) { return `${n} ${n === 1 ? one : many}`; }

/** Text des Morgen-Briefings für einen Tag. */
export function briefingText(data: Data, occs: Occ[], date: string): { title: string; body: string } {
  const away = absencesOn(data, date)[0];
  const all = eventsOn(data, occs, date);
  // Ganztägige stehen gesondert („Ganztägig: …“), nicht als „Zuerst: … um 0:00“
  const allDay = all.filter(o => o.allDay);
  const evs = all.filter(o => !o.allDay);
  const blocks = plannedOn(data, date);
  const items = [
    ...evs.map(e => ({ t: title(e.event.title, 'Termin'), s: e.start })),
    ...blocks.map(b => ({ t: blockTitle(data, b), s: b.start })),
  ].sort((a, b) => a.s - b.s);
  const parts: string[] = [];
  if (away) parts.push(`${title(away.title, 'Urlaub')} – heute wird nichts automatisch geplant.`);
  else if (pausedOn(data, date)) parts.push('Pause – heute wird nichts automatisch geplant.');
  if (allDay.length) parts.push(`Ganztägig: ${allDay.slice(0, 3).map(o => title(o.event.title, 'Termin')).join(', ')}${allDay.length > 3 ? ' …' : ''}.`);
  parts.push(items.length ? `Heute: ${plural(evs.length, 'Termin', 'Termine')}, ${plural(blocks.length, 'Block', 'Blöcke')}.` : 'Heute ist nichts geplant.');
  if (items.length) parts.push(`Zuerst: ${items[0].t} um ${hm(items[0].s)}.`);
  const limit = addDays(date, 3);
  const due = (Array.isArray(data.tasks) ? data.tasks : []).filter(t => t && !t.done && typeof t.deadline === 'string' && t.deadline <= limit);
  if (due.length) parts.push(`${plural(due.length, 'Deadline', 'Deadlines')} bis ${limit.slice(8, 10)}.${limit.slice(5, 7)}.`);
  return { title: 'Guten Morgen', body: parts.join(' ') };
}

const fmtNum = (n: number) => (Math.round(n * 10) / 10).toLocaleString('de-DE');

/** Wochenhinweis: Stand der Ziele der Woche (vereinfachte Zählung wie goalProgress in der App, ohne Übertrag). */
export function weeklyText(data: Data, weekStart: string): { title: string; body: string } | null {
  // Pausierte Woche: bewusst nichts geplant – keine Bilanz offener Ziele
  if (pausedOn(data, weekStart) === 'week') return null;
  const goals = Array.isArray(data.goals) ? data.goals : [];
  const free = Array.isArray(data.settings?.freeDays) ? (data.settings.freeDays as unknown[]) : [];
  const lines: string[] = [];
  let open = 0;
  for (const g of goals.slice(0, 30)) {
    if (!g || typeof g.id !== 'string') continue;
    const kind = g.kind;
    const days = Array.isArray(g.days) ? (g.days as unknown[]).filter(d => !free.includes(d)) : [];
    const target = kind === 'daily' ? days.length : typeof g.target === 'number' ? g.target : 0;
    if (target <= 0) continue;
    let done = 0;
    for (const b of Array.isArray(data.blocks) ? data.blocks : []) {
      if (b?.weekStart !== weekStart || b.status !== 'done' || b.source?.type !== 'goal' || b.source.id !== g.id) continue;
      done += kind === 'hours' ? Math.max(0, b.end - b.start) / 60 : 1;
    }
    if (done + 1e-9 < target) open++;
    lines.push(`${title(g.title, 'Ziel')} ${fmtNum(done)}/${fmtNum(target)}${kind === 'hours' ? ' h' : ''}${done + 1e-9 >= target ? ' ✓' : ''}`);
  }
  if (!lines.length) return null;
  return {
    title: open ? 'Wochenbilanz – noch offen' : 'Wochenbilanz – alle Ziele erreicht',
    body: lines.slice(0, 8).join(' · ') + (lines.length > 8 ? ' …' : ''),
  };
}

/**
 * Alle Mitteilungen mit Zeitpunkt in [now − 3 h, now + HORIZON_MS], die noch nicht abgelaufen sind.
 * Erinnerungen nur bei Kanal 'push' (Apple-Abgleich nicht aktiv, siehe reminderChannel).
 */
export function buildCandidates(data: Data, tz: string, now: number, appleActive = false): Candidate[] {
  const s = notifySettings(data.settings, appleActive);
  const today = todayIn(tz, now);
  const lo = now - 3 * 3600_000, hi = now + HORIZON_MS;
  const out: Candidate[] = [];
  const keep = (c: Candidate) => { if (c.at >= lo && c.at <= hi && c.until > now) out.push(c); };
  const days = [addDays(today, -1), today, addDays(today, 1), addDays(today, 2)];
  const occs: Occ[] = eventOccurrences(data, today).filter(o => o.date >= days[0] && o.date <= days[3]);
  const reminders = s.channel === 'push';
  // App-Einstellung „Verpasstes“ (settings.missedMode): bei 'drop' („Verfällt“) wird nicht nachgeholt – dann kein
  // „neu planen?“. Fehlt/unbekannt = Nachholen (ältere App-Versionen), Text wie bisher.
  // Ziele mit „Fester Rhythmus“ (goal.rhythm.on, siehe CLIENT_CONTRACT.md): Verpasstes verfällt dort immer.
  const dropAll = data.settings?.missedMode === 'drop';
  const rhythmGoals = new Set((Array.isArray(data.goals) ? data.goals : [])
    .filter(g => { const r = (g as { rhythm?: unknown }).rhythm; return !!r && typeof r === 'object' && (r as { on?: unknown }).on === true; })
    .map(g => g.id));
  const drops = (b: Block) => dropAll || (b.source?.type === 'goal' && rhythmGoals.has(b.source.id));

  for (const date of days) {
    for (const b of plannedOn(data, date).concat(s.missed ? missedOn(data, date) : [])) {
      const start = atUtc(date, b.start, tz);
      const end = atUtc(date, Math.max(b.end, b.start + 1), tz);
      const t = blockTitle(data, b);
      const ref = { type: 'block' as const, id: b.id };
      if (b.status === 'planned' && reminders) {
        for (const a of blockAlarms(data, b) ?? []) {
          keep({ key: `r:b:${b.id}:${date}:${b.start}:${a}`, group: `b:${b.id}`, alarm: a, kind: 'reminder', at: start - a * MIN,
            until: start + 5 * MIN, startsAt: start, title: t, body: `um ${hm(b.start)}`, date, ref });
        }
      }
      if (s.missed && !pausedOn(data, date)) {
        keep({ key: `m:${b.id}:${date}:${b.end}`, kind: 'missed', at: end, until: end + 2 * 3600_000,
          ...(drops(b)
            ? { title: `${t} ${hm(b.start)} verpasst`, body: 'Nicht als erledigt markiert – wird nicht nachgeholt, die Woche plant ohne.' }
            : { title: 'Block verpasst – neu planen?', body: `${t} (${hm(b.start)}–${hm(b.end)}) ist nicht als erledigt markiert.` }),
          date, ref });
      }
    }
    if (reminders) {
      for (const o of eventsOn(data, occs, date)) {
        const start = atUtc(date, o.start, tz);
        for (const a of eventAlarms(data, o.event) ?? []) {
          keep({ key: `r:e:${o.event.id}:${date}:${o.start}:${a}`, group: `e:${o.event.id}:${date}`, alarm: a, kind: 'reminder',
            at: start - a * MIN, until: start + 5 * MIN, startsAt: start, title: title(o.event.title, 'Termin'), body: o.allDay ? 'ganztägig' : `um ${hm(o.start)}`,
            date, ref: { type: 'event', id: o.event.id } });
        }
      }
    }
    if (s.briefing) {
      const at = atUtc(date, s.briefingAt, tz);
      if (at + 2 * 3600_000 > now && at <= hi) {
        keep({ key: `b:${date}`, kind: 'briefing', at, until: at + 2 * 3600_000, ...briefingText(data, occs, date), date, quietExempt: true });
      }
    }
    if (s.weekly && weekdayOf(date) === WEEKLY_DAY) {
      const at = atUtc(date, WEEKLY_AT, tz);
      const ws = weekStartOf(date);
      const w = at + 3 * 3600_000 > now && at <= hi ? weeklyText(data, ws) : null;
      if (w) keep({ key: `w:${ws}`, kind: 'weekly', at, until: at + 3 * 3600_000, ...w, date, quietExempt: true });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** Bereits als verpasst markierte Blöcke (die App markiert vergangene geplante Blöcke selbst als „missed“). */
const missedOn = (data: Data, date: string) => (pausedOn(data, date) ? [] // pausierter Tag: kein „verpasst“
  : (Array.isArray(data.blocks) ? data.blocks : []).filter(b => isWritableBlock(b) && b.date === date && b.status === 'missed'));

/** „in 10 min“ / „jetzt“ für Erinnerungen. */
export function inText(startsAt: number, now: number): string {
  const m = Math.round((startsAt - now) / MIN);
  if (m <= 0) return 'jetzt';
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h >= 24) return `in ${plural(Math.round(m / 1440), 'Tag', 'Tagen')}`;
  return `in ${h} h${r ? ` ${r} min` : ''}`;
}

/**
 * Fällige Mitteilungen eines Laufs: Zeitpunkt erreicht (bis EARLY_MS früher), nicht abgelaufen, nicht schon
 * gesendet, nicht in der Ruhezeit (außer Briefing/Wochenhinweis). Je Eintrag nur die nächste Erinnerung; die
 * übrigen fälligen Erinnerungen desselben Eintrags werden mit als gesendet markiert (`alsoMark`).
 */
export function selectDue(cands: Candidate[], now: number, sent: Set<string>, quiet: boolean): { due: Candidate[]; alsoMark: string[] } {
  // Schon eine nähere Erinnerung desselben Eintrags gesendet → frühere (größere Vorlaufzeit) nicht mehr nachholen
  const sentAlarm = new Map<string, number>();
  for (const c of cands) {
    if (c.group && sent.has(c.key)) sentAlarm.set(c.group, Math.min(sentAlarm.get(c.group) ?? Infinity, c.alarm ?? 0));
  }
  const ready = cands.filter(c => c.at - EARLY_MS <= now && now < c.until && !sent.has(c.key) && (!quiet || c.quietExempt) &&
    !(c.group && (c.alarm ?? 0) >= (sentAlarm.get(c.group) ?? Infinity)));
  const best = new Map<string, Candidate>();
  const due: Candidate[] = [];
  const alsoMark: string[] = [];
  for (const c of ready) {
    if (!c.group) { due.push(c); continue; }
    const cur = best.get(c.group);
    if (!cur) best.set(c.group, c);
    else if ((c.alarm ?? 0) < (cur.alarm ?? 0)) { alsoMark.push(cur.key); best.set(c.group, c); }
    else alsoMark.push(c.key);
  }
  due.push(...best.values());
  return { due: due.sort((a, b) => a.at - b.at), alsoMark };
}

export interface PushMessage {
  title: string;
  body: string;
  /** Gleicher Tag ersetzt eine ältere Mitteilung auf dem Gerät. */
  tag: string;
  kind: PushKind;
  /** Tag, den die App beim Antippen öffnet. */
  date?: string;
  block?: string;
  event?: string;
  /** Anzahl zusammengefasster Mitteilungen. */
  count?: number;
}

const toMessage = (c: Candidate, now: number): PushMessage => ({
  title: c.title,
  body: c.kind === 'reminder' && c.startsAt !== undefined ? `${c.body} (${inText(c.startsAt, now)})` : c.body,
  tag: c.kind === 'reminder' || c.kind === 'missed' ? `${c.kind}:${c.ref?.id ?? c.key}` : c.kind,
  kind: c.kind,
  date: c.date,
  ...(c.ref?.type === 'block' ? { block: c.ref.id } : c.ref?.type === 'event' ? { event: c.ref.id } : {}),
});

/** Alle fälligen Mitteilungen eines Laufs zu einer Nachricht je Gerät zusammenfassen. */
export function combine(due: Candidate[], now: number): PushMessage | null {
  if (!due.length) return null;
  if (due.length === 1) return toMessage(due[0], now);
  const msgs = due.map(c => toMessage(c, now));
  const lines = msgs.slice(0, 5).map(m => `${m.title}: ${m.body}`);
  if (msgs.length > 5) lines.push(`… und ${msgs.length - 5} weitere`);
  const first = msgs[0];
  return { title: `AllPlan – ${msgs.length} Mitteilungen`, body: lines.join('\n'), tag: 'batch', kind: first.kind, date: first.date,
    ...(first.block ? { block: first.block } : {}), ...(first.event ? { event: first.event } : {}), count: msgs.length };
}

/** Nachricht als JSON; zu lange Texte werden gekürzt (ein Datensatz fasst knapp 4 kB). */
export function encodeMessage(m: PushMessage): Uint8Array {
  const enc = new TextEncoder();
  let msg = { ...m, title: m.title.slice(0, 200), body: m.body.slice(0, 1500) };
  let bytes = enc.encode(JSON.stringify(msg));
  while (bytes.length > 3000 && msg.body.length > 20) {
    msg = { ...msg, body: `${msg.body.slice(0, Math.floor(msg.body.length * 0.7))} …` };
    bytes = enc.encode(JSON.stringify(msg));
  }
  return bytes;
}
