/**
 * Oberfläche für Orte & Zeitfenster: Reiter „Orte“ (Verwalten), Ortsauswahl in „Details“, Vorlieben in Ziel- und
 * Aufgabenformularen, Ortsauswahl für Zeitfenster.
 */
import { ReactNode, useState } from 'react';
import { CalendarExtras, Data, ID, Place, PlacePrefs } from './types';
import { isWindow, placeLocation, removePlace, tidyPlace } from './places';
import { minToHm, fmtDay, uid, WEEKDAYS } from './time';
import { paletteOf } from './theme';
import { safeHex } from './appleCalendars';
import { suggestLocations, SuggestIndex } from './suggest';
import { SuggestField } from './Suggest';

type Update = (fn: (d: Data) => Data) => void;

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="field"><span>{label}</span>{children}</label>
);
const Group = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="field"><span>{label}</span>{children}</div>
);

/** Farbpunkt eines Orts (nur echte Hex-Farben gelangen in CSS). */
export const PlaceDot = ({ p }: { p: Pick<Place, 'color'> }) => <i className="place-dot" style={{ background: safeHex(p.color) ?? 'var(--event)' }} aria-hidden />;

/** Chips zur Auswahl mehrerer Orte. */
function PlaceChips({ places, value, onToggle, label }: { places: Place[]; value: ID[]; onToggle: (id: ID) => void; label: string }) {
  return (
    <div className="days place-chips" role="group" aria-label={label}>
      {places.map(p => (
        <button type="button" key={p.id} className={value.includes(p.id) ? 'on' : ''} aria-pressed={value.includes(p.id)} onClick={() => onToggle(p.id)}>
          <PlaceDot p={p} />{p.name}
        </button>
      ))}
    </div>
  );
}

/**
 * Ort in „Details“: Ort per Chip wählen (verknüpft, Apple bekommt dessen Adresse) oder freien Text eingeben.
 * Tippen löst die Verknüpfung; ein Chip ersetzt den freien Text.
 */
export function PlaceField({ places, value, onChange, suggest }: { places: Place[]; value: CalendarExtras; onChange: (p: CalendarExtras) => void; suggest?: SuggestIndex }) {
  const sel = places.find(p => p.id === value.placeId);
  return (
    <Group label="Ort">
      {places.length > 0 && (
        <div className="days place-chips" role="radiogroup" aria-label="Ort wählen">
          {places.map(p => (
            <button type="button" key={p.id} role="radio" aria-checked={sel?.id === p.id} className={sel?.id === p.id ? 'on' : ''}
              onClick={() => onChange(sel?.id === p.id ? { placeId: undefined } : { placeId: p.id, location: undefined })}>
              <PlaceDot p={p} />{p.name}
            </button>
          ))}
        </div>
      )}
      {suggest
        ? <SuggestField aria-label="Ort als freier Text" value={sel ? '' : value.location ?? ''} heading="Orte"
          placeholder={sel ? `${placeLocation(sel)} (oder freier Text)` : places.length ? 'oder freier Text' : 'z. B. Fitnessstudio'}
          onChange={v => onChange({ placeId: undefined, location: v })} suggestions={q => suggestLocations(suggest, q)}
          onPick={s => onChange(s.attrs.placeId ? { placeId: s.attrs.placeId, location: undefined } : { placeId: undefined, location: s.attrs.location ?? s.title })} />
        : <input aria-label="Ort als freier Text" value={sel ? '' : value.location ?? ''}
          placeholder={sel ? `${placeLocation(sel)} (oder freier Text)` : places.length ? 'oder freier Text' : 'z. B. Fitnessstudio'}
          onChange={e => onChange({ placeId: undefined, location: e.target.value })} />}
    </Group>
  );
}

/** „Bevorzugte Orte“ / „Ausgeschlossene Orte“ für Ziele und Aufgaben (generisch für alles mit PlacePrefs). */
export function PlacePrefsField({ places, value, onChange }: { places: Place[]; value: PlacePrefs; onChange: (p: PlacePrefs) => void }) {
  if (!places.length) return null;
  const pref = value.preferredPlaces ?? [], ex = value.excludedPlaces ?? [];
  const toggle = (list: 'preferredPlaces' | 'excludedPlaces', id: ID) => {
    const cur = list === 'preferredPlaces' ? pref : ex;
    const other = list === 'preferredPlaces' ? 'excludedPlaces' : 'preferredPlaces';
    const next = cur.includes(id) ? cur.filter(x => x !== id) : [...cur, id];
    onChange({ [list]: next.length ? next : undefined, [other]: (value[other] ?? []).filter(x => x !== id) });
  };
  return (
    <>
      <Group label="Bevorzugte Orte (optional)"><PlaceChips places={places} value={pref} onToggle={id => toggle('preferredPlaces', id)} label="Bevorzugte Orte" /></Group>
      <Group label="Ausgeschlossene Orte (optional)"><PlaceChips places={places} value={ex} onToggle={id => toggle('excludedPlaces', id)} label="Ausgeschlossene Orte" /></Group>
      <p className="muted small">Bevorzugt: zuerst in Zeitfenstern dieser Orte, sind sie voll, auch anderswo. Ausgeschlossen: nie in Zeitfenstern dieser Orte. Nichts gewählt = überall.</p>
    </>
  );
}

/** Auswahl des Orts eines Zeitfensters. */
export function PlaceSelect({ places, value, onChange }: { places: Place[]; value: ID | undefined; onChange: (id: ID) => void }) {
  return (
    <Field label="Ort">
      <select value={value ?? ''} onChange={e => e.target.value && onChange(e.target.value)} required>
        {!value && <option value="">Ort wählen …</option>}
        {places.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>
    </Field>
  );
}

/* ---------------- Reiter „Orte“ ---------------- */

const APPLE_LABEL: Record<'' | 'on' | 'off', string> = { '': 'wie Einstellung', on: 'immer übertragen', off: 'nie übertragen' };

export function PlacesPanel({ data, update }: { data: Data; update: Update }) {
  const palette = paletteOf(data.settings);
  const places = data.places ?? [];
  const blank = (): Place => ({ id: uid(), name: '', color: palette[places.length % palette.length] });
  const [p, setP] = useState<Place>(blank);
  const set = (x: Partial<Place>) => setP({ ...p, ...x });
  const editing = places.some(x => x.id === p.id);
  const dup = places.some(x => x.id !== p.id && tidyPlace(x.name).toLowerCase() === tidyPlace(p.name).toLowerCase());
  const save = () => {
    const name = tidyPlace(p.name);
    if (!name || dup) return;
    const clean: Place = { ...p, name, address: p.address?.trim() || undefined, appleWindows: p.appleWindows || undefined };
    update(d => ({
      ...d,
      places: (d.places ?? []).some(x => x.id === clean.id) ? d.places.map(x => (x.id === clean.id ? clean : x)) : [...(d.places ?? []), clean],
      // Titel der Zeitfenster mitführen (angezeigt wird ohnehin der Name des Orts)
      events: d.events.map(e => (isWindow(e) && e.placeId === clean.id && e.title !== name ? { ...e, title: name } : e)),
    }));
    setP(blank());
  };
  const windows = data.events.filter(e => isWindow(e) && e.placeId === p.id);
  const users = (id: ID) => [...data.goals, ...data.tasks, ...data.events.filter(e => !isWindow(e))].map(x => x as CalendarExtras & PlacePrefs)
    .filter(x => x.placeId === id || x.preferredPlaces?.includes(id) || x.excludedPlaces?.includes(id)).length;
  const countOf = (id: ID) => data.events.filter(e => isWindow(e) && e.placeId === id).length;
  return (
    <div className="panel places-panel">
      <ul className="list">
        {places.map(x => (
          <li key={x.id} onClick={() => setP(x)} className={x.id === p.id ? 'sel' : ''}>
            <i style={{ background: safeHex(x.color) ?? 'var(--event)' }} />
            <span>{x.name}</span>
            <span className="muted">{[x.address, (n => (n ? `${n} Zeitfenster` : ''))(countOf(x.id))].filter(Boolean).join(' · ')}</span>
          </li>
        ))}
      </ul>
      {!places.length && <p className="muted small">Noch keine Orte. Orte sind z. B. „Uni“, „Coworking“ oder „Zuhause“ – mit Zeitfenstern dort plant der Assistent passende Ziele und Aufgaben bevorzugt an diesem Ort.</p>}
      <form className="form" onSubmit={e => { e.preventDefault(); save(); }}>
        <h3>{editing ? 'Ort bearbeiten' : 'Neuer Ort'}</h3>
        <Field label="Name"><input value={p.name} onChange={e => set({ name: e.target.value })} placeholder="z. B. Coworking" /></Field>
        {dup && <p className="err">Diesen Ort gibt es schon.</p>}
        <Field label="Adresse (optional)"><input value={p.address ?? ''} onChange={e => set({ address: e.target.value })} placeholder="z. B. Hauptstr. 1, Berlin" /></Field>
        <p className="muted small">Die Adresse (sonst der Name) landet als Ort in Apple Kalender.</p>
        <Group label="Farbe">
          <div className="colors">{(c => [...(palette.includes(c) ? [] : [c]), ...palette])(p.color).map(c => (
            <button type="button" key={c} style={{ background: c }} className={c === p.color ? 'on' : ''}
              aria-label={`Farbe ${c}`} aria-pressed={c === p.color} onClick={() => set({ color: c })} />
          ))}</div>
        </Group>
        <Field label="Zeitfenster nach Apple Kalender">
          <select value={p.appleWindows ?? ''} onChange={e => set({ appleWindows: (e.target.value || undefined) as Place['appleWindows'] })}>
            {(['', 'on', 'off'] as const).map(k => <option key={k} value={k}>{APPLE_LABEL[k]}{k === '' ? ` (${data.settings.appleWindows ? 'an' : 'aus'})` : ''}</option>)}
          </select>
        </Field>
        {editing && (
          <>
            <h3>Zeitfenster ({windows.length})</h3>
            {windows.length ? (
              <ul className="exc">
                {windows.map(w => (
                  <li key={w.id}>
                    <span>{w.date ? fmtDay(w.date) : (w.weekdays ?? []).map(x => WEEKDAYS[x]).join(' ')}</span>
                    <span className="muted">{minToHm(w.start)}–{minToHm(w.end)}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="muted small">Zeitfenster legst du unter „Termine“ an (Art „Zeitfenster an einem Ort“), im Kalender über „＋“ oder per
              Schnelleingabe, z. B. „{p.name || 'Uni'} morgen 13–18“. Sie blockieren nichts; feste Termine darin schon.</p>
          </>
        )}
        <div className="row">
          <button className="primary" type="submit">{editing ? 'Speichern' : 'Hinzufügen'}</button>
          {editing && <>
            <button type="button" onClick={() => setP(blank())}>Abbrechen</button>
            <button type="button" className="danger" onClick={() => {
              const n = windows.length, u = users(p.id);
              if ((n || u) && !confirm(`Ort „${p.name}“ löschen?${n ? ` ${n} Zeitfenster werden gelöscht.` : ''}${u ? ` ${u} Einträge verlieren die Verknüpfung (der Ort bleibt dort als Text).` : ''}`)) return;
              update(d => removePlace(d, p.id));
              setP(blank());
            }}>Löschen</button>
          </>}
        </div>
      </form>
    </div>
  );
}
