import { describe, expect, it } from 'vitest';
import { safeUrl } from './Details';
import { CSP } from '../vite.config';

describe('Links aus Kalendern', () => {
  it('nur http(s) wird verlinkt', () => {
    expect(safeUrl(' https://example.com/x ')).toBe('https://example.com/x');
    expect(safeUrl('http://example.com')).toBe('http://example.com');
    expect(safeUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeUrl('JaVaScRiPt:alert(1)')).toBeUndefined();
    expect(safeUrl(' javascript:alert(1)//https://x')).toBeUndefined();
    expect(safeUrl('data:text/html,<script>alert(1)</script>')).toBeUndefined();
    expect(safeUrl('vbscript:x')).toBeUndefined();
  });
});

describe('Content-Security-Policy', () => {
  it('keine Inline-Skripte, kein eval, Server-Adresse per https erreichbar', () => {
    expect(CSP).toContain("script-src 'self'");
    expect(CSP).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(CSP).toContain("object-src 'none'");
    expect(CSP).toMatch(/connect-src[^;]*https:/);
  });
});
