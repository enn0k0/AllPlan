import { ReactNode, useState } from 'react';
import { eventsOn, goalProgress, Issue, titleOf } from './scheduler';
import { emptyData, normalize, sampleData } from './store';
import { fmtDay, fmtDuration, hmToMin, minToHm, Now, uid, WEEKDAYS } from './time';
import { COLORS, Data, FixedEvent, Goal, Task, TimeWindow, WINDOW_LABEL } from './types';

type Update = (fn: (d: Data) => Data) => void;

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

export function Assistant({ data, ws, now, issues, update, notify, onNotify }: {
  data: Data; ws: string; now: Now; issues: Issue[]; update: Update; notify: string; onNotify: () => void;
}) {
  const empty = !data.goals.length && !data.events.length && !data.tasks.length;
  const today = [
    ...eventsOn(now.date, data.events).map(e => ({ key: e.id, title: e.title, start: e.start, end: e.end, color: 'var(--event)' })),
    ...data.blocks.filter(b => b.date === now.date && b.status === 'planned').map(b => ({
      key: b.id, title: titleOf(data, b), start: b.start, end: b.end,
      color: b.source.type === 'goal' ? data.goals.find(g => g.id === b.source.id)?.color ?? '' : 'var(--task)',
    })),
  ].filter(x => x.end > now.min).sort((a, b) => a.start - b.start);
  const wb = data.blocks.filter(b => b.weekStart === ws);

  return (
    <div className="panel">
      {empty && (
        <div className="card">
          <p><b>Willkommen!</b> Lege feste <i>Termine</i>, <i>Wochenziele</i> (z. B. 3× Sport, 3 h Projekt) und <i>Aufgaben</i> an.
            Der Assistent verteilt alles automatisch in deine freie Zeit – ohne Überschneidungen.</p>
          <button className="primary" onClick={() => update(() => sampleData())}>Beispieldaten laden</button>
        </div>
      )}

      <h3>Heute</h3>
      {today.length ? (
        <ul className="agenda">
          {today.slice(0, 6).map((x, i) => (
            <li key={x.key} className={i === 0 ? 'next' : ''}>
              <i style={{ background: x.color }} />
              <span className="t">{minToHm(x.start)}</span>
              <span>{x.title}{i === 0 && x.start <= now.min ? ' · läuft' : ''}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted">Für heute ist nichts mehr geplant.</p>}

      {data.goals.length > 0 && <h3>Wochenziele</h3>}
      {data.goals.map(g => {
        const p = goalProgress(g, wb);
        const unit = (v: number) => (g.kind === 'sessions' ? `${v}×` : fmtDuration(v * 60));
        return (
          <div key={g.id} className="goal">
            <div className="goal-row"><span>{g.title}</span><span className="muted">{unit(p.done)} / {unit(p.target)}</span></div>
            <div className="bar">
              <div style={{ width: `${Math.min(100, (p.done / p.target) * 100)}%`, background: g.color }} />
              <div style={{ width: `${Math.min(100, (p.planned / p.target) * 100)}%`, background: g.color, opacity: 0.35 }} />
            </div>
          </div>
        );
      })}

      <h3>Hinweise</h3>
      {issues.length ? (
        <ul className="issues">{issues.map((i, k) => <li key={k} className={i.level}>{i.text}</li>)}</ul>
      ) : <p className="muted">Alles im Plan – keine Konflikte.</p>}

      <div className="row">
        <button onClick={onNotify} disabled={notify !== 'default'}>
          {notify === 'granted' ? '🔔 Erinnerungen aktiv' : notify === 'denied' ? 'Erinnerungen blockiert' : notify === 'unsupported' ? 'Keine Browser-Erinnerungen' : '🔔 Erinnerungen aktivieren'}
        </button>
      </div>
    </div>
  );
}

/* ---------------- Ziele ---------------- */

export function GoalsPanel({ data, update }: { data: Data; update: Update }) {
  const blank = (): Goal => ({ id: uid(), title: '', kind: 'sessions', target: 3, sessionMinutes: 60, window: 'any', days: [0, 1, 2, 3, 4, 5, 6], color: COLORS[data.goals.length % COLORS.length] });
  const [g, setG] = useState<Goal>(blank);
  const set = (p: Partial<Goal>) => setG({ ...g, ...p });
  const editing = data.goals.some(x => x.id === g.id);
  const daily = g.kind === 'daily';
  const badRange = g.earliest != null && g.latest != null && g.latest - g.earliest < g.sessionMinutes;
  const save = () => {
    if (!g.title.trim() || (!daily && g.target <= 0) || !g.days.length || badRange) return;
    const clean: Goal = {
      ...g,
      title: g.title.trim(),
      maxPerDay: g.kind === 'hours' && g.maxPerDay ? g.maxPerDay : undefined,
      preferredDays: g.preferredDays?.length ? g.preferredDays : undefined,
      carryOver: !daily && g.carryOver ? true : undefined,
      noConsecutive: g.noConsecutive || undefined,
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
        {data.goals.map(x => (
          <li key={x.id} onClick={() => setG(x)} className={x.id === g.id ? 'sel' : ''}>
            <i style={{ background: x.color }} />
            <span>{x.title}</span>
            <span className="muted">{x.kind === 'daily' ? `täglich ${x.sessionMinutes} min` : x.kind === 'sessions' ? `${x.target}× ${x.sessionMinutes} min` : `${x.target} h`} · {WINDOW_LABEL[x.window]}</span>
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
            <input type="number" min={0.5} step={g.kind === 'sessions' ? 1 : 0.5} value={g.target} onChange={e => set({ target: Number(e.target.value) })} />
          </Field>}
          <Field label={g.kind === 'hours' ? 'Blocklänge (min)' : 'Dauer (min)'}>
            <input type="number" min={15} step={15} value={g.sessionMinutes} onChange={e => set({ sessionMinutes: Number(e.target.value) })} />
          </Field>
          <Field label="Tageszeit">
            <select value={g.window} onChange={e => set({ window: e.target.value as TimeWindow })}>
              {Object.entries(WINDOW_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
            </select>
          </Field>
          <Field label="Frühestens (optional)">{timeInput(g.earliest, earliest => set({ earliest }))}</Field>
          <Field label="Spätestens (optional)">{timeInput(g.latest, latest => set({ latest }))}</Field>
          {g.kind === 'hours' && <Field label="Max. Blöcke pro Tag (optional)">
            <input type="number" min={1} step={1} value={g.maxPerDay ?? ''} onChange={e => set({ maxPerDay: e.target.value ? Math.max(1, Math.round(Number(e.target.value))) : undefined })} />
          </Field>}
        </div>
        {badRange && <p className="err">Zwischen „Frühestens“ und „Spätestens“ muss mindestens eine Einheit passen.</p>}
        <Field label="Erlaubte Tage"><DayPicker value={g.days} onChange={days => set({ days })} /></Field>
        {!daily && <Field label="Bevorzugte Tage (optional)"><DayPicker value={g.preferredDays ?? []} onChange={preferredDays => set({ preferredDays })} /></Field>}
        {check('Nie an aufeinanderfolgenden Tagen', g.noConsecutive, noConsecutive => set({ noConsecutive }))}
        {!daily && check('Verpasstes der Vorwoche übertragen', g.carryOver, carryOver => set({ carryOver }))}
        <Field label="Farbe">
          <div className="colors">{COLORS.map(c => <button type="button" key={c} style={{ background: c }} className={c === g.color ? 'on' : ''} onClick={() => set({ color: c })} />)}</div>
        </Field>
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

export function EventsPanel({ data, update, today }: { data: Data; update: Update; today: string }) {
  const blank = (): FixedEvent => ({ id: uid(), title: '', start: 9 * 60, end: 10 * 60, date: today });
  const [ev, setEv] = useState<FixedEvent>(blank);
  const set = (p: Partial<FixedEvent>) => setEv({ ...ev, ...p });
  const editing = data.events.some(x => x.id === ev.id);
  const weekly = !ev.date;
  const save = () => {
    if (!ev.title.trim() || ev.end <= ev.start || (weekly && !ev.weekdays?.length)) return;
    const clean: FixedEvent = weekly ? { ...ev, date: undefined } : { ...ev, weekdays: undefined };
    update(d => ({ ...d, events: upsert(d.events, { ...clean, title: ev.title.trim() }) }));
    setEv(blank());
  };
  const sorted = [...data.events].sort((a, b) => (a.date ?? '0').localeCompare(b.date ?? '0') || a.start - b.start);
  return (
    <div className="panel">
      <ul className="list">
        {sorted.map(x => (
          <li key={x.id} onClick={() => setEv(x)} className={(x.id === ev.id ? 'sel ' : '') + (x.date && x.date < today ? 'old' : '')}>
            <i style={{ background: 'var(--event)' }} />
            <span>{x.title}</span>
            <span className="muted">{x.date ? fmtDay(x.date) : (x.weekdays ?? []).map(w => WEEKDAYS[w]).join(' ')} {minToHm(x.start)}–{minToHm(x.end)}{x.travelBefore || x.travelAfter ? ` · Fahrt ${(x.travelBefore ?? 0) + (x.travelAfter ?? 0)} min` : ''}</span>
          </li>
        ))}
      </ul>
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3>{editing ? 'Termin bearbeiten' : 'Neuer fester Termin'}</h3>
        <Field label="Titel"><input value={ev.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Arbeit, Arzt" /></Field>
        <div className="grid2">
          <Field label="Wiederholung">
            <select value={weekly ? 'w' : 'o'} onChange={e => set(e.target.value === 'w' ? { date: undefined, weekdays: ev.weekdays ?? [0, 1, 2, 3, 4] } : { date: today })}>
              <option value="o">einmalig</option>
              <option value="w">wöchentlich</option>
            </select>
          </Field>
          {!weekly && <Field label="Datum"><input type="date" value={ev.date} onChange={e => set({ date: e.target.value })} /></Field>}
          <Field label="Von"><input type="time" value={minToHm(ev.start)} onChange={e => e.target.value && set({ start: hmToMin(e.target.value) })} /></Field>
          <Field label="Bis"><input type="time" value={minToHm(ev.end)} onChange={e => e.target.value && set({ end: hmToMin(e.target.value) })} /></Field>
          <Field label="Anfahrt (min)"><input type="number" min={0} step={5} value={ev.travelBefore ?? 0} onChange={e => set({ travelBefore: Math.max(0, Number(e.target.value)) || undefined })} /></Field>
          <Field label="Rückweg (min)"><input type="number" min={0} step={5} value={ev.travelAfter ?? 0} onChange={e => set({ travelAfter: Math.max(0, Number(e.target.value)) || undefined })} /></Field>
        </div>
        {weekly && <Field label="Tage"><DayPicker value={ev.weekdays ?? []} onChange={weekdays => set({ weekdays })} /></Field>}
        {ev.end <= ev.start && <p className="err">Ende muss nach dem Beginn liegen.</p>}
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

export function TasksPanel({ data, update }: { data: Data; update: Update }) {
  const blank = (): Task => ({ id: uid(), title: '', minutes: 60, priority: 2, done: false });
  const [t, setT] = useState<Task>(blank);
  const set = (p: Partial<Task>) => setT({ ...t, ...p });
  const editing = data.tasks.some(x => x.id === t.id);
  const save = () => {
    if (!t.title.trim() || t.minutes <= 0) return;
    update(d => ({ ...d, tasks: upsert(d.tasks, { ...t, title: t.title.trim(), deadline: t.deadline || undefined }) }));
    setT(blank());
  };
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
        <Field label="Titel"><input value={t.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Steuererklärung" /></Field>
        <div className="grid2">
          <Field label="Aufwand (min)"><input type="number" min={15} step={15} value={t.minutes} onChange={e => set({ minutes: Number(e.target.value) })} /></Field>
          <Field label="Deadline (optional)"><input type="date" value={t.deadline ?? ''} onChange={e => set({ deadline: e.target.value || undefined })} /></Field>
          <Field label="Priorität">
            <select value={t.priority} onChange={e => set({ priority: Number(e.target.value) as Task['priority'] })}>
              <option value={1}>hoch</option><option value={2}>normal</option><option value={3}>niedrig</option>
            </select>
          </Field>
        </div>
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

export function SettingsPanel({ data, update }: { data: Data; update: Update }) {
  const s = data.settings;
  const set = (p: Partial<typeof s>) => update(d => ({ ...d, settings: { ...d.settings, ...p } }));
  const exportJson = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url; a.download = `allplan-backup-${new Date().toISOString().slice(0, 10)}.json`; a.click();
    URL.revokeObjectURL(url);
  };
  const importJson = async (f: File | undefined) => {
    if (!f) return;
    try { const d = normalize(JSON.parse(await f.text())); update(() => d); } catch { alert('Datei konnte nicht gelesen werden.'); }
  };
  return (
    <div className="panel form">
      <h3>Planung</h3>
      <div className="grid2">
        <Field label="Tag beginnt"><input type="time" value={minToHm(s.dayStart)} onChange={e => e.target.value && set({ dayStart: hmToMin(e.target.value) })} /></Field>
        <Field label="Tag endet"><input type="time" value={minToHm(s.dayEnd)} onChange={e => e.target.value && set({ dayEnd: hmToMin(e.target.value) })} /></Field>
        <Field label="Puffer zwischen Blöcken (min)"><input type="number" min={0} step={5} value={s.buffer} onChange={e => set({ buffer: Number(e.target.value) })} /></Field>
        <Field label="Max. geplant pro Tag (h)"><input type="number" min={0.5} step={0.5} value={s.maxPerDay / 60} onChange={e => set({ maxPerDay: Number(e.target.value) * 60 })} /></Field>
        <Field label="Erinnerung vorher (min)"><input type="number" min={0} step={5} value={s.remindMin} onChange={e => set({ remindMin: Number(e.target.value) })} /></Field>
      </div>
      <p className="muted">„Max. geplant pro Tag“ zählt nur Ziele und Aufgaben, nicht feste Termine.</p>
      <Field label="Freie Tage (keine Ziele und Aufgaben)"><DayPicker value={s.freeDays ?? []} onChange={freeDays => set({ freeDays })} /></Field>
      <h3>Daten</h3>
      <p className="muted">Deine Daten liegen nur in diesem Browser. Mach ab und zu ein Backup.</p>
      <div className="row">
        <button onClick={exportJson}>Backup exportieren</button>
        <label className="button">Backup importieren<input type="file" accept="application/json" hidden onChange={e => importJson(e.target.files?.[0])} /></label>
        <button className="danger" onClick={() => confirm('Wirklich alle Daten löschen?') && update(() => emptyData())}>Alles löschen</button>
      </div>
    </div>
  );
}
