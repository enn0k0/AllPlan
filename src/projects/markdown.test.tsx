import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown, safeUrl } from './markdown';

const html = (s: string) => renderToStaticMarkup(<Markdown text={s} />);

describe('Markdown (sicher)', () => {
  it('Grundformate', () => {
    const h = html('# Titel\n\n**fett** und *kursiv* und `code`\nzweite Zeile\n\n- a\n- [x] b\n\n1. eins\n\n> Zitat\n\n```\n<b>x</b>\n```');
    expect(h).toContain('<h4 class="md-h1">Titel</h4>');
    expect(h).toContain('<strong>fett</strong>');
    expect(h).toContain('<em>kursiv</em>');
    expect(h).toContain('<code>code</code>');
    expect(h).toContain('<br/>');
    expect(h).toContain('<ul><li>a</li><li class="md-task"><input type="checkbox" readonly="" disabled="" aria-label="erledigt" checked=""/> b</li></ul>');
    expect(h).toContain('<ol><li>eins</li></ol>');
    expect(h).toContain('<blockquote>Zitat</blockquote>');
    expect(h).toContain('<pre><code>&lt;b&gt;x&lt;/b&gt;</code></pre>');
  });

  it('Links nur http/https/mailto, mit rel=noopener', () => {
    const h = html('[Seite](https://example.org/a?b=1) und https://x.example/y. und [Mail](mailto:a@b.de)');
    expect(h).toContain('<a href="https://example.org/a?b=1" target="_blank" rel="noopener noreferrer">Seite</a>');
    expect(h).toContain('<a href="https://x.example/y" target="_blank" rel="noopener noreferrer">https://x.example/y</a>.');
    expect(h).toContain('href="mailto:a@b.de"');
  });

  it('XSS: HTML bleibt Text, gefährliche Links werden nicht verlinkt', () => {
    const cases = [
      '<script>alert(1)</script>',
      '<img src=x onerror=alert(1)>',
      '[klick](javascript:alert(1))',
      '[klick](JaVaScRiPt:alert(1))',
      '[klick](data:text/html;base64,PHNjcmlwdD4=)',
      '[klick](vbscript:msgbox)',
      '[x](java\tscript:alert(1))',
      '[" onmouseover="alert(1)](https://ok.example)',
      '**<iframe src="https://evil">**',
    ];
    for (const c of cases) {
      const h = html(c);
      expect(h).not.toMatch(/<(script|img|iframe)/i);
      expect(h).not.toMatch(/<[^>]*\son\w+=/i);
      expect(h).not.toMatch(/href="(?!https?:|mailto:)/i);
    }
    expect(html('[klick](javascript:void0)')).toBe('<div class="md"><p>klick</p></div>');
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl(' https://a.example ')).toBe('https://a.example/');
    expect(safeUrl('//evil.example')).toBeNull();
  });

  it('Unterstriche in Wörtern sind kein Kursiv', () => {
    expect(html('datei_name_neu')).toBe('<div class="md"><p>datei_name_neu</p></div>');
    expect(html('ein _wort_ hier')).toContain('<em>wort</em>');
  });
});
