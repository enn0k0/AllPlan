/**
 * Drei-Wege-Zusammenführung für synchronisierte Dokumente (vor allem das Planer-`Data`-Objekt).
 * Bewusst generisch: Es wird nur die Form der Daten ausgewertet, nicht das konkrete Datenmodell.
 *
 * Regeln:
 * - Arrays aus Objekten mit `id` (events, goals, tasks, blocks, absences, …) werden je id zusammengeführt.
 *   Hat nur eine Seite gegenüber `base` geändert, hinzugefügt oder gelöscht, gilt diese.
 *   Haben beide dieselbe id geändert, wird feldweise entschieden: je Feld gilt die Seite, die es geändert hat;
 *   haben beide dasselbe Feld geändert, gewinnt bei `blocks` der Server (remote) für Zeit, Status, `locked`
 *   und die Detailfelder (Änderungen aus Apple Kalender), sonst – und bei allen anderen Arten – lokal.
 *   Gelöscht auf der einen und geändert auf der anderen Seite: Der geänderte Eintrag bleibt erhalten.
 * - `external` und `appleCalendars` kommen immer vom Server.
 * - `history` (Wochen-Zusammenfassungen): Vereinigung beider Seiten je Woche.
 * - `settings`: feldweise, bei Konflikt lokal.
 * - Alle anderen Felder: lokal, außer nur der Server hat geändert.
 */

type Obj = Record<string, unknown>;

/** Felder von Blöcken, bei denen der Server (Apple Kalender) im Konfliktfall gewinnt. */
export const REMOTE_BLOCK_FIELDS = ['date', 'start', 'end', 'weekStart', 'status', 'locked', 'location', 'notes', 'url', 'alarms'];

/** Schlüssel, die immer vom Server kommen. */
export const SERVER_OWNED_KEYS = ['external', 'appleCalendars'];

const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);

/** JSON mit sortierten Schlüsseln (undefined fällt weg) – für Vergleiche. */
export function stableStringify(x: unknown): string {
  if (Array.isArray(x)) return `[${x.map(v => (v === undefined ? 'null' : stableStringify(v))).join(',')}]`;
  if (isObj(x)) {
    const keys = Object.keys(x).filter(k => x[k] !== undefined).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(x[k])}`).join(',')}}`;
  }
  return JSON.stringify(x) ?? 'null';
}

export const deepEqual = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);

const hasId = (x: unknown): x is Obj & { id: string } => isObj(x) && typeof x.id === 'string';

/** Ist das ein Array aus Objekten mit `id`? (Ein leeres Array zählt mit, wenn eine andere Seite eines hat.) */
const isIdArray = (x: unknown): x is (Obj & { id: string })[] => Array.isArray(x) && x.every(hasId);

/**
 * Vergleichsform eines Dokuments: Arrays mit ids nach id sortiert, vom Server verwaltete Schlüssel entfernt.
 * Zwei Stände mit gleicher Vergleichsform gelten als inhaltlich gleich (z. B. nach einem reinen Neuplanen,
 * das nur die Reihenfolge der Blöcke ändert).
 */
export function canonical(x: unknown, omit: string[] = SERVER_OWNED_KEYS): string {
  const norm = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const items = v.map(norm);
      return isIdArray(v) ? [...items].sort((a, b) => ((a as Obj).id as string).localeCompare((b as Obj).id as string)) : items;
    }
    if (isObj(v)) {
      const o: Obj = {};
      for (const [k, val] of Object.entries(v)) o[k] = norm(val);
      return o;
    }
    return v;
  };
  if (isObj(x)) {
    const o: Obj = { ...x };
    for (const k of omit) delete o[k];
    return stableStringify(norm(o));
  }
  return stableStringify(norm(x));
}

/** Feldweise Drei-Wege-Zusammenführung zweier Objekte. `remoteWins` bestimmt bei echten Konflikten. */
function mergeFields(base: Obj | undefined, local: Obj, remote: Obj, remoteWins: (field: string) => boolean): Obj {
  const out: Obj = {};
  const keys = new Set([...Object.keys(local), ...Object.keys(remote)]);
  for (const k of keys) {
    const b = base?.[k], l = local[k], r = remote[k];
    const lCh = !deepEqual(l, b), rCh = !deepEqual(r, b);
    const v = !rCh ? l : !lCh ? r : remoteWins(k) ? r : l;
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** Zusammenführung eines Arrays aus Objekten mit `id`. */
function mergeById(kind: string, base: Obj[], local: Obj[], remote: Obj[]): Obj[] {
  const B = new Map(base.map(x => [x.id as string, x]));
  const L = new Map(local.map(x => [x.id as string, x]));
  const R = new Map(remote.map(x => [x.id as string, x]));
  const remoteWins = kind === 'blocks' ? (f: string) => REMOTE_BLOCK_FIELDS.includes(f) : () => false;

  const pick = (id: string): Obj | undefined => {
    const b = B.get(id), l = L.get(id), r = R.get(id);
    if (l && r) {
      if (deepEqual(l, r)) return l;
      const lCh = !deepEqual(l, b), rCh = !deepEqual(r, b);
      if (!rCh) return l;
      if (!lCh) return r;
      return mergeFields(b, l, r, remoteWins);
    }
    if (l) return !b || !deepEqual(l, b) ? l : undefined; // neu oder lokal geändert → bleibt; sonst remote gelöscht
    if (r) return !b || !deepEqual(r, b) ? r : undefined; // neu oder remote geändert → bleibt; sonst lokal gelöscht
    return undefined; // beidseitig gelöscht
  };

  const out: Obj[] = [];
  const seen = new Set<string>();
  // Reihenfolge: lokale Reihenfolge, dann neue Einträge vom Server
  for (const id of [...L.keys(), ...R.keys()]) {
    if (seen.has(id)) continue;
    seen.add(id);
    const v = pick(id);
    if (v) out.push(v);
  }
  return out;
}

/**
 * Drei-Wege-Zusammenführung. `base` ist der letzte mit dem Server abgestimmte Stand (oder null, wenn es
 * keinen gibt – dann gilt alles als auf beiden Seiten neu).
 */
/** Wochen-Zusammenfassungen beider Seiten vereinen (je Woche eine; bei beiden vorhanden: lokale). */
function mergeHistory(l: unknown, r: unknown): Obj[] {
  const byWeek = new Map<string, Obj>();
  for (const w of [...(Array.isArray(r) ? r : []), ...(Array.isArray(l) ? l : [])])
    if (isObj(w) && typeof w.weekStart === 'string') byWeek.set(w.weekStart, w);
  return [...byWeek.values()].sort((a, b) => String(a.weekStart).localeCompare(String(b.weekStart)));
}

export function mergeData<T>(base: T | null | undefined, local: T, remote: T): T {
  const B = (isObj(base) ? base : {}) as Obj;
  const L = local as unknown as Obj, R = remote as unknown as Obj;
  if (!isObj(L) || !isObj(R)) return local;
  const out: Obj = {};
  const keys = new Set([...Object.keys(L), ...Object.keys(R)]);
  for (const k of keys) {
    const b = B[k], l = L[k], r = R[k];
    let v: unknown;
    if (SERVER_OWNED_KEYS.includes(k)) v = r;
    else if (k === 'history' && (Array.isArray(l) || Array.isArray(r))) v = mergeHistory(l, r);
    else if ((l === undefined || isIdArray(l)) && (r === undefined || isIdArray(r)) && (b === undefined || isIdArray(b)) && (l !== undefined || r !== undefined) && (Array.isArray(l) || Array.isArray(r))) {
      v = mergeById(k, (b as Obj[]) ?? [], (l as Obj[]) ?? [], (r as Obj[]) ?? []);
    } else if (k === 'settings' && isObj(l) && isObj(r)) {
      v = mergeFields(isObj(b) ? b : undefined, l, r, () => false);
    } else {
      v = deepEqual(l, b) && !deepEqual(r, b) ? r : l;
    }
    if (v !== undefined) out[k] = v;
  }
  return out as T;
}
