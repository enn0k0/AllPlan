import { PALETTE } from './theme';
import { Absence, Data, FixedEvent, Goal, Place, Task, TimeWindow, WINDOW_LABEL } from './types';
import { normPlace } from './places';
import { addDays, fmtDay, fmtDuration, minToHm, Now, toISODate, uid, weekdayOf, WEEKDAYS } from './time';
import { urlaubLabel } from './scheduler';

/** Ergebnis der Schnelleingabe (noch ohne ID; Ziele bekommen ihre Farbe erst beim Übernehmen). */
export type QuickResult =
  | { kind: 'event'; item: Omit<FixedEvent, 'id'> }
  | { kind: 'goal'; item: Omit<Goal, 'id' | 'color'> }
  | { kind: 'task'; item: Omit<Task, 'id'> }
  | { kind: 'absence'; item: Omit<Absence, 'id'> };

const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// Buchstaben-Grenzen, die auch Umlaute korrekt behandeln (\b kennt kein „ä“)
const L = '(?<![\\p{L}\\d])';
const R = '(?![\\p{L}\\d])';

const DAY_NAMES: [string, number][] = [
  ['montag', 0], ['dienstag', 1], ['mittwoch', 2], ['donnerstag', 3], ['freitag', 4], ['samstag', 5], ['sonnabend', 5], ['sonntag', 6],
  ['mo', 0], ['di', 1], ['mi', 2], ['do', 3], ['fr', 4], ['sa', 5], ['so', 6],
];
const WD = '(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag|mo|di|mi|do|fr|sa|so)';
function dayIndex(w: string) {
  const k = w.toLowerCase().replace(/\.$/, '');
  const hit = DAY_NAMES.find(([n]) => n === k) ?? DAY_NAMES.find(([n]) => n.length > 2 && n + 's' === k);
  return hit ? hit[1] : -1;
}

const re = (src: string) => new RegExp(src, 'iu');

const DATE_NUM = '(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4}|\\d{2})?';
const REL = '(übermorgen|uebermorgen|morgen|heute)';
const NEXT = '(?:(nächste[nrs]?|naechste[nrs]?|kommende[nrs]?)\\s+)?';

const WINDOW_WORDS: [RegExp, TimeWindow][] = [
  [re(`${L}(?:morgens|vormittags|früh|frueh)${R}`), 'morning'],
  [re(`${L}(?:nachmittags|mittags)${R}`), 'afternoon'],
  [re(`${L}(?:abends|nachts)${R}`), 'evening'],
];

const FILLER = new Set(['am', 'um', 'von', 'ab', 'bis', 'jeden', 'jede', 'jedes', 'jeweils', 'immer', 'und', ',', 'für', 'fuer', 'je', 'à', 'ca', 'ca.', 'etwa', 'zum', 'spätestens', 'insgesamt', '-', '–', '&', '+', '/']);
const MARK = '§';

/** Nächstes Vorkommen eines Wochentags ab heute (heute eingeschlossen). */
function nextWeekday(today: string, wd: number, skipToday = false) {
  let diff = (wd - weekdayOf(today) + 7) % 7;
  if (diff === 0 && skipToday) diff = 7;
  return addDays(today, diff);
}

function numDate(today: string, d: string, m: string, y?: string): string | null {
  const day = +d, mon = +m;
  if (mon < 1 || mon > 12 || day < 1 || day > 31) return null;
  let year = y ? (y.length === 2 ? 2000 + +y : +y) : +today.slice(0, 4);
  const mk = (yy: number) => {
    const dt = new Date(yy, mon - 1, day);
    return dt.getMonth() === mon - 1 ? toISODate(dt) : null;
  };
  let iso = mk(year);
  if (iso && !y && iso < today) iso = mk(++year);
  return iso;
}

function relDate(today: string, w: string) {
  const k = w.toLowerCase();
  return addDays(today, k === 'heute' ? 0 : k === 'morgen' ? 1 : 2);
}

const toNum = (s: string) => parseFloat(s.replace(',', '.'));

function clock(h: string, m?: string): number | null {
  const hh = +h, mm = m ? +m : 0;
  if (hh > 24 || mm > 59 || (hh === 24 && mm > 0)) return null;
  return hh * 60 + mm;
}

// --- Abwesenheit: „Urlaub 20.12.-3.1.“, „Urlaub vom 20.12. bis 3.1.“, „Krank heute“, „abwesend morgen bis Fr“ ---
const ABS_WORD = re(`${L}(?:urlaub|ferien|krank(?:geschrieben|gemeldet)?|abwesend|abwesenheit|verreist|elternzeit)${R}`);
const NEXT_W = '(?:nächste[nrs]?|naechste[nrs]?|kommende[nrs]?)';
const DAY_TOK = `(?:\\d{1,2}\\.\\d{1,2}\\.(?:\\d{4}|\\d{2})?|${L}(?:übermorgen|uebermorgen|morgen|heute)${R}|${L}(?:${NEXT_W}\\s+)?${WD}\\.?${R})`;
const ABS_RANGE = re(`${L}(vom\\s+|von\\s+|ab\\s+|am\\s+)?(${DAY_TOK})(?:\\s*(?:-|–|bis(?:\\s+(?:zum|einschließlich|einschl\\.))?)\\s*(${DAY_TOK}))?`);

/** Datum eines Tages-Ausdrucks: Zahlen und Wochentage ab `base` (nicht davor), „heute/morgen“ ab heute. */
function resolveDay(tok: string, today: string, base: string): string | null {
  const t = tok.trim();
  let m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?$/.exec(t);
  if (m) return numDate(base, m[1], m[2], m[3]);
  m = re(`^${REL}$`).exec(t);
  if (m) return relDate(today, m[1]);
  m = re(`^(?:(${NEXT_W})\\s+)?(${WD})\\.?$`).exec(t);
  if (m) return nextWeekday(base, dayIndex(m[2]), !!m[1]);
  return null;
}

/**
 * Erkennt Abwesenheiten. Nötig ist ein Stichwort (Urlaub, krank, abwesend …) oder die Form „vom <Datum> bis <Datum>“,
 * und keine Uhrzeit. Liefert undefined, wenn der Text keine Abwesenheit ist, null bei ungültigem Zeitraum.
 */
function parseAbsence(text: string, today: string): QuickResult | null | undefined {
  let s = ` ${text.replace(/\s+/g, ' ').trim()} `;
  if (/\d:\d{2}|(?<![\p{L}])uhr(?![\p{L}])/iu.test(s)) return undefined;
  const word = ABS_WORD.test(s);
  const m = ABS_RANGE.exec(s);
  if (!m) return undefined;
  const numeric = (x?: string) => !!x && /^\d/.test(x.trim());
  if (!word && !(m[1]?.toLowerCase().startsWith('vom') && numeric(m[2]) && numeric(m[3]))) return undefined;
  const from = resolveDay(m[2], today, today);
  const to = m[3] ? resolveDay(m[3], today, from ?? today) : from;
  if (!from || !to || to < from) return null;
  s = s.slice(0, m.index) + ` ${MARK} ` + s.slice(m.index + m[0].length);
  let title = cleanTitle(s);
  title = title ? title[0].toUpperCase() + title.slice(1) : 'Urlaub';
  return { kind: 'absence', item: { title, from, to } };
}

/**
 * Versteht kurze deutsche Sätze wie „Zahnarzt Do 14 Uhr 1h“, „jeden Mo und Mi 18-19 Uhr Chor“,
 * „Sport 3x pro Woche abends 60min“, „Projekt 4h pro Woche“ oder „Bericht bis 15.12. 90min wichtig“.
 * Liefert null, wenn der Text nicht verstanden wird.
 */
export function parseQuick(text: string, now: Now, places: Place[] = []): QuickResult | null {
  const r = parseCore(text, now);
  return r?.kind === 'event' ? asWindow(r, places) : r;
}

// Vorsilben, die vor einem Ortsnamen stehen dürfen („Zeitfenster Uni“, „@Uni“, „in der Uni“, „im Coworking“)
const PLACE_PREFIX = /^(?:@\s*|(?:zeitfenster|fenster)\s+(?:(?:in|im|an|am|bei|beim)\s+)?(?:(?:der|die|das|dem|den)\s+)?|(?:in|im|an|am|bei|beim)\s+(?:(?:der|die|das|dem|den)\s+)?)/iu;

/**
 * Ein erkannter Termin wird zum „Zeitfenster an einem Ort“, wenn sein Titel ein bekannter Ort ist (normalisiert
 * verglichen, optional mit Vorsilbe wie „@“, „Zeitfenster“, „in der“), z. B. „Uni morgen 13–18“ oder
 * „Coworking jeden Di und Do 9-17“. Sonst bleibt er ein Termin.
 */
function asWindow(r: Extract<QuickResult, { kind: 'event' }>, places: Place[]): QuickResult {
  if (!places.length) return r;
  const name = normPlace(r.item.title.replace(PLACE_PREFIX, ''));
  const p = places.find(x => normPlace(x.name) === name);
  if (!p) return r;
  return { kind: 'event', item: { ...r.item, kind: 'window', placeId: p.id, title: p.name } };
}

function parseCore(text: string, now: Now): QuickResult | null {
  let s = ` ${text.replace(/\s+/g, ' ').trim()} `;
  if (!s.trim()) return null;
  const today = now.date;
  const absence = parseAbsence(text, today);
  if (absence !== undefined) return absence;
  const take = (r: RegExp): RegExpExecArray | null => {
    const m = r.exec(s);
    if (m) s = s.slice(0, m.index) + ` ${MARK} ` + s.slice(m.index + m[0].length);
    return m;
  };

  // --- Priorität ---
  let priority: 1 | 2 | 3 = 2;
  if (take(re(`${L}(?:sehr\\s+)?(?:wichtig|dringend)${R}|!+(?=\\s)`))) priority = 1;
  else if (take(re(`${L}(?:unwichtig|irgendwann)${R}`))) priority = 3;

  // --- Wöchentliche Häufigkeit (Ziel „Nx pro Woche“) ---
  const PERWEEK = '(?:pro|die|je|in\\s+der|jede)\\s+woche|wöchentlich|woechentlich|/\\s*woche';
  const countM = take(re(`${L}(\\d+)\\s*(?:x|×|mal)\\s*(?:${PERWEEK})${R}`));
  const count = countM ? +countM[1] : null;

  // --- Zeitfenster für Ziele / „jeden Abend“ ---
  let window: TimeWindow = 'any';
  let recurring: number[] | null = null;
  const everyM = take(re(`${L}(?:jeden|jede|jedes)\\s+(tag|morgen|vormittag|nachmittag|abend)${R}`));
  if (everyM) {
    recurring = [...ALL_DAYS];
    const k = everyM[1].toLowerCase();
    window = k === 'morgen' || k === 'vormittag' ? 'morning' : k === 'nachmittag' ? 'afternoon' : k === 'abend' ? 'evening' : 'any';
  }
  for (const [r, w] of WINDOW_WORDS) if (take(r)) window = w;

  // --- Tägliche / werktägliche Wiederholung ---
  if (take(re(`${L}(?:täglich|taeglich)${R}`))) recurring = [...ALL_DAYS];
  if (take(re(`${L}(?:werktags|wochentags)${R}`))) recurring = [0, 1, 2, 3, 4];
  if (take(re(`${L}(?:am\\s+|jedes\\s+)?wochenende${R}`))) recurring = [5, 6];

  // --- Wochentagsbereich „Mo-Fr“, „Mo bis Fr“ (immer wöchentlich) ---
  const rangeM = take(re(`${L}(?:jeden|jede|immer)?\\s*(${WD})\\.?\\s*(?:-|–|bis)\\s*(${WD})s?\\.?${R}`));
  if (rangeM) {
    const a = dayIndex(rangeM[1]), b = dayIndex(rangeM[2]);
    if (a >= 0 && b >= 0) {
      recurring = [];
      for (let i = a; ; i = (i + 1) % 7) { recurring.push(i); if (i === b) break; }
      recurring.sort();
    }
  }

  // --- Deadline „bis Fr“, „bis 15.12.“, „bis morgen“ ---
  let deadline: string | null = null;
  const dlM = take(re(`${L}bis\\s+(?:zum\\s+|spätestens\\s+|spaetestens\\s+)?(?:(?:${DATE_NUM})|${REL}${R}|${NEXT}(${WD})\\.?${R}|(ende\\s+der\\s+woche|wochenende)${R})`));
  if (dlM) {
    if (dlM[1]) deadline = numDate(today, dlM[1], dlM[2], dlM[3]);
    else if (dlM[4]) deadline = relDate(today, dlM[4]);
    else if (dlM[6]) deadline = nextWeekday(today, dayIndex(dlM[6]), !!dlM[5]);
    else if (dlM[7]) deadline = nextWeekday(today, 6);
    if (!deadline) return null;
  }

  // --- Datum (einmalig) ---
  let date: string | null = null;
  const dm = take(re(`${L}(?:am\\s+)?(?:${WD}\\.?,?\\s+)?${DATE_NUM}`));
  if (dm) {
    date = numDate(today, dm[1], dm[2], dm[3]);
    if (!date) return null;
  }
  if (!date) {
    const rm = take(re(`${L}${REL}${R}`));
    if (rm) date = relDate(today, rm[1]);
  }

  // --- Wiederkehrende Wochentage: „jeden Mo und Mi“, „dienstags“, „Chor jeden Dienstag“ ---
  const LIST = `${WD}\\.?(?:\\s*(?:,|und|&|\\+|/)\\s*${WD}\\.?)*`;
  if (!recurring) {
    const em = take(re(`${L}(?:jeden|jede|jedes|immer|wöchentlich|woechentlich)\\s+(?:am\\s+)?(${LIST})${R}`));
    if (em) recurring = listDays(em[1]);
  }
  if (!recurring) {
    const pm = take(re(`${L}((?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s(?:\\s*(?:,|und|&|\\+|/)\\s*(?:montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonntag)s)*)${R}`));
    if (pm) recurring = listDays(pm[1]);
  }
  // Einzelner Wochentag → nächstes Vorkommen
  if (!recurring && !date) {
    const wm = take(re(`${L}(?:am\\s+)?${NEXT}(${WD})\\.?${R}`));
    if (wm) date = nextWeekday(today, dayIndex(wm[2]), !!wm[1]);
  }

  // --- Dauer ---
  let duration: number | null = null;
  // „1:30h“, „1:30 Std“ (h:mm mit Einheit – ohne Einheit ist „1:30“ eine Uhrzeit)
  const durColon = take(re(`${L}(\\d+):([0-5]\\d)\\s*(?:h|std\\.?|stunden?)(?![\\p{L}\\d])`));
  const durHM = durColon ?? take(re(`${L}(\\d+)\\s*(?:h|std\\.?|stunden?)\\s*(\\d+)\\s*(?:min(?:uten)?\\.?|m)?${R}`));
  if (durHM) duration = +durHM[1] * 60 + +durHM[2];
  else {
    const dur = take(re(`${L}(\\d+(?:[.,]\\d+)?)\\s*(h|std\\.?|stunden?|min(?:uten)?\\.?|m)(?![\\p{L}\\d])`));
    if (dur) {
      const v = toNum(dur[1]);
      duration = Math.round(/^(h|std|stunde)/i.test(dur[2]) ? v * 60 : v);
    }
  }
  if (duration !== null && duration <= 0) return null;

  // --- Wochenmenge ohne Häufigkeit: „4h pro Woche“ ---
  const perWeek = !!take(re(`${L}(?:${PERWEEK})${R}`));

  // --- Uhrzeit ---
  const T = '(\\d{1,2})(?:[:.](\\d{2}))?';
  let start: number | null = null, end: number | null = null;
  const tr = take(re(`${L}(?:von\\s+|um\\s+)?${T}\\s*(?:uhr\\s*)?(?:-|–|bis)\\s*${T}\\s*(?:uhr)?${R}`));
  if (tr) {
    start = clock(tr[1], tr[2]);
    end = clock(tr[3], tr[4]);
    if (start === null || end === null) return null;
  } else {
    const t1 = take(re(`${L}(?:um\\s+|ab\\s+)?${T}\\s*uhr${R}`))
      ?? take(re(`${L}(?:um\\s+|ab\\s+)?(\\d{1,2})[:](\\d{2})${R}`))
      ?? take(re(`${L}um\\s+(\\d{1,2})()${R}`));
    if (t1) {
      start = clock(t1[1], t1[2] || undefined);
      if (start === null) return null;
    }
  }
  // „abends 8 Uhr“ → 20:00
  if (start !== null && start < 12 * 60 && (window === 'evening' || window === 'afternoon') && (end === null || end < 12 * 60)) {
    start += 12 * 60;
    if (end !== null) end += 12 * 60;
  }
  if (start !== null && end === null) end = Math.min(24 * 60, start + (duration ?? 60));
  if (start !== null && end !== null && end <= start) return null;

  // --- Titel ---
  const title = cleanTitle(s);
  if (!title) return null;

  // --- Einordnen ---
  if (count !== null) {
    if (count < 1) return null;
    return { kind: 'goal', item: { title, kind: 'sessions', target: count, sessionMinutes: duration ?? 60, window, days: recurring ?? [...ALL_DAYS] } };
  }
  if (perWeek && duration !== null && start === null) {
    return { kind: 'goal', item: { title, kind: 'hours', target: Math.round((duration / 60) * 100) / 100, sessionMinutes: 60, window, days: recurring ?? [...ALL_DAYS] } };
  }
  if (deadline) {
    return { kind: 'task', item: { title, minutes: duration ?? 60, deadline, priority, done: false } };
  }
  if (recurring) {
    if (start !== null && end !== null) return { kind: 'event', item: { title, start, end, weekdays: recurring } };
    // „Lesen jeden Abend 30 min“ → Ziel mit einer Einheit pro Tag
    return { kind: 'goal', item: { title, kind: 'sessions', target: recurring.length, sessionMinutes: duration ?? 60, window, days: recurring } };
  }
  if (start !== null && end !== null) {
    return { kind: 'event', item: { title, start, end, date: date ?? today } };
  }
  if (date) return null; // Termin ohne Uhrzeit ist zu unklar
  if (duration !== null) {
    return { kind: 'task', item: { title, minutes: duration, priority, done: false } };
  }
  return null;
}

function listDays(s: string): number[] {
  const out = new Set<number>();
  for (const part of s.split(/\s*(?:,|und|&|\+|\/)\s*/i)) {
    const i = dayIndex(part.trim());
    if (i >= 0) out.add(i);
  }
  return [...out].sort();
}

function cleanTitle(s: string): string {
  const toks = s.split(' ').filter(Boolean);
  // Füllwörter neben erkannten Teilen entfernen (wiederholt, damit „am um“ etc. verschwinden)
  let changed = true;
  while (changed) {
    changed = false;
    for (let i = 0; i < toks.length; i++) {
      if (toks[i] === MARK || !FILLER.has(toks[i].toLowerCase())) continue;
      const near = toks[i - 1] === MARK || toks[i + 1] === MARK;
      if (near) { toks[i] = MARK; changed = true; }
    }
  }
  return toks.filter(t => t !== MARK).join(' ').replace(/^[\s,:;.\-–]+|[\s,:;\-–]+$/g, '').trim();
}

/** Kurze Vorschau, z. B. „Termin: Zahnarzt · Do 10.12. 14:00–15:00“. */
export function describeQuick(r: QuickResult): string {
  if (r.kind === 'absence') {
    const a = r.item;
    const span = a.from === a.to ? fmtDay(a.from) : `${fmtDay(a.from)} – ${fmtDay(a.to)}`;
    return `${urlaubLabel(a)} · ${span}${a.skipRecurring === false ? '' : ' · wöchentliche Termine entfallen'}`;
  }
  if (r.kind === 'event') {
    const e = r.item;
    const time = `${minToHm(e.start)}–${minToHm(e.end)}`;
    if (e.kind === 'window') {
      if (e.weekdays) return `Wöchentliches Zeitfenster: 📍 ${e.title} · ${daysLabel(e.weekdays)} ${time}`;
      return `Zeitfenster: 📍 ${e.title} · ${fmtDay(e.date!)} ${time}`;
    }
    if (e.weekdays) return `Wöchentlicher Termin: ${e.title} · ${daysLabel(e.weekdays)} ${time}`;
    return `Termin: ${e.title} · ${fmtDay(e.date!)} ${time}`;
  }
  if (r.kind === 'goal') {
    const g = r.item;
    const parts = g.kind === 'sessions'
      ? [`${g.target}× pro Woche à ${fmtDuration(g.sessionMinutes)}`]
      : [`${fmtDuration(Math.round(g.target * 60))} pro Woche`];
    if (g.window !== 'any') parts.push(WINDOW_LABEL[g.window]);
    if (g.days.length < 7) parts.push(daysLabel(g.days));
    return `Ziel: ${g.title} · ${parts.join(' · ')}`;
  }
  const t = r.item;
  const parts = [fmtDuration(t.minutes)];
  if (t.deadline) parts.push(`bis ${fmtDay(t.deadline)}`);
  if (t.priority === 1) parts.push('wichtig');
  if (t.priority === 3) parts.push('unwichtig');
  return `Aufgabe: ${t.title} · ${parts.join(' · ')}`;
}

function daysLabel(days: number[]) {
  const d = [...days].sort();
  if (d.length === 7) return 'täglich';
  if (d.length > 2 && d.every((x, i) => i === 0 || x === d[i - 1] + 1)) return `${WEEKDAYS[d[0]]}–${WEEKDAYS[d[d.length - 1]]}`;
  return d.map(x => WEEKDAYS[x]).join(', ');
}

/** Übernimmt ein Ergebnis in die Daten. Ziele bekommen reihum eine Farbe aus der Palette des aktiven Farbprofils. */
export function applyQuick(d: Data, r: QuickResult, id: string = uid()): Data {
  if (r.kind === 'event') return { ...d, events: [...d.events, { ...r.item, id }] };
  if (r.kind === 'absence') return { ...d, absences: [...(d.absences ?? []), { ...r.item, id }] };
  if (r.kind === 'goal') { const pal = PALETTE; return { ...d, goals: [...d.goals, { ...r.item, id, color: pal[d.goals.length % pal.length] }] }; }
  return { ...d, tasks: [...d.tasks, { ...r.item, id }] };
}
