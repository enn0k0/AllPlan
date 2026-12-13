/**
 * Winziger, sicherer Markdown-Renderer für Notizen: erzeugt ausschließlich React-Elemente (kein HTML-String, kein
 * dangerouslySetInnerHTML). HTML im Text bleibt Text. Links nur mit http:, https: oder mailto: (sonst nur Text),
 * immer mit target="_blank" rel="noopener noreferrer".
 *
 * Unterstützt: Überschriften (#, ##, ###), Absätze, Listen (-, *, 1.), Aufgabenlisten (- [ ] / - [x]), Zitate (>),
 * Codeblöcke (```), Trennlinie (---), **fett**, *kursiv* bzw. _kursiv_, `Code`, ~~durchgestrichen~~, [Text](URL) und
 * nackte URLs.
 */
import { Fragment, ReactNode } from 'react';

/** Erlaubte Link-Adresse oder null. */
export function safeUrl(raw: string): string | null {
  const s = raw.trim();
  // Steuerzeichen/Leerraum im Schema („java\nscript:“) → ablehnen
  if (/[\u0000-\u001f\u007f\s]/.test(s)) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'mailto:') return null;
  return u.href;
}

const Link = ({ href, children }: { href: string; children: ReactNode }) => (
  <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
);

const INLINE = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(~~[^~\n]+~~)|(\*[^*\n]+\*|\b_[^_\n]+_\b)|(\[[^\]\n]*\]\([^)\s]*\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;

/** Inline-Formatierung eines Textes. */
export function inline(text: string, key = 'i'): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, n = 0;
  for (const m of text.matchAll(INLINE)) {
    const i = m.index ?? 0;
    if (i > last) out.push(text.slice(last, i));
    const k = `${key}-${n++}`;
    const [all, code, bold, strike, em, link, url] = m;
    if (code) out.push(<code key={k}>{code.slice(1, -1)}</code>);
    else if (bold) out.push(<strong key={k}>{inline(bold.slice(2, -2), k)}</strong>);
    else if (strike) out.push(<del key={k}>{inline(strike.slice(2, -2), k)}</del>);
    else if (em) out.push(<em key={k}>{inline(em.slice(1, -1), k)}</em>);
    else if (link) {
      const lm = /^\[([^\]]*)\]\(([^)\s]*)\)$/.exec(link)!;
      const href = safeUrl(lm[2]);
      const label = lm[1] || lm[2];
      out.push(href ? <Link key={k} href={href}>{inline(label, k)}</Link> : <Fragment key={k}>{label}</Fragment>);
    } else if (url) {
      const href = safeUrl(url);
      out.push(href ? <Link key={k} href={href}>{url}</Link> : url);
    } else out.push(all);
    last = i + all.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/** Zeilen mit Zeilenumbrüchen (<br>) zwischen ihnen. */
const lines = (ls: string[], key: string) => ls.flatMap((l, i) => (i ? [<br key={`${key}-br${i}`} />, ...inline(l, `${key}-${i}`)] : inline(l, `${key}-${i}`)));

/** Markdown → React-Elemente. */
export function renderMarkdown(src: string): ReactNode[] {
  const ls = src.replace(/\r\n?/g, '\n').split('\n');
  const out: ReactNode[] = [];
  let i = 0, k = 0;
  const key = () => `b${k++}`;
  const isList = (l: string) => /^\s*([-*+]|\d{1,9}[.)])\s+/.test(l);
  const isSpecial = (l: string) => /^(#{1,3})\s|^```|^>\s?|^(-{3,}|\*{3,})\s*$/.test(l) || isList(l);
  while (i < ls.length) {
    const l = ls[i];
    if (!l.trim()) { i++; continue; }
    if (l.startsWith('```')) {
      const body: string[] = [];
      i++;
      while (i < ls.length && !ls[i].startsWith('```')) body.push(ls[i++]);
      i++;
      out.push(<pre key={key()}><code>{body.join('\n')}</code></pre>);
      continue;
    }
    const h = /^(#{1,3})\s+(.*)$/.exec(l);
    if (h) {
      const kk = key();
      const c = inline(h[2], kk);
      out.push(h[1].length === 1 ? <h4 key={kk} className="md-h1">{c}</h4> : h[1].length === 2 ? <h5 key={kk} className="md-h2">{c}</h5> : <h6 key={kk} className="md-h3">{c}</h6>);
      i++;
      continue;
    }
    if (/^(-{3,}|\*{3,})\s*$/.test(l)) { out.push(<hr key={key()} />); i++; continue; }
    if (/^>\s?/.test(l)) {
      const body: string[] = [];
      while (i < ls.length && /^>\s?/.test(ls[i])) body.push(ls[i++].replace(/^>\s?/, ''));
      const kk = key();
      out.push(<blockquote key={kk}>{lines(body, kk)}</blockquote>);
      continue;
    }
    if (isList(l)) {
      const ordered = /^\s*\d/.test(l);
      const entries: ReactNode[] = [];
      const kk = key();
      while (i < ls.length && isList(ls[i]) && /^\s*\d/.test(ls[i]) === ordered) {
        const text = ls[i].replace(/^\s*([-*+]|\d{1,9}[.)])\s+/, '');
        const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
        const ek = `${kk}-${entries.length}`;
        entries.push(task
          ? <li key={ek} className="md-task"><input type="checkbox" checked={task[1] !== ' '} readOnly disabled aria-label={task[1] !== ' ' ? 'erledigt' : 'offen'} /> {inline(task[2], ek)}</li>
          : <li key={ek}>{inline(text, ek)}</li>);
        i++;
      }
      out.push(ordered ? <ol key={kk}>{entries}</ol> : <ul key={kk}>{entries}</ul>);
      continue;
    }
    const para: string[] = [];
    while (i < ls.length && ls[i].trim() && !isSpecial(ls[i])) para.push(ls[i++]);
    if (!para.length) para.push(ls[i++]);
    const kk = key();
    out.push(<p key={kk}>{lines(para, kk)}</p>);
  }
  return out;
}

export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={'md' + (className ? ` ${className}` : '')}>{renderMarkdown(text)}</div>;
}
