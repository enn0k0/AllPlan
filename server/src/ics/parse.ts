/** Minimaler iCalendar-Parser (RFC 5545): Zeilen entfalten, Eigenschaften mit Parametern, Komponentenbaum. */

export interface Prop {
  name: string;
  params: Record<string, string>;
  value: string;
  /** Originalzeile (entfaltet), um fremde Eigenschaften unverändert zurückzuschreiben. */
  raw: string;
}

export interface Component {
  name: string;
  props: Prop[];
  components: Component[];
}

/** Entfaltet umbrochene Zeilen (CRLF/LF gefolgt von Leerzeichen oder Tab). */
export function unfold(text: string): string[] {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\n[ \t]/g, '')
    .split('\n')
    .filter(l => l.trim() !== '');
}

/** Zerlegt eine Inhaltszeile `NAME;P1=a;P2="b;c":wert`. */
export function parseLine(line: string): Prop {
  let i = 0;
  const n = line.length;
  while (i < n && line[i] !== ';' && line[i] !== ':') i++;
  const name = line.slice(0, i).toUpperCase();
  const params: Record<string, string> = {};
  while (i < n && line[i] === ';') {
    i++;
    let k = i;
    while (k < n && line[k] !== '=' && line[k] !== ';' && line[k] !== ':') k++;
    const pname = line.slice(i, k).toUpperCase();
    i = k;
    let pval = '';
    if (line[i] === '=') {
      i++;
      const parts: string[] = [];
      for (;;) {
        if (line[i] === '"') {
          const close = line.indexOf('"', i + 1);
          const end = close < 0 ? n : close;
          parts.push(line.slice(i + 1, end));
          i = end + 1;
        } else {
          let e = i;
          while (e < n && line[e] !== ',' && line[e] !== ';' && line[e] !== ':') e++;
          parts.push(line.slice(i, e));
          i = e;
        }
        if (line[i] === ',') { i++; continue; }
        break;
      }
      pval = parts.join(',');
    }
    params[pname] = pval;
  }
  const value = i < n && line[i] === ':' ? line.slice(i + 1) : '';
  return { name, params, value, raw: line };
}

/** Hebt TEXT-Escapes auf: \n \N \, \; \\ */
export function unescapeText(v: string): string {
  return v.replace(/\\([nN,;\\])/g, (_, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

/** Höchste erlaubte Verschachtelungstiefe von Komponenten (VCALENDAR › VEVENT › VALARM = 3). */
export const MAX_DEPTH = 16;

/** Parst einen iCalendar-Text; liefert die Wurzelkomponenten (meist ein VCALENDAR). */
export function parseIcs(text: string): Component[] {
  const roots: Component[] = [];
  const stack: Component[] = [];
  for (const line of unfold(text)) {
    const p = parseLine(line);
    if (p.name === 'BEGIN') {
      // Echte Kalender sind höchstens 3–4 Ebenen tief; tiefere Verschachtelung ist manipuliert und würde das
      // Zurücksuchen bei END sowie rekursive Auswertungen teuer machen.
      if (stack.length >= MAX_DEPTH) throw new Error('iCalendar-Daten zu tief verschachtelt');
      const c: Component = { name: p.value.trim().toUpperCase(), props: [], components: [] };
      if (stack.length) stack[stack.length - 1].components.push(c);
      else roots.push(c);
      stack.push(c);
    } else if (p.name === 'END') {
      const want = p.value.trim().toUpperCase();
      // Tolerant gegenüber fehlerhafter Verschachtelung: bis zur passenden Komponente zurück.
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].name === want) { stack.length = k; break; }
      }
    } else if (stack.length) {
      stack[stack.length - 1].props.push(p);
    }
  }
  return roots;
}

export const prop = (c: Component, name: string) => c.props.find(p => p.name === name);
export const props = (c: Component, name: string) => c.props.filter(p => p.name === name);
export const textOf = (c: Component, name: string) => {
  const p = prop(c, name);
  return p ? unescapeText(p.value) : undefined;
};

/** Alle Komponenten eines Typs (rekursiv). */
export function findComponents(roots: Component[], name: string): Component[] {
  const out: Component[] = [];
  const walk = (c: Component) => {
    if (c.name === name) out.push(c);
    c.components.forEach(walk);
  };
  roots.forEach(walk);
  return out;
}

/** Dauer `[+-]P[nW][nD][T[nH][nM][nS]]` in Sekunden; null bei ungültigem Wert. */
export function parseDuration(v: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v.trim());
  if (!m) return null;
  const sec = (+(m[2] ?? 0)) * 604800 + (+(m[3] ?? 0)) * 86400 + (+(m[4] ?? 0)) * 3600 + (+(m[5] ?? 0)) * 60 + (+(m[6] ?? 0));
  return m[1] === '-' ? -sec : sec;
}
