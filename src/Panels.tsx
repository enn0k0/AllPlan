import { isMultiDay, lastDay, validRange, withRange } from './multiday';
import { ReactNode, useMemo, useState } from 'react';
import { defined, eventPatch, suggestIndex, suggestTitles, Suggestion, taskPatch } from './suggest';
import { SuggestField } from './Suggest';
import { emptyData, migrate } from './store';
import { cleanExtras } from './extras';
import { AlarmPicker, extrasSummary, ExtrasFields } from './Details';
import { Advanced } from './Advanced';
import { exceptionsOf, resetOccurrence } from './exceptions';
import { fmtDay, fmtDuration, hmToMin, minToHm, nowInfo, uid, WEEKDAYS } from './time';
import { Data, FixedEvent, Goal, MissedMode, RhythmSlot, Task, TimeWindow, WINDOW_LABEL } from './types';
import { goalSig, missedModeOf, rhythmCapable, sortSlots } from './scheduler';
import { newSlot, slotMismatch } from './rhythm';
import { AppleCalendarField } from './appleCalendars';
import type { AppleCalendarInfo } from './types';
import { PALETTE } from './theme';
import { AppearanceSettings } from './Appearance';
import { cleanPrefs, eventTitle, isWindow, placeById, windowColor } from './places';
import { PlacePrefsField, PlaceSelect } from './PlacesUI';
import { isAllDay, setAllDay } from './allday';
import { AllDayToggle } from './PopupParts';
import { DurationInput } from './DurationInput';

type Update = (fn: (d: Data) => Data) => void;

/** Einstellung „Verpasstes“ (Settings.missedMode): Wert, Bezeichnung, Erklärung in einer Zeile. */
const MISSED_MODES: [MissedMode, string, string][] = [
  ['catchup', 'Nachholen', 'wird in der restlichen Woche neu eingeplant'],
  ['gentle', 'Sanft nachholen', 'nur wo Platz ist, höchstens ein Block pro Tag; der Rest wird losgelassen'],
  ['drop', 'Verfällt', 'wird nicht nachgeholt; die Woche plant ohne'],
];

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field"><span>{label}</span>{children}</label>
);

function DayPicker({ value, onChange }: { value: number[]; onChange: (v: number[]) => void }) {
  return (
    <div className="days">
      {WEEKDAYS.map((w, i) => (
        <button type="button" key={w} className={value.includes(i) ? 'on' : ''}
          onClick={() => onChange(value.includes(i) ? value.filter(x => x !== i) : [...value, i].sort())}>{w}</button>
      ))}
    </div>
  );
}

function upsert<T extends { id: string }>(list: T[], item: T) {
  return list.some(x => x.id === item.id) ? list.map(x => (x.id === item.id ? item : x)) : [...list, item];
}

/* ---------------- Assistent ---------------- */

/* ---------------- Ziele ---------------- */

export function GoalsPanel({ data, update, appleCals }: { data: Data; update: Update; appleCals?: AppleCalendarInfo[] }) {
  const palette = PALETTE;
  const blank = (): Goal => ({ id: uid(), title: '', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: palette[data.goals.length % palette.length] });
  const [g, setG0] = useState<Goal>(blank);
  // „Fester Rhythmus“: Plätze im Formular von Hand geändert (dann gelten sie, auch bei geänderten Einstellungen)
  const [slotsEdited, setSlotsEdited] = useState(false);
  const setG = (x: Goal) => { setG0(x); if (x.id !== g.id) setSlotsEdited(false); };
  const set = (p: Partial<Goal>) => setG0({ ...g, ...p });
  const editing = data.goals.some(x => x.id === g.id);
  const daily = g.kind === 'daily';
  const badRange = g.earliest != null && g.latest != null && g.latest - g.earliest < g.sessionMinutes;
  /** Das Ziel, wie es gespeichert würde (ohne Rhythmus-Entscheidung). */
  const cleaned = (): Goal => ({
    ...cleanPrefs(cleanExtras(g)),
    title: g.title.trim(),
    maxPerDay: g.kind === 'hours' && g.maxPerDay ? g.maxPerDay : undefined,
    maxBlock: g.kind === 'hours' && g.maxBlock && g.maxBlock >= g.sessionMinutes ? g.maxBlock : undefined,
    preferredDays: g.preferredDays?.length ? g.preferredDays : undefined,
    // „Verpasstes übertragen“ entfällt (altes Feld wird beim Speichern entfernt)
    carryOver: undefined,
    noConsecutive: g.noConsecutive || undefined,
    inFocus: !daily && g.inFocus ? true : undefined,
  });
  const rhythm = rhythmCapable(g) && g.rhythm?.on ? g.rhythm : undefined;
  const slots = rhythm?.slots;
  // Einstellungen geändert, Plätze nicht angefasst: der Planer wählt beim Speichern neu
  const staleSlots = !!slots && !slotsEdited && rhythm?.sig !== goalSig(cleaned());
  const setSlots = (xs: RhythmSlot[]) => { set({ rhythm: { on: true, slots: xs, sig: rhythm?.sig } }); setSlotsEdited(true); };
  const setSlot = (id: string, p: Partial<RhythmSlot>) => setSlots((slots ?? []).map(x => (x.id === id ? { ...x, ...p } : x)));
  const save = () => {
    if (!g.title.trim() || (!daily && g.target <= 0) || !g.days.length || badRange) return;
    const c = cleaned();
    const clean: Goal = {
      ...c,
      // Fester Rhythmus: von Hand bearbeitete Plätze gelten (Fingerabdruck der neuen Einstellungen), sonst bleibt der
      // alte Fingerabdruck – haben sich die Einstellungen geändert, wählt der Planer neu. Fehlen Plätze: Planer wählt.
      rhythm: !rhythmCapable(c) || !rhythm ? undefined
        : slots && slotsEdited ? { on: true, slots: sortSlots(slots), sig: goalSig(c) }
          : slots ? { ...rhythm } : { on: true },
    };
    update(d => ({ ...d, goals: upsert(d.goals, clean) }));
    setG(blank());
  };
  const check = (label: string, value: boolean | undefined, onChange: (v: boolean) => void) => (
    <label style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
      <input type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked)} />{label}
    </label>
  );
  const timeInput = (value: number | undefined, onChange: (v: number | undefined) => void) => (
    <input type="time" value={value == null ? '' : minToHm(value)} onChange={e => onChange(e.target.value ? hmToMin(e.target.value) : undefined)} />
  );
  return (
    <div className="panel">
      <ul className="list">
        {data.goals.filter(x => !x.focusTime).map(x => (
          <li key={x.id} onClick={() => setG(x)} className={x.id === g.id ? 'sel' : ''}>
            <i style={{ background: x.color }} />
            <span>{x.title}</span>
            <span className="muted">{x.kind === 'daily' ? `täglich ${x.sessionMinutes} min` : x.kind === 'sessions' ? `${x.target}× ${x.sessionMinutes} min` : `${x.target} h`} · {x.inFocus ? 'in der Fokuszeit' : WINDOW_LABEL[x.window]}{x.rhythm?.on && rhythmCapable(x) ? ' · ↻ fester Rhythmus' : ''}{(n => (n ? ` · ${n} ${n === 1 ? 'Aufgabe' : 'Aufgaben'}` : ''))((data.projectTasks ?? []).filter(t => !t.done && t.goalId === x.id).length)}</span>
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3>{editing ? 'Ziel bearbeiten' : 'Neues Wochenziel'}</h3>
        <Field label="Name"><input value={g.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Sport" /></Field>
        <div className="grid2">
          <Field label="Art">
            <select value={g.kind} onChange={e => set({ kind: e.target.value as Goal['kind'] })}>
              <option value="sessions">Anzahl pro Woche</option>
              <option value="hours">Stunden pro Woche</option>
              <option value="daily">täglich (Routine)</option>
            </select>
          </Field>
          {!daily && <Field label={g.kind === 'sessions' ? 'Wie oft' : 'Stunden'}>
            {g.kind === 'sessions'
              ? <input type="number" min={1} step={1} value={g.target} onChange={e => set({ target: Number(e.target.value) })} />
              : <DurationInput unit="h" value={g.target} onValue={v => set({ target: Math.max(0, v ?? 0) })} />}
          </Field>}
          <Field label={g.kind === 'hours' ? 'Mindestblock (min)' : 'Dauer (min)'}>
            <DurationInput unit="min" value={g.sessionMinutes} onValue={v => set({ sessionMinutes: Math.max(5, v || 15) })} />
          </Field>
          <Field label="Tageszeit">
            <select value={g.window} onChange={e => set({ window: e.target.value as TimeWindow })}>
              {Object.entries(WINDOW_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Erlaubte Tage"><DayPicker value={g.days} onChange={days => set({ days })} /></Field>
        {!daily && <Field label="Bevorzugte Tage (optional)"><DayPicker value={g.preferredDays ?? []} onChange={preferredDays => set({ preferredDays })} /></Field>}
        {rhythmCapable(g) && (
          <fieldset className="focus-opt rhythm-opt">
            {check('Fester Rhythmus', !!rhythm, on => {
              const stored = data.goals.find(x => x.id === g.id)?.rhythm;
              set({ rhythm: on ? (stored?.on ? stored : { on: true }) : undefined });
              setSlotsEdited(false);
            })}
            <p className="muted small">Jede Woche dieselben Plätze – gut für Gewohnheiten; Verpasstes verfällt</p>
            {rhythm && !slots && <p className="muted small rhythm-note">Die Plätze wählt der Planer beim Speichern – aus einer typischen Woche (ohne einmalige Termine).</p>}
            {rhythm && staleSlots && <p className="muted small rhythm-note">Einstellungen geändert – die Plätze werden beim Speichern neu gewählt (oder hier anpassen, dann gelten sie).</p>}
            {slots && (
              <ul className={'rhythm-slots' + (staleSlots ? ' stale' : '')} aria-label="Feste Plätze">
                {sortSlots(slots).map(x => (
                  <li key={x.id}>
                    <select aria-label="Wochentag" value={x.weekday} onChange={e => setSlot(x.id, { weekday: Number(e.target.value) })}>
                      {WEEKDAYS.map((w, i) => <option key={w} value={i}>{w}</option>)}
                    </select>
                    <input type="time" aria-label="Beginn" value={minToHm(x.start)}
                      onChange={e => { if (!e.target.value) return; const st = hmToMin(e.target.value); setSlot(x.id, { start: st, end: Math.min(24 * 60, st + (x.end - x.start)) }); }} />
                    <DurationInput unit="min" aria-label="Dauer (min)" className="rhythm-len" value={x.end - x.start}
                      onValue={v => { if (v && v >= 5) setSlot(x.id, { end: Math.min(24 * 60, x.start + Math.round(v)) }); }} />
                    <span className="muted small">bis {minToHm(x.end)}</span>
                    <button type="button" aria-label={`Platz ${WEEKDAYS[x.weekday]} ${minToHm(x.start)} entfernen`} onClick={() => setSlots(slots.filter(y => y.id !== x.id))}>✕</button>
                  </li>
                ))}
              </ul>
            )}
            {slots && !staleSlots && (m => m && <p className="muted small rhythm-note">⚠ {m} – es gelten die Plätze.</p>)(slotMismatch(cleaned(), slots, data.settings.freeDays ?? []))}
            {rhythm && (
              <div className="row rhythm-btns">
                <button type="button" onClick={() => setSlots([...(slots ?? []), newSlot(g, slots ?? [])])}>+ Platz</button>
                {slots && <button type="button" onClick={() => { set({ rhythm: { on: true } }); setSlotsEdited(false); }}
                  title="Die Plätze werden beim Speichern neu gewählt">Plätze neu wählen</button>}
              </div>
            )}
          </fieldset>
        )}
        <Field label="Farbe">
          <div className="colors">{(shown => [...(palette.includes(shown) ? [] : [shown]), ...palette])(g.color).map(c => (
            <button type="button" key={c} style={{ background: c }} className={c === g.color ? 'on' : ''}
              aria-label={`Farbe ${c}`} aria-pressed={c === g.color} onClick={() => set({ color: c })} />
          ))}</div>
        </Field>
        {badRange && <p className="err">Zwischen „Frühestens“ und „Spätestens“ muss mindestens eine Einheit passen.</p>}
        {/* Fokuszeit (bewusst eigener Abschnitt) */}
        {!daily && (
          <fieldset className="focus-opt">
            <legend>Fokuszeit</legend>
            {check('Aufgaben in der Fokuszeit erledigen', g.inFocus, inFocus => set({ inFocus }))}
            <p className="muted small">An (z. B. Thesis): keine eigenen Blöcke – das Ziel und seine Aufgaben stehen in der Fokus-Liste, die Zeit in
              der Fokuszeit zählt für das Wochenziel. Aus (z. B. Sport, Lesen): eigene Blöcke im Kalender.</p>
          </fieldset>
        )}
        <Advanced form="goal" summary={[
          g.earliest != null && `ab ${minToHm(g.earliest)}`, g.latest != null && `bis ${minToHm(g.latest)}`,
          g.kind === 'hours' && !!g.maxBlock && `max. ${g.maxBlock} min`, g.kind === 'hours' && !!g.maxPerDay && `max. ${g.maxPerDay}/Tag`,
          g.noConsecutive && 'nie an Folgetagen', !!(g.preferredPlaces?.length || g.excludedPlaces?.length) && 'Orte',
          !!g.appleCalendar && 'Apple-Kalender', ...extrasSummary(g, data.places)]}>
          <div className="grid2">
            <Field label="Frühestens (optional)">{timeInput(g.earliest, earliest => set({ earliest }))}</Field>
            <Field label="Spätestens (optional)">{timeInput(g.latest, latest => set({ latest }))}</Field>
            {g.kind === 'hours' && <Field label="Maximalblock (min, optional)">
              <DurationInput unit="min" value={g.maxBlock} onValue={v => set({ maxBlock: v ? Math.max(15, Math.round(v)) : undefined })} />
            </Field>}
            {g.kind === 'hours' && <Field label="Max. Blöcke pro Tag (optional)">
              <input type="number" min={1} step={1} value={g.maxPerDay ?? ''} onChange={e => set({ maxPerDay: e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : undefined })} />
            </Field>}
          </div>
          {check('Nie an aufeinanderfolgenden Tagen', g.noConsecutive, noConsecutive => set({ noConsecutive }))}
          <PlacePrefsField places={data.places ?? []} value={g} onChange={set} />
          <AppleCalendarField calendars={appleCals} value={g.appleCalendar} onChange={appleCalendar => set({ appleCalendar })} />
          <ExtrasFields key={g.id} value={g} onChange={set} places={data.places ?? []} />
        </Advanced>
        <div className="row">
          <button className="primary" type="submit">{editing ? 'Speichern' : 'Hinzufügen'}</button>
          {editing && <>
            <button type="button" onClick={() => setG(blank())}>Abbrechen</button>
            <button type="button" className="danger" onClick={() => { update(d => ({ ...d, goals: d.goals.filter(x => x.id !== g.id) })); setG(blank()); }}>Löschen</button>
          </>}
        </div>
      </form>
    </div>
  );
}

/* ---------------- Termine ---------------- */

export function EventsPanel({ data, update, today, appleCals, editId }: {
  data: Data; update: Update; today: string; appleCals?: AppleCalendarInfo[];
  /** Diesen Termin gleich zum Bearbeiten öffnen (z. B. „Bearbeiten“ im Termin-Popup) */
  editId?: string;
}) {
  const blank = (): FixedEvent => ({ id: uid(), title: '', start: 9 * 60, end: 10 * 60, date: today });
  const [ev, setEv] = useState<FixedEvent>(() => data.events.find(x => x.id === editId) ?? blank());
  const set = (p: Partial<FixedEvent>) => setEv({ ...ev, ...p });
  const editing = data.events.some(x => x.id === ev.id);
  const weekly = !ev.date;
  const multi = !weekly && isMultiDay(ev);
  const allDay = isAllDay(ev);
  const badTime = allDay ? false : multi ? !validRange({ date: ev.date!, start: ev.start, end: ev.end, endDate: ev.endDate }) : ev.end <= ev.start;
  const places = data.places ?? [];
  const win = isWindow(ev);
  const winPlace = win ? placeById(data, ev.placeId) : undefined;
  const setKind = (k: string) => set(k === 'window'
    ? { kind: 'window', placeId: placeById(data, ev.placeId)?.id ?? places[0]?.id, travelBefore: undefined, travelAfter: undefined, ...(ev.allDay ? { allDay: undefined, start: 9 * 60, end: 10 * 60 } : {}) }
    : { kind: undefined, placeId: undefined });
  const save = () => {
    if ((win ? !winPlace : !ev.title.trim()) || badTime || (weekly && !ev.weekdays?.length)) return;
    const title = win ? winPlace!.name : ev.title.trim();
    update(d => {
      // Ausnahmen immer vom aktuellen Stand nehmen (sie können sich seit dem Öffnen des Formulars geändert haben)
      const cur = d.events.find(x => x.id === ev.id);
      const base = allDay ? setAllDay(ev, true) : ev;
      const clean: FixedEvent = weekly
        ? { ...base, date: undefined, endDate: undefined, skipDates: cur?.skipDates, overrides: allDay ? undefined : cur?.overrides }
        : withRange({ ...base, weekdays: undefined, skipDates: undefined, overrides: undefined }, { date: ev.date!, start: base.start, end: base.end, endDate: ev.endDate });
      return { ...d, events: upsert(d.events, { ...cleanExtras(clean), title }) };
    });
    setEv(blank());
  };
  // Vorschläge beim Tippen (nur beim Anlegen): Titel und Eigenschaften des zuletzt verwendeten Eintrags
  const idx = useMemo(() => suggestIndex(data, today), [data, today]);
  const pickEvent = (s: Suggestion) => {
    if (s.kind === 'window' && placeById(data, s.attrs.placeId)) {
      setEv({ ...ev, kind: 'window', placeId: s.attrs.placeId, title: s.title, allDay: undefined, travelBefore: undefined, travelAfter: undefined,
        ...(s.attrs.duration && !ev.allDay ? { end: Math.min(24 * 60, ev.start + s.attrs.duration) } : {}) });
      return;
    }
    const { allDay: on, ...p } = eventPatch(s, ev.start);
    const next = { ...ev, ...defined(p) };
    setEv(on ? setAllDay(next, true) : next);
  };
  const sorted = [...data.events].sort((a, b) => (a.date ?? '0').localeCompare(b.date ?? '0') || a.start - b.start);
  const live = data.events.find(x => x.id === ev.id);
  const exc = live && !live.date ? exceptionsOf(live) : [];
  return (
    <div className="panel">
      <ul className="list">
        {sorted.map(x => (
          <li key={x.id} onClick={() => setEv(x)} className={(x.id === ev.id ? 'sel ' : '') + (x.date && (lastDay(x) ?? x.date) < today ? 'old' : '')}>
            {isWindow(x) ? <i style={{ background: windowColor(data, x) }} /> : <i style={{ background: 'var(--event)' }} />}
            <span>{isWindow(x) ? `📍 ${eventTitle(data, x)}` : x.title}</span>
            <span className="muted">{x.date ? fmtDay(x.date) : (x.weekdays ?? []).map(w => WEEKDAYS[w]).join(' ')} {isAllDay(x) ? `ganztägig${isMultiDay(x) ? ` bis ${fmtDay(x.endDate!)}` : ''}` : <>{minToHm(x.start)}–{isMultiDay(x) ? `${fmtDay(x.endDate!)} ` : ''}{minToHm(x.end)}</>}{isWindow(x) ? ' · Zeitfenster' : ''}{x.travelBefore || x.travelAfter ? ` · Fahrt ${(x.travelBefore ?? 0) + (x.travelAfter ?? 0)} min` : ''}{(n => (n ? ` · ${n} ${n === 1 ? 'Ausnahme' : 'Ausnahmen'}` : ''))(exceptionsOf(x).length)}</span>
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3>{editing ? (win ? 'Zeitfenster bearbeiten' : 'Termin bearbeiten') : (win ? 'Neues Zeitfenster an einem Ort' : 'Neuer fester Termin')}</h3>
        {(places.length > 0 || win) && (
          <Field label="Art">
            <select value={win ? 'window' : 'event'} onChange={e => setKind(e.target.value)}>
              <option value="event">Fester Termin</option>
              <option value="window" disabled={!places.length}>Zeitfenster an einem Ort</option>
            </select>
          </Field>
        )}
        {win
          ? <PlaceSelect places={places} value={winPlace?.id} onChange={placeId => set({ placeId })} />
          : editing
            ? <Field label="Titel"><input value={ev.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Arbeit, Arzt" /></Field>
            : <SuggestField label="Titel" value={ev.title} onChange={title => set({ title })} placeholder="z. B. Arbeit, Arzt"
              suggestions={q => suggestTitles(idx, q)} onPick={pickEvent} />}
        {win && <p className="muted small">Ein Zeitfenster blockiert nichts: Der Assistent plant dort zuerst Ziele und Aufgaben, die diesen Ort bevorzugen,
          dann solche ohne Ort – nur so viel, wie sie brauchen. Feste Termine im Fenster blockieren weiterhin.</p>}
        <div className="grid2">
          <Field label="Wiederholung">
            <select value={weekly ? 'w' : 'o'} onChange={e => set(e.target.value === 'w' ? { date: undefined, endDate: undefined, weekdays: ev.weekdays ?? [0, 1, 2, 3, 4] } : { date: today })}>
              <option value="o">einmalig</option>
              <option value="w">wöchentlich</option>
            </select>
          </Field>
          {!weekly && <Field label="Datum"><input type="date" value={ev.date} onChange={e => e.target.value && set({ date: e.target.value, endDate: ev.endDate && ev.endDate > e.target.value ? ev.endDate : undefined })} /></Field>}
          {!weekly && <Field label="Endet am (mehrtägig)"><input type="date" min={ev.date} value={ev.endDate && ev.endDate > ev.date! ? ev.endDate : ev.date} onChange={e => set({ endDate: e.target.value && e.target.value > ev.date! ? e.target.value : undefined })} /></Field>}
          {!allDay && <Field label="Von"><input type="time" value={minToHm(ev.start)} onChange={e => e.target.value && set({ start: hmToMin(e.target.value) })} /></Field>}
          {!allDay && <Field label="Bis"><input type="time" value={minToHm(ev.end)} onChange={e => e.target.value && set({ end: hmToMin(e.target.value) })} /></Field>}
        </div>
        {!win && <AllDayToggle value={allDay} onChange={on => setEv(setAllDay(ev, on))} />}
        {allDay && <p className="muted small">Ganztägig: steht in der Ganztagszeile und blockiert die Planung nicht (wie ganztägige Termine aus Apple Kalender). Für freie Tage gibt es „Urlaub“.</p>}
        {weekly && <Field label="Tage"><DayPicker value={ev.weekdays ?? []} onChange={weekdays => set({ weekdays })} /></Field>}
        {badTime && <p className="err">Ende muss nach dem Beginn liegen.</p>}
        {(!win || appleCals) && <Advanced form="event" summary={[
          !win && !allDay && !!(ev.travelBefore || ev.travelAfter) && `Fahrt ${(ev.travelBefore ?? 0) + (ev.travelAfter ?? 0)} min`,
          !!ev.appleCalendar && 'Apple-Kalender', ...(win ? [] : extrasSummary(ev, places))]}>
          {!win && !allDay && <div className="grid2">
            <Field label="Anfahrt (min)"><DurationInput unit="min" value={ev.travelBefore ?? 0} onValue={v => set({ travelBefore: Math.max(0, v ?? 0) || undefined })} /></Field>
            <Field label="Rückweg (min)"><DurationInput unit="min" value={ev.travelAfter ?? 0} onValue={v => set({ travelAfter: Math.max(0, v ?? 0) || undefined })} /></Field>
          </div>}
          <AppleCalendarField calendars={appleCals} value={ev.appleCalendar} onChange={appleCalendar => set({ appleCalendar })} />
          {!win && <ExtrasFields key={ev.id} value={ev} onChange={set} apple={false} places={places} suggest={idx} />}
        </Advanced>}
        {editing && weekly && exc.length > 0 && <>
          <h3>Ausnahmen ({exc.length})</h3>
          <ul className="exc">
            {exc.map(x => (
              <li key={x.date} className={x.date < today ? 'old' : ''}>
                <span>{fmtDay(x.date)}{x.date.slice(0, 4)}</span>
                <span className="muted">{x.kind === 'skip' ? 'abgesagt' : `${minToHm(x.start!)}–${minToHm(x.end!)}`}</span>
                <button type="button" onClick={() => update(d => resetOccurrence(d, ev.id, x.date))}>Zurücksetzen</button>
              </li>
            ))}
          </ul>
        </>}
        <div className="row">
          <button className="primary" type="submit">{editing ? 'Speichern' : 'Hinzufügen'}</button>
          {editing && <>
            <button type="button" onClick={() => setEv(blank())}>Abbrechen</button>
            <button type="button" className="danger" onClick={() => { update(d => ({ ...d, events: d.events.filter(x => x.id !== ev.id) })); setEv(blank()); }}>Löschen</button>
          </>}
        </div>
      </form>
    </div>
  );
}

/* ---------------- Aufgaben ---------------- */

export function TasksPanel({ data, update, appleCals }: { data: Data; update: Update; appleCals?: AppleCalendarInfo[] }) {
  const blank = (): Task => ({ id: uid(), title: '', minutes: 60, priority: 2, done: false });
  const [t, setT] = useState<Task>(blank);
  const set = (p: Partial<Task>) => setT({ ...t, ...p });
  const editing = data.tasks.some(x => x.id === t.id);
  const save = () => {
    if (!t.title.trim() || t.minutes <= 0) return;
    const clean: Task = {
      ...cleanPrefs(cleanExtras(t)),
      title: t.title.trim(),
      deadline: t.deadline || undefined,
    };
    update(d => ({ ...d, tasks: upsert(d.tasks, clean) }));
    setT(blank());
  };
  const idx = useMemo(() => suggestIndex(data, nowInfo().date), [data]);
  const pickTask = (s: Suggestion) => setT({ ...t, ...defined(taskPatch(s)) });
  const sorted = [...data.tasks].sort((a, b) => Number(a.done) - Number(b.done) || (a.deadline ?? '9').localeCompare(b.deadline ?? '9'));
  return (
    <div className="panel">
      <ul className="list">
        {sorted.map(x => (
          <li key={x.id} onClick={() => setT(x)} className={(x.id === t.id ? 'sel ' : '') + (x.done ? 'old' : '')}>
            <input type="checkbox" checked={x.done} onClick={e => e.stopPropagation()}
              onChange={() => update(d => ({ ...d, tasks: d.tasks.map(y => (y.id === x.id ? { ...y, done: !y.done } : y)) }))} />
            <span>{x.priority === 1 ? '❗ ' : ''}{x.title}</span>
            <span className="muted">{fmtDuration(x.minutes)}{x.deadline ? ` · bis ${fmtDay(x.deadline)}` : ''}</span>
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3>{editing ? 'Aufgabe bearbeiten' : 'Neue Aufgabe'}</h3>
        {editing
          ? <Field label="Titel"><input value={t.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Steuererklärung" /></Field>
          : <SuggestField label="Titel" value={t.title} onChange={title => set({ title })} placeholder="z. B. Steuererklärung"
            suggestions={q => suggestTitles(idx, q)} onPick={pickTask} />}
        <div className="grid2">
          <Field label="Aufwand (min)"><DurationInput unit="min" value={t.minutes} onValue={v => set({ minutes: Math.max(5, v || 15) })} /></Field>
          <Field label="Deadline (optional)"><input type="date" value={t.deadline ?? ''} onChange={e => set({ deadline: e.target.value || undefined })} /></Field>
          <Field label="Priorität">
            <select value={t.priority} onChange={e => set({ priority: Number(e.target.value) as Task['priority'] })}>
              <option value={1}>hoch</option><option value={2}>normal</option><option value={3}>niedrig</option>
            </select>
          </Field>
        </div>
        <p className="muted small">Aufgaben werden nicht fest eingeplant: Sie stehen in der Fokus-Liste und werden in der Fokuszeit erledigt
          (Frist und Dauer bestimmen, wann sie drankommen).</p>
        <Advanced form="task" summary={[
          !!(t.preferredPlaces?.length || t.excludedPlaces?.length) && 'Orte',
          !!t.appleCalendar && 'Apple-Kalender', ...extrasSummary(t, data.places)]}>
          <PlacePrefsField places={data.places ?? []} value={t} onChange={set} />
          <AppleCalendarField calendars={appleCals} value={t.appleCalendar} onChange={appleCalendar => set({ appleCalendar })} />
          <ExtrasFields key={t.id} value={t} onChange={set} places={data.places ?? []} suggest={idx} />
        </Advanced>
        <div className="row">
          <button className="primary" type="submit">{editing ? 'Speichern' : 'Hinzufügen'}</button>
          {editing && <>
            <button type="button" onClick={() => setT(blank())}>Abbrechen</button>
            <button type="button" className="danger" onClick={() => { update(d => ({ ...d, tasks: d.tasks.filter(x => x.id !== t.id) })); setT(blank()); }}>Löschen</button>
          </>}
        </div>
      </form>
    </div>
  );
}

/* ---------------- Einstellungen ---------------- */

/** Projekte im Backup (siehe projects/store.ts): exportieren = aktuelle Ansicht, importieren = Operationen mit base 0. */
export interface ProjectsBackup {
  exportRows(): { projects: unknown[]; items: unknown[] };
  importRows(projects: unknown[], items: unknown[]): { projects: number; items: number };
}

/** Schlüssel der Projekte in der Backup-Datei (nicht Teil des Planer-Dokuments). */
export const BACKUP_PROJECTS_KEY = 'projectsBackup';

/** Backup-Datei lesen: Planer-Daten (migriert) und ggf. Projekte. */
export function parseBackup(text: string): { data: Data; projects: unknown[] | null; items: unknown[] | null } {
  const raw = JSON.parse(text) as Record<string, unknown>;
  const pb = raw && typeof raw === 'object' ? raw[BACKUP_PROJECTS_KEY] as { projects?: unknown; items?: unknown } | undefined : undefined;
  const rest = { ...raw };
  delete rest[BACKUP_PROJECTS_KEY];
  const ok = pb && typeof pb === 'object';
  return {
    data: migrate(rest),
    projects: ok && Array.isArray(pb.projects) ? pb.projects : null,
    items: ok && Array.isArray(pb.items) ? pb.items : null,
  };
}

export function SettingsPanel({ data, update, projects }: { data: Data; update: Update; projects?: ProjectsBackup }) {
  const s = data.settings;
  const set = (p: Partial<typeof s>) => update(d => {
    const settings = { ...d.settings, ...p };
    // „Verpasstes“: Standard (Nachholen) wird nicht gespeichert – wie bei älteren Ständen ohne die Einstellung
    if (settings.missedMode === undefined) delete settings.missedMode;
    return { ...d, settings };
  });
  const missed = missedModeOf(s);
  const exportJson = () => {
    const full = projects ? { ...data, [BACKUP_PROJECTS_KEY]: projects.exportRows() } : data;
    const url = URL.createObjectURL(new Blob([JSON.stringify(full, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `allplan-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    URL.revokeObjectURL(url);
  };
  const importJson = async (f: File | undefined) => {
    if (!f) return;
    try {
      const b = parseBackup(await f.text());
      update(() => b.data);
      if (projects && (b.projects?.length || b.items?.length)) {
        const n = projects.importRows(b.projects ?? [], b.items ?? []);
        alert(`Backup importiert, dazu ${n.projects} Projekt(e) und ${n.items} Projektaufgabe(n).`);
      }
    } catch { alert('Datei konnte nicht gelesen werden.'); }
  };
  return (
    <div className="panel form">
      <h3>Planung</h3>
      <div className="grid2">
        <Field label="Tag beginnt"><input type="time" value={minToHm(s.dayStart)} onChange={e => e.target.value && set({ dayStart: hmToMin(e.target.value) })} /></Field>
        <Field label="Tag endet"><input type="time" value={minToHm(s.dayEnd)} onChange={e => e.target.value && set({ dayEnd: hmToMin(e.target.value) })} /></Field>
      </div>
      <Field label="Standard-Erinnerung (vorher)">
        <AlarmPicker value={s.defaultAlarms} onChange={defaultAlarms => set({ defaultAlarms: defaultAlarms ?? [] })} />
      </Field>
      <p className="muted small">Gilt für alles ohne eigene Erinnerung (Ziele, Aufgaben, Termine, Apple-Termine). Mehrere Zeiten möglich; „keine“ schaltet sie ab.</p>
      <div className="field"><span>Verpasstes</span>
        <div className="seg wide" role="radiogroup" aria-label="Verpasstes">
          {MISSED_MODES.map(([k, l]) => (
            <button type="button" key={k} role="radio" aria-checked={missed === k} className={missed === k ? 'on' : ''}
              onClick={() => set({ missedMode: k === 'catchup' ? undefined : k })}>{l}</button>
          ))}
        </div>
      </div>
      <ul className="muted small missed-help">
        {MISSED_MODES.map(([k, l, t]) => <li key={k} className={missed === k ? 'on' : ''}><b>{l}</b> – {t}</li>)}
      </ul>
      <Advanced form="settings-plan" summary={[
        `Puffer ${s.buffer} min`, `max. ${fmtDuration(s.maxPerDay)}/Tag`, !!s.freeDays?.length && `frei: ${s.freeDays.map(w => WEEKDAYS[w]).join(' ')}`]}>
        <div className="grid2">
          <Field label="Puffer zwischen Blöcken (min)"><DurationInput unit="min" value={s.buffer} onValue={v => set({ buffer: Math.max(0, v ?? 0) })} /></Field>
          <Field label="Max. geplant pro Tag (h)"><DurationInput unit="h" value={s.maxPerDay / 60} onValue={v => v && set({ maxPerDay: Math.max(30, Math.round(v * 60)) })} /></Field>
        </div>
        <p className="muted small">„Max. geplant pro Tag“ zählt nur Ziele und Aufgaben, nicht feste Termine.</p>
        <Field label="Freie Tage (keine Ziele und Aufgaben)"><DayPicker value={s.freeDays ?? []} onChange={freeDays => set({ freeDays })} /></Field>
      </Advanced>
      <h3>Darstellung</h3>
      <AppearanceSettings settings={s} update={update} />
      <label className="abs-check">
        <input type="checkbox" checked={!!s.highlightApple} onChange={e => set({ highlightApple: e.target.checked })} />Apple-Termine hervorheben
      </label>
      <p className="muted small">An: Termine aus Apple Kalender mit gestricheltem Rahmen und 🍎. Aus: sie sehen aus wie alle
        anderen Einträge, nur in ihrer Farbe.</p>
      <h3>Daten</h3>
      <p className="muted">Ohne Anmeldung liegen deine Daten nur in diesem Browser. Mach ab und zu ein Backup (enthält auch die Projekte).</p>
      <div className="row">
        <button onClick={exportJson}>Backup exportieren</button>
        <label className="button">Backup importieren<input type="file" accept="application/json" hidden onChange={e => importJson(e.target.files?.[0])} /></label>
      </div>
      <Advanced form="settings-data">
        <div className="row">
          <button className="danger" onClick={() => confirm('Wirklich alle Daten löschen?') && update(() => emptyData())}>Alles löschen</button>
        </div>
      </Advanced>
    </div>
  );
}
