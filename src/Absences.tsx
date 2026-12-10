import { useState } from 'react';
import { fmtDay, uid } from './time';
import { Absence, Data } from './types';

type Update = (fn: (d: Data) => Data) => void;

const span = (a: Absence) => (a.from === a.to ? fmtDay(a.from) : `${fmtDay(a.from)} – ${fmtDay(a.to)}`);

/** Urlaub (in der Oberfläche immer „Urlaub“, auch für krank o. Ä.): Liste plus Formular (anlegen, bearbeiten, löschen). */
export function AbsencesPanel({ data, update, today }: { data: Data; update: Update; today: string }) {
  const blank = (): Absence => ({ id: uid(), title: 'Urlaub', from: today, to: today, skipRecurring: true });
  const [a, setA] = useState<Absence>(blank);
  const set = (p: Partial<Absence>) => setA({ ...a, ...p });
  const list = data.absences ?? [];
  const editing = list.some(x => x.id === a.id);
  const bad = !a.from || !a.to || a.to < a.from;
  const save = () => {
    if (!a.title.trim() || bad) return;
    const clean: Absence = { ...a, title: a.title.trim(), skipRecurring: a.skipRecurring !== false };
    update(d => {
      const cur = d.absences ?? [];
      return { ...d, absences: cur.some(x => x.id === clean.id) ? cur.map(x => (x.id === clean.id ? clean : x)) : [...cur, clean] };
    });
    setA(blank());
  };
  const remove = () => {
    update(d => ({ ...d, absences: (d.absences ?? []).filter(x => x.id !== a.id) }));
    setA(blank());
  };
  const sorted = [...list].sort((x, y) => x.from.localeCompare(y.from));

  return (
    <div className="panel absences">
      <h3>Urlaub</h3>
      {sorted.length ? (
        <ul className="list">
          {sorted.map(x => (
            <li key={x.id} onClick={() => setA(x)} className={(x.id === a.id ? 'sel ' : '') + (x.to < today ? 'old' : '')}>
              <span aria-hidden>🏖</span>
              <span>{x.title}</span>
              <span className="muted">{span(x)}{x.skipRecurring === false ? ' · Termine bleiben' : ''}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted small">Noch kein Urlaub eingetragen. An Urlaubstagen plant der Assistent nichts ein; Wochenziele werden anteilig gekürzt.</p>}
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <label className="field"><span>Titel</span>
          <input value={a.title} onChange={e => set({ title: e.target.value })} placeholder="z. B. Sommerurlaub, krank" />
        </label>
        <div className="grid2">
          <label className="field"><span>Von</span>
            <input type="date" value={a.from} onChange={e => set({ from: e.target.value, to: a.to < e.target.value ? e.target.value : a.to })} />
          </label>
          <label className="field"><span>Bis (inklusive)</span>
            <input type="date" value={a.to} min={a.from} onChange={e => set({ to: e.target.value })} />
          </label>
        </div>
        <label className="abs-check">
          <input type="checkbox" checked={a.skipRecurring !== false} onChange={e => set({ skipRecurring: e.target.checked })} />
          Wöchentliche Termine entfallen
        </label>
        {bad && <p className="err">Das Ende muss am oder nach dem Beginn liegen.</p>}
        <div className="row">
          <button className="primary" type="submit" disabled={bad || !a.title.trim()}>{editing ? 'Speichern' : 'Urlaub hinzufügen'}</button>
          {editing && <>
            <button type="button" onClick={() => setA(blank())}>Abbrechen</button>
            <button type="button" className="danger" onClick={remove}>Löschen</button>
          </>}
        </div>
      </form>
    </div>
  );
}
