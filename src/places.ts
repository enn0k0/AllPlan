/**
 * Orte & Zeitfenster: Hilfsfunktionen ohne React (Auflösen von placeId, Migration freier Ortstexte, Vorlieben).
 * Zeitfenster selbst sind FixedEvents mit `kind: 'window'` (siehe windowsOn in scheduler.ts).
 */
import { CalendarExtras, COLORS, Data, FixedEvent, ID, Place, PlacePrefs } from './types';

/** Vergleichsform eines Ortstexts: getrimmt, Leerraum zusammengefasst, ohne Groß-/Kleinschreibung. */
export const normPlace = (s: string) => s.trim().replace(/\s+/g, ' ').toLocaleLowerCase('de-DE');

/** Anzeigeform eines Ortstexts (getrimmt, Leerraum zusammengefasst). */
export const tidyPlace = (s: string) => s.trim().replace(/\s+/g, ' ');

/** FNV-1a (32 bit) als Hex – für stabile IDs. */
function fnv(s: string) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * Stabile ID eines aus freiem Text übernommenen Orts. Mehrere Geräte migrieren unabhängig voneinander – gleiche
 * Texte ergeben so dieselbe ID und werden beim Sync nicht verdoppelt.
 */
export const placeIdFor = (text: string) => `pl-${fnv(normPlace(text))}`;

export const isWindow = (e: Pick<FixedEvent, 'kind'>) => e.kind === 'window';

export const placeById = (data: Pick<Data, 'places'>, id: ID | undefined): Place | undefined =>
  id ? (data.places ?? []).find(p => p.id === id) : undefined;

/** Ort mit diesem Namen (normalisiert verglichen). */
export const placeByName = (data: Pick<Data, 'places'>, name: string): Place | undefined => {
  const k = normPlace(name);
  return k ? (data.places ?? []).find(p => normPlace(p.name) === k) : undefined;
};

/** Text für Apple (LOCATION): Adresse, sonst Name. */
export const placeLocation = (p: Place) => tidyPlace(p.address ?? '') || tidyPlace(p.name);

/**
 * Wirksamer Ort eines Eintrags (Ziel, Aufgabe, Termin) ohne Block-Regeln: verknüpfter Ort vor freiem Text.
 * `place` nur bei verknüpftem (existierendem) Ort.
 */
export function itemPlace(data: Pick<Data, 'places'>, x: CalendarExtras): { place?: Place; location?: string } {
  const p = placeById(data, x.placeId);
  if (p) return { place: p, location: placeLocation(p) };
  const t = x.location?.trim();
  return t ? { location: t } : {};
}

/** Titel eines Termins: Zeitfenster heißen wie ihr Ort. */
export const eventTitle = (data: Pick<Data, 'places'>, e: FixedEvent) =>
  (isWindow(e) ? placeById(data, e.placeId)?.name : undefined) ?? e.title;

/** Farbe eines Zeitfensters (Farbe des Orts). */
export const windowColor = (data: Pick<Data, 'places'>, e: FixedEvent) => placeById(data, e.placeId)?.color ?? 'var(--event)';

/** Gültige Vorlieben (nur existierende Orte; ausgeschlossen schlägt bevorzugt). */
export function prefsOf(data: Pick<Data, 'places'>, x: PlacePrefs): { preferred: ID[]; excluded: ID[] } {
  const ids = new Set((data.places ?? []).map(p => p.id));
  const excluded = (x.excludedPlaces ?? []).filter(id => ids.has(id));
  const preferred = (x.preferredPlaces ?? []).filter(id => ids.has(id) && !excluded.includes(id));
  return { preferred, excluded };
}

/** Für Formulare: leere Listen entfernen, Überschneidungen auflösen (ausgeschlossen gewinnt). */
export function cleanPrefs<T extends PlacePrefs>(x: T): T {
  const out = { ...x };
  const ex = [...new Set(out.excludedPlaces ?? [])];
  const pr = [...new Set(out.preferredPlaces ?? [])].filter(id => !ex.includes(id));
  out.excludedPlaces = ex.length ? ex : undefined;
  out.preferredPlaces = pr.length ? pr : undefined;
  return out;
}

/**
 * Migration (Datenversion 3): Gleiche freie Ortstexte (normPlace) an Terminen, Zielen und Aufgaben werden zu einem
 * Ort zusammengefasst; die Einträge bekommen `placeId`, der freie Text bleibt erhalten (Rückfall für ältere
 * Versionen). Blöcke behalten ihren Text (Block-Ort ist eine Überschreibung „nur dieser Termin“).
 * Bestehende Orte mit gleichem Namen werden wiederverwendet. Ohne Seiteneffekte; liefert neue Listen.
 */
export function linkLocations<D extends Pick<Data, 'places' | 'events' | 'goals' | 'tasks'>>(d: D): D {
  const places: Place[] = [...(d.places ?? [])];
  const byKey = new Map(places.map(p => [normPlace(p.name), p] as const));
  const link = <T extends CalendarExtras>(x: T): T => {
    if (!x || typeof x !== 'object' || x.placeId || typeof x.location !== 'string') return x;
    const key = normPlace(x.location);
    if (!key) return x;
    let p = byKey.get(key);
    if (!p) {
      const id = placeIdFor(key);
      p = { id, name: tidyPlace(x.location), color: COLORS[parseInt(id.slice(-6), 16) % COLORS.length] };
      places.push(p);
      byKey.set(key, p);
    }
    return { ...x, placeId: p.id };
  };
  return {
    ...d,
    events: (d.events ?? []).map(link),
    goals: (d.goals ?? []).map(link),
    tasks: (d.tasks ?? []).map(link),
    places,
  };
}

/** Normalisiert Orte aus unbekannter Quelle (Import, Server): nur Einträge mit id und Namen, Farbe „#RRGGBB“. */
export function normalizePlaces(x: unknown): Place[] {
  if (!Array.isArray(x)) return [];
  const out: Place[] = [];
  for (const p of x) {
    if (!p || typeof p !== 'object' || typeof (p as Place).id !== 'string' || typeof (p as Place).name !== 'string') continue;
    const q = p as Place;
    const color = typeof q.color === 'string' && /^#[0-9a-f]{6}$/i.test(q.color) ? q.color : COLORS[out.length % COLORS.length];
    out.push({ ...q, color });
  }
  return out;
}

/**
 * Ort löschen: seine Zeitfenster entfallen; Einträge, die ihn nutzen, behalten ihn als freien Text (Adresse bzw.
 * Name, falls sie keinen eigenen Text haben); Vorlieben und Block-Verknüpfungen werden entfernt.
 */
export function removePlace(d: Data, id: ID): Data {
  const p = placeById(d, id);
  const text = p ? placeLocation(p) : undefined;
  const unlink = <T extends CalendarExtras & PlacePrefs>(x: T): T => {
    if (x.placeId !== id && !x.preferredPlaces?.includes(id) && !x.excludedPlaces?.includes(id)) return x;
    const out = { ...x };
    if (out.placeId === id) {
      delete out.placeId;
      if (!out.location?.trim() && text) out.location = text;
    }
    if (out.preferredPlaces) { const l = out.preferredPlaces.filter(y => y !== id); if (l.length) out.preferredPlaces = l; else delete out.preferredPlaces; }
    if (out.excludedPlaces) { const l = out.excludedPlaces.filter(y => y !== id); if (l.length) out.excludedPlaces = l; else delete out.excludedPlaces; }
    return out;
  };
  return {
    ...d,
    places: (d.places ?? []).filter(x => x.id !== id),
    events: d.events.filter(e => !(isWindow(e) && e.placeId === id)).map(unlink),
    goals: d.goals.map(unlink),
    tasks: d.tasks.map(unlink),
    blocks: d.blocks.map(b => {
      if (b.placeId !== id) return b;
      const c = { ...b };
      delete c.placeId;
      return c;
    }),
  };
}
