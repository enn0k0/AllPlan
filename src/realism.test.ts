/**
 * Realitätstest des Planers (docs/realitaetstest.md): typische Wochen (realism.fixtures.ts) werden geplant und wie im
 * Alltag „durchlebt“ – mit Prüfungen, ob die Verteilung für einen Menschen Sinn ergibt (keine absurden Zeiten,
 * Regeln eingehalten, bevorzugte Tage/Orte, Fokuszeit, Warnungen bei Überfüllung) und ob der Plan stabil bleibt
 * (nichts springt ohne Grund, Vergangenes bleibt, erneutes Planen ändert nichts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { absenceOn, activeEvents, analyze, eventSpan, goalSig, plannedGoals, planWeeks, replan, rhythmSlots } from './scheduler';
import { focusIssues, suggestedQueue } from './focus';
import { relocations } from './relocate';
import { planExtend } from './extend';
import { arbeit, at, focus, goal, h, Persona, PERSONAS, rhythmus, studium, ueberfuellt, urlaub, weekText } from './realism.fixtures';
import { Block, Data, Goal, MissedMode, WINDOWS } from './types';
import { addDays, minToHm, Now, weekdayOf } from './time';
import { emptyData } from './store';

const WS = '2027-01-11'; // Montag
const day = (i: number) => addDays(WS, i);
const len = (b: Block) => b.end - b.start;
const live = (b: Block) => b.status === 'planned' || b.status === 'done';
const of = (d: Data, id: string, ws = WS) => d.blocks.filter(b => b.weekStart === ws && b.source.id === id && live(b));
const total = (bs: Block[]) => bs.reduce((s, b) => s + len(b), 0);
const fmt = (b: Block) => `${b.date} ${minToHm(b.start)}–${minToHm(b.end)} ${b.source.id}`;
const isPast = (b: Pick<Block, 'date' | 'end'>, now: Now) => b.date < now.date || (b.date === now.date && b.end <= now.min);
/** Plant wie die App nach jeder Änderung (laufende Woche, am Wochenende auch die nächste). */
const plan = (d: Data, now: Now) => replan(d, planWeeks(now), now);
const texts = (d: Data, now: Now, ws = WS) => [...analyze(d, ws, now), ...focusIssues(d, ws, now)].map(i => i.text);

/**
 * Was ein Mensch sofort als falsch empfände (für geplante, nicht fixierte Blöcke ab jetzt): Überschneidungen,
 * Blöcke über Terminen (mit Puffer), außerhalb des Planungsfensters, an Urlaubs-/freien/nicht erlaubten Tagen,
 * außerhalb früheste/späteste Uhrzeit, falsche Längen, zwei Einheiten an einem Tag, Folgetage trotz „nie an
 * aufeinanderfolgenden Tagen“, mehr als „Max. geplant pro Tag“.
 */
function violations(d: Data, ws: string, now: Now): string[] {
  const out: string[] = [];
  const st = d.settings;
  const wb = d.blocks.filter(b => b.weekStart === ws);
  const goals = new Map(d.goals.map(g => [g.id, g]));
  for (const b of wb.filter(live)) {
    for (const x of wb.filter(live)) if (x !== b && x.date === b.date && x.start < b.end && b.start < x.end && x.id < b.id) out.push(`Überschneidung ${fmt(b)} / ${fmt(x)}`);
    if (b.status !== 'planned' || b.locked || isPast(b, now)) continue;
    const g = goals.get(b.source.id);
    for (const e of activeEvents(d, b.date)) {
      const sp = eventSpan(e);
      if (sp.start - st.buffer < b.end && b.start < sp.end + st.buffer) out.push(`${fmt(b)} über Termin „${e.title}“`);
    }
    if (b.start < st.dayStart || b.end > st.dayEnd) out.push(`${fmt(b)} außerhalb des Planungsfensters`);
    if (absenceOn(d, b.date) || (st.freeDays ?? []).includes(weekdayOf(b.date))) out.push(`${fmt(b)} im Urlaub/an freiem Tag`);
    if (!g) continue;
    if (!g.days.includes(weekdayOf(b.date))) out.push(`${fmt(b)} an nicht erlaubtem Tag`);
    if ((g.earliest != null && b.start < g.earliest) || (g.latest != null && b.end > g.latest)) out.push(`${fmt(b)} außerhalb früheste/späteste`);
    if (g.kind === 'hours') {
      const minB = Math.max(15, g.sessionMinutes);
      const cont = wb.some(x => x.source.id === g.id && live(x) && x.date === b.date && x.end === b.start);
      if (!cont && len(b) < minB) out.push(`${fmt(b)} kürzer als der Mindestblock`);
      if (g.maxBlock && len(b) > g.maxBlock && !b.extra) out.push(`${fmt(b)} länger als der längste Block`);
    } else if (len(b) !== g.sessionMinutes) out.push(`${fmt(b)} hat nicht die Länge einer Einheit`);
  }
  for (const g of d.goals) {
    const bs = wb.filter(b => b.source.id === g.id && live(b));
    const dates = bs.map(b => b.date);
    if (g.kind !== 'hours' && new Set(dates).size !== dates.length) out.push(`„${g.title}“: zwei Einheiten an einem Tag`);
    if (g.noConsecutive) for (const x of dates) if (dates.includes(addDays(x, 1))) out.push(`„${g.title}“: an Folgetagen (${x})`);
  }
  for (let i = 0; i < 7; i++) {
    const date = addDays(ws, i);
    const load = total(wb.filter(b => b.date === date && b.status === 'planned' && !b.locked));
    if (load > st.maxPerDay) out.push(`${date}: ${load} min geplant (max. ${st.maxPerDay})`);
  }
  return out;
}

const expectSane = (d: Data, ws: string, now: Now) => expect(violations(d, ws, now), weekText(d, ws)).toEqual([]);

/**
 * Die Woche im Halbstundentakt durchleben (06:00–23:00): `diligent` erledigt jeden Block, wenn er endet (Fokusblöcke
 * mit einer Fokus-Einheit), sonst verfällt alles („verpasst“). Nach jedem Schritt wird geplant wie in der App.
 * Ergebnis: Blöcke, die sich ohne Anlass bewegt haben (kein Block hat in diesem Schritt begonnen oder geendet), Zeitpunkte,
 * an denen erneutes Planen noch etwas ändert, und Verstöße.
 */
function liveWeek(d0: Data, ws: string, diligent: boolean) {
  let d = plan(d0, at(ws, h(6)));
  const moved: string[] = [], unstable: string[] = [], broken: string[] = [], pastChanged: string[] = [];
  const key = (b: Block) => `${b.date}|${b.start}|${b.end}|${b.status}`;
  for (let i = 0; i < 7; i++)
    for (let m = h(6); m <= h(23); m += 30) {
      const now = at(addDays(ws, i), m);
      if (diligent) {
        const sessions = [...(d.focusSessions ?? [])];
        d = {
          ...d,
          blocks: d.blocks.map(b => {
            if (b.status !== 'planned' || !isPast(b, now)) return b;
            const g = d.goals.find(x => x.id === b.source.id);
            if (!g?.focusTime) return { ...b, status: 'done' as const };
            if (!sessions.some(s => s.blockId === b.id))
              sessions.push({ id: `s-${b.id}`, date: b.date, start: b.start, end: b.end, ref: { type: 'goal', id: g.id }, title: 'Arbeit', blockId: b.id });
            return b;
          }),
          focusSessions: sessions,
        };
      }
      const before = d;
      d = plan(d, now);
      const tag = `${now.date} ${minToHm(now.min)}`;
      // Anlass zum Umplanen: ein Block ist zu Ende gegangen (verpasst/erledigt) oder hat begonnen (liegt jetzt fest)
      const ended = before.blocks.some(b => b.status === 'planned' && (isPast(b, now) || (b.date === now.date && b.start <= now.min && b.start > now.min - 30)));
      for (const b of before.blocks) {
        const a = d.blocks.find(x => x.id === b.id);
        // Vergangenes bleibt (geplant → verpasst/erledigt ist erlaubt)
        if (isPast(b, now) && b.status !== 'planned' && (!a || key(a) !== key(b))) pastChanged.push(`${tag}: ${fmt(b)}`);
        if (b.status !== 'planned' || b.weekStart !== ws || b.date < now.date || (b.date === now.date && b.start <= now.min)) continue;
        if (!a || key(a) !== key(b)) (ended ? [] : moved).push(`${tag}: ${fmt(b)} → ${a ? fmt(a) : 'weg'}`);
      }
      const again = plan(d, now);
      if (JSON.stringify(again.blocks) !== JSON.stringify(d.blocks)) unstable.push(tag);
      broken.push(...violations(d, ws, now).map(v => `${tag}: ${v}`));
    }
  return { d, moved, unstable, broken, pastChanged };
}

describe('Realitätstest: typische Wochen', () => {
  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: Plan ab Montag 07:00 ohne Unsinn', (_k, p) => {
    const now = at(WS, h(7));
    const d = plan(p.build(WS), now);
    expectSane(d, WS, now);
    // nichts vor 7 oder nach 22 Uhr, nichts über Nacht
    expect(d.blocks.every(b => b.start >= h(7) && b.end <= h(22))).toBe(true);
  });

  it('Berufstätige: Ziele nach Feierabend, bevorzugte Tage, Fokuszeit vollständig und verteilt', () => {
    const now = at(WS, h(7));
    const d = plan(arbeit.build(WS), now);
    const txt = weekText(d, WS);
    // Sport an den bevorzugten Tagen Di/Do/Sa, abends
    expect(of(d, 'g-sport').map(b => weekdayOf(b.date)).sort(), txt).toEqual([1, 3, 5]);
    for (const id of ['g-sport', 'g-lesen']) expect(of(d, id).every(b => b.start >= WINDOWS.evening![0]), txt).toBe(true);
    // Lesen: 3 h in 30–60-min-Blöcken auf drei Tage verteilt (nicht gestapelt)
    expect(total(of(d, 'g-lesen'))).toBe(180);
    expect(new Set(of(d, 'g-lesen').map(b => b.date)).size).toBe(3);
    // Meditieren jeden Tag morgens
    expect(of(d, 'g-medit').map(b => b.date)).toEqual(Array.from({ length: 7 }, (_, i) => day(i)));
    expect(of(d, 'g-medit').every(b => b.start < h(12))).toBe(true);
    // Fokuszeit: 6 h Mo–Fr, an jedem Arbeitstag ein Block (kein Stapeln)
    const fb = of(d, 'focus-time');
    expect(total(fb)).toBe(360);
    expect(fb.every(b => weekdayOf(b.date) < 5)).toBe(true);
    expect(new Set(fb.map(b => b.date)).size).toBe(fb.length);
    // Nichts zu meckern (keine Warnung)
    expect(analyze(d, WS, now).filter(i => i.level !== 'info')).toEqual([]);
    // Fokus-Liste: Fristen morgen/übermorgen zuerst (Steuer Di, Angebot Mi), dann der Rest
    expect(suggestedQueue(d, now).map(i => i.title)).toEqual(['Steuer', 'Angebot schreiben', 'Texte', 'Kisten packen']);
  });

  it('Überfüllte Woche: Warnungen statt Unsinn, Tageslimit eingehalten', () => {
    const now = at(WS, h(7));
    const d = plan(ueberfuellt.build(WS), now);
    expectSane(d, WS, now);
    const t = texts(d, now);
    expect(t).toContain('„Sport“: 1× passen diese Woche nicht mehr in den Plan.'); // 5× nie an Folgetagen geht nicht
    expect(t.some(x => /„Fokuszeit“: .* passen diese Woche nicht mehr/.test(x))).toBe(true);
    // was geplant ist, hält die Regeln ein: Sport nie an Folgetagen, Meditieren täglich
    expect(of(d, 'g-sport')).toHaveLength(4);
    expect(of(d, 'g-medit')).toHaveLength(7);
  });

  it('Urlaub, ganztägig, mehrtägig: nichts im Urlaub/auf dem Trip, Ziele anteilig gekürzt, Frist-Warnung mit Knopf', () => {
    const now = at(WS, h(7));
    const d = plan(urlaub.build(WS), now);
    expectSane(d, WS, now);
    const bs = d.blocks.filter(b => b.weekStart === WS && live(b));
    expect(bs.some(b => b.date === day(2) || b.date === day(3))).toBe(false); // Urlaub Mi–Do
    // Trip Sa 10:00 – So 18:00: nichts dazwischen
    expect(bs.some(b => (b.date === day(5) && b.end > h(10)) || (b.date === day(6) && b.start < h(18)))).toBe(false);
    // ganztägiger Termin am Montag blockiert nicht
    expect(bs.some(b => b.date === day(0) && b.source.id !== 'g-medit')).toBe(true);
    // anteilig: Fokuszeit 6 h × 3/5 → 3,5 h; Sport 3 × 5/7 → 2; Lesen 3 h × 5/7 → 2 h
    expect(total(of(d, 'focus-time'))).toBe(210);
    expect(of(d, 'g-sport')).toHaveLength(2);
    expect(total(of(d, 'g-lesen'))).toBe(120);
    // Bericht (4 h bis Fr) passt nicht in 3,5 h Fokuszeit: Warnung mit Knopf, oben in der Fokus-Liste
    const issue = focusIssues(d, WS, now).find(i => i.text.startsWith('Bis Fr 15.1. fehlen 30 min Fokuszeit für „Bericht“'));
    expect(issue?.actions?.length).toBeGreaterThan(0);
    expect(suggestedQueue(d, now)[0].title).toBe('Bericht');
  });

  it('Studium: Sport nur im Gym, Fokuszeit möglichst in der Bibliothek, Lesen nie im Gym, ehrlicher Hinweis', () => {
    const now = at(WS, h(7));
    const d = plan(studium.build(WS), now);
    const txt = weekText(d, WS);
    expect(of(d, 'g-sport').every(b => b.placeId === 'pl-gym'), txt).toBe(true);
    expect(of(d, 'g-lesen').some(b => b.placeId === 'pl-gym')).toBe(false);
    const fb = of(d, 'focus-time');
    expect(total(fb)).toBe(600);
    // Die Bibliothek (3 × 5 h) wird genutzt: drei lange Blöcke dort (je höchstens 3 h), nur der Rest woanders
    const inBib = fb.filter(b => b.placeId === 'pl-bib');
    expect(inBib.map(len), txt).toEqual([180, 180, 180]);
    expect(fb.length - inBib.length).toBe(1);
    // Der Hinweis behauptet nicht „voll“, wenn in den Fenstern noch Zeit ist
    const t = texts(d, now);
    expect(t.some(x => x.includes('Fokuszeit') && x.includes('voll'))).toBe(false);
    expect(t).toContain('„Fokuszeit“: 1 Block außerhalb des bevorzugten Orts geplant – in den Zeitfenstern dort (Bibliothek) ist je Tag schon ein Block eingeplant.');
    // Fokus-Liste: Fristen morgen (Kündigung) und übermorgen (Gliederung) zuerst
    expect(suggestedQueue(d, now).map(i => i.title).slice(0, 2)).toEqual(['Wohnung kündigen', 'Gliederung']);
  });
});

describe('Realitätstest: die Woche durchleben (Stabilität)', () => {
  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: wer alles erledigt, dessen Plan bewegt sich nie', (_k, p) => {
    const r = liveWeek(p.build(WS), WS, true);
    expect(r.moved, weekText(r.d, WS)).toEqual([]);
    expect([...r.unstable, ...r.broken, ...r.pastChanged]).toEqual([]);
  });

  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: wer nichts erledigt – neu geplant wird nur, wenn etwas verfällt; erneutes Planen ändert nichts', (_k, p) => {
    const r = liveWeek(p.build(WS), WS, false);
    // Ausnahme überfüllte Woche: Findet Neuplanen von Grund auf (planWeek, 'none') mehr Platz, wird umgeräumt –
    // gewollt (lieber mehr vom Ziel als stabil), siehe docs/realitaetstest.md.
    if (p !== ueberfuellt) expect(r.moved, weekText(r.d, WS)).toEqual([]);
    expect(r.unstable).toEqual([]);
    expect(r.broken).toEqual([]);
    expect(r.pastChanged).toEqual([]);
  });
});

describe('Realitätstest: „Verpasstes“ – wer nie etwas abhakt, in jeder Einstellung', () => {
  const withMode = (d: Data, missedMode?: MissedMode): Data => ({ ...d, settings: { ...d.settings, ...(missedMode ? { missedMode } : {}) } });
  /** Zielblöcke (geplant oder verpasst), die in der Woche je Ziel und Tag liegen. */
  const perDay = (d: Data, id: string) => {
    const m = new Map<string, number>();
    for (const b of d.blocks) if (b.weekStart === WS && b.source.id === id && b.status !== 'skipped') m.set(b.date, (m.get(b.date) ?? 0) + 1);
    return m;
  };
  /** Minuten eines Ziels an einem Tag (geplant oder verpasst – was dort lag). */
  const dayMin = (d: Data, id: string, date: string) => total(d.blocks.filter(b => b.weekStart === WS && b.source.id === id && b.date === date && b.status !== 'skipped'));

  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: „Nachholen“ (ausdrücklich) plant genau wie ohne Einstellung', (_k, p) => {
    const a = liveWeek(p.build(WS), WS, false);
    const b = liveWeek(withMode(p.build(WS), 'catchup'), WS, false);
    const shape = (d: Data) => d.blocks.map(x => `${fmt(x)} ${x.status}`);
    expect(shape(b.d)).toEqual(shape(a.d));
  });

  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: „Sanft nachholen“ – stabil, nie zwei Blöcke eines Ziels an einem Tag durchs Nachholen, kein Stau am Sonntag', (_k, p) => {
    const plain = liveWeek(withMode(p.build(WS), 'drop'), WS, false);
    const r = liveWeek(withMode(p.build(WS), 'gentle'), WS, false);
    if (p !== ueberfuellt) expect(r.moved, weekText(r.d, WS)).toEqual([]);
    expect([...r.unstable, ...r.broken, ...r.pastChanged]).toEqual([]);
    for (const g of plannedGoals(r.d)) {
      // Ein Tag hat höchstens so viele Blöcke des Ziels wie ohne Nachholen („Verfällt“), mindestens aber nur einen
      const a = perDay(plain.d, g.id), b = perDay(r.d, g.id);
      for (const [date, n] of b) expect(n, `${g.title} ${date}\n${weekText(r.d, WS)}`).toBeLessThanOrEqual(Math.max(1, a.get(date) ?? 0));
      // Sonntag: nicht mehr als ein längster Block (kein Nachhol-Stau)
      const maxB = g.kind === 'hours' ? Math.max(g.maxBlock ?? 0, dayMin(plain.d, g.id, day(6)), g.sessionMinutes) : g.sessionMinutes;
      expect(dayMin(r.d, g.id, day(6)), `${g.title}\n${weekText(r.d, WS)}`).toBeLessThanOrEqual(maxB);
    }
  });

  it.each(PERSONAS.map(p => [p.key, p] as [string, Persona]))('%s: „Verfällt“ – stabil, kein Ersatz für Verpasstes', (_k, p) => {
    const first = plan(withMode(p.build(WS), 'drop'), at(WS, h(6)));
    const r = liveWeek(withMode(p.build(WS), 'drop'), WS, false);
    if (p !== ueberfuellt) expect(r.moved, weekText(r.d, WS)).toEqual([]);
    expect([...r.unstable, ...r.broken, ...r.pastChanged]).toEqual([]);
    // Wer nie abhakt, hat am Ende genau die Blöcke des ersten Plans – alle verpasst, keiner dazugekommen
    const ids = (d: Data) => d.blocks.filter(b => b.weekStart === WS).map(b => `${b.date} ${b.start}-${b.end} ${b.source.id}`).sort();
    if (p !== ueberfuellt) expect(ids(r.d)).toEqual(ids(first));
    expect(r.d.blocks.filter(b => b.weekStart === WS && b.status === 'planned')).toEqual([]);
  });

  it('„Nachholen“ staut am Sonntag, „Sanft nachholen“ nicht (Lesen, Berufstätige)', () => {
    const lesen = (mode: MissedMode) => dayMin(liveWeek(withMode(arbeit.build(WS), mode), WS, false).d, 'g-lesen', day(6));
    expect(lesen('catchup')).toBeGreaterThan(60);
    expect(lesen('gentle')).toBeLessThanOrEqual(60);
    expect(lesen('drop')).toBeLessThanOrEqual(60);
  });

  it('Assistent: „Sanft nachholen“ lässt los statt zu warnen, „Verfällt“ meldet nur „verfällt“', () => {
    const sun = at(day(6), h(23));
    const gentle = liveWeek(withMode(arbeit.build(WS), 'gentle'), WS, false).d;
    const tg = texts(gentle, sun);
    expect(tg.filter(t => t.includes('passen diese Woche nicht mehr')), tg.join('\n')).toEqual([]);
    expect(tg.some(t => /^„Lesen“: .* diese Woche losgelassen \(verpasst\)\.$/.test(t)), tg.join('\n')).toBe(true);
    const drop = liveWeek(withMode(arbeit.build(WS), 'drop'), WS, false).d;
    const td = texts(drop, sun);
    expect(td.filter(t => t.includes('passen diese Woche nicht mehr')), td.join('\n')).toEqual([]);
    expect(td.filter(t => t.startsWith('Verpasst: „Lesen“')).every(t => t.endsWith(' – verfällt, wird nicht nachgeholt.'))).toBe(true);
    const catchup = liveWeek(arbeit.build(WS), WS, false).d;
    expect(texts(catchup, sun).some(t => t.includes('passen diese Woche nicht mehr'))).toBe(true);
  });
});

/** Alles, was bis `now` vorbei ist, wurde erledigt (Fokusblöcke: mit einer Fokus-Einheit). */
function doneUntil(d: Data, now: Now): Data {
  const sessions = [...(d.focusSessions ?? [])];
  const blocks = d.blocks.map(b => {
    if (b.status !== 'planned' || !isPast(b, now)) return b;
    if (!d.goals.find(g => g.id === b.source.id)?.focusTime) return { ...b, status: 'done' as const };
    sessions.push({ id: `s-${b.id}`, date: b.date, start: b.start, end: b.end, ref: { type: 'goal', id: b.source.id }, title: 'Arbeit', blockId: b.id });
    return b;
  });
  return { ...d, blocks, focusSessions: sessions };
}

describe('Realitätstest: spontane Änderungen unter der Woche', () => {
  /** Die Woche ab Montag 07:00 geplant und bis `now` wie geplant erledigt. */
  const start = (now: Now = at(WS, h(7))) => plan(doneUntil(plan(arbeit.build(WS), at(WS, h(7))), now), now);
  const moved = (a: Data, b: Data, now: Now) => a.blocks.filter(x => x.status === 'planned' && !isPast(x, now)).filter(x => {
    const y = b.blocks.find(z => z.id === x.id);
    return !y || y.date !== x.date || y.start !== x.start || y.end !== x.end || y.status !== x.status;
  }).map(fmt);

  it('neuer Termin über einem Block: nur dieser Block weicht (am selben Tag), mit Meldung', () => {
    const now = at(day(1), h(12));
    const d1 = start(now);
    // Samstag: Kaffee mit Freunden genau über dem Sport – Sport rutscht am selben Tag nach hinten, sonst bewegt sich nichts
    const sport = of(d1, 'g-sport').find(b => b.date === day(5))!;
    const d2 = plan({ ...d1, events: [...d1.events, { id: 'kaffee', title: 'Kaffee', start: sport.start - 30, end: sport.end, date: day(5) }] }, now);
    expect(moved(d1, d2, now)).toEqual([fmt(sport)]);
    expect(of(d2, 'g-sport').filter(b => b.date === day(5))).toHaveLength(1);
    expectSane(d2, WS, now);
    expect(relocations(d1, d2, now).map(i => i.text)).toEqual([expect.stringMatching(/^Block „Sport“ verschoben \(Sa 16\.1\. .* → Sa 16\.1\. .*\), weil dort jetzt der Termin „Kaffee“ liegt\.$/)]);
  });

  it('neuer Termin, wegen dem ein Ziel nicht mehr passt: lieber die anderen Blöcke des Tages umräumen als eine Einheit verlieren', () => {
    // Do abends: Kino über Sport und Lesen. Sport darf nur Di/Do/Sa (nie an Folgetagen) – also muss Do Platz schaffen.
    const now = at(day(1), h(12));
    const d1 = start(now);
    const sport = of(d1, 'g-sport').find(b => b.date === day(3))!;
    const d2 = plan({ ...d1, events: [...d1.events, { id: 'kino', title: 'Kino', start: sport.start - 15, end: sport.end + 30, date: day(3) }] }, now);
    expect(of(d2, 'g-sport')).toHaveLength(3);
    expect(analyze(d2, WS, now).filter(i => i.level !== 'info')).toEqual([]);
    expectSane(d2, WS, now);
    // umgeräumt wird nur Donnerstag und (für die Fokuszeit) Freitag; der Fokusblock am Mittwoch bleibt (nicht zwei
    // Fokusblöcke am Freitag stapeln, solange Mittwoch Platz hat)
    expect(moved(d1, d2, now).every(x => x.startsWith(day(3)) || x.startsWith(day(4)))).toBe(true);
    expect(of(d2, 'focus-time').filter(b => b.date === day(4))).toHaveLength(1);
  });

  it('früher fertig: nur das Ziel selbst wird ergänzt, die anderen Blöcke bleiben', () => {
    const p = start();
    const lesen = of(p, 'g-lesen')[0];
    const now = at(lesen.date, lesen.start + 30);
    const d0 = plan(doneUntil(p, now), now);
    const d1 = plan({ ...d0, blocks: d0.blocks.map(b => (b.id === lesen.id ? { ...b, end: b.start + 30, status: 'done' as const } : b)) }, now);
    expect(moved(d0, d1, now).every(x => x.endsWith('g-lesen'))).toBe(true);
    expect(total(of(d1, 'g-lesen'))).toBe(180);
    expectSane(d1, WS, now);
  });

  it('Fokusblock verlängert: zusätzliche Fokuszeit, die anderen Fokusblöcke bleiben, wie sie sind', () => {
    const p = start();
    const fb = of(p, 'focus-time')[1];
    const now = at(fb.date, fb.start + 30);
    const d0 = plan(doneUntil(p, now), now);
    const r = planExtend(d0, fb.id, 30, now);
    if ('error' in r) throw new Error(r.error);
    const d1 = plan(r.data, now);
    expect(total(of(d1, 'focus-time'))).toBe(390);
    expect(moved(d0, d1, now).filter(x => !x.startsWith(fb.date))).toEqual([]);
  });

  it('krank am Donnerstag: nur Blöcke dieses Tages ziehen um, Ziele werden gekürzt, keine Blöcke am Krankheitstag', () => {
    const now = at(day(3), h(6, 30));
    const d1 = start(now);
    const d2 = plan({ ...d1, absences: [{ id: 'krank', title: 'Krank', from: day(3), to: day(3) }] }, now);
    expect(d2.blocks.some(b => b.date === day(3) && b.status === 'planned')).toBe(false);
    // Was nicht am Donnerstag lag, bleibt liegen, wenn es noch passt (ein Ziel darf seine Blöcke neu verteilen)
    const goalsHit = new Set(d1.blocks.filter(b => b.date === day(3) && b.status === 'planned').map(b => b.source.id));
    expect(moved(d1, d2, now).filter(x => ![...goalsHit].some(g => x.endsWith(g)))).toEqual([]);
    expectSane(d2, WS, now);
  });

  it('Block „verschieben“ (übersprungen): wird woanders eingeplant oder gemeldet', () => {
    const d0 = start();
    const now = at(WS, h(7, 30));
    const sport = of(d0, 'g-sport')[0];
    const d1 = plan({ ...d0, blocks: d0.blocks.map(b => (b.id === sport.id ? { ...b, status: 'skipped' as const } : b)) }, now);
    expect(of(d1, 'g-sport')).toHaveLength(3);
    expect(of(d1, 'g-sport').some(b => b.date === sport.date && b.start === sport.start)).toBe(false);
    expectSane(d1, WS, now);
  });
});

describe('Realitätstest: Wochenende, Wochenwechsel und Zeitumstellung', () => {
  it('Samstag: die nächste Woche steht schon – und bleibt am Montag liegen', () => {
    const sat = at(day(5), h(10));
    const d = plan(arbeit.build(WS), sat);
    const next = addDays(WS, 7);
    const nb = d.blocks.filter(b => b.weekStart === next && b.status === 'planned');
    expect(total(nb.filter(b => b.source.id === 'focus-time'))).toBe(360);
    expectSane(d, next, sat);
    const mon = at(next, h(6));
    const d2 = plan(d, mon);
    expect(d2.blocks.filter(b => b.weekStart === next).map(fmt).sort()).toEqual(nb.map(fmt).sort());
  });

  describe('Zeitumstellung (Europe/Berlin)', () => {
    const env = (globalThis as unknown as { process: { env: Record<string, string | undefined> } }).process.env;
    const tz0 = env.TZ;
    beforeAll(() => { env.TZ = 'Europe/Berlin'; });
    afterAll(() => { if (tz0 === undefined) delete env.TZ; else env.TZ = tz0; });
    // Uhrzeiten sind Wandzeit: Die Wochen mit Zeitumstellung sehen aus wie jede andere Woche.
    const shape = (ws: string) => {
      const d = plan(arbeit.build(ws), at(ws, h(6)));
      expectSane(d, ws, at(ws, h(6)));
      return d.blocks.filter(b => b.weekStart === ws).map(b => `${weekdayOf(b.date)} ${b.start}-${b.end} ${b.source.id}`).sort();
    };
    it('Sommerzeit (28.3.2027) und Winterzeit (31.10.2027) wie eine normale Woche', () => {
      expect(addDays('2027-03-27', 1)).toBe('2027-03-28');
      expect(addDays('2027-03-28', 1)).toBe('2027-03-29');
      expect(weekdayOf('2027-03-28')).toBe(6);
      expect(shape('2027-03-22')).toEqual(shape(WS));
      expect(shape('2027-10-25')).toEqual(shape(WS));
    });
  });
});

describe('Realitätstest: Regressionen aus dem Probelauf', () => {
  it('App den ganzen Tag offen, Block nie abgehakt: ein Ersatz am selben Tag, dann erst an den Folgetagen', () => {
    // Die App plant alle 30 s neu; ein verpasster Block bekam früher sofort wieder einen Ersatz – den ganzen Tag lang
    let d = plan(arbeit.build(WS), at(day(5), h(6)));
    for (let m = h(6); m <= h(23); m += 5) d = plan(d, at(day(5), m));
    for (const g of d.goals) {
      const sat = d.blocks.filter(b => b.date === day(5) && b.source.id === g.id);
      expect(sat.filter(b => b.status === 'missed').length, `${g.title}: ${sat.map(fmt).join(', ')}`).toBeLessThanOrEqual(2);
    }
    // Meditieren: verpasst + Ersatz verpasst → heute nichts mehr, keine Warnung „passt nicht mehr“ für heute
    expect(texts(d, at(day(5), h(12))).some(t => t.startsWith('„Meditieren“'))).toBe(false);
  });

  const g2 = (p: Partial<Goal> & { id: string }) => goal(p);
  it('zwei Blöcke an einem Tag, weil kein anderer Tag mehr frei ist, werden beim nächsten Planen nicht umgeworfen', () => {
    // Fokuszeit 5 h, nur noch Do/Fr abends frei: der Planer legt zwei Blöcke an einen Tag
    const d0: Data = {
      ...emptyData(),
      events: [{ id: 'arbeit', title: 'Arbeit', start: h(7), end: h(18), weekdays: [0, 1, 2, 3, 4] }],
      goals: [focus(5)],
    };
    const now = at(day(3), h(6));
    const d1 = plan(d0, now);
    expect(total(of(d1, 'focus-time'))).toBe(300);
    expect(plan(d1, now).blocks).toEqual(d1.blocks);
    expect(plan(d1, at(day(3), h(6, 30))).blocks).toEqual(d1.blocks);
  });

  it('ein Block außerhalb der Tageszeit, weil sie an keinem Tag mehr Platz hat, bleibt liegen', () => {
    const d0: Data = {
      ...emptyData(),
      events: [{ id: 'trip', title: 'Trip', start: h(10), end: h(23), date: day(5), endDate: day(6) }],
      goals: [g2({ id: 'lesen', kind: 'hours', target: 1.5, sessionMinutes: 30, maxBlock: 60, window: 'evening', days: [5, 6] })],
    };
    const now = at(day(5), h(7));
    const d1 = plan(d0, now);
    expect(of(d1, 'lesen').some(b => b.date === day(5) && b.start < h(10))).toBe(true);
    expect(plan(d1, now).blocks).toEqual(d1.blocks);
  });

  it('Stunden-Ziel: kein Rest unter dem Mindestblock, wenn er an einem anderen Tag Platz hat (kein Überplanen)', () => {
    // Do nur 105 min frei, Fr 150: statt 105 + 15 (→ aufgerundet 60) lieber 60 + 60 … genau 240
    const d0: Data = {
      ...emptyData(),
      events: [
        { id: 'do', title: 'Termin', start: h(8, 45), end: h(22), date: day(3) },
        { id: 'fr', title: 'Termin', start: h(9, 45), end: h(22), date: day(4) },
      ],
      goals: [g2({ id: 'x', kind: 'hours', target: 4, sessionMinutes: 60, maxBlock: 180, days: [3, 4] })],
    };
    const now = at(day(3), h(6));
    const d1 = plan(d0, now);
    expect(total(of(d1, 'x')), weekText(d1, WS)).toBe(240);
    expect(plan(d1, now).blocks).toEqual(d1.blocks);
  });

  it('Fingerabdruck: Ziel-Einstellungen geändert → neu verteilt (bleibt wirksam)', () => {
    const d0 = plan(arbeit.build(WS), at(WS, h(7)));
    const g = d0.goals.find(x => x.id === 'g-sport')!;
    const d1 = plan({ ...d0, goals: d0.goals.map(x => (x.id === g.id ? { ...x, preferredDays: [0, 2, 4] } : x)) }, at(WS, h(7)));
    expect(of(d1, 'g-sport').map(b => weekdayOf(b.date)).sort()).toEqual([0, 2, 4]);
    expect(of(d1, 'g-sport').every(b => b.sig === goalSig({ ...g, preferredDays: [0, 2, 4] }))).toBe(true);
  });
});

describe('Realitätstest: Fester Rhythmus (Sport und Lesen)', () => {
  const W2 = addDays(WS, 7);
  /** Wochentag und Uhrzeit der Blöcke eines Ziels (geplant, erledigt oder verpasst). */
  const shape = (d: Data, id: string, ws: string) => d.blocks.filter(b => b.weekStart === ws && b.source.id === id && b.status !== 'skipped')
    .map(b => `${weekdayOf(b.date)} ${minToHm(b.start)}–${minToHm(b.end)}`).sort();

  it('zwei Wochen hintereinander: dieselben Plätze; nur der Block unter dem Zahnarzt weicht am selben Tag aus', () => {
    // Woche 1 durchleben (alles erledigt), Samstag plant Woche 2 mit
    const r = liveWeek(rhythmus.build(WS), WS, true);
    expect([...r.moved, ...r.unstable, ...r.broken, ...r.pastChanged]).toEqual([]);
    const d = plan(r.d, at(day(5), h(8)));
    const sport = rhythmSlots(d.goals.find(g => g.id === 'g-sport')!)!;
    const lesen = rhythmSlots(d.goals.find(g => g.id === 'g-lesen')!)!;
    expect(sport).toHaveLength(3);
    expect(lesen.reduce((s, x) => s + x.end - x.start, 0)).toBe(180);
    // Sport: bevorzugte Tage Di/Do/Sa, abends
    expect(sport.map(s => s.weekday)).toEqual([1, 3, 5]);
    expect(sport.every(s => s.start >= h(17))).toBe(true);
    for (const id of ['g-sport', 'g-lesen']) {
      const w1 = shape(d, id, WS), w2 = shape(d, id, W2);
      // Woche 1 liegt genau auf den Plätzen
      const slots = rhythmSlots(d.goals.find(g => g.id === id)!)!.map(s => `${s.weekday} ${minToHm(s.start)}–${minToHm(s.end)}`).sort();
      expect(w1, weekText(d, WS)).toEqual(slots);
      // Woche 2: gleich bis auf Dienstag (Zahnarzt 17:30–19:00), dort am selben Tag verschoben
      const notTue = (xs: string[]) => xs.filter(x => !x.startsWith('1 '));
      expect(notTue(w2), weekText(d, W2)).toEqual(notTue(w1));
      expect(w2.filter(x => x.startsWith('1 ')).length).toBe(w1.filter(x => x.startsWith('1 ')).length);
    }
    expectSane(d, W2, at(day(5), h(8)));
    // Woche 2 hat keine Warnung zu Sport/Lesen
    expect(texts(d, at(day(5), h(8)), W2).filter(t => /Sport|Lesen/.test(t) && /passen|fällt/.test(t))).toEqual([]);
  });

  it('wer nichts abhakt: Verpasstes verfällt, keine Ersatzblöcke, keine Warnung – nächste Woche wieder alle Plätze', () => {
    const r = liveWeek(rhythmus.build(WS), WS, false);
    expect([...r.moved, ...r.unstable, ...r.broken, ...r.pastChanged]).toEqual([]);
    const first = plan(rhythmus.build(WS), at(WS, h(6)));
    for (const id of ['g-sport', 'g-lesen']) expect(shape(r.d, id, WS)).toEqual(shape(first, id, WS));
    const t = texts(r.d, at(day(6), h(23)));
    expect(t.filter(x => /„(Sport|Lesen)“: .*passen/.test(x))).toEqual([]);
    expect(t.filter(x => x.startsWith('Verpasst: „Sport“')).every(x => x.includes('fester Rhythmus'))).toBe(true);
  });
});
