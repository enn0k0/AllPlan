/**
 * Kleiner XML-Parser mit Namespace-Auflösung (ohne DOM). Reicht für WebDAV/CalDAV-Multistatus:
 * Elemente, Attribute, Text, CDATA, Kommentare, Processing Instructions, Entities.
 */

export const NS = {
  DAV: 'DAV:',
  CALDAV: 'urn:ietf:params:xml:ns:caldav',
  CS: 'http://calendarserver.org/ns/',
  APPLE: 'http://apple.com/ns/ical/',
} as const;

export interface XmlElement {
  ns: string;
  local: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

const ENT: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
    }
    return ENT[e] ?? m;
  });
}

export function parseXml(src: string): XmlElement {
  let i = 0;
  const n = src.length;
  const root: XmlElement = { ns: '', local: '#document', attrs: {}, children: [], text: '' };
  const stack: Array<{ el: XmlElement; nsMap: Record<string, string>; qname: string }> = [
    { el: root, nsMap: { xml: 'http://www.w3.org/XML/1998/namespace' }, qname: '' },
  ];

  while (i < n) {
    const lt = src.indexOf('<', i);
    const top = stack[stack.length - 1];
    if (lt < 0) {
      top.el.text += decodeEntities(src.slice(i));
      break;
    }
    if (lt > i) top.el.text += decodeEntities(src.slice(i, lt));
    i = lt;
    if (src.startsWith('<!--', i)) {
      const e = src.indexOf('-->', i + 4);
      i = e < 0 ? n : e + 3;
    } else if (src.startsWith('<![CDATA[', i)) {
      const e = src.indexOf(']]>', i + 9);
      top.el.text += src.slice(i + 9, e < 0 ? n : e);
      i = e < 0 ? n : e + 3;
    } else if (src.startsWith('<?', i)) {
      const e = src.indexOf('?>', i + 2);
      i = e < 0 ? n : e + 2;
    } else if (src.startsWith('<!', i)) {
      const e = src.indexOf('>', i + 2);
      i = e < 0 ? n : e + 1;
    } else if (src[i + 1] === '/') {
      const e = src.indexOf('>', i);
      const qname = src.slice(i + 2, e < 0 ? n : e).trim();
      i = e < 0 ? n : e + 1;
      // bis zum passenden offenen Element zurück (tolerant)
      for (let k = stack.length - 1; k > 0; k--) {
        if (stack[k].qname === qname) { stack.length = k; break; }
      }
    } else {
      // Starttag: Ende unter Beachtung von Anführungszeichen suchen
      let j = i + 1;
      let quote = '';
      while (j < n) {
        const c = src[j];
        if (quote) { if (c === quote) quote = ''; }
        else if (c === '"' || c === "'") quote = c;
        else if (c === '>') break;
        j++;
      }
      let body = src.slice(i + 1, j);
      i = j + 1;
      const selfClose = body.endsWith('/');
      if (selfClose) body = body.slice(0, -1);
      const m = /^([^\s/>]+)/.exec(body);
      if (!m) continue;
      const qname = m[1];
      const rawAttrs: Record<string, string> = {};
      const re = /([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
      let a: RegExpExecArray | null;
      const rest = body.slice(qname.length);
      while ((a = re.exec(rest))) rawAttrs[a[1]] = decodeEntities(a[3] ?? a[4] ?? '');
      const nsMap = { ...top.nsMap };
      const attrs: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawAttrs)) {
        if (k === 'xmlns') nsMap[''] = v;
        else if (k.startsWith('xmlns:')) nsMap[k.slice(6)] = v;
        else attrs[k] = v;
      }
      const ci = qname.indexOf(':');
      const prefix = ci >= 0 ? qname.slice(0, ci) : '';
      const local = ci >= 0 ? qname.slice(ci + 1) : qname;
      const el: XmlElement = { ns: nsMap[prefix] ?? '', local, attrs, children: [], text: '' };
      top.el.children.push(el);
      if (!selfClose) stack.push({ el, nsMap, qname });
    }
  }
  const docEl = root.children[0];
  if (!docEl) throw new Error('Leeres XML-Dokument');
  return docEl;
}

export const child = (el: XmlElement | undefined, ns: string, local: string) =>
  el?.children.find(c => c.ns === ns && c.local === local);

export const children = (el: XmlElement | undefined, ns: string, local: string) =>
  el ? el.children.filter(c => c.ns === ns && c.local === local) : [];

/** Erstes Nachfahren-Element (Tiefensuche). */
export function descendant(el: XmlElement | undefined, ns: string, local: string): XmlElement | undefined {
  if (!el) return undefined;
  for (const c of el.children) {
    if (c.ns === ns && c.local === local) return c;
    const d = descendant(c, ns, local);
    if (d) return d;
  }
  return undefined;
}

/** Text eines Elements inkl. aller Nachfahren. */
export function textContent(el: XmlElement | undefined): string {
  if (!el) return '';
  return el.text + el.children.map(textContent).join('');
}

export interface DavResponse {
  href: string;
  /** Status der Antwort selbst (z. B. 404 bei calendar-multiget), sonst aus dem ersten propstat. */
  status: number;
  /** Eigenschaften mit 2xx-Status, Schlüssel `${ns}|${local}`. */
  props: Map<string, XmlElement>;
}

const statusCode = (s: string) => {
  const m = /\s(\d{3})(\s|$)/.exec(s.trim() + ' ');
  return m ? +m[1] : 0;
};

/** Zerlegt eine 207-Multistatus-Antwort. */
export function parseMultistatus(xml: string): DavResponse[] {
  const doc = parseXml(xml);
  const out: DavResponse[] = [];
  for (const r of children(doc, NS.DAV, 'response')) {
    const href = textContent(child(r, NS.DAV, 'href')).trim();
    const props = new Map<string, XmlElement>();
    let status = 0;
    const direct = child(r, NS.DAV, 'status');
    if (direct) status = statusCode(textContent(direct));
    for (const ps of children(r, NS.DAV, 'propstat')) {
      const st = statusCode(textContent(child(ps, NS.DAV, 'status')));
      if (!status) status = st;
      if (st >= 200 && st < 300) {
        const prop = child(ps, NS.DAV, 'prop');
        for (const p of prop?.children ?? []) props.set(`${p.ns}|${p.local}`, p);
        status = st;
      }
    }
    out.push({ href, status: status || 200, props });
  }
  return out;
}

export const getProp = (r: DavResponse, ns: string, local: string) => r.props.get(`${ns}|${local}`);

export function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface EtagEntry {
  href: string;
  etag?: string;
  status: number;
}

/** Öffnende Tags der vier benötigten Elemente (beliebiges Präfix) samt direkt folgendem Text. */
const ETAG_SCAN_RE = /<(?:[A-Za-z_][\w.-]*:)?(response|href|getetag|status)\b([^<>]*)>([^<]*)/g;

/**
 * Sparsamer Leser für Multistatus-Antworten, die nur href + getetag enthalten (calendar-query bzw.
 * calendar-multiget ohne calendar-data). Baut keinen Elementbaum auf, sondern sucht je <response> nur
 * die drei benötigten Elemente – unabhängig vom Namespace-Präfix.
 */
export function parseEtagList(xml: string): EtagEntry[] {
  const out: EtagEntry[] = [];
  let cur: { href?: string; etag?: string; status?: number } | null = null;
  const flush = () => {
    if (!cur?.href) return;
    out.push(cur.etag ? { href: cur.href, etag: cur.etag, status: 200 } : { href: cur.href, status: cur.status || 200 });
  };
  ETAG_SCAN_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ETAG_SCAN_RE.exec(xml))) {
    const selfClosing = m[2].endsWith('/');
    if (m[1] === 'response') {
      if (selfClosing) continue;
      flush();
      cur = {};
      continue;
    }
    if (!cur || selfClosing) continue; // z. B. <getetag/> in einem 404-propstat
    const text = m[3].includes('&') ? decodeEntities(m[3]).trim() : m[3].trim();
    if (m[1] === 'href') { if (!cur.href) cur.href = text; }
    else if (m[1] === 'getetag') { if (text && !cur.etag) cur.etag = text; }
    else if (!cur.status) cur.status = statusCode(text);
  }
  flush();
  return out;
}
